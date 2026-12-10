// ME-PARC-01 — routes des écrans parcours (hors du shell : écrans plein cadre).
import 'package:flutter/widgets.dart';
import 'package:go_router/go_router.dart';

import 'baseline_screen.dart';
import 'batch_plan_screen.dart';
import 'choose_parcours_screen.dart';
import 'complete_task_screen.dart';
import 'parcours_models.dart';
import 'parcours_widgets.dart';
import 'personal_task_screen.dart';
import 'results_screen.dart';
import 'settings_screen.dart';
import 'start_batch_screen.dart';

List<RouteBase> parcoursRoutes(GlobalKey<NavigatorState> rootKey) => [
      GoRoute(
        path: '/parcours/choose/:batchId',
        parentNavigatorKey: rootKey,
        builder: (_, s) => ChooseParcoursScreen(batchId: s.pathParameters['batchId']!),
      ),
      GoRoute(
        path: '/parcours/start/:batchId',
        parentNavigatorKey: rootKey,
        builder: (_, s) => StartBatchScreen(
          batchId: s.pathParameters['batchId']!,
          parcoursRef: s.uri.queryParameters['ref'] ?? '',
          anchor: s.uri.queryParameters['anchor'] == 'cible' ? ParcoursAnchor.cible : ParcoursAnchor.debut,
        ),
      ),
      GoRoute(
        path: '/parcours/plan/:batchId',
        parentNavigatorKey: rootKey,
        builder: (_, s) => BatchPlanScreen(batchId: s.pathParameters['batchId']!),
      ),
      GoRoute(
        path: '/parcours/task/:batchId/:taskKey',
        parentNavigatorKey: rootKey,
        builder: (_, s) => CompleteTaskScreen(
          batchId: s.pathParameters['batchId']!,
          taskKey: s.pathParameters['taskKey']!,
        ),
      ),
      // ME-PARC-02 : réglages, situation de départ, tâches personnelles, résultats
      GoRoute(
        path: '/parcours/settings/:batchId',
        parentNavigatorKey: rootKey,
        builder: (_, s) => SettingsScreen(
          batchId: s.pathParameters['batchId']!,
          showTabs: s.uri.queryParameters['tabs'] != '0',
        ),
      ),
      GoRoute(
        path: '/parcours/baseline/:batchId',
        parentNavigatorKey: rootKey,
        builder: (_, s) => BaselineScreen(batchId: s.pathParameters['batchId']!),
      ),
      GoRoute(
        path: '/parcours/personal/:batchId',
        parentNavigatorKey: rootKey,
        builder: (_, s) => PersonalTaskScreen(batchId: s.pathParameters['batchId']!),
      ),
      GoRoute(
        path: '/parcours/results/:batchId',
        parentNavigatorKey: rootKey,
        builder: (_, s) => ResultsScreen(batchId: s.pathParameters['batchId']!),
      ),
      GoRoute(
        path: '/parcours/legend',
        parentNavigatorKey: rootKey,
        builder: (_, __) => const StatusLegendScreen(),
      ),
    ];
