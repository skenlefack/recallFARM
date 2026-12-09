import 'dart:async';

import 'package:flutter/foundation.dart';

import '../analytics/analytics_catalogue.dart';
import '../analytics/usage_recorder.dart';
import '../config/app_config.dart';
import '../entitlements/entitlements.dart';
import '../params/params_repository.dart';
import '../session/session.dart';
import '../sync/connectivity_service.dart';
import 'api_client.dart';
import 'token_store.dart';

/// Password sign-in for the phone (D-13 phase 3, MOB-MDP-01, socle side ; contract
/// docs/contracts/auth-mot-de-passe.openapi.json 0.2.0, BE-MDP-08a for `DELETE /v1/me {password}`).
///
/// - [PasswordAuthClient.login]: identifier (E.164 number or e-mail) + password. « Login sans oracle »: EVERY 401 is
///   [AuthInvalidCredentials], one text for the screen (`auth_login_invalid`), whatever the server said.
/// - [PasswordAuthClient.createPassword]: « Creer mon mot de passe » after a code sign-in (no current password,
///   session younger than 15 min) or change it (current password).
/// - [PasswordAuthClient.addEmail]: « Ajouter mon adresse » (a link is sent; the address is kept only after the click).
/// - [PasswordAuthClient.deleteAccount]: account deletion with the password (EF-CON-04) or the SMS code.
/// - [PasswordAuthClient.forgotPasswordUri]: « Mot de passe oublie » opens the web page (no route on the phone).
/// All online only: none of these is queued (credentials are never written to the outbox).

/// Outcome of an account call; each method documents the cases it can return.
sealed class AuthResult {
  const AuthResult();
}

/// Done. [data] = body of the answer (login: `AuthTokensView.user`; delete: the request created).
final class AuthOk extends AuthResult {
  const AuthOk([this.data = const {}]);
  final Map<String, dynamic> data;
}

/// Login: any 401 (unknown account, wrong password, account without password, pending sign-up). One text only.
final class AuthInvalidCredentials extends AuthResult {
  const AuthInvalidCredentials();
}

/// Login: right password but neither the address nor the number is proven (403 AUTH-EMAIL-UNVERIFIED).
final class AuthUnconfirmed extends AuthResult {
  const AuthUnconfirmed();
}

/// Login: right password, account suspended or closed (403 AUTH-ACCOUNT-INACTIVE).
final class AuthInactive extends AuthResult {
  const AuthInactive();
}

/// Current password wrong (403 AUTH-CURRENT-PASSWORD): the session stays valid.
final class AuthCurrentPasswordWrong extends AuthResult {
  const AuthCurrentPasswordWrong();
}

/// First password without the old one: the session must come from a sign-in of less than 15 min
/// (403 AUTH-REAUTH-REQUIRED): sign in again with a code, then retry.
final class AuthReauthRequired extends AuthResult {
  const AuthReauthRequired();
}

/// A current password was given but the account has none (422 AUTH-NO-PASSWORD).
final class AuthNoPassword extends AuthResult {
  const AuthNoPassword();
}

/// New password refused by the policy (422 AUTH-PASSWORD-POLICY): [reason] `too_short`, `too_long`, `too_common`,
/// `contains_identifier`.
final class AuthPasswordPolicy extends AuthResult {
  const AuthPasswordPolicy(this.reason);
  final String reason;
}

/// Form refused (checked locally before any call, or 422 VALIDATION_ERROR): [fields] = field -> message or key.
final class AuthInvalidInput extends AuthResult {
  const AuthInvalidInput(this.fields);
  final Map<String, String> fields;
}

/// 429 (AUTH-RATE, AUTH-BUSY): [retryAfter] from `details.retry_after_s` or `Retry-After`.
final class AuthRateLimited extends AuthResult {
  const AuthRateLimited(this.retryAfter);
  final Duration? retryAfter;
}

/// No network: nothing was sent.
final class AuthNeedsNetwork extends AuthResult {
  const AuthNeedsNetwork();
}

/// Anything else (500, unexpected answer).
final class AuthFailed extends AuthResult {
  const AuthFailed(this.error);
  final ApiException error;
}

/// Client of the password routes. Tokens go to the existing secure [TokenStore] only.
class PasswordAuthClient {
  PasswordAuthClient({
    required ApiClient api,
    required TokenStore tokens,
    required AppSession session,
    required EntitlementsService entitlements,
    required ConnectivityService connectivity,
    ParamsRepository? params,
    String? webBaseUrl,
    Future<void> Function()? onSignedIn,
    UsageRecorder? usage,
  })  : _api = api,
        _tokens = tokens,
        _session = session,
        _entitlements = entitlements,
        _connectivity = connectivity,
        _params = params,
        _webBaseUrl = webBaseUrl ?? AppConfig.publicWebUrl,
        _onSignedIn = onSignedIn,
        _usage = usage;

  final ApiClient _api;
  final TokenStore _tokens;
  final AppSession _session;
  final EntitlementsService _entitlements;
  final ConnectivityService _connectivity;
  final ParamsRepository? _params;
  final String _webBaseUrl;

  /// Called (not awaited) after a successful sign-in: the app starts a sync.
  final Future<void> Function()? _onSignedIn;

  /// Usage events (MS-08): `login {method: password}` after a successful sign-in, only when the measurement is on.
  final UsageRecorder? _usage;

  /// `IdentifierString` of the contract: E.164 number or e-mail address.
  static final RegExp identifierPattern = RegExp(r'^(\+[1-9][0-9]{7,14}|[^\s@]+@[^\s@]+\.[^\s@]+)$');
  static final RegExp _emailPattern = RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$');

  /// Bounds of `PasswordString` (new password, counted in characters; the server also normalises NFKC and decides).
  static const int minPasswordLength = 8;
  static const int maxPasswordLength = 128;

  /// i18n keys of the local form errors.
  static const String errIdentifier = 'auth_identifier_invalid';
  static const String errPasswordRequired = 'auth_password_required';
  static const String errPasswordTooLong = 'auth_password_too_long';
  static const String errEmail = 'auth_email_invalid';

  /// Normalised identifier: an address trimmed and lower-cased; a number without spaces, dots, dashes or brackets.
  static String normaliseIdentifier(String raw) {
    final t = raw.trim();
    if (t.contains('@')) return t.toLowerCase();
    return t.replaceAll(RegExp(r'[\s.\-()]'), '');
  }

  /// `POST /v1/auth/login`. On success: tokens saved, session signed in, profile and rights applied; returns
  /// [AuthOk] with the user. Other results: [AuthInvalidCredentials] (any 401), [AuthUnconfirmed], [AuthInactive],
  /// [AuthInvalidInput] (identifier not E.164 nor an address, empty password), [AuthRateLimited], [AuthNeedsNetwork],
  /// [AuthFailed].
  Future<AuthResult> login({required String identifier, required String password}) async {
    final id = normaliseIdentifier(identifier);
    final fields = <String, String>{
      if (!identifierPattern.hasMatch(id) || id.length > 254) 'identifier': errIdentifier,
      if (password.isEmpty)
        'password': errPasswordRequired
      else if (password.runes.length > maxPasswordLength)
        'password': errPasswordTooLong,
    };
    if (fields.isNotEmpty) return AuthInvalidInput(fields);
    if (!_connectivity.online) return const AuthNeedsNetwork();
    final Map<String, dynamic> r;
    try {
      // noAuth: no bearer, and a 401 is an answer, never a refresh nor an expired session.
      r = await _api.post('/auth/login', {'identifier': id, 'password': password}, true);
    } on ApiException catch (e) {
      // Login sans oracle (x-public-page.login_errors): one result for every 401.
      if (e.isUnauthenticated) return const AuthInvalidCredentials();
      if (e.status == 403 && e.rule == 'AUTH-EMAIL-UNVERIFIED') return const AuthUnconfirmed();
      if (e.status == 403 && e.rule == 'AUTH-ACCOUNT-INACTIVE') return const AuthInactive();
      return _failure(e);
    }
    final access = r['access_token'];
    if (access is! String || access.isEmpty) {
      return AuthFailed(ApiException(code: 'SERVER_ERROR', message: 'login answer without access_token', status: 200));
    }
    final user = ApiClient.asMap(r['user']);
    await _tokens.save(access: access, refresh: r['refresh_token']?.toString());
    try {
      await _applyUser(user, identifier: id);
    } catch (e, st) {
      // m3: never a half-open session (tokens without the session that goes with them).
      debugPrint('PasswordAuthClient: sign-in not applied, tokens removed: $e $st');
      await _tokens.clear();
      return AuthFailed(ApiException(code: 'CLIENT_ERROR', message: 'sign-in could not be applied on this phone'));
    }
    _usage?.trackLater(AnalyticsEvent.login, {'method': 'password'});
    final after = _onSignedIn;
    if (after != null) {
      unawaited(after().catchError((Object e, StackTrace st) => debugPrint('PasswordAuthClient: after sign-in: $e $st')));
    }
    return AuthOk(user);
  }

  /// Session, rights and public key from the `user` of `AuthTokensView` (same object as `GET /v1/me`).
  Future<void> _applyUser(Map<String, dynamic> user, {required String identifier}) async {
    final phone = user['phone']?.toString() ?? (identifier.startsWith('+') ? identifier : '');
    await _session.signedIn(
      userId: (user['id'] ?? _session.userId ?? '').toString(),
      phone: phone,
      name: user['name'] as String?,
      language: user['language'] as String?,
    );
    await _session.applyMe(user);
    final params = _params;
    if (params != null) {
      try {
        // Kept with its kid: a token signed by another key triggers a key refresh at the next sync (B1).
        final info = await params.fetchPublicKeyInfo();
        if (info != null) await _entitlements.setPublicKey(info.key, kid: info.kid);
      } on ApiException catch (e) {
        debugPrint('PasswordAuthClient: public key not fetched, the sync retries: $e');
      }
    }
    final rights = user['entitlements'];
    if (rights is Map) await _entitlements.update(Map<String, dynamic>.from(rights));
  }

  /// `POST /v1/me/password`: « Creer mon mot de passe » ([currentPassword] null, account created by code) or change it.
  /// The answer carries a new token pair (other sessions closed), saved here. Results: [AuthOk], [AuthPasswordPolicy],
  /// [AuthCurrentPasswordWrong], [AuthReauthRequired], [AuthNoPassword], [AuthInvalidInput], [AuthRateLimited],
  /// [AuthNeedsNetwork], [AuthFailed].
  Future<AuthResult> createPassword({required String newPassword, String? currentPassword}) async {
    final n = newPassword.runes.length;
    if (n < minPasswordLength) return const AuthPasswordPolicy('too_short');
    if (n > maxPasswordLength) return const AuthPasswordPolicy('too_long');
    if (!_connectivity.online) return const AuthNeedsNetwork();
    final Map<String, dynamic> r;
    try {
      r = await _api.post('/me/password', {
        'new_password': newPassword,
        if (currentPassword != null) 'current_password': currentPassword,
      });
    } on ApiException catch (e) {
      return _failure(e);
    }
    final access = r['access_token'];
    if (access is String && access.isNotEmpty) {
      await _tokens.save(access: access, refresh: r['refresh_token']?.toString());
    }
    return AuthOk(ApiClient.asMap(r['user']));
  }

  /// `POST /v1/me/email` (202 always the same): a link is sent to [email]; [currentPassword] required when the account
  /// has a password. Results: [AuthOk], [AuthCurrentPasswordWrong], [AuthNoPassword], [AuthInvalidInput],
  /// [AuthRateLimited], [AuthNeedsNetwork], [AuthFailed].
  Future<AuthResult> addEmail({required String email, String? currentPassword}) async {
    final e = email.trim().toLowerCase();
    if (!_emailPattern.hasMatch(e) || e.length > 254) return const AuthInvalidInput({'email': errEmail});
    if (!_connectivity.online) return const AuthNeedsNetwork();
    try {
      final r = await _api.post('/me/email', {
        'email': e,
        if (currentPassword != null) 'current_password': currentPassword,
      });
      return AuthOk(r);
    } on ApiException catch (err) {
      return _failure(err);
    }
  }

  /// `DELETE /v1/me` with `{ password }` (account with a password, BE-MDP-08a) or `{ otp_code }` (202: deletion
  /// scheduled, cancellable). Exactly one of them. Results: [AuthOk], [AuthCurrentPasswordWrong], [AuthInvalidInput],
  /// [AuthRateLimited], [AuthNeedsNetwork], [AuthFailed].
  Future<AuthResult> deleteAccount({String? password, String? otpCode}) async {
    final hasPassword = password != null && password.isNotEmpty;
    final hasCode = otpCode != null && otpCode.isNotEmpty;
    if (hasPassword == hasCode) return const AuthInvalidInput({'password': errPasswordRequired});
    if (!_connectivity.online) return const AuthNeedsNetwork();
    try {
      final r = await _api.delete('/me', hasPassword ? {'password': password} : {'otp_code': otpCode});
      return AuthOk(r);
    } on ApiException catch (e) {
      return _failure(e);
    }
  }

  /// Web page « Mot de passe oublie » (`{PUBLIC_WEB_URL}/mot-de-passe-oublie`), opened with url_launcher by the screen.
  Uri get forgotPasswordUri => Uri.parse('$_webBaseUrl/mot-de-passe-oublie');

  /// Mapping shared by the routes (login handles its 401 and 403 first).
  static AuthResult _failure(ApiException e) {
    if (e.isNetwork) return const AuthNeedsNetwork();
    switch (e.rule) {
      case 'AUTH-CURRENT-PASSWORD':
        return const AuthCurrentPasswordWrong();
      case 'AUTH-REAUTH-REQUIRED':
        return const AuthReauthRequired();
      case 'AUTH-NO-PASSWORD':
        return const AuthNoPassword();
      case 'AUTH-PASSWORD-POLICY':
        return AuthPasswordPolicy(e.details['reason']?.toString() ?? '');
    }
    if (e.status == 429) {
      final s = e.details['retry_after_s'];
      return AuthRateLimited(s is num && s >= 0 ? Duration(seconds: s.toInt()) : e.retryAfter);
    }
    if (e.status == 422 && e.code == 'VALIDATION_ERROR') {
      return AuthInvalidInput({for (final f in e.fields.entries) f.key: f.value.toString()});
    }
    return AuthFailed(e);
  }
}
