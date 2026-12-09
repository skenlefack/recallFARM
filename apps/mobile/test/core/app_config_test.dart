// Revue securite de 9c995af (D-13, Q-MOBFIN-02): the « Mot de passe oublie » page is always an https URL of the public
// site; a PUBLIC_WEB_URL given at build time that is not one falls back to the production default.
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/config/app_config.dart';

void main() {
  test('default: production public site', () {
    expect(AppConfig.defaultPublicWebUrl, 'https://recallfarm.com');
    expect(AppConfig.publicWebUrl, 'https://recallfarm.com', reason: 'no --dart-define in tests');
  });

  test('an https URL with a host is kept, without trailing slash', () {
    expect(AppConfig.safePublicWebUrl('https://pilote.recallfarm.app'), 'https://pilote.recallfarm.app');
    expect(AppConfig.safePublicWebUrl(' https://recallfarm.com/ '), 'https://recallfarm.com');
  });

  test('anything else falls back to the default', () {
    for (final raw in ['', 'http://recallfarm.com', 'recallfarm.com', 'javascript:alert(1)', 'https://', 'ftp://x.org', 'HTTPS//x']) {
      expect(AppConfig.safePublicWebUrl(raw), AppConfig.defaultPublicWebUrl, reason: raw);
    }
  });
}
