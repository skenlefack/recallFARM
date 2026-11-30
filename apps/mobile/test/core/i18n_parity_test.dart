// i18n parity (CLAUDE.md: French interface, keys ready for English). For every catalogue, the central one
// (core/i18n) and those of the screens (consent, subscription, species): same keys in French and in English,
// same `{param}` placeholders, no empty text. And every literal key used by the code exists in French.
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/i18n/strings_en.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/features/onboarding/consent_strings.dart';
import 'package:recallfarm/features/species_ui.dart';
import 'package:recallfarm/features/subscription/subscription_strings.dart';

/// Name, French catalogue, English catalogue.
const _catalogues = <(String, Map<String, String>, Map<String, String>)>[
  ('core/i18n', kStringsFr, kStringsEn),
  ('consent_strings', kConsentStringsFr, kConsentStringsEn),
  ('subscription_strings', kSubStringsFr, kSubStringsEn),
  ('species_ui', kSpeciesStringsFr, kSpeciesStringsEn),
];

final _param = RegExp(r'\{(\w+)\}');

Set<String> _params(String s) => {for (final m in _param.allMatches(s)) m.group(1)!};

void main() {
  for (final (name, fr, en) in _catalogues) {
    group(name, () {
      test('same keys in French and in English', () {
        expect(fr.keys.toSet().difference(en.keys.toSet()), isEmpty, reason: 'missing in English');
        expect(en.keys.toSet().difference(fr.keys.toSet()), isEmpty, reason: 'missing in French');
      });

      test('same placeholders, no empty text', () {
        final bad = <String>[];
        for (final k in fr.keys) {
          final f = fr[k]!;
          final e = en[k];
          if (f.trim().isEmpty) bad.add('$k: empty French text');
          if (e == null) continue;
          if (e.trim().isEmpty) bad.add('$k: empty English text');
          final pf = _params(f);
          final pe = _params(e);
          if (pf.length != pe.length || !pf.containsAll(pe)) bad.add('$k: French $pf, English $pe');
        }
        expect(bad, isEmpty);
      });
    });
  }

  test('every literal key used by the code exists in the French catalogues', () {
    final call = RegExp(r"\.(tr|trCo|trSub|trSp)\('([a-z0-9_]+)'");
    final all = <String>{for (final (_, fr, _) in _catalogues) ...fr.keys};
    final missing = <String>[];
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      for (final m in call.allMatches(f.readAsStringSync())) {
        if (!all.contains(m.group(2))) missing.add('${f.path}: ${m.group(2)}');
      }
    }
    expect(missing, isEmpty);
  });
}
