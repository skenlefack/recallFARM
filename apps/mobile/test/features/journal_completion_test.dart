// The completion segments of the journal evaluate visibility with the journal context (its date as `now`),
// not with the device day (fix/P2-v6-mobile-socle2).
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/form_engine.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/journal/journal_screen.dart';

void main() {
  tearDown(() => Dates.clock = DateTime.now);

  final engine = FormEngine(FormSpec.fromJson({
    'kind': 'form',
    'code': 'f',
    'applies_to': 'daily_log',
    'fields': [
      {'code': 'feed_kg', 'type': 'number'},
      {'code': 'eggs', 'type': 'integer', 'visible_if': 'age_days(subject.start_date) >= 10'},
    ],
  }));
  const values = {'feed_kg': 12};
  const subject = {'start_date': '2026-01-01'};

  test('journal date as now: the field it shows counts, whatever the device day', () {
    Dates.clock = () => DateTime(2026, 1, 3); // device day: eggs hidden
    expect(journalCompletion(engine, values, {'now': '2026-01-20', 'subject': subject}), 2); // 1 of 2 visible
    expect(journalCompletion(engine, values, {'now': '2026-01-05', 'subject': subject}), 3); // 1 of 1 visible
    // without the journal context, the device day decides (the defect fixed here)
    expect(journalCompletion(engine, values, {'subject': subject}), 3);
  });
}
