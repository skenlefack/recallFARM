/**
 * BB-02 (ADR-018, D-11 points 4 and 6): EVERY write of apps/api/openapi.json is enumerated against the contract x-read-only-policy and run through the
 * REAL ReadOnlyGuard: refused by default (403 PLAN_REQUIRED, details.rule SUB-READ-ONLY) unless it is an authenticated write of the closed exception list,
 * a route of the prefixes out of policy, a service-level route or a public route. Also: the code's lists equal the contract's.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { IS_PUBLIC } from '../../common/auth';
import { reloadConfig } from '../../config';
import { READ_ONLY_ACTIONS } from '../../params/engine/entitlements';
import { ALLOWED_WRITES, isExempt, normalisePath, OUT_OF_POLICY_PREFIXES, SERVICE_LEVEL, WRITE_METHODS } from './read-only.constants';
import { ReadOnlyGuard } from './read-only.guard';
import { ReadOnlyPolicy } from './read-only.policy';

interface Op {
  security?: unknown[];
}
const openapi: { paths: Record<string, Record<string, Op>> } = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'openapi.json'), 'utf8'));
const fragment: { 'x-read-only-policy': { allowed_writes: Array<{ method: string; path: string }>; out_of_policy: Array<{ prefix: string }>; allowed_actions: Array<{ action: string }> } } = JSON.parse(
  readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'docs', 'contracts', 'inscription-essai.openapi.json'), 'utf8'),
);
const policy = fragment['x-read-only-policy'];

const writes = Object.entries(openapi.paths).flatMap(([path, ops]) =>
  Object.entries(ops)
    .filter(([m]) => WRITE_METHODS.includes(m.toUpperCase()))
    .map(([m, op]) => ({ method: m.toUpperCase(), path, public: !op.security || op.security.length === 0 })),
);
const key = (m: string, p: string) => `${m.toUpperCase()} ${normalisePath(p)}`;

/**
 * Entries of the contract in force on this branch (0.2.1) replaced by 0.4.0 (password sign-up): the sign-up routes of 0.2.1 are not in the code list,
 * and the routes of 0.4.0 that openapi.json does not carry yet (BE-01, BE-02, IN: other agents) are listed so that a typo cannot hide.
 */
const SUPERSEDED_BY_0_4_0 = new Set(['POST /v1/auth/signup', 'POST /v1/auth/signup/{}/verify-email', 'POST /v1/auth/signup/{}/verify', 'POST /v1/auth/signup/{}/resend']);
const NOT_YET_IN_OPENAPI = new Set(['POST /v1/auth/register', 'POST /v1/auth/email/verify', 'POST /v1/auth/email/resend', 'POST /v1/me/email', 'POST /v1/me/trial']);

afterEach(() => {
  delete process.env.TRIAL_ENFORCEMENT;
  reloadConfig();
});

describe('the code lists and the contract x-read-only-policy', () => {
  it('every allowed write of the contract is in the code (but the superseded sign-up routes), and nothing else of the contract is missing', () => {
    const code = new Set(ALLOWED_WRITES.map((r) => key(r.method, r.path)));
    for (const w of policy.allowed_writes) {
      const k = key(w.method, w.path);
      expect(code.has(k) || SUPERSEDED_BY_0_4_0.has(k)).toBe(true);
    }
  });

  it('every allowed write of the code exists in openapi.json, or is a route another task has yet to add (explicit list)', () => {
    const inOpenapi = new Set(writes.map((w) => key(w.method, w.path)));
    for (const r of ALLOWED_WRITES) {
      const k = key(r.method, r.path);
      expect([k, inOpenapi.has(k) || NOT_YET_IN_OPENAPI.has(k)]).toEqual([k, true]);
    }
    // and the explicit list does not rot: a route that arrived in openapi.json leaves it
    for (const k of NOT_YET_IN_OPENAPI) expect([k, inOpenapi.has(k)]).toEqual([k, false]);
  });

  it('the prefixes out of policy, the service-level route and the permitted actions are those of the contract', () => {
    expect([...OUT_OF_POLICY_PREFIXES]).toEqual(policy.out_of_policy.map((p) => p.prefix));
    expect(SERVICE_LEVEL.map((r) => key(r.method, r.path))).toEqual(['POST /v1/sync/push']);
    expect(policy.allowed_actions.map((a) => a.action)).toEqual([...READ_ONLY_ACTIONS]);
  });

  it('openapi.json carries writes of every kind (the enumeration below is not empty)', () => {
    expect(writes.length).toBeGreaterThan(80);
    expect(writes.some((w) => w.public)).toBe(true);
  });
});

describe('every write of openapi.json through the guard, enforcement ON, account with no right (read-only everywhere)', () => {
  const readOnlyPolicy = (): ReadOnlyPolicy => {
    const p = new ReadOnlyPolicy({ enforced: true, writeVerdict: async () => ({ scope: 'compte', allowed: false, sync_drain_hours: 72, allowed_actions: [], state: { status: 'lecture_seule', plan: null, read_only: true, read_only_reason: 'aucun_droit', ends_at: null, read_only_since: null, grant: null } }) } as never);
    return p;
  };
  const guard = () => new ReadOnlyGuard(new Reflector(), readOnlyPolicy(), { resolve: async () => ({ user_id: 'u1', country: 'CM' }) } as never);
  const ctx = (method: string, path: string, isPublic: boolean): ExecutionContext => {
    const handler = () => undefined;
    Reflect.defineMetadata(IS_PUBLIC, isPublic, handler);
    const req = { method, route: { path: path.replace(/\{([^}]+)\}/g, ':$1') }, path, params: {}, body: {}, query: {}, headers: {}, user: isPublic ? undefined : { id: 'u1' } };
    return { getHandler: () => handler, getClass: () => class {}, switchToHttp: () => ({ getRequest: () => req }) } as unknown as ExecutionContext;
  };

  it.each(writes.map((w) => [w.method, w.path, w.public] as const))('%s %s (public: %s)', async (method, path, isPublic) => {
    const exempt = isExempt(method, path);
    const g = guard();
    process.env.TRIAL_ENFORCEMENT = 'on';
    reloadConfig();
    if (isPublic || exempt) {
      await expect(g.canActivate(ctx(method, path, isPublic))).resolves.toBe(true);
      return;
    }
    await expect(g.canActivate(ctx(method, path, isPublic))).rejects.toMatchObject({ response: { error: { code: 'PLAN_REQUIRED', details: { rule: 'SUB-READ-ONLY', reason: 'aucun_droit', scope: 'compte' } } } });
  });

  it('a read is never refused, whatever the rights', async () => {
    process.env.TRIAL_ENFORCEMENT = 'on';
    reloadConfig();
    for (const m of ['GET', 'HEAD', 'OPTIONS']) await expect(guard().canActivate(ctx(m, '/v1/farms', false))).resolves.toBe(true);
  });

  it('enforcement OFF: nothing is refused and nothing is read (the verdict is never asked)', async () => {
    const writeVerdict = jest.fn();
    const resolve = jest.fn();
    const g = new ReadOnlyGuard(new Reflector(), new ReadOnlyPolicy({ enforced: false, writeVerdict } as never), { resolve } as never);
    for (const w of writes) await expect(g.canActivate(ctx(w.method, w.path, w.public))).resolves.toBe(true);
    expect(writeVerdict).not.toHaveBeenCalled();
    expect(resolve).not.toHaveBeenCalled();
  });
});
