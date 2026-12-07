/**
 * Entitlement engine: branches the shared vectors do not reach (ADR-018 annexes A to C, RG-PAR-02). The same cases are
 * mirrored in apps/mobile/test/engines/entitlements_test.dart (group « branches ») so that both engines agree outside
 * the vectors too; they are proposed as vectors to the architect (docs/plan/questions.md Q-ESSAI-MP-01).
 * Plan codes are synthetic: the engine knows no plan.
 */
import { entitlementState, parseInstant, trialWindow, writeDecisions, WriteDecisionsInput, WriteTarget } from './entitlements';

const NOW = '2026-12-20T12:00:00Z';
const paid = (over: Record<string, unknown> = {}) => ({ kind: 'paye', plan: 'p1', rank: 1, state: 'en_cours', expires_at: '2027-01-01T00:00:00Z', grace_until: null, ...over });
const trial = (over: Record<string, unknown> = {}) => ({ kind: 'essai', plan: 'p1', rank: 1, state: 'en_cours', expires_at: '2026-12-22T00:00:00Z', grace_until: null, ...over });

describe('parseInstant: strict ISO 8601 with offset', () => {
  it.each([
    ['2026-12-20T23:00:00Z', Date.UTC(2026, 11, 20, 23)],
    ['2026-12-20T23:00Z', Date.UTC(2026, 11, 20, 23)],
    ['2026-12-20T23:00:00.5Z', Date.UTC(2026, 11, 20, 23, 0, 0, 500)],
    ['2026-12-20T23:00:00.123456789Z', Date.UTC(2026, 11, 20, 23, 0, 0, 123)],
    ['2026-12-21T00:30:00+01:30', Date.UTC(2026, 11, 20, 23)],
    ['2026-12-20T20:00:00-03:00', Date.UTC(2026, 11, 20, 23)],
    ['2024-02-29T00:00:00Z', Date.UTC(2024, 1, 29)],
    ['2000-02-29T00:00:00Z', Date.UTC(2000, 1, 29)],
    ['2026-04-30T00:00:00Z', Date.UTC(2026, 3, 30)],
    ['0001-01-01T00:00:00Z', -62135596800000],
    ['9999-12-31T23:59:59.999Z', 253402300799999],
  ])('%s is read', (s, ms) => {
    expect(parseInstant(s)).toBe(ms);
  });

  it.each([
    [null],
    [42],
    ['2026-12-20T23:00:00'],
    ['2026-12-20 23:00:00Z'],
    ['2026-12-20t23:00:00z'],
    ['2026-00-10T00:00:00Z'],
    ['2026-13-10T00:00:00Z'],
    ['2026-12-00T00:00:00Z'],
    ['2026-04-31T00:00:00Z'],
    ['2026-02-29T00:00:00Z'],
    ['1900-02-29T00:00:00Z'],
    ['2026-12-20T24:00:00Z'],
    ['2026-12-20T23:60:00Z'],
    ['2026-12-20T23:59:60Z'],
    ['2026-12-20T23:00:00+24:00'],
    ['2026-12-20T23:00:00+01:60'],
    ['0000-06-01T00:00:00Z'],
    ['0001-01-01T00:00:00+00:01'],
    ['9999-12-31T23:59:59.999-00:01'],
    ['2026-12-20T23:00:00.Z'],
    ['+002026-12-20T23:00:00Z'],
  ])('%p is unreadable', (s) => {
    expect(parseInstant(s)).toBeNull();
  });
});

describe('entitlementState: inputs outside the vectors', () => {
  it('accepts a Date for now', () => {
    expect(entitlementState({ now: new Date(NOW), grants: [paid()] }).status).toBe('actif');
  });

  it('throws on an unreadable now (caller error)', () => {
    expect(() => entitlementState({ now: 'demain', grants: [] })).toThrow(RangeError);
    expect(() => entitlementState({ now: new Date('x'), grants: [] })).toThrow(RangeError);
  });

  it('ignores malformed grants (never a right), keeping the indices of the others', () => {
    const bad = [null, 'paye', { ...paid(), kind: 'cadeau' }, { ...paid(), rank: 1.5 }, { ...paid(), rank: '1' }, { ...paid(), plan: null }];
    expect(entitlementState({ now: NOW, grants: bad })).toEqual({
      status: 'lecture_seule', plan: null, read_only: true, read_only_reason: 'aucun_droit', ends_at: null, read_only_since: null, grant: null,
    });
    expect(entitlementState({ now: NOW, grants: [...bad, trial()] })).toMatchObject({ status: 'essai', grant: 6 });
  });

  it('a grant without expires_at nor grace_until fields is a paid right without end', () => {
    expect(entitlementState({ now: NOW, grants: [{ kind: 'paye', plan: 'p1', rank: 1, state: 'en_cours' }] })).toMatchObject({ status: 'actif', ends_at: null });
  });

  it('A3: two paid rights without end of the same rank: the first index', () => {
    expect(entitlementState({ now: NOW, grants: [paid({ expires_at: null }), paid({ expires_at: null })] }).grant).toBe(0);
  });

  it('A3: a right without end wins over a dated one whatever the order', () => {
    expect(entitlementState({ now: NOW, grants: [paid({ expires_at: null }), paid()] }).grant).toBe(0);
    expect(entitlementState({ now: NOW, grants: [paid(), paid({ expires_at: null })] }).grant).toBe(1);
  });

  it('A3: the winner does not depend on the order of the grants (paid before trial, active before grace)', () => {
    const live = [trial(), paid({ expires_at: '2026-12-18T00:00:00Z', grace_until: '2026-12-30T00:00:00Z' }), paid({ expires_at: '2026-12-21T00:00:00Z' })];
    for (const order of [[0, 1, 2], [0, 2, 1], [1, 0, 2], [1, 2, 0], [2, 0, 1], [2, 1, 0]]) {
      const st = entitlementState({ now: NOW, grants: order.map((i) => live[i]) });
      expect([order, st.status, st.ends_at]).toEqual([order, 'actif', '2026-12-21T00:00:00.000Z']);
    }
    expect(entitlementState({ now: NOW, grants: [live[1], live[0]] }).status).toBe('grace');
    expect(entitlementState({ now: NOW, grants: [live[0], live[1]] }).status).toBe('grace');
  });

  it('A4: two unknown ends: the higher rank, then the first index', () => {
    const a = paid({ state: 'cloture', expires_at: 'x', rank: 1 });
    const b = paid({ state: 'cloture', expires_at: 'y', rank: 2 });
    expect(entitlementState({ now: NOW, grants: [a, b] })).toMatchObject({ grant: 1, read_only_since: null });
    expect(entitlementState({ now: NOW, grants: [a, a] }).grant).toBe(0);
  });

  it('A4: a known end wins over an unknown one whatever the order', () => {
    const unknown = trial({ expires_at: null });
    const known = paid({ expires_at: '2026-12-01T00:00:00Z' });
    expect(entitlementState({ now: NOW, grants: [unknown, known] }).grant).toBe(1);
    expect(entitlementState({ now: NOW, grants: [known, unknown] }).grant).toBe(0);
  });

  it('A4: read_only_since is the end when it is exactly now', () => {
    expect(entitlementState({ now: '2027-01-01T00:00:00Z', grants: [paid()] }).read_only_since).toBe('2027-01-01T00:00:00.000Z');
  });
});

describe('writeDecisions: inputs outside the vectors', () => {
  const grants = [trial(), paid({ expires_at: '2026-12-01T00:00:00Z' })];
  const base = { now: NOW, grants, allowed_actions: ['rappel_fait'] };

  it('ignores indices outside the reserve (negative, too large, not an integer)', () => {
    const out = writeDecisions({ ...base, account: [-1, 2, 0.5], farms: [{ farm_id: 'f', grants: [7, 1] }], targets: [{ farm_id: null, owned: true, action: 'ecriture' }, { farm_id: 'f', owned: true, action: 'ecriture' }] });
    expect(out.map((d) => [d.scope, d.status, d.state?.read_only_reason, d.state?.grant, d.allowed])).toEqual([
      ['compte', 'lecture_seule', 'aucun_droit', null, false],
      ['ferme', 'lecture_seule', 'abonnement_termine', 1, false],
    ]);
  });

  it('the state of a farm points into the reserve; a farm listed twice keeps its first entry; repeated targets agree', () => {
    const out = writeDecisions({
      ...base,
      account: [1],
      farms: [{ farm_id: 'f', grants: [1, 0] }, { farm_id: 'f', grants: [1] }],
      targets: [
        { farm_id: 'f', owned: false, action: 'ecriture' },
        { farm_id: 'f', owned: false, action: 'rappel_fait' },
        { farm_id: null, owned: false, action: 'ecriture' },
        { farm_id: 'autre', owned: true, action: 'rappel_fait' },
      ],
    });
    expect(out.map((d) => [d.scope, d.status, d.state?.grant, d.allowed])).toEqual([
      ['ferme', 'essai', 0, true],
      ['ferme', 'essai', 0, true],
      ['compte', 'lecture_seule', 1, false],
      ['compte', 'lecture_seule', 1, true],
    ]);
    expect(out[0].state).toBe(out[1].state);
    expect(out[2].state).toBe(out[3].state);
  });

  it('a farm pointing at a malformed grant ignores it and keeps the reserve index of the others', () => {
    const out = writeDecisions({ ...base, grants: [trial(), { kind: 'cadeau' }], account: [], farms: [{ farm_id: 'f', grants: [1, 0] }], targets: [{ farm_id: 'f', owned: true, action: 'ecriture' }] });
    expect([out[0].status, out[0].state?.grant]).toEqual(['essai', 0]);
  });

  it('a server-decided target carries no state', () => {
    expect(writeDecisions({ ...base, account: [], farms: [], targets: [{ farm_id: 'x', owned: false, action: 'ecriture' }] })[0].state).toBeNull();
  });

  // Inputs read from JSON (token, queue) are normalised the same way as the Dart twin (RG-PAR-02, revue M-1):
  // farm_id not a string -> null, owned only when exactly true, action not a string -> '' (never converted), a farm
  // whose farm_id is not a string is ignored, farm grants not an array -> []. Proposed as per_farm vectors
  // (docs/plan/requests.md, Q-ESSAI-MP-01).
  const raw = (t: Record<string, unknown>): WriteTarget => t as unknown as WriteTarget;

  it('normalises targets: no farm_id or a non-string one is the account; owned must be exactly true; a non-string action is none', () => {
    const out = writeDecisions({
      ...base,
      account: [1],
      farms: [],
      targets: [
        raw({ owned: false, action: 'ecriture' }),
        raw({ farm_id: 7, owned: false, action: 'ecriture' }),
        raw({ farm_id: 'x', owned: 'yes', action: 'ecriture' }),
        raw({ farm_id: 'x', owned: 1, action: 'ecriture' }),
        raw({ farm_id: null, owned: true, action: 5 }),
        raw({ farm_id: null, owned: true, action: 'rappel_fait' }),
      ],
      allowed_actions: ['rappel_fait', '5'],
    });
    expect(out.map((d) => [d.scope, d.read_only, d.allowed])).toEqual([
      ['compte', true, false],
      ['compte', true, false],
      ['serveur', false, true],
      ['serveur', false, true],
      ['compte', true, false],
      ['compte', true, true],
    ]);
  });

  it('normalises farms: a farm whose farm_id is not a string is ignored; grants not an array are none', () => {
    const farms = [null, { farm_id: 7, grants: [0] }, { grants: [0] }, { farm_id: 'f', grants: 'x' }, { farm_id: 'g' }] as unknown as WriteDecisionsInput['farms'];
    const out = writeDecisions({
      ...base,
      account: [0],
      farms,
      targets: [
        { farm_id: '', owned: false, action: 'ecriture' },
        { farm_id: 'f', owned: false, action: 'ecriture' },
        { farm_id: 'g', owned: false, action: 'ecriture' },
      ],
    });
    expect(out.map((d) => [d.scope, d.status, d.state?.read_only_reason ?? null, d.allowed])).toEqual([
      ['serveur', null, null, true],
      ['ferme', 'lecture_seule', 'aucun_droit', false],
      ['ferme', 'lecture_seule', 'aucun_droit', false],
    ]);
  });
});

describe('trialWindow: inputs outside the vectors', () => {
  it('an unreadable start is invalid_start', () => {
    expect(trialWindow({ started_at: '2026-12-15', duration_days: 5, timezone: 'UTC' })).toEqual({ error: 'invalid_start' });
  });

  it('an end after 9999-12-31 (unreadable as an instant by the engines) is invalid_start (revue m-1)', () => {
    expect(trialWindow({ started_at: '9999-12-25T10:00:00Z', duration_days: 5, timezone: 'UTC' })).toEqual({ last_day: '9999-12-30', expires_at: '9999-12-31T00:00:00.000Z' });
    expect(trialWindow({ started_at: '9999-12-25T10:00:00Z', duration_days: 6, timezone: 'UTC' })).toEqual({ error: 'invalid_start' });
    expect(trialWindow({ started_at: '9999-12-20T10:00:00Z', duration_days: 30, timezone: 'Africa/Douala' })).toEqual({ error: 'invalid_start' });
    // Local midnight of 10000-01-01 at +14:00 is still 9999-12-31 in UTC: readable, accepted.
    expect(trialWindow({ started_at: '9999-12-24T10:00:00Z', duration_days: 6, timezone: 'Pacific/Kiritimati' })).toEqual({ last_day: '9999-12-31', expires_at: '9999-12-31T10:00:00.000Z' });
  });

  it('a zone written as an offset or in lower case is invalid_timezone (ENGINES.md §6)', () => {
    expect(trialWindow({ started_at: '2026-12-15T10:00:00Z', duration_days: 5, timezone: '+01:00' })).toEqual({ error: 'invalid_timezone' });
    expect(trialWindow({ started_at: '2026-12-15T10:00:00Z', duration_days: 5, timezone: 'africa/douala' })).toEqual({ error: 'invalid_timezone' });
  });

  it('far east and far west zones (offsets +14 and -11)', () => {
    expect(trialWindow({ started_at: '2026-12-15T10:00:00Z', duration_days: 5, timezone: 'Pacific/Kiritimati' })).toEqual({ last_day: '2026-12-21', expires_at: '2026-12-21T10:00:00.000Z' });
    expect(trialWindow({ started_at: '2026-12-15T10:00:00Z', duration_days: 5, timezone: 'Pacific/Pago_Pago' })).toEqual({ last_day: '2026-12-19', expires_at: '2026-12-20T11:00:00.000Z' });
  });
});
