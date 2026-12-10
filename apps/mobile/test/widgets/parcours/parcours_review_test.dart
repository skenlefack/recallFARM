// ME-PARC-01 — contre-relecture : tâche indispensable sans report permis, libellés du menu de ligne, motif
// `erreur_de_saisie` jamais proposé, lecture seule mais reportable, ancre cible dans les bornes ou refusée.
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/features/parcours/parcours_models.dart';

import 'parcours_support.dart';

Finder _btn(String label) => find.widgetWithText(TextButton, label);

void main() {
  setUpAll(setUpParcours);
  tearDownAll(tearDownParcours);

  testWidgets("indispensable, report impossible, annulation 'permise' par le dépôt : ni menu ni Annuler", (t) async {
    final task = mk('v#2', 'Vaccin', TaskStatusKind.aFaire, kToday, critical: true, postpone: false, cancel: true);
    final plan = PlanView(
      batchTitle: 'B',
      subtitle: 's',
      today: kToday,
      dayNumber: 1,
      totalDays: 45,
      phaseName: 'D',
      phases: const [PlanPhase('D', PhaseState.current)],
      todayTasks: [task],
    );
    await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository(plan: plan, taskValue: task));
    expect(find.byTooltip('Reporter ou annuler'), findsNothing);
    expect(find.byTooltip('Reporter'), findsNothing);
    expect(find.byIcon(Icons.more_vert), findsNothing);
    await t.tap(find.text('Vaccin'));
    await t.pumpAndSettle();
    expect(find.textContaining('Annuler'), findsNothing);
    expect(find.text('Reporter'), findsNothing);
  });

  testWidgets("menu de ligne : 'Reporter' sans annulation possible, 'Reporter ou annuler' sinon", (t) async {
    await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository());
    expect(find.byTooltip('Reporter'), findsWidgets); // tâches indispensables
    expect(find.byTooltip('Reporter ou annuler'), findsWidgets); // tâches normales
  });

  testWidgets("erreur_de_saisie n'est jamais proposé en report ni en annulation", (t) async {
    final base = taskLitiere();
    final task = PlanTask(
      key: base.key,
      title: base.title,
      status: base.status,
      dueDate: base.dueDate,
      windowStart: base.windowStart,
      windowEnd: base.windowEnd,
      canComplete: true,
      canPostpone: true,
      canCancel: true,
      postponeFrom: '2026-12-11',
      postponeTo: '2027-01-14',
      postponeReasons: const [ReasonOption('erreur_de_saisie', ''), ReasonOption('meteo', '')],
      cancelReasons: const [ReasonOption('erreur_de_saisie', ''), ReasonOption('lot_vendu', '')],
    );
    await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: task));
    await t.tap(_btn('Reporter'));
    await t.pumpAndSettle();
    expect(find.text('Erreur de saisie'), findsNothing);
    expect(find.text('Pluie ou météo'), findsOneWidget);
    await t.tap(find.text('Annuler'));
    await t.pumpAndSettle();
    expect(find.text('Erreur de saisie'), findsNothing);
    expect(find.text('Lot vendu'), findsOneWidget);
  });

  testWidgets("lecture seule mais reportable : pas de message 'plus à faire'", (t) async {
    final task = mk('x#2', 'Relevé', TaskStatusKind.aFaire, kToday, complete: false, postpone: true, cancel: false);
    await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: task));
    expect(find.textContaining('plus à faire'), findsNothing);
    expect(find.text("C'est fait"), findsNothing);
    expect(find.text('Reporter'), findsOneWidget);
  });

  testWidgets('ancre cible : jour 0 du moteur affiché ; hors bornes refusé avec son texte', (t) async {
    final repo = FakeParcoursRepository();
    await pumpParcours(t, '/parcours/start/$kBatch?ref=embouche_120j%401&anchor=cible', repo: repo);
    await t.tap(find.text('Choisir une date'));
    await t.pumpAndSettle();
    await t.tap(find.descendant(of: find.byType(DatePickerDialog), matching: find.text('20')));
    await t.tap(find.text('OK'));
    await t.pumpAndSettle();
    // Le dépôt (moteur) a calculé le jour 0 (10 déc., dans les bornes -30 / +90) ; l'écran l'affiche tel quel.
    expect(find.textContaining('Le lot démarre le'), findsOneWidget);
    repo.refuse = const ParcoursRefused('hors_bornes');
    await t.enterText(find.byType(TextField), '40');
    await t.pump();
    await t.tap(find.text('Commencer le lot'));
    await t.pumpAndSettle();
    expect(find.text('Date de démarrage hors des limites permises.'), findsOneWidget);
  });
}
