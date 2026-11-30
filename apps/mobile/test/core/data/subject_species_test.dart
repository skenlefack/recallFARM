// Species of a subject on the phone (R-SPEC-8, Q-PAR-SPEC-01, ENGINES.md §4.3 and §4.6): the column of a
// lot when it is filled, else entityOf; a dog = entityOf('dog'), fallback filiere included; unknown = null.
// Fictitious codes only (the code knows no species).
import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/api/api_client.dart';
import 'package:recallfarm/core/api/token_store.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/data/providers.dart';
import 'package:recallfarm/core/data/reminder_service.dart';
import 'package:recallfarm/core/data/repository.dart';
import 'package:recallfarm/core/data/species.dart';
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/params/resolution.dart';
import 'package:recallfarm/core/session/session.dart';
import 'package:recallfarm/core/util/dates.dart';

import '../memory_db.dart';

const _farmId = '00000000-0000-4000-8000-0000000000bb';

Map<String, dynamic> _protocol(String code, String species, {Map<String, dynamic>? recurring}) => {
      'kind': 'vaccination_protocol',
      'code': code,
      'species': species,
      'reference': 'birth_date',
      'steps': [
        {'code': '${code}_1', 'disease': 'mal_$species', 'offset_days': 30},
      ],
      if (recurring != null) 'recurring': recurring,
    };

/// global.g, pays.XA (protocols of esp_d, esp_v, esp_i), filiere.v (batch esp_v, declared),
/// filiere.d (dog esp_d, declared, validity rule), filiere.i (no `entities`: implicit dog esp_i),
/// filiere.u (declares nothing), filiere.p (declares nothing, its speculation `esp_p` is a species_profile).
Map<String, Map<String, dynamic>> _packs() => {
      'global.g': {'pack': 'global.g', 'version': '1.0.0', 'level': 'global', 'objects': []},
      'pays.XA': {
        'pack': 'pays.XA',
        'version': '1.0.0',
        'level': 'pays',
        'objects': [
          _protocol('p_d', 'esp_d'),
          _protocol('p_v', 'esp_v'),
          _protocol('p_i', 'esp_i', recurring: {'disease': 'mal_i', 'every_days': 200, 'certificate': true}),
        ],
      },
      'filiere.v': {
        'pack': 'filiere.v',
        'version': '1.0.0',
        'level': 'filiere',
        'speculations': ['v'],
        'entities': {
          'batch': {'species': 'esp_v'},
        },
        'objects': [],
      },
      'filiere.d': {
        'pack': 'filiere.d',
        'version': '1.0.0',
        'level': 'filiere',
        'speculations': ['d'],
        'entities': {
          'dog': {
            'species': 'esp_d',
            'validity_rule': {'disease': 'mal_d', 'default_every_days': 365},
          },
        },
        'objects': [],
      },
      'filiere.i': {
        'pack': 'filiere.i',
        'version': '1.0.0',
        'level': 'filiere',
        'speculations': ['i'],
        'objects': [
          {'kind': 'form', 'code': 'f_dog', 'applies_to': 'dog', 'species': 'esp_i', 'fields': []},
        ],
      },
      'filiere.u': {
        'pack': 'filiere.u',
        'version': '1.0.0',
        'level': 'filiere',
        'speculations': ['u'],
        'entities': <String, dynamic>{},
        'objects': [],
      },
      'filiere.p': {
        'pack': 'filiere.p',
        'version': '1.0.0',
        'level': 'filiere',
        'speculations': ['esp_p'],
        'entities': <String, dynamic>{},
        'objects': [
          {'kind': 'species_profile', 'code': 'esp_p'},
        ],
      },
    };

List<ParamPack> _available([Iterable<String>? codes]) => [
      for (final e in _packs().entries)
        if (codes == null || codes.contains(e.key)) ParamPack.fromJson(e.value),
    ];

SubjectSpecies _farm(List<String> speculations, {Iterable<String>? available}) {
  final packs = _available(available);
  final res = Resolver.resolve(Resolver.selectPacks(packs, FarmScope(country: 'XA', speculations: speculations)));
  return SubjectSpecies(resolution: res, speculations: speculations, available: packs);
}

final _dog = Dog({'id': 'dog-1', 'name': 'Rex', 'birth_date': '2026-01-01', 'created_at': '2026-01-01T00:00:00Z'});
Batch _batch([String? species]) => Batch({
      'id': 'b-1',
      'name': 'Lot 1',
      'start_date': '2026-01-01',
      'status': 'en_cours',
      'created_at': '2026-01-01T00:00:00Z',
      if (species != null) 'species': species,
    });

void main() {
  group('SubjectSpecies (pure)', () {
    test('farm with a lot filiere only and a dog: the dog takes the filiere that provides it (fallback)', () {
      final sp = _farm(['v']);
      expect(sp.resolution.paramVersion, 'global.g@1.0.0+filiere.v@1.0.0+pays.XA@1.0.0');
      final dog = sp.entity('dog')!;
      expect(dog.toJson(), {
        'species': 'esp_d',
        'validity_rule': {'disease': 'mal_d', 'default_every_days': 365},
        'pack': 'filiere.d@1.0.0',
        'source': 'declaree',
        'from': 'base',
      });
      expect(sp.of(_dog), 'esp_d');
      expect(sp.paramVersionFor('dog'), 'global.g@1.0.0+filiere.v@1.0.0+pays.XA@1.0.0+filiere.d@1.0.0');
      expect(sp.of(_batch()), 'esp_v');
      expect(sp.entity('batch')!.from, 'ferme');
      expect(sp.paramVersionFor('batch'), sp.resolution.paramVersion);
      expect(ReminderService.protocolFor(sp.resolution, _dog, sp.of(_dog))?['code'], 'p_d');
    });

    test('filiere without entities: implicit entity from its form, validity rule read from the protocol', () {
      final sp = _farm(['i']);
      expect(sp.entity('dog')!.toJson(), {
        'species': 'esp_i',
        'validity_rule': {'disease': 'mal_i', 'default_every_days': 200},
        'pack': 'filiere.i@1.0.0',
        'source': 'implicite',
        'from': 'ferme',
      });
      expect(sp.of(_dog), 'esp_i');
      expect(sp.paramVersionFor('dog'), sp.resolution.paramVersion);
    });

    test('a lot with a filled species column keeps it; an empty column falls back to the entity', () {
      final sp = _farm(['v']);
      expect(_batch('esp_col').speciesColumn, 'esp_col');
      expect(sp.of(_batch('esp_col')), 'esp_col');
      expect(sp.forType('batch', column: 'esp_col'), 'esp_col');
      expect(sp.paramVersionFor('batch', column: 'esp_col'), sp.resolution.paramVersion);
      expect(_batch('  ').speciesColumn, '  ');
      expect(sp.of(_batch('  ')), 'esp_v');
      expect(sp.forType('batch', column: ''), 'esp_v');
      // a dog has no species column: a stray value is ignored
      expect(sp.forType('dog', column: 'esp_col'), 'esp_d');
      expect(sp.paramVersionFor('dog', column: 'esp_col'), endsWith('+filiere.d@1.0.0'));
    });

    test('column normalised as on the server (ENGINES.md §1): empty after normalise = absent, nothing else stripped', () {
      final sp = _farm(['v']);
      // the four ASCII spaces only: empty -> entityOf, and the param_version of the entity
      for (final c in ['', ' ', ' \t\r\n ']) {
        expect(sp.of(_batch(c)), 'esp_v', reason: jsonEncode(c));
        expect(sp.forType('batch', column: c), 'esp_v', reason: jsonEncode(c));
        expect(sp.paramVersionFor('batch', column: c), sp.resolution.paramVersion);
      }
      // trimmed and A-Z lowered, like the speculations
      expect(sp.of(_batch(' \tESP_Col\n')), 'esp_col');
      // non-ASCII spaces (U+00A0, U+2003, U+3000) and the vertical tab / form feed are kept, not stripped (no trim())
      for (final c in [' ', ' ', '　', '\u000b', '\u000c']) {
        expect(sp.of(_batch(c)), c, reason: jsonEncode(c));
      }
      expect(sp.of(_batch(' ESP ')), ' esp ');
    });

    test('a lot of a farm without lot entity: its speculation when it is a species_profile', () {
      final sp = _farm(['ESP_P']);
      expect(sp.entity('batch')!.toJson(), {'species': 'esp_p', 'from': 'speculation'});
      expect(sp.of(_batch()), 'esp_p');
    });

    test('unknown species: null, no silent fallback, no protocol, null label', () {
      // no filiere of the farm declares a lot; the speculation is no species_profile; no pack provides a dog
      final sp = _farm(['u'], available: ['global.g', 'pays.XA', 'filiere.u', 'filiere.v']);
      expect(sp.entity('batch'), isNull);
      expect(sp.of(_batch()), isNull);
      expect(sp.entity('dog'), isNull);
      expect(sp.of(_dog), isNull);
      expect(sp.forType('chat'), isNull);
      expect(sp.paramVersionFor('dog'), sp.resolution.paramVersion);
      final views = ReminderService.build(
        res: sp.resolution,
        species: sp,
        subjects: [_dog, _batch()],
        events: const [],
        serverReminders: [
          {'id': 'r1', 'subject_id': 'dog-1', 'subject_type': 'dog', 'protocol_step': 's', 'due_date': '2026-03-01', 'status': 'a_venir'},
        ],
        overrides: const {},
        today: '2026-02-01',
      );
      expect([for (final v in views) (v.key, v.speciesLabel)], [('dog-1:s', null)]);
    });

    test('unknown species gets no protocol, even a protocol without species (the guard, not a mismatch)', () {
      final res = Resolver.resolve([
        ParamPack.fromJson({
          'pack': 'pays.XB',
          'version': '1.0.0',
          'level': 'pays',
          'objects': [
            {'kind': 'vaccination_protocol', 'code': 'p_none', 'steps': []},
          ],
        }),
      ]);
      expect(ReminderService.protocolFor(res, _dog, null), isNull);
      // the same protocol is generic for a known species: without the guard, null would match it too
      expect(ReminderService.protocolFor(res, _dog, 'esp_x'), isNull);
      expect(res.ofKind('vaccination_protocol').single['species'], isNull);
    });

    test('an unknown species is logged once per type for one instance', () {
      final logs = <String?>[];
      final saved = debugPrint;
      debugPrint = (String? m, {int? wrapWidth}) => logs.add(m);
      addTearDown(() => debugPrint = saved);
      final sp = _farm(['u'], available: ['global.g', 'pays.XA', 'filiere.u']);
      for (var i = 0; i < 3; i++) {
        expect(sp.of(_dog), isNull);
        expect(sp.of(_batch()), isNull);
      }
      expect(logs.where((l) => l!.contains('"dog"')).length, 1);
      expect(logs.where((l) => l!.contains('"batch"')).length, 1);
    });

    test('reminders: the protocol of the resolved species, labelled with it (local and server rows)', () {
      final sp = _farm(['v']);
      final views = ReminderService.build(
        res: sp.resolution,
        species: sp,
        subjects: [_dog],
        events: const [],
        serverReminders: [
          {'id': 'r2', 'subject_id': 'dog-1', 'subject_type': 'dog', 'protocol_step': 'x', 'due_date': '2026-03-01'},
        ],
        overrides: const {},
        today: '2026-02-01',
      );
      expect([for (final v in views) (v.key, v.speciesLabel)], [('dog-1:p_d_1', 'esp_d'), ('dog-1:x', 'esp_d')]);
    });

    test('expression context carries the given species, never the raw column alone', () {
      expect(_dog.toContext(species: 'esp_d')['species'], 'esp_d');
      final ctx = _batch('esp_col').toContext(species: null);
      expect(ctx['species'], isNull);
      expect(ctx['current_count'], 0);
    });
  });

  group('subjectSpeciesProvider (real repository, last manifest of the farm)', () {
    late LocalDb db;
    late _Manifest server;
    late ParamsRepository params;
    late ProviderContainer container;

    setUp(() async {
      db = await memoryLocalDb();
      final api = ApiClient(tokens: TokenStore(), baseUrl: 'https://api.test/v1');
      server = _Manifest();
      api.dio.httpClientAdapter = server;
      params = ParamsRepository(db, api);
      for (final p in _packs().values) {
        await db.savePack(
          code: p['pack'] as String,
          version: p['version'] as String,
          level: p['level'] as String,
          content: jsonEncode(p),
          source: 'bundled',
        );
      }
      await FarmRepository(db).saveFarm({'id': _farmId, 'name': 'F', 'country': 'XA', 'speculations': ['v']});
      container = ProviderContainer(overrides: [
        localDbProvider.overrideWithValue(db),
        paramsRepositoryProvider.overrideWithValue(params),
        sessionProvider.overrideWith((ref) => _Session()),
      ]);
    });

    tearDown(() => container.dispose());

    test('before any manifest: installed filieres provide the dog fallback', () async {
      final sp = await container.read(subjectSpeciesProvider.future);
      expect(sp.speculations, ['v']);
      expect(sp.entity('dog')?.species, 'esp_d');
      expect(sp.of(_dog), 'esp_d');
    });

    test('after the manifest: a filiere installed but absent from it is not a fallback (null)', () async {
      server.entries = [
        {'pack': 'global.g', 'version': '1.0.0'},
        {'pack': 'filiere.v', 'version': '1.0.0'},
        {'pack': 'pays.XA', 'version': '1.0.0'},
      ];
      await params.pullManifest(farmId: _farmId, publicKey: null);
      final sp = await container.read(subjectSpeciesProvider.future);
      expect(sp.entity('dog'), isNull);
      expect(sp.of(_batch()), 'esp_v');
    });

    test('m6: a DB write keeps the same instance (no manifest re-read); a manifest pull rebuilds it', () async {
      final first = await container.read(subjectSpeciesProvider.future);
      await FarmRepository(db).saveSubject('dog', {'id': 'dog-2', 'farm_id': _farmId, 'name': 'Max'});
      await Future<void>.delayed(Duration.zero);
      expect(identical(await container.read(subjectSpeciesProvider.future), first), isTrue);
      server.entries = [
        {'pack': 'global.g', 'version': '1.0.0'},
        {'pack': 'filiere.v', 'version': '1.0.0'},
        {'pack': 'pays.XA', 'version': '1.0.0'},
      ];
      await params.pullManifest(farmId: _farmId, publicKey: null);
      await Future<void>.delayed(Duration.zero);
      final after = await container.read(subjectSpeciesProvider.future);
      expect(identical(after, first), isFalse);
      expect(after.entity('dog'), isNull);
    });

    test('remindersProvider uses it: the dog of a lot-only farm gets the protocol of its fallback species', () async {
      await FarmRepository(db).saveSubject('dog', {'id': 'dog-1', 'farm_id': _farmId, 'name': 'Rex', 'birth_date': Dates.addDays(Dates.today(), -10)});
      final views = await container.read(remindersProvider.future);
      expect([for (final v in views) (v.subjectId, v.step, v.speciesLabel)], [('dog-1', 'p_d_1', 'esp_d')]);
    });
  });
}

class _Session extends ChangeNotifier implements AppSession {
  @override
  String? farmId = _farmId;
  @override
  List<String> speculations = const ['v'];
  @override
  dynamic noSuchMethod(Invocation invocation) => throw UnimplementedError('${invocation.memberName}');
}

class _Manifest implements HttpClientAdapter {
  List<Map<String, String>> entries = [];

  @override
  Future<ResponseBody> fetch(RequestOptions options, Stream<Uint8List>? requestStream, Future<void>? cancelFuture) async {
    final body = options.path.endsWith('/params/manifest') ? entries : {'error': 'not here'};
    return ResponseBody.fromString(jsonEncode(body), 200, headers: {Headers.contentTypeHeader: ['application/json']});
  }

  @override
  void close({bool force = false}) {}
}
