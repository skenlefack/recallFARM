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
  static const String publicWebUrl =
      String.fromEnvironment('PUBLIC_WEB_URL', defaultValue: 'https://recallfarm.com');

  static const Duration connectTimeout = Duration(seconds: 20);
  static const Duration receiveTimeout = Duration(seconds: 40);
}
