import 'dart:async';
import 'dart:convert';
import 'dart:io' show HttpDate, HttpException, gzip;
import 'dart:typed_data';

import 'package:dio/dio.dart';

import '../config/app_config.dart';
import '../entitlements/read_only_events.dart';
import '../version/app_version.dart';
import '../version/version_gate.dart';
import 'token_store.dart';

/// Uniform API error (`{ "error": { code, message, fields?, details? } }`, dossier 05).
class ApiException implements Exception {
  ApiException({
    required this.code,
    required this.message,
    this.status,
    this.fields = const {},
    this.details = const {},
    this.isTimeout = false,
    this.retryAfter,
  });

  /// `Retry-After` of the response (seconds or HTTP date), when present.
  final Duration? retryAfter;

  /// « Try again later with the same request » (contract of /sync/push): 409
  /// SYNC-BUSY (a push of this device is still running), a 429 (rate limit, revue A5) or a 503 of the API
  /// (database saturated or down). Never a verdict on the changes sent. A 503
  /// that is neither an API error nor carries Retry-After (captive portal,
  /// proxy) is not an API answer: [fromDio] reports it as a network failure.
  bool get isRetryLater =>
      !isNetwork && (status == 503 || status == 429 || (status == 409 && details['rule'] == 'SYNC-BUSY'));

  /// Shortest wait honoured for an HTTP-date Retry-After (review v11 M2).
  static const Duration minDateRetryAfter = Duration(seconds: 5);

  /// Parses a `Retry-After` value: delay in seconds, or HTTP date measured
  /// against [serverNow] (the `Date` header of the same response, so that the
  /// phone clock does not matter; the phone clock only without it), at least
  /// [minDateRetryAfter]. Null if absent or unreadable.
  static Duration? parseRetryAfter(String? value, {DateTime? serverNow}) {
    if (value == null) return null;
    final v = value.trim();
    final seconds = int.tryParse(v);
    if (seconds != null) return seconds < 0 ? null : Duration(seconds: seconds);
    final DateTime at;
    try {
      at = HttpDate.parse(v);
    } on HttpException {
      return null; // unreadable header: the caller uses its default wait
    } on FormatException {
      return null;
    }
    final d = at.difference((serverNow ?? DateTime.now()).toUtc());
    return d < minDateRetryAfter ? minDateRetryAfter : d;
  }

  static Duration? _retryAfterOf(Response<dynamic>? res) {
    final value = res?.headers.value('retry-after');
    if (value == null) return null;
    DateTime? serverNow;
    final date = res?.headers.value('date');
    if (date != null) {
      try {
        serverNow = HttpDate.parse(date);
      } on HttpException {
        serverNow = null; // no usable server clock: the phone clock is the reference
      } on FormatException {
        serverNow = null;
      }
    }
    return parseRetryAfter(value, serverNow: serverNow);
  }

  /// The link was up but too slow (connect/send/receive timeout), as opposed
  /// to no network at all: the sync engine shrinks its batches only then.
  final bool isTimeout;

  final String code;
  final String message;
  final int? status;
  final Map<String, dynamic> fields;
  final Map<String, dynamic> details;

  /// No network / timeout: the caller should queue the operation.
  bool get isNetwork => code == 'NETWORK';
  bool get isUnauthenticated => status == 401 || code == 'UNAUTHENTICATED';
  bool get isPlanRequired => code == 'PLAN_REQUIRED';
  bool get isConflict => status == 409 || code == 'CONFLICT';

  /// This app version is refused by the server (MS-05): HTTP 426 or rule
  /// `APP-VERSION-UNSUPPORTED`. Never a verdict on the data sent: whatever is
  /// queued stays queued until the app is updated.
  bool get isUpgradeRequired => !isNetwork && (status == 426 || details['rule'] == VersionGate.rule);

  /// Write refused because the rights governing it are read-only (contract `x-read-only-policy`, `ReadOnlyErrorView`):
  /// HTTP 403, code `PLAN_REQUIRED`, `details.rule = SUB-READ-ONLY`. Never a verdict on the data: a queued action is
  /// held (MS-06), a direct call is announced on `ReadOnlyEvents`.
  bool get isReadOnly => status == 403 && details['rule'] == readOnlyRule;

  /// `details.rule` of a read-only refusal.
  static const String readOnlyRule = 'SUB-READ-ONLY';

  /// `details.rule` of the error, when any.
  String? get rule => details['rule']?.toString();

  @override
  String toString() => 'ApiException($status $code: $message)';

  static ApiException fromDio(DioException e) {
    switch (e.type) {
      case DioExceptionType.connectionError:
        return ApiException(code: 'NETWORK', message: e.message ?? 'network');
      case DioExceptionType.connectionTimeout:
      case DioExceptionType.sendTimeout:
      case DioExceptionType.receiveTimeout:
        return ApiException(code: 'NETWORK', message: e.message ?? 'timeout', isTimeout: true);
      default:
        break;
    }
    final res = e.response;
    final body = res?.data;
    if (body is Map && body['error'] is Map) {
      final err = body['error'] as Map;
      return ApiException(
        code: (err['code'] ?? 'SERVER_ERROR').toString(),
        message: (err['message'] ?? '').toString(),
        status: res?.statusCode,
        fields: err['fields'] is Map ? Map<String, dynamic>.from(err['fields'] as Map) : const {},
        details: err['details'] is Map ? Map<String, dynamic>.from(err['details'] as Map) : const {},
        retryAfter: _retryAfterOf(res),
      );
    }
    if (res == null) return ApiException(code: 'NETWORK', message: e.message ?? 'network');
    final retryAfter = _retryAfterOf(res);
    if (res.statusCode == 503 && retryAfter == null) {
      // Not the API (no error body, no Retry-After): portal or proxy, as no network.
      return ApiException(code: 'NETWORK', message: e.message ?? 'HTTP 503', status: 503);
    }
    return ApiException(
      code: res.statusCode == 401 ? 'UNAUTHENTICATED' : 'SERVER_ERROR',
      message: e.message ?? 'HTTP ${res.statusCode}',
      status: res.statusCode,
      retryAfter: retryAfter,
    );
  }
}

/// Status and body of a successful answer, for the few calls whose status carries meaning (201 vs 200 of
/// `POST /v1/me/trial`, 204 of `POST /v1/me/purge-notice/seen`).
class ApiResponse {
  const ApiResponse(this.status, this.data);
  final int status;
  final Map<String, dynamic> data;
}

/// Dio client with bearer injection and single-flight token refresh.
class ApiClient {
  ApiClient({
    required this.tokens,
    String? baseUrl,
    this.onSessionExpired,
    this.onServerTime,
    VersionGate? versionGate,
    ReadOnlyEvents? readOnlyEvents,
  })  : versionGate = versionGate ?? VersionGate.shared,
        readOnlyEvents = readOnlyEvents ?? ReadOnlyEvents(),
        dio = Dio(BaseOptions(
          baseUrl: baseUrl ?? AppConfig.apiBaseUrl,
          connectTimeout: AppConfig.connectTimeout,
          receiveTimeout: AppConfig.receiveTimeout,
          contentType: 'application/json',
          responseType: ResponseType.json,
        )) {
    dio.interceptors.add(InterceptorsWrapper(
      onRequest: (options, handler) {
        final t = tokens.accessToken;
        if (t != null && options.extra['noAuth'] != true) {
          options.headers['Authorization'] = 'Bearer $t';
        }
        options.headers['Accept-Language'] = language;
        // MS-05: the server can ask for an update (426) before TRIAL_ENFORCEMENT=on.
        options.headers[AppVersion.headerVersion] = AppVersion.current;
        options.headers[AppVersion.headerPlatform] = AppVersion.platform;
        final zipped = gzipEnabled && options.extra['noGzip'] != true ? gzipJsonBody(options.data) : null;
        if (zipped != null) {
          // 2G: a push of 200 changes is ~10x smaller (API body parser inflates it).
          options.extra['jsonBody'] = options.data;
          options.data = zipped;
          options.headers['Content-Encoding'] = 'gzip';
        }
        handler.next(options);
      },
      onResponse: (response, handler) {
        _captureServerTime(response.headers);
        handler.next(response);
      },
      onError: (err, handler) async {
        final status = err.response?.statusCode;
        final opts = err.requestOptions;
        if (status == 426 || _ruleOf(err.response?.data) == VersionGate.rule) {
          final body = err.response?.data;
          final details = body is Map && body['error'] is Map && (body['error'] as Map)['details'] is Map
              ? Map<String, dynamic>.from((body['error'] as Map)['details'] as Map)
              : const <String, dynamic>{};
          await this.versionGate.requireFromDetails(details);
          handler.next(err);
          return;
        }
        if (status == 403 && _ruleOf(err.response?.data) == ApiException.readOnlyRule && opts.extra['silentReadOnly'] != true) {
          // Task 5: a direct write refused by the read-only policy is announced centrally (replays stay silent).
          this.readOnlyEvents.report(ReadOnlyEvent.fromApi(ApiException.fromDio(err)));
        }
        if (status == 415 && opts.extra.containsKey('jsonBody') && opts.extra['noGzip'] != true) {
          // A server (or proxy) refusing gzip bodies: send this request once
          // more uncompressed, and stop compressing for this client.
          gzipEnabled = false;
          opts.extra['noGzip'] = true;
          opts.data = opts.extra.remove('jsonBody');
          opts.headers.remove('Content-Encoding');
          try {
            handler.resolve(await dio.fetch<dynamic>(opts));
          } on DioException catch (e) {
            handler.next(e);
          }
          return;
        }
        if (status == 401 && opts.extra['retried'] != true && opts.extra['noAuth'] != true) {
          final (ok, versionRefusal) = await _refresh();
          if (ok) {
            try {
              opts.extra['retried'] = true;
              opts.headers['Authorization'] = 'Bearer ${tokens.accessToken}';
              final r = await dio.fetch<dynamic>(opts);
              handler.resolve(r);
            } on DioException catch (e) {
              handler.next(e);
            }
            return;
          }
          if (versionRefusal != null) {
            // MS-05: the refresh was refused for the app version, not the session.
            // The caller gets the 426 (gate already closed), the session is kept.
            handler.next(DioException(
              requestOptions: opts,
              response: versionRefusal.response,
              type: DioExceptionType.badResponse,
              error: versionRefusal.error,
            ));
            return;
          }
          onSessionExpired?.call();
        }
        handler.next(err);
      },
    ));
  }

  final Dio dio;
  final TokenStore tokens;

  /// Closed by a 426 answer (MS-05); read by the sync engine and the router.
  final VersionGate versionGate;

  /// Central read-only signal: 403 SUB-READ-ONLY answers of direct calls are announced here (task 5). The app passes
  /// `ReadOnlyEvents.shared` (main.dart); a client built without it (tests, tools) gets its own instance.
  final ReadOnlyEvents readOnlyEvents;

  static bool _isVersionRefusal(Response<dynamic>? res) =>
      res != null && (res.statusCode == 426 || _ruleOf(res.data) == VersionGate.rule);

  static Object? _ruleOf(Object? body) {
    if (body is! Map || body['error'] is! Map) return null;
    final details = (body['error'] as Map)['details'];
    return details is Map ? details['rule'] : null;
  }
  final void Function()? onSessionExpired;

  /// Called with the server `Date` header (clock-tampering detection, dossier 04 §4.8).
  final void Function(DateTime serverTime)? onServerTime;
  String language = 'fr';

  Completer<(bool, DioException?)>? _refreshing;

  void _captureServerTime(Headers headers) {
    final date = headers.value('date');
    if (date == null || onServerTime == null) return;
    try {
      onServerTime!(HttpDate.parse(date));
    } catch (_) {}
  }

  /// Single-flight token refresh: (true, null) when new tokens were saved;
  /// (false, the 426) when the server refused this app version (MS-05), which
  /// is not an expired session; (false, null) otherwise.
  Future<(bool, DioException?)> _refresh() async {
    final existing = _refreshing;
    if (existing != null) return existing.future;
    final completer = Completer<(bool, DioException?)>();
    _refreshing = completer;
    try {
      final rt = tokens.refreshToken;
      if (rt == null) {
        completer.complete((false, null));
      } else {
        final r = await dio.post<dynamic>('/auth/refresh',
            data: {'refresh_token': rt}, options: Options(extra: {'noAuth': true}));
        final body = r.data;
        if (body is Map && body['access_token'] is String) {
          await tokens.save(
            access: body['access_token'] as String,
            refresh: body['refresh_token'] as String?,
          );
          completer.complete((true, null));
        } else {
          completer.complete((false, null));
        }
      }
    } on DioException catch (e) {
      if (!completer.isCompleted) completer.complete((false, _isVersionRefusal(e.response) ? e : null));
    } catch (_) {
      if (!completer.isCompleted) completer.complete((false, null));
    } finally {
      _refreshing = null;
    }
    return completer.future;
  }

  Future<T> _wrap<T>(Future<Response<dynamic>> Function() call, T Function(dynamic data) map) async {
    try {
      final r = await call();
      return map(r.data);
    } on DioException catch (e) {
      throw ApiException.fromDio(e);
    }
  }

  /// False after a 415 (gzip body refused): later requests are sent plain.
  bool gzipEnabled = true;

  /// JSON bodies at least this large are sent gzip-compressed.
  static const int gzipThreshold = 1024;

  /// Gzip-compressed UTF-8 JSON of [data] when it is a JSON object/array of at
  /// least [gzipThreshold] bytes; null otherwise (sent as is).
  static Uint8List? gzipJsonBody(Object? data) {
    // TypedData: already bytes (e.g. the gzip body re-sent after a 401 refresh).
    if (data is TypedData || (data is! Map && data is! List)) return null;
    final raw = utf8.encode(jsonEncode(data));
    if (raw.length < gzipThreshold) return null;
    return Uint8List.fromList(gzip.encode(raw));
  }

  static Map<String, dynamic> asMap(dynamic d) =>
      d is Map ? Map<String, dynamic>.from(d) : <String, dynamic>{};

  static List<Map<String, dynamic>> asList(dynamic d) {
    final raw = d is Map && d['data'] is List ? d['data'] as List : (d is List ? d : const []);
    return [for (final e in raw) if (e is Map) Map<String, dynamic>.from(e)];
  }

  Future<Map<String, dynamic>> get(String path, {Map<String, dynamic>? query, bool noAuth = false}) =>
      _wrap(() => dio.get<dynamic>(path, queryParameters: query, options: Options(extra: {'noAuth': noAuth})),
          asMap);

  Future<List<Map<String, dynamic>>> getList(String path, {Map<String, dynamic>? query}) =>
      _wrap(() => dio.get<dynamic>(path, queryParameters: query), asList);

  Future<Map<String, dynamic>> post(String path, [Object? body, bool noAuth = false]) =>
      _wrap(() => dio.post<dynamic>(path, data: body ?? const <String, dynamic>{}, options: Options(extra: {'noAuth': noAuth})),
          asMap);

  Future<Map<String, dynamic>> patch(String path, Object? body) =>
      _wrap(() => dio.patch<dynamic>(path, data: body), asMap);

  Future<Map<String, dynamic>> delete(String path, [Object? body]) =>
      _wrap(() => dio.delete<dynamic>(path, data: body), asMap);

  /// Generic call used by the outbox to replay queued actions.
  Future<Map<String, dynamic>> send(String method, String path, [Object? body]) =>
      _wrap(() => dio.request<dynamic>(path, data: body, options: Options(method: method)), asMap);

  /// Header of a queued write replayed by the phone (contract `x-read-only-policy.replay`, MS-06).
  static const String replayHeader = 'X-RF-Replay';

  /// Replays a queued action with `X-RF-Replay: 1` (MS-06): the server applies it if it arrives within the drain
  /// window after the end of the rights, otherwise answers 403 SUB-READ-ONLY (the sync engine then holds it).
  /// A read-only refusal here is NOT announced on `ReadOnlyEvents` (background replay).
  Future<Map<String, dynamic>> replay(String method, String path, [Object? body]) => _wrap(
      () => dio.request<dynamic>(path,
          data: body,
          options: Options(method: method, headers: {replayHeader: '1'}, extra: {'silentReadOnly': true})),
      asMap);

  /// POST returning the status with the body (201 vs 200, 204).
  Future<ApiResponse> postResponse(String path, [Object? body]) async {
    try {
      final r = await dio.post<dynamic>(path, data: body ?? const <String, dynamic>{});
      return ApiResponse(r.statusCode ?? 200, asMap(r.data));
    } on DioException catch (e) {
      throw ApiException.fromDio(e);
    }
  }
}
