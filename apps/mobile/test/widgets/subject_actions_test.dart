// EF-CHE-01 « Archiver » un lot (E14, status `terminee`, Q-MOBFIN-E03) and RG-CAN-02 « Ceder » un chien (E30, status
// `cede`, then the sale form); both are entries: locked in read-only.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/theme/typography.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:recallfarm/features/dogs/dog_profile_screen.dart';
import 'package:recallfarm/features/livestock/batch_detail_screen.dart';

import '../features/support.dart';
import 'access_read_only_test.dart' show rigWith, kReadOnlyState;
import 'screens_golden_test.dart' show richRig, kBatchId, kDogId;

void main() {
  setUpAll(() {
    RfType.useBundledFonts = false;
    Dates.clock = () => DateTime(2026, 11, 10, 12);
  });
  tearDownAll(() => Dates.clock = DateTime.now);

  testWidgets('E14 « Archiver »: confirmation, status terminee written through the repository', (t) async {
    final rig = richRig();
    await pumpRouted(t, const BatchDetailScreen(id: kBatchId), rig);
    await t.tap(find.byTooltip('Plus d\'options'));
    await t.pumpAndSettle();
    await t.tap(find.text('Archiver'));
    await t.pumpAndSettle();
    expect(find.text('Archiver le lot Bande A1 ?'), findsOneWidget);
    await t.tap(find.widgetWithText(TextButton, 'Archiver'));
    await t.pumpAndSettle();
    final row = rig.db.tables['batches']!.firstWhere((r) => r['id'] == kBatchId);
    expect(row['status'], 'terminee');
    expect(find.text('Lot archivé.'), findsOneWidget);
  });

  testWidgets('E14 cancel: nothing written', (t) async {
    final rig = richRig();
    await pumpRouted(t, const BatchDetailScreen(id: kBatchId), rig);
    await t.tap(find.byTooltip('Plus d\'options'));
    await t.pumpAndSettle();
    await t.tap(find.text('Archiver'));
    await t.pumpAndSettle();
    await t.tap(find.text('Annuler'));
    await t.pumpAndSettle();
    expect(rig.db.tables['batches']!.firstWhere((r) => r['id'] == kBatchId)['status'], 'en_cours');
  });

  testWidgets('E30 « Ceder »: status cede, then the sale form of this dog', (t) async {
    final rig = richRig();
    final router = await pumpRouted(t, const DogProfileScreen(id: kDogId), rig);
    await t.tap(find.byTooltip('Plus d\'options'));
    await t.pumpAndSettle();
    await t.tap(find.text('Céder'));
    await t.pumpAndSettle();
    expect(find.text('Céder Rex ?'), findsOneWidget);
    await t.tap(find.widgetWithText(TextButton, 'Céder'));
    await t.pumpAndSettle();
    expect(rig.db.tables['dogs']!.firstWhere((r) => r['id'] == kDogId)['status'], 'cede');
    expect(location(router), '/sales/new');
    expect(find.textContaining('subject=dog:$kDogId'), findsOneWidget); // stub of the routed test shows the uri
  });

  testWidgets('read-only: menu of the batch locked; « Ceder » disabled', (t) async {
    await pumpRouted(t, const BatchDetailScreen(id: kBatchId), rigWith(kReadOnlyState));
    final menu = t.widget<PopupMenuButton<String>>(find.byType(PopupMenuButton<String>));
    expect(menu.enabled, isFalse);

    await pumpRouted(t, const DogProfileScreen(id: kDogId), rigWith(kReadOnlyState));
    await t.tap(find.byTooltip('Plus d\'options'));
    await t.pumpAndSettle();
    final item = t.widget<PopupMenuItem<String>>(find.ancestor(of: find.text('Céder'), matching: find.byType(PopupMenuItem<String>)));
    expect(item.enabled, isFalse);
  });
}
