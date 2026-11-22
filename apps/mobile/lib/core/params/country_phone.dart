// Phone rules of a country, read from the `phone` block of its country pack
// (packages/params/ENGINES.md §3, vectors/phone.json). Same rules as
// apps/api/src/params/phone.ts and apps/api/src/common/text.ts (RG-PAR-02):
// the app knows no country and no calling code by itself.
//
// The block is declarative (prefixes and lengths): no regular expression from
// a pack is ever compiled or run, so a pack cannot freeze E02 (revue v6 M1).

import 'resolution.dart';

const _maxRules = 20;
const _maxPrefixes = 100;
const _minLength = 4;

/// E.164: at most 15 digits, calling code included.
const _e164MaxDigits = 15;
final _e164 = RegExp(r'^\+[1-9][0-9]{7,14}$');
final _separators = RegExp(r'[\s.-]');

class NationalRule {
  const NationalRule(this.prefixes, this.length);
  final List<String> prefixes;
  final int length;

  bool matches(String digits) => digits.length == length && prefixes.any(digits.startsWith);
}

class CountryPhone {
  const CountryPhone({
    required this.country,
    required this.callingCode,
    required this.nationalNumbers,
    this.nationalExample,
  });

  /// ISO 3166-1 alpha-2 code of the pack (`country`).
  final String country;

  /// ITU calling code, digits only (e.g. "237").
  final String callingCode;

  /// National numbers: one rule's length and one of its prefixes.
  final List<NationalRule> nationalNumbers;

  /// Example shown as a hint, or null.
  final String? nationalExample;

  /// `+<calling code>` as displayed next to the number.
  String get dialCode => '+$callingCode';

  bool isNational(String digits) => nationalNumbers.any((r) => r.matches(digits));
}

bool _isDigits(String s) => s.isNotEmpty && s.codeUnits.every((c) => c >= 0x30 && c <= 0x39);

/// Integer value of a JSON number (9 or 9.0, as JavaScript's Number.isInteger), else null.
int? _integer(Object? v) => v is num && v.isFinite && v == v.roundToDouble() ? v.toInt() : null;

/// Problems of a `phone` block (paths as the API `phoneBlockErrors`); empty when usable.
List<String> phoneBlockErrors(Object? block) {
  if (block == null) return const ['phone'];
  if (block is! Map) return const ['phone'];
  final out = <String>[];
  final cc = block['calling_code'];
  final ccOk = cc is String && cc.length <= 3 && _isDigits(cc) && cc[0] != '0';
  if (!ccOk) out.add('phone.calling_code');
  if (block.containsKey('national_pattern')) out.add('phone.national_pattern');
  final rules = block['national_numbers'];
  if (rules is! List || rules.isEmpty || rules.length > _maxRules) {
    out.add('phone.national_numbers');
    return out;
  }
  final maxLength = _e164MaxDigits - (ccOk ? cc.length : 1);
  for (var i = 0; i < rules.length; i++) {
    final rp = 'phone.national_numbers[$i]';
    final r = rules[i];
    if (r is! Map) {
      out.add(rp);
      continue;
    }
    final len = _integer(r['length']);
    final lenOk = len != null && len >= _minLength && len <= maxLength;
    if (!lenOk) out.add('$rp.length');
    final prefixes = r['prefixes'];
    if (prefixes is! List || prefixes.isEmpty || prefixes.length > _maxPrefixes) {
      out.add('$rp.prefixes');
      continue;
    }
    for (var j = 0; j < prefixes.length; j++) {
      final p = prefixes[j];
      if (p is! String || !_isDigits(p) || (lenOk && p.length > len)) out.add('$rp.prefixes[$j]');
    }
  }
  if (out.isEmpty && block['national_example'] is String) {
    final digits = (block['national_example'] as String).replaceAll(RegExp(r'\s'), '');
    if (!_isDigits(digits) || !_rulesOf(block).any((r) => r.matches(digits))) out.add('phone.national_example');
  }
  return out;
}

List<NationalRule> _rulesOf(Map block) => [
      for (final r in block['national_numbers'] as List)
        NationalRule([for (final p in (r as Map)['prefixes'] as List) p as String], _integer(r['length'])!)
    ];

/// The checked phone [block] of [country], or null when absent/unusable. A
/// wrong example is dropped, it does not make the block unusable.
CountryPhone? countryPhoneOfBlock(String country, Object? block) {
  final errors = phoneBlockErrors(block);
  if (errors.any((e) => e != 'phone.national_example')) return null;
  final b = block as Map;
  final ex = b['national_example'];
  return CountryPhone(
    country: country,
    callingCode: b['calling_code'] as String,
    nationalNumbers: _rulesOf(b),
    nationalExample: errors.isEmpty && ex is String ? ex : null,
  );
}

/// The checked `phone` block of a country pack, or null when absent/unusable.
CountryPhone? countryPhoneOf(ParamPack pack) {
  final country = pack.country;
  if (pack.level != 'pays' || country == null) return null;
  return countryPhoneOfBlock(country, pack.raw['phone']);
}

/// Countries offered for a phone number: one entry per installed country pack
/// (its latest version, as [latestCountryPack]) that declares a usable phone
/// block, sorted by country code. No country is ever added by the code.
List<CountryPhone> countryPhones(Iterable<ParamPack> packs) {
  final countries = <String>{
    for (final p in packs)
      if (p.level == 'pays' && p.country != null) p.country!
  };
  final out = <CountryPhone>[];
  for (final c in countries) {
    final pack = latestCountryPack(packs, c);
    final phone = pack == null ? null : countryPhoneOf(pack);
    if (phone != null) out.add(phone);
  }
  out.sort((a, b) => a.country.compareTo(b.country));
  return out;
}

/// E.164 form of a typed number, or null (same rule as the API `phoneToE164`):
/// separators removed; `+…` kept; `00…` becomes `+…` (never a national
/// number); digits only forming a national number of [phone] get its calling
/// code. The result must be E.164.
String? toE164(String typed, CountryPhone? phone) {
  final s = typed.replaceAll(_separators, '');
  String? out;
  if (s.startsWith('+')) {
    out = s;
  } else if (s.startsWith('00')) {
    out = '+${s.substring(2)}';
  } else if (phone != null && _isDigits(s) && phone.isNational(s)) {
    out = '+${phone.callingCode}$s';
  }
  return out != null && _e164.hasMatch(out) ? out : null;
}
