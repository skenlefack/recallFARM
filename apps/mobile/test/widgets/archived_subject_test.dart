// Revue C2 (EF-CHE-01): an archived batch takes no entry (journal, act, sale buttons inactive on E14) and a subject
// asked for in the URL is never silently replaced by another one (E13, E22).
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/health/health_event_form_screen.dart';
import 'package:recallfarm/features/journal/journal_screen.dart';
import 'package:recallfarm/features/livestock/batch_detail_screen.dart';

import '../features/support.dart';
import 'harness.dart';
import 'screens_golden_test.dart' show richRig, kBatchId;

Rig archivedRig() {
  final rig = richRig();
  final row = rig.db.tables['batches']!.firstWhere((r) => r['id'] == kBatchId);
  row['status'] = 'terminee';
  return rig;
}

const kNotActive = 'Ce sujet est archivé ou introuvable : rien ne peut y être saisi.';

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  testWidgets('E14 archived batch: journal, act and sale inactive', (t) async {
    await pumpRouted(t, const BatchDetailScreen(id: kBatchId), archivedRig());
    for (final label in ['Journal du jour', 'Vacciner / soigner', 'Vendre']) {
      final f = find.widgetWithText(PillButton, label);
      if (f.evaluate().isEmpty) continue;
      expect(t.widget<PillButton>(f).onPressed, isNull, reason: label);
    }
    expect(find.byWidgetPredicate((w) => w is PillButton && w.onPressed == null), findsNWidgets(3));
  });

  testWidgets('E13 journal asked for an archived batch: message, no other subject, save inactive', (t) async {
    await pumpRouted(t, const JournalScreen(subjectRef: 'batch:$kBatchId'), archivedRig());
    expect(find.text(kNotActive), findsOneWidget);
    expect(find.textContaining('Rex'), findsNothing);
    final save = t.widget<PillButton>(find.widgetWithText(PillButton, 'Enregistrer'));
    expect(save.onPressed, isNull);
  });

  testWidgets('E22 act asked for an archived batch: message, nothing saved possible', (t) async {
    await pumpRouted(t, const HealthEventFormScreen(subjectRef: 'batch:$kBatchId'), archivedRig());
    expect(find.text(kNotActive), findsOneWidget);
    final save = t.widget<PillButton>(find.widgetWithText(PillButton, 'Enregistrer & programmer le rappel'));
    expect(save.onPressed, isNull);
  });

  testWidgets('E13 without a subject asked: the first active subject, as before', (t) async {
    await pumpRouted(t, const JournalScreen(), archivedRig());
    expect(find.text(kNotActive), findsNothing);
  });
}
