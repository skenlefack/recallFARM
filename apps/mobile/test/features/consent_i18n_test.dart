// i18n parity (fr/en) of the consent screens: every literal key used by E03 exists in English.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/i18n/strings_en.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/features/onboarding/consent_strings.dart';

void main() {
  // E03 only: my_data_screen.dart and settings_screen.dart still use French-only keys of core/i18n (cgu_required,
  // delete_account*, export_*, my_data_subtitle, request_export, account, allow_notifications, logout_*,
  // notifications*): they belong to the core catalogue, listed in docs/plan/requests.md.
  const files = ['lib/features/onboarding/consents_screen.dart'];

  test('keys of the consent screens exist in French and in English', () {
    final missingEn = <String>[];
    final missingFr = <String>[];
    final tr = RegExp(r"\.tr\('([a-z0-9_]+)'");
    final trCo = RegExp(r"\.trCo\('([a-z0-9_]+)'");
    for (final f in files) {
      final src = File(f).readAsStringSync();
      for (final m in tr.allMatches(src)) {
        final k = m.group(1)!;
        if (!kStringsFr.containsKey(k)) missingFr.add('$f:$k');
        if (!kStringsEn.containsKey(k)) missingEn.add('$f:$k');
      }
      for (final m in trCo.allMatches(src)) {
        final k = m.group(1)!;
        if (!kConsentStringsFr.containsKey(k) && !kStringsFr.containsKey(k)) missingFr.add('$f:$k');
        if (!kConsentStringsEn.containsKey(k) && !kStringsEn.containsKey(k)) missingEn.add('$f:$k');
      }
    }
    expect(missingFr, isEmpty);
    expect(missingEn, isEmpty);
  });

  test('every consent catalogue key exists in both languages', () {
    expect(kConsentStringsEn.keys.toSet(), kConsentStringsFr.keys.toSet());
    for (final s in const ['cgu_confidentialite', 'partage_veterinaire', 'partage_organisation', 'surveillance_agregats', 'messages_whatsapp', 'messages_sms']) {
      expect(kStringsEn.containsKey('consent_$s'), isTrue, reason: s);
      expect(kStringsEn.containsKey('consent_${s}_desc'), isTrue, reason: s);
    }
  });
}
