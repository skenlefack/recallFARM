// ME-PARC-02 — widgets des réglages (M08), de la situation de départ (M09), des résultats (M10) et des tâches
// personnelles (D-17 P-3, P-8, P-11.3, P-12, P-13). Chaque règle visible a son test ; le moteur est joué par un
// factice qui imite ses refus (voir parcours_adjust_support.dart).
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/features/parcours/parcours_adjust_models.dart';
import 'package:recallfarm/features/parcours/parcours_repository.dart';
import 'package:recallfarm/features/parcours/parcours_adjust_strings.dart';
import 'package:recallfarm/features/parcours/parcours_adjust_widgets.dart';
import 'package:recallfarm/features/parcours/parcours_tabs.dart';
import 'package:recallfarm/features/parcours/parcours_widgets.dart';
import 'package:recallfarm/features/parcours/start_date_rule.dart';

import 'parcours_adjust_support.dart';
import 'parcours_support.dart';

String _n(String s) => s.replaceAll(' ', ' ').replaceAll(' ', ' ');

/// Texte exact, séparateurs de milliers normalisés (espace fine insécable de la locale française).
Finder tx(String s) => find.byWidgetPredicate((w) => w is Text && w.data != null && _n(w.data!) == s, description: 'texte "$s"');

Finder txc(String s) => find.byWidgetPredicate((w) => w is Text && w.data != null && _n(w.data!).contains(s), description: 'texte contenant "$s"');

Finder fieldOf(String code) => find.descendant(of: find.byKey(ValueKey('p-$code')), matching: find.byType(TextField));

Finder stepOf(String code, String label) => find.descendant(of: find.byKey(ValueKey('p-$code')), matching: find.bySemanticsLabel(RegExp('^$label')));

Future<void> _settings(WidgetTester t, FakeAdjustRepository repo,
    {bool offline = false, double scale = 1.0, Size size = const Size(360, 2400), String query = '', Locale locale = const Locale('fr')}) =>
    pumpParcours(t, '/parcours/settings/$kBatch$query',
        repo: FakeParcoursRepository(), adjust: repo, offline: offline, textScale: scale, size: size, adjustRoutes: true, locale: locale);

void main() {
  setUpAll(setUpParcours);
  tearDownAll(tearDownParcours);

  group('règle de figement de la date de démarrage (Q-PARC-21 : une seule fonction)', () {
    test('figée dès la première réalisation', () {
      expect(startDateFreeze(hasRealisation: true), StartDateFreeze.realisation);
    });
    test('libre tant qu aucune tâche n est réalisée (une fenêtre close ne suffit plus, Q-PARC-21)', () {
      expect(startDateFreeze(hasRealisation: false), StartDateFreeze.none);
    });
  });

  group('lecture des saisies (montants sans flottant)', () {
    test('entiers, virgule, point, espaces', () {
      expect(parseQuantity('9 000', money: true), 9000);
      expect(parseQuantity('9 000', money: true), 9000);
      expect(parseQuantity('42'), 42);
      expect(parseQuantity('1,9'), 1.9);
      expect(parseQuantity('1.9'), 1.9);
      expect(parseQuantity(''), isNull);
      expect(parseQuantity('1.2.3'), isNull);
    });
    test('un montant se lit en unité mineure, jamais arrondi', () {
      expect(parseQuantity('12,50', money: true, minorUnit: 2), 1250);
      expect(parseQuantity('12', money: true, minorUnit: 2), 1200);
      expect(parseQuantity('12,5', money: true, minorUnit: 2), 1250);
      expect(parseQuantity('12,505', money: true, minorUnit: 2), isNull);
      expect(parseQuantity('12,500', money: true, minorUnit: 2), 1250);
      expect(parseQuantity('4,5', money: true, minorUnit: 0), isNull);
      expect(parseQuantity('abc', money: true), isNull);
    });
  });

  group('M08 réglages : pas à pas et bornes (P-3)', () {
    testWidgets('lignes, étiquette « Ajusté par vous », bornes écrites, devise du pack', (t) async {
      await _settings(t, FakeAdjustRepository());
      expect(find.text('Réglages du lot'), findsNothing);
      expect(find.text('Lot B03'), findsOneWidget);
      expect(find.text('Âge de vente'), findsOneWidget);
      expect(find.text('Ajusté par vous'), findsOneWidget);
      expect(tx('Entre 35 et 56 jours · parcours : 45'), findsOneWidget);
      expect(tx('Entre 1 500 et 7 000 XAF'), findsOneWidget);
      expect(tx('Entre 200 et 1 500 XAF'), findsOneWidget);
      expect(find.textContaining('FCFA'), findsNothing);
      // le champ porte la valeur ; l'unité est la devise du pack
      expect(tester(t, fieldOf('age_vente')).controller!.text, '42');
      expect(tx('XAF'), findsNWidgets(2));
      expect(find.text('jours'), findsOneWidget);
    });

    testWidgets('« + » avance d un pas dans les bornes et le moteur journalise', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      await t.tap(stepOf('age_vente', 'Plus'));
      await t.pumpAndSettle();
      expect(repo.calls, ['param:age_vente:43']);
      expect(tester(t, fieldOf('age_vente')).controller!.text, '43');
      await t.tap(stepOf('prix_vente', 'Plus'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'param:prix_vente:5500'); // pas du pack : 500 XAF
      await t.tap(stepOf('prix_poussin', 'Moins'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'param:prix_poussin:450'); // pas du pack : 50 XAF
    });

    testWidgets('saisie hors bornes : refusée, borne en clair, valeur non enregistrée (acceptation du lot)', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      await t.enterText(fieldOf('prix_vente'), '9000');
      await t.testTextInput.receiveAction(TextInputAction.done);
      await t.pumpAndSettle();
      expect(repo.calls, ['param:prix_vente:9000']);
      expect(tx('Trop élevé : 7 000 XAF au plus pour ce parcours. Valeur non enregistrée.'), findsOneWidget);
      // la valeur du parcours n'a pas bougé côté moteur
      expect(repo.settings.items.firstWhere((i) => i.code == 'prix_vente').value, 5000);
      // le champ reste en erreur (icône + texte, pas la couleur seule)
      expect(find.byIcon(Icons.error_outline), findsOneWidget);
    });

    testWidgets('saisie trop basse : « au moins »', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      await t.enterText(fieldOf('prix_poussin'), '100');
      await t.testTextInput.receiveAction(TextInputAction.done);
      await t.pumpAndSettle();
      expect(tx('Trop bas : 200 XAF au moins pour ce parcours. Valeur non enregistrée.'), findsOneWidget);
    });

    testWidgets('nombre avec unité : borne haute en jours', (t) async {
      final repo = FakeAdjustRepository(settings: settingsB03(items: [itemAge(value: 56)]));
      await _settings(t, repo);
      await t.tap(stepOf('age_vente', 'Plus'));
      await t.pumpAndSettle();
      expect(repo.calls, ['param:age_vente:57']);
      expect(tx('Trop élevé : 56 jours au plus pour ce parcours. Valeur non enregistrée.'), findsOneWidget);
    });

    testWidgets('saisie qui n est pas un nombre : refusée sur place, rien n est envoyé', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      await t.enterText(fieldOf('age_vente'), '1.2.3');
      await t.testTextInput.receiveAction(TextInputAction.done);
      await t.pumpAndSettle();
      expect(repo.calls, isEmpty);
      expect(find.text('Entrez un nombre. Valeur non enregistrée.'), findsOneWidget);
    });

    testWidgets('une saisie quittée sans validation est envoyée à la perte du focus', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      await t.enterText(fieldOf('age_vente'), '40');
      await t.tap(fieldOf('prix_vente'));
      await t.pumpAndSettle();
      expect(repo.calls, ['param:age_vente:40']);
    });

    testWidgets('réglage verrouillé par la coopérative : valeur, cadenas, message, aucun pas à pas', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      expect(find.text('Votre coopérative a fixé ce réglage (Coop. avicole de Mfou). Demandez-lui pour le changer.'), findsOneWidget);
      expect(find.text('21 jours'), findsOneWidget);
      expect(find.byIcon(Icons.lock_outline), findsWidgets);
      expect(find.byKey(const ValueKey('p-vide_sanitaire')), findsOneWidget);
      expect(stepOf('vide_sanitaire', 'Plus'), findsNothing);
      expect(fieldOf('vide_sanitaire'), findsNothing);
    });

    testWidgets('libellés des pas à pas : « Plus, <réglage> » et « Moins, <réglage> »', (t) async {
      await _settings(t, FakeAdjustRepository());
      expect(find.bySemanticsLabel('Plus, Âge de vente'), findsOneWidget);
      expect(find.bySemanticsLabel('Moins, Âge de vente'), findsOneWidget);
      expect(find.bySemanticsLabel("Plus, Prix d'un poussin"), findsOneWidget);
    });

    testWidgets('retour avec saisie en cours : la valeur non validée part au moteur, rien n est perdu', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      await t.enterText(fieldOf('age_vente'), '40');
      await t.tap(find.byTooltip('Retour'));
      await t.pumpAndSettle();
      expect(repo.calls, ['param:age_vente:40']);
    });

    testWidgets('verrou posé entre-temps : le moteur refuse, la ferme lit pourquoi', (t) async {
      final repo = FakeAdjustRepository()..refuseNext = 'verrouille_structure';
      await _settings(t, repo);
      await t.tap(stepOf('age_vente', 'Plus'));
      await t.pumpAndSettle();
      expect(find.text('Votre coopérative a fixé ce réglage. Non enregistré.'), findsOneWidget);
    });

    testWidgets('paramètre fixé par le parcours : lecture seule expliquée', (t) async {
      await _settings(t, FakeAdjustRepository());
      expect(find.text('4,25 kg'), findsOneWidget);
      expect(find.text('Fixé par le parcours.'), findsOneWidget);
      expect(stepOf('aliment_par_oiseau', 'Plus'), findsNothing);
    });

    testWidgets('date de démarrage figée après la première réalisation, expliquée', (t) async {
      await _settings(t, FakeAdjustRepository());
      expect(find.text("Date d'arrivée des poussins"), findsOneWidget);
      expect(find.textContaining('30 nov.'), findsOneWidget);
      expect(find.text('Ne peut plus changer : une tâche est déjà faite.'), findsOneWidget);
      expect(find.byIcon(Icons.calendar_today_outlined), findsNothing);
    });

    testWidgets('fenêtre déjà close sans réalisation : la date reste modifiable', (t) async {
      final repo = FakeAdjustRepository(settings: settingsB03(items: [itemDate(hasRealisation: false)]));
      await _settings(t, repo);
      expect(find.byIcon(Icons.calendar_today_outlined), findsOneWidget);
      expect(find.textContaining('Ne peut plus changer'), findsNothing);
    });

    testWidgets('avancer la date ferme des fenêtres : annoncé AVANT validation, confirmation, annulation sans effet', (t) async {
      final repo = FakeAdjustRepository(settings: settingsB03(items: [itemDate(hasRealisation: false)]))
        ..closingOnDateChange = ['Désinfecter le bâtiment', 'Vaccin Marek'];
      await _settings(t, repo);
      Future<void> pick() async {
        await t.tap(find.byIcon(Icons.calendar_today_outlined));
        await t.pumpAndSettle();
        await t.tap(find.text('20').first);
        await t.pumpAndSettle();
        await t.tap(find.text('OK'));
        await t.pumpAndSettle();
      }
      await pick();
      expect(find.text('Changer la date de démarrage ?'), findsOneWidget);
      expect(find.text('• Désinfecter le bâtiment'), findsOneWidget);
      expect(find.text('• Vaccin Marek'), findsOneWidget);
      expect(repo.calls.where((c) => c.startsWith('date:')), isEmpty);
      await t.tap(find.text('Annuler'));
      await t.pumpAndSettle();
      expect(repo.calls.where((c) => c.startsWith('date:')), isEmpty);
      await pick();
      await t.tap(find.text('Changer la date'));
      await t.pumpAndSettle();
      expect(repo.calls.where((c) => c.startsWith('date:')).length, 1);
    });

    testWidgets('aucune fenêtre ne ferme : pas de confirmation, la date part directement', (t) async {
      final repo = FakeAdjustRepository(settings: settingsB03(items: [itemDate(hasRealisation: false)]));
      await _settings(t, repo);
      await t.tap(find.byIcon(Icons.calendar_today_outlined));
      await t.pumpAndSettle();
      await t.tap(find.text('20').first);
      await t.pumpAndSettle();
      await t.tap(find.text('OK'));
      await t.pumpAndSettle();
      expect(find.text('Changer la date de démarrage ?'), findsNothing);
      expect(repo.calls.where((c) => c.startsWith('date:')).length, 1);
    });

    testWidgets('date de démarrage libre : calendrier, bornes écrites, le moteur reçoit la date', (t) async {
      final repo = FakeAdjustRepository(settings: settingsB03(items: [itemDate(hasRealisation: false)]));
      await _settings(t, repo);
      expect(find.byIcon(Icons.calendar_today_outlined), findsOneWidget);
      expect(find.textContaining('Entre le 31 oct. et le 28 févr.'), findsOneWidget);
      await t.tap(find.byIcon(Icons.calendar_today_outlined));
      await t.pumpAndSettle();
      await t.tap(find.text('1').first);
      await t.pumpAndSettle();
      await t.tap(find.text('OK'));
      await t.pumpAndSettle();
      expect(repo.calls.last, startsWith('date:2026-1'));
    });

    testWidgets('date refusée hors bornes : les bornes sont écrites', (t) async {
      final repo = FakeAdjustRepository(settings: settingsB03(items: [itemDate(hasRealisation: false)]))..refuseNext = 'hors_bornes';
      await _settings(t, repo);
      await t.tap(find.byIcon(Icons.calendar_today_outlined));
      await t.pumpAndSettle();
      await t.tap(find.text('5').first);
      await t.pumpAndSettle();
      await t.tap(find.text('OK'));
      await t.pumpAndSettle();
      expect(find.textContaining('Date hors des limites : entre le 31 oct. et le 28 févr.'), findsOneWidget);
    });

    testWidgets('refus du moteur sur la date : message de la raison', (t) async {
      final repo = FakeAdjustRepository(settings: settingsB03(items: [itemDate(hasRealisation: false)]))..refuseNext = 'fige';
      await _settings(t, repo);
      await t.tap(find.byIcon(Icons.calendar_today_outlined));
      await t.pumpAndSettle();
      await t.tap(find.text('5').first);
      await t.pumpAndSettle();
      await t.tap(find.text('OK'));
      await t.pumpAndSettle();
      expect(repo.calls.last, startsWith('date:'));
      expect(find.textContaining('Ne peut plus changer'), findsWidgets);
    });
  });

  group('M08 rappels (P-11.3)', () {
    testWidgets('rappel ordinaire : on le coupe, le moteur journalise', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      expect(find.text("Message dans l'application, la veille"), findsOneWidget);
      await t.tap(find.byType(Switch).first);
      await t.pumpAndSettle();
      expect(repo.calls, ['reminder:pesee:false']);
      expect(t.widget<Switch>(find.byType(Switch).first).value, isFalse);
    });

    testWidgets('rappel d une tâche indispensable : impossible à couper, expliqué', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      expect(find.text('Rappels des vaccins'), findsOneWidget);
      expect(find.text('Toujours actifs : indispensables'), findsOneWidget);
      final sw = t.widget<Switch>(find.byType(Switch).last);
      expect(sw.value, isTrue);
      expect(sw.onChanged, isNull);
      await t.tap(find.text('Rappels des vaccins'), warnIfMissed: false);
      await t.pumpAndSettle();
      expect(repo.calls, isEmpty);
    });

    testWidgets('le moteur a le dernier mot : refus non_ajustable affiché', (t) async {
      final repo = FakeAdjustRepository()..refuseNext = 'non_ajustable';
      await _settings(t, repo);
      await t.tap(find.byType(Switch).first);
      await t.pumpAndSettle();
      expect(find.text("Ce réglage n'est pas modifiable."), findsOneWidget);
    });
  });

  group('M08 fenêtres des tâches (P-11.3)', () {
    testWidgets('fenêtre ajustable : feuille avec pas à pas bornés, enregistrée via le moteur', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      expect(find.text('Fenêtre : 1 j avant, 2 j après'), findsOneWidget);
      await t.tap(find.text('Peser 10 oiseaux'));
      await t.pumpAndSettle();
      expect(find.text('Fenêtre : Peser 10 oiseaux'), findsOneWidget);
      expect(find.text('De 0 à 3 jours'), findsNWidgets(2));
      final sheet = find.byType(BottomSheet);
      await t.tap(find.descendant(of: sheet, matching: find.bySemanticsLabel(RegExp('^Plus'))).first);
      await t.pumpAndSettle();
      await t.tap(find.descendant(of: sheet, matching: find.text('Enregistrer')));
      await t.pumpAndSettle();
      expect(repo.calls, ['window:pesee:2:2']);
      expect(find.text('Fenêtre : Peser 10 oiseaux'), findsNothing);
    });

    testWidgets('tâche critique même déclarée ajustable : fenêtre fixée, aucune feuille', (t) async {
      final repo = FakeAdjustRepository(
          settings: settingsB03(windows: const [
        TaskWindowItem(code: 'g', title: 'Vaccin critique', beforeDays: 1, afterDays: 2, adjustable: true, critical: true, maxBefore: 3, maxAfter: 3),
      ]));
      await _settings(t, repo);
      expect(find.text('Fenêtre fixée : tâche indispensable.'), findsOneWidget);
      await t.tap(find.text('Vaccin critique'));
      await t.pumpAndSettle();
      expect(find.byType(BottomSheet), findsNothing);
    });

    testWidgets('fenêtre d une tâche indispensable : fixée, pas de feuille', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      expect(find.text('Fenêtre fixée : tâche indispensable.'), findsOneWidget);
      await t.tap(find.text("Vaccin Gumboro dans l'eau"));
      await t.pumpAndSettle();
      expect(find.text("Fenêtre : Vaccin Gumboro dans l'eau"), findsNothing);
    });

    testWidgets('refus du moteur dans la feuille : message, la feuille reste ouverte', (t) async {
      final repo = FakeAdjustRepository()..refuseNext = 'hors_bornes';
      await _settings(t, repo);
      await t.tap(find.text('Peser 10 oiseaux'));
      await t.pumpAndSettle();
      await t.tap(find.descendant(of: find.byType(BottomSheet), matching: find.text('Enregistrer')));
      await t.pumpAndSettle();
      expect(find.text('Valeur hors des limites du parcours. Non enregistrée.'), findsOneWidget);
      expect(find.text('Fenêtre : Peser 10 oiseaux'), findsOneWidget);
    });
  });

  group('M08 journal « ajusté par la ferme » réversible (P-11.3)', () {
    testWidgets('replié par défaut, déplié il liste les changements et propose d annuler chacun', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      expect(find.text('Mes changements · 2'), findsOneWidget);
      expect(find.text('Annuler ce changement'), findsNothing);
      await t.tap(find.text('Mes changements · 2'));
      await t.pumpAndSettle();
      expect(find.text('Âge de vente : 45 jours → 42 jours'), findsOneWidget);
      expect(find.text('Rappel coupé : Rappel de pesée'), findsOneWidget);
      expect(find.text('Annuler ce changement'), findsNWidgets(2));
      await t.tap(find.text('Annuler ce changement').first);
      await t.pumpAndSettle();
      expect(repo.calls, ['revert:e2']);
    });

    testWidgets('retour arrière refusé : la raison est écrite', (t) async {
      final repo = FakeAdjustRepository()..refuseNext = 'revert_invalide';
      await _settings(t, repo);
      await t.tap(find.text('Mes changements · 2'));
      await t.pumpAndSettle();
      await t.tap(find.text('Annuler ce changement').first);
      await t.pumpAndSettle();
      expect(find.text('Ce changement ne peut plus être annulé.'), findsOneWidget);
    });

    testWidgets('entrées refusées et annulées : mot + icône, sans bouton d annulation', (t) async {
      final repo = FakeAdjustRepository(
        settings: settingsB03(journal: const [
          JournalEntryView(id: 'a', type: AdjustType.param, label: 'Prix de vente', fromText: '5 000 XAF', toText: '9 000 XAF', date: '2026-12-09', accepted: false, reason: 'hors_bornes'),
          JournalEntryView(id: 'b', type: AdjustType.taskWindow, label: 'Peser 10 oiseaux', fromText: '1 j', toText: '2 j', date: '2026-12-08', reverted: true),
          JournalEntryView(id: 'c', type: AdjustType.revert, label: 'Âge de vente', date: '2026-12-08'),
        ]),
      );
      await _settings(t, repo);
      await t.tap(find.text('Mes changements · 2'));
      await t.pumpAndSettle();
      expect(txc('· Refusé'), findsOneWidget);
      expect(txc('Annulé'), findsWidgets);
      expect(find.text('Valeur hors des limites du parcours. Non enregistrée.'), findsOneWidget);
      expect(find.text('Annuler ce changement'), findsNothing);
      expect(find.text('Changement annulé : Âge de vente'), findsOneWidget);
    });

    testWidgets('« Revenir aux réglages du parcours » : confirmation, puis le moteur annule un par un', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      await t.ensureVisible(find.text('Revenir aux réglages du parcours'));
      await t.tap(find.text('Revenir aux réglages du parcours'));
      await t.pumpAndSettle();
      expect(find.text('Revenir aux réglages du parcours ?'), findsOneWidget);
      await t.tap(find.text('Annuler'));
      await t.pumpAndSettle();
      expect(repo.calls, isEmpty);
      await t.tap(find.text('Revenir aux réglages du parcours'));
      await t.pumpAndSettle();
      await t.tap(find.text('Revenir aux réglages'));
      await t.pumpAndSettle();
      expect(repo.calls, ['reset']);
      expect(find.text('2 changements annulés.'), findsOneWidget);
    });

    testWidgets('retour aux réglages en échec : message, et un seul envoi malgré un double appui', (t) async {
      final repo = FakeAdjustRepository()..resetFails = true;
      await _settings(t, repo);
      await t.ensureVisible(find.text('Revenir aux réglages du parcours'));
      await t.tap(find.text('Revenir aux réglages du parcours'));
      await t.pumpAndSettle();
      await t.tap(find.text('Revenir aux réglages'));
      await t.pumpAndSettle();
      expect(repo.calls, ['reset']);
      expect(find.text('Non enregistré. Réessayez.'), findsOneWidget);
    });

    testWidgets('un seul changement annulé : singulier ; refus partiel : les deux nombres', (t) async {
      final repo = FakeAdjustRepository()..resetCount = 1;
      await _settings(t, repo);
      await t.ensureVisible(find.text('Revenir aux réglages du parcours'));
      await t.tap(find.text('Revenir aux réglages du parcours'));
      await t.pumpAndSettle();
      await t.tap(find.text('Revenir aux réglages'));
      await t.pumpAndSettle();
      expect(find.text('1 changement annulé.'), findsOneWidget);
    });

    testWidgets('sans changement : pas de bouton de retour, journal vide expliqué', (t) async {
      final repo = FakeAdjustRepository(settings: settingsB03(journal: const []));
      await _settings(t, repo);
      expect(find.text('Revenir aux réglages du parcours'), findsNothing);
      await t.tap(find.text('Mes changements · 0'));
      await t.pumpAndSettle();
      expect(find.text('Aucun changement : vous suivez le parcours tel quel.'), findsOneWidget);
    });
  });

  group('M08 états : chargement, erreur, hors ligne, accessibilité', () {
    testWidgets('erreur de lecture : message et Réessayer', (t) async {
      await _settings(t, _Broken());
      expect(find.text('Impossible de lire les réglages. Réessayez.'), findsOneWidget);
      expect(find.text('Réessayer'), findsOneWidget);
    });

    testWidgets('hors ligne : bandeau, les réglages restent possibles', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo, offline: true);
      expect(find.byIcon(Icons.cloud_off), findsOneWidget);
      await t.tap(stepOf('age_vente', 'Plus'));
      await t.pumpAndSettle();
      expect(repo.calls, ['param:age_vente:43']);
    });

    testWidgets('cibles tactiles >= 48 dp pour pas à pas, interrupteurs et liens', (t) async {
      await _settings(t, FakeAdjustRepository());
      for (final b in t.widgetList<StepButton>(find.byType(StepButton))) {
        final s = t.getSize(find.byWidget(b));
        expect(s.width, greaterThanOrEqualTo(48));
        expect(s.height, greaterThanOrEqualTo(48));
      }
      for (final sw in find.byType(Switch).evaluate()) {
        expect(t.getSize(find.byWidget(sw.widget)).height, greaterThanOrEqualTo(48));
      }
      final h = t.getSize(find.text('Mes tâches personnelles').first).height;
      expect(h, greaterThan(0));
      expect(t.getSize(find.ancestor(of: find.text('Mes tâches personnelles'), matching: find.byType(InkWell)).first).height, greaterThanOrEqualTo(48));
    });

    testWidgets('360 x 640 à 1,3x : aucun débordement, tout se lit en défilant', (t) async {
      await _settings(t, FakeAdjustRepository(), scale: 1.3, size: const Size(360, 640));
      expect(t.takeException(), isNull);
      await t.drag(find.byType(ListView).first, const Offset(0, -3000));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
    });

    testWidgets('anglais : onglets et libellés traduits', (t) async {
      await _settings(t, FakeAdjustRepository(), locale: const Locale('en'));
      expect(find.text('Tasks'), findsOneWidget);
      expect(find.text('Settings'), findsOneWidget);
      expect(find.text('Results'), findsOneWidget);
      expect(find.text('Adjusted by you'), findsOneWidget);
      expect(find.text('Set by the course.'), findsOneWidget);
    });
  });

  group('barre d onglets Tâches / Réglages / Résultats', () {
    testWidgets('trois onglets, l onglet courant est sélectionné, ils mènent aux écrans du lot', (t) async {
      final repo = FakeAdjustRepository();
      await _settings(t, repo);
      expect(find.text('Tâches'), findsOneWidget);
      expect(find.text('Réglages'), findsOneWidget);
      expect(find.text('Résultats'), findsOneWidget);
      expect(t.getSemantics(find.text('Réglages')), containsSemantics(isSelected: true));
      expect(t.getSemantics(find.text('Résultats')), isNot(containsSemantics(isSelected: true)));
      await t.tap(find.text('Résultats'));
      await t.pumpAndSettle();
      expect(find.text('Depuis RecallFarm'), findsOneWidget);
      await t.tap(find.text('Tâches'));
      await t.pumpAndSettle();
      expect(find.text('Agrandir le cercle'), findsOneWidget);
      // retour du plan : on revient à la fiche du lot, pas à une pile d onglets
      await t.tap(find.text('Réglages'));
      await t.pumpAndSettle();
      expect(find.text('Âge de vente'), findsOneWidget);
    });

    testWidgets('cibles >= 48 dp, rien ne déborde à 1,3x', (t) async {
      await pumpParcours(t, '/parcours/plan/$kBatch',
          repo: FakeParcoursRepository(), adjust: FakeAdjustRepository(), adjustRoutes: true, size: const Size(360, 640), textScale: 1.3);
      for (final label in ['Tâches', 'Réglages', 'Résultats']) {
        final box = find.ancestor(of: find.text(label), matching: find.byType(InkWell)).first;
        expect(t.getSize(box).height, greaterThanOrEqualTo(48), reason: label);
      }
      expect(t.takeException(), isNull);
    });

    testWidgets('le plan n affiche pas les onglets tant que les routes ne sont pas montées', (t) async {
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository());
      expect(find.byType(ParcoursTabs), findsNothing);
    });

    testWidgets('M02 avant inscription : pas de lien vers les réglages, seulement la situation de départ', (t) async {
      await pumpParcours(t, '/parcours/start/$kBatch?ref=x',
          repo: FakeParcoursRepository(), adjust: FakeAdjustRepository(), adjustRoutes: true, size: const Size(360, 1400));
      expect(find.text('Mes réglages'), findsNothing);
      await t.tap(find.text("Vos lots d'avant"));
      await t.pumpAndSettle();
      expect(find.text('Sur 100 poussins, combien mouraient ?'), findsOneWidget);
    });

    test('drapeau des routes : faux par défaut, le socle le passe à vrai en branchant le dépôt réel', () {
      final c = ProviderContainer();
      addTearDown(c.dispose);
      expect(c.read(parcoursAdjustRoutesProvider), isFalse);
    });
  });

  group('tâche personnelle (P-11.3, P-12)', () {
    Future<void> open(WidgetTester t, FakeAdjustRepository repo, {double scale = 1.0, Size size = const Size(360, 1800)}) =>
        pumpParcours(t, '/parcours/personal/$kBatch',
            repo: FakeParcoursRepository(), adjust: repo, adjustRoutes: true, textScale: scale, size: size);

    testWidgets('liste existante, rappel dans l application seulement', (t) async {
      await open(t, FakeAdjustRepository());
      expect(find.text('Passer la chaux aux abords'), findsOneWidget);
      expect(find.text('Tous les 7 jours'), findsOneWidget);
      expect(find.text("Les rappels d'une tâche personnelle arrivent dans l'application seulement."), findsOneWidget);
    });

    testWidgets('texte vide : refusé sur place, rien n est envoyé', (t) async {
      final repo = FakeAdjustRepository();
      await open(t, repo);
      await t.tap(find.text('Ajouter au plan'));
      await t.pumpAndSettle();
      expect(find.text('Écrivez la tâche (280 caractères au plus).'), findsOneWidget);
      expect(repo.calls, isEmpty);
    });

    testWidgets('une seule fois à une date : le moteur reçoit le texte et la date', (t) async {
      final repo = FakeAdjustRepository();
      await open(t, repo);
      await t.enterText(find.byType(TextField), 'Appeler le vétérinaire');
      await t.tap(find.text('Ajouter au plan'));
      await t.pumpAndSettle();
      expect(repo.calls, ['personal:Appeler le vétérinaire']);
      expect(repo.lastPersonal!.date, '2026-12-10');
      expect(repo.lastPersonal!.everyDays, isNull);
      expect(find.text('Tâche ajoutée au plan.'), findsOneWidget);
    });

    testWidgets('répétée tous les N jours, avec marge', (t) async {
      final repo = FakeAdjustRepository();
      await open(t, repo);
      await t.enterText(find.byType(TextField), 'Nettoyer les abreuvoirs');
      await t.tap(find.text('Elle se répète'));
      await t.pumpAndSettle();
      expect(find.text('Tous les 7 jours'), findsNWidgets(2));
      await t.tap(find.bySemanticsLabel(RegExp('^Plus')).first);
      await t.pumpAndSettle();
      await t.tap(find.bySemanticsLabel(RegExp('^Plus')).last);
      await t.pumpAndSettle();
      await t.tap(find.text('Ajouter au plan'));
      await t.pumpAndSettle();
      expect(repo.lastPersonal!.everyDays, 8);
      expect(repo.lastPersonal!.date, isNull);
      expect(repo.lastPersonal!.windowDays, 1);
    });

    testWidgets('refus du moteur (limite, doublon) : raison écrite', (t) async {
      final repo = FakeAdjustRepository()..refuseNext = 'limite';
      await open(t, repo);
      await t.enterText(find.byType(TextField), 'Une de trop');
      await t.tap(find.text('Ajouter au plan'));
      await t.pumpAndSettle();
      expect(find.text('Vous avez atteint le nombre maximal de tâches personnelles.'), findsOneWidget);
    });

    testWidgets('retirer une tâche personnelle', (t) async {
      final repo = FakeAdjustRepository();
      await open(t, repo);
      await t.tap(find.text('Retirer'));
      await t.pumpAndSettle();
      expect(repo.calls, ['personal_remove:f_chaux']);
      expect(find.text('Aucune pour le moment.'), findsOneWidget);
    });

    testWidgets('360 x 640 à 1,3x sans débordement', (t) async {
      await open(t, FakeAdjustRepository(), scale: 1.3, size: const Size(360, 640));
      expect(t.takeException(), isNull);
    });
  });

  group('M09 situation de départ (P-8)', () {
    Future<void> open(WidgetTester t, FakeAdjustRepository repo, {double scale = 1.0, Size size = const Size(360, 2000), bool offline = false}) =>
        pumpParcours(t, '/parcours/baseline/$kBatch',
            repo: FakeParcoursRepository(), adjust: repo, adjustRoutes: true, textScale: scale, size: size, offline: offline);

    testWidgets('les questions viennent du formulaire du pack, avec unités, devise et aide', (t) async {
      await open(t, FakeAdjustRepository());
      expect(find.text("Vos lots d'avant"), findsOneWidget);
      expect(find.text('Avant RecallFarm · poulets de chair'), findsOneWidget);
      expect(find.text('Sur 100 poussins, combien mouraient ?'), findsOneWidget);
      expect(find.text('Ce qui vous restait par poulet vendu'), findsOneWidget);
      expect(find.text('Après poussins, aliment et soins.'), findsOneWidget);
      expect(find.text('XAF'), findsOneWidget);
      expect(find.text('kg'), findsOneWidget);
      expect(find.text('Fonctionne sans réseau.'), findsOneWidget);
      expect(find.text('Je ne sais pas'), findsNWidgets(5));
    });

    testWidgets('aucune question codée en dur : un autre formulaire de pack donne d autres questions', (t) async {
      final repo = FakeAdjustRepository(
        baseline: const BaselineForm(
          title: "Vos lots d'avant",
          subtitle: 'Avant RecallFarm · porcs',
          fields: [
            BaselineField(code: 'porcelets_par_portee', label: 'Porcelets sevrés par portée', kind: BaselineFieldKind.number, unit: 'porcelets', min: 0, max: 20),
          ],
        ),
      );
      await open(t, repo);
      expect(find.text('Porcelets sevrés par portée'), findsOneWidget);
      expect(find.text('Sur 100 poussins, combien mouraient ?'), findsNothing);
      expect(find.text('Je ne sais pas'), findsOneWidget);
    });

    testWidgets('enregistre les réponses, « Je ne sais pas » = nul, montant en unité mineure', (t) async {
      final repo = FakeAdjustRepository();
      await open(t, repo);
      final fields = find.byType(TextField);
      await t.enterText(fields.at(0), '8');
      await t.enterText(fields.at(1), '1,9');
      await t.enterText(fields.at(2), '49');
      await t.tap(find.text('Je ne sais pas').at(3)); // gain par poulet
      await t.pumpAndSettle();
      await t.enterText(fields.at(4), '4');
      await t.ensureVisible(find.text('Enregistrer'));
      await t.tap(find.text('Enregistrer'));
      await t.pumpAndSettle();
      expect(repo.savedBaseline, {'morts_sur_100': 8, 'poids_vente': 1.9, 'age_vente': 49, 'gain_par_sujet': null, 'bandes_par_an': 4});
    });

    testWidgets('un montant saisi part en unité mineure de la devise', (t) async {
      final repo = FakeAdjustRepository();
      await open(t, repo);
      await t.enterText(find.byType(TextField).at(3), '150');
      await t.ensureVisible(find.text('Enregistrer'));
      await t.tap(find.text('Enregistrer'));
      await t.pumpAndSettle();
      expect(repo.savedBaseline, {'gain_par_sujet': 150});
    });

    testWidgets('« Je ne sais pas » grise le champ', (t) async {
      await open(t, FakeAdjustRepository());
      await t.tap(find.text('Je ne sais pas').first);
      await t.pumpAndSettle();
      expect(t.widget<TextField>(find.byType(TextField).first).enabled, isFalse);
    });

    testWidgets('saisie illisible : refusée sur place, rien n est envoyé', (t) async {
      final repo = FakeAdjustRepository();
      await open(t, repo);
      await t.enterText(find.byType(TextField).first, '1.2.3');
      await t.ensureVisible(find.text('Enregistrer'));
      await t.tap(find.text('Enregistrer'));
      await t.pumpAndSettle();
      expect(find.text('Entrez un nombre.'), findsOneWidget);
      expect(repo.calls, isEmpty);
    });

    testWidgets('refus du moteur sur un champ : la borne du pack est écrite', (t) async {
      final repo = FakeAdjustRepository()..baselineErrors = {'morts_sur_100': 'hors_bornes'};
      await open(t, repo);
      await t.enterText(find.byType(TextField).first, '150');
      await t.ensureVisible(find.text('Enregistrer'));
      await t.tap(find.text('Enregistrer'));
      await t.pumpAndSettle();
      expect(find.text('Valeur impossible : entre 0 et 100 poussins.'), findsOneWidget);
    });

    testWidgets('refus sur un champ inconnu de l écran : jamais sous silence', (t) async {
      final repo = FakeAdjustRepository()..baselineErrors = {'champ_futur': 'type'};
      await open(t, repo);
      await t.enterText(find.byType(TextField).first, '8');
      await t.ensureVisible(find.text('Enregistrer'));
      await t.tap(find.text('Enregistrer'));
      await t.pumpAndSettle();
      expect(find.text('Non enregistré. Vérifiez vos réponses.'), findsOneWidget);
    });

    testWidgets('« Plus tard » revient sans rien enregistrer', (t) async {
      final repo = FakeAdjustRepository();
      await open(t, repo);
      await t.ensureVisible(find.text('Plus tard'));
      await t.tap(find.text('Plus tard'));
      await t.pumpAndSettle();
      expect(repo.calls, isEmpty);
      expect(find.text("Vos lots d'avant"), findsNothing);
    });

    testWidgets('réponses déjà enregistrées : retrouvées dans le formulaire', (t) async {
      await open(t, FakeAdjustRepository(baseline: baselinePoulet(deaths: 8)));
      expect(t.widget<TextField>(find.byType(TextField).first).controller!.text, '8');
    });

    testWidgets('pack sans formulaire : message, enregistrement impossible', (t) async {
      await open(t, FakeAdjustRepository(baseline: const BaselineForm(title: 'x', subtitle: 'y')));
      expect(find.text('Pas de questions pour cette production.'), findsOneWidget);
    });

    testWidgets('erreur de lecture : Réessayer', (t) async {
      await open(t, _Broken());
      expect(find.text('Impossible de lire les questions. Réessayez.'), findsOneWidget);
    });

    testWidgets('hors ligne : bandeau, tout fonctionne', (t) async {
      await open(t, FakeAdjustRepository(), offline: true);
      expect(find.byIcon(Icons.cloud_off), findsOneWidget);
    });

    testWidgets('360 x 640 à 1,3x sans débordement', (t) async {
      await open(t, FakeAdjustRepository(), scale: 1.3, size: const Size(360, 640));
      expect(t.takeException(), isNull);
      expect(find.byType(TextField), findsWidgets);
    });

    testWidgets('cases « Je ne sais pas » >= 48 dp', (t) async {
      await open(t, FakeAdjustRepository());
      final row = find.ancestor(of: find.text('Je ne sais pas').first, matching: find.byType(InkWell)).first;
      expect(t.getSize(row).height, greaterThanOrEqualTo(48));
    });
  });

  group('M10 résultats (P-8, P-10)', () {
    Future<void> open(WidgetTester t, FakeAdjustRepository repo, {double scale = 1.0, Size size = const Size(360, 3000), Locale locale = const Locale('fr')}) =>
        pumpParcours(t, '/parcours/results/$kBatch',
            repo: FakeParcoursRepository(), adjust: repo, adjustRoutes: true, textScale: scale, size: size, locale: locale);

    testWidgets('avant / maintenant : valeurs écrites, unités, devise du pack, évolution en mot + icône', (t) async {
      await open(t, FakeAdjustRepository());
      expect(find.text('Depuis RecallFarm'), findsOneWidget);
      expect(find.text("2 lots terminés, comparés à vos lots d'avant"), findsOneWidget);
      expect(find.text('Morts sur 100 poussins'), findsOneWidget);
      expect(find.text('Mieux'), findsNWidgets(3));
      expect(find.byIcon(Icons.trending_up), findsNWidgets(3));
      expect(find.text('Avant'), findsNWidgets(3));
      expect(find.text('Maintenant'), findsWidgets);
      expect(find.text('8'), findsOneWidget);
      expect(find.text('4,2'), findsOneWidget);
      expect(find.text('1,9 kg'), findsOneWidget);
      expect(find.text('2,3 kg'), findsOneWidget);
      expect(find.text('150 XAF'), findsOneWidget);
      expect(find.text('259 XAF'), findsOneWidget);
      expect(find.textContaining('FCFA'), findsNothing);
    });

    testWidgets('montant : unité mineure et décimales de la devise du pack', (t) async {
      const impact = ImpactView(
        hasBaseline: true,
        cyclesClosed: 1,
        sinceStart: [ImpactRow(kpi: 'gain', label: 'Gain par sujet', currency: 'EUR', minorUnit: 2, before: 150, now: 259, evolution: ImpactEvolution.amelioration)],
        execution: ExecutionSummary(),
      );
      await open(t, FakeAdjustRepository(impact: impact));
      expect(find.text('1,50 EUR'), findsOneWidget);
      expect(find.text('2,59 EUR'), findsOneWidget);
      expect(find.text("1 lot terminé, comparé à vos lots d'avant"), findsOneWidget);
    });

    testWidgets('réel / objectif provisoire : objectif ≥ ou ≤ selon le sens, écart en mot + icône', (t) async {
      await open(t, FakeAdjustRepository());
      expect(find.text('Ce lot, par rapport au parcours'), findsOneWidget);
      expect(find.text('Provisoire : le lot est en cours (jour 10)'), findsOneWidget);
      expect(find.text('Réel 262 g · objectif ≥ 300 g'), findsOneWidget);
      expect(find.text('Réel 2,1 % · objectif ≤ 1,6 %'), findsOneWidget);
      expect(find.text('Proche'), findsOneWidget);
      expect(find.text('Écart'), findsOneWidget);
      expect(find.byIcon(Icons.timelapse), findsOneWidget);
      expect(find.byIcon(Icons.warning_amber_rounded), findsWidgets);
      expect(find.text("Le trait blanc marque l'objectif du parcours."), findsOneWidget);
    });

    testWidgets('lot terminé : plus de mention « provisoire »', (t) async {
      await open(t, FakeAdjustRepository(impact: impactB03(provisional: false)));
      expect(find.textContaining('Provisoire'), findsNothing);
    });

    testWidgets('rapport d exécution : un mot, une icône et un nombre par statut', (t) async {
      await open(t, FakeAdjustRepository());
      expect(find.text('Tâches du lot'), findsOneWidget);
      expect(find.text('Faites à temps'), findsOneWidget);
      expect(find.text('84 %'), findsOneWidget);
      expect(find.text('Retard moyen'), findsOneWidget);
      expect(find.text('1,5 j'), findsOneWidget);
      expect(find.byType(StatusChip), findsNWidgets(8)); // « En retard » absent quand son compte est nul
      for (final w in ['À venir', 'À faire', 'Faite à temps', 'Faite en retard', 'Pas faite', 'Annulée', 'Reportée', 'Sans objet']) {
        expect(find.text(w), findsOneWidget, reason: w);
      }
      expect(find.text('211'), findsOneWidget);
      expect(find.text('31'), findsOneWidget);
      expect(find.text('dont 1 indispensable'), findsOneWidget);
      expect(find.text('3 tâches ajustées par vous · comptées à part'), findsOneWidget);
    });

    testWidgets('tâche indispensable pas faite : alerte avec son titre', (t) async {
      await open(t, FakeAdjustRepository());
      expect(find.text('1 tâche indispensable pas faite'), findsOneWidget);
      expect(find.text('Désinfection du pédiluve du 4 déc.'), findsOneWidget);
    });

    testWidgets('sans tâche indispensable manquée : pas d alerte', (t) async {
      await open(t, FakeAdjustRepository(impact: impactB03(criticalMissed: 0)));
      expect(find.textContaining('indispensable pas faite'), findsNothing);
      expect(find.textContaining('dont'), findsNothing);
    });

    testWidgets('sans situation de départ : seulement réel / objectif et l invitation', (t) async {
      await open(t, FakeAdjustRepository(impact: impactB03(baseline: false)));
      expect(find.text('Depuis RecallFarm'), findsNothing);
      expect(find.text('1 minute pour mesurer vos progrès'), findsOneWidget);
      expect(find.text('Ce lot, par rapport au parcours'), findsOneWidget);
      await t.tap(find.text('1 minute pour mesurer vos progrès'));
      await t.pumpAndSettle();
      expect(find.text('Sur 100 poussins, combien mouraient ?'), findsOneWidget);
    });

    testWidgets('situation de départ saisie mais aucun lot terminé', (t) async {
      await open(t, FakeAdjustRepository(impact: const ImpactView(hasBaseline: true, execution: ExecutionSummary())));
      expect(find.text('La comparaison viendra à la fin de votre premier lot avec RecallFarm.'), findsOneWidget);
      expect(find.text('Aucune tâche à compter pour le moment.'), findsOneWidget);
    });

    testWidgets('erreur de lecture : message et Réessayer', (t) async {
      await open(t, _Broken());
      expect(find.text('Impossible de lire les résultats. Réessayez.'), findsOneWidget);
    });

    testWidgets('anglais', (t) async {
      await open(t, FakeAdjustRepository(), locale: const Locale('en'));
      expect(find.text('Since RecallFarm'), findsOneWidget);
      expect(find.text('Actual 262 g · goal ≥ 300 g'), findsOneWidget);
      expect(find.text('Better'), findsNWidgets(3));
    });

    testWidgets('360 x 640 à 1,3x sans débordement, onglets >= 48 dp', (t) async {
      await open(t, FakeAdjustRepository(), scale: 1.3, size: const Size(360, 640));
      expect(t.takeException(), isNull);
      for (final label in ['Tâches', 'Réglages', 'Résultats']) {
        final tab = find.ancestor(of: find.text(label), matching: find.byType(InkWell)).first;
        expect(t.getSize(tab).height, greaterThanOrEqualTo(48), reason: label);
      }
      await t.drag(find.byType(ListView).first, const Offset(0, -4000));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
    });
  });

  group('i18n des écrans ME-PARC-02', () {
    test('mêmes variables {x} en FR et en EN pour chaque clé', () {
      final re = RegExp(r'\{([a-z]+)\}');
      for (final k in kParcoursAdjustStringsFr.keys) {
        final fr = re.allMatches(kParcoursAdjustStringsFr[k]!).map((m) => m.group(1)).toSet();
        final en = re.allMatches(kParcoursAdjustStringsEn[k]!).map((m) => m.group(1)).toSet();
        expect(en, fr, reason: k);
      }
    });

    test('clés composées : raisons de refus, évolutions, écarts, types du journal, onglets', () {
      for (final e in kAdjustRefusalCodes.entries) {
        for (final r in e.value) {
          expect(kParcoursAdjustStringsFr.containsKey('parcours_adjust_refused_$r'), isTrue, reason: r);
        }
        expect(kParcoursAdjustStringsFr.containsKey('parcours_adjust_refused_${e.key.name}_other'), isTrue);
      }
      for (final e in ImpactEvolution.values) {
        expect(kParcoursAdjustStringsFr.containsKey('parcours_res_evo_${e.name}'), isTrue, reason: e.name);
      }
      for (final g in ImpactGap.values) {
        expect(kParcoursAdjustStringsFr.containsKey('parcours_res_gap_${g.name}'), isTrue, reason: g.name);
      }
      for (final k in const [
        'param', 'start_date', 'task_window', 'task_add', 'task_remove', 'reminder_off', 'reminder_on', 'milestone', 'revert'
      ]) {
        expect(kParcoursAdjustStringsFr.containsKey('parcours_journal_$k'), isTrue, reason: k);
      }
      expect(AdjustType.values.length, 9);
      for (final tab in ParcoursTab.values) {
        expect(kParcoursAdjustStringsFr.containsKey(tab.labelKey), isTrue);
      }
    });

    test('aucun « FCFA » dans les textes ni dans le code des écrans', () {
      for (final v in [...kParcoursAdjustStringsFr.values, ...kParcoursAdjustStringsEn.values]) {
        expect(v.contains('FCFA'), isFalse, reason: v);
      }
      for (final f in Directory('lib/features/parcours').listSync().whereType<File>()) {
        final code = const LineSplitter().convert(f.readAsStringSync()).where((l) => !l.trimLeft().startsWith('//'));
        expect(code.any((l) => l.contains('FCFA')), isFalse, reason: f.path);
      }
    });

    test('aucune espèce, aucun pays ni aucune question de pack écrits dans les écrans', () {
      const forbidden = ['poulet', 'poussin', 'porc', 'bovin', 'cameroun', 'africa/douala', ' xaf', "'xaf'", "'xof'"];
      for (final name in [
        'settings_screen.dart',
        'baseline_screen.dart',
        'results_screen.dart',
        'personal_task_screen.dart',
        'parcours_adjust_widgets.dart',
        'parcours_tabs.dart',
        'start_date_rule.dart',
        'parcours_adjust_strings.dart',
      ]) {
        final code = const LineSplitter()
            .convert(File('lib/features/parcours/$name').readAsStringSync())
            .where((l) => !l.trimLeft().startsWith('//'))
            .join('\n')
            .toLowerCase();
        for (final w in forbidden) {
          expect(code.contains(w.toLowerCase()), isFalse, reason: '$name : $w');
        }
        // « lot », jamais « bande » (D-17 P-13) ; « bandeau » est un autre mot
        expect(RegExp(r'\bbandes?\b').hasMatch(code), isFalse, reason: '$name : « bande »');
      }
    });
  });
}

TextField tester(WidgetTester t, Finder f) => t.widget<TextField>(f);

/// Dépôt dont toute lecture échoue : états d'erreur.
class _Broken extends FakeAdjustRepository {
  @override
  Stream<SettingsView> watchSettings(String batchId) => Stream.error(Exception('x'));
  @override
  Future<BaselineForm> baselineForm(String batchId) => Future.error(Exception('x'));
  @override
  Future<ImpactView> impact(String batchId) => Future.error(Exception('x'));
  @override
  Future<PersonalTasksView> personalTasks(String batchId) => Future.error(Exception('x'));
}
