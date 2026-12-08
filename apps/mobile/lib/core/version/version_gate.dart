import 'package:flutter/foundation.dart';

import '../db/local_db.dart';
import 'app_version.dart';

/// Route of the « update the app » screen.
const String updateRequiredPath = '/update-required';

/// « Update the app » state (MS-05): set when the API answers 426
/// `APP-VERSION-UNSUPPORTED`, kept in the local database so that it survives a
/// cold start without network, dropped when the installed version changes.
///
/// While it is set the sync engine sends nothing but a small probe (`GET /me`):
/// the local queue (outbox) is never touched, so no entry is lost; it leaves
/// with the updated app, which keeps the same encrypted database.
class VersionGate extends ChangeNotifier {
  VersionGate({String? currentVersion}) : currentVersion = currentVersion ?? AppVersion.current;

  /// The instance used by default by [ApiClient], [SyncEngine] and the router,
  /// so that the app wires itself without a change to main.dart. Tests inject
  /// their own.
  static final VersionGate shared = VersionGate();

  static const String kvKey = 'app.version_gate';

  /// `details.rule` of the 426 answer.
  static const String rule = 'APP-VERSION-UNSUPPORTED';

  final String currentVersion;
  LocalDb? _db;
  bool _required = false;
  bool _dismissed = false;
  String? _minVersion;
  String? _updateUrl;

  /// The server refused this version.
  bool get required => _required;

  /// The screen must be shown: required and not put off with « Later » during this run.
  bool get mustShow => _required && !_dismissed;

  String? get minVersion => _minVersion;
  String? get updateUrl => _updateUrl;

  /// Reads the stored state (call once at start, before the first sync). A
  /// requirement recorded by another version (the app was updated) is dropped;
  /// one received before [load] is written now.
  Future<void> load(LocalDb db) async {
    _db = db;
    if (_required) {
      await _persist();
      return;
    }
    Map<String, dynamic>? stored;
    try {
      stored = await db.getKvJson(kvKey);
    } on FormatException {
      stored = null; // unreadable: the next 426 writes it again
    }
    if (stored == null || stored['app_version'] != currentVersion) {
      if (stored != null) await db.setKv(kvKey, null, notify: false);
      return;
    }
    _required = true;
    _minVersion = _text(stored['min_version']);
    _updateUrl = _text(stored['update_url']);
    notifyListeners();
  }

  /// From the `details` of a 426 answer.
  Future<void> requireFromDetails(Map<String, dynamic> details) =>
      require(minVersion: _text(details['min_version']), updateUrl: _text(details['update_url']));

  /// The server refused this version.
  Future<void> require({String? minVersion, String? updateUrl}) async {
    final min = minVersion ?? _minVersion;
    final url = updateUrl ?? _updateUrl;
    if (_required && min == _minVersion && url == _updateUrl) return;
    _required = true;
    _minVersion = min;
    _updateUrl = url;
    await _persist();
    notifyListeners();
  }

  /// « Later »: hidden until the app is started again; sync stays paused.
  void dismiss() {
    if (_dismissed) return;
    _dismissed = true;
    notifyListeners();
  }

  /// The server accepted this version again (probe answered): sync resumes. A
  /// « Later » given to this refusal does not hide a later one.
  Future<void> clear() async {
    if (!_required) return;
    _required = false;
    _dismissed = false;
    _minVersion = null;
    _updateUrl = null;
    await _db?.setKv(kvKey, null, notify: false);
    notifyListeners();
  }

  /// Back to a fresh, unattached state (tests that use [shared]).
  @visibleForTesting
  void resetForTesting() {
    _db = null;
    _required = false;
    _dismissed = false;
    _minVersion = null;
    _updateUrl = null;
  }

  Future<void> _persist() async {
    await _db?.setKvJson(kvKey, {
      'app_version': currentVersion,
      'min_version': _minVersion,
      'update_url': _updateUrl,
    }, notify: false);
  }

  static String? _text(Object? v) => v is String && v.trim().isNotEmpty ? v.trim() : null;
}
