/**
 * ADR-017 D1, D5 (B-02): registry providers file UNION database. Generation read at most every 2 s, rebuild only when it changes, rebuild
 * failure keeps the previous registry, versions retired but referenced by an open payment stay loaded, and an aggregator is UNAVAILABLE
 * (key, integrity, secret) without touching the others. Real sealed box (S-01) for the fixtures; fake database and builder.
 */
import { randomBytes } from 'crypto';
import * as configModule from '../../config';
import { Keyring, SecretBox } from '../../common/security/secret-box';
import { ConnectorRegistry } from '../../connectors/connector-registry';
import * as source from '../../connectors/aggregator/source';
import {
  PaymentAggregator, PaymentAggregatorSecret, PaymentAggregatorVersion, PaymentRoute, PaymentRoutingSettings,
} from '../../database/entities';
import { NoKeyringIntegrity } from './aggregator.defaults';
import { CACHE_MS, PaymentRegistry } from './aggregator.registry';
import { versionIntegrityPayload } from './aggregator.types';
import { PaymentSecretVault } from './aggregator.vault';

const AGG = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
const AGG2 = '1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f';
const keyring = () => Keyring.fromJson(JSON.stringify({ format: 'rf-keyring-v1', active: 'k1', keys: [{ kid: 'k1', key: randomBytes(32).toString('base64') }] }));

const descriptor = (over: Record<string, unknown> = {}) => ({
  base_url: 'https://agg.example/api',
  inbound_auth: { type: 'none' },
  redirect_hosts: ['pay.agg.example'],
  modes: { integration: { limits: { max_amount_minor: 1000 } } },
  payment: {
    methods: { mtn_momo: { limits: { max_amount_minor: 500 }, redirect: true, payer_fields: [{ name: 'payer_name', normalize: 'ascii_alnum_space', format: 'ascii_alnum_space', max_length: 60 }, { name: 'bogus', format: 'email' }, { name: 'payer_email' }] }, orange_money: {} },
    initiate: { url: '/pay', headers: { 'x-key': '${secret:k}' }, result: { ref: 'id' } },
    webhook: { status: 's', status_map: { OK: 'confirme' }, keep_fields: ['reference', 5, 'status'] },
    status: { url: '/s', min_interval_s: 30, result: { status: 's', status_map: { OK: 'confirme' } } },
    limits: { currency: 'XAF', min_amount_minor: 10, max_amount_minor: 100000, daily_payin_minor: 50000, day_tz: 'Africa/Douala' },
  },
  ...over,
});

interface State {
  generation: number;
  aggregators: Array<Partial<PaymentAggregator>>;
  versions: Array<Partial<PaymentAggregatorVersion>>;
  secrets: Array<Partial<PaymentAggregatorSecret>>;
  routes: Array<Partial<PaymentRoute>>;
  settings: Array<Partial<PaymentRoutingSettings>>;
  openPayments: Array<{ connector: string; connector_version: number }>;
  failQuery: boolean;
}

function setup(over: { issues?: Array<{ path: string; rule: string; message: string }>; box?: SecretBox | null; verify?: (p: unknown, i: string, k: string) => boolean; fileConfig?: object } = {}) {
  const box = over.box === undefined ? new SecretBox(keyring()) : over.box;
  const state: State = { generation: 1, aggregators: [], versions: [], secrets: [], routes: [], settings: [], openPayments: [], failQuery: false };
  const counts = { generation: 0, aggregators: 0 };
  const repos = new Map<unknown, object>([
    [PaymentAggregator, { find: async () => { counts.aggregators++; return state.aggregators; }, findOne: async ({ where }: { where: { code: string } }) => state.aggregators.find((a) => a.code === where.code) ?? null }],
    [PaymentRoute, { find: async () => state.routes }],
    [PaymentRoutingSettings, { find: async () => state.settings }],
    [PaymentAggregatorVersion, { findOne: async ({ where }: { where: { aggregator_id: string; version: number } }) => state.versions.find((v) => v.aggregator_id === where.aggregator_id && v.version === where.version) ?? null }],
    [PaymentAggregatorSecret, { find: async ({ where }: { where: { aggregator_id: string } }) => state.secrets.filter((s) => s.aggregator_id === where.aggregator_id) }],
  ]);
  const ds = {
    query: jest.fn(async (sql: string) => {
      if (state.failQuery) throw new Error('database down');
      if (/payment_config_state/.test(sql)) {
        counts.generation++;
        return [{ generation: String(state.generation) }];
      }
      if (/FROM payments/.test(sql)) return state.openPayments;
      if (/SELECT code FROM payment_aggregators/.test(sql)) return state.aggregators.map((a) => ({ code: a.code }));
      throw new Error(`unexpected sql ${sql}`);
    }),
    getRepository: (e: unknown) => repos.get(e),
  };
  const built: Array<{ code: string; version: number; secret: string | undefined }> = [];
  jest.spyOn(source, 'createAggregatorClient').mockImplementation((o) => {
    built.push({ code: o.code, version: o.version, secret: o.secrets('k') });
    return { code: o.code, version: o.version, descriptor: o.descriptor } as never;
  });
  const file = new ConnectorRegistry(
    (over.fileConfig ?? { connectors: { filecon: { base_url: 'http://127.0.0.1:1', payment: { initiate: { url: '/p', result: { ref: 'r' } }, webhook: { status: 's', status_map: {} } } }, other: { base_url: 'http://127.0.0.1:1', payment: { initiate: { url: '/p', result: { ref: 'r' } }, webhook: { status: 's', status_map: {} } } } }, routing: { payment: { orange_money: 'filecon' } } }) as never,
  );
  const integrity = box ?? new NoKeyringIntegrity();
  const metrics = { paymentRegistryReloadFailures: { inc: jest.fn() }, paymentAggregatorsUnavailable: { set: jest.fn() }, paymentWithoutRoute: { set: jest.fn() }, paymentRedirectRefused: { inc: jest.fn() } };
  const registry = new PaymentRegistry(ds as never, file, over.verify ? { sign: () => ({ integrity: '', integrity_kid: '' }), verify: over.verify } : integrity, { template: () => null, list: () => [] }, new PaymentSecretVault(box), { validate: jest.fn(() => over.issues ?? []) }, metrics as never);
  return { box, state, counts, ds, registry, built, metrics, validate: (registry as unknown as { validator: { validate: jest.Mock } }).validator.validate };
}

/** A signed, sealed, active version of an aggregator in the fake database. */
function addAggregator(t: ReturnType<typeof setup>, over: { id?: string; code?: string; state?: PaymentAggregator['state']; version?: number; desc?: object; mode?: 'integration' | 'production' | null; secret?: boolean; tamper?: 'integrity' | 'envelope' | 'kid' } = {}) {
  const id = over.id ?? AGG;
  const code = over.code ?? 'agg';
  const version = over.version ?? 1;
  const d = (over.desc ?? descriptor()) as Record<string, unknown>;
  const gens = { k: 1 };
  t.state.aggregators.push({ id, code, state: over.state ?? 'actif', active_version: version, template_code: null, params: {} });
  const signed = t.box ? t.box.sign(versionIntegrityPayload(id, version, { descriptor: d, mode: over.mode === undefined ? 'integration' : over.mode, params: {}, secret_generations: gens })) : { integrity: 'x'.repeat(64), integrity_kid: 'k1' };
  t.state.versions.push({
    id: `${id}-v${version}`, aggregator_id: id, version, state: 'active', descriptor: d, mode: over.mode === undefined ? 'integration' : over.mode, params: {}, secret_generations: gens,
    integrity: over.tamper === 'integrity' ? '0'.repeat(64) : signed.integrity, integrity_kid: signed.integrity_kid,
  });
  if (over.secret !== false && t.box) {
    const sealed = t.box.seal({ aggregatorId: id, name: 'k', generation: 1 }, 'SECRET-VALUE-0123456789');
    t.state.secrets.push({ aggregator_id: id, name: 'k', generation: 1, kid: over.tamper === 'kid' ? 'gone' : sealed.kid, envelope: over.tamper === 'envelope' ? sealed.envelope.replace(/\.[^.]+\.[^.]+\.([^.]+)\.([^.]+)$/, '.AAAAAAAAAAAAAAAA.BBBB.$1.$2') : sealed.envelope });
  }
  return { id, code };
}

describe('file only', () => {
  it('without any aggregator in the database the registry is the providers file: the connectors that carry a payment spec', async () => {
    const t = setup();
    const s = await t.registry.current();
    expect([...s.current.keys()].sort()).toEqual(['filecon', 'other']);
    expect(s.current.get('filecon')).toMatchObject({ source: 'fichier', version: null, methods: ['orange_money'], minIntervalS: 0, keepFields: [] });
    expect(s.current.get('filecon')!.limits('orange_money')).toEqual({});
    expect(s.current.get('other')!.methods).toEqual([]);
    expect(s.fileRouting).toEqual({ orange_money: 'filecon' });
    expect(s.routes).toEqual([]);
    expect(s.halted).toBeNull();
    expect(s.settings).toMatchObject({ initiate_budget_s: 25, breaker_min_calls: 5 });
  });
});

describe('database aggregator: what a loaded version says', () => {
  it('loads the active version: secrets opened by the box, descriptor facts (methods, limits by precedence, X4, keep_fields, redirect hosts, payer fields)', async () => {
    const t = setup();
    addAggregator(t);
    const s = await t.registry.current();
    const c = s.current.get('agg')!;
    expect(c).toMatchObject({ code: 'agg', version: 1, source: 'admin', mode: 'integration', methods: ['mtn_momo', 'orange_money'], minIntervalS: 30, redirectHosts: ['pay.agg.example'], keepFields: ['reference', 'status'] });
    // The client is built with the DECRYPTED secret, by the integrations' factory (no environment: the allowlist is empty).
    expect(t.built[0]).toEqual({ code: 'agg', version: 1, secret: 'SECRET-VALUE-0123456789' });
    expect(c.agg).toMatchObject({ code: 'agg', version: 1 });
    // method over mode over payment, field by field
    expect(c.limits('mtn_momo')).toEqual({ currency: 'XAF', min_amount_minor: 10, max_amount_minor: 500, daily_payin_minor: 50000, day_tz: 'Africa/Douala' });
    expect(c.limits('orange_money')).toEqual({ currency: 'XAF', min_amount_minor: 10, max_amount_minor: 1000, daily_payin_minor: 50000, day_tz: 'Africa/Douala' });
    expect(c.methodVariant('mtn_momo')).toEqual({ redirect: true, payer_fields: [{ name: 'payer_name', normalize: 'ascii_alnum_space', format: 'ascii_alnum_space', max_length: 60 }] });
    expect(c.methodVariant('orange_money')).toEqual({ redirect: false, payer_fields: [] });
    expect(c.methodVariant('unknown')).toEqual({ redirect: false, payer_fields: [] });
    expect(s.versions.has('agg@1')).toBe(true);
    expect(s.aggregators.get('agg')).toMatchObject({ state: 'actif', activeVersion: 1, suspended: false, unavailable: null });
    expect(t.metrics.paymentAggregatorsUnavailable.set).toHaveBeenLastCalledWith(0);
    expect(t.registry.activeVersionSync('agg')).toBe(1); // m-9: the only version that verifies callbacks for every payment
    expect(t.registry.activeVersionSync('ghost')).toBeNull();
  });

  it('a descriptor without payment extras gives neutral facts', async () => {
    const t = setup();
    addAggregator(t, { desc: { base_url: 'https://agg.example', inbound_auth: { type: 'none' }, payment: { initiate: { url: '/p', result: { ref: 'r' } }, webhook: { status: 's', status_map: {} } } } });
    const c = (await t.registry.current()).current.get('agg')!;
    expect(c).toMatchObject({ methods: [], minIntervalS: 0, keepFields: [], redirectHosts: [] });
    expect(c.limits('x')).toEqual({});
  });

  it('a suspended aggregator stays loaded (status, callbacks, refunds go on) but is flagged; a draft without version is not loaded; an archived one is ignored', async () => {
    const t = setup();
    addAggregator(t, { state: 'suspendu' });
    t.state.aggregators.push({ id: AGG2, code: 'draft', state: 'brouillon', active_version: null }, { id: 'x', code: 'old', state: 'archive', active_version: 1 });
    const s = await t.registry.current();
    expect(s.current.has('agg')).toBe(true);
    expect(s.aggregators.get('agg')).toMatchObject({ suspended: true });
    expect(s.current.has('draft')).toBe(false);
    expect(s.aggregators.has('old')).toBe(false);
  });

  it('routes are translated to aggregator codes and disabled ones or ones of an unknown aggregator are dropped; settings and halt are read', async () => {
    const t = setup();
    addAggregator(t);
    t.state.routes.push(
      { country: 'CM', method: 'mtn_momo', aggregator_id: AGG, priority: 1, weight: 70, enabled: true },
      { country: null, method: 'mtn_momo', aggregator_id: AGG, priority: 2, weight: 100, enabled: false },
      { country: null, method: 'wave', aggregator_id: 'unknown', priority: 1, weight: 100, enabled: true },
    );
    t.state.settings.push({ breaker_window_s: 60, breaker_min_calls: 3, breaker_failure_ratio_pct: 40, breaker_open_s: 30, initiate_budget_s: 10, halted_at: new Date('2026-12-04T10:00:00Z'), halted_by: AGG2, halted_reason: 'stop' });
    const s = await t.registry.current();
    expect(s.routes).toEqual([{ country: 'CM', method: 'mtn_momo', aggregator: 'agg', priority: 1, weight: 70, enabled: true }]);
    expect(s.settings).toEqual({ breaker_window_s: 60, breaker_min_calls: 3, breaker_failure_ratio_pct: 40, breaker_open_s: 30, initiate_budget_s: 10 });
    expect(s.halted).toMatchObject({ by: AGG2, reason: 'stop' });
  });
});

describe('generation and cache (D5)', () => {
  let now: number;
  beforeEach(() => {
    now = 1_800_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
  });
  afterEach(() => jest.restoreAllMocks());

  it('reads the generation at most every 2 s, rebuilds only when it changes', async () => {
    const t = setup();
    addAggregator(t);
    const first = await t.registry.current();
    expect(await t.registry.current()).toBe(first);
    expect(t.counts.generation).toBe(1);
    now += CACHE_MS - 1;
    expect(await t.registry.current()).toBe(first);
    expect(t.counts.generation).toBe(1);
    now += 2;
    expect(await t.registry.current()).toBe(first); // generation reread, unchanged: same registry, no rebuild
    expect(t.counts.generation).toBe(2);
    expect(t.counts.aggregators).toBe(1);
    t.state.generation = 2;
    now += CACHE_MS + 1;
    const next = await t.registry.current();
    expect(next).not.toBe(first);
    expect(next.generation).toBe(2);
    expect(t.counts.aggregators).toBe(2);
  });

  it('invalidate() makes the next call reread the generation at once (a write of this instance is seen immediately)', async () => {
    const t = setup();
    addAggregator(t);
    await t.registry.current();
    t.state.generation = 2;
    t.registry.invalidate();
    expect((await t.registry.current()).generation).toBe(2);
  });

  it('simultaneous callers share one refresh', async () => {
    const t = setup();
    addAggregator(t);
    const [a, b, c] = await Promise.all([t.registry.current(), t.registry.current(), t.registry.current()]);
    expect(a).toBe(b);
    expect(b).toBe(c);
    expect(t.counts.generation).toBe(1);
  });

  it('a rebuild that fails keeps the previous registry, counts a failure, and retries after the delay; the first build ever falls back on the file alone', async () => {
    const t = setup();
    addAggregator(t);
    const good = await t.registry.current();
    t.state.generation = 2;
    t.state.failQuery = true;
    now += CACHE_MS + 1;
    expect(await t.registry.current()).toBe(good);
    expect(t.metrics.paymentRegistryReloadFailures.inc).toHaveBeenCalledTimes(1);
    expect(await t.registry.current()).toBe(good); // not retried at every call
    expect(t.metrics.paymentRegistryReloadFailures.inc).toHaveBeenCalledTimes(1);
    t.state.failQuery = false;
    now += CACHE_MS + 1;
    expect((await t.registry.current()).generation).toBe(2);

    // First build ever failing: CLOSED (global halt, the codes the database holds known), never "the file alone"; retried after the delay.
    const cold = setup();
    addAggregator(cold, { code: 'filecon' });
    cold.state.failQuery = true;
    const s = await cold.registry.current();
    expect(s.generation).toBe(-1);
    expect(s.halted).toMatchObject({ reason: 'registre des paiements non charge' });
    // The fallback query failed too: every payment connector of the FILE counts as known (the most closed answer).
    expect([...s.knownCodes].sort()).toEqual(['filecon', 'other']);
    expect(s.current.size).toBe(0);
    cold.state.failQuery = false;
    now += CACHE_MS + 1;
    expect((await cold.registry.current()).generation).toBe(1);
  });

  it('m-1: after a failure the delay is respected: callbacks in a flood do not trigger a rebuild each', async () => {
    const t = setup();
    addAggregator(t);
    t.state.failQuery = true;
    await t.registry.current();
    const before = t.ds.query.mock.calls.length;
    for (let i = 0; i < 20; i++) await t.registry.current();
    expect(t.ds.query.mock.calls.length).toBe(before);
    now += CACHE_MS + 1;
    await t.registry.current();
    expect(t.ds.query.mock.calls.length).toBeGreaterThan(before);
  });

  it('m-10: useFetch is for tests only: any other NODE_ENV throws', () => {
    const t = setup();
    const env = process.env.NODE_ENV;
    process.env.NODE_ENV = 'production';
    try {
      expect(() => t.registry.useFetch(jest.fn() as never)).toThrow(/reserve aux tests/);
    } finally {
      process.env.NODE_ENV = env;
    }
  });

  it('useFetch() forces a rebuild with the new fetch', async () => {
    const t = setup();
    addAggregator(t);
    await t.registry.current();
    const fake = jest.fn();
    t.registry.useFetch(fake as never);
    await t.registry.current();
    expect(source.createAggregatorClient).toHaveBeenLastCalledWith(expect.objectContaining({ fetch: fake }));
    expect(t.built).toHaveLength(2);
  });
});

describe('aggregator unavailable (D1): key, integrity, secret, build', () => {
  const reasonOf = async (t: ReturnType<typeof setup>, code = 'agg') => (await t.registry.current()).aggregators.get(code)?.unavailable?.reason ?? null;

  it('keyring absent -> cle_maitresse_absente; the file connectors are not touched', async () => {
    const t = setup({ box: null });
    addAggregator(t);
    expect(await reasonOf(t)).toBe('cle_maitresse_absente');
    const s = await t.registry.current();
    expect(s.current.has('agg')).toBe(false);
    expect(s.current.has('filecon')).toBe(true);
    expect(t.metrics.paymentAggregatorsUnavailable.set).toHaveBeenLastCalledWith(1);
  });

  it('integrity key id unknown to the keyring -> cle_maitresse_absente', async () => {
    const t = setup();
    addAggregator(t);
    t.state.versions[0].integrity_kid = 'retired-key';
    expect(await reasonOf(t)).toBe('cle_maitresse_absente');
  });

  it('wrong HMAC, missing HMAC or missing mode -> integrite_invalide', async () => {
    for (const mutate of [(t: ReturnType<typeof setup>) => (t.state.versions[0].integrity = '0'.repeat(64)), (t: ReturnType<typeof setup>) => (t.state.versions[0].integrity = null), (t: ReturnType<typeof setup>) => (t.state.versions[0].mode = null)]) {
      const t = setup();
      addAggregator(t);
      mutate(t);
      expect(await reasonOf(t)).toBe('integrite_invalide');
    }
  });

  it('a content the signer refuses (altered generations) is an integrity failure, not a missing key; any other error is not swallowed', async () => {
    const t = setup();
    addAggregator(t);
    t.state.versions[0].secret_generations = { 'Bad Name': 1 } as never;
    expect(await reasonOf(t)).toBe('integrite_invalide');
    // Any other error is not swallowed silently, and it does not freeze the registry: THIS aggregator is unavailable, the failure is counted.
    const boom = setup({ verify: () => { throw new TypeError('bug'); } });
    addAggregator(boom);
    const s = await boom.registry.current();
    expect(s.generation).toBe(1);
    expect(s.aggregators.get('agg')!.unavailable).toMatchObject({ reason: 'rechargement_echoue' });
    expect(boom.metrics.paymentRegistryReloadFailures.inc).toHaveBeenCalled();
  });

  it('a missing secret row, a tampered envelope, a key id that is gone -> secret_indechiffrable / cle_maitresse_absente', async () => {
    const missing = setup();
    addAggregator(missing, { secret: false });
    missing.state.secrets = [];
    expect(await reasonOf(missing)).toBe('secret_indechiffrable');
    const tampered = setup();
    addAggregator(tampered, { tamper: 'envelope' });
    expect(await reasonOf(tampered)).toBe('secret_indechiffrable');
    const gone = setup();
    addAggregator(gone, { tamper: 'kid' });
    expect(await reasonOf(gone)).toBe('secret_indechiffrable'); // the row's kid differs from the envelope's: invalid envelope
  });

  it('a client that cannot be built (R9 at run time, unusable value) -> rechargement_echoue, logged without any value', async () => {
    const t = setup();
    (source.createAggregatorClient as jest.Mock).mockImplementation(() => {
      throw new Error('payment.initiate.url : reference interdite');
    });
    addAggregator(t);
    expect(await reasonOf(t)).toBe('rechargement_echoue');
  });

  it('the unavailable state keeps its start date across rebuilds with the same reason, and clears when the cause goes away', async () => {
    const t = setup();
    addAggregator(t);
    t.state.versions[0].integrity = '0'.repeat(64);
    const first = (await t.registry.current()).aggregators.get('agg')!.unavailable!;
    t.state.generation = 2;
    t.registry.invalidate();
    expect((await t.registry.current()).aggregators.get('agg')!.unavailable!.since).toBe(first.since);
    const good = t.box!.sign(versionIntegrityPayload(AGG, 1, { descriptor: t.state.versions[0].descriptor as never, mode: 'integration', params: {}, secret_generations: { k: 1 } }));
    t.state.versions[0].integrity = good.integrity;
    t.state.generation = 3;
    t.registry.invalidate();
    expect((await t.registry.current()).aggregators.get('agg')!.unavailable).toBeNull();
  });
});

describe('every active version is validated again at load (fail closed)', () => {
  it('a version the complete validator refuses is unavailable (descripteur_invalide, BE-A02-8), alerted, never loaded; the others and the file are untouched', async () => {
    const t = setup({ issues: [{ path: 'payment.initiate.url', rule: 'PAY-AGG-HOST', message: 'hote non autorise' }] });
    addAggregator(t);
    const s = await t.registry.current();
    expect(s.aggregators.get('agg')!.unavailable).toMatchObject({ reason: 'descripteur_invalide' });
    expect(s.current.has('agg')).toBe(false);
    expect(s.current.has('filecon')).toBe(true);
    expect(t.built).toHaveLength(0);
    expect(t.metrics.paymentAggregatorsUnavailable.set).toHaveBeenLastCalledWith(1);
  });

  it('the validator gets the mode, the params, the opened secrets (R3) and forbids the environment (R6)', async () => {
    const t = setup();
    addAggregator(t);
    await t.registry.current();
    expect(t.validate).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({ mode: 'integration', forbidEnv: true, secretValues: { k: 'SECRET-VALUE-0123456789' }, importedSecrets: ['k'] }));
  });
});

describe('M2: one poisoned row does not freeze the registry', () => {
  it('an aggregator whose load throws is unavailable; the others, the routes and the GLOBAL HALT are applied, and the halt takes effect within 2 s', async () => {
    let now = 1_800_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const t = setup();
    addAggregator(t, { code: 'good' });
    addAggregator(t, { id: AGG2, code: 'poison', desc: descriptor({ redirect_hosts: ['poison.example'] }) });
    // The row passes the integrity and decryption, then the load of THIS aggregator throws (here the validator, standing for any bug on a row).
    t.validate.mockImplementation((d: { redirect_hosts?: string[] }) => {
      if (d.redirect_hosts?.[0] === 'poison.example') throw new TypeError('poisoned row');
      return [];
    });
    t.state.settings.push({ breaker_window_s: 300, breaker_min_calls: 5, breaker_failure_ratio_pct: 50, breaker_open_s: 120, initiate_budget_s: 25, halted_at: null });
    let s = await t.registry.current();
    expect(s.current.has('good')).toBe(true);
    expect(s.aggregators.get('poison')!.unavailable).toMatchObject({ reason: 'rechargement_echoue' });
    expect(s.halted).toBeNull();
    // The administrator halts: the poisoned row is still there, the halt is read and applied at the next delay (<= 2 s).
    t.state.settings[0].halted_at = new Date('2026-12-04T10:00:00Z');
    t.state.generation = 2;
    now += CACHE_MS + 1;
    s = await t.registry.current();
    expect(s.halted).not.toBeNull();
    expect(s.current.has('good')).toBe(true);
    expect(t.metrics.paymentRegistryReloadFailures.inc).toHaveBeenCalled();
  });

  it('a poisoned version of an OPEN payment is skipped with a log, the rest is loaded', async () => {
    const t = setup();
    addAggregator(t, { version: 2 });
    t.state.openPayments = [{ connector: 'agg', connector_version: 1 }];
    const d1 = descriptor({ redirect_hosts: ['poison.example'] });
    const signed = t.box!.sign(versionIntegrityPayload(AGG, 1, { descriptor: d1 as never, mode: 'integration', params: {}, secret_generations: { k: 1 } }));
    t.state.versions.push({ id: 'v1', aggregator_id: AGG, version: 1, state: 'retiree', descriptor: d1 as never, mode: 'integration', params: {}, secret_generations: { k: 1 }, integrity: signed.integrity, integrity_kid: signed.integrity_kid });
    t.validate.mockImplementation((d: { redirect_hosts?: string[] }) => {
      if (d.redirect_hosts?.[0] === 'poison.example') throw new TypeError('poisoned');
      return [];
    });
    const s = await t.registry.current();
    expect(s.current.get('agg')!.version).toBe(2);
    expect(s.versions.has('agg@1')).toBe(false);
  });
});

describe('M1: the FIRST build fails, with a file homonym of a database code', () => {
  it('closed snapshot: halted, the database codes known (fallback query), no file connector under that code, no verifier; the others stay known too when the query also fails', async () => {
    const t = setup();
    addAggregator(t, { code: 'filecon' });
    // The main build fails (aggregators repo), the minimal code query still answers.
    const repo = (t.ds.getRepository(PaymentAggregator) as { find: () => Promise<unknown> });
    repo.find = async () => {
      throw new Error('poison');
    };
    const s = await t.registry.current();
    expect(s.generation).toBe(-1);
    expect(s.halted).not.toBeNull();
    expect(s.current.has('filecon')).toBe(false);
    expect(s.current.has('other')).toBe(true); // not a database code: the file connector stays
    expect(t.registry.knows('filecon')).toBe(true);
    expect(t.registry.verifiersSync('filecon')).toEqual([]);
    expect(t.registry.activeVersionSync('filecon')).toBeNull();
    expect(await t.registry.connectorFor('filecon', null)).toBeNull();
  });
});

describe('m-9: a soft-deleted database code is still a database code', () => {
  it('known (the file never serves it), but not loaded', async () => {
    const t = setup();
    addAggregator(t, { code: 'filecon' });
    (t.state.aggregators[0] as { deleted_at?: Date }).deleted_at = new Date();
    const s = await t.registry.current();
    expect(s.knownCodes.has('filecon')).toBe(true);
    expect(s.current.has('filecon')).toBe(false);
    expect(s.aggregators.has('filecon')).toBe(false);
  });
});

describe('m-6: the gauges are published on a closed snapshot too', () => {
  it('a first build that fails still publishes without_route and unavailable', async () => {
    const t = setup();
    t.state.failQuery = true;
    await t.registry.current();
    expect(t.metrics.paymentWithoutRoute.set).toHaveBeenCalled();
    expect(t.metrics.paymentAggregatorsUnavailable.set).toHaveBeenCalledWith(0);
  });

  it('m-5: rf_payment_redirect_refused_total starts at 0 for every code the registry knows, at every rebuild, closed snapshot included', async () => {
    const t = setup();
    addAggregator(t);
    t.state.aggregators.push({ id: AGG2, code: 'draft', state: 'brouillon', active_version: null }, { id: 'x', code: 'old', state: 'archive', active_version: null });
    await t.registry.current();
    for (const connector of ['agg', 'draft', 'old']) expect(t.metrics.paymentRedirectRefused.inc).toHaveBeenCalledWith({ connector }, 0);
    expect(t.metrics.paymentRedirectRefused.inc).not.toHaveBeenCalledWith(expect.anything(), 1);
    const closed = setup();
    addAggregator(closed, { code: 'filecon' });
    (closed.ds.getRepository(PaymentAggregator) as { find: () => Promise<unknown> }).find = async () => {
      throw new Error('poison');
    };
    await closed.registry.current();
    expect(closed.metrics.paymentRedirectRefused.inc).toHaveBeenCalledWith({ connector: 'filecon' }, 0);
  });
});

describe('knows / codes for the aggregator source of the integrations branch', () => {
  it('knows is true for any state of a database code (draft, suspended, archived, unavailable) and false otherwise; codes lists the loaded ones', async () => {
    const t = setup();
    expect(t.registry.knows('agg')).toBe(false); // nothing read yet
    addAggregator(t);
    t.state.aggregators.push({ id: AGG2, code: 'draft', state: 'brouillon', active_version: null }, { id: 'x', code: 'old', state: 'archive', active_version: null });
    await t.registry.current();
    for (const c of ['agg', 'draft', 'old']) expect(t.registry.knows(c)).toBe(true);
    expect(t.registry.knows('filecon')).toBe(false);
    expect(t.registry.codes()).toEqual(['agg']);
  });
});

describe('a database code is never served by the file (D1, M-1, M-3)', () => {
  it('database aggregator UNAVAILABLE + file connector of the same code: nothing is loaded under that code, so no call can leave', async () => {
    const t = setup();
    addAggregator(t, { code: 'filecon', tamper: 'integrity' });
    const s = await t.registry.current();
    expect(s.aggregators.get('filecon')!.unavailable).toMatchObject({ reason: 'integrite_invalide' });
    expect(s.current.has('filecon')).toBe(false); // the file connector is NOT a fallback
    expect(s.knownCodes.has('filecon')).toBe(true);
    expect(t.registry.knows('filecon')).toBe(true);
    expect(t.registry.peek('filecon', null)).toBeNull();
    expect(await t.registry.connectorFor('filecon', null)).toBeNull();
    expect(t.registry.verifiersSync('filecon')).toEqual([]);
    expect(s.current.has('other')).toBe(true);
  });

  it('an ARCHIVED database code hides the file connector too', async () => {
    const t = setup();
    t.state.aggregators.push({ id: AGG, code: 'filecon', state: 'archive', active_version: null });
    const s = await t.registry.current();
    expect(s.current.has('filecon')).toBe(false);
    expect(t.registry.knows('filecon')).toBe(true);
  });
});

describe('file UNION database: collision', () => {
  it('a database aggregator of the same code as a file connector wins, the file one is reported as shadowed', async () => {
    const t = setup();
    addAggregator(t, { code: 'filecon' });
    const s = await t.registry.current();
    expect(s.shadowed).toEqual(['filecon']);
    expect(s.current.get('filecon')).toMatchObject({ source: 'admin', version: 1 });
    expect(s.current.get('other')).toMatchObject({ source: 'fichier' });
  });
});

describe('versions kept for open payments, on-demand loading, callback verifiers (D5)', () => {
  function twoVersions(t: ReturnType<typeof setup>) {
    addAggregator(t, { version: 2 });
    // version 1: signed and sealed like the other, retired
    const d = descriptor();
    const signed = t.box!.sign(versionIntegrityPayload(AGG, 1, { descriptor: d as never, mode: 'integration', params: {}, secret_generations: { k: 1 } }));
    t.state.versions.push({ id: `${AGG}-v1`, aggregator_id: AGG, version: 1, state: 'retiree', descriptor: d as never, mode: 'integration', params: {}, secret_generations: { k: 1 }, integrity: signed.integrity, integrity_kid: signed.integrity_kid });
  }

  it('a retired version an open payment refers to stays loaded; without such a payment it is not kept but is loaded on demand', async () => {
    const t = setup();
    twoVersions(t);
    t.state.openPayments = [{ connector: 'agg', connector_version: 1 }, { connector: 'ghost', connector_version: 4 }];
    let s = await t.registry.current();
    expect(s.current.get('agg')!.version).toBe(2);
    expect([...s.versions.keys()].sort()).toEqual(['agg@1', 'agg@2']);
    expect((await t.registry.verifiers('agg')).map((c) => c.version)).toEqual([2, 1]);
    expect((await t.registry.connectorFor('agg', 1))!.version).toBe(1);
    expect((await t.registry.connectorFor('agg', 2))!.version).toBe(2);
    expect(t.registry.peek('agg', 1)!.version).toBe(1);

    const u = setup();
    twoVersions(u);
    s = await u.registry.current();
    expect(s.versions.has('agg@1')).toBe(false);
    expect(u.registry.peek('agg', 1)).toBeNull(); // not loaded: the EXACT version or nothing, never the current one (M-1)
    expect(u.registry.peek('agg', null)!.version).toBe(2);
    const loaded = await u.registry.connectorFor('agg', 1);
    expect(loaded!.version).toBe(1);
    expect(u.registry.peek('agg', 1)!.version).toBe(1);
    expect((await u.registry.verifiers('agg')).map((c) => c.version)).toEqual([2]);
  });

  it('a version that does not exist, is a draft, or is unusable gives NULL, never the current version (a payment is never served by another version)', async () => {
    const t = setup();
    twoVersions(t);
    expect(await t.registry.connectorFor('agg', 9)).toBeNull();
    t.state.versions.find((v) => v.version === 1)!.state = 'brouillon';
    expect(await t.registry.connectorFor('agg', 1)).toBeNull();
    t.state.versions.find((v) => v.version === 1)!.state = 'retiree';
    t.state.versions.find((v) => v.version === 1)!.integrity = '0'.repeat(64);
    expect(await t.registry.connectorFor('agg', 1)).toBeNull();
    expect(await t.registry.connectorFor('ghost', 1)).toBeNull();
    expect(await t.registry.connectorFor('ghost', null)).toBeNull();
    expect((await t.registry.connectorFor('agg', null))!.version).toBe(2);
    expect(t.registry.peek('ghost', null)).toBeNull();
    expect(t.registry.peek('agg', 5)).toBeNull();
  });

  it('peek before any read answers null; verifiers of an aggregator that is only retired lists the retired ones', async () => {
    const t = setup();
    expect(t.registry.peek('agg', null)).toBeNull();
    expect(t.registry.last()).toBeNull();
    twoVersions(t);
    t.state.aggregators[0].active_version = 3; // active version row missing -> unavailable
    t.state.openPayments = [{ connector: 'agg', connector_version: 1 }];
    const s = await t.registry.current();
    expect(s.aggregators.get('agg')!.unavailable).toMatchObject({ reason: 'rechargement_echoue' });
    expect((await t.registry.verifiers('agg')).map((c) => c.version)).toEqual([1]);
  });
});

describe('R-01 M1: what the admin tests and the paid test need from the registry', () => {
  it('an APPROVED version is loaded on demand (its paid test runs before the activation); a draft or submitted one is not', async () => {
    const t = setup();
    addAggregator(t, { version: 2 });
    const d = descriptor();
    const signed = t.box!.sign(versionIntegrityPayload(AGG, 3, { descriptor: d as never, mode: 'integration', params: {}, secret_generations: { k: 1 } }));
    const row = (version: number, state: PaymentAggregatorVersion['state']) => ({ id: `${AGG}-v${version}`, aggregator_id: AGG, version, state, descriptor: d as never, mode: 'integration' as const, params: {}, secret_generations: { k: 1 }, integrity: signed.integrity, integrity_kid: signed.integrity_kid });
    t.state.versions.push(row(3, 'approuvee'), { ...row(4, 'soumise') }, { ...row(5, 'brouillon') });
    // Only version 3 carries the signature of its own number; the others are refused for their state before any check.
    expect((await t.registry.connectorFor('agg', 3))!.version).toBe(3);
    expect(await t.registry.connectorFor('agg', 4)).toBeNull();
    expect(await t.registry.connectorFor('agg', 5)).toBeNull();
  });

  it('reload() rebuilds whatever the generation says: a code created without a generation change becomes known', async () => {
    const t = setup();
    await t.registry.current();
    expect(t.registry.knows('later')).toBe(false);
    t.state.aggregators.push({ id: AGG2, code: 'later', state: 'brouillon', active_version: null, template_code: null, params: {} });
    await t.registry.current(); // cache: nothing changes
    expect(t.registry.knows('later')).toBe(false);
    await t.registry.reload();
    expect(t.registry.knows('later')).toBe(true);
  });

  it('clientForTest builds the client of ANY version (a draft included) with the given secrets and the replaced fetch; fetchIsFaked tells whether it is replaced', () => {
    const t = setup();
    expect(t.registry.fetchIsFaked()).toBe(false);
    const fake = jest.fn();
    t.registry.useFetch(fake as never);
    expect(t.registry.fetchIsFaked()).toBe(true);
    const a = { code: 'agg', template_code: null } as PaymentAggregator;
    const v = { version: 7, mode: null, descriptor: descriptor(), params: {} } as unknown as PaymentAggregatorVersion;
    const client = t.registry.clientForTest(a, v, { k: 'S-1' });
    expect(client).toMatchObject({ code: 'agg', version: 7 });
    expect(t.built.at(-1)).toEqual({ code: 'agg', version: 7, secret: 'S-1' });
    expect((source.createAggregatorClient as jest.Mock).mock.calls.at(-1)![0].fetch).toBe(fake);
  });
});

describe('R-02: the periodic refresh of the gauges runs in connector mode only', () => {
  afterEach(() => jest.restoreAllMocks());

  it('simulator mode: no timer (no background rebuild in the middle of a request); connector mode: one timer, stopped on destroy', () => {
    const spy = jest.spyOn(global, 'setInterval');
    const cfg = jest.spyOn(configModule, 'config');
    cfg.mockReturnValue({ paymentProvider: 'simulator', openapiExport: false } as never);
    const sim = setup().registry;
    sim.onModuleInit();
    expect(spy).not.toHaveBeenCalled();
    cfg.mockReturnValue({ paymentProvider: 'connector', openapiExport: false } as never);
    const real = setup().registry;
    real.onModuleInit();
    expect(spy).toHaveBeenCalledTimes(1);
    real.onModuleDestroy();
    sim.onModuleDestroy();
  });
});
