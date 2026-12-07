import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/sync/connectivity_service.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/widgets/common.dart';

import '../widgets/test_app.dart';
import 'memory_db.dart';

/// Contre-revue v11 mn2 : « server busy » where the farmer looks (home pill and
/// pending banner), neutral, from i18n keys at display time; not « when the
/// network is back » while the network is there.
void main() {
  setUp(() => FlutterSecureStorage.setMockInitialValues({}));

  Future<SyncEngine> engine() async {
    final db = await memoryLocalDb();
    final tokens = TokenStore();
    final api = ApiClient(tokens: tokens, baseUrl: 'https://api.test/v1');
    return SyncEngine(
      db: db,
      api: api,
      session: AppSession(db, tokens),
      connectivity: ConnectivityService(),
      params: ParamsRepository(db, api),
      entitlements: EntitlementsService(db),
    );
  }

  Future<void> pump(WidgetTester tester, SyncEngine sync) => tester.pumpWidget(ProviderScope(
        overrides: [
          // the pill and the banner read the version gate of the API client (MS-05)
          apiClientProvider.overrideWithValue(sync.api),
          syncEngineProvider.overrideWith((ref) => sync),
          connectivityProvider.overrideWith((ref) => ConnectivityService()),
        ],
        child: testApp(const Column(children: [ConnectionBadge(), PendingSyncBanner()])),
      ));

  testWidgets('busy: neutral « Serveur occupé » pill and a banner that does not wait for the network', (tester) async {
    final sync = await tester.runAsync(engine);
    sync!
      ..phase = SyncPhase.busy
      ..pending = 3;
    await pump(tester, sync);
    expect(find.text('Serveur occupé'), findsOneWidget);
    expect(find.text('Synchro en échec'), findsNothing, reason: 'not an error');
    expect(find.text('3 saisies seront envoyées dès que le serveur répondra.'), findsOneWidget);
    expect(find.textContaining('retour du réseau'), findsNothing);
  });

  testWidgets('idle with pending entries: the usual banner, no pill', (tester) async {
    final sync = await tester.runAsync(engine);
    sync!
      ..phase = SyncPhase.idle
      ..pending = 1;
    await pump(tester, sync);
    expect(find.text('Serveur occupé'), findsNothing);
    expect(find.text('1 saisie sera envoyée au retour du réseau.'), findsOneWidget);
  });
}
