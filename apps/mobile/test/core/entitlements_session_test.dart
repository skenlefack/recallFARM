import 'dart:convert';

import 'package:cryptography/cryptography.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/entitlements/entitlements.dart';
import 'package:recallfarm/core/session/session.dart';

import 'fake_secure_storage.dart';
import 'memory_db.dart';

/// EF-ABO (droits hors ligne, JWS Ed25519) et session persistante (onboarding).
Future<String> _jws(Map<String, dynamic> payload, SimpleKeyPair pair) async {
  String b(List<int> x) => base64Url.encode(x).replaceAll('=', '');
  final h = b(utf8.encode(jsonEncode({'alg': 'EdDSA'})));
  final p = b(utf8.encode(jsonEncode(payload)));
  final sig = await Ed25519().sign(ascii.encode('$h.$p'), keyPair: pair);
  return '$h.$p.${b(sig.bytes)}';
}

void main() {
  // wipeUserData asks path_provider for the cache directory: with a binding the missing plugin is a MissingPluginException (logged).
  TestWidgetsFlutterBinding.ensureInitialized();
  late LocalDb db;
  setUp(() async => db = await memoryLocalDb());
  tearDown(() => db.close());

  group('EntitlementsService', () {
    late SimpleKeyPair pair;
    late List<int> pub;
    setUp(() async {
      pair = await Ed25519().newKeyPair();
      pub = (await pair.extractPublicKey()).bytes;
    });

    test('free by default: carnet yes, pro features no', () async {
      final e = EntitlementsService(db);
      await e.load();
      expect(e.state.status, 'free');
      expect(e.has('carnet'), isTrue);
      expect(e.has('genealogie'), isFalse);
      expect(e.publicKey, isNull);
    });

    test('a valid signed token unlocks its features; the public key is persisted', () async {
      final e = EntitlementsService(db);
      final exp = DateTime.now().toUtc().add(const Duration(days: 10)).toIso8601String();
      final token = await _jws({
        'entitlements': {
          'plan': 'pro',
          'features': ['genealogie'],
          'quotas': {'farms': 5},
          'expires_at': exp,
        }
      }, pair);
      await e.setPublicKey(pub);
      await e.update({'token': token});
      expect(e.state.plan, 'pro');
      expect(e.state.status, 'active');
      expect(e.state.verified, isTrue);
      expect(e.has('genealogie'), isTrue);
      expect(e.has('carnet'), isTrue, reason: 'free features stay');
      expect(e.state.quotas['farms'], 5);

      final reloaded = EntitlementsService(db);
      await reloaded.load();
      expect(reloaded.publicKey, pub);
      expect(reloaded.state.plan, 'pro');
    });

    test('token signed by another key is ignored (free plan)', () async {
      final other = await Ed25519().newKeyPair();
      final token = await _jws({'plan': 'pro', 'features': ['*']}, other);
      final e = EntitlementsService(db);
      await e.setPublicKey(pub);
      await e.update({'token': token});
      expect(e.state.status, 'free');
      expect(e.has('genealogie'), isFalse);
    });

    test('token without public key stays free', () async {
      final token = await _jws({'plan': 'pro'}, pair);
      final e = EntitlementsService(db);
      await e.update({'token': token});
      expect(e.state.verified, isFalse);
    });

    test('expired within grace: grace status keeps the plan; past grace: back to free', () async {
      final now = DateTime.now().toUtc();
      final e = EntitlementsService(db);
      await e.setPublicKey(pub);
      await e.update({
        'token': await _jws({
          'plan': 'pro',
          'features': ['genealogie'],
          'exp': now.subtract(const Duration(days: 1)).millisecondsSinceEpoch ~/ 1000,
          'grace_until': now.add(const Duration(days: 2)).toIso8601String(),
        }, pair)
      });
      expect(e.state.status, 'grace');
      expect(e.has('genealogie'), isTrue);

      await e.update({
        'token': await _jws({
          'plan': 'pro',
          'features': ['genealogie'],
          'expires_at': now.subtract(const Duration(days: 5)).toIso8601String(),
          'grace_until': now.subtract(const Duration(days: 1)).toIso8601String(),
        }, pair)
      });
      expect(e.state.status, 'expired');
      expect(e.state.plan, 'decouverte');
      expect(e.has('genealogie'), isFalse);
    });

    test('wildcard feature unlocks everything', () {
      const s = EntitlementState(plan: 'institution', features: {'*'}, quotas: {}, status: 'active', verified: true);
      expect(s.has('anything'), isTrue);
    });

    test('server time guards against a clock set back; only newer times are recorded', () async {
      final e = EntitlementsService(db);
      final future = DateTime.now().toUtc().add(const Duration(days: 3));
      await e.recordServerTime(future);
      expect(e.effectiveNow().isAtSameMomentAs(future), isTrue);
      await e.recordServerTime(future.subtract(const Duration(days: 1)));
      expect(await db.getKv('last_server_time'), future.toIso8601String());
      final reloaded = EntitlementsService(db);
      await reloaded.load();
      expect(reloaded.effectiveNow().isAtSameMomentAs(future), isTrue);
      expect(EntitlementsService(db).effectiveNow().isBefore(future), isTrue, reason: 'no server time known');
    });

    test('anti-fraud: with a phone clock set back, a token expired by the server time gives no Pro rights', () async {
      final e = EntitlementsService(db);
      await e.setPublicKey(pub);
      // the device clock says "now"; the last server date seen is 10 days later
      await e.recordServerTime(DateTime.now().toUtc().add(const Duration(days: 10)));
      await e.update({
        'token': await _jws({
          'plan': 'pro',
          'features': ['genealogie'],
          'expires_at': DateTime.now().toUtc().add(const Duration(days: 5)).toIso8601String(),
        }, pair)
      });
      expect(e.state.status, 'expired');
      expect(e.has('genealogie'), isFalse);
      expect(e.state.plan, 'decouverte');
    });

    test('a token whose payload was altered with the same key header is refused', () async {
      final good = await _jws({'plan': 'pro', 'features': ['genealogie']}, pair);
      final parts = good.split('.');
      final forged = base64Url.encode(utf8.encode(jsonEncode({'plan': 'pro', 'features': ['*']}))).replaceAll('=', '');
      final e = EntitlementsService(db);
      await e.setPublicKey(pub);
      await e.update({'token': '${parts[0]}.$forged.${parts[2]}'});
      expect(e.state.status, 'free');
      expect(e.has('anything'), isFalse);
    });

    test('malformed tokens (two segments, invalid base64, empty) leave the free plan', () async {
      final e = EntitlementsService(db);
      await e.setPublicKey(pub);
      for (final bad in ['a.b', '!!!.???.***', '', 'x.y.z.w']) {
        await e.update({'token': bad});
        expect(e.state.status, 'free', reason: bad);
        expect(e.state.verified, isFalse);
      }
    });

    test('clear returns to free and notifies', () async {
      final e = EntitlementsService(db);
      var n = 0;
      e.addListener(() => n++);
      await e.update({'plan': 'pro'});
      await e.clear();
      expect(e.state.status, 'free');
      expect(await db.getKvJson('entitlements'), isNull);
      expect(n, greaterThan(1));
    });
  });

  group('TokenStore', () {
    test('save, load, clear against the secure storage', () async {
      final st = FakeSecureStorage();
      final t = TokenStore(st);
      await t.load();
      expect(t.hasSession, isFalse);
      await t.save(access: 'a1', refresh: 'r1');
      await t.save(access: 'a2');
      expect(t.accessToken, 'a2');
      expect(t.refreshToken, 'r1');
      expect(t.hasSession, isTrue);
      final again = TokenStore(st);
      await again.load();
      expect(again.refreshToken, 'r1');
      await t.clear();
      expect(t.hasSession, isFalse);
      expect(st.data, isEmpty);
    });
  });

  group('AppSession', () {
    late FakeSecureStorage storage;
    late TokenStore tokens;
    late AppSession s;
    setUp(() async {
      storage = FakeSecureStorage();
      tokens = TokenStore(storage);
      s = AppSession(db, tokens);
      await s.load();
    });

    test('first launch: device id generated and persisted, stage speculation', () async {
      expect(s.deviceId, isNotEmpty);
      expect(s.stage, OnboardingStage.speculation);
      expect(s.isAuthenticated, isFalse);
      final again = AppSession(db, tokens);
      await again.load();
      expect(again.deviceId, s.deviceId);
    });

    test('onboarding stages progress and survive a restart', () async {
      await s.setSpeculations(['volaille']);
      expect(s.stage, OnboardingStage.account);
      await s.signedIn(userId: 'u1', phone: '+237690000001', name: 'Awa', language: 'en');
      expect(s.stage, OnboardingStage.consents);
      expect(s.language, 'en');
      await s.setConsentsDone();
      expect(s.stage, OnboardingStage.farm);
      await s.setFarm('f1');
      expect(s.stage, OnboardingStage.ready);
      await s.setLanguage('fr');
      await s.setName('Awa K');

      final again = AppSession(db, tokens);
      await again.load();
      expect(again.stage, OnboardingStage.ready);
      expect(again.name, 'Awa K');
      expect(again.speculations, ['volaille']);
      expect(again.farmId, 'f1');
    });

    test('provisional account is not authenticated even with a refresh token', () async {
      await tokens.save(access: 'a', refresh: 'r');
      await s.createProvisional(phone: '+237690000002', name: 'Bako');
      expect(s.provisional, isTrue);
      expect(s.userId, isNotNull);
      expect(s.isAuthenticated, isFalse);
      final id = s.userId;
      await s.createProvisional(phone: '+237690000003');
      expect(s.userId, id, reason: 'same provisional id');
      await s.signedIn(userId: 'real', phone: '+237690000003');
      expect(s.provisional, isFalse);
      expect(s.isAuthenticated, isTrue);
    });

    test('applyMe: profile, roles, memberships; first farm adopted once with consents done', () async {
      await s.applyMe({
        'id': 'u9',
        'phone': '+237690000009',
        'name': 'Zoe',
        'language': 'en',
        'platform_roles': ['support'],
        'memberships': [
          {'role': 'owner'},
          'junk'
        ],
        'farms': [
          {'id': 'farm-1'},
          {'id': 'farm-2'}
        ],
      });
      expect(s.userId, 'u9');
      expect(s.language, 'en');
      expect(s.platformRoles, ['support']);
      expect(s.memberships, hasLength(1));
      expect(s.farmId, 'farm-1');
      expect(s.consentsDone, isTrue);
      await s.applyMe({
        'farms': [
          {'id': 'farm-3'}
        ]
      });
      expect(s.farmId, 'farm-1', reason: 'an existing farm is never replaced');
    });

    test('signOut wipes tokens and user data but keeps the device id', () async {
      await tokens.save(access: 'a', refresh: 'r');
      await s.setSpeculations(['canin']);
      await s.signedIn(userId: 'u1', phone: '+237690000001');
      final device = s.deviceId;
      await s.signOut();
      expect(tokens.hasSession, isFalse);
      expect(s.userId, isNull);
      expect(s.speculations, isEmpty);
      expect(s.deviceId, device);
      expect(s.stage, OnboardingStage.speculation);
    });
  });
}
