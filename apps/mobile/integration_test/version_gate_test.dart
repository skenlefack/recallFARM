import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/version/app_version.dart';
import 'package:recallfarm/core/version/version_gate.dart';

import 'support/harness.dart';

/// Scripted API on the device (no server needed): refuses this version (426) until [accept] is set.
class _VersionServer implements HttpClientAdapter {
  bool accept = false;
  final List<RequestOptions> seen = [];

  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? body, Future<void>? cancel) async {
    seen.add(o);
    final (int status, Object payload) = accept ? (200, _accepted(o)) : (426, _refused);
    return ResponseBody.fromString(jsonEncode(payload), status, headers: {
      Headers.contentTypeHeader: ['application/json'],
    });
  }

  static const Map<String, Object> _refused = {
    'error': {
      'code': 'BUSINESS_RULE',
      'message': 'Version trop ancienne',
      'details': {'rule': 'APP-VERSION-UNSUPPORTED', 'min_version': '9.0.0', 'platform': 'android'},
    }
  };

  Object _accepted(RequestOptions o) {
    if (o.path == '/sync/push') {
      final data = o.extra['jsonBody'] ?? o.data;
      final changes = data is Map ? (data['changes'] as List? ?? const []) : const [];
      return {
        'applied': [for (final c in changes) {'id': (c as Map)['id'], 'sync_version': 1}]
      };
    }
    if (o.path == '/sync/pull') return {'changes': [], 'server_version': 1, 'has_more': false};
    if (o.path == '/me') return {'user': {'id': 'u-it'}};
    return <String, Object>{};
  }

  @override
  void close({bool force = false}) {}
}

/// MS-05 sur emulateur, base SQLCipher reelle :
/// 1. 426 : la file (changement + action) reste entiere, sans tentative ni rejet, sur 50 cycles ;
/// 2. redemarrage a froid hors ligne : l'ecran « Mettez a jour » s'ouvre d'abord, « Plus tard » ouvre l'app ;
/// 3. version acceptee de nouveau : tout part, la file est vide.
///
/// flutter test integration_test/version_gate_test.dart -d emulator-5554
void main() {
  IntegrationTestWidgetsFlutterBinding.ensureInitialized();

  testWidgets('426 : file intacte, ecran au demarrage, tout part apres acceptation', (tester) async {
    VersionGate.shared.resetForTesting();
    addTearDown(VersionGate.shared.resetForTesting);
    final server = _VersionServer();

    // --- 1. refused version: nothing lost, nothing rejected, nothing counted
    var env = await TestEnv.create(name: 'version_gate', fakeNetwork: true, startSync: false);
    env.api.dio.httpClientAdapter = server;
    await env.tokens.save(access: 'it-access', refresh: 'it-refresh');
    await env.session.signedIn(userId: 'u-it', phone: '+237690000099');
    await env.db.saveLocal('batches', {
      'id': '7a1c2f3e-0000-4000-8000-000000000001',
      'farm_id': '7a1c2f3e-0000-4000-8000-0000000000f1',
      'name': 'Bande MS-05',
    });
    await env.db.queueAction('POST', '/reminders/r-it/confirm', {'done_on': '2026-12-05'});
    await env.sync.start();
    await env.sync.idle();
    expect(env.sync.phase, SyncPhase.upgradeRequired);
    expect(VersionGate.shared.required, isTrue);
    expect(server.seen.first.headers[AppVersion.headerVersion], AppVersion.current);
    expect(server.seen.first.headers[AppVersion.headerPlatform], 'android');
    final afterFirst = server.seen.length;
    for (var i = 0; i < 50; i++) {
      await env.sync.sync(manual: true);
    }
    final later = server.seen.skip(afterFirst).map((o) => '${o.method} ${o.path}').toList();
    expect(later, List.filled(50, 'GET /me'), reason: 'after the first 426: one small probe per cycle, nothing else');
    expect(await env.db.pendingChanges(), hasLength(1));
    final actions = await env.db.pendingActions();
    expect(actions, hasLength(1));
    expect(actions.single.attempts, 0);
    expect(await env.db.rejectedEntries(), isEmpty);
    debugPrint('IT MS-05 requests=${server.seen.length} pending=${await env.db.pendingCount()}');
    await env.close();

    // --- 2. cold start without network: the update screen comes first
    VersionGate.shared.resetForTesting();
    env = await TestEnv.create(name: 'version_gate', fakeNetwork: true, keepExistingDb: true);
    env.api.dio.httpClientAdapter = server;
    await env.setOnline(false);
    expect(VersionGate.shared.required, isTrue, reason: 'stored in the encrypted database');
    await tester.pumpWidget(env.app());
    await pumpUntil(tester, find.text('Mettez à jour RecallFarm'), reason: 'cold start of a refused version');
    expect(find.text('2 saisies attendent l’envoi.'), findsOneWidget);
    await tester.tap(find.text('Plus tard'));
    await tester.pumpAndSettle();
    expect(find.text('Mettez à jour RecallFarm'), findsNothing);
    expect(tester.takeException(), isNull);

    // --- 3. the server accepts this version again: everything leaves
    server.accept = true;
    await env.setOnline(true);
    await env.sync.idle();
    await env.sync.sync(manual: true);
    expect(VersionGate.shared.required, isFalse);
    expect(await env.db.pendingCount(), 0);
    expect(await env.db.rejectedEntries(), isEmpty);
    expect(server.seen.where((o) => o.path == '/reminders/r-it/confirm'), hasLength(1));
    await env.unmount(tester);
    await env.dispose();
  });
}
