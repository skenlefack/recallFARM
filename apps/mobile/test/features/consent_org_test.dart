// EF-CON-02, RG-CON-01, dossier 03 section 8: a consent per organisation. The phone sends `organisation_id` for
// `partage_organisation` and `partage_veterinaire`, keeps one state per (scope, organisation), withdraws at once and
// sends the farmer to the consent when the server answers 422 RG-CON-01.
import 'dart:convert';
import 'dart:typed_data';

import 'package:dio/dio.dart';
import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/sync/sync_engine.dart';
import 'package:recallfarm/features/my_data/my_data_screen.dart';
import 'package:recallfarm/features/onboarding/consents_screen.dart';
import 'package:recallfarm/features/settings/settings_screen.dart';

import '../core/memory_db.dart';
import '../widgets/harness.dart';
import 'support.dart';

/// FakeApi whose raw Dio answers a one-entry manifest (the pull of the manifest before the push is best effort).
class _Adapter implements HttpClientAdapter {
  @override
  void close({bool force = false}) {}
  @override
  Future<ResponseBody> fetch(RequestOptions o, Stream<Uint8List>? s, Future<void>? c) async =>
      ResponseBody.fromString(jsonEncode([{'pack': 'global.g', 'version': '1.0.0'}]), 200,
          headers: {Headers.contentTypeHeader: ['application/json']});
}

class _EngineApi extends FakeApi {
  _EngineApi(super.handler);
  final Dio _dio = Dio()..httpClientAdapter = _Adapter();
  @override
  Dio get dio => _dio;
}

Map<String, dynamic> _body(OutboxEntry a) => Map<String, dynamic>.from(a.payload['body'] as Map);

void main() {
  group('consent boxes', () {
    test('no organisation: no organisation box; two organisations: one box per organisation and scope', () {
      expect(consentItems(const []).map((i) => i.key),
          ['cgu_confidentialite', 'surveillance_agregats', 'messages_whatsapp', 'messages_sms']);
      final items = consentItems([orgMembership(), orgMembership(kOrgId2, 'Projet Elevage Nord'), orgMembership()]);
      expect([for (final i in items) i.key].where((k) => k.contains('@')), [
        'partage_veterinaire@$kOrgId',
        'partage_veterinaire@$kOrgId2',
        'partage_organisation@$kOrgId',
        'partage_organisation@$kOrgId2',
      ], reason: 'a duplicated membership gives one box');
    });

    test('RG-CON-01 is recognised on the 422 of an attachment, not on other errors', () {
      expect(isConsentRequired(ApiException(code: 'RG-CON-01', message: 'x', status: 422)), isTrue);
      expect(isConsentRequired(ApiException(code: 'VALIDATION', message: 'x', status: 422)), isFalse);
      expect(isConsentRequired(ApiException(code: 'RG-CON-01', message: 'x', status: 409)), isFalse);
    });
  });

  group('ConsentStore per organisation', () {
    test('POST carries organisation_id for an organisation scope only; one POST per real change', () async {
      final db = await memoryLocalDb();
      final store = ConsentStore(db);
      await store.record({
        'cgu_confidentialite': true,
        'partage_veterinaire@$kOrgId': true,
        'partage_organisation@$kOrgId2': true,
      });
      final bodies = [for (final a in await db.pendingActions()) _body(a)];
      expect(bodies, hasLength(3));
      expect(bodies.first.keys.toSet(), {'id', 'scope', 'granted', 'text_version', 'channel'},
          reason: 'global scope: no organisation');
      expect([for (final b in bodies.skip(1)) (b['scope'], b['organisation_id'], b['granted'])], [
        ('partage_veterinaire', kOrgId, true),
        ('partage_organisation', kOrgId2, true),
      ]);
      // withdrawal for ONE organisation: one POST, the other organisation untouched
      await store.record({'partage_veterinaire@$kOrgId': false, 'partage_organisation@$kOrgId2': true});
      final all = [for (final a in await db.pendingActions()) _body(a)];
      expect(all, hasLength(4));
      expect((all.last['scope'], all.last['organisation_id'], all.last['granted']), ('partage_veterinaire', kOrgId, false));
      final state = await store.load();
      expect(state['partage_veterinaire@$kOrgId'], isFalse);
      expect(state['partage_organisation@$kOrgId2'], isTrue);
      await db.close();
    });

    test('a refusal given to organisation A never hides the agreement given to organisation B', () async {
      final db = await memoryLocalDb();
      final api = FakeApi((m, p, b) => {
            'data': [
              {'scope': 'partage_organisation', 'granted': false, 'organisation_id': kOrgId, 'created_at': '2026-11-20T10:00:00Z'},
              {'scope': 'partage_organisation', 'granted': true, 'organisation_id': kOrgId2, 'created_at': '2026-11-10T10:00:00Z'},
              {'scope': 'partage_organisation', 'granted': true, 'organisation_id': kOrgId, 'created_at': '2026-11-01T10:00:00Z'},
            ],
            'next_cursor': null,
          });
      final store = ConsentStore(db);
      expect(await store.refreshFromServer(api), isTrue);
      final state = await store.load();
      expect(state['partage_organisation@$kOrgId'], isFalse, reason: 'latest line of organisation A');
      expect(state['partage_organisation@$kOrgId2'], isTrue);
      await db.close();
    });
  });

  group('screens', () {
    Rig twoOrgs() {
      final rig = Rig();
      rig.session.memberships = [orgMembership(), orgMembership(kOrgId2, 'Projet Elevage Nord')];
      return rig;
    }

    testWidgets('E03: one box per organisation, named, and the choices are sent with their organisation', (t) async {
      final rig = twoOrgs();
      await pumpRouted(t, const ConsentsScreen(), rig, size: const Size(400, 2400));
      await t.pumpAndSettle();
      expect(find.text('Partager avec Coopérative de Mfou'), findsOneWidget);
      expect(find.text('Partager avec Projet Elevage Nord'), findsOneWidget);
      expect(find.text('Partager avec les vétérinaires de Projet Elevage Nord'), findsOneWidget);
      expect(find.textContaining('dès que le téléphone se synchronise'), findsNWidgets(4),
          reason: 'withdrawal counts at the next sync (also offline), said for each box');
      expect(find.textContaining('effet est immédiat'), findsNothing);
      await t.tap(find.byType(CheckboxListTile).first); // CGU
      await t.tap(find.text('Partager avec Projet Elevage Nord'));
      await t.pumpAndSettle();
      await t.tap(find.text('Continuer'));
      await t.pumpAndSettle();
      final posts = [for (final q in rig.db.queued) q.$3 as Map];
      expect([for (final p in posts) (p['scope'], p['organisation_id'])], [
        ('cgu_confidentialite', null),
        ('partage_organisation', kOrgId2),
      ]);
    });

    testWidgets('E03 in English: organisation name in the title', (t) async {
      final rig = twoOrgs();
      await pumpRouted(t, const ConsentsScreen(), rig, size: const Size(400, 2400), locale: const Locale('en'));
      await t.pumpAndSettle();
      expect(find.text('Share with Projet Elevage Nord'), findsOneWidget);
      expect(find.text('Share with the vets of Coopérative de Mfou'), findsOneWidget);
    });

    testWidgets('E65: withdrawing for one organisation takes effect at once (POST + sync), the other stays', (t) async {
      final rig = twoOrgs();
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2400));
      await t.pumpAndSettle();
      final box = find.widgetWithText(SwitchListTile, 'Partager avec Projet Elevage Nord');
      await t.tap(box);
      await t.pumpAndSettle();
      await t.tap(box);
      await t.pumpAndSettle();
      final posts = [for (final q in rig.db.queued) q.$3 as Map];
      expect([for (final p in posts) (p['organisation_id'], p['granted'])], [(kOrgId2, true), (kOrgId2, false)]);
      expect(rig.sync.syncCalls, [false, false], reason: 'each change is sent at once when online');
      // FakeSync sends nothing: the queue still holds the change, so the box says it waits to be sent.
      expect(find.text("En attente d'envoi"), findsOneWidget);
    });

    testWidgets('E65: no mention of waiting when nothing is queued', (t) async {
      await pumpRouted(t, const MyDataScreen(), twoOrgs(), size: const Size(400, 2400));
      await t.pumpAndSettle();
      expect(find.text("En attente d'envoi"), findsNothing);
    });

    testWidgets('E65: an organisation left (membership withdrawn) with the consent still granted keeps a withdrawal box', (t) async {
      final rig = Rig();
      rig.session.memberships = [orgMembership()];
      rig.db.kv['consents'] = jsonEncode({'partage_veterinaire@$kOrgId': true, 'partage_veterinaire@$kOrgId2': true, 'partage_organisation@$kOrgId2': false});
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2400));
      await t.pumpAndSettle();
      final former = find.widgetWithText(SwitchListTile, "Partager avec les vétérinaires d'une ancienne organisation");
      expect(former, findsOneWidget);
      expect(find.text('Partager avec une ancienne organisation'), findsNothing, reason: 'consent false: nothing to withdraw');
      await t.tap(former);
      await t.pumpAndSettle();
      final post = rig.db.queued.single.$3 as Map;
      expect((post['scope'], post['organisation_id'], post['granted']), ('partage_veterinaire', kOrgId2, false));
    });

    testWidgets('E65: a withdrawal of a former organisation not sent yet keeps its box, with the waiting mention', (t) async {
      final rig = Rig();
      rig.session.memberships = [orgMembership()];
      rig.db.kv['consents'] = jsonEncode({'partage_veterinaire@$kOrgId2': true});
      await pumpRouted(t, const MyDataScreen(), rig, size: const Size(400, 2400));
      await t.pumpAndSettle();
      final former = find.widgetWithText(SwitchListTile, "Partager avec les vétérinaires d'une ancienne organisation");
      await t.tap(former);
      await t.pumpAndSettle();
      expect(former, findsOneWidget, reason: 'the box stays while its change is queued');
      expect(t.widget<SwitchListTile>(former).value, isFalse);
      expect(find.text("En attente d'envoi"), findsOneWidget);
    });

    testWidgets('Settings: a REAL push rejection RG-CON-01 of a farm sends the farmer to the consent; other entities keep the raw text',
        (t) async {
      // The rejection goes through SyncEngine (push -> markRejected), the screen reads what the engine stored.
      final real = (await t.runAsync(() async {
        final db = await memoryLocalDb();
        const farmId = '66666666-0000-4000-8000-000000000001';
        final api = _EngineApi((m, p, b) {
          if (p == '/sync/push') {
            const text = 'Le consentement de partage avec cette organisation est requis avant le rattachement';
            return {
              'applied': [],
              'conflicts': [],
              'rejected': [
                {'id': farmId, 'error': {'code': 'RG-CON-01', 'message': text}},
                {'id': 'b1', 'error': {'code': 'RG-CON-01', 'message': 'Demande déjà traitée'}},
              ],
            };
          }
          if (p == '/sync/pull') return {'changes': [], 'server_version': 1, 'has_more': false};
          if (p == '/me') return {'user': 'u', 'entitlements': {'plan': 'free'}};
          return {};
        });
        final engine = SyncEngine(
            db: db, api: api, session: FakeSession(), connectivity: FakeConnectivity(), params: ParamsRepository(db, api), entitlements: FakeEntitlements());
        await db.saveLocal('farms', {'id': farmId, 'farm_id': farmId, 'name': 'F', 'organisation_id': kOrgId});
        await db.saveLocal('batches', {'id': 'b1', 'farm_id': farmId, 'name': 'B'});
        await engine.sync();
        final real = await db.rejectedEntries();
        expect(real.map((e) => e.entity).toSet(), {'farms', 'batches'});
        engine.dispose();
        await db.close();
        return real;
      }))!;
      final rig = Rig();
      rig.db.rejected.addAll(real);
      final router = await pumpRouted(t, const SettingsScreen(), rig, size: const Size(400, 2200));
      expect(find.textContaining("Autorisez d'abord le partage"), findsOneWidget, reason: 'only for the farm entry');
      expect(find.textContaining('batches · RG-CON-01: Demande déjà traitée'), findsOneWidget);
      await t.tap(find.text('Mes données'));
      await t.pumpAndSettle();
      expect(location(router), '/my-data');
    });
  });
}
