import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/features/alerts/alerts_screen.dart';
import 'package:recallfarm/features/alerts/critical_alert_screen.dart';

import '../widgets/harness.dart';
import 'support.dart';

/// E72 / E73, EF-IOT : alertes, acquittement et resolution hors ligne (file d'actions).
const _id = '77777777-7777-4777-8777-777777777777';

Map<String, dynamic> _alert({String status = 'ouverte', String severity = 'critique'}) => {
      'id': _id,
      'farm_id': kFarmId,
      'severity': severity,
      'title': 'Chaleur excessive',
      'status': status,
      'value': 34.5,
      'unit': 'C',
      'housing_name': 'Poulailler 1',
      'duration_min': 12,
      'message': 'Ventilation a verifier',
      'opened_at': '2026-11-09T08:00:00Z',
      'escalation': [
        {'target': 'owner', 'done': true, 'at': '2026-11-09T08:00:00Z'},
        {'target': 'veto', 'name': 'Dr Ba', 'phone': '+237690000009', 'done': false, 'at': '2099-11-09T08:20:00Z'},
        {'target': 'support', 'done': false, 'at': '2099-11-09T09:00:00Z'},
      ],
    };

/// 426 APP-VERSION-UNSUPPORTED as typed by ApiClient (MS-05).
ApiException _upgrade() => ApiException(
    code: 'BUSINESS_RULE',
    message: 'Version trop ancienne',
    status: 426,
    details: const {'rule': 'APP-VERSION-UNSUPPORTED', 'min_version': '0.3.0'});

Rig _rig({bool online = true, List<Map<String, dynamic>>? alerts, ApiHandler? handler}) {
  final rig = Rig(online: online, api: FakeApi(handler ?? (m, p, b) => throw offlineError()));
  rig.db.seed('alerts', alerts ?? [_alert()]);
  return rig;
}

void main() {
  group('AlertsScreen', () {
    testWidgets('empty list', (t) async {
      await pumpRouted(t, const AlertsScreen(), _rig(alerts: []));
      expect(find.text('Aucune alerte.'), findsOneWidget);
    });

    testWidgets('lists alerts with status and escalation; a critical open one opens the full screen', (t) async {
      final rig = _rig();
      final router = await pumpRouted(t, const AlertsScreen(), rig);
      expect(find.text('Chaleur excessive'), findsOneWidget);
      expect(find.text('ouverte'), findsOneWidget);
      expect(find.textContaining('34.5 C'), findsOneWidget);
      await t.tap(find.text('Chaleur excessive'));
      await t.pumpAndSettle();
      expect(location(router), '/alerts/$_id/critical');
    });

    testWidgets('offline acknowledge: status updated locally and the call queued for the sync', (t) async {
      final rig = _rig(online: false);
      await pumpRouted(t, const AlertsScreen(), rig);
      await t.tap(find.text('Acquitter'));
      await t.pumpAndSettle();
      expect(rig.db.queued.single.$2, '/alerts/$_id/ack');
      expect(rig.db.tables['alerts']!.single['status'], 'acquittee');
      expect(find.text('acquittée'), findsOneWidget);
    });

    testWidgets('online: the server answer replaces the local row; refresh pulls the list', (t) async {
      final rig = _rig(handler: (m, p, b) {
        if (p == '/alerts') {
          return {'data': [_alert(status: 'escaladee', severity: 'attention')]};
        }
        if (p == '/alerts/$_id/ack') return {...(_alert()), 'status': 'acquittee'};
        throw offlineError();
      });
      await pumpRouted(t, const AlertsScreen(), rig);
      expect(find.text('escaladée'), findsOneWidget);
      await t.tap(find.text('Acquitter'));
      await t.pumpAndSettle();
      expect(rig.api.count('POST', '/alerts/$_id/ack'), 1);
      expect(rig.db.queued, isEmpty);
    });

    testWidgets('426 on ack (version refused, MS-05): action queued, local row updated, no error shown', (t) async {
      late final Rig rig;
      rig = _rig(handler: (m, p, b) async {
        if (p == '/alerts/$_id/ack') {
          await rig.api.versionGate.require(minVersion: '0.3.0'); // what ApiClient's interceptor does
          throw _upgrade();
        }
        throw offlineError();
      });
      await pumpRouted(t, const AlertsScreen(), rig);
      await t.tap(find.text('Acquitter'));
      await t.pumpAndSettle();
      expect(rig.api.count('POST', '/alerts/$_id/ack'), 1);
      expect(rig.db.queued.single.$2, '/alerts/$_id/ack');
      expect(rig.db.tables['alerts']!.single['status'], 'acquittee');
      expect(find.text('acquittée'), findsOneWidget);
      expect(find.textContaining('Version trop ancienne'), findsNothing);
      expect(t.takeException(), isNull);
    });

    testWidgets('version gate already closed: resolve queued at once, no network call', (t) async {
      final rig = _rig(handler: (m, p, b) => throw StateError('no call expected: $m $p'));
      await rig.api.versionGate.require(minVersion: '0.3.0');
      await pumpRouted(t, const AlertsScreen(), rig);
      await t.tap(find.text('Résoudre'));
      await t.pumpAndSettle();
      await t.enterText(find.widgetWithText(TextField, 'Cause *'), 'Panne ventilo');
      await t.enterText(find.widgetWithText(TextField, 'Action menée *'), 'Remplace');
      await t.tap(find.text('Confirmer'));
      await t.pumpAndSettle();
      expect(rig.api.count('POST', '/alerts/$_id/resolve'), 0);
      expect(rig.db.queued.single.$2, '/alerts/$_id/resolve');
      expect(rig.db.tables['alerts']!.single['status'], 'resolue');
    });

    testWidgets('resolve needs a cause and, for a critical alert, an action', (t) async {
      final rig = _rig(online: false);
      await pumpRouted(t, const AlertsScreen(), rig);
      await t.tap(find.text('Résoudre'));
      await t.pumpAndSettle();
      await t.tap(find.text('Confirmer'));
      await t.pumpAndSettle();
      expect(find.text('Champ obligatoire'), findsOneWidget);
      expect(rig.db.queued, isEmpty);

      await t.tap(find.text('Résoudre'));
      await t.pumpAndSettle();
      await t.enterText(find.widgetWithText(TextField, 'Cause *'), 'Panne ventilo');
      await t.enterText(find.widgetWithText(TextField, 'Action menée *'), 'Remplace');
      await t.tap(find.text('Confirmer'));
      await t.pumpAndSettle();
      expect(rig.db.queued.single.$2, '/alerts/$_id/resolve');
      expect(rig.db.queued.single.$3, {'cause': 'Panne ventilo', 'action': 'Remplace'});
      expect(rig.db.tables['alerts']!.single['status'], 'resolue');
    });

    testWidgets('closed alerts have no action buttons', (t) async {
      final rig = _rig(alerts: [_alert(status: 'resolue')]);
      await pumpRouted(t, const AlertsScreen(), rig);
      expect(find.text('Acquitter'), findsNothing);
      expect(find.text('Résoudre'), findsNothing);
    });

    testWidgets('cancelling the resolve dialog does nothing', (t) async {
      final rig2 = _rig(online: false);
      await pumpRouted(t, const AlertsScreen(), rig2);
      await t.tap(find.text('Résoudre'));
      await t.pumpAndSettle();
      await t.tap(find.text('Annuler'));
      await t.pumpAndSettle();
      expect(rig2.db.queued, isEmpty);
    });
  });

  group('CriticalAlertScreen', () {
    testWidgets('headline with place, value and duration, escalation and call to the next contact', (t) async {
      await pumpRouted(t, const CriticalAlertScreen(alertId: _id), _rig(), size: const Size(400, 1200));
      expect(find.textContaining('Poulailler 1'), findsOneWidget);
      expect(find.textContaining('34,5'), findsOneWidget);
      expect(find.textContaining('Ventilation a verifier'), findsOneWidget);
      expect(find.text('Appeler Dr Ba'), findsOneWidget);
      expect(find.text('Je prends en charge'), findsOneWidget);
      await t.tap(find.text('Voir la caméra'));
      await t.pump();
    });

    testWidgets('taking charge acknowledges (queued offline) and leaves the screen', (t) async {
      final rig = _rig(online: false);
      final router = await pumpRouted(t, const CriticalAlertScreen(alertId: _id), rig, size: const Size(400, 1200));
      await t.tap(find.text('Je prends en charge'));
      await t.pumpAndSettle();
      expect(rig.db.queued.single.$2, '/alerts/$_id/ack');
      expect(find.text('Prise en charge enregistrée.'), findsOneWidget);
      expect(location(router), '/');
    });

    testWidgets('a refusing server shows the error and stays on the screen', (t) async {
      final rig = _rig(handler: (m, p, b) => throw ApiException(code: 'FORBIDDEN', message: 'interdit', status: 403));
      final router = await pumpRouted(t, const CriticalAlertScreen(alertId: _id), rig, size: const Size(400, 1200));
      await t.tap(find.text('Je prends en charge'));
      await t.pumpAndSettle();
      expect(find.textContaining('interdit'), findsOneWidget);
      expect(location(router), '/screen');
    });

    testWidgets('unknown alert: not found', (t) async {
      await pumpRouted(t, const CriticalAlertScreen(alertId: 'nope'), _rig(), size: const Size(400, 1200));
      expect(find.text('Introuvable.'), findsOneWidget);
    });

    testWidgets('alert without value or escalation falls back on its title', (t) async {
      final rig = _rig(alerts: [
        {'id': _id, 'farm_id': kFarmId, 'severity': 'critique', 'status': 'ouverte', 'title': 'Coupure courant'}
      ]);
      await pumpRouted(t, const CriticalAlertScreen(alertId: _id), rig, size: const Size(400, 1200));
      expect(find.text('Coupure courant'), findsOneWidget);
    });
  });
}
