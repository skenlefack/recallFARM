// Branches of the speculation / entity rules not reached by vectors/speculations.json (ENGINES.md §4,
// Q-PAR-SPEC-01). Same cases as apps/api/src/params/engine/entities.branches.spec.ts. Fictitious codes.
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/resolution.dart';

ParamPack _pack(String code, {List<Map<String, dynamic>> objects = const [], Map<String, dynamic> extra = const {}}) =>
    ParamPack.fromJson({'pack': code, 'version': '1.0.0', 'level': 'filiere', 'objects': objects, ...extra});

void main() {
  test('text rules: code-unit order, snake bounds, normalisation of the four spaces and A-Z only', () {
    expect(compareCode('a', 'a'), 0);
    expect(compareCode('B', 'a'), lessThan(0));
    expect(isSnake(''), isFalse);
    expect(isSnake('a' * 51), isFalse);
    expect(isSnake('a' * 50), isTrue);
    expect(isSnake(12), isFalse);
    expect(normaliseSpeculation(' \t\r\n'), '');
    expect(normaliseSpeculation('ÉA b'), 'Éa b');
    expect(isIntegral(365.0), isTrue);
    expect(isIntegral(36.5), isFalse);
    expect(isIntegral(double.infinity), isFalse);
  });

  test('implicit aliases: duplicate species and suffix kept once; code without dot', () {
    final index = speculationIndex([
      _pack('filiere.gamma', objects: [
        {'kind': 'form', 'code': 'a', 'species': 'gamma'},
        {'kind': 'form', 'code': 'b', 'species': 'gamma'},
      ]),
      _pack('nodot'),
    ]);
    expect(index.effective, {'filiere.gamma': ['gamma'], 'nodot': ['nodot']});
  });

  test('an alias claimed by three packs: one conflict, winner then both losers', () {
    final index = speculationIndex([
      for (final c in ['filiere.a', 'filiere.b', 'filiere.c']) _pack(c, extra: {'speculations': ['x']}),
    ]);
    expect([for (final c in index.conflicts) c.toJson()], [
      {'alias': 'x', 'packs': ['filiere.a', 'filiere.b', 'filiere.c']}
    ]);
  });

  test('entityOf: unknown type null; type with a column and no speculations null', () {
    final r = Resolver.resolve([
      ParamPack.fromJson({
        'pack': 'global.g',
        'version': '1.0.0',
        'level': 'global',
        'objects': [{'kind': 'species_profile', 'code': 'esp'}],
      })
    ]);
    expect(entityOf('chat', ['esp'], r, const []), isNull);
    expect(entityOf('batch', null, r, const []), isNull);
    expect(entityOf('batch', ['ESP'], r, const [])?.toJson(), {'species': 'esp', 'from': 'speculation'});
  });

  test('subject param_version: unchanged for a farm entity, no entity, a fallback pack already in the stack', () {
    const base = EntityDecl(species: 'e', pack: 'filiere.b@1.0.0', source: 'declaree', from: 'base');
    expect(subjectParamVersion('g@1+filiere.b@1.0.0', base), 'g@1+filiere.b@1.0.0');
    expect(subjectParamVersion('', base), 'filiere.b@1.0.0');
    expect(subjectParamVersion('g@1', null), 'g@1');
    expect(subjectParamVersion('g@1', base.withFrom('ferme')), 'g@1');
    expect(subjectParamVersion('g@1', const EntityDecl(species: 'e', from: 'base')), 'g@1');
  });

  test('effectiveAvailable: a manifest listing a code twice keeps the first entry', () {
    final eff = effectiveAvailable([_pack('filiere.a')], [(pack: 'filiere.a', version: '1.0.0'), (pack: 'filiere.a', version: '2.0.0')]);
    expect([for (final p in eff.available) p.label], ['filiere.a@1.0.0']);
    expect(eff.pending, isEmpty);
  });
}
