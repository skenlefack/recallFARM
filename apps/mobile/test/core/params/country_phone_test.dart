import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/country_phone.dart';
import 'package:recallfarm/core/params/resolution.dart';

import '../../engines/vectors.dart';

// Shared vectors packages/params/vectors/phone.json, also read by
// apps/api/src/params/phone.spec.ts (RG-PAR-02).

ParamPack pays(String country, String version, [Object? phone]) => ParamPack.fromJson({
      'pack': 'pays.$country',
      'version': version,
      'level': 'pays',
      'country': country,
      'objects': const [],
      if (phone != null) 'phone': phone,
    });

const cm = {
  'calling_code': '237',
  'national_numbers': [
    {'prefixes': ['6'], 'length': 9}
  ],
  'national_example': '6 90 00 00 01',
};

void main() {
  final v = loadJson('vectors/phone.json');
  final countries = Map<String, dynamic>.from(v['countries'] as Map);

  group('vectors/phone.json — blocs', () {
    for (final c in (v['blocks'] as List).cast<Map<String, dynamic>>()) {
      test('bloc : ${c['name']}', () {
        final p = countryPhoneOfBlock('XX', c['phone']);
        expect(p != null, c['valid']);
        expect(phoneBlockErrors(c['phone']), c['errors']);
        if (c['valid'] == true) expect(p!.nationalExample, c['example']);
      });
    }
  });

  group('vectors/phone.json — saisies', () {
    for (final c in (v['normalise'] as List).cast<Map<String, dynamic>>()) {
      test('saisie : ${c['name']}', () {
        final code = c['phone'] as String?;
        final phone = code == null ? null : countryPhoneOfBlock(code, countries[code]);
        if (code != null) expect(phone, isNotNull);
        expect(toE164(c['input'] as String, phone), c['expect']);
      });
    }
  });

  // Contre-revue v8 m-5: the former time bounds (< 10 ms, then 1 s / 5 s) are replaced by structural proofs,
  // stable on any CI. Dart cannot spy on the RegExp constructor: the source of the module is checked instead.
  test('M1: the former catastrophic pattern is refused, and a pack never reaches a RegExp', () {
    final p = countryPhoneOfBlock('XX', {'calling_code': '237', 'national_pattern': r'^(((\d?){1,15}){1,15}){1,15}0$'});
    expect(p, isNull);
    expect(toE164('11111111111111', p), isNull);
    final src = File('lib/core/params/country_phone.dart').readAsStringSync();
    final constructions = RegExp(r'RegExp\(').allMatches(src).length;
    final literals = RegExp(r"RegExp\(r'").allMatches(src).length;
    expect(constructions, greaterThan(0));
    expect(literals, constructions, reason: 'every RegExp of the module is built from a raw string literal of the code, never from pack data');
  });

  test('matching work is linear in the prefixes (same algorithm as the API, where comparisons are counted)', () {
    final rules = [
      for (var i = 0; i < 20; i++)
        {
          'prefixes': [for (var j = 0; j < 100; j++) '${1000 + i * 100 + j}'],
          'length': 12,
        }
    ];
    final p = countryPhoneOfBlock('XX', {'calling_code': '1', 'national_numbers': rules})!;
    expect(p.nationalNumbers.fold<int>(0, (n, r) => n + r.prefixes.length), 2000);
    expect(toE164('999999999999', p), isNull);
    expect(toE164('100099999999', p), '+1100099999999');
  });

  test('error paths (as the API phoneBlockErrors)', () {
    expect(
        phoneBlockErrors({
          'calling_code': '237',
          'national_numbers': [
            {'prefixes': ['6a'], 'length': 9}
          ]
        }),
        ['phone.national_numbers[0].prefixes[0]']);
    expect(phoneBlockErrors({...cm, 'national_example': '7 90 00 00 01'}), ['phone.national_example']);
    expect(phoneBlockErrors({'calling_code': '237', 'national_pattern': r'^6\d{8}$'}), contains('phone.national_pattern'));
    expect(
        phoneBlockErrors({
          'calling_code': '237',
          'national_numbers': [
            {'prefixes': ['6'], 'length': 9.0}
          ]
        }),
        isEmpty,
        reason: '9.0 is an integer, as in JavaScript');
  });

  group('countryPhoneOf / countryPhones (E02 list)', () {
    test('only country packs carry phone rules', () {
      final global = ParamPack.fromJson({'pack': 'global.core', 'version': '1.0.0', 'level': 'global', 'objects': const [], 'phone': cm});
      expect(countryPhoneOf(global), isNull);
      expect(countryPhoneOf(pays('CM', '1.0.0', cm))!.dialCode, '+237');
    });

    test('one entry per country, from its latest pack version, sorted; packs without phone block are left out', () {
      final list = countryPhones([
        pays('SN', '1.0.0'),
        pays('CM', '1.0.0', {...cm, 'calling_code': '999'}),
        pays('CM', '1.1.0', cm),
        pays('BJ', '1.0.0', {
          'calling_code': '229',
          'national_numbers': [
            {'prefixes': ['9'], 'length': 8}
          ]
        }),
      ]);
      expect([for (final p in list) '${p.country} ${p.dialCode}'], ['BJ +229', 'CM +237']);
    });

    test('nothing installed: no country', () => expect(countryPhones(const []), isEmpty));
  });

  test('the shipped country packs declare a usable phone block (packages/params)', () {
    final dir = Directory('$kParamsRoot/packs');
    final packs = [
      for (final f in dir.listSync().whereType<File>().where((f) => f.path.endsWith('.json')))
        ParamPack.fromJson(jsonDecode(f.readAsStringSync()) as Map<String, dynamic>)
    ].where((p) => p.level == 'pays').toList();
    expect(packs, isNotEmpty);
    for (final pack in packs) {
      expect(phoneBlockErrors(pack.raw['phone']), isEmpty, reason: pack.code);
      final phone = countryPhoneOf(pack)!;
      final example = phone.nationalExample!;
      expect(toE164(example, phone), '+${phone.callingCode}${example.replaceAll(' ', '')}');
    }
  });
}
