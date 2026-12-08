// Onboarding: the action button never stays locked (E03 consents, E04 farm), and the
// back arrow of the shared scaffold has a spoken label (ENF accessibilite, WCAG 4.1.2).
import 'dart:convert';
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
    expect(rig.session.consentsDoneCalls, 1);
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
    expect(rig.session.farms, hasLength(1));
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
    expect(rig.session.consentsDoneCalls, 0);
    expect(rig.session.farms, isEmpty);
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
    expect(rig.session.consentsDoneCalls, 0);
    expect(rig.session.farms, isEmpty);
    expect(lastButton(t).busy, isFalse);
    expect(lastButton(t).onPressed, isNotNull);
  });

  testWidgets('E03: consents already known (read at sign-in) are shown ticked', (t) async {
    final rig = Rig();
    rig.session.memberships = [orgMembership()];
    rig.db.kv['consents'] = jsonEncode({'cgu_confidentialite': true, 'partage_veterinaire@$kOrgId': true});
    await pumpScreen(t, const ConsentsScreen(), rig);
    await t.pumpAndSettle();
    final boxes = t.widgetList<CheckboxListTile>(find.byType(CheckboxListTile)).map((c) => c.value).toList();
    expect(boxes.take(3), [true, true, false]);
  });

  Rig partialFailureRig() {
    final db = _FailingDb()..failTasksOnce = true..failFarms = false;
    db.seed('param_packs', [
      for (final c in const ['global.core', 'filiere.volaille', 'filiere.canin', 'pays.CM'])
        {'id': '$c@1', 'content': File('assets/packs/$c.json').readAsStringSync()}
    ]);
    return Rig(db: db);
  }

  Future<void> fillAndSave(WidgetTester t) async {
    await t.pumpAndSettle();
    await t.tap(find.byType(DropdownButtonFormField<String>));
    await t.pumpAndSettle();
    await t.tap(find.text('Cameroun').last);
    await t.pumpAndSettle();
    await t.enterText(find.byType(TextFormField).first, 'Ferme de Mfou');
    await t.ensureVisible(find.byType(PillButton).last);
    await t.tap(find.byType(PillButton).last);
    await t.pumpAndSettle();
  }

  void expectOneCleanSet(Rig rig) {
    final farms = rig.db.tables['farms']!.where((f) => f['name'] == 'Ferme de Mfou');
    expect(farms, hasLength(1), reason: 'same farm id on retry');
    final templates = rig.resolution.ofKind('task_template').length;
    final tasks = rig.db.tables['tasks'] ?? const [];
    expect(templates, greaterThan(1));
    // exactly what an attempt without failure creates: one task per template, none duplicated
    expect(tasks, hasLength(templates));
    expect({for (final x in tasks) x['template_id']}, hasLength(templates));
    expect({for (final x in tasks) x['id']}, hasLength(templates));
    for (final x in tasks) {
      expect(x['id'], matches(RegExp(r'^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$')), reason: 'UUID v4');
      expect(x['farm_id'], farms.single['id']);
    }
    expect(rig.db.kv['farm_setup_draft'], isNull, reason: 'draft erased after success');
  }

  testWidgets('E04: after a partial failure, retrying creates one farm and one task per template', (t) async {
    final rig = partialFailureRig();
    await pumpScreen(t, const FarmSetupScreen(), rig);
    await fillAndSave(t);
    expect(find.text('Une erreur est survenue.'), findsOneWidget);
    expect(rig.db.kv['farm_setup_draft'], isNotNull);
    await t.pump(const Duration(seconds: 5)); // the snackbar hides the button
    await t.pumpAndSettle();
    await t.tap(find.byType(PillButton).last); // retry
    await t.pumpAndSettle();
    expectOneCleanSet(rig);
    expect(rig.session.farms, hasLength(1));
  });

  testWidgets('E04: the id draft survives a rebuilt screen (app killed): same farm, same tasks', (t) async {
    final rig = partialFailureRig();
    await pumpScreen(t, const FarmSetupScreen(), rig);
    await fillAndSave(t);
    final draftId = (jsonDecode(rig.db.kv['farm_setup_draft']!) as Map)['farm_id'];
    await t.pumpWidget(const SizedBox()); // the screen, its state and its providers are gone
    final farmsBefore = rig.db.tables['farms']!.toList(); // what the first attempt already wrote
    final rig2 = Rig(db: rig.db); // new app run, same database
    rig2.db.tables['farms'] = farmsBefore;
    await pumpScreen(t, const FarmSetupScreen(), rig2);
    await fillAndSave(t);
    expectOneCleanSet(rig2);
    expect(rig2.session.farms, [draftId]);
  });

  testWidgets('E04: killed between setFarm and the draft erasure, the next launch creates no second farm', (t) async {
    // Order of the end of the save: setFarm first, then the draft is erased. Interruption simulated after setFarm
    // (farm set on the session, draft still there).
    final rig = partialFailureRig();
    (rig.db as _FailingDb).failTasksOnce = false;
    await pumpScreen(t, const FarmSetupScreen(), rig);
    await fillAndSave(t);
    final draftId = (jsonDecode(rig.db.kv['farm_setup_draft'] ?? 'null') as Map?)?['farm_id'] ?? rig.session.farms.single;
    // put the interruption back: draft present, session has the farm
    rig.db.kv['farm_setup_draft'] = jsonEncode({'farm_id': draftId, 'task_ids': <String, String>{}});
    await t.pumpWidget(const SizedBox());
    final farms = rig.db.tables['farms']!.toList();
    final tasks = (rig.db.tables['tasks'] ?? const []).toList();
    final rig2 = Rig(db: rig.db);
    rig2.db.tables['farms'] = farms;
    rig2.session.farmId = draftId as String;
    await pumpScreen(t, const FarmSetupScreen(), rig2);
    await fillAndSave(t);
    expect(rig2.db.tables['farms']!.where((f) => f['name'] == 'Ferme de Mfou'), hasLength(1));
    expect((rig2.db.tables['tasks'] ?? const []), hasLength(tasks.length), reason: 'no second set of tasks');
    expect(rig2.db.kv['farm_setup_draft'], isNull, reason: 'draft erased');
    expect(rig2.session.farms, isEmpty, reason: 'setFarm is not called again: the farm is already the session');
  });

  testWidgets('E04: setFarm interrupted (killed) keeps the draft; the next launch reuses the same farm id', (t) async {
    final rig = partialFailureRig();
    (rig.db as _FailingDb).failTasksOnce = false;
    rig.session.failSetFarm = true;
    await pumpScreen(t, const FarmSetupScreen(), rig);
    await fillAndSave(t);
    final draftId = (jsonDecode(rig.db.kv['farm_setup_draft']!) as Map)['farm_id'];
    await t.pumpWidget(const SizedBox());
    final farms = rig.db.tables['farms']!.toList();
    final rig2 = Rig(db: rig.db);
    rig2.db.tables['farms'] = farms;
    await pumpScreen(t, const FarmSetupScreen(), rig2);
    await fillAndSave(t);
    expect(rig2.db.tables['farms']!.where((f) => f['name'] == 'Ferme de Mfou'), hasLength(1), reason: 'same id, upsert');
    expect(rig2.session.farms, [draftId]);
    expect(rig2.db.kv['farm_setup_draft'], isNull);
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
    await t.tap(find.byIcon(Icons.arrow_back));
    expect(backs, 1);
    handle.dispose();
  });
}

/// A database whose writes fail (disk full, corrupted row...).
class _FailingDb extends FakeDb {
  bool failFarms = true;
  bool failTasksOnce = false;

  @override
  Future<Map<String, dynamic>> saveLocal(String table, Map<String, dynamic> input) async {
    if (table == 'farms' && failFarms) throw StateError('disk full');
    if (table == 'tasks' && failTasksOnce && (tables['tasks']?.length ?? 0) == 1) {
      failTasksOnce = false; // fails on the 2nd task: partial failure
      throw StateError('disk full');
    }
    return super.saveLocal(table, input);
  }

  @override
  Future<void> setKvJson(String key, Object? value, {bool notify = true}) async {
    if (key == 'consents') throw StateError('disk full');
    return super.setKvJson(key, value, notify: notify);
  }

  // The consent state and its POST are written in one transaction (LocalDb.setKvAndQueueAction).
  @override
  Future<void> setKvAndQueueAction(String key, String? value, String method, String path,
      [Map<String, dynamic>? body]) async {
    if (key == 'consents') throw StateError('disk full');
    return super.setKvAndQueueAction(key, value, method, path, body);
  }
}
