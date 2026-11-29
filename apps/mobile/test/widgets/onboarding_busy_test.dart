// Onboarding: the action button never stays locked (E03 consents, E04 farm), and the
// back arrow of the shared scaffold has a spoken label (ENF accessibilite, WCAG 4.1.2).
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter/semantics.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/widgets/common.dart';
import 'package:recallfarm/features/onboarding/consents_screen.dart';
import 'package:recallfarm/features/onboarding/farm_setup_screen.dart';
import 'package:recallfarm/features/onboarding/onboarding_scaffold.dart';

import 'harness.dart';

PillButton lastButton(WidgetTester t) => t.widget<PillButton>(find.byType(PillButton).last);

void main() {
  testWidgets('E03: after Continue the button is active again (no endless spinner)', (t) async {
    final rig = Rig();
    await pumpScreen(t, const ConsentsScreen(), rig);
    await t.ensureVisible(find.byType(CheckboxListTile).first);
    await t.tap(find.byType(CheckboxListTile).first); // CGU
    await t.pump();
    expect(lastButton(t).onPressed, isNotNull);
    await t.ensureVisible(find.byType(PillButton).last);
    await t.tap(find.byType(PillButton).last);
    await t.pumpAndSettle(); // must terminate
    expect(rig.session.steps, ['consents']);
    expect(lastButton(t).busy, isFalse);
    expect(lastButton(t).onPressed, isNotNull);
    // only the ticked scope is recorded: no implicit refusals
    expect(rig.db.queued.where((q) => q.$2 == '/me/consents'), hasLength(1));
  });

  testWidgets('E04: after Save the button is active again and pumpAndSettle ends', (t) async {
    final rig = Rig();
    rig.db.seed('param_packs', [
      for (final c in const ['global.core', 'filiere.volaille', 'filiere.canin', 'pays.CM'])
        {'id': '$c@1', 'content': File('assets/packs/$c.json').readAsStringSync()}
    ]);
    await pumpScreen(t, const FarmSetupScreen(), rig);
    await t.pumpAndSettle();
    await t.tap(find.byType(DropdownButtonFormField<String>));
    await t.pumpAndSettle();
    await t.tap(find.text('Cameroun').last);
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextFormField).first, 'Ferme de Mfou');
    await t.ensureVisible(find.byType(PillButton).last);
    await t.tap(find.byType(PillButton).last);
    await t.pumpAndSettle(); // used to hang forever
    expect(rig.session.steps.single, startsWith('farm:'));
    expect(rig.db.tables['farms']!.where((f) => f['name'] == 'Ferme de Mfou'), hasLength(1));
    expect(lastButton(t).busy, isFalse);
    expect(lastButton(t).onPressed, isNotNull);
  });

  testWidgets('E03: a failing local write shows a short message and unlocks the button', (t) async {
    final rig = Rig(db: _FailingDb());
    await pumpScreen(t, const ConsentsScreen(), rig);
    await t.ensureVisible(find.byType(CheckboxListTile).first);
    await t.tap(find.byType(CheckboxListTile).first);
    await t.pump();
    await t.ensureVisible(find.byType(PillButton).last);
    await t.tap(find.byType(PillButton).last);
    await t.pumpAndSettle();
    expect(find.text('Une erreur est survenue.'), findsOneWidget);
    expect(rig.session.steps, isEmpty);
    expect(lastButton(t).busy, isFalse);
    expect(lastButton(t).onPressed, isNotNull);
  });

  testWidgets('E04: a failing saveFarm shows a short message and unlocks the button', (t) async {
    final db = _FailingDb();
    final rig = Rig(db: db);
    db.seed('param_packs', [
      for (final c in const ['global.core', 'filiere.volaille', 'filiere.canin', 'pays.CM'])
        {'id': '$c@1', 'content': File('assets/packs/$c.json').readAsStringSync()}
    ]);
    await pumpScreen(t, const FarmSetupScreen(), rig);
    await t.pumpAndSettle();
    await t.tap(find.byType(DropdownButtonFormField<String>));
    await t.pumpAndSettle();
    await t.tap(find.text('Cameroun').last);
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextFormField).first, 'Ferme de Mfou');
    await t.ensureVisible(find.byType(PillButton).last);
    await t.tap(find.byType(PillButton).last);
    await t.pumpAndSettle();
    expect(find.text('Une erreur est survenue.'), findsOneWidget);
    expect(rig.session.steps, isEmpty);
    expect(lastButton(t).busy, isFalse);
    expect(lastButton(t).onPressed, isNotNull);
  });

  testWidgets('back arrow of the onboarding scaffold is announced as "Retour"', (t) async {
    final handle = t.ensureSemantics();
    var backs = 0;
    await pumpScreen(
      t,
      OnboardingScaffold(
        step: 2,
        title: 'T',
        body: const SizedBox(),
        actions: const SizedBox(),
        onBack: () => backs++,
      ),
      Rig(),
    );
    final node = t.getSemantics(find.bySemanticsLabel('Retour'));
    final data = node.getSemanticsData();
    expect(data.label, 'Retour');
    expect(data.flagsCollection.isButton, isTrue);
    expect(data.hasAction(SemanticsAction.tap), isTrue);
    expect(find.bySemanticsLabel('←'), findsNothing);
    await t.tap(find.text('←'));
    expect(backs, 1);
    handle.dispose();
  });
}

/// A database whose writes fail (disk full, corrupted row...).
class _FailingDb extends FakeDb {
  @override
  Future<Map<String, dynamic>> saveLocal(String table, Map<String, dynamic> input) async {
    if (table == 'farms') throw StateError('disk full');
    return super.saveLocal(table, input);
  }

  @override
  Future<void> setKvJson(String key, Object? value) async {
    if (key == 'consents') throw StateError('disk full');
    return super.setKvJson(key, value);
  }
}
