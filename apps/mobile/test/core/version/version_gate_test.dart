import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/version/version_gate.dart';

import '../memory_db.dart';

/// MS-05 : l'exigence de mise a jour survit au redemarrage hors ligne et disparait apres la mise a jour.
void main() {
  late LocalDb db;
  setUp(() async => db = await memoryLocalDb());
  tearDown(() => db.close());

  test('starts open; require() closes it, notifies once and is shown', () async {
    final gate = VersionGate(currentVersion: '0.2.0');
    await gate.load(db);
    expect(gate.required, isFalse);
    expect(gate.mustShow, isFalse);
    var notified = 0;
    gate.addListener(() => notified++);
    await gate.require(minVersion: '0.3.0', updateUrl: 'https://dl.test/app.apk');
    expect(gate.required, isTrue);
    expect(gate.mustShow, isTrue);
    expect(gate.minVersion, '0.3.0');
    expect(gate.updateUrl, 'https://dl.test/app.apk');
    await gate.require(minVersion: '0.3.0');
    expect(notified, 1, reason: 'a second 426 with the same answer changes nothing');
    expect(gate.updateUrl, 'https://dl.test/app.apk', reason: 'a URL already known is kept');
  });

  test('survives a cold start of the same version (offline), even without database at require time', () async {
    final first = VersionGate(currentVersion: '0.2.0');
    await first.load(db);
    await first.require(minVersion: '0.3.0');
    final restarted = VersionGate(currentVersion: '0.2.0');
    await restarted.load(db);
    expect(restarted.required, isTrue);
    expect(restarted.minVersion, '0.3.0');
    expect(restarted.mustShow, isTrue, reason: '« Later » lasts until the app is closed');

    final early = VersionGate(currentVersion: '0.2.0');
    await early.require(minVersion: '0.4.0'); // 426 before load: kept in memory, written at load
    await early.load(db);
    expect(early.required, isTrue);
    expect(early.minVersion, '0.4.0');
  });

  test('after the update (other version) the stored requirement is dropped', () async {
    final old = VersionGate(currentVersion: '0.2.0');
    await old.load(db);
    await old.require(minVersion: '0.3.0');
    final updated = VersionGate(currentVersion: '0.3.0');
    await updated.load(db);
    expect(updated.required, isFalse);
    expect(await db.getKv(VersionGate.kvKey), isNull);
  });

  test('dismiss() hides the screen for this run only; clear() lifts the requirement', () async {
    final gate = VersionGate(currentVersion: '0.2.0');
    await gate.load(db);
    await gate.require(minVersion: '0.3.0');
    gate.dismiss();
    expect(gate.required, isTrue);
    expect(gate.mustShow, isFalse);
    await gate.clear();
    expect(gate.required, isFalse);
    expect(await db.getKv(VersionGate.kvKey), isNull);
    final again = VersionGate(currentVersion: '0.2.0');
    await again.load(db);
    expect(again.required, isFalse);
  });

  test('« Later » then accepted then refused again in the same run: the screen is shown again', () async {
    final gate = VersionGate(currentVersion: '0.2.0');
    await gate.load(db);
    await gate.require(minVersion: '0.3.0');
    gate.dismiss();
    expect(gate.mustShow, isFalse);
    await gate.clear(); // minimum lowered: accepted again
    await gate.require(minVersion: '0.4.0'); // minimum raised again later
    expect(gate.mustShow, isTrue, reason: 'a « Later » given to the previous refusal does not hide a new one');
  });

  test('a stored value that cannot be read opens the gate', () async {
    await db.setKv(VersionGate.kvKey, 'not json');
    final gate = VersionGate(currentVersion: '0.2.0');
    await gate.load(db);
    expect(gate.required, isFalse);
  });

  test('fromDetails reads the 426 body details', () async {
    final gate = VersionGate(currentVersion: '0.2.0');
    await gate.requireFromDetails({'rule': 'APP-VERSION-UNSUPPORTED', 'min_version': '0.5.0', 'update_url': 'https://x.test'});
    expect(gate.minVersion, '0.5.0');
    expect(gate.updateUrl, 'https://x.test');
    final other = VersionGate(currentVersion: '0.2.0');
    await other.requireFromDetails({'min_version': 5, 'update_url': ''});
    expect(other.required, isTrue);
    expect(other.minVersion, isNull);
    expect(other.updateUrl, isNull);
  });
}
