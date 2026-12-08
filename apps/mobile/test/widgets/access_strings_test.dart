// i18n parity of the access catalogue (lot P1.4, screens of mobile-ecrans): same keys in French and in English, same
// `{param}` placeholders, no empty text, and every literal key used with `trM` exists (in this catalogue or the core).
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/features/access/access_strings.dart';

final _param = RegExp(r'\{(\w+)\}');
Set<String> _params(String s) => {for (final m in _param.allMatches(s)) m.group(1)!};

void main() {
  test('same keys in French and in English', () {
    expect(kAccessStringsFr.keys.toSet().difference(kAccessStringsEn.keys.toSet()), isEmpty, reason: 'missing in English');
    expect(kAccessStringsEn.keys.toSet().difference(kAccessStringsFr.keys.toSet()), isEmpty, reason: 'missing in French');
  });

  test('same placeholders, no empty text', () {
    final bad = <String>[];
    for (final k in kAccessStringsFr.keys) {
      final f = kAccessStringsFr[k]!;
      final e = kAccessStringsEn[k] ?? '';
      if (f.trim().isEmpty || e.trim().isEmpty) bad.add('$k: empty');
      final pf = _params(f);
      final pe = _params(e);
      if (pf.length != pe.length || !pf.containsAll(pe)) bad.add('$k: French $pf, English $pe');
    }
    expect(bad, isEmpty);
  });

  test('no key of the access catalogue shadows a core key', () {
    expect(kAccessStringsFr.keys.toSet().intersection(kStringsFr.keys.toSet()), isEmpty);
  });

  test('every literal key used with trM exists', () {
    final call = RegExp(r"\.trM\('([a-z0-9_]+)'");
    final all = {...kAccessStringsFr.keys, ...kStringsFr.keys};
    final missing = <String>[];
    for (final f in Directory('lib').listSync(recursive: true).whereType<File>().where((f) => f.path.endsWith('.dart'))) {
      for (final m in call.allMatches(f.readAsStringSync())) {
        if (!all.contains(m.group(1))) missing.add('${f.path}: ${m.group(1)}');
      }
    }
    expect(missing, isEmpty);
  });
}
