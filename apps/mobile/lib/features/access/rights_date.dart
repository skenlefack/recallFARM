import 'package:intl/intl.dart';

/// Long date of a right (trial last day, purge notice « pas avant »), D-15: `13 décembre 2026` / `December 13, 2026`.
/// One format for all the dates of the rights, as in the mock-ups. `—` when [ymd] is null; the raw text if unreadable.
String rightsDate(String? ymd, String lang) {
  if (ymd == null) return '—';
  final d = DateTime.tryParse(ymd); // YYYY-MM-DD
  if (d == null) return ymd;
  return DateFormat.yMMMMd(lang == 'en' ? 'en' : 'fr').format(DateTime(d.year, d.month, d.day));
}
