import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:integration_test/integration_test.dart';
import 'package:recallfarm/app.dart';
import 'package:recallfarm/core/startup/bootstrap.dart';
import 'package:recallfarm/core/startup/secure_snapshot.dart';
import 'package:recallfarm/core/startup/startup_gate.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/core/widgets/loader.dart';

import 'support/harness.dart' show pumpUntil;

Future<void> _release(AppServices s) async {
  s.sync.dispose();
  s.connectivity.dispose();
  await s.db.close();
}

/// Demarrage reel sur l'appareil (ENF demarrage a froid < 3 s) : trousseau, base SQLCipher, session, packs,
/// puis l'ecran de chargement et l'arrivee sur E01.
///
/// flutter test integration_test/startup_bootstrap_test.dart -d emulator-5554
void main() {
  final binding = IntegrationTestWidgetsFlutterBinding.ensureInitialized();
  final report = <String, Object>{};

  testWidgets('bootstrap : base chiffree rouverte avec la meme cle, aucune synchro avant l affichage', (tester) async {
    var sw = Stopwatch()..start();
    var s = await bootstrap();
    report['bootstrap_first_ms'] = sw.elapsedMilliseconds;
    final deviceId = s.session.deviceId;
    expect(deviceId, isNotEmpty);
    expect(await s.params.allPacks(), isNotEmpty, reason: 'packs embarques installes');
    expect(s.sync.phase, isNot(SyncPhase.syncing), reason: 'la synchro attend startBackgroundWork');
    await s.db.setKv('startup_probe', 'kept');
    await _release(s);

    final snapshot = await readSecureSnapshot(kSecureStorage);
    expect(snapshot, isNotNull, reason: 'readAll disponible sur Android');

    sw = Stopwatch()..start();
    s = await bootstrap();
    report['bootstrap_reopen_ms'] = sw.elapsedMilliseconds;
    expect(s.session.deviceId, deviceId, reason: 'meme base, meme cle (instantane du trousseau)');
    expect(await s.db.getKv('startup_probe'), 'kept');
    await s.db.setKv('startup_probe', null);
    await _release(s);
  });

  testWidgets('StartupGate + bootstrap : chargement anime puis E01', (tester) async {
    final sw = Stopwatch()..start();
    AppServices? services;
    await tester.pumpWidget(StartupGate<AppServices>(
      init: () async => services = await bootstrap(),
      builder: (context, s) => ProviderScope(overrides: s.overrides, child: const RecallFarmApp()),
    ));
    expect(find.byType(RfLoader), findsOneWidget, reason: 'premiere image : ecran de chargement');
    await pumpUntil(tester, find.text('Que faites-vous ?'), reason: 'E01 apres l initialisation');
    report['gate_to_e01_ms'] = sw.elapsedMilliseconds;
    expect(tester.takeException(), isNull);
    // Let the screen finish its own loads, then unmount before releasing the socle (as the harness does).
    await tester.pump(const Duration(seconds: 2));
    await tester.pumpWidget(const SizedBox.shrink());
    await tester.pump();
    await _release(services!);
    debugPrint('IT startup bootstrap: $report');
    binding.reportData = {'startup_bootstrap': report};
  });
}
