// ME-PARC-02 — captures dorées des écrans M08 (réglages, refus hors bornes, 1,3x), M09 (situation de départ),
// M10 (résultats) et de la tâche personnelle, à 360x640. Les images de référence se produisent sous Linux (image CI),
// jamais sous Windows :
//   docker run --rm -v "$PWD:/w" -w /w/apps/mobile ghcr.io/cirruslabs/flutter:3.38.3 \
//     flutter test --update-goldens test/widgets/parcours/parcours_adjust_golden_test.dart
// Tant qu'une image n'existe pas, la comparaison est passée hors Linux (avertissement) ; sous Linux (CI) elle échoue.
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';

import 'parcours_adjust_support.dart';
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

Future<void> _open(WidgetTester t, String path, {double scale = 1.0, FakeAdjustRepository? repo}) => pumpParcours(t, path,
    repo: FakeParcoursRepository(), adjust: repo ?? FakeAdjustRepository(), adjustRoutes: true, size: _size, textScale: scale);

void main() {
  setUpAll(setUpParcours);
  tearDownAll(tearDownParcours);

  testWidgets('M08 réglages du lot', (t) async {
    await _open(t, '/parcours/settings/$kBatch');
    await _golden(t, 'M08_reglages');
  });

  testWidgets('M08 réglages : saisie hors bornes refusée', (t) async {
    await _open(t, '/parcours/settings/$kBatch');
    await t.enterText(find.byType(TextField).at(1), '9000');
    await t.testTextInput.receiveAction(TextInputAction.done);
    await t.pumpAndSettle();
    await _golden(t, 'M08_reglages_hors_bornes');
  });

  testWidgets('M08 réglages à 1,3x', (t) async {
    await _open(t, '/parcours/settings/$kBatch', scale: 1.3);
    await _golden(t, 'M08_reglages_1_3x');
  });

  testWidgets('M08 journal « Mes changements » déplié', (t) async {
    await _open(t, '/parcours/settings/$kBatch');
    await t.drag(find.byType(ListView).first, const Offset(0, -3000));
    await t.pumpAndSettle();
    await t.tap(find.text('Mes changements · 2'));
    await t.pumpAndSettle();
    await t.drag(find.byType(ListView).first, const Offset(0, -3000));
    await t.pumpAndSettle();
    await _golden(t, 'M08_journal');
  });

  testWidgets('M09 situation de départ', (t) async {
    await _open(t, '/parcours/baseline/$kBatch');
    await _golden(t, 'M09_situation_depart');
  });

  testWidgets('M10 résultats', (t) async {
    await _open(t, '/parcours/results/$kBatch');
    await _golden(t, 'M10_resultats');
  });

  testWidgets('M10 résultats à 1,3x', (t) async {
    await _open(t, '/parcours/results/$kBatch', scale: 1.3);
    await _golden(t, 'M10_resultats_1_3x');
  });

  testWidgets('M10 résultats sans situation de départ', (t) async {
    await _open(t, '/parcours/results/$kBatch', repo: FakeAdjustRepository(impact: impactB03(baseline: false)));
    await _golden(t, 'M10_resultats_sans_depart');
  });

  testWidgets('tâche personnelle', (t) async {
    await _open(t, '/parcours/personal/$kBatch');
    await _golden(t, 'M03_tache_personnelle');
  });
}
