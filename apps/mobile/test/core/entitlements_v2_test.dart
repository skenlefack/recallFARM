import 'dart:convert';

import 'package:cryptography/cryptography.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';

import 'entitlements_fixtures.dart';
import 'memory_db.dart';

/// MS-01 (lot P1.4, EF-ABO-02, RG-ABO-01, ADR-018 annexes A et C, ecarts E3 et E5) : droits v2 cote mobile.
/// Jeton v2 (reserve `grants` avec fonctions et quotas, `account`, `farms`, `allowed_actions`, `trial`, `server_time`),
/// regle partagee MP-02 par ferme, jeton expire != jeton absent (revue m-7), compatibilite avec un serveur qui renvoie
/// encore l'ancienne forme (TRIAL_ENFORCEMENT=off, statut gratuit).
void main() {
  late LocalDb db;
  late SimpleKeyPair pair;
  late List<int> pub;
  late DateTime now;

  setUp(() async {
    db = await memoryLocalDb();
    pair = await Ed25519().newKeyPair();
    pub = (await pair.extractPublicKey()).bytes;
    now = DateTime.fromMillisecondsSinceEpoch(DateTime.now().millisecondsSinceEpoch, isUtc: true); // instants of the token: ms
  });
  tearDown(() => db.close());

  Future<EntitlementsService> service(Map<String, dynamic> claims, {Map<String, dynamic> extra = const {}}) async {
    final e = EntitlementsService(db);
    await e.setPublicKey(pub);
    await e.update({...extra, 'token': await jws(claims, pair)});
    return e;
  }

  group('E5 : plus de formule gratuite codee', () {
    test('never synced: no paid feature, nothing listed in the code, writable state (unsynced)', () async {
      final e = EntitlementsService(db);
      await e.load();
      expect(e.state.token, TokenStatus.unsynced);
      expect(e.state.features, isEmpty);
      expect(e.has('carnet'), isFalse, reason: 'E5: no feature list of a plan in the mobile code');
      expect(e.state.readOnly, isFalse, reason: 'the server decides at the first sync (MS-04 bounds it)');
      expect(e.state.plan, isNull);
      expect(e.state.planKey, 'plan_none');
    });
  });

  group('jeton v2, droits du compte (annexe A sur account)', () {
    test('trial in progress: status essai, features and quotas of the grant, trial info, ends_at', () async {
      final end = now.add(const Duration(days: 4));
      final e = await service(claimsV2(
        grants: [grant(kind: 'essai', expires: end, features: const ['genealogie'], quotas: const {'sms_per_month': 10, 'farms': 1})],
        trial: {'expires_at': iso(end), 'last_day': '2026-12-12', 'timezone': 'Africa/Douala'},
      ));
      final s = e.state;
      expect(s.token, TokenStatus.valid);
      expect(s.verified, isTrue);
      expect(s.status, 'essai');
      expect(s.plan, 'pro');
      expect(s.readOnly, isFalse);
      expect(e.has('genealogie'), isTrue);
      expect(e.has('certificat_qr'), isFalse, reason: 'features come from the grant, not from the plan name');
      expect(s.quotas, {'sms_per_month': 10, 'farms': 1});
      expect(s.endsAt!.isAtSameMomentAs(end), isTrue);
      expect(s.trial!.lastDay, '2026-12-12');
      expect(s.trial!.timezone, 'Africa/Douala');
      expect(s.trial!.expiresAt!.isAtSameMomentAs(end), isTrue);
      expect(s.legacy, isFalse);
    });

    test('paid then grace: actif, grace; past grace: lecture_seule abonnement_termine, features still readable', () async {
      final e = await service(claimsV2(grants: [grant(expires: now.add(const Duration(days: 2)))]));
      expect(e.state.status, 'actif');
      expect(e.state.expiresAt, isNotNull);

      await e.update({
        'token': await jws(claimsV2(grants: [grant(expires: now.subtract(const Duration(days: 1)), grace: now.add(const Duration(days: 3)))]), pair)
      });
      expect(e.state.status, 'grace');
      expect(e.state.readOnly, isFalse);
      expect(e.state.graceUntil, isNotNull);

      final graceEnd = now.subtract(const Duration(days: 1));
      await e.update({
        'token': await jws(claimsV2(grants: [grant(expires: now.subtract(const Duration(days: 8)), grace: graceEnd)]), pair)
      });
      final s = e.state;
      expect(s.status, 'lecture_seule', reason: 'E3: after the grace, read-only (never back to a free plan)');
      expect(s.readOnly, isTrue);
      expect(s.readOnlyReason, 'abonnement_termine');
      expect(s.readOnlySince!.isAtSameMomentAs(DateTime.fromMillisecondsSinceEpoch(graceEnd.millisecondsSinceEpoch, isUtc: true)), isTrue);
      expect(s.plan, 'pro');
      expect(e.has('genealogie'), isTrue, reason: 'screens stay readable in read-only (x-entitlement-token)');
      expect(s.quotas['sms_per_month'], 0, reason: 'read-only: sending quotas at 0 (m2)');
      expect(s.quotas['farms'], 3, reason: 'read-only: the other quotas are kept (m2)');
      expect(s.planKey, 'plan_pro');
    });

    test('trial over: lecture_seule essai_termine', () async {
      final e = await service(claimsV2(grants: [grant(kind: 'essai', expires: now.subtract(const Duration(hours: 1)))]));
      expect(e.state.status, 'lecture_seule');
      expect(e.state.readOnlyReason, 'essai_termine');
    });

    test('no grant for the account: lecture_seule aucun_droit, no feature', () async {
      final e = await service(claimsV2(grants: const [], account: const []));
      expect(e.state.status, 'lecture_seule');
      expect(e.state.readOnlyReason, 'aucun_droit');
      expect(e.state.features, isEmpty);
      expect(e.state.plan, isNull);
    });

    test('the account state uses the account indices only (a farm grant does not make the account Pro)', () async {
      final e = await service(claimsV2(
        grants: [grant(plan: 'structure', rank: 2, expires: now.add(const Duration(days: 30)))],
        account: const [],
        farms: [
          {'farm_id': 'f-client', 'grants': [0]}
        ],
      ));
      expect(e.state.readOnly, isTrue);
      expect(e.state.readOnlyReason, 'aucun_droit');
      final farm = e.state.forFarm('f-client');
      expect(farm.status, 'actif');
      expect(farm.plan, 'structure');
      expect(farm.has('genealogie'), isTrue);
    });

    test('the wildcard feature of a grant unlocks everything', () async {
      final e = await service(claimsV2(grants: [grant(features: const ['*'])]));
      expect(e.has('anything'), isTrue);
    });

    test('the state follows the clock: a trial that ends while the app is open becomes read-only without update', () async {
      final e = await service(claimsV2(grants: [grant(kind: 'essai', expires: now.add(const Duration(days: 1)))]));
      expect(e.state.status, 'essai');
      await e.recordServerTime(now.add(const Duration(days: 2)));
      expect(e.state.status, 'lecture_seule');
      expect(e.state.readOnlyReason, 'essai_termine');
    });

    test('server_time of the token raises the clock floor (phone clock set back)', () async {
      final e = await service(claimsV2(
        grants: [grant(kind: 'essai', expires: now.add(const Duration(days: 2)))],
        serverTime: now.add(const Duration(days: 3)),
      ));
      expect(e.effectiveNow().isBefore(now.add(const Duration(days: 3))), isFalse);
      expect(e.state.status, 'lecture_seule');
    });

    test('the claims and the state survive a restart (load)', () async {
      await service(claimsV2(grants: [grant(expires: now.add(const Duration(days: 9)))]));
      final reloaded = EntitlementsService(db);
      await reloaded.load();
      expect(reloaded.state.status, 'actif');
      expect(reloaded.has('genealogie'), isTrue);
    });

    test('malformed v2 claims (grants not a list, odd indices) never give a right', () async {
      final claims = claimsV2(grants: [grant(expires: now.add(const Duration(days: 9)))])
        ..['grants'] = {'0': 'x'}
        ..['account'] = ['a', -1, 99];
      final e = await service(claims);
      expect(e.state.readOnly, isTrue);
      expect(e.state.features, isEmpty);
    });
  });

  group('m-7 : jeton expire != jeton absent', () {
    test('signature valid, exp passed: token expired, rights read, read-only, features readable', () async {
      final e = await service(claimsV2(
        grants: [grant(kind: 'essai', expires: now.subtract(const Duration(days: 40)))],
        exp: now.subtract(const Duration(days: 10)),
      ));
      expect(e.state.token, TokenStatus.expired);
      expect(e.state.verified, isTrue);
      expect(e.state.readOnly, isTrue);
      expect(e.state.readOnlyReason, 'essai_termine');
      expect(e.state.plan, 'pro');
      expect(e.has('genealogie'), isTrue);
    });

    test('an expired token whose grant is still alive by the rule is read by the rule (exp is not a right)', () async {
      final e = await service(claimsV2(grants: [grant(expires: null)], exp: now.subtract(const Duration(days: 1))));
      expect(e.state.token, TokenStatus.expired);
      expect(e.state.status, 'actif');
    });

    /// A view of a v2 server (EntitlementsView carries read_only and grants).
    Map<String, dynamic> v2view([Object? token, String? enforcement = 'on']) => {
          'read_only': false,
          'grants': const [],
          'plan': 'pro',
          if (enforcement != null) 'enforcement': enforcement,
          if (token != null) 'token': token,
        };

    for (final enforcement in ['off', null]) {
      test('R1 v2 view with enforcement ${enforcement ?? 'absent'} without token: writable, no paid feature', () async {
        final e = EntitlementsService(db);
        await e.setPublicKey(pub, kid: 'k1');
        await e.update(v2view(null, enforcement));
        expect(e.state.readOnly, isFalse);
        expect(e.state.legacy, isTrue);
        expect(e.has('genealogie'), isFalse);
      });

      test('R1 v2 view with enforcement ${enforcement ?? 'absent'}, token refused after the key refresh: writable', () async {
        final other = await Ed25519().newKeyPair();
        final e = EntitlementsService(db);
        await e.setPublicKey(pub, kid: 'k1');
        await e.update(v2view(await jws(claimsV2(grants: [grant()]), other, kid: 'k2'), enforcement));
        await e.setPublicKey(pub, kid: 'k1'); // refresh: the server still serves k1
        expect(e.needsKeyRefresh, isFalse);
        expect(e.state.readOnly, isFalse);
        expect(e.state.verified, isFalse);
        expect(e.has('genealogie'), isFalse);
      });
    }


    test('absent token in a v2 view after a sync: read-only, no paid feature', () async {
      final e = EntitlementsService(db);
      await e.setPublicKey(pub, kid: 'k1');
      await e.update({...v2view(), 'status': 'actif', 'features': ['genealogie']});
      expect(e.state.token, TokenStatus.absent);
      expect(e.state.readOnly, isTrue);
      expect(e.state.verified, isFalse);
      expect(e.has('genealogie'), isFalse, reason: 'unsigned fields never give a feature');
      expect(e.needsKeyRefresh, isFalse, reason: 'no token: nothing to verify again');
    });

    test('altered payload under the cached kid, or a malformed token: absent at once, never expired', () async {
      final good = await jws(claimsV2(grants: [grant()]), pair, kid: 'k1');
      final parts = good.split('.');
      final forged = base64Url.encode(utf8.encode(jsonEncode(claimsV2(grants: [grant(features: const ['*'])])))).replaceAll('=', '');
      final e = EntitlementsService(db);
      await e.setPublicKey(pub, kid: 'k1');
      for (final bad in ['${parts[0]}.$forged.${parts[2]}', 'a.b', '', 'x.y.z.w', '!!!.???.***']) {
        await e.update(v2view(bad));
        expect(e.state.token, TokenStatus.absent, reason: bad);
        expect(e.state.readOnly, isTrue, reason: bad);
        expect(e.has('genealogie'), isFalse, reason: bad);
        expect(e.needsKeyRefresh, isFalse, reason: bad);
      }
    });

    test('B1(3) kid of the token different from the cached key: key refresh first, then valid with the new key', () async {
      final rotated = await Ed25519().newKeyPair();
      final rotatedPub = (await rotated.extractPublicKey()).bytes;
      final e = EntitlementsService(db);
      await e.setPublicKey(pub, kid: 'k1');
      await e.update(v2view(await jws(claimsV2(grants: [grant()]), rotated, kid: 'k2')));
      expect(e.needsKeyRefresh, isTrue);
      expect(e.state.token, TokenStatus.unsynced, reason: 'never concluded absent before the key is fetched again');
      expect(e.state.readOnly, isFalse);
      expect(e.has('genealogie'), isFalse);
      await e.setPublicKey(rotatedPub, kid: 'k2');
      expect(e.needsKeyRefresh, isFalse);
      expect(e.state.token, TokenStatus.valid);
      expect(e.has('genealogie'), isTrue);
    });

    test('B1(3) kid different and the refreshed key still refuses it: absent after the refresh', () async {
      final other = await Ed25519().newKeyPair();
      final e = EntitlementsService(db);
      await e.setPublicKey(pub, kid: 'k1');
      await e.update(v2view(await jws(claimsV2(grants: [grant()]), other, kid: 'k9')));
      expect(e.state.token, TokenStatus.unsynced);
      await e.setPublicKey(pub, kid: 'k1'); // the server still serves k1
      expect(e.needsKeyRefresh, isFalse);
      expect(e.state.token, TokenStatus.absent);
      expect(e.state.readOnly, isTrue);
    });

    test('B1(1) token without the public key yet: unsynced (writable, no paid feature), never none; valid when the key arrives', () async {
      final e = EntitlementsService(db);
      await e.update(v2view(await jws(claimsV2(grants: [grant()]), pair)));
      expect(e.state.token, TokenStatus.unsynced);
      expect(e.state.readOnly, isFalse);
      expect(e.has('genealogie'), isFalse);
      expect(e.needsKeyRefresh, isTrue);
      await e.setPublicKey(pub);
      expect(e.state.token, TokenStatus.valid);
      expect(e.state.status, 'actif');
    });

    test('clear (logout) returns to unsynced and notifies', () async {
      final e = await service(claimsV2(grants: [grant()]));
      var n = 0;
      e.addListener(() => n++);
      await e.clear();
      expect(e.state.token, TokenStatus.unsynced);
      expect(await db.getKvJson('entitlements'), isNull);
      expect(n, 1);
    });
  });

  group('compatibilite : serveur a l\'ancienne forme (TRIAL_ENFORCEMENT=off)', () {
    test('B1 current server (v1 token, status gratuit) and no public key cached: writable, plan of the server', () async {
      final e = EntitlementsService(db);
      await e.update({
        'plan': 'decouverte',
        'status': 'gratuit',
        'features': ['carnet'],
        'expires_at': null,
        'grace_until': null,
        'token': await jws({'plan': 'decouverte', 'features': ['carnet'], 'expires_at': null}, pair, kid: 'k1'),
      });
      expect(e.state.readOnly, isFalse, reason: 'never aucun_droit with the server of today');
      expect(e.state.plan, 'decouverte', reason: 'm3: the plan returned by the server');
      expect(e.has('carnet'), isFalse, reason: 'unverified: no feature');
      expect(e.needsKeyRefresh, isTrue);
      await e.setPublicKey(pub, kid: 'k1');
      expect(e.state.legacy, isTrue);
      expect(e.has('carnet'), isTrue);
    });

    test('B1(2) former view without token, or with a token the key refuses: unverified former shape, never read-only', () async {
      final other = await Ed25519().newKeyPair();
      final e = EntitlementsService(db);
      await e.setPublicKey(pub, kid: 'k1');
      for (final view in [
        {'plan': 'decouverte', 'status': 'gratuit', 'features': ['carnet']},
        {'plan': 'pro', 'status': 'actif', 'token': await jws({'plan': 'pro', 'features': ['genealogie']}, other, kid: 'k1')},
        {'plan': 'pro', 'status': 'actif', 'token': 'a.b'},
      ]) {
        await e.update(view);
        expect(e.state.legacy, isTrue, reason: '$view');
        expect(e.state.readOnly, isFalse, reason: '$view');
        expect(e.state.verified, isFalse, reason: '$view');
        expect(e.has('genealogie'), isFalse, reason: '$view');
      }
    });

    test('B1(3) v1 token with a kid different from the cached key: refresh, then read', () async {
      final rotated = await Ed25519().newKeyPair();
      final e = EntitlementsService(db);
      await e.setPublicKey(pub, kid: 'k1');
      await e.update({'status': 'actif', 'token': await jws({'plan': 'pro', 'features': ['genealogie']}, rotated, kid: 'k2')});
      expect(e.needsKeyRefresh, isTrue);
      expect(e.state.readOnly, isFalse);
      await e.setPublicKey((await rotated.extractPublicKey()).bytes, kid: 'k2');
      expect(e.state.verified, isTrue);
      expect(e.has('genealogie'), isTrue);
    });

    test('m3: after the grace, the free plan last returned by the server is shown', () async {
      final e = await service({'plan': 'decouverte', 'features': ['carnet']}, extra: {'status': 'gratuit', 'plan': 'decouverte'});
      expect(e.state.plan, 'decouverte');
      await e.update({
        'token': await jws({
          'plan': 'pro',
          'features': ['genealogie'],
          'expires_at': iso(now.subtract(const Duration(days: 9))),
          'grace_until': iso(now.subtract(const Duration(days: 2))),
        }, pair)
      });
      expect(e.state.status, 'gratuit');
      expect(e.state.plan, 'decouverte');
      await e.clear();
      expect(e.state.plan, 'decouverte', reason: 'unsynced (logout, fresh session): same server plan');
    });

    test('m3: fresh install, nothing ever returned by the server: no plan', () async {
      final e = EntitlementsService(db);
      await e.load();
      expect(e.state.plan, isNull);
    });

    test('v1 token of a free account (statut gratuit): writable, features of the token, legacy', () async {
      final e = await service(
        {'plan': 'decouverte', 'features': ['carnet', 'journal'], 'quotas': {'farms': 1}, 'expires_at': null, 'grace_until': null, 'sub': 'u1'},
        extra: {'status': 'gratuit', 'plan': 'decouverte'},
      );
      expect(e.state.legacy, isTrue);
      expect(e.state.token, TokenStatus.valid);
      expect(e.state.status, 'gratuit');
      expect(e.state.readOnly, isFalse, reason: 'a server without the trial never makes the app read-only');
      expect(e.has('carnet'), isTrue);
      expect(e.state.plan, 'decouverte');
    });

    test('v1 paid token, nested entitlements claim: actif, then grace', () async {
      final e = await service({
        'entitlements': {'plan': 'pro', 'features': ['genealogie'], 'quotas': {'farms': 5}, 'expires_at': iso(now.add(const Duration(days: 10)))}
      });
      expect(e.state.legacy, isTrue);
      expect(e.state.status, 'actif');
      expect(e.has('genealogie'), isTrue);
      expect(e.state.quotas['farms'], 5);

      await e.update({
        'token': await jws({
          'plan': 'pro',
          'features': ['genealogie'],
          'expires_at': iso(now.subtract(const Duration(days: 1))),
          'grace_until': iso(now.add(const Duration(days: 2))),
        }, pair)
      });
      expect(e.state.status, 'grace');
      expect(e.has('genealogie'), isTrue);
    });

    test('v1 past grace (or a phone clock set back behind the server time): no paid feature, still writable', () async {
      final e = EntitlementsService(db);
      await e.setPublicKey(pub);
      await e.recordServerTime(now.add(const Duration(days: 10)));
      await e.update({
        'token': await jws({'plan': 'pro', 'features': ['genealogie'], 'expires_at': iso(now.add(const Duration(days: 5)))}, pair)
      });
      expect(e.state.status, 'gratuit');
      expect(e.has('genealogie'), isFalse, reason: 'anti-fraud: the server time bounds the device clock');
      expect(e.state.readOnly, isFalse);
      expect(e.state.plan, isNull);
    });

    test('v2 token signed with status gratuit (server off): legacy writable even without grants', () async {
      final e = await service(claimsV2(grants: const [], account: const [])..['status'] = 'gratuit'..['features'] = ['journal']);
      expect(e.state.legacy, isTrue);
      expect(e.state.status, 'gratuit');
      expect(e.state.readOnly, isFalse);
      expect(e.has('journal'), isTrue);
    });

    test('a legacy expired exp claim is reported as expired, without changing the legacy rule', () async {
      final e = await service({'plan': 'pro', 'features': ['genealogie'], 'exp': secs(now.subtract(const Duration(days: 1)))});
      expect(e.state.token, TokenStatus.expired);
      expect(e.state.status, 'actif', reason: 'v1 without expires_at: no end');
    });
  });

  group('M3 : revendication signee enforcement', () {
    for (final enforcement in ['off', null]) {
      test('enforcement ${enforcement ?? 'absent'}: never read-only (free like the server), even after the grace offline', () async {
        final e = await service(claimsV2(
          grants: [grant(expires: now.subtract(const Duration(days: 9)), grace: now.subtract(const Duration(days: 2)))],
          farms: [
            {'farm_id': 'f1', 'grants': [0]}
          ],
          enforcement: enforcement,
        ));
        final s = e.state;
        expect(s.enforced, isFalse);
        expect(s.readOnly, isFalse);
        expect(s.status, 'gratuit');
        expect(s.features, isEmpty, reason: 'paid features end with the grace, like the server off');
        expect(s.forFarm('f1').readOnly, isFalse);
        expect(s.forFarm('f1').status, 'gratuit');
      });
    }

    test('enforcement off with a live grant: the rule is shown as is (essai)', () async {
      final e = await service(claimsV2(grants: [grant(kind: 'essai', expires: now.add(const Duration(days: 2)))], enforcement: 'off'));
      expect(e.state.status, 'essai');
      expect(e.state.enforced, isFalse);
      expect(e.has('genealogie'), isTrue);
    });

    test('enforcement on: read-only by the rule', () async {
      final e = await service(claimsV2(grants: [grant(kind: 'essai', expires: now.subtract(const Duration(days: 1)))]));
      expect(e.state.enforced, isTrue);
      expect(e.state.readOnly, isTrue);
    });
  });

  group('EntitlementState construit (ecrans et faux de test)', () {
    test('a constructed state keeps the old named parameters and is writable unless readOnly', () {
      const s = EntitlementState(plan: 'pro', features: {'genealogie'}, quotas: {}, status: 'actif', verified: true);
      expect(s.has('genealogie'), isTrue);
      expect(s.readOnly, isFalse);
      expect(s.token, TokenStatus.valid);
      expect(s.forFarm('any').has('genealogie'), isTrue, reason: 'without rights, a farm reads the account state');
    });

    test('none and unsynced', () {
      expect(EntitlementState.none.readOnly, isTrue);
      expect(EntitlementState.none.token, TokenStatus.absent);
      expect(EntitlementState.none.readOnlyReason, 'aucun_droit');
      expect(EntitlementState.unsynced.readOnly, isFalse);
      expect(EntitlementState.unsynced.features, isEmpty);
    });
  });
}
