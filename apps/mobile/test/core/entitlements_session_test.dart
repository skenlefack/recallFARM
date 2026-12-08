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

  // Former EntitlementsService tests (formule Decouverte codee, kFreeFeatures) : remplaces par MS-01 (ecart E5) ;
  // la lecture v2, m-7 et la compatibilite avec l'ancienne forme sont dans entitlements_v2_test.dart.
  group('EntitlementsService (socle)', () {
    late SimpleKeyPair pair;
    late List<int> pub;
    setUp(() async {
      pair = await Ed25519().newKeyPair();
      pub = (await pair.extractPublicKey()).bytes;
    });

    test('nothing received: unsynced, no feature, no public key', () async {
      final e = EntitlementsService(db);
      await e.load();
      expect(e.state.token, TokenStatus.unsynced);
      expect(e.has('carnet'), isFalse);
      expect(e.has('genealogie'), isFalse);
      expect(e.publicKey, isNull);
    });

    test('a valid signed token unlocks its features; the public key and the rights are persisted', () async {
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
      expect(e.state.status, 'actif');
      expect(e.state.verified, isTrue);
      expect(e.has('genealogie'), isTrue);
      expect(e.has('carnet'), isFalse, reason: 'E5: no coded feature added to the token');
      expect(e.state.quotas['farms'], 5);

      final reloaded = EntitlementsService(db);
      await reloaded.load();
      expect(reloaded.publicKey, pub);
      expect(reloaded.state.plan, 'pro');
    });

    test('wildcard feature unlocks everything', () {
      const s = EntitlementState(plan: 'institution', features: {'*'}, quotas: {}, status: 'actif', verified: true);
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

    test('revue B1: signOut refuses while entries are held (nothing erased, still signed in); explicit variant wipes',
        () async {
      await tokens.save(access: 'a', refresh: 'r');
      await s.signedIn(userId: 'u1', phone: '+237690000001');
      await db.queueAction('POST', '/reminders/r1/snooze');
      await db.markHeld((await db.pendingActions()).single.seq, 'essai_termine');
      await expectLater(s.signOut(), throwsA(isA<HeldEntriesNotDiscarded>().having((e) => e.count, 'count', 1)));
      expect(tokens.hasSession, isTrue);
      expect(s.userId, 'u1');
      expect(await db.heldCount(), 1);
      // Mineur 2: one more entry held after the confirmation (of 1): refused, the dialog asks again.
      await db.queueAction('POST', '/reminders/r2/snooze');
      await db.markHeld((await db.pendingActions()).single.seq, 'essai_termine');
      await expectLater(
          s.signOutDiscardingHeld(confirmed: 1), throwsA(isA<HeldEntriesNotDiscarded>().having((e) => e.count, 'count', 2)));
      expect(tokens.hasSession, isTrue);
      expect(await db.heldCount(), 2);
      await s.signOutDiscardingHeld(confirmed: 2);
      expect(tokens.hasSession, isFalse);
      expect(s.userId, isNull);
      expect(await db.heldCount(), 0);
    });

    test('the usage-measurement choice belongs to one person: erased by the sign-out wipe', () async {
      await db.setKv(LocalDb.kvAnalyticsEnabled, '1');
      await db.setKv('other', 'x');
      await s.signOut();
      expect(await db.getKv(LocalDb.kvAnalyticsEnabled), isNull);
      expect(await db.getKv('other'), isNull, reason: 'the sign-out erases every kv key');
    });
  });
}
