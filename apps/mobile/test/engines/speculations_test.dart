// packages/params/vectors/speculations.json (version 3), every group but server_only (TS only), pinning
// included (Dart only): ENGINES.md §4-§5, ADR-011, Q-PAR-SPEC-01, RG-PAR-02. The TypeScript twin
// (apps/api/src/params/engine/speculations.spec.ts) reads the same file: a divergence fails one of them.
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/resolution.dart';

import 'vectors.dart';

void main() {
  final v = loadJson('vectors/speculations.json');
  final packs = Map<String, dynamic>.from(v['packs'] as Map);
  ParamPack ref(String r) {
    final p = packs[r];
    if (p is! Map) throw StateError('pack $r absent du vecteur');
    return ParamPack.fromJson(Map<String, dynamic>.from(p));
  }

  List<ParamPack> refs(Object? list) => [for (final r in (list as List).cast<String>()) ref(r)];
  List<Map<String, dynamic>> cases(String g) => (v[g] as List).cast<Map<String, dynamic>>();
  FarmScope scope(Object? farm) {
    final f = farm as Map;
    return FarmScope(country: f['country'] as String?, speculations: (f['speculations'] as List?)?.cast<String>());
  }

  Map<String, dynamic> indexJson(SpeculationIndex i) => {
        'aliases': i.aliases,
        'canonical': i.canonical,
        'conflicts': [for (final c in i.conflicts) c.toJson()],
        'invalid_lists': i.invalidLists,
      };
  Map<String, dynamic> entitiesJson(Resolution r) => {
        'entities': {for (final e in r.entities.entries) e.key: e.value.toJson()},
        'ignored': [for (final x in r.entitiesIgnored) x.toJson()],
        'entities_invalid': r.entitiesInvalid,
      };

  test('every group of the vector is read by this file (Dart: all but server_only)', () {
    expect(v['version'], 3);
    expect(v.keys.toSet(), {
      'version', 'note', 'packs', 'index', 'select', 'entities', 'entity_of', 'pinning', 'validity', //
      'server_only', 'repo', 'repo_legacy',
    });
  });

  group('index', () {
    for (final c in cases('index')) {
      test(c['name'] as String, () => expect(indexJson(speculationIndex(refs(c['available']))), c['expect']));
    }
  });

  group('select', () {
    for (final c in cases('select')) {
      test(c['name'] as String, () {
        final stack = Resolver.selectPacks(refs(c['available']), scope(c['farm']));
        expect([for (final p in stack) p.label], (c['expect'] as Map)['stack']);
      });
    }
  });

  group('entities', () {
    for (final c in cases('entities')) {
      test(c['name'] as String, () => expect(entitiesJson(Resolver.resolve(refs(c['stack']))), c['expect']));
    }
  });

  group('entity_of', () {
    for (final c in cases('entity_of')) {
      test(c['name'] as String, () {
        final available = refs(c['available']);
        final farm = scope(c['farm']);
        final r = Resolver.resolve(Resolver.selectPacks(available, farm));
        final e = entityOf(c['type'] as String, farm.speculations, r, available);
        expect(e?.toJson(), c['expect']);
        expect(subjectParamVersion(r.paramVersion, e), c['param_version']);
      });
    }
  });

  group('pinning', () {
    for (final c in cases('pinning')) {
      test(c['name'] as String, () {
        final m = c['manifest'] as List?;
        final manifest = m == null
            ? null
            : [for (final e in m.cast<Map>()) (pack: e['pack'] as String, version: e['version'] as String)];
        final eff = effectiveAvailable(refs(c['installed']), manifest);
        final exp = c['expect'] as Map;
        expect([for (final p in eff.available) p.label], exp['available']);
        expect(eff.pending, exp['pending']);
        if (exp['stack'] != null) {
          final org = pinnedOrgPacks(eff.available, manifestReceived: manifest != null);
          expect([for (final p in Resolver.selectPacks(eff.available, scope(c['farm']), orgPacks: org)) p.label], exp['stack']);
        }
      });
    }
  });

  group('validity', () {
    for (final c in cases('validity')) {
      test(c['name'] as String, () {
        final ent = c['entity'] as Map;
        final rule = ent['validity_rule'] as Map?;
        final entity = EntityDecl(
          species: ent['species'] as String,
          validityRule: rule == null ? null : {'disease': rule['disease'] as String, 'default_every_days': rule['default_every_days'] as int},
        );
        final out = entityValidity(
          entity,
          (c['protocols'] as List).cast<Map<String, dynamic>>(),
          (c['events'] as List).cast<Map<String, dynamic>>(),
          c['today'] as String,
        );
        expect(out?.toJson(), c['expect']);
      });
    }
  });

  Resolution? repoCase(Map<String, dynamic> c, List<ParamPack> base) {
    final exp = c['expect'] as Map;
    final index = speculationIndex(base);
    (exp['aliases'] as Map? ?? {}).forEach((s, pack) => expect([s, filierePackFor(s as String, index)], [s, pack]));
    for (final s in (exp['absent_packs'] as List? ?? const []).cast<String>()) {
      expect([s, filierePackFor(s, index)], [s, null]);
    }
    if (exp['canonical'] != null) expect(index.canonical, exp['canonical']);
    if (exp['conflicts'] != null) expect([for (final x in index.conflicts) x.toJson()], exp['conflicts']);
    if (c['farm'] == null) return null;
    final stack = Resolver.selectPacks(base, scope(c['farm']));
    expect([for (final p in stack) p.code], exp['stack_codes']);
    final r = Resolver.resolve(stack);
    final want = Map<String, dynamic>.from(exp['entities'] as Map);
    expect(r.entities.keys.toSet(), want.keys.toSet());
    want.forEach((type, e) {
      final got = r.entities[type]!.toJson();
      (e as Map).forEach((k, val) => expect([type, k, got[k]], [type, k, val]));
    });
    if (exp['dog_validity_every_days'] != null) {
      final out = entityValidity(r.entities['dog'], r.ofKind('vaccination_protocol'), const [], '2026-11-29');
      expect(out?.everyDays, exp['dog_validity_every_days']);
    }
    return r;
  }

  group('repo (packages/params/packs)', () {
    for (final c in cases('repo')) {
      test(c['name'] as String, () => repoCase(c, loadBasePacks()));
    }
  });

  group('repo_legacy (vectors/legacy : versions publiees 1.0.0)', () {
    for (final c in cases('repo_legacy')) {
      test(c['name'] as String, () {
        final replace = Map<String, String>.from(c['replace'] as Map);
        final legacy = [for (final f in replace.values) ParamPack.fromJson(loadJson('vectors/$f'))];
        expect([for (final p in legacy) p.label]..sort(), [for (final k in replace.keys) '$k@1.0.0']..sort());
        final base = [...loadBasePacks().where((p) => !replace.containsKey(p.code)), ...legacy];
        final r = repoCase(c, base)!;
        if ((c['expect'] as Map)['same_entity_species_as_repo'] == true) {
          final repoFarm = cases('repo').firstWhere((x) => x['farm'] != null);
          final now = Resolver.resolve(Resolver.selectPacks(loadBasePacks(), scope(repoFarm['farm'])));
          now.entities.forEach((type, e) => expect([type, r.entities[type]?.species], [type, e.species]));
        }
      });
    }
  });
}
