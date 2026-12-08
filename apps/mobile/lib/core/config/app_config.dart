/// Build-time configuration (`--dart-define`).
class AppConfig {
  AppConfig._();

  /// API base URL. Android emulator → host gateway: http://10.0.2.2:8080/v1
  static const String apiBaseUrl =
      String.fromEnvironment('API_BASE_URL', defaultValue: 'http://10.0.2.2:8080/v1');

  /// Sync period while the app is in the foreground.
  static const Duration syncPeriod = Duration(minutes: 15);

  /// Push batch size (dossier 05 §20).
  static const int pushBatchSize = 200;

  /// Pull page size.
  static const int pullLimit = 500;

  /// Local notification time for reminders (local time).
  static const int reminderHour = 8;

  /// Where « Mettre à jour » leads when the 426 answer gives no `update_url` (MS-05, Q-MS05-03).
  static const String updateUrl = String.fromEnvironment('UPDATE_URL',
      defaultValue: 'https://play.google.com/store/apps/details?id=app.recallfarm.recallfarm');

  /// Public web site (D-13: « Mot de passe oublie » opens `{publicWebUrl}/mot-de-passe-oublie`), without trailing
  /// slash. Production public site by default (Q-MOBFIN-02, tranchee par l'orchestrateur); `--dart-define` overrides it.
  /// A value that is not an https URL with a host falls back to [defaultPublicWebUrl] (never a plain-http or odd page
  /// for a password reset).
  static String get publicWebUrl => safePublicWebUrl(const String.fromEnvironment('PUBLIC_WEB_URL'));

  static const String defaultPublicWebUrl = 'https://recallfarm.com';

  /// [raw] without trailing slash when it is an `https://` URL with a host; [defaultPublicWebUrl] otherwise.
  static String safePublicWebUrl(String raw) {
    final v = raw.trim();
    final uri = Uri.tryParse(v);
    if (!v.startsWith('https://') || uri == null || uri.host.isEmpty) return defaultPublicWebUrl;
    return v.endsWith('/') ? v.substring(0, v.length - 1) : v;
  }

  static const Duration connectTimeout = Duration(seconds: 20);
  static const Duration receiveTimeout = Duration(seconds: 40);
}
