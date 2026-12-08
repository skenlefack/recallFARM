/**
 * packages/params/vectors/entitlements.json (version 2), the three groups: ADR-018 annexes A, B and C (D-11, EF-ABO-02,
 * RG-ABO-01, RG-PAR-02). The Dart twin (apps/mobile/test/engines/entitlements_test.dart) reads the same `state` and
 * `per_farm` groups: a divergence fails one of them. `trial_window` is server only (ADR-018, Q-PAR-SPEC-04).
 * Named *.engines.spec.ts so that the CI `parity` job (--testPathPattern=engines) runs it.
 */
import { entitlementState, EntitlementGrant, trialWindow, writeDecisions, WriteTarget } from './entitlements';
import { loadVectors } from './packs-loader';

const v = loadVectors('entitlements');

describe('vectors/entitlements.json', () => {
  it('reads every group of the file (version 2)', () => {
    expect(v.version).toBe(2);
    expect(Object.keys(v).sort()).toEqual(['note', 'per_farm', 'state', 'trial_window', 'version']);
    expect([v.state.length, v.per_farm.length, v.trial_window.length]).toEqual([29, 10, 12]);
  });

  describe('state (annexe A)', () => {
    for (const c of v.state as Array<{ name: string; now: string; grants: EntitlementGrant[]; expected: Record<string, unknown> }>) {
      it(c.name, () => {
        expect(entitlementState({ now: c.now, grants: c.grants })).toEqual(c.expected);
      });
    }
  });

  describe('per_farm (annexe C)', () => {
    for (const c of v.per_farm as Array<{
      name: string;
      now: string;
      grants: EntitlementGrant[];
      account: number[];
      farms: Array<{ farm_id: string; grants: number[] }>;
      targets: WriteTarget[];
      allowed_actions: string[];
      expected: Array<Record<string, unknown>>;
    }>) {
      it(c.name, () => {
        const out = writeDecisions(c);
        // Compared field by field: the engine also returns the full state of the scope (`state`), not in the vector.
        expect(out.map(({ scope, status, plan, read_only, allowed }) => ({ scope, status, plan, read_only, allowed }))).toEqual(c.expected);
      });
    }
  });

  describe('trial_window (annexe B, server only)', () => {
    for (const c of v.trial_window as Array<{ name: string; input: { started_at: string; duration_days: number; timezone: string }; expected: Record<string, unknown> }>) {
      it(c.name, () => {
        expect(trialWindow(c.input)).toEqual(c.expected);
      });
    }
  });
});
