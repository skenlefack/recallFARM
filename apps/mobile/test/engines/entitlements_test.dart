// packages/params/vectors/entitlements.json (version 2), groups `state` and `per_farm`: ADR-018 annexes A and C
// (D-11, EF-ABO-02, RG-ABO-01, RG-PAR-02). The TypeScript twin (apps/api/src/params/engine/entitlements.engines.spec.ts)
// reads the same file: a divergence fails one of them. `trial_window` is server only (ADR-018, Q-PAR-SPEC-04): the
// phone receives expires_at and last_day computed by the server.
// Group « branches » mirrors apps/api/src/params/engine/entitlements.branches.spec.ts case by case.
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/params/entitlement_engine.dart';

import 'vectors.dart';

void main() {
  final v = loadJson('vectors/entitlements.json');
  List<Map<String, dynamic>> cases(String g) => (v[g] as List).cast<Map<String, dynamic>>();

  test('every group of the vector is known (version 2); trial_window is server only', () {
    expect(v['version'], 2);
    expect(v.keys.toSet(), {'version', 'note', 'state', 'per_farm', 'trial_window'});
    expect([cases('state').length, cases('per_farm').length], [29, 10]);
  });

  group('state (annexe A)', () {
    for (final c in cases('state')) {
      test(c['name'] as String, () {
        expect(entitlementState(now: c['now'] as String, grants: c['grants'] as List).toJson(), c['expected']);
      });
    }
  });

  group('per_farm (annexe C)', () {
    for (final c in cases('per_farm')) {
      test(c['name'] as String, () {
        final out = writeDecisions(
          now: c['now'] as String,
          grants: c['grants'] as List,
          account: c['account'] as List,
          farms: [for (final f in c['farms'] as List) FarmGrants.fromJson(f as Map)],
          targets: [for (final t in c['targets'] as List) WriteTarget.fromJson(t as Map)],
          allowedActions: (c['allowed_actions'] as List).cast<String>(),
        );
        // Compared field by field: the engine also returns the full state of the scope (`state`), not in the vector.
        expect([for (final d in out) d.toJson()..remove('state')], c['expected']);
      });
    }
  });

  group('branches (mirror of entitlements.branches.spec.ts)', () {
    const now = '2026-12-20T12:00:00Z';
    Map<String, Object?> paid([Map<String, Object?> over = const {}]) =>
        {'kind': 'paye', 'plan': 'p1', 'rank': 1, 'state': 'en_cours', 'expires_at': '2027-01-01T00:00:00Z', 'grace_until': null, ...over};
    Map<String, Object?> trial([Map<String, Object?> over = const {}]) =>
        {'kind': 'essai', 'plan': 'p1', 'rank': 1, 'state': 'en_cours', 'expires_at': '2026-12-22T00:00:00Z', 'grace_until': null, ...over};
    int utc(int y, int m, int d, [int h = 0, int mi = 0, int s = 0, int ms = 0]) =>
        DateTime.utc(y, m, d, h, mi, s, ms).millisecondsSinceEpoch;

    final readable = <String, int>{
      '2026-12-20T23:00:00Z': utc(2026, 12, 20, 23),
      '2026-12-20T23:00Z': utc(2026, 12, 20, 23),
      '2026-12-20T23:00:00.5Z': utc(2026, 12, 20, 23, 0, 0, 500),
      '2026-12-20T23:00:00.123456789Z': utc(2026, 12, 20, 23, 0, 0, 123),
      '2026-12-21T00:30:00+01:30': utc(2026, 12, 20, 23),
      '2026-12-20T20:00:00-03:00': utc(2026, 12, 20, 23),
      '2024-02-29T00:00:00Z': utc(2024, 2, 29),
      '2000-02-29T00:00:00Z': utc(2000, 2, 29),
      '2026-04-30T00:00:00Z': utc(2026, 4, 30),
      '0001-01-01T00:00:00Z': -62135596800000,
      '9999-12-31T23:59:59.999Z': 253402300799999,
    };
    readable.forEach((s, ms) => test('parseInstant reads $s', () => expect(parseInstant(s), ms)));

    for (final s in <Object?>[
      null,
      42,
      '2026-12-20T23:00:00',
      '2026-12-20 23:00:00Z',
      '2026-12-20t23:00:00z',
      '2026-00-10T00:00:00Z',
      '2026-13-10T00:00:00Z',
      '2026-12-00T00:00:00Z',
      '2026-04-31T00:00:00Z',
      '2026-02-29T00:00:00Z',
      '1900-02-29T00:00:00Z',
      '2026-12-20T24:00:00Z',
      '2026-12-20T23:60:00Z',
      '2026-12-20T23:59:60Z',
      '2026-12-20T23:00:00+24:00',
      '2026-12-20T23:00:00+01:60',
      '0000-06-01T00:00:00Z',
      '0001-01-01T00:00:00+00:01',
      '9999-12-31T23:59:59.999-00:01',
      '2026-12-20T23:00:00.Z',
      '+002026-12-20T23:00:00Z',
    ]) {
      test('parseInstant refuses $s', () => expect(parseInstant(s), isNull));
    }

    test('accepts a DateTime for now', () {
      expect(entitlementState(now: DateTime.parse(now), grants: [paid()]).status, 'actif');
    });

    test('throws on an unreadable now (caller error)', () {
      expect(() => entitlementState(now: 'demain', grants: const []), throwsArgumentError);
      expect(() => entitlementState(now: 42, grants: const []), throwsArgumentError);
    });

    test('ignores malformed grants (never a right), keeping the indices of the others', () {
      final bad = <Object?>[
        null,
        'paye',
        paid({'kind': 'cadeau'}),
        paid({'rank': 1.5}),
        paid({'rank': '1'}),
        paid({'plan': null}),
      ];
      expect(entitlementState(now: now, grants: bad).toJson(), {
        'status': 'lecture_seule',
        'plan': null,
        'read_only': true,
        'read_only_reason': 'aucun_droit',
        'ends_at': null,
        'read_only_since': null,
        'grant': null,
      });
      final st = entitlementState(now: now, grants: [...bad, trial()]);
      expect([st.status, st.grant], ['essai', 6]);
    });

    test('an integral rank written 1.0 is read as 1 (JSON parity with Number.isInteger)', () {
      expect(entitlementState(now: now, grants: [paid({'rank': 1.0})]).status, 'actif');
    });

    test('a grant without expires_at nor grace_until fields is a paid right without end', () {
      final st = entitlementState(now: now, grants: [
        {'kind': 'paye', 'plan': 'p1', 'rank': 1, 'state': 'en_cours'}
      ]);
      expect([st.status, st.endsAt], ['actif', null]);
    });

    test('A3: two paid rights without end of the same rank: the first index', () {
      expect(entitlementState(now: now, grants: [paid({'expires_at': null}), paid({'expires_at': null})]).grant, 0);
    });

    test('A3: a right without end wins over a dated one whatever the order', () {
      expect(entitlementState(now: now, grants: [paid({'expires_at': null}), paid()]).grant, 0);
      expect(entitlementState(now: now, grants: [paid(), paid({'expires_at': null})]).grant, 1);
    });

    test('A3: the winner does not depend on the order of the grants (paid before trial, active before grace)', () {
      final live = [
        trial(),
        paid({'expires_at': '2026-12-18T00:00:00Z', 'grace_until': '2026-12-30T00:00:00Z'}),
        paid({'expires_at': '2026-12-21T00:00:00Z'}),
      ];
      for (final order in const [
        [0, 1, 2],
        [0, 2, 1],
        [1, 0, 2],
        [1, 2, 0],
        [2, 0, 1],
        [2, 1, 0],
      ]) {
        final st = entitlementState(now: now, grants: [for (final i in order) live[i]]);
        expect([order, st.status, st.endsAt], [order, 'actif', '2026-12-21T00:00:00.000Z']);
      }
      expect(entitlementState(now: now, grants: [live[1], live[0]]).status, 'grace');
      expect(entitlementState(now: now, grants: [live[0], live[1]]).status, 'grace');
    });

    test('A4: two unknown ends: the higher rank, then the first index', () {
      final a = paid({'state': 'cloture', 'expires_at': 'x', 'rank': 1});
      final b = paid({'state': 'cloture', 'expires_at': 'y', 'rank': 2});
      final st = entitlementState(now: now, grants: [a, b]);
      expect([st.grant, st.readOnlySince], [1, null]);
      expect(entitlementState(now: now, grants: [a, a]).grant, 0);
    });

    test('A4: a known end wins over an unknown one whatever the order', () {
      final unknown = trial({'expires_at': null});
      final known = paid({'expires_at': '2026-12-01T00:00:00Z'});
      expect(entitlementState(now: now, grants: [unknown, known]).grant, 1);
      expect(entitlementState(now: now, grants: [known, unknown]).grant, 0);
    });

    test('A4: read_only_since is the end when it is exactly now', () {
      expect(entitlementState(now: '2027-01-01T00:00:00Z', grants: [paid()]).readOnlySince, '2027-01-01T00:00:00.000Z');
    });

    final grants = [trial(), paid({'expires_at': '2026-12-01T00:00:00Z'})];

    test('writeDecisions ignores indices outside the reserve (negative, too large, not an integer)', () {
      final out = writeDecisions(
        now: now,
        grants: grants,
        account: const [-1, 2, 0.5],
        farms: const [FarmGrants('f', [7, 1])],
        targets: const [WriteTarget(null, owned: true, action: 'ecriture'), WriteTarget('f', owned: true, action: 'ecriture')],
        allowedActions: const ['rappel_fait'],
      );
      expect([for (final d in out) [d.scope, d.status, d.state?.readOnlyReason, d.state?.grant, d.allowed]], [
        ['compte', 'lecture_seule', 'aucun_droit', null, false],
        ['ferme', 'lecture_seule', 'abonnement_termine', 1, false],
      ]);
    });

    test('the state of a farm points into the reserve; a farm listed twice keeps its first entry; repeated targets agree', () {
      final out = writeDecisions(
        now: now,
        grants: grants,
        account: const [1],
        farms: const [FarmGrants('f', [1, 0]), FarmGrants('f', [1])],
        targets: const [
          WriteTarget('f', owned: false, action: 'ecriture'),
          WriteTarget('f', owned: false, action: 'rappel_fait'),
          WriteTarget(null, owned: false, action: 'ecriture'),
          WriteTarget('autre', owned: true, action: 'rappel_fait'),
        ],
        allowedActions: const ['rappel_fait'],
      );
      expect([for (final d in out) [d.scope, d.status, d.state?.grant, d.allowed]], [
        ['ferme', 'essai', 0, true],
        ['ferme', 'essai', 0, true],
        ['compte', 'lecture_seule', 1, false],
        ['compte', 'lecture_seule', 1, true],
      ]);
      expect(identical(out[0].state, out[1].state), isTrue);
      expect(identical(out[2].state, out[3].state), isTrue);
    });

    test('a farm pointing at a malformed grant ignores it and keeps the reserve index of the others', () {
      final out = writeDecisions(
        now: now,
        grants: [trial(), const {'kind': 'cadeau'}],
        account: const [],
        farms: const [FarmGrants('f', [1, 0])],
        targets: const [WriteTarget('f', owned: true, action: 'ecriture')],
        allowedActions: const ['rappel_fait'],
      );
      expect([out.single.status, out.single.state?.grant], ['essai', 0]);
    });

    test('a server-decided target carries no state', () {
      final out = writeDecisions(
        now: now,
        grants: grants,
        account: const [],
        farms: const [],
        targets: const [WriteTarget('x', owned: false, action: 'ecriture')],
        allowedActions: const ['rappel_fait'],
      );
      expect(out.single.state, isNull);
    });

    test('JSON readers: missing or mistyped fields are read conservatively', () {
      expect(WriteTarget.fromJson(const {}).toString(), 'WriteTarget(null, owned: false, action: )');
      expect(WriteTarget.fromJson(const {'farm_id': 3, 'owned': 'yes', 'action': 'rappel_fait'}).toString(),
          'WriteTarget(null, owned: false, action: rappel_fait)');
      expect(FarmGrants.fromJson(const {'farm_id': 'f'}).grants, isEmpty);
      // A farm_id that is not a string is absent (null), never '' (revue M-1): the farm is then ignored.
      expect(FarmGrants.fromJson(const {'farm_id': 7, 'grants': 'x'}).farmId, isNull);
      expect(WriteTarget.fromJson(const {'farm_id': 'f', 'owned': true, 'action': 5}).action, '');
    });

    // Inputs read from JSON (token, queue) are normalised the same way as the TypeScript twin (RG-PAR-02, revue M-1):
    // farm_id not a string -> null, owned only when exactly true, action not a string -> '' (never converted), a farm
    // whose farm_id is not a string is ignored, farm grants not an array -> []. Proposed as per_farm vectors
    // (docs/plan/requests.md, Q-ESSAI-MP-01). The TypeScript case also has a null farm entry, impossible here (typed list).
    test('normalises targets: no farm_id or a non-string one is the account; owned must be exactly true; a non-string action is none', () {
      final out = writeDecisions(
        now: now,
        grants: grants,
        account: const [1],
        farms: const [],
        targets: [
          for (final t in const <Map<String, Object?>>[
            {'owned': false, 'action': 'ecriture'},
            {'farm_id': 7, 'owned': false, 'action': 'ecriture'},
            {'farm_id': 'x', 'owned': 'yes', 'action': 'ecriture'},
            {'farm_id': 'x', 'owned': 1, 'action': 'ecriture'},
            {'farm_id': null, 'owned': true, 'action': 5},
            {'farm_id': null, 'owned': true, 'action': 'rappel_fait'},
          ])
            WriteTarget.fromJson(t),
        ],
        allowedActions: const ['rappel_fait', '5'],
      );
      expect([for (final d in out) [d.scope, d.readOnly, d.allowed]], [
        ['compte', true, false],
        ['compte', true, false],
        ['serveur', false, true],
        ['serveur', false, true],
        ['compte', true, false],
        ['compte', true, true],
      ]);
    });

    test('normalises farms: a farm whose farm_id is not a string is ignored; grants not an array are none', () {
      final out = writeDecisions(
        now: now,
        grants: grants,
        account: const [0],
        farms: [
          for (final f in const <Map<String, Object?>>[
            {'farm_id': 7, 'grants': [0]},
            {'grants': [0]},
            {'farm_id': 'f', 'grants': 'x'},
            {'farm_id': 'g'},
          ])
            FarmGrants.fromJson(f),
        ],
        targets: const [
          WriteTarget('', owned: false, action: 'ecriture'),
          WriteTarget('f', owned: false, action: 'ecriture'),
          WriteTarget('g', owned: false, action: 'ecriture'),
        ],
        allowedActions: const ['rappel_fait'],
      );
      expect([for (final d in out) [d.scope, d.status, d.state?.readOnlyReason, d.allowed]], [
        ['serveur', null, null, true],
        ['ferme', 'lecture_seule', 'aucun_droit', false],
        ['ferme', 'lecture_seule', 'aucun_droit', false],
      ]);
    });
  });

  // Budget (packages/params/ENGINES.md §8.4): a token at the limits of the contract (inscription-essai 0.2.1:
  // 50 grants, 20 account indices, 500 farms of 3 indices) and 10 000 targets in one call (10 000 decisions).
  // Times printed for the report; the bound asserted here is loose (machines vary), the measure is in ENGINES.md §8.4.
  test('budget: 10 000 decisions on a token at the contract limits, timed', () {
    final grants = <Map<String, Object?>>[
      for (var i = 0; i < 50; i++)
        i.isEven
            ? {'kind': 'essai', 'plan': 'p1', 'rank': 1, 'state': 'en_cours', 'expires_at': '2026-12-${10 + i % 15}T23:00:00Z', 'grace_until': null}
            : {'kind': 'paye', 'plan': 'p2', 'rank': 2, 'state': 'en_cours', 'expires_at': '2026-12-${10 + i % 15}T00:00:00Z', 'grace_until': '2026-12-${12 + i % 15}T00:00:00+01:00'},
    ];
    final farms = [for (var i = 0; i < 500; i++) FarmGrants('f$i', [i % 50, (i * 7) % 50, (i * 13) % 50])];
    final account = [for (var i = 0; i < 20; i++) i];
    final targets = [for (var i = 0; i < 10000; i++) WriteTarget('f${i % 520}', owned: i.isEven, action: i % 3 == 0 ? 'rappel_fait' : 'ecriture')];
    List<WriteDecision> run() => writeDecisions(
        now: '2026-12-20T12:00:00Z', grants: grants, account: account, farms: farms, targets: targets, allowedActions: const ['rappel_fait']);
    final cold = Stopwatch()..start();
    run();
    final coldMs = cold.elapsedMicroseconds / 1000;
    for (var i = 0; i < 5; i++) {
      run(); // warm-up (JIT)
    }
    final sw = Stopwatch()..start();
    const rounds = 20;
    for (var i = 0; i < rounds; i++) {
      expect(run().length, 10000);
    }
    final perCall = sw.elapsedMicroseconds / rounds / 1000;
    // ignore: avoid_print
    print('entitlement budget: writeDecisions(50 grants, 500 farms, 10000 targets) '
        'first call ${coldMs.toStringAsFixed(2)} ms, warm ${perCall.toStringAsFixed(2)} ms');
    expect(perCall, lessThan(100));
  });
}
