// Phone rules of a country, read from the `phone` block of its country pack
// (packages/params/ENGINES.md §3). Same rules as apps/api/src/params/phone.ts
// (RG-PAR-02): the app knows no country and no calling code by itself.

import 'resolution.dart';

const _patternMaxLength = 64;
final _callingCode = RegExp(r'^[1-9][0-9]{0,2}$');
final _bareAllowed = RegExp(r'^[0-9\[\]{}(),|?-]*$');
final _digitToken = RegExp(r'\\d');
final _hasDigit = RegExp(r'[0-9]|\\d');
final _e164 = RegExp(r'^\+[1-9][0-9]{7,14}$');

/// Longest national number a pack pattern is ever run on (E.164: 15 digits).
const _nationalMaxDigits = 15;

class CountryPhone {
  const CountryPhone({
    required this.country,
    required this.callingCode,
    required this.national,
    this.nationalExample,
  });

  /// ISO 3166-1 alpha-2 code of the pack (`country`).
  final String country;

  /// ITU calling code, digits only (e.g. "237").
  final String callingCode;

  /// Anchored pattern of a national number (digits only).
  final RegExp national;

  /// Example shown as a hint, or null.
  final String? nationalExample;

  /// `+<calling code>` as displayed next to the number.
  String get dialCode => '+$callingCode';
}

/// Why a `phone.national_pattern` is refused, or null when usable. Anchored
/// `^…$`, digits, `\d`, `[ ] - { } , ( ) | ?`, `|` only inside parentheses.
String? nationalPatternError(String pattern) {
  if (pattern.length > _patternMaxLength) return 'motif trop long';
  if (pattern.length < 2 || !pattern.startsWith('^') || !pattern.endsWith(r'$')) {
    return 'motif non ancre (^…\$)';
  }
  final inner = pattern.substring(1, pattern.length - 1);
  final bare = inner.replaceAll(_digitToken, '');
  if (!_bareAllowed.hasMatch(bare)) return 'caractere non autorise';
  if (!_hasDigit.hasMatch(inner)) return 'motif vide';
  var depth = 0;
  for (final ch in bare.split('')) {
    if (ch == '(') {
      depth++;
    } else if (ch == ')') {
      depth--;
    } else if (ch == '|' && depth == 0) {
      return "alternative '|' hors parentheses";
    }
    if (depth < 0) return 'parentheses desequilibrees';
  }
  if (depth != 0) return 'parentheses desequilibrees';
  try {
    RegExp(pattern);
  } on FormatException catch (e) {
    return 'motif invalide : ${e.message}';
  }
  return null;
}

/// The checked `phone` block of a country pack, or null when absent/unusable.
CountryPhone? countryPhoneOf(ParamPack pack) {
  final country = pack.country;
  final b = pack.raw['phone'];
  if (pack.level != 'pays' || country == null || b is! Map) return null;
  final code = b['calling_code'];
  final pattern = b['national_pattern'];
  if (code is! String || !_callingCode.hasMatch(code)) return null;
  if (pattern is! String || nationalPatternError(pattern) != null) return null;
  final national = RegExp(pattern);
  final ex = b['national_example'];
  final example = ex is String && national.hasMatch(ex.replaceAll(RegExp(r'\s'), '')) ? ex : null;
  return CountryPhone(country: country, callingCode: code, national: national, nationalExample: example);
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

/// E.164 form of a typed number, or null when it cannot be one: `+…` and `00…`
/// are taken as international; a national number needs [phone] and must match
/// its national pattern (same rule as the API `normalisePhone`).
String? toE164(String typed, CountryPhone? phone) {
  final s = typed.replaceAll(RegExp(r'[\s.-]'), '');
  String? out;
  if (s.startsWith('+')) {
    out = s;
  } else if (s.startsWith('00')) {
    out = '+${s.substring(2)}';
  } else if (phone != null && s.length <= _nationalMaxDigits && RegExp(r'^[0-9]+$').hasMatch(s) && phone.national.hasMatch(s)) {
    out = '+${phone.callingCode}$s';
  }
  return out != null && _e164.hasMatch(out) ? out : null;
}
