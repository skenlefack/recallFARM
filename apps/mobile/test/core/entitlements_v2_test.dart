import 'dart:convert';

import 'package:cryptography/cryptography.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';

import 'memory_db.dart';

/// MS-01 (lot P1.4, EF-ABO-02, RG-ABO-01, ADR-018 annexes A et C, ecarts E3 et E5) : droits v2 cote mobile.
/// Jeton v2 (reserve `grants` avec fonctions et quotas, `account`, `farms`, `allowed_actions`, `trial`, `server_time`),
/// regle partagee MP-02 par ferme, jeton expire != jeton absent (revue m-7), compatibilite avec un serveur qui renvoie
/// encore l'ancienne forme (TRIAL_ENFORCEMENT=off, statut gratuit).
Future<String> jws(Map<String, dynamic> payload, SimpleKeyPair pair) async {
  String b(List<int> x) => base64Url.encode(x).replaceAll('=', '');
  final h = b(utf8.encode(jsonEncode({'alg': 'EdDSA', 'typ': 'JWT'})));
  final p = b(utf8.encode(jsonEncode(payload)));
  final sig = await Ed25519().sign(ascii.encode('$h.$p'), keyPair: pair);
  return '$h.$p.${b(sig.bytes)}';
}

String iso(DateTime t) => t.toUtc().toIso8601String();
int secs(DateTime t) => t.millisecondsSinceEpoch ~/ 1000;

Map<String, dynamic> grant({
  String kind = 'paye',
  String plan = 'pro',
  int rank = 1,
  String state = 'en_cours',
  DateTime? expires,
  DateTime? grace,
  List<String> features = const ['genealogie', 'certificat_qr'],
  Map<String, int> quotas = const {'farms': 3, 'sms_per_month': 50},
}) =>
    {
      'kind': kind,
      'plan': plan,
      'rank': rank,
      'state': state,
      'expires_at': expires == null ? null : iso(expires),
      'grace_until': grace == null ? null : iso(grace),
      'features': features,
      'quotas': quotas,
    };

/// Claims v2 as documented by `x-entitlement-token` (contract 0.2.1).
Map<String, dynamic> claimsV2({
  required List<Map<String, dynamic>> grants,
  List<int> account = const [0],
  List<Map<String, dynamic>> farms = const [],
  List<String> allowed = const ['rappel_fait'],
  Map<String, dynamic>? trial,
  DateTime? exp,
  DateTime? serverTime,
}) {
  final now = DateTime.now().toUtc();
  return {
    'v': '2',
    'sub': 'u1',
    'iat': secs(now),
    'exp': secs(exp ?? now.add(const Duration(days: 30))),
    'plan': 'indicatif',
    'features': ['indicatif'],
    'status': 'indicatif',
    'grants': grants,
    'account': account,
    'farms': farms,
    'allowed_actions': allowed,
    'trial': trial,
    'server_time': iso(serverTime ?? now),
  };
}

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
      expect(s.quotas.values.every((q) => q == 0), isTrue, reason: 'read-only: sending quotas at 0');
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

    test('absent token after a sync: read-only, no paid feature', () async {
      final e = EntitlementsService(db);
      await e.setPublicKey(pub);
      await e.update({'status': 'actif', 'plan': 'pro', 'features': ['genealogie']});
      expect(e.state.token, TokenStatus.absent);
      expect(e.state.readOnly, isTrue);
      expect(e.state.verified, isFalse);
      expect(e.has('genealogie'), isFalse, reason: 'unsigned fields never give a feature');
    });

    test('signature by another key, altered payload, malformed: absent, never expired', () async {
      final other = await Ed25519().newKeyPair();
      final good = await jws(claimsV2(grants: [grant()]), pair);
      final parts = good.split('.');
      final forged = base64Url.encode(utf8.encode(jsonEncode(claimsV2(grants: [grant(features: const ['*'])])))).replaceAll('=', '');
      final e = EntitlementsService(db);
      await e.setPublicKey(pub);
      for (final bad in [await jws(claimsV2(grants: [grant()]), other), '${parts[0]}.$forged.${parts[2]}', 'a.b', '', 'x.y.z.w']) {
        await e.update({'token': bad});
        expect(e.state.token, TokenStatus.absent, reason: bad);
        expect(e.state.readOnly, isTrue, reason: bad);
        expect(e.has('genealogie'), isFalse, reason: bad);
      }
    });

    test('token without the public key yet: absent until the key arrives, then valid', () async {
      final e = EntitlementsService(db);
      await e.update({'token': await jws(claimsV2(grants: [grant()]), pair)});
      expect(e.state.token, TokenStatus.absent);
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
