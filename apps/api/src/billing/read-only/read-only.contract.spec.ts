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
import { ALLOWED_WRITES, CONDITIONAL_EXEMPTIONS, isExempt, normalisePath, OUT_OF_POLICY_PREFIXES, SERVICE_LEVEL, WRITE_METHODS } from './read-only.constants';
import { ReadOnlyGuard } from './read-only.guard';
import { ReadOnlyPolicy } from './read-only.policy';

interface Op {
  security?: unknown[];
}
const openapi: { paths: Record<string, Record<string, Op>> } = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'openapi.json'), 'utf8'));
interface Rule {
  method: string;
  path: string;
  fields?: readonly string[];
}
const fragment: { 'x-read-only-policy': { conditional_exemptions: Rule[]; allowed_writes: Rule[]; public_writes: Rule[]; out_of_policy: Array<{ prefix: string }>; allowed_actions: Array<{ action: string }>; write_inventory: { refused: string[] } } } = JSON.parse(
  readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'docs', 'contracts', 'inscription-essai.openapi.json'), 'utf8'),
);
const policy = fragment['x-read-only-policy'];
/** inscription-essai 0.5.5 `write_inventory.fragments`: contract fragments whose writes are classified before they are implemented. */
const fragmentFiles: string[] = (policy.write_inventory as { fragments?: string[] }).fragments ?? [];

const writesOf = (doc: { paths: Record<string, Record<string, Op>> }) =>
  Object.entries(doc.paths).flatMap(([path, ops]) =>
    Object.entries(ops)
      .filter(([m]) => WRITE_METHODS.includes(m.toUpperCase()))
      .map(([m, op]) => ({ method: m.toUpperCase(), path, public: !op.security || op.security.length === 0 })),
  );
const own = writesOf(openapi);
const ownKeys = new Set(own.map((w) => `${w.method} ${normalisePath(w.path)}`));
/** Writes of openapi.json, plus those of the listed fragments not implemented yet (a route refused must exist in one of them). */
const writes = [
  ...own,
  ...fragmentFiles.flatMap((f) =>
    writesOf(JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', '..', f), 'utf8'))).filter((w) => !ownKeys.has(`${w.method} ${normalisePath(w.path)}`)),
  ),
];
const key = (m: string, p: string) => `${m.toUpperCase()} ${normalisePath(p)}`;
const keyOf = (r: Rule) => `${key(r.method, r.path)}${r.fields ? ` [${r.fields.join(',')}]` : ''}`;

/**
 * The routes of the contract that openapi.json does not carry yet (other agents add them); the test fails when one arrives, so the list never rots.
 * Still to deliver: me/email (BE-01). Arrived (removed from the list): register, email/verify,
 * email/resend (BE-MDP-07, feat/P1.4-v2-elevage), me/trial (BE-09, feat/P1.4-v2-branchement), me/purge-notice/seen (BB-04 c, feat/P1.4-v3-economie).
 */
const NOT_YET_IN_OPENAPI = new Set(['POST /v1/me/email']);

/** The single category of the contract (write_inventory) of a write of openapi.json. */
function categoryOf(method: string, path: string): 'allowed' | 'public' | 'out_of_policy' | 'refused' | 'unclassified' {
  const k = key(method, path);
  if (policy.allowed_writes.some((r) => key(r.method, r.path) === k)) return 'allowed';
  if (policy.public_writes.some((r) => key(r.method, r.path) === k)) return 'public';
  if (policy.out_of_policy.some((p) => path.startsWith(p.prefix))) return 'out_of_policy';
  if (policy.write_inventory.refused.some((r) => { const [m, ...rest] = r.split(' '); return key(m, rest.join(' ')) === k; })) return 'refused';
  return 'unclassified';
}

afterEach(() => {
  delete process.env.TRIAL_ENFORCEMENT;
  reloadConfig();
});

describe('the code lists and the contract x-read-only-policy (write_inventory)', () => {
  it('every write of openapi.json is in exactly one category of the contract; a new route unclassified fails here and names itself', () => {
    for (const w of writes) {
      const k = key(w.method, w.path);
      const cats = [
        policy.allowed_writes.some((r) => key(r.method, r.path) === k),
        policy.public_writes.some((r) => key(r.method, r.path) === k),
        policy.out_of_policy.some((p) => w.path.startsWith(p.prefix)),
        policy.write_inventory.refused.some((r) => { const [m, ...rest] = r.split(' '); return key(m, rest.join(' ')) === k; }),
      ].filter(Boolean).length;
      expect([k, cats]).toEqual([k, 1]);
    }
  });

  it('the refused list of the contract is exactly the authenticated writes of openapi.json outside the other categories', () => {
    const computed = writes.filter((w) => categoryOf(w.method, w.path) === 'refused').map((w) => key(w.method, w.path)).sort();
    const listed = policy.write_inventory.refused.map((r) => { const [m, ...rest] = r.split(' '); return key(m, rest.join(' ')); }).sort();
    expect(computed).toEqual(listed);
  });

  it('the exceptions of the code equal the allowed writes of the contract (method, path, body fields), both ways', () => {
    expect(ALLOWED_WRITES.map((r) => keyOf(r)).sort()).toEqual(policy.allowed_writes.map((r) => keyOf(r)).sort());
  });

  it('every allowed write exists in openapi.json, or is a route another task has yet to add (explicit list)', () => {
    const inOpenapi = new Set(writes.map((w) => key(w.method, w.path)));
    for (const r of ALLOWED_WRITES) {
      const k = key(r.method, r.path);
      expect([k, inOpenapi.has(k) || NOT_YET_IN_OPENAPI.has(k)]).toEqual([k, true]);
    }
    for (const k of NOT_YET_IN_OPENAPI) expect([k, inOpenapi.has(k)]).toEqual([k, false]);
  });

  it('BB-07-bis: the conditional exemptions of the code are those of the contract (closed list: the replay of an import commit), and never an unconditional exception', () => {
    expect(CONDITIONAL_EXEMPTIONS.map((e) => key(e.method, e.path))).toEqual(policy.conditional_exemptions.map((e) => key(e.method, e.path)));
    for (const e of CONDITIONAL_EXEMPTIONS) expect(ALLOWED_WRITES.some((w) => w.method === e.method && w.path === e.path)).toBe(false);
    expect(isExempt('POST', '/v1/imports/{id}/cancel', {})).toBe(true);
    expect(isExempt('POST', '/v1/imports/{id}/commit', { status: 'importe' })).toBe(false);
  });

  it('the prefixes out of policy, the service-level route and the permitted actions are those of the contract', () => {
    expect([...OUT_OF_POLICY_PREFIXES]).toEqual(policy.out_of_policy.map((p) => p.prefix));
    // service-level routes are in the refused list of the contract (they are decided per change by their service, never as a whole)
    for (const r of SERVICE_LEVEL) expect(policy.write_inventory.refused).toContain(`${r.method} ${r.path}`);
    expect(policy.allowed_actions.map((a) => a.action)).toEqual([...READ_ONLY_ACTIONS]);
  });

  it('PATCH /v1/me is exempt for language, name and analytics_opt_out (BB-07) only: any other field (country, default_currency), or an extra one, leaves the exception', () => {
    expect(isExempt('PATCH', '/v1/me', { language: 'en' })).toBe(true);
    expect(isExempt('PATCH', '/v1/me', { analytics_opt_out: true })).toBe(true);
    expect(isExempt('PATCH', '/v1/me', { analytics_opt_out: false, language: 'fr' })).toBe(true);
    expect(isExempt('PATCH', '/v1/me', { analytics_opt_out: true, country: 'SN' })).toBe(false);
    expect(isExempt('PATCH', '/v1/me', { name: 'A', language: 'fr' })).toBe(true);
    expect(isExempt('PATCH', '/v1/me', {})).toBe(true);
    expect(isExempt('PATCH', '/v1/me', { country: 'SN' })).toBe(false);
    expect(isExempt('PATCH', '/v1/me', { default_currency: 'XOF' })).toBe(false);
    expect(isExempt('PATCH', '/v1/me', { language: 'en', country: 'SN' })).toBe(false);
    expect(isExempt('PATCH', '/v1/me', 'texte')).toBe(true);
    expect(isExempt('PATCH', '/v1/me', [1])).toBe(true);
    expect(isExempt('PATCH', '/v1/me', undefined)).toBe(true);
    // a rule without fields ignores the body
    expect(isExempt('POST', '/v1/alerts/:id/ack', { anything: 1 })).toBe(true);
    expect(isExempt('POST', '/v1/alerts/{id}/resolve')).toBe(true);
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
    const exempt = isExempt(method, path, {});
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
