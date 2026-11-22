import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/country_phone.dart';
import 'package:recallfarm/core/params/resolution.dart';

import '../../engines/vectors.dart';

// Same table as apps/api/src/params/phone.spec.ts (RG-PAR-02).
final patterns = <(String, bool)>[
  (r'^6\d{8}$', true),
  (r'^(6|2)\d{8}$', true),
  (r'^[67]\d{7,8}$', true),
  (r'^0?7\d{8}$', true),
  (r'6\d{8}$', false),
  (r'^6\d{8}', false),
  (r'^\w+$', false),
  (r'^6|7$', false),
  (r'^(6\d{8}))$', false),
  (r'^.*$', false),
  (r'^6\d{8}$|^x$', false),
  (r'^(6\d{8}$', false),
  ('^${r'\d' * 40}\$', false),
  (r'^$', false),
  (r'^[9-0]\d{8}$', false),
  (r'^\d+$', false),
];

ParamPack pays(String country, String version, [Object? phone]) => ParamPack.fromJson({
      'pack': 'pays.$country',
      'version': version,
      'level': 'pays',
      'country': country,
      'objects': const [],
      if (phone != null) 'phone': phone,
    });

const cm = {'calling_code': '237', 'national_pattern': r'^6\d{8}$', 'national_example': '6 90 00 00 01'};

void main() {
  group('nationalPatternError / countryPhoneOf (same rules as the API)', () {
    for (final (pattern, ok) in patterns) {
      test('$pattern accepted: $ok', () {
        expect(nationalPatternError(pattern) == null, ok);
        expect(countryPhoneOf(pays('CM', '1.0.0', {'calling_code': '237', 'national_pattern': pattern})) != null, ok);
      });
    }

    test('reads calling code, pattern and example', () {
      final p = countryPhoneOf(pays('CM', '1.0.0', cm))!;
      expect(p.country, 'CM');
      expect(p.dialCode, '+237');
      expect(p.nationalExample, '6 90 00 00 01');
      expect(p.national.hasMatch('690000001'), isTrue);
      expect(p.national.hasMatch('790000001'), isFalse);
    });

    test('drops an example that does not match the pattern', () {
      expect(countryPhoneOf(pays('CM', '1.0.0', {...cm, 'national_example': '7 90 00 00 01'}))!.nationalExample, isNull);
      expect(countryPhoneOf(pays('CM', '1.0.0', {...cm, 'national_example': 12}))!.nationalExample, isNull);
    });

    for (final phone in <Object?>[
      null,
      '237',
      <String, Object>{},
      {'calling_code': 237, 'national_pattern': r'^6\d{8}$'},
      {'calling_code': '0237', 'national_pattern': r'^6\d{8}$'},
      {'calling_code': '2370', 'national_pattern': r'^6\d{8}$'},
      {'calling_code': '+237', 'national_pattern': r'^6\d{8}$'},
      {'calling_code': '237'},
      {'calling_code': '237', 'national_pattern': 5},
    ]) {
      test('no usable phone block: $phone', () => expect(countryPhoneOf(pays('CM', '1.0.0', phone)), isNull));
    }

    test('only country packs carry phone rules', () {
      final global = ParamPack.fromJson({'pack': 'global.core', 'version': '1.0.0', 'level': 'global', 'objects': const [], 'phone': cm});
      expect(countryPhoneOf(global), isNull);
    });
  });

  group('countryPhones (E02 list)', () {
    test('one entry per country, from its latest pack version, sorted; packs without phone block are left out', () {
      final list = countryPhones([
        pays('SN', '1.0.0'),
        pays('CM', '1.0.0', {...cm, 'calling_code': '999'}),
        pays('CM', '1.1.0', cm),
        pays('BJ', '1.0.0', {'calling_code': '229', 'national_pattern': r'^\d{8}$'}),
      ]);
      expect([for (final p in list) '${p.country} ${p.dialCode}'], ['BJ +229', 'CM +237']);
    });

    test('nothing installed: no country', () => expect(countryPhones(const []), isEmpty));
  });

  group('toE164 (same rule as API normalisePhone + E164)', () {
    final p = countryPhoneOf(pays('CM', '1.0.0', cm))!;
    test('international numbers are kept, with or without a country', () {
      expect(toE164('+237 690 00 00 01', null), '+237690000001');
      expect(toE164('00221770000001', p), '+221770000001');
      expect(toE164('+0123456789', p), isNull);
    });
    test('national numbers need a country and its national shape', () {
      expect(toE164('6 90 00 00 01', p), '+237690000001');
      expect(toE164('690000001', null), isNull);
      expect(toE164('770000001', p), isNull);
      expect(toE164('69000000', p), isNull);
      expect(toE164('', p), isNull);
    });
    test('never runs the pack pattern on long input', () {
      final greedy = countryPhoneOf(pays('US', '1.0.0', {'calling_code': '1', 'national_pattern': r'^\d{1,40}$'}))!;
      expect(toE164('1' * 40, greedy), isNull);
      expect(toE164('2025550123', greedy), '+12025550123');
    });
  });

  test('the shipped country packs declare a usable phone block (packages/params)', () {
    final dir = Directory('$kParamsRoot/packs');
    final packs = [
      for (final f in dir.listSync().whereType<File>().where((f) => f.path.endsWith('.json')))
        ParamPack.fromJson(jsonDecode(f.readAsStringSync()) as Map<String, dynamic>)
    ].where((p) => p.level == 'pays').toList();
    expect(packs, isNotEmpty);
    for (final pack in packs) {
      final phone = countryPhoneOf(pack);
      expect(phone, isNotNull, reason: pack.code);
      final example = phone!.nationalExample!;
      expect(toE164(example, phone), '+${phone.callingCode}${example.replaceAll(' ', '')}');
    }
  });
}
