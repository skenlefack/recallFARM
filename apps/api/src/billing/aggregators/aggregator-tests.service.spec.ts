/**
 * R-01 M1 (I-07): the admin tests of an aggregator, wired. Roles, the append-only record (no id, no created_at supplied; sha256 = the
 * fingerprint of the version), the secrets opened for the generations of the tested version, and the paid test (`paiement_plafonne`) that moves
 * real money: refused in a test run unless the fetch is replaced (a fake aggregator), never sent to a real host.
 */
import { AppError } from '../../common/errors';
import { SecretBoxError } from '../../common/security/secret-box';
import { PaymentAggregator, PaymentAggregatorSecret, PaymentAggregatorTest, PaymentAggregatorVersion } from '../../database/entities';
import type { AuthUser } from '../../common/auth';
import { fixture, nokashClient } from '../../testing/nokash-kit';
import { initiationStep } from '../payment.providers';
import { AggregatorTestService } from './aggregator-tests.service';

const ID = '2f0e4c6a-8b1d-4e3f-9a5c-7b6d8e0f1a2b';
const user = (roles: string[], id = '7d1c2b3a-4e5f-4a6b-8c9d-0e1f2a3b4c5d') => ({ id, platform_roles: roles }) as unknown as AuthUser;
const rule = (e: unknown) => (e as AppError).extra?.details?.rule;

function setup(over: { replayRows?: unknown[]; fetchFaked?: boolean; secretRows?: Array<Partial<PaymentAggregatorSecret>>; openFails?: boolean; generations?: Record<string, number>; state?: string } = {}) {
  const { client } = nokashClient({ replies: [{ status: fixture('01-options-payin').response.http_status, body: fixture('01-options-payin').response.body }] });
  const aggregator = { id: 'a1', code: 'nokash', template_code: 'nokash' } as PaymentAggregator;
  const version = { id: 'v1', version: 1, state: over.state ?? 'brouillon', mode: 'integration', descriptor: {}, params: {} } as unknown as PaymentAggregatorVersion;
  const aggregators = { testTarget: jest.fn(async (code: string, n: number) => {
    if (code !== 'nokash' || n !== 1) throw new Error('404');
    return { aggregator, version, sha256: 'e'.repeat(64), generations: over.generations ?? { api_key: 2 } };
  }) };
  const queries: Array<[string, unknown[]]> = [];
  const rows = [
    { aggregator_id: 'a1', kind: 'connexion', version_id: 'v1', passed: true, sha256: 'e'.repeat(64), ran_at: new Date('2026-12-04T10:00:00Z'), ran_by: 'u', payment_id: null, steps: [], request_id: 't1', id: 'server-id' },
  ] as unknown as PaymentAggregatorTest[];
  const repos = new Map<unknown, { findOne?: jest.Mock; find: jest.Mock }>([
    [PaymentAggregator, { findOne: jest.fn(async ({ where }: { where: { code: string } }) => (where.code === 'nokash' ? aggregator : null)), find: jest.fn() }],
    [PaymentAggregatorSecret, { find: jest.fn(async () => over.secretRows ?? [{ name: 'api_key', generation: 2, kid: 'k1', envelope: 'x' }]) }],
    [PaymentAggregatorTest, { find: jest.fn(async () => rows) }],
    [PaymentAggregatorVersion, { find: jest.fn(async () => [{ id: 'v1', version: 1 }]) }],
  ]);
  const m = { query: jest.fn(async (sql: string, params: unknown[]) => (queries.push([sql, params]), /^INSERT INTO payment_aggregator_tests/.test(sql.trim()) ? [{ ran_at: new Date('2026-12-04T10:00:00Z') }] : [])) };
  const ds = {
    getRepository: (e: unknown) => repos.get(e)!,
    // The replay lookup (SELECT ... WHERE t.id): nothing ran with this id, unless the test says so.
    query: jest.fn(async () => over.replayRows ?? []),
    transaction: jest.fn(async (fn: (x: typeof m) => unknown) => fn(m)),
  };
  const vault = { open: jest.fn(() => { if (over.openFails) throw new SecretBoxError('KEYRING_MISSING', 'trousseau absent'); return 'secret-value-FICTIVE'; }) };
  const registry = { clientForTest: jest.fn(() => client), fetchIsFaked: jest.fn(() => over.fetchFaked ?? true) };
  const svc = new AggregatorTestService(ds as never, aggregators as never, vault as never, registry as never, { hit: async () => ({ count: 1, ttlMs: 60000 }) } as never);
  return { svc, ds, queries, vault, registry, aggregators };
}

describe('AggregatorTestService.run: connexion and solde', () => {
  it('records the report in payment_aggregator_tests WITHOUT id nor created_at, with the fingerprint of the version', async () => {
    const t = setup();
    const r = await t.svc.run(user(['ops']), 'nokash', { id: ID, kind: 'connexion', version: 1, country: 'CM' });
    expect(r).toMatchObject({ kind: 'connexion', version: 1, sha256: 'e'.repeat(64), passed: true, payment_id: null });
    expect(t.queries).toHaveLength(2);
    const [sql, params] = t.queries[0];
    expect(sql).toMatch(/^INSERT INTO payment_aggregator_tests \(request_id, aggregator_id, version_id, kind, passed, sha256, payment_id, steps, ran_by, created_by\)/);
    expect(sql).not.toMatch(/created_at/);
    expect(params.slice(0, 6)).toEqual([ID, 'a1', 'v1', 'connexion', true, 'e'.repeat(64)]);
    // the journal line `test` goes with it, in the same transaction
    expect(t.queries[1][0]).toMatch(/INSERT INTO audit_log[\s\S]*'test'/);
    expect(t.vault.open).toHaveBeenCalledWith('a1', expect.objectContaining({ name: 'api_key', generation: 2 }));
    expect(t.registry.clientForTest).toHaveBeenCalledWith(expect.objectContaining({ code: 'nokash' }), expect.objectContaining({ version: 1 }), { api_key: 'secret-value-FICTIVE' });
  });

  it('a stranger (no platform role) gets 403 and nothing is read or written', async () => {
    const t = setup();
    await expect(t.svc.run(user([]), 'nokash', { id: ID, kind: 'connexion', version: 1 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(t.aggregators.testTarget).not.toHaveBeenCalled();
    expect(t.queries).toHaveLength(0);
  });

  it('a secret generation that does not exist: 422 PAY-AGG-SECRET-MISSING; a keyring that cannot open it: 422 PAY-AGG-KEYRING (no value anywhere)', async () => {
    const missing = setup({ secretRows: [] });
    await expect(missing.svc.run(user(['platform_admin']), 'nokash', { id: ID, kind: 'connexion', version: 1 })).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-SECRET-MISSING' } } });
    const locked = setup({ openFails: true });
    const e = await locked.svc.run(user(['platform_admin']), 'nokash', { id: ID, kind: 'connexion', version: 1 }).catch((x: unknown) => x);
    expect(rule(e)).toBe('PAY-AGG-KEYRING');
    expect(JSON.stringify(e)).not.toContain('secret-value');
  });

  it('an error that is not the box (a bug) is not turned into a business answer', async () => {
    const t = setup();
    t.vault.open.mockImplementation(() => {
      throw new TypeError('bug');
    });
    await expect(t.svc.run(user(['platform_admin']), 'nokash', { id: ID, kind: 'connexion', version: 1 })).rejects.toBeInstanceOf(TypeError);
  });

  it('actorOf maps the platform roles', () => {
    const t = setup();
    expect(t.svc.actorOf(user(['platform_admin', 'ops']))).toMatchObject({ platformAdmin: true, ops: true });
    expect(t.svc.actorOf(user([]))).toMatchObject({ platformAdmin: false, ops: false });
  });
});

describe('m-6: a simultaneous request recorded the same id first', () => {
  it('the unique violation of request_id becomes TestIdTakenError, then the stored report is the answer; any other error is left as is', async () => {
    const t = setup();
    const stored = { id: ID, kind: 'connexion', version: 1, code: 'nokash', sha256: 'e'.repeat(64), passed: true, ran_at: new Date('2026-12-04T09:00:00Z'), ran_by: 'winner', payment_id: null, steps: [] };
    t.ds.query.mockResolvedValueOnce([]).mockResolvedValueOnce([stored]);
    t.ds.transaction.mockRejectedValueOnce(Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'payment_aggregator_tests_request_id_key' }));
    const r = await t.svc.run(user(['ops']), 'nokash', { id: ID, kind: 'connexion', version: 1, country: 'CM' });
    expect(r).toMatchObject({ id: ID, ran_by: 'winner', ran_at: '2026-12-04T09:00:00.000Z' });
    const u = setup();
    u.ds.transaction.mockRejectedValueOnce(Object.assign(new Error('other unique'), { code: '23505', constraint: 'autre' }));
    await expect(u.svc.run(user(['ops']), 'nokash', { id: ID, kind: 'connexion', version: 1, country: 'CM' })).rejects.toThrow('other unique');
  });
});

describe('AggregatorTestService.list', () => {
  it('platform_admin and ops read; others 403; unknown aggregator 404; the view maps the version number', async () => {
    const t = setup();
    const out = await t.svc.list(user(['ops']), 'nokash');
    expect(out.data).toEqual([expect.objectContaining({ id: 't1', kind: 'connexion', version: 1, passed: true, ran_at: '2026-12-04T10:00:00.000Z' })]);
    await expect(t.svc.list(user([]), 'nokash')).rejects.toMatchObject({ code: 'FORBIDDEN' });
    await expect(t.svc.list(user(['ops']), 'inconnu')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });
});

describe('AggregatorTestService: the paid test moves real money', () => {
  const body = { id: ID, kind: 'paiement_plafonne' as const, version: 1, method: 'orange_money', phone: '+237690000001', country: 'CM', amount: { amount_minor: 200, currency: 'XAF' } };

  it('ops: 403, the checkout is never called', async () => {
    const t = setup({ state: 'approuvee' });
    const port = jest.fn();
    t.svc.bindTestCheckout(port);
    await expect(t.svc.run(user(['ops']), 'nokash', body)).rejects.toMatchObject({ code: 'FORBIDDEN' });
    expect(port).not.toHaveBeenCalled();
  });

  it('without the billing bound (no checkout): refused with a clean business error, nothing paid', async () => {
    const t = setup({ state: 'approuvee' });
    await expect(t.svc.run(user(['platform_admin']), 'nokash', body)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-TEST-KIND' } } });
  });

  it('in a test run WITHOUT a replaced fetch (a real host could be reached): refused, the checkout is never called, nothing recorded', async () => {
    const t = setup({ state: 'approuvee', fetchFaked: false });
    const port = jest.fn();
    t.svc.bindTestCheckout(port);
    expect(process.env.NODE_ENV).toBe('test');
    await expect(t.svc.run(user(['platform_admin']), 'nokash', body)).rejects.toThrow(/jamais joindre un hote reel/);
    expect(port).not.toHaveBeenCalled();
    expect(t.queries).toHaveLength(0);
  });

  it('with a replaced fetch (fake aggregator): the bound checkout runs with the tested version and the payment id is recorded', async () => {
    const t = setup({ state: 'approuvee' });
    const port = jest.fn(async (i: { id: string }) => ({ payment_id: i.id, status: 'en_attente', step: initiationStep(null, 5) }));
    t.svc.bindTestCheckout(port);
    const r = await t.svc.run(user(['platform_admin']), 'nokash', body);
    expect(port).toHaveBeenCalledWith(expect.objectContaining({ id: ID, code: 'nokash', version: 1, amount_minor: 200, currency: 'XAF', method: 'orange_money' }));
    expect(r.payment_id).toBe(ID);
    expect(t.queries[0][1][6]).toBe(ID);
  });
});

describe('BE-A02-9: idempotency by test id', () => {
  const stored = { id: ID, kind: 'connexion', version: 1, code: 'nokash', sha256: 'e'.repeat(64), passed: true, ran_at: new Date('2026-12-04T10:00:00Z'), ran_by: 'u1', payment_id: null, steps: [{ name: 'probe', ok: true, rule_index: 0, error: null }] };

  it('the same id for the same aggregator, version and kind: the stored report, nothing sent, nothing written, no rate limit consumed', async () => {
    const t = setup({ replayRows: [stored] });
    const r = await t.svc.run(user(['ops']), 'nokash', { id: ID, kind: 'connexion', version: 1 });
    expect(r).toEqual({ id: ID, kind: 'connexion', version: 1, sha256: 'e'.repeat(64), passed: true, ran_at: '2026-12-04T10:00:00.000Z', ran_by: 'u1', payment_id: null, steps: stored.steps });
    expect(t.aggregators.testTarget).not.toHaveBeenCalled();
    expect(t.queries).toHaveLength(0);
  });

  it('the same id for another aggregator, version or kind: 409 PAY-AGG-ID', async () => {
    for (const dto of [{ kind: 'connexion' as const, version: 2 }, { kind: 'solde' as const, version: 1 }]) {
      const t = setup({ replayRows: [stored] });
      await expect(t.svc.run(user(['ops']), 'nokash', { id: ID, ...dto })).rejects.toMatchObject({ code: 'CONFLICT', extra: { details: { rule: 'PAY-AGG-ID' } } });
    }
    const other = setup({ replayRows: [{ ...stored, code: 'autre' }] });
    await expect(other.svc.run(user(['ops']), 'nokash', { id: ID, kind: 'connexion', version: 1 })).rejects.toMatchObject({ extra: { details: { rule: 'PAY-AGG-ID' } } });
  });
});
