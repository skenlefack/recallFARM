// ME-PARC-01 — captures dorées des écrans parcours à 360x640 (M00 à M07, M11, M12 ; M04 = plan à 1,3x).
// Les images de référence se produisent sous Linux (image CI), jamais sous Windows :
//   docker run --rm -v "$PWD:/w" -w /w/apps/mobile ghcr.io/cirruslabs/flutter:3.38.3 \
//     flutter test --update-goldens test/widgets/parcours/parcours_golden_test.dart
// Tant qu'une image n'existe pas, la comparaison est passée hors Linux (avertissement) ; sous Linux (CI) elle échoue.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/features/parcours/parcours_models.dart';

import 'parcours_support.dart';

Future<void> _golden(WidgetTester t, String name) async {
  expect(t.takeException(), isNull, reason: 'aucun débordement sur $name');
  final file = File('test/widgets/parcours/goldens/$name.png');
  final strict = Platform.isLinux || Platform.environment['RF_GOLDENS_STRICT'] == 'true';
  if (!file.existsSync() && !strict && !autoUpdateGoldenFiles) {
    debugPrint('AVERTISSEMENT golden $name : image de référence absente, à produire sous Linux.');
    return;
  }
  await expectLater(find.byType(MaterialApp), matchesGoldenFile('goldens/$name.png'));
}

const _size = Size(360, 640);

void main() {
  setUpAll(setUpParcours);
  tearDownAll(tearDownParcours);

  testWidgets('M00 légende des statuts', (t) async {
    await pumpParcours(t, '/parcours/legend', repo: FakeParcoursRepository(), size: _size);
    await _golden(t, 'M00_legende');
  });

  testWidgets('M01 choix du parcours', (t) async {
    await pumpParcours(t, '/parcours/choose/$kBatch', repo: FakeParcoursRepository(), size: _size);
    await _golden(t, 'M01_choix');
  });

  testWidgets('M02 démarrer la bande', (t) async {
    await pumpParcours(t, '/parcours/start/$kBatch?ref=x', repo: FakeParcoursRepository(), size: _size);
    await _golden(t, 'M02_demarrer');
  });

  testWidgets('M02 démarrer le lot, ancre cible (date visée)', (t) async {
    await pumpParcours(t, '/parcours/start/$kBatch?ref=embouche_120j%401&anchor=cible', repo: FakeParcoursRepository(), size: _size);
    await _golden(t, 'M02_demarrer_cible');
  });

  testWidgets('M03 plan du lot', (t) async {
    await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository(), size: _size);
    await _golden(t, 'M03_plan');
  });

  testWidgets('M04 plan du lot à 1,3x', (t) async {
    await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository(), size: _size, textScale: 1.3);
    await _golden(t, 'M04_plan_1_3x');
  });

  testWidgets('M05 réaliser une tâche hors ligne', (t) async {
    await pumpParcours(t, '/parcours/task/$kBatch/x?label=B03',
        repo: FakeParcoursRepository(),
        size: _size,
        offline: true,
        picker: () async => const ProofPhoto(localPath: '/p.jpg', sizeBytes: 100000));
    await _golden(t, 'M05_realiser_hors_ligne');
  });

  testWidgets('M06 reporter une tâche normale', (t) async {
    await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: taskLitiere()), size: _size);
    await t.tap(find.widgetWithText(TextButton, 'Reporter'));
    await t.pumpAndSettle();
    await _golden(t, 'M06_reporter_normale');
  });

  testWidgets('M07 reporter une tâche indispensable', (t) async {
    await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(), size: _size);
    await t.tap(find.widgetWithText(TextButton, 'Reporter'));
    await t.pumpAndSettle();
    await _golden(t, 'M07_reporter_indispensable');
  });

  testWidgets('M11 aucun parcours', (t) async {
    final repo = FakeParcoursRepository(
        catalogueView: const CatalogueView(status: CatalogueStatus.empty, batchLabel: 'Nouvelle portée · Chiens'));
    await pumpParcours(t, '/parcours/choose/$kBatch', repo: repo, size: _size);
    await _golden(t, 'M11_aucun_parcours');
  });

  testWidgets('M11 parcours pas encore reçus', (t) async {
    final repo = FakeParcoursRepository(catalogueView: const CatalogueView(status: CatalogueStatus.notReceived));
    await pumpParcours(t, '/parcours/choose/$kBatch', repo: repo, size: _size, offline: true);
    await _golden(t, 'M11_pas_recus');
  });

  testWidgets('M12 messages en tête du plan', (t) async {
    final repo = FakeParcoursRepository(
      plan: planB03(notices: const [
        PlanNotice(NoticeKind.settingRefused,
            {'who': 'Coop. avicole de Mfou', 'setting': 'le vide sanitaire', 'locked': '21 jours', 'mine': '14 jours'}),
        PlanNotice(NoticeKind.newVersion, {'change': 'Rappel Newcastle avancé au jour 18'}),
      ]),
    );
    await pumpParcours(t, '/parcours/plan/$kBatch', repo: repo, size: _size);
    await _golden(t, 'M12_messages');
  });
}
