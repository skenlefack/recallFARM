// D-15: one long format for the dates of the rights (trial last day, purge notice), fr and en.
import 'package:flutter_test/flutter_test.dart';
import 'package:intl/date_symbol_data_local.dart';
import 'package:recallfarm/features/access/rights_date.dart';

void main() {
  setUpAll(() async {
    await initializeDateFormatting('fr');
    await initializeDateFormatting('en');
  });
  test('long format, fr and en', () {
    expect(rightsDate('2026-12-13', 'fr'), '13 décembre 2026');
    expect(rightsDate('2026-12-13', 'en'), 'December 13, 2026');
  });
  test('null and unreadable', () {
    expect(rightsDate(null, 'fr'), '—');
    expect(rightsDate('n/a', 'fr'), 'n/a');
  });
}
