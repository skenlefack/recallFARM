// ME-PARC-01 — widgets des parcours (D-17 P-2, P-10, P-13 ; SEC-PARC-38, ENGINES §9.13) : choix, démarrage (ancres
// debut et cible), plan, réalisation, report / annulation, états vides, refus et messages. Les règles de statut et les
// actions permises viennent du dépôt (le moteur) : ici on vérifie ce que l'écran en fait.
import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/i18n/strings_en.dart';
import 'package:recallfarm/core/i18n/strings_fr.dart';
import 'package:recallfarm/features/parcours/batch_plan_screen.dart';
import 'package:recallfarm/features/parcours/parcours_models.dart';
import 'package:recallfarm/features/parcours/parcours_repository.dart';
import 'package:recallfarm/features/parcours/parcours_strings.dart';
import 'package:recallfarm/features/parcours/parcours_widgets.dart';
import 'package:recallfarm/features/parcours/postpone_sheet.dart' show PostponeSheet;
import 'package:recallfarm/features/shell/top_bar_frame.dart' show topBarHiddenFor;

import 'parcours_support.dart';

const _loadingRoute = '/parcours/choose/$kBatch';

Finder _btn(String label) => find.widgetWithText(TextButton, label);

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

    test('dates de report : la plage vient du moteur, bornée à `to`', () {
      expect(postponeDates(from: '2026-12-11', to: '2026-12-14'), ['2026-12-11', '2026-12-12', '2026-12-13', '2026-12-14']);
      expect(postponeDates(from: '2026-12-13', to: '2026-12-14'), ['2026-12-13', '2026-12-14']);
      expect(postponeDates(from: '2026-12-15', to: '2026-12-14'), isEmpty);
      expect(postponeDates(from: '2026-12-11', to: '2027-01-14', max: 2), ['2026-12-11', '2026-12-12']);
    });

    test('la barre globale couvre les routes parcours', () {
      expect(topBarHiddenFor('/parcours/plan/$kBatch'), isFalse);
      expect(topBarHiddenFor('/parcours/task/$kBatch/x'), isFalse);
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

    test('toute clé utilisée par le code est définie, toute clé définie est utilisée, aucun « FCFA » en dur', () {
      final used = <String>{};
      final all = StringBuffer();
      for (final f in Directory('lib/features/parcours').listSync().whereType<File>().where((f) => f.path.endsWith('.dart'))) {
        if (f.path.endsWith('parcours_strings.dart')) continue;
        final src = f.readAsStringSync();
        all.write(src);
        final code = const LineSplitter().convert(src).where((l) => !l.trimLeft().startsWith('//'));
        expect(code.any((l) => l.contains('FCFA')), isFalse, reason: f.path);
        for (final m in RegExp(r"'(parcours_[a-z0-9_]+)'").allMatches(src)) {
          used.add(m.group(1)!);
        }
      }
      for (final k in used) {
        expect(kParcoursStringsFr.containsKey(k), isTrue, reason: k);
      }
      // Clés composées : statut, qualité, difficulté, notice, motif, refus.
      final composed = <String>{
        for (final q in ExpertQuality.values) ...['parcours_quality_${q.name}', 'parcours_quality_${q.name}_a'],
        for (final d in Difficulty.values) 'parcours_difficulty_${d.name}',
        for (final n in ['refused', 'version', 'sanitary', 'paused']) ...['parcours_notice_${n}_title', 'parcours_notice_${n}_body'],
        for (final r in _reasonCodes) 'parcours_reason_$r',
        'parcours_refused_indisponible',
        for (final e in kRefusalCodes.entries) ...[
          'parcours_refused_${e.key.name}_other',
          for (final c in e.value) 'parcours_refused_${e.key.name}_$c',
        ],
      };
      for (final k in composed) {
        expect(kParcoursStringsFr.containsKey(k), isTrue, reason: k);
      }
      final unused = kParcoursStringsFr.keys.where((k) => !used.contains(k) && !composed.contains(k));
      expect(unused, isEmpty, reason: 'clés mortes : $unused');
    });
  });

  group('M01 choix du parcours (P-2, P-13)', () {
    testWidgets('catalogue : durée, marge « ≈ » aux prix moyens du pays, difficulté, validé par, coopérative', (t) async {
      await pumpParcours(t, _loadingRoute, repo: FakeParcoursRepository());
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
      expect(find.text('Coop. de Mfou'), findsOneWidget);
      expect(find.text('Adapté par votre coopérative'), findsOneWidget);
      expect(find.textContaining('calculée avec les prix moyens du pays'), findsOneWidget);
      expect(find.textContaining('FCFA'), findsNothing);
      expect(find.textContaining('bande'), findsNothing);
    });

    testWidgets('continuer ouvre le démarrage ; sans parcours enregistre le choix puis ouvre le lot', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, _loadingRoute, repo: repo);
      await t.tap(find.text('Poulet local amélioré en 84 jours'));
      await t.pump();
      await t.tap(find.text('Continuer avec ce parcours'));
      await t.pumpAndSettle();
      expect(find.text('Démarrer le lot'), findsWidgets);
      await t.tap(find.byTooltip('Retour'));
      await t.pumpAndSettle();
      await t.tap(find.text('Suivre le lot sans parcours'));
      await t.pumpAndSettle();
      expect(repo.calls, contains('skip'));
      expect(find.text('lot $kBatch'), findsOneWidget);
    });

    testWidgets('« sans parcours » : un seul envoi malgré un double appui, puis échec dit sans quitter l\'écran', (t) async {
      final repo = FakeParcoursRepository()
        ..refuse = const ParcoursRefused('indisponible')
        ..gate = Completer<void>();
      await pumpParcours(t, _loadingRoute, repo: repo);
      await t.tap(find.text('Suivre le lot sans parcours'));
      await t.pump();
      // en cours : le bouton montre l'attente et ne peut plus partir une seconde fois
      expect(find.byType(CircularProgressIndicator), findsOneWidget);
      expect(find.text('Suivre le lot sans parcours'), findsNothing);
      repo.gate!.complete();
      await t.pumpAndSettle();
      expect(repo.calls.where((c) => c == 'skip'), hasLength(1));
      expect(find.text('Les parcours ne sont pas encore disponibles sur ce téléphone.'), findsOneWidget);
      expect(find.text('Quel parcours suivre ?'), findsOneWidget);
    });

    testWidgets('M11 aucun parcours pour la production', (t) async {
      final repo = FakeParcoursRepository(
          catalogueView: const CatalogueView(status: CatalogueStatus.empty, batchLabel: 'Nouvelle portée · Chiens'));
      await pumpParcours(t, _loadingRoute, repo: repo);
      expect(find.text('Pas encore de parcours pour cette production'), findsOneWidget);
      await t.tap(find.text('Continuer sans parcours'));
      await t.pumpAndSettle();
      expect(repo.calls, contains('skip'));
    });

    testWidgets('M11 parcours pas encore reçus : réessayer relit le catalogue', (t) async {
      final repo = FakeParcoursRepository(catalogueView: const CatalogueView(status: CatalogueStatus.notReceived));
      await pumpParcours(t, _loadingRoute, repo: repo, offline: true);
      expect(find.text('Parcours pas encore reçus'), findsOneWidget);
      expect(find.textContaining('Connectez-vous une fois'), findsOneWidget);
      expect(find.textContaining('Pas de réseau'), findsOneWidget);
      repo.catalogueView = CatalogueView(status: CatalogueStatus.ok, options: [optGlobal()]);
      await t.tap(find.text('Réessayer'));
      await t.pumpAndSettle();
      expect(find.text('Poulet de chair en 45 jours'), findsOneWidget);
    });

    testWidgets('dépôt du socle absent (UnavailableParcoursRepository) : écran « pas encore reçus »', (t) async {
      await pumpParcours(t, _loadingRoute, repo: const UnavailableParcoursRepository());
      expect(find.text('Parcours pas encore reçus'), findsOneWidget);
      // l'écriture échoue vraiment : rien n'est faussement enregistré
      await t.tap(find.text('Continuer sans parcours'));
      await t.pumpAndSettle();
      expect(find.text('Les parcours ne sont pas encore disponibles sur ce téléphone.'), findsOneWidget);
      expect(find.text('lot $kBatch'), findsNothing);
    });

    testWidgets('lecture du catalogue en échec : message humain et Réessayer, jamais l\'exception brute', (t) async {
      await pumpParcours(t, _loadingRoute, repo: _CatalogueBroken());
      expect(find.text('Impossible de lire les parcours. Réessayez.'), findsOneWidget);
      expect(find.textContaining('StateError'), findsNothing);
      expect(find.textContaining('base illisible'), findsNothing);
      expect(find.text('Réessayer'), findsOneWidget);
    });

    testWidgets('sans nom de produit ni prix : « ≈ 259 XAF » seul', (t) async {
      const o = ParcoursOption(
          ref: 'a@1', title: 'Parcours A', durationDays: 30, marginMinor: 259, currency: 'XAF', currencyMinorUnit: 0);
      final repo = FakeParcoursRepository(catalogueView: const CatalogueView(status: CatalogueStatus.ok, options: [o]));
      await pumpParcours(t, _loadingRoute, repo: repo);
      expect(find.text('≈ 259 XAF'), findsOneWidget);
    });

    testWidgets('anglais : libellés traduits', (t) async {
      await pumpParcours(t, _loadingRoute, repo: FakeParcoursRepository(), locale: const Locale('en'));
      expect(find.text('Which programme to follow?'), findsOneWidget);
      expect(find.text('Validated by a veterinarian'), findsOneWidget);
      expect(find.text('Difficulty'), findsWidgets);
    });
  });

  group('M02 démarrer le lot', () {
    testWidgets('ancre debut : aperçu du moteur, effectif obligatoire, démarrage puis plan', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/start/$kBatch?ref=poulet_chair_45j%403', repo: repo);
      expect(find.text('Date de démarrage'), findsWidgets);
      expect(find.text('4 étapes : préparation, démarrage, croissance, finition.'), findsOneWidget);
      expect(find.text('214 tâches dont 9 indispensables.'), findsOneWidget);
      expect(find.textContaining('Désinfecter le bâtiment'), findsOneWidget);
      expect(find.textContaining('jeu. 10 déc.'), findsOneWidget);
      expect(find.text('Mes réglages'), findsNothing); // routes ME-PARC-02 pas montées

      await t.tap(find.text('Commencer le lot'));
      await t.pump();
      expect(find.text('Entrez un nombre entier supérieur à zéro.'), findsOneWidget);
      expect(repo.calls.where((c) => c.startsWith('start')), isEmpty);

      await t.enterText(find.byType(TextField), '1000');
      await t.tap(find.text('Commencer le lot'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'start:poulet_chair_45j@3:2026-12-10:-:1000');
      expect(find.text('Bande B03'), findsOneWidget);
    });

    testWidgets('ancre cible : demande la date visée, le jour 0 vient du moteur, rien n\'est calculé à l\'écran', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/start/$kBatch?ref=embouche_120j%401&anchor=cible', repo: repo);
      expect(find.text('Date visée'), findsWidgets);
      expect(find.text('Choisissez une date pour voir le plan.'), findsOneWidget);
      // pas de date visée : pas d'aperçu, bouton inactif
      expect(repo.calls.where((c) => c.startsWith('preview')), isEmpty);
      expect(t.widget<TextButton>(_btn('Commencer le lot')).onPressed, isNull);

      await t.tap(find.text('Choisir une date'));
      await t.pumpAndSettle();
      await t.tap(find.descendant(of: find.byType(DatePickerDialog), matching: find.text('20')));
      await t.tap(find.text('OK'));
      await t.pumpAndSettle();
      expect(repo.calls, contains('preview:-:2026-12-20'));
      // 20 déc. 2026 - 119 jours = 23 août 2026, donné par le dépôt (startFromTarget)
      expect(find.textContaining('Le lot démarre le'), findsOneWidget);
      expect(find.textContaining('23 août'), findsOneWidget);
      await t.enterText(find.byType(TextField), '40');
      await t.pump();
      await t.tap(find.text('Commencer le lot'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'start:embouche_120j@1:-:2026-12-20:40');
    });

    testWidgets('le choix d\'un parcours à ancre cible passe l\'ancre au démarrage', (t) async {
      final repo = FakeParcoursRepository(
          catalogueView: CatalogueView(status: CatalogueStatus.ok, options: [optTarget, optGlobal()]));
      await pumpParcours(t, _loadingRoute, repo: repo);
      await t.tap(find.text('Continuer avec ce parcours'));
      await t.pumpAndSettle();
      expect(find.text('Date visée'), findsWidgets);
    });

    testWidgets('refus du moteur : texte propre à l\'écran et à la raison, le lot ne démarre pas', (t) async {
      final repo = FakeParcoursRepository()..refuse = const ParcoursRefused('avant_demarrage');
      await pumpParcours(t, '/parcours/start/$kBatch?ref=x', repo: repo);
      await t.enterText(find.byType(TextField), '500');
      await t.tap(find.text('Commencer le lot'));
      await t.pumpAndSettle();
      expect(find.text('Cette date est trop proche : le lot ne pourrait pas démarrer à temps.'), findsOneWidget);
      expect(find.text('Démarrer le lot'), findsWidgets);
    });

    testWidgets('raison inconnue : texte « autre » de l\'écran', (t) async {
      final repo = FakeParcoursRepository()..refuse = const ParcoursRefused('truc_nouveau');
      await pumpParcours(t, '/parcours/start/$kBatch?ref=x', repo: repo);
      await t.enterText(find.byType(TextField), '500');
      await t.tap(find.text('Commencer le lot'));
      await t.pumpAndSettle();
      expect(find.text('Le lot n\'a pas pu démarrer. Réessayez.'), findsOneWidget);
    });

    testWidgets('aperçu en échec : message, bouton Commencer inactif', (t) async {
      final repo = FakeParcoursRepository()..previewError = const ParcoursRefused('hors_bornes');
      await pumpParcours(t, '/parcours/start/$kBatch?ref=x', repo: repo);
      expect(find.text('Date de démarrage hors des limites permises.'), findsOneWidget);
      expect(t.widget<TextButton>(_btn('Commencer le lot')).onPressed, isNull);
    });

    testWidgets('aucune tâche, une seule tâche, aucun indispensable : textes au singulier ou sans mention', (t) async {
      final repo = _PreviewRepo(const StartPreview(
          parcoursTitle: 'P', batchLabel: 'L', phaseNames: ['unique'], taskCount: 1, criticalCount: 1));
      await pumpParcours(t, '/parcours/start/$kBatch?ref=x', repo: repo);
      expect(find.text('1 étape : unique.'), findsOneWidget);
      expect(find.text('1 tâche dont 1 indispensable.'), findsOneWidget);
      repo.preview0 = const StartPreview(parcoursTitle: 'P', batchLabel: 'L', phaseNames: [], taskCount: 214, criticalCount: 0);
      await pumpParcours(t, '/parcours/start/$kBatch?ref=y', repo: repo);
      expect(find.text('214 tâches.'), findsOneWidget);
    });

    testWidgets('liens réglages et situation de départ quand ME-PARC-02 est monté', (t) async {
      await pumpParcours(t, '/parcours/start/$kBatch?ref=x', repo: FakeParcoursRepository(), adjustRoutes: true);
      expect(find.text('Mes réglages'), findsNothing); // pas de réglages avant l'inscription du lot (revue ME-PARC-02)
      expect(find.text('Vos lots d\'avant'), findsOneWidget);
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
      expect(find.byIcon(Icons.play_arrow_rounded), findsOneWidget); // étape en cours : icône, pas la couleur seule
      expect(find.text('Plus de morts que prévu'), findsOneWidget);
      expect(find.byIcon(Icons.warning_amber_rounded), findsWidgets);
      expect(find.text('En retard'), findsWidgets);
      expect(find.text('À faire'), findsNWidgets(2));
      expect(find.text('Faite à temps'), findsOneWidget);
      expect(find.byIcon(Icons.schedule), findsNWidgets(2));
      expect(find.byIcon(Icons.check), findsOneWidget);
      expect(find.text('Indispensable'), findsNWidgets(2));
      expect(find.text('Prévu le 7 déc. · encore possible'), findsOneWidget);
      expect(find.text('Jusqu\'au 14 déc. · eau sans chlore'), findsOneWidget);
      expect(find.text('31 °C noté à 7 h 10'), findsOneWidget);
      expect(t.getTopLeft(find.text('Agrandir le cercle')).dy, lessThan(t.getTopLeft(find.text('Vaccin Gumboro dans l\'eau')).dy));
      await t.scrollUntilVisible(find.text('Voir les 12 tâches à venir'), 300, scrollable: find.byType(Scrollable).first);
      expect(find.text('Contrôle lointain 1'), findsNothing);
      await t.tap(find.text('Voir les 12 tâches à venir'));
      await t.pumpAndSettle();
      await t.scrollUntilVisible(find.text('Contrôle lointain 1'), 300, scrollable: find.byType(Scrollable).first);
      await t.scrollUntilVisible(find.text('Réduire la liste'), 300, scrollable: find.byType(Scrollable).first);
      expect(find.text('Réduire la liste'), findsOneWidget);
    });

    testWidgets('« Ajustée par vous », « Reportée au », écart de jours et mention d\'un report', (t) async {
      final plan = planB03();
      final withExtras = PlanView(
        batchTitle: plan.batchTitle,
        subtitle: plan.subtitle,
        today: plan.today,
        dayNumber: 10,
        totalDays: 45,
        phaseName: 'Démarrage',
        phases: plan.phases,
        todayTasks: [
          mk('d#1', 'Peser 10 oiseaux', TaskStatusKind.faiteEnRetard, '2026-12-08', ecart: 2, doneNote: 'Fait le 10 déc.'),
          mk('e#1', 'Contrôle eau', TaskStatusKind.faiteATemps, '2026-12-09', ecart: -1, doneNote: 'Eau claire'),
          mk('f#1', 'Retourner la litière', TaskStatusKind.aFaire, '2026-12-10', postponed: true, reportedTo: '2026-12-10'),
        ],
        upcoming: plan.upcoming.take(3).toList(),
      );
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository(plan: withExtras));
      expect(find.text('Fait le 10 déc. · 2 j après la fenêtre'), findsOneWidget);
      expect(find.text('Eau claire · 1 j avant la fenêtre'), findsOneWidget);
      expect(find.textContaining('reportée au 10 déc.'), findsOneWidget);
      expect(find.text('Ajustée par vous'), findsOneWidget);
      expect(find.text('Reportée au 16 déc.'), findsOneWidget);
      expect(find.text('mer. 16 déc. · motif : pas de copeaux'), findsOneWidget);
    });

    testWidgets('toucher une ligne ouvre la réalisation de cette tâche (M05)', (t) async {
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository());
      await t.tap(find.text('Vaccin Gumboro dans l\'eau'));
      await t.pumpAndSettle();
      expect(find.text('Bande B03 · à faire jusqu\'au 14 déc.'), findsOneWidget);
      expect(find.text('C\'est fait'), findsOneWidget);
    });

    testWidgets('une tâche reportée reste ouvrable : le dépôt le dit (canComplete, canPostpone)', (t) async {
      final repo = FakeParcoursRepository(taskValue: taskReportee());
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: repo);
      await t.scrollUntilVisible(find.text('Reportée au 16 déc.'), 300, scrollable: find.byType(Scrollable).first);
      await t.tap(find.text('Reportée au 16 déc.'));
      await t.pumpAndSettle();
      expect(find.text('C\'est fait'), findsOneWidget);
      expect(find.text('Reporter'), findsOneWidget);
    });

    testWidgets('« Pas faite » : ligne non ouvrable, aucune navigation', (t) async {
      final plan = PlanView(
        batchTitle: 'Bande B03', subtitle: 's', today: kToday, dayNumber: 30, totalDays: 45, phaseName: 'Croissance',
        phases: const [PlanPhase('Croissance', PhaseState.current)],
        overdue: [mk('x#1', 'Peser 10 oiseaux', TaskStatusKind.pasFaite, '2026-11-20')],
      );
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository(plan: plan));
      expect(find.text('Pas faite'), findsOneWidget);
      expect(find.text('En retard'), findsNothing); // pas de pastille « En retard » : la tâche n'est plus rattrapable
      expect(find.byIcon(Icons.close), findsOneWidget);
      final row = t.widget<TaskRow>(find.byType(TaskRow));
      expect(row.onTap, isNull);
      expect(row.onMore, isNull);
      await t.tap(find.text('Peser 10 oiseaux'));
      await t.pumpAndSettle();
      expect(find.byType(BatchPlanScreen), findsOneWidget);
      expect(find.text('C\'est fait'), findsNothing);
    });

    testWidgets('le menu de la ligne ouvre la feuille de report depuis le plan', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: repo);
      await t.tap(find.byTooltip('Reporter ou annuler').first);
      await t.pumpAndSettle();
      expect(find.text('Pourquoi ? (obligatoire)', findRichText: true), findsOneWidget);
    });

    testWidgets('M12 messages : verrou, nouvelle version (passer / garder, un seul envoi), sanitaire, pause', (t) async {
      final repo = FakeParcoursRepository(
        plan: planB03(notices: const [
          PlanNotice(NoticeKind.settingRefused,
              {'who': 'Coop. avicole de Mfou', 'setting': 'le vide sanitaire', 'locked': '21 jours', 'mine': '14 jours'}),
          PlanNotice(NoticeKind.newVersion, {'change': 'Rappel Newcastle avancé au jour 18'}),
          PlanNotice(NoticeKind.sanitaryChange, {'who': 'Dr Ngono', 'what': 'un vaccin'}),
          PlanNotice(NoticeKind.paused, {'name': 'Dr Ngono', 'phone': '+237600000000'}),
        ]),
      )..gate = null;
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: repo);
      expect(find.text('Réglage non appliqué'), findsOneWidget);
      expect(find.text('Coop. avicole de Mfou a fixé le vide sanitaire à 21 jours. Votre choix (14 jours) a été annulé.'), findsOneWidget);
      expect(find.text('Rappel Newcastle avancé au jour 18. Vos tâches faites sont gardées.'), findsOneWidget);
      await t.tap(find.text('Passer à la nouvelle'));
      await t.pumpAndSettle();
      await t.tap(find.text('Garder l\'actuelle'));
      await t.pumpAndSettle();
      expect(repo.calls, ['version:true', 'version:false']);
      await t.scrollUntilVisible(find.text('Parcours mis en pause'), 200, scrollable: find.byType(Scrollable).first);
      expect(find.text('Changement sanitaire appliqué'), findsOneWidget);
      expect(find.text('Appeler Dr Ngono'), findsOneWidget);
    });

    testWidgets('réponse à la nouvelle version : double appui = un envoi ; échec dit', (t) async {
      final repo = FakeParcoursRepository(
        plan: planB03(notices: const [PlanNotice(NoticeKind.newVersion, {'change': 'Rappel avancé'})]),
      )..gate = Completer<void>();
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: repo);
      await t.tap(find.text('Passer à la nouvelle'));
      await t.pump();
      expect(t.widget<TextButton>(_btn('Garder l\'actuelle')).onPressed, isNull); // « en cours » : plus rien ne part
      repo.gate!.complete();
      repo.refuse = const ParcoursRefused('indisponible');
      await t.pumpAndSettle();
      expect(repo.calls.where((c) => c.startsWith('version')), hasLength(1));
    });

    testWidgets('échec de la réponse à la version : « Votre réponse n\'a pas été enregistrée »', (t) async {
      final repo = FakeParcoursRepository(
        plan: planB03(notices: const [PlanNotice(NoticeKind.newVersion, {'change': 'Rappel avancé'})]),
      )..refuse = const ParcoursRefused('autre_chose');
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: repo);
      await t.tap(find.text('Passer à la nouvelle'));
      await t.pumpAndSettle();
      expect(find.text('Votre réponse n\'a pas été enregistrée. Réessayez.'), findsOneWidget);
    });

    testWidgets('erreur du plan avec « Réessayer » ; hors ligne : bandeau', (t) async {
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: _PlanBroken(), offline: true);
      expect(find.text('Impossible d\'afficher le plan. Réessayez.'), findsOneWidget);
      expect(find.textContaining('base illisible'), findsNothing);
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

    testWidgets('alerte grave : autre icône que l\'alerte à surveiller', (t) async {
      const plan = PlanView(
        batchTitle: 'B', subtitle: 's', today: kToday, dayNumber: 1, totalDays: 45, phaseName: 'D',
        phases: [PlanPhase('D', PhaseState.current)],
        alerts: [
          PlanAlert(title: 'A surveiller', detail: 'd'),
          PlanAlert(title: 'Grave', detail: 'd', severity: AlertSeverity.critical),
        ],
      );
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository(plan: plan));
      expect(find.byIcon(Icons.warning_amber_rounded), findsOneWidget);
      expect(find.byIcon(Icons.report_outlined), findsOneWidget);
    });
  });

  group('M05 réaliser une tâche', () {
    testWidgets('hors ligne : nom du lot lu du dépôt, mesure préremplie, exemple d\'observation, enregistrement local', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo, offline: true);
      expect(find.text('Vaccin Gumboro dans l\'eau'), findsOneWidget);
      expect(find.text('Bande B03 · à faire jusqu\'au 14 déc.'), findsOneWidget);
      expect(find.text('Indispensable'), findsOneWidget);
      expect(find.text('Assoiffez 1 à 2 h. Eau sans chlore. Tout doit être bu en 2 h.'), findsOneWidget);
      expect(find.text('aujourd\'hui, 10 déc.'), findsOneWidget);
      expect(find.text('979'), findsOneWidget);
      expect(find.text('Effectif du jour : 979.'), findsOneWidget);
      expect(find.text('Sera aussi noté dans les soins de la bande.'), findsOneWidget);
      expect(find.text('Ex. : vaccin bien bu en 1 h 30'), findsOneWidget);
      expect(find.text('C\'est enregistré sur le téléphone et sera envoyé plus tard.'), findsOneWidget);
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

    testWidgets('observation limitée à 280 caractères', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await t.enterText(find.widgetWithText(TextField, 'Observation · Facultatif'), 'a' * 400);
      await t.tap(find.text('C\'est fait'));
      await t.pumpAndSettle();
      expect(repo.lastCompletion!.observation, hasLength(280));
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

    testWidgets('photo facultative : ajoutée, retirée, refusée au-delà de 300 Ko, saisie possible sans photo', (t) async {
      var size = 120 * 1024;
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo, picker: () async => ProofPhoto(localPath: '/p.jpg', sizeBytes: size));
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
      await t.tap(find.text('C\'est fait'));
      await t.pumpAndSettle();
      expect(repo.lastCompletion!.photo, isNull);
    });

    testWidgets('refus du moteur : texte de l\'écran selon la raison', (t) async {
      for (final (code, text) in [
        ('date_future', 'La date de réalisation ne peut pas être dans le futur.'),
        ('antidate', 'Cette date est trop ancienne pour être saisie.'),
        ('avant_demarrage', 'Cette date est avant le démarrage du lot.'),
        ('statut_inactif', 'Cette tâche n\'est plus à faire.'),
        ('fige', 'Cette tâche est déjà figée.'),
        ('inconnu_du_futur', 'La tâche n\'a pas été enregistrée. Réessayez.'),
      ]) {
        final repo = FakeParcoursRepository()..refuse = ParcoursRefused(code);
        await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
        await t.tap(find.text('C\'est fait'));
        await t.pumpAndSettle();
        expect(find.text(text), findsOneWidget, reason: code);
      }
    });

    testWidgets('tâche non ouvrable (lien, notification) : lecture seule, aucun « C\'est fait », aucun Reporter', (t) async {
      final task = mk('x#1', 'Peser 10 oiseaux', TaskStatusKind.pasFaite, '2026-11-20', reason: 'autre');
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: task));
      expect(find.text('Peser 10 oiseaux'), findsOneWidget);
      expect(find.text('Pas faite'), findsOneWidget);
      expect(find.text('Cette tâche n\'est plus à faire. Vous pouvez la consulter.'), findsOneWidget);
      expect(find.text('C\'est fait'), findsNothing);
      expect(find.text('Reporter'), findsNothing);
      expect(find.byType(TextField), findsNothing);
    });

    testWidgets('tâche réalisable mais pas reportable : « C\'est fait » sans « Reporter »', (t) async {
      final task = mk('x#1', 'Relevé', TaskStatusKind.aFaire, kToday, postpone: false, cancel: false);
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: task));
      expect(find.text('C\'est fait'), findsOneWidget);
      expect(find.text('Reporter'), findsNothing);
    });

    testWidgets('tâche introuvable ; lecture en échec avec Réessayer', (t) async {
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: _NoTaskRepo());
      expect(find.text('Ce plan est introuvable sur ce téléphone.'), findsOneWidget);
      await pumpParcours(t, '/parcours/task/$kBatch/y', repo: _TaskBroken());
      expect(find.text('Impossible d\'afficher le plan. Réessayez.'), findsOneWidget);
      expect(find.textContaining('illisible'), findsNothing);
    });
  });

  group('M06 / M07 reporter ou annuler', () {
    Future<void> openSheet(WidgetTester t) async {
      await t.tap(_btn('Reporter'));
      await t.pumpAndSettle();
    }

    testWidgets('tâche normale : onglets, puces à la largeur du texte, motif obligatoire, report avec codes du contrat', (t) async {
      final repo = FakeParcoursRepository(taskValue: taskLitiere());
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await openSheet(t);
      expect(find.text('Annuler'), findsOneWidget);
      expect(find.text('Demain'), findsOneWidget);
      expect(find.text('Autre date'), findsOneWidget);
      expect(find.text('Autre raison'), findsOneWidget);
      // puces côte à côte : pas pleine largeur
      expect(t.getSize(find.ancestor(of: find.text('Demain'), matching: find.byType(Container)).first).width, lessThan(200));
      expect(t.getSize(find.ancestor(of: find.text('sam. 12 déc.'), matching: find.byType(Container)).first).width, lessThan(250));
      expect(t.widget<TextButton>(_btn('Reporter').last).onPressed, isNull);
      await t.tap(find.text('Demain'));
      await t.pump();
      expect(t.widget<TextButton>(_btn('Reporter au ven. 11 déc.')).onPressed, isNull);
      await t.tap(find.text('Matériel en panne'));
      await t.pump();
      await t.tap(_btn('Reporter au ven. 11 déc.'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'postpone:2026-12-11:materiel_indisponible');
    });

    testWidgets('plage du moteur : la première date est celle du moteur (début de fenêtre), pas « demain »', (t) async {
      final task = mk('w#1', 'Peser', TaskStatusKind.aVenir, '2026-12-14', from: '2026-12-13', to: '2027-01-14');
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: task));
      await openSheet(t);
      expect(find.text('Demain'), findsNothing);
      expect(find.text('dim. 13 déc.'), findsOneWidget);
      expect(find.text('lun. 14 déc.'), findsOneWidget);
      expect(find.text('ven. 11 déc.'), findsNothing);
    });

    testWidgets('« Autre date » est bornée par la plage du moteur', (t) async {
      final task = mk('w#1', 'Peser', TaskStatusKind.aFaire, kToday, to: '2026-12-20');
      final repo = FakeParcoursRepository(taskValue: task);
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await openSheet(t);
      await t.tap(find.text('Autre date'));
      await t.pumpAndSettle();
      await t.tap(find.descendant(of: find.byType(DatePickerDialog), matching: find.text('25'))); // au-delà du 20 : refusé
      await t.tap(find.text('OK'));
      await t.pumpAndSettle();
      await t.tap(find.text('Avis du vétérinaire'));
      await t.pump();
      await t.tap(_btn('Reporter au ven. 11 déc.'));
      await t.pumpAndSettle();
      expect(repo.calls.last, startsWith('postpone:2026-12-11'));
      expect(repo.calls.last, isNot(contains('2026-12-25')));
    });

    testWidgets('« Autre raison » : précision facultative de 280 caractères au plus transmise avec le motif', (t) async {
      final repo = FakeParcoursRepository(taskValue: taskLitiere());
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await openSheet(t);
      final sheetField = find.descendant(of: find.byType(PostponeSheet), matching: find.byType(TextField));
      expect(sheetField, findsNothing);
      await t.tap(find.text('Demain'));
      await t.tap(find.text('Autre raison'));
      await t.pump();
      await t.enterText(sheetField, 'x' * 400);
      await t.pump();
      await t.tap(_btn('Reporter au ven. 11 déc.'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'postpone:2026-12-11:autre:${'x' * 280}');
    });

    testWidgets('annuler une tâche normale : motif du contrat, confirmation, bouton rouge', (t) async {
      final repo = FakeParcoursRepository(taskValue: taskLitiere());
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await openSheet(t);
      await t.tap(find.text('Annuler'));
      await t.pumpAndSettle();
      expect(find.text('Lot vendu'), findsOneWidget);
      expect(find.text('Déjà fait ailleurs'), findsOneWidget);
      expect(find.text('Nouvelle date'), findsNothing);
      expect(t.widget<TextButton>(_btn('Annuler la tâche')).onPressed, isNull);
      await t.tap(find.text('Déjà fait ailleurs'));
      await t.pump();
      await t.tap(_btn('Annuler la tâche'));
      await t.pumpAndSettle();
      expect(find.text('Annuler cette tâche ?'), findsOneWidget);
      expect(repo.calls.where((c) => c.startsWith('cancel')), isEmpty);
      await t.tap(find.text('Annuler la tâche').last);
      await t.pumpAndSettle();
      expect(repo.calls.last, 'cancel:deja_fait_ailleurs');
    });

    testWidgets('tâche indispensable : AUCUN bouton ni onglet Annuler, plage du moteur seulement (SEC-PARC-38)', (t) async {
      final repo = FakeParcoursRepository();
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await openSheet(t);
      expect(find.textContaining('Annuler'), findsNothing);
      expect(
          find.text(
              'Cette tâche protège le lot : elle ne peut pas être annulée. Vous pouvez la décaler jusqu\'au lun. 14 déc..'),
          findsOneWidget);
      for (final d in ['ven. 11 déc.', 'sam. 12 déc.', 'dim. 13 déc.', 'lun. 14 déc.']) {
        expect(find.text(d), findsOneWidget, reason: d);
      }
      expect(find.text('mar. 15 déc.'), findsNothing);
      expect(find.text('Autre date'), findsNothing);
      expect(find.text('Demain'), findsNothing);
      expect(find.text('Vaccin pas encore reçu'), findsOneWidget);
      expect(find.text('Appeler Dr Ngono'), findsOneWidget);
      await t.tap(find.text('ven. 11 déc.'));
      await t.tap(find.text('Avis du vétérinaire'));
      await t.pump();
      await t.tap(_btn('Reporter au ven. 11 déc.'));
      await t.pumpAndSettle();
      expect(repo.calls.last, 'postpone:2026-12-11:avis_veterinaire');
    });

    testWidgets('indispensable : même si le dépôt permettait l\'annulation, l\'écran ne la propose jamais', (t) async {
      final task = mk('v#1', 'Vaccin', TaskStatusKind.aFaire, kToday, critical: true, cancel: true, windowEnd: '2026-12-14');
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: task));
      await openSheet(t);
      expect(find.textContaining('Annuler'), findsNothing);
    });

    testWidgets('indispensable en fin de fenêtre : plus aucune date, report impossible', (t) async {
      const task = PlanTask(
        key: 'k', title: 'Vaccin', status: TaskStatusKind.aFaire, dueDate: kToday, windowStart: kToday,
        windowEnd: kToday, critical: true, postponeReasons: [ReasonOption('avis_veterinaire', 'Avis du vétérinaire')],
        canComplete: true, canPostpone: true, canCancel: false, postponeFrom: '2026-12-11', postponeTo: kToday,
        batchLabel: 'Bande B03',
      );
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: task));
      await openSheet(t);
      expect(find.text('Plus de date possible pour cette tâche.'), findsOneWidget);
      await t.tap(find.text('Avis du vétérinaire'));
      await t.pump();
      expect(t.widget<TextButton>(_btn('Reporter').last).onPressed, isNull);
    });

    testWidgets('refus au report et à l\'annulation : un texte par raison et par écran', (t) async {
      for (final (code, text) in [
        ('report_hors_bornes', 'Cette date est hors des limites du report.'),
        ('critique', 'Une tâche indispensable ne se décale que dans sa fenêtre.'),
        ('statut_inactif', 'Cette tâche n\'est plus à faire : elle ne peut pas être reportée.'),
        ('motif_requis', 'Choisissez le motif du report.'),
        ('date_invalide', 'Cette date n\'est pas valable.'),
        ('autre_chose', 'Le report n\'a pas été enregistré. Réessayez.'),
      ]) {
        final repo = FakeParcoursRepository(taskValue: taskLitiere())..refuse = ParcoursRefused(code);
        await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
        await openSheet(t);
        await t.tap(find.text('Demain'));
        await t.tap(find.text('Matériel en panne'));
        await t.pump();
        await t.tap(_btn('Reporter au ven. 11 déc.'));
        await t.pumpAndSettle();
        expect(find.text(text), findsOneWidget, reason: code);
      }
      final repo = FakeParcoursRepository(taskValue: taskLitiere())..refuse = const ParcoursRefused('critique');
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: repo);
      await openSheet(t);
      await t.tap(find.text('Annuler'));
      await t.pumpAndSettle();
      await t.tap(find.text('Lot vendu'));
      await t.pump();
      await t.tap(_btn('Annuler la tâche'));
      await t.pumpAndSettle();
      await t.tap(find.text('Annuler la tâche').last);
      await t.pumpAndSettle();
      expect(find.text('Une tâche indispensable ne peut pas être annulée.'), findsOneWidget);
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
      testWidgets('${entry.key} : 360x640, texte 1,3x, défilement sans débordement, cibles et libellés', (t) async {
        final handle = t.ensureSemantics();
        await pumpParcours(t, entry.value, repo: FakeParcoursRepository(), textScale: 1.3, offline: true, size: const Size(360, 640));
        await _scrollThrough(t);
        await expectLater(t, meetsGuideline(androidTapTargetGuideline));
        await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
        handle.dispose();
      });
    }

    testWidgets('feuille de report 1,3x : défilement sans débordement, cibles et libellés', (t) async {
      final handle = t.ensureSemantics();
      await pumpParcours(t, '/parcours/task/$kBatch/x', repo: FakeParcoursRepository(taskValue: taskLitiere()), textScale: 1.3, size: const Size(360, 640));
      await t.tap(_btn('Reporter'));
      await t.pumpAndSettle();
      await _scrollThrough(t);
      await expectLater(t, meetsGuideline(androidTapTargetGuideline));
      await expectLater(t, meetsGuideline(labeledTapTargetGuideline));
      handle.dispose();
    });

    testWidgets('statut lu par un lecteur d\'écran : mot du statut et étiquettes dans le libellé de la ligne', (t) async {
      final handle = t.ensureSemantics();
      await pumpParcours(t, '/parcours/plan/$kBatch', repo: FakeParcoursRepository());
      expect(
        find.bySemanticsLabel('Vaccin Gumboro dans l\'eau, À faire, Indispensable, Jusqu\'au 14 déc. · eau sans chlore'),
        findsOneWidget,
      );
      expect(find.bySemanticsLabel('Agrandir le cercle, En retard, Prévu le 7 déc. · encore possible'), findsOneWidget);
      handle.dispose();
    });
  });
}

Future<void> _scrollThrough(WidgetTester t) async {
  expect(t.takeException(), isNull);
  final scrollables = find.byType(Scrollable);
  if (scrollables.evaluate().isEmpty) return;
  for (var i = 0; i < 6; i++) {
    await t.drag(scrollables.first, const Offset(0, -250));
    await t.pump();
    expect(t.takeException(), isNull, reason: 'débordement après le défilement $i');
  }
}

const _reasonCodes = [
  'lot_vendu', 'lot_cloture', 'sujet_mort', 'produit_indisponible', 'materiel_indisponible', 'avis_veterinaire',
  'meteo', 'deja_fait_ailleurs', 'erreur_de_saisie', 'autre',
];

class _CatalogueBroken extends FakeParcoursRepository {
  @override
  Future<CatalogueView> catalogue(String batchId) => Future.error(StateError('base illisible'));
}

class _PlanBroken extends FakeParcoursRepository {
  @override
  Stream<PlanView> watchPlan(String batchId) => Stream.error(StateError('base illisible'));
}

class _TaskBroken extends FakeParcoursRepository {
  @override
  Future<PlanTask?> task(String batchId, String taskKey) => Future.error(StateError('illisible'));
}

class _NoTaskRepo extends FakeParcoursRepository {
  @override
  Future<PlanTask?> task(String batchId, String taskKey) async => null;
}

class _PreviewRepo extends FakeParcoursRepository {
  _PreviewRepo(this.preview0);
  StartPreview preview0;

  @override
  Future<StartPreview> preview({required String batchId, required String ref, String? startDate, String? targetDate}) async =>
      preview0;
}
