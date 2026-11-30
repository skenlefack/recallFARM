/// Strict date reading of the expression engine (EXPRESSIONS.md, "Dates"; RG-PAR-02). Twin of
/// apps/api/src/params/expr/dates.ts: same grammar, same arithmetic, no DateTime.tryParse.
///
/// Accepted, and nothing else:
///   YYYY-MM-DD
///   YYYY-MM-DDTHH:MM[:SS[.f{1,6}]](Z|+HH:MM|-HH:MM)
/// with a real calendar check (month 01-12, day of the month, leap years, hour 00-23, minutes and seconds 00-59,
/// offset hour 00-23 and minutes 00-59). Years 0000-9999, proleptic Gregorian calendar.
library;

/// Microseconds in a day.
const int _dayUs = 86400000000;

/// A read date. [day]: days from 1970-01-01 of the date WRITTEN in the first 10 characters; [us]: microseconds of
/// the written time of day minus the offset (may be negative or exceed a day). Instant = day * day_us + us.
class ExprInstant {
  const ExprInstant(this.day, this.us);
  final int day;
  final int us;
}

/// Floor division (Dart `%` is already the non-negative remainder for a positive divisor).
int _fdiv(int a, int b) => (a - a % b) ~/ b;

/// Days from 1970-01-01 of a civil date (H. Hinnant, days_from_civil).
int daysFromCivil(int y0, int m, int d) {
  final y = m <= 2 ? y0 - 1 : y0;
  final era = _fdiv(y, 400);
  final yoe = y - era * 400;
  final mp = (m + 9) % 12;
  final doy = (153 * mp + 2) ~/ 5 + d - 1;
  final doe = yoe * 365 + yoe ~/ 4 - yoe ~/ 100 + doy;
  return era * 146097 + doe - 719468;
}

/// `YYYY-MM-DD` of a day number (H. Hinnant, civil_from_days).
String civilFromDays(int z0) {
  final z = z0 + 719468;
  final era = _fdiv(z, 146097);
  final doe = z - era * 146097;
  final yoe = (doe - doe ~/ 1460 + doe ~/ 36524 - doe ~/ 146096) ~/ 365;
  final doy = doe - (365 * yoe + yoe ~/ 4 - yoe ~/ 100);
  final mp = (5 * doy + 2) ~/ 153;
  final d = doy - (153 * mp + 2) ~/ 5 + 1;
  final m = mp < 10 ? mp + 3 : mp - 9;
  final y = yoe + era * 400 + (m <= 2 ? 1 : 0);
  return '${y.toString().padLeft(4, '0')}-${m.toString().padLeft(2, '0')}-${d.toString().padLeft(2, '0')}';
}

/// First and last day accepted by the grammar (0000-01-01, 9999-12-31).
final int exprMinDay = daysFromCivil(0, 1, 1);
final int exprMaxDay = daysFromCivil(9999, 12, 31);

bool _isLeap(int y) => y % 4 == 0 && (y % 100 != 0 || y % 400 == 0);

int _daysInMonth(int y, int m) {
  if (m == 2) return _isLeap(y) ? 29 : 28;
  return m == 4 || m == 6 || m == 9 || m == 11 ? 30 : 31;
}

/// ASCII digit at [i] (0-9), or -1 (outside the string or any other character).
int _digitAt(String s, int i) {
  if (i >= s.length) return -1;
  final c = s.codeUnitAt(i);
  return c >= 48 && c <= 57 ? c - 48 : -1;
}

/// Value of the [n] ASCII digits from [i], or -1.
int _digits(String s, int i, int n) {
  var v = 0;
  for (var k = 0; k < n; k++) {
    final x = _digitAt(s, i + k);
    if (x < 0) return -1;
    v = v * 10 + x;
  }
  return v;
}

/// Character at [i], or '' outside the string (TS `s[i]` is undefined there).
String _at(String s, int i) => i < s.length ? s[i] : '';

/// Day number of a `YYYY-MM-DD` at the start of [s], or null (calendar checked).
int? _readYmd(String s) {
  final y = _digits(s, 0, 4);
  final m = _digits(s, 5, 2);
  final d = _digits(s, 8, 2);
  if (y < 0 || m < 0 || d < 0 || _at(s, 4) != '-' || _at(s, 7) != '-') return null;
  if (m < 1 || m > 12 || d < 1 || d > _daysInMonth(y, m)) return null;
  return daysFromCivil(y, m, d);
}

/// Offset in minutes of `Z` or `±HH:MM` from [i] to the end of [s], or null.
int? _readOffset(String s, int i) {
  if (_at(s, i) == 'Z') return s.length == i + 1 ? 0 : null;
  final c = _at(s, i);
  final sign = c == '+' ? 1 : c == '-' ? -1 : 0;
  if (sign == 0 || s.length != i + 6 || _at(s, i + 3) != ':') return null;
  final h = _digits(s, i + 1, 2);
  final m = _digits(s, i + 4, 2);
  if (h < 0 || m < 0 || h > 23 || m > 59) return null;
  return sign * (h * 60 + m);
}

/// Reads a date of the grammar; null for anything else.
ExprInstant? parseExprDate(String s) {
  final day = _readYmd(s);
  if (day == null) return null;
  if (s.length == 10) return ExprInstant(day, 0);
  if (_at(s, 10) != 'T' || _at(s, 13) != ':') return null;
  final hh = _digits(s, 11, 2);
  final mm = _digits(s, 14, 2);
  var i = 16;
  var ss = 0;
  var frac = 0;
  if (_at(s, i) == ':') {
    ss = _digits(s, i + 1, 2);
    i += 3;
    if (_at(s, i) == '.') {
      var n = 0;
      i++;
      while (_digitAt(s, i) >= 0) {
        frac = frac * 10 + _digitAt(s, i);
        n++;
        i++;
      }
      if (n == 0 || n > 6) return null;
      for (var k = n; k < 6; k++) {
        frac *= 10;
      }
    }
  }
  if (hh < 0 || mm < 0 || ss < 0 || hh > 23 || mm > 59 || ss > 59) return null;
  final off = _readOffset(s, i);
  if (off == null) return null;
  return ExprInstant(day, ((hh * 60 + mm - off) * 60 + ss) * 1000000 + frac);
}

/// True when [s] is exactly a `YYYY-MM-DD` of an existing day.
bool isExprYmd(String s) => s.length == 10 && _readYmd(s) != null;

/// Whole days from [a] to [b], instants compared, truncated toward zero.
int daysBetweenInstants(ExprInstant a, ExprInstant b) {
  final du = b.us - a.us;
  final r = du % _dayUs; // in [0, day_us)
  var q = b.day - a.day + (du - r) ~/ _dayUs;
  if (q < 0 && r != 0) q += 1;
  return q;
}

/// `YYYY-MM-DD` of the written day of [a] shifted by the integer [n] (a double, possibly infinite); null outside
/// 0000-01-01..9999-12-31. The range is checked on the double, before any conversion to int.
String? addDaysTo(ExprInstant a, double n) {
  final day = a.day + n;
  if (day < exprMinDay || day > exprMaxDay) return null;
  return civilFromDays(day.toInt());
}
