// R-SPEC-8 with the REAL packs of the repository (revue R-SPEC-8 M1): the species of a dog of a farm whose
// filieres do not provide dogs comes from the fallback filiere of its last manifest (ENGINES.md §4.3, §4.6).
// API v5 (R-SPEC-1) serves that filiere in the manifest; an older API does not, and the dog then has no species
// (null, logged): hence the deployment order API v5 before mobile v5 (docs/DEPLOIEMENT.md §9).
import 'dart:convert';
import 'dart:io';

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
import 'package:recallfarm/core/db/local_db.dart';
import 'package:recallfarm/core/params/params_repository.dart';
import 'package:recallfarm/core/session/session.dart';

import '../memory_db.dart';

const _farmId = '00000000-0000-4000-8000-0000000000cc';

Map<String, dynamic> _asset(String code) =>
    jsonDecode(File('assets/packs/$code.json').readAsStringSync()) as Map<String, dynamic>;

/// The first speculation of a filiere pack: the alias a farm of that filiere stores (read from the pack).
String _alias(String code) => (_asset(code)['speculations'] as List).first as String;

Map<String, String> _entry(String code) => {'pack': code, 'version': _asset(code)['version'] as String};

void main() {
  late LocalDb db;
  late _Manifest server;
  late ParamsRepository params;
  late ProviderContainer container;
  late List<String?> logs;
  final dog = Dog({'id': 'dog-1', 'name': 'Rex', 'birth_date': '2026-01-01', 'created_at': '2026-01-01T00:00:00Z'});

  setUp(() async {
    logs = [];
    final saved = debugPrint;
    debugPrint = (String? m, {int? wrapWidth}) => logs.add(m);
    addTearDown(() => debugPrint = saved);
    db = await memoryLocalDb();
    final api = ApiClient(tokens: TokenStore(), baseUrl: 'https://api.test/v1');
    server = _Manifest();
    api.dio.httpClientAdapter = server;
    params = ParamsRepository(db, api);
    await params.ensureBundled(load: (code) async => File('assets/packs/$code.json').readAsString());
    final pays = _asset('pays.CM')['pack'] as String;
    await FarmRepository(db).saveFarm({
      'id': _farmId,
      'name': 'F',
      'country': pays.substring(pays.indexOf('.') + 1),
      'speculations': [_alias('filiere.volaille')],
    });
    container = ProviderContainer(overrides: [
      localDbProvider.overrideWithValue(db),
      paramsRepositoryProvider.overrideWithValue(params),
      sessionProvider.overrideWith((ref) => _Session()),
    ]);
    addTearDown(container.dispose);
  });

  Future<void> pull(List<String> codes) async {
    server.entries = [for (final c in codes) _entry(c)];
    await params.pullManifest(farmId: _farmId, publicKey: null);
  }

  test('manifest of a poultry farm WITH the dog fallback filiere (API v5): the dog keeps the protocol of its species', () async {
    await pull(['global.core', 'filiere.volaille', 'pays.CM', 'filiere.canin']);
    final sp = await container.read(subjectSpeciesProvider.future);
    final entity = sp.entity('dog')!;
    final canin = _asset('filiere.canin');
    expect(entity.from, 'base');
    expect(entity.pack, 'filiere.canin@${canin['version']}');
    expect(entity.species, (canin['entities'] as Map)['dog']['species']);
    final protocol = ReminderService.protocolFor(sp.resolution, dog, sp.of(dog));
    expect(protocol, isNotNull);
    expect(protocol!['species'], entity.species);
    final pays = _asset('pays.CM');
    expect(
      (pays['objects'] as List).any((o) => o['kind'] == 'vaccination_protocol' && o['code'] == protocol['code']),
      isTrue,
    );
    expect(sp.paramVersionFor('dog'), '${sp.resolution.paramVersion}+filiere.canin@${canin['version']}');
  });

  test('manifest WITHOUT it (API before v5): no species for the dog, no protocol, logged (expected, not a fallback)', () async {
    await pull(['global.core', 'filiere.volaille', 'pays.CM']);
    final sp = await container.read(subjectSpeciesProvider.future);
    expect(sp.entity('dog'), isNull);
    expect(sp.of(dog), isNull);
    expect(ReminderService.protocolFor(sp.resolution, dog, sp.of(dog)), isNull);
    expect(logs.where((l) => l != null && l.contains('no species for entity "dog"')).length, 1);
    // lots keep the species of their filiere
    expect(sp.entity('batch')?.species, (_asset('filiere.volaille')['entities'] as Map)['batch']['species']);
  });

  test('update of an existing install: no manifest stored for the farm, bootstrap packs give the dog its species', () async {
    expect(await params.lastManifest(_farmId), isNull);
    final sp = await container.read(subjectSpeciesProvider.future);
    expect(sp.entity('dog')?.pack, startsWith('filiere.canin@'));
    expect(ReminderService.protocolFor(sp.resolution, dog, sp.of(dog)), isNotNull);
  });
}

class _Session extends ChangeNotifier implements AppSession {
  @override
  String? farmId = _farmId;
  @override
  List<String> speculations = const [];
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
