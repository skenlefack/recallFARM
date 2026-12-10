// ME-PARC-01 — widgets des parcours (D-17 P-2, P-10, P-13 ; SEC-PARC-38) : choix, démarrage, plan, réalisation,
// report / annulation, états vides et messages. Les règles de statut viennent du moteur : ici on vérifie l'affichage.
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/i18n/strings_en.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/features/parcours/parcours_models.dart';
import 'package:recallfarm/features/parcours/parcours_strings.dart';

import 'parcours_support.dart';

void main() {
  setUpAll(setUpParcours);
  tearDownAll(tearDownParcours);

  group('modèles de vue', () {
    test('nommage des statuts du contrat, « En retard » rattrapable puis « Pas faite » (P-13)', () {
      expect(taskStatusKindOf('a_venir'), TaskStatusKind.aVenir);
      expect(taskStatusKindOf('en_cours'), TaskStatusKind.aFaire);
      expect(taskStatusKindOf('non_realisee', rattrapable: true), TaskStatusKind.enRetard);
      expect(taskStatusKindOf('non_realisee', rattrapable: false), TaskStatusKind.pasFaite);
      expect(taskStatusKindOf('reportee'), TaskStatusKind.reportee);
      expect(taskStatusKindOf('realisee_dans_les_delais'), TaskStatusKind.faiteATemps);
      expect(taskStatusKindOf('realisee_hors_delais'), TaskStatusKind.faiteEnRetard);
      expect(taskStatusKindOf('annulee'), TaskStatusKind.annulee);
      expect(taskStatusKindOf('sans_objet'), TaskStatusKind.sansObjet);
      expect(() => taskStatusKindOf('inconnu'), throwsArgumentError);
    });

    test('dates de report : une tâche indispensable reste dans sa fenêtre', () {
      expect(postponeDates(today: '2026-12-10', windowEnd: '2026-12-14', critical: true),
          ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']);
      expect(postponeDates(today: '2026-12-10', windowEnd: '2026-12-12', critical: true), ['2026-12-11', '2026-12-12']);
      expect(postponeDates(today: '2026-12-10', windowEnd: '2026-12-10', critical: true), isEmpty);
      expect(postponeDates(today: '2026-12-10', windowEnd: '2026-12-10', critical: false, max: 2),
          ['2026-12-11', '2026-12-12']);
    });
  });

  group('i18n', () {
    test('parité FR / EN des clés parcours', () {
      expect(kParcoursStringsEn.keys.toSet(), kParcoursStringsFr.keys.toSet());
      for (final k in kParcoursStringsFr.keys) {
        expect(kStringsFr[k], kParcoursStringsFr[k], reason: k);
        expect(kStringsEn[k], kParcoursStringsEn[k], reason: k);
      }
    });

    test('toute clé utilisée par le code est définie, aucun « FCFA » en dur', () {
      final used = <String>{};
      for (final f in Directory('lib/features/parcours').listSync().whereType<File>()) {
        final src = f.readAsStringSync();
        final code = const LineSplitter().convert(src).where((l) => !l.trimLeft().startsWith('//'));
        expect(code.any((l) => l.contains('FCFA')), isFalse, reason: f.path);
        for (final m in RegExp(r"'(parcours_[a-z_]+)'").allMatches(src)) {
          used.add(m.group(1)!);
        }
        // clés composées : parcours_notice_{kind}_..., parcours_quality_{q}[_a], parcours_difficulty_{d}, parcours_refused_{c}
      }
      for (final k in used) {
        expect(kParcoursStringsFr.containsKey(k), isTrue, reason: k);
      }
      for (final q in ExpertQuality.values) {
        expect(kParcoursStringsFr.containsKey('parcours_quality_${q.name}'), isTrue);
        expect(kParcoursStringsFr.containsKey('parcours_quality_${q.name}_a'), isTrue);
      }
      for (final d in Difficulty.values) {
        expect(kParcoursStringsFr.containsKey('parcours_difficulty_${d.name}'), isTrue);
      }
      for (final n in ['refused', 'version', 'sanitary', 'paused']) {
        expect(kParcoursStringsFr.containsKey('parcours_notice_${n}_title'), isTrue);
        expect(kParcoursStringsFr.containsKey('parcours_notice_${n}_body'), isTrue);
      }
      for (final c in ['fige', 'limite', 'fenetre', 'verrou']) {
        expect(kParcoursStringsFr.containsKey('parcours_refused_$c'), isTrue);
      }
    });
  });

  group('M01 choix du parcours (P-2, P-13)', () {
    testWidgets('catalogue : durée, marge « ≈ » aux prix moyens du pays, difficulté, validé par', (t) async {
      await pumpParcours(t, '/parcours/choose/$kBatch', repo: FakeParcoursRepository());
      expect(find.text('Quel parcours suivre ?'), findsOneWidget);
      expect(find.text('Poulet de chair en 45 jours'), findsOneWidget);
      expect(find.text('45 jours'), findsOneWidget);
      expect(find.text('≈ 259 XAF par poulet'), findsOneWidget);
      expect(find.text('moyenne'), findsNWidgets(2));
      expect(find.text('facile'), findsOneWidget);
      expect(find.text('Validé par Dr Aline Ngono, vétérinaire'), findsOneWidget);
      expect(find.text('Validé par Paul Tchoffo, zootechnicien'), findsOneWidget);
      // validateur sans accord de diffusion : la qualité seule
      expect(find.text('Validé par un vétérinaire'), findsOneWidget);
      expect(find.text('Adapté par votre coopérative'), findsOneWidget);
      expect(find.textContaining('prix moyens du pays'), findsOneWidget);
      expect(find.textContaining('FCFA'), findsNothing);
    });

    testWidgets('continuer ouvre le démarrage avec le parcours choisi ; sans parcours enregistre le choix', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/choose/$kBatch', repo: repo);
      await t.tap(find.text('Poulet local amélioré en 84 jours'));
      await t.pump();
      await t.tap(find.text('Continuer avec ce parcours'));
      await t.pumpAndSettle();
      expect(find.text('Démarrer la bande'), findsWidgets);
      await t.tap(find.byTooltip('Retour'));
      await t.pumpAndSettle();
      await t.tap(find.text('Suivre la bande sans parcours'));
      await t.pumpAndSettle();
      expect(repo.calls, contains('skip'));
      expect(find.text('lot $kBatch'), findsOneWidget);
    });

    testWidgets('M11 aucun parcours pour la production', (t) async {
      final repo = FakeParcoursRepository(catalogueView: const CatalogueView(status: CatalogueStatus.empty, batchLabel: 'Nouvelle portée · Chiens'));
      await pumpParcours(t, '/parcours/choose/$kBatch', repo: repo);
      expect(find.text('Pas encore de parcours pour cette production'), findsOneWidget);
      await t.tap(find.text('Continuer sans parcours'));
      await t.pumpAndSettle();
      expect(repo.calls, contains('skip'));
    });

    testWidgets('M11 parcours pas encore reçus : réessayer relit le catalogue', (t) async {
      final repo = FakeParcoursRepository(catalogueView: const CatalogueView(status: CatalogueStatus.notReceived));
      await pumpParcours(t, '/parcours/choose/$kBatch', repo: repo, offline: true);
      expect(find.text('Parcours pas encore reçus'), findsOneWidget);
      expect(find.textContaining('Connectez-vous une fois'), findsOneWidget);
      expect(find.textContaining('Pas de réseau'), findsOneWidget);
      repo.catalogueView = CatalogueView(status: CatalogueStatus.ok, options: [optGlobal()]);
      await t.tap(find.text('Réessayer'));
      await t.pumpAndSettle();
      expect(find.text('Poulet de chair en 45 jours'), findsOneWidget);
    });

    testWidgets('anglais : libellés traduits', (t) async {
      await pumpParcours(t, '/parcours/choose/$kBatch', repo: FakeParcoursRepository(), locale: const Locale('en'));
      expect(find.text('Which programme to follow?'), findsOneWidget);
      expect(find.text('Validated by a veterinarian'), findsOneWidget);
      expect(find.text('Difficulty'), findsWidgets);
    });
  });

  group('M02 démarrer la bande', () {
    testWidgets('aperçu du moteur, effectif obligatoire, démarrage puis plan', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/start/$kBatch?ref=poulet_chair_45j%403', repo: repo);
      expect(find.text('4 étapes : préparation, démarrage, croissance, finition.'), findsOneWidget);
      expect(find.textContaining('214 tâches'), findsOneWidget);
      expect(find.textContaining('dont 9 indispensables.'), findsOneWidget);
      expect(find.textContaining('Désinfecter le bâtiment'), findsOneWidget);
      expect(find.textContaining('jeu. 10 déc.'), findsOneWidget);
      // pas de lien vers des écrans qui ne sont pas encore montés (ME-PARC-02)
      expect(find.text('Mes réglages'), findsNothing);

      await t.tap(find.text('Commencer la bande'));
      await t.pump();
      expect(find.text('Entrez un nombre entier supérieur à zéro.'), findsOneWidget);
      expect(repo.calls, isEmpty);

      await t.enterText(find.byType(TextField), '1000');
      await t.tap(find.text('Commencer la bande'));
      await t.pumpAndSettle();
      expect(repo.calls, ['start:poulet_chair_45j@3:2026-12-10:1000']);
      expect(find.text('Bande B03'), findsOneWidget);
    });

    testWidgets('refus du moteur : message avec la raison, la bande ne démarre pas', (t) async {
      final repo = FakeParcoursRepository()..refuse = const ParcoursRefused('limite');
      await pumpParcours(t, '/parcours/start/$kBatch?ref=x', repo: repo);
      await t.enterText(find.byType(TextField), '500');
      await t.tap(find.text('Commencer la bande'));
      await t.pumpAndSettle();
      expect(find.text('Date hors des limites permises.'), findsOneWidget);
      expect(find.text('Démarrer la bande'), findsWidgets);
    });

    testWidgets('liens réglages et situation de départ quand ME-PARC-02 est monté', (t) async {
      await pumpParcours(t, '/parcours/start/$kBatch?ref=x', repo: FakeParcoursRepository(), adjustRoutes: true);
      expect(find.text('Mes réglages'), findsOneWidget);
      expect(find.text('Vos bandes d\'avant'), findsOneWidget);
    });
  });

  group('M03 plan du lot', () {
    testWidgets('ordre fixe, statuts en icône + mot, étiquettes, à venir limité à 7 jours', (t) async {
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository());
      expect(find.text('Bande B03'), findsOneWidget);
      expect(find.text('Poulet de chair en 45 jours · 979 oiseaux'), findsOneWidget);
      expect(find.text('DÉMARRAGE'), findsOneWidget);
      expect(find.text('JOUR 10 SUR 45'), findsOneWidget);
      expect(find.text('Préparation ✓'), findsOneWidget);
      expect(find.text('Croissance dans 4 j'), findsOneWidget);
      expect(find.text('Plus de morts que prévu'), findsOneWidget);
      // statuts : un mot avec chaque icône
      expect(find.text('En retard'), findsWidgets);
      expect(find.text('À faire'), findsNWidgets(2));
      expect(find.text('Faite à temps'), findsOneWidget);
      expect(find.byIcon(Icons.warning_amber_rounded), findsWidgets);
      expect(find.byIcon(Icons.schedule), findsNWidgets(2));
      expect(find.byIcon(Icons.check), findsOneWidget);
      expect(find.text('Indispensable'), findsNWidgets(2));
      expect(find.text('Prévu le 7 déc. · encore possible'), findsOneWidget);
      expect(find.text('Jusqu\'au 14 déc. · eau sans chlore'), findsOneWidget);
      expect(find.text('31 °C noté à 7 h 10'), findsOneWidget);
      // ordre : en retard avant aujourd'hui avant à venir
      final yOverdue = t.getTopLeft(find.text('Agrandir le cercle')).dy;
      final yToday = t.getTopLeft(find.text('Vaccin Gumboro dans l\'eau')).dy;
      expect(yOverdue, lessThan(yToday));
      // à venir : 7 jours, le reste derrière « Voir tout »
      await t.scrollUntilVisible(find.text('Voir les 12 tâches à venir'), 300, scrollable: find.byType(Scrollable).first);
      expect(find.text('Contrôle lointain 1'), findsNothing);
      await t.tap(find.text('Voir les 12 tâches à venir'));
      await t.pumpAndSettle();
      await t.scrollUntilVisible(find.text('Contrôle lointain 1'), 300, scrollable: find.byType(Scrollable).first);
      await t.scrollUntilVisible(find.text('Réduire la liste'), 300, scrollable: find.byType(Scrollable).first);
      expect(find.text('Réduire la liste'), findsOneWidget);
    });

    testWidgets('« Ajustée par vous » et « Reportée au » sur les tâches à venir', (t) async {
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository());
      await t.scrollUntilVisible(find.text('Peser 10 oiseaux'), 300, scrollable: find.byType(Scrollable).first);
      expect(find.text('Ajustée par vous'), findsOneWidget);
      await t.scrollUntilVisible(find.text('Reportée au 16 déc.'), 300, scrollable: find.byType(Scrollable).first);
      expect(find.text('mer. 16 déc. · motif : pas de copeaux'), findsOneWidget);
    });

    testWidgets('« Pas faite » au-delà de la limite de retard, jamais « En retard »', (t) async {
      const plan = PlanView(
        batchTitle: 'Bande B03', subtitle: 's', today: kToday, dayNumber: 30, totalDays: 45, phaseName: 'Croissance',
        phases: [PlanPhase('Croissance', PhaseState.current)],
        overdue: [
          PlanTask(key: 'x', title: 'Peser 10 oiseaux', status: TaskStatusKind.pasFaite, dueDate: '2026-11-20',
              windowStart: '2026-11-19', windowEnd: '2026-11-21'),
        ],
      );
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository(plan: plan));
      expect(find.text('Pas faite'), findsOneWidget);
      expect(find.byIcon(Icons.close), findsOneWidget);
      // la tâche n'est plus à réaliser : pas de navigation vers l'écran de réalisation
      await t.tap(find.text('Peser 10 oiseaux'));
      await t.pumpAndSettle();
      expect(find.text('Réaliser la tâche'), findsNothing);
    });

    testWidgets('M12 messages : verrou, nouvelle version (passer / garder), changement sanitaire, pause', (t) async {
      final repo = FakeParcoursRepository(
        plan: planB03(notices: const [
          PlanNotice(NoticeKind.settingRefused,
              {'who': 'Coop. avicole de Mfou', 'setting': 'le vide sanitaire', 'locked': '21 jours', 'mine': '14 jours'}),
          PlanNotice(NoticeKind.newVersion, {'change': 'Rappel Newcastle avancé au jour 18'}),
          PlanNotice(NoticeKind.sanitaryChange, {'who': 'Dr Ngono', 'what': 'un vaccin'}),
          PlanNotice(NoticeKind.paused, {'name': 'Dr Ngono', 'phone': '+237600000000'}),
        ]),
      );
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: repo);
      expect(find.text('Réglage non appliqué'), findsOneWidget);
      expect(find.text('Coop. avicole de Mfou a fixé le vide sanitaire à 21 jours. Votre choix (14 jours) a été annulé.'), findsOneWidget);
      expect(find.text('Rappel Newcastle avancé au jour 18. Vos tâches faites sont gardées.'), findsOneWidget);
      await t.tap(find.text('Passer à la nouvelle'));
      await t.tap(find.text('Garder l\'actuelle'));
      expect(repo.calls, ['version:true', 'version:false']);
      await t.scrollUntilVisible(find.text('Parcours mis en pause'), 200, scrollable: find.byType(Scrollable).first);
      expect(find.text('Changement sanitaire appliqué'), findsOneWidget);
      expect(find.text('Appeler Dr Ngono'), findsOneWidget);
    });

    testWidgets('chargement puis erreur avec « Réessayer » ; hors ligne : bandeau', (t) async {
      final repo = _BrokenRepo();
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: repo, offline: true);
      expect(find.text('Impossible d\'afficher le plan. Réessayez.'), findsOneWidget);
      expect(find.textContaining('Pas de réseau'), findsOneWidget);
      expect(find.text('Réessayer'), findsOneWidget);
    });

    testWidgets('plan vide', (t) async {
      const plan = PlanView(
        batchTitle: 'Bande B03', subtitle: 's', today: kToday, dayNumber: 1, totalDays: 45, phaseName: 'Démarrage',
        phases: [PlanPhase('Démarrage', PhaseState.current)],
      );
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository(plan: plan));
      expect(find.text('Aucune tâche pour le moment.'), findsOneWidget);
    });
  });

  group('M05 réaliser une tâche', () {
    testWidgets('hors ligne : mesure préremplie, enregistrement sur le téléphone, statut figé par le moteur', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/task/$kBatch/x?label=B03', repo: repo, offline: true);
      expect(find.text('Vaccin Gumboro dans l\'eau'), findsOneWidget);
      expect(find.text('Bande B03 · à faire jusqu\'au 14 déc.'), findsOneWidget);
      expect(find.text('Indispensable'), findsOneWidget);
      expect(find.text('Assoiffez 1 à 2 h. Eau sans chlore. Tout doit être bu en 2 h.'), findsOneWidget);
      expect(find.text('aujourd\'hui, 10 déc.'), findsOneWidget);
      expect(find.text('979'), findsOneWidget);
      expect(find.text('Effectif du jour : 979.'), findsOneWidget);
      expect(find.text('Sera aussi noté dans les soins de la bande.'), findsOneWidget);
      expect(find.text('C\'est enregistré sur le téléphone et sera envoyé plus tard.'), findsOneWidget);
      // pas de photo tant que le socle ne fournit pas l'appareil photo
      expect(find.text('Ajouter une photo'), findsNothing);

      await t.enterText(find.widgetWithText(TextField, 'Oiseaux vaccinés'), '950');
      await t.enterText(find.widgetWithText(TextField, 'Observation · Facultatif'), 'Bien bu en 1 h 30');
      await t.tap(find.text('C\'est fait'));
      await t.pumpAndSettle();
      expect(repo.lastCompletion!.measure, 950);
      expect(repo.lastCompletion!.observation, 'Bien bu en 1 h 30');
      expect(repo.lastCompletion!.doneDate, kToday);
      expect(repo.lastCompletion!.taskKey, 'x');
    });

    testWidgets('mesure demandée absente ou illisible : refusée sur place', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await t.enterText(find.widgetWithText(TextField, 'Oiseaux vaccinés'), '');
      await t.tap(find.text('C\'est fait'));
      await t.pump();
      expect(find.text('Entrez la mesure demandée.'), findsOneWidget);
      await t.enterText(find.widgetWithText(TextField, 'Oiseaux vaccinés'), '1.2.3');
      await t.pump();
      expect(find.text('Entrez un nombre.'), findsOneWidget);
      expect(repo.calls, isEmpty);
    });

    testWidgets('photo facultative : ajoutée, retirée, refusée au-delà de 300 Ko', (t) async {
      var size = 120 * 1024;
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo,
          picker: () async => ProofPhoto(localPath: '/p.jpg', sizeBytes: size));
      expect(find.text('Facultatif · envoyée au retour du réseau'), findsOneWidget);
      await t.ensureVisible(find.text('Ajouter une photo'));
      await t.tap(find.text('Ajouter une photo'));
      await t.pumpAndSettle();
      expect(find.text('Photo ajoutée'), findsOneWidget);
      await t.tap(find.text('Photo ajoutée'));
      await t.pumpAndSettle();
      expect(find.text('Ajouter une photo'), findsOneWidget);
      size = 301 * 1024;
      await t.tap(find.text('Ajouter une photo'));
      await t.pumpAndSettle();
      expect(find.text('Photo trop lourde (300 Ko au plus). Reprenez-la.'), findsOneWidget);
      expect(find.text('Photo ajoutée'), findsNothing);
      // la saisie reste possible sans photo
      await t.tap(find.text('C\'est fait'));
      await t.pumpAndSettle();
      expect(repo.lastCompletion!.photo, isNull);
    });

    testWidgets('refus du moteur : raison affichée, saisie conservée', (t) async {
      final repo = FakeParcoursRepository()..refuse = const ParcoursRefused('fenetre');
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await t.tap(find.text('C\'est fait'));
      await t.pumpAndSettle();
      expect(find.text('Date hors de la fenêtre de la tâche.'), findsOneWidget);
    });

    testWidgets('tâche introuvable', (t) async {
      final repo = FakeParcoursRepository();
      repo.taskValue = taskGumboro();
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: _NoTaskRepo());
      expect(find.text('Ce plan est introuvable sur ce téléphone.'), findsOneWidget);
    });
  });

  group('M06 / M07 reporter ou annuler', () {
    testWidgets('tâche normale : onglets Reporter et Annuler, motif obligatoire, report enregistré', (t) async {
      final repo = FakeParcoursRepository(taskValue: taskLitiere());
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await t.tap(find.widgetWithText(TextButton, 'Reporter'));
      await t.pumpAndSettle();
      expect(find.text('Annuler'), findsOneWidget); // l'onglet
      expect(find.text('Demain'), findsOneWidget);
      expect(find.text('Autre date'), findsOneWidget);
      expect(find.text('Pourquoi ? (obligatoire)', findRichText: true), findsOneWidget);
      expect(find.text('Autre raison'), findsOneWidget);
      // sans date ni motif : le bouton est inactif
      final submit = find.widgetWithText(TextButton, 'Reporter').last;
      expect(t.widget<TextButton>(submit).onPressed, isNull);
      await t.tap(find.text('Demain'));
      await t.pump();
      expect(t.widget<TextButton>(find.widgetWithText(TextButton, 'Reporter au ven. 11 déc.')).onPressed, isNull);
      await t.tap(find.text('Matériel en panne'));
      await t.pump();
      await t.tap(find.widgetWithText(TextButton, 'Reporter au ven. 11 déc.'));
      await t.pumpAndSettle();
      expect(repo.calls, ['postpone:2026-12-11:materiel']);
    });

    testWidgets('annuler une tâche normale : motif, confirmation, bouton rouge', (t) async {
      final repo = FakeParcoursRepository(taskValue: taskLitiere());
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await t.tap(find.widgetWithText(TextButton, 'Reporter'));
      await t.pumpAndSettle();
      await t.tap(find.text('Annuler'));
      await t.pumpAndSettle();
      expect(find.text('Bande vendue'), findsOneWidget);
      expect(find.text('Déjà fait ailleurs'), findsOneWidget);
      expect(find.text('Nouvelle date'), findsNothing);
      expect(t.widget<TextButton>(find.widgetWithText(TextButton, 'Annuler la tâche')).onPressed, isNull);
      await t.tap(find.text('Déjà fait ailleurs'));
      await t.pump();
      await t.tap(find.widgetWithText(TextButton, 'Annuler la tâche'));
      await t.pumpAndSettle();
      expect(find.text('Annuler cette tâche ?'), findsOneWidget);
      expect(repo.calls, isEmpty);
      await t.tap(find.text('Annuler la tâche').last);
      await t.pumpAndSettle();
      expect(repo.calls, ['cancel:deja']);
    });

    testWidgets('tâche indispensable : AUCUN bouton ni onglet Annuler, dates dans la fenêtre seulement (SEC-PARC-38)', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await t.tap(find.widgetWithText(TextButton, 'Reporter'));
      await t.pumpAndSettle();
      expect(find.textContaining('Annuler'), findsNothing);
      expect(find.text('Cette tâche protège la bande : elle ne peut pas être annulée. Vous pouvez la décaler jusqu\'au lun. 14 déc..'),
          findsOneWidget);
      expect(find.text('jeu. 11 déc.'), findsNothing); // 10 déc. = jeudi, 11 = vendredi
      expect(find.text('ven. 11 déc.'), findsOneWidget);
      expect(find.text('sam. 12 déc.'), findsOneWidget);
      expect(find.text('dim. 13 déc.'), findsOneWidget);
      expect(find.text('lun. 14 déc.'), findsOneWidget);
      expect(find.text('mar. 15 déc.'), findsNothing);
      expect(find.text('Autre date'), findsNothing); // pas de date libre hors fenêtre
      expect(find.text('Demain'), findsNothing);
      expect(find.text('Vaccin pas encore reçu'), findsOneWidget);
      expect(find.text('Appeler Dr Ngono'), findsOneWidget);
      await t.tap(find.text('ven. 11 déc.'));
      await t.tap(find.text('Avis du vétérinaire'));
      await t.pump();
      await t.tap(find.widgetWithText(TextButton, 'Reporter au ven. 11 déc.'));
      await t.pumpAndSettle();
      expect(repo.calls, ['postpone:2026-12-11:veto']);
    });

    testWidgets('indispensable en fin de fenêtre : plus aucune date, report impossible', (t) async {
      const task = PlanTask(
        key: 'k', title: 'Vaccin', status: TaskStatusKind.aFaire, dueDate: kToday, windowStart: kToday,
        windowEnd: kToday, critical: true, postponeReasons: [ReasonOption('veto', 'Avis du vétérinaire')],
      );
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: task));
      await t.tap(find.widgetWithText(TextButton, 'Reporter'));
      await t.pumpAndSettle();
      expect(find.text('Plus de date possible : la fenêtre se termine.'), findsOneWidget);
      await t.tap(find.text('Avis du vétérinaire'));
      await t.pump();
      expect(t.widget<TextButton>(find.widgetWithText(TextButton, 'Reporter').last).onPressed, isNull);
    });

    testWidgets('refus du serveur ou du moteur au report : message et feuille gardée', (t) async {
      final repo = FakeParcoursRepository(taskValue: taskLitiere())..refuse = const ParcoursRefused('fenetre');
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await t.tap(find.widgetWithText(TextButton, 'Reporter'));
      await t.pumpAndSettle();
      await t.tap(find.text('Demain'));
      await t.tap(find.text('Matériel en panne'));
      await t.pump();
      await t.tap(find.widgetWithText(TextButton, 'Reporter au ven. 11 déc.'));
      await t.pumpAndSettle();
      expect(find.text('Date hors de la fenêtre de la tâche.'), findsOneWidget);
    });
  });

  group('M00 légende', () {
    testWidgets('chaque statut a une icône et un mot', (t) async {
      await pumpParcours(t, '/parcours/legend', repo: FakeParcoursRepository());
      for (final w in [
        'À venir', 'À faire', 'En retard', 'Reportée', 'Faite à temps', 'Faite en retard', 'Pas faite', 'Annulée',
        'Sans objet', 'Indispensable', 'Ajustée par vous',
      ]) {
        expect(find.text(w), findsOneWidget, reason: w);
      }
    });
  });

  group('accessibilité', () {
    for (final entry in {
      'choix': '/parcours/choose/$kBatch',
      'démarrage': '/parcours/start/$kBatch?ref=x',
      'plan': '/parcours/plan/$kBatch',
      'réalisation': '/parcours/task/$kBatch/x',
    }.entries) {
      testWidgets('${entry.key} : 360x640, texte 1,3x, aucun débordement, cibles >= 44 dp', (t) async {
        await pumpParcours(t, entry.value, repo: FakeParcoursRepository(), textScale: 1.3, offline: true, size: const Size(360, 640));
        expect(t.takeException(), isNull);
        _expectTapTargets(t);
        final sem = t.ensureSemantics();
        expect(find.byType(Semantics), findsWidgets);
        sem.dispose();
      });
    }

    testWidgets('feuille de report 1,3x : aucun débordement, cibles >= 44 dp', (t) async {
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(), textScale: 1.3, size: const Size(360, 640));
      await t.tap(find.widgetWithText(TextButton, 'Reporter'));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      _expectTapTargets(t);
    });
  });
}

void _expectTapTargets(WidgetTester t) {
  final targets = find.byWidgetPredicate((w) => w is InkWell && w.onTap != null || w is TextButton);
  for (final e in targets.evaluate()) {
    // L'IconButton du Material réserve déjà 48 dp de zone tactile autour de son encre de 40 dp.
    if (find.ancestor(of: find.byWidget(e.widget), matching: find.byType(IconButton)).evaluate().isNotEmpty) continue;
    final size = t.getSize(find.byWidget(e.widget).first);
    expect(size.height, greaterThanOrEqualTo(44), reason: '${e.widget} ${size.height}');
    expect(size.width, greaterThanOrEqualTo(44), reason: '${e.widget} ${size.width}');
  }
  for (final b in find.byType(IconButton).evaluate()) {
    final size = t.getSize(find.byWidget(b.widget));
    expect(size.height, greaterThanOrEqualTo(44));
    expect(size.width, greaterThanOrEqualTo(44));
  }
}

class _BrokenRepo extends FakeParcoursRepository {
  @override
  Stream<PlanView> watchPlan(String batchId) => Stream.error(StateError('base illisible'));
}

class _NoTaskRepo extends FakeParcoursRepository {
  @override
  Future<PlanTask?> task(String batchId, String taskKey) async => null;
}
