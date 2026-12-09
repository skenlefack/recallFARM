/**
 * I-08b (ADR-017 D2, D3, D5, D8, EF-ABO-01) : NOKASH de bout en bout sur un serveur SIMULE (TLS local, reponses des fixtures
 * I-08a), a travers la VRAIE garde de sortie de S-02 (createEgressFetch : https, liste d'hotes, adresses verifiees, pas de
 * redirection). AUCUN appel reel a NOKASH : le resolveur DNS est simule et ne rend que 127.0.0.1, seule adresse admise par
 * le crochet de test (refuse hors NODE_ENV=test). Cles FICTIVES ; connectors.env n'est jamais lu.
 *
 * 1. Moteur : tests admin connexion et solde, payin mobile money et carte (signature verifiee par le serveur), statut,
 *    issue indisponible, redirection refusee, hote hors liste refuse.
 * 2. Application + base (TEST_DATABASE_URL) : rappel signe sur POST /v1/connectors/nokash/payment, analyseur unique
 *    (cle en double -> 401), dedupe, keep_fields dans payments.raw, version retiree pour un paiement ouvert.
 */
import { createHmac, randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Global, Module } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Test } from '@nestjs/testing';
import { Client } from 'pg';
import request from 'supertest';
import { appUrl, RESET_SQL } from './db-harness';
import { FAKE_ENV, loadModel, startFakeNokash, startTlsRecorder } from '../src/testing/nokash-kit';
import { createEgressFetch } from '../src/common/security/egress-guard';
import type { AggregatorHttp } from '../src/connectors/aggregator/aggregator-http';
import type { AggregatorDescriptor } from '../src/connectors/aggregator/descriptor.types';
import { AGGREGATOR_SOURCE, AggregatorSource, createAggregatorClient } from '../src/connectors/aggregator/source';
import { AdminTestRunner } from '../src/connectors/aggregator/admin-tests';
import { KvService } from '../src/common/kv.service';
import { ConnectorRegistry } from '../src/connectors/connector-registry';
import { ConnectorPaymentProvider } from '../src/billing/payment.providers';
import { Payment } from '../src/database/entities';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';

let fake: Awaited<ReturnType<typeof startFakeNokash>>;
let clients: { v1: AggregatorHttp; v2: AggregatorHttp; prod: AggregatorHttp };

/** Descriptor of the template, pointed at the simulated server (same host, test port). */
function descriptorFor(port: number): AggregatorDescriptor {
  const d = loadModel().descriptor;
  return { ...d, base_url: `https://api.nokash.app:${port}/lapas-on-trans` };
}

function client(version: number, mode: 'integration' | 'production', env: Record<string, string | undefined> = FAKE_ENV): AggregatorHttp {
  const m = loadModel();
  const fetch = createEgressFetch(
    { allowedHosts: [`api.nokash.app:${fake.port}`], timeoutMs: 5000 },
    {
      // Simulated DNS: api.nokash.app -> 127.0.0.1 only. A real resolution (and a real call) is impossible here.
      resolve: (host, _o, cb) => setImmediate(() => (host === 'api.nokash.app' ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }), []))),
      test: { allowAddress: (ip) => ip === '127.0.0.1', ca: fake.cert },
    },
  );
  return createAggregatorClient({ code: 'nokash', version, mode, descriptor: descriptorFor(fake.port), template: m, secrets: () => undefined, envSource: env, fetch });
}

beforeAll(async () => {
  process.env.NODE_ENV = 'test';
  fake = await startFakeNokash();
  clients = {
    v1: client(1, 'integration'),
    // v2: the i_space_key changed (rotation); v1 stays loaded for the payments it opened (D5).
    v2: client(2, 'integration', { ...FAKE_ENV, NOKASH_I_SPACE_KEY: 'nouvelle-cle-FICTIVE-0123456789abcdef' }),
    prod: client(3, 'production'),
  };
});

afterAll(async () => {
  await fake?.close();
});

const payment = (extra: Partial<Payment> = {}) =>
  Object.assign(new Payment(), { id: randomUUID(), amount_minor: 200, currency: 'XAF', method: 'orange_money', phone: '+237690000001', purpose: 'test', country: 'CM', connector: 'nokash', connector_version: 1, ...extra });

describe('I-08b moteur : NOKASH simule a travers la garde de sortie', () => {
  const source = (): AggregatorSource => ({ knows: (c) => c === 'nokash', client: (c, v) => (c !== 'nokash' ? null : v === 2 ? clients.v2 : v === 3 ? clients.prod : clients.v1), inboundCandidates: () => [clients.v2, clients.v1], codes: () => ['nokash'] });

  it('tests admin : connexion (options payin) et solde (code d\'auth puis solde), rapports sans message', async () => {
    const recorded: unknown[] = [];
    const kv = new KvService(); // opens its own Redis connection when REDIS_URL is set: closed in finally, otherwise Jest never exits
    const runner = new AdminTestRunner(
      {
        load: async () => ({ aggregator_id: 'a', version_id: 'v', state: 'brouillon', sha256: 'f'.repeat(64), client: clients.v1 }),
        record: async (row) => (recorded.push(row), { ran_at: new Date() }),
        testCheckout: async () => {
          throw new Error('non utilise');
        },
      },
      kv,
    );
    try {
      const actor = { id: randomUUID(), platformAdmin: false, ops: true };
      const c = await runner.run('nokash', { id: randomUUID(), kind: 'connexion', version: 1, country: 'CM' }, actor);
      expect(c).toMatchObject({ passed: true, steps: [{ name: 'probe', ok: true, http_status: 200, outcome: 'accepte' }] });
      const s = await runner.run('nokash', { id: randomUUID(), kind: 'solde', version: 1 }, actor);
      expect(s.steps.map((x) => [x.name, x.ok])).toEqual([
        ['pre', true],
        ['balance', true],
      ]);
      const auth = fake.hits.find((h) => h.path.endsWith('/trans/auth'))!;
      expect(new URLSearchParams(auth.query).get('i_space_key')).toBe(FAKE_ENV.NOKASH_I_SPACE_KEY);
      expect(JSON.stringify([c, s])).not.toMatch(/success|LOGIN|totalBalance|4200|code-/);
    } finally {
      await kv.onModuleDestroy();
    }
  });

  it('payin mobile money : signature acceptee par le serveur, reference ; statut confirme avec montant converti', async () => {
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), source());
    const pay = payment();
    const init = await p.initiate(pay, { connector: 'nokash', version: 1 });
    expect(init).toEqual({ provider_ref: 'NK-E2E-1', ussd_push: true, connector: 'nokash', connector_version: 1 });
    const hit = fake.hits.filter((h) => h.path.endsWith('/api-payin-request/407')).pop()!;
    expect(hit.headers['x-nk-integration']).toBe(FAKE_ENV.NOKASH_INTEGRATION_HEADER);
    expect(JSON.parse(hit.body)).toMatchObject({ order_id: pay.id, amount: '200', payment_method: 'ORANGE_MONEY', country: 'CM' });
    expect(await p.status(Object.assign(pay, { provider_ref: 'NK-E2E-1' }))).toEqual({ status: 'confirme', raw_status: 'SUCCESS', amount_minor: 200 });
  });

  it('payin carte, redirect_hosts sans checkout.nokash.co (ancien modele) : page I_CARD v2 §III refusee -> PAY-PENDING + alerte', async () => {
    const onAlert = jest.fn();
    const old = client(5, 'integration');
    (old.descriptor as { redirect_hosts?: string[] }).redirect_hosts = ['api.nokash.app'];
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), { ...source(), client: () => old }, onAlert);
    await expect(p.initiate(payment({ method: 'carte' }), undefined, { payer_name: 'Helene N Guessan', payer_email: 'serge@exemple.com' })).rejects.toMatchObject({ code: 'redirect_host', definitive: false });
    expect(onAlert).toHaveBeenCalledWith('PAY-REDIRECT-HOST', 'nokash');
  });

  it('payin carte, modele du contrat 0.5.0 (redirect_hosts checkout.nokash.co) : page de paiement rendue ; nom et courriel transmis', async () => {
    const fixed = client(4, 'integration');
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), { ...source(), client: () => fixed });
    const init = await p.initiate(payment({ method: 'carte', connector_version: 4 }), undefined, { payer_name: 'Helene N Guessan', payer_email: 'serge@exemple.com' });
    expect(init).toMatchObject({ redirect_url: 'https://checkout.nokash.co/pay?t=NK-E2E-1', ussd_push: false });
    const body = JSON.parse(fake.hits.filter((h) => h.path.endsWith('/api-payin-request/407')).pop()!.body);
    expect(body.user_data).toEqual({ user_name: 'Helene N Guessan', user_email: 'serge@exemple.com', user_phone: '237690000001' });
  });

  it('signature fausse (autre cle) : _BAD_INFOS -> refus sur, definitif', async () => {
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), { ...source(), client: () => clients.v2 });
    await expect(p.initiate(payment({ connector_version: 2 }))).rejects.toMatchObject({ code: 'refus_sur', definitive: true });
  });

  it('« provider is not available » : indisponible, sans repli', async () => {
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), source());
    const before = fake.hits.length;
    await expect(p.initiate(payment({ amount_minor: 999 }))).rejects.toMatchObject({ code: 'indisponible', definitive: true });
    expect(fake.hits.length - before).toBe(1);
  });

  it('statut d\'un identifiant inconnu (403 reel) : jamais un verdict', async () => {
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), source());
    await expect(p.status(payment({ provider_ref: 'inconnu' }))).rejects.toMatchObject({ code: 'inconnu', definitive: false });
  });

  it('production : pas d\'en-tete d\'integration (le serveur repond 403 -> indisponible)', async () => {
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), source());
    await expect(p.initiate(payment({ connector_version: 3 }))).rejects.toMatchObject({ code: 'indisponible' });
    expect(fake.hits.pop()!.headers['x-nk-integration']).toBeUndefined();
  });

  it('Q-PAY-24 : echec TLS (certificat refuse) avant tout octet ecrit -> indisponible, le serveur ne recoit aucun octet de la requete', async () => {
    const rec = await startTlsRecorder();
    try {
      const m = loadModel();
      const fetch = createEgressFetch(
        { allowedHosts: [`api.nokash.app:${rec.port}`], timeoutMs: 5000 },
        // The client trusts the fake NOKASH certificate authority, not the recorder's: the handshake fails.
        { resolve: (_h, _o, cb) => setImmediate(() => cb(null, [{ address: '127.0.0.1', family: 4 }])), test: { allowAddress: (ip) => ip === '127.0.0.1', ca: fake.cert } },
      );
      const c = createAggregatorClient({ code: 'nokash', version: 9, mode: 'integration', descriptor: { ...descriptorFor(rec.port) }, template: m, secrets: () => undefined, envSource: FAKE_ENV, fetch });
      const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), { knows: () => true, client: () => c, inboundCandidates: () => [], codes: () => [] });
      await expect(p.initiate(payment({ connector_version: 9 }))).rejects.toMatchObject({ code: 'garde_sortie', definitive: true });
      await new Promise((r) => setTimeout(r, 100));
      // The TCP connection was opened (the test is meaningful), yet no decrypted byte of the request arrived.
      expect(rec.connections()).toBeGreaterThan(0);
      expect(rec.received()).toBe(0);
    } finally {
      await rec.close();
    }
  });

  it('Q-PAY-24 : echec DNS -> indisponible (definitif), aucune connexion', async () => {
    const m = loadModel();
    const before = fake.hits.length;
    const fetch = createEgressFetch(
      { allowedHosts: [`api.nokash.app:${fake.port}`], timeoutMs: 5000 },
      { resolve: (_h, _o, cb) => setImmediate(() => cb(Object.assign(new Error('ENOTFOUND'), { code: 'ENOTFOUND' }), [])), test: { allowAddress: (ip) => ip === '127.0.0.1', ca: fake.cert } },
    );
    const c = createAggregatorClient({ code: 'nokash', version: 9, mode: 'integration', descriptor: descriptorFor(fake.port), template: m, secrets: () => undefined, envSource: FAKE_ENV, fetch });
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), { knows: () => true, client: () => c, inboundCandidates: () => [], codes: () => [] });
    await expect(p.initiate(payment({ connector_version: 9 }))).rejects.toMatchObject({ code: 'reseau', definitive: true });
    expect(fake.hits.length).toBe(before);
  });

  it('garde : redirection jamais suivie ; hote hors liste refuse sans connexion', async () => {
    const r = await clients.v1.call('probe', { url: '/redirect', method: 'GET' }, {}, () => 'payment.probe');
    expect(r.step).toMatchObject({ ok: false, error: 'garde_sortie', outcome: 'inconnu' });
    expect(fake.hits.some((h) => h.path.includes('meta-data'))).toBe(false);
    const before = fake.hits.length;
    const out = await clients.v1.call('probe', { url: 'https://evil.example/x', method: 'GET' }, {}, () => 'payment.probe');
    expect(out.step).toMatchObject({ error: 'garde_sortie', outcome: 'indisponible' });
    expect(fake.hits.length).toBe(before);
  });
});

describe('I-08b application : rappel signe NOKASH sur /v1/connectors/nokash/payment', () => {
  let app: NestExpressApplication;
  let http: ReturnType<typeof request>;
  let db: Client;
  let payerId: string;

  @Global()
  @Module({ providers: [{ provide: AGGREGATOR_SOURCE, useFactory: (): AggregatorSource => ({ knows: (c) => c === 'nokash', client: () => clients.v2, inboundCandidates: () => [clients.v2, clients.v1], codes: () => ['nokash'] }) }], exports: [AGGREGATOR_SOURCE] })
  class TestAggregatorSourceModule {}

  beforeAll(async () => {
    Object.assign(process.env, {
      NODE_ENV: 'test',
      DEFAULT_COUNTRY: 'CM',
      TZ: 'Africa/Douala',
      DATABASE_URL: TEST_DB,
      SCHEDULER_ENABLED: 'false',
      THROTTLE_LIMIT: '100000',
      KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
      EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
      PAYMENT_PROVIDER: 'simulator',
      PAYMENT_SIM_AUTOCONFIRM_MS: '0',
      PUBLIC_API_URL: 'https://farm.example',
    });
    delete process.env.REDIS_URL;
    delete process.env.PROVIDERS_CONFIG;
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { reloadConfig } = require('../src/config');
    const { runMigrations } = require('../src/database/data-source');
    const { AppModule } = require('../src/app.module');
    const { configureApp } = require('../src/bootstrap');
    const { runSeed } = require('../src/seed/seed');
    /* eslint-enable @typescript-eslint/no-var-requires */
    reloadConfig();
    db = new Client({ connectionString: TEST_DB });
    await db.connect();
    await db.query(RESET_SQL);
    await runMigrations(TEST_DB);
    const moduleRef = await Test.createTestingModule({ imports: [AppModule.register({ databaseUrl: appUrl(TEST_DB) }), TestAggregatorSourceModule] }).compile();
    app = moduleRef.createNestApplication<NestExpressApplication>({ rawBody: true, logger: false });
    configureApp(app);
    await app.init();
    await runSeed(app);
    http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
    payerId = (await db.query(`SELECT id FROM users ORDER BY created_at LIMIT 1`)).rows[0].id;
  });

  afterAll(async () => {
    await app?.close();
    await db?.end();
  });

  // PAY-OPEN (EF-ABO-01): one open subscription payment per payer; each test starts without one.
  beforeEach(async () => {
    await db.query(`UPDATE payments SET status = 'echoue' WHERE status IN ('initie', 'en_attente', 'a_verifier')`);
  });

  async function openPayment(version: number, method = 'orange_money'): Promise<string> {
    const id = randomUUID();
    // raw.connector as written by the checkout today (billing.settle); B-08 will read the column instead.
    await db.query(
      `INSERT INTO payments (id, payer_type, payer_id, purpose, plan, period, amount_minor, currency, method, phone, provider_ref, status, connector, connector_version, country, raw)
       VALUES ($1, 'user', $2, 'abonnement', 'pro', 'mensuel', 200, 'XAF', $3, '+237690000001', $4, 'en_attente', 'nokash', $5, 'CM', '{"connector":"nokash"}')`,
      [id, payerId, method, `NK-${id.slice(0, 8)}`, version],
    );
    return id;
  }

  const signed = (id: string, status: string, key: string, extraJson = '') => {
    // Guide v6 §8 p. 16: amount is a string, signed exactly as received.
    const body = `{"id":"NK-${id.slice(0, 8)}","amount":"200","orderId":"${id}","status":"${status}","phone":"237690000001"${extraJson}}`;
    const s = createHmac('sha256', key).update(`NK-${id.slice(0, 8)}:200:${id}:${status}:237690000001`).digest('hex');
    return { body, header: `t=${Math.floor(Date.now() / 1000)},s=${s}` };
  };
  const post = (b: { body: string; header: string }) => http.post('/v1/connectors/nokash/payment').set('content-type', 'application/json').set('hmac-signature', b.header).send(b.body);

  it('SUCCESS signe par la version retiree (paiement ouvert sous v1) : confirme, journal limite a keep_fields, une seule application', async () => {
    const id = await openPayment(1);
    const cb = signed(id, 'SUCCESS', FAKE_ENV.NOKASH_I_SPACE_KEY);
    expect((await post(cb).expect(200)).body).toEqual({ received: true });
    expect((await post(cb).expect(200)).body).toEqual({ received: true });
    const row = (await db.query(`SELECT status, raw FROM payments WHERE id = $1`, [id])).rows[0];
    expect(row.status).toBe('confirme');
    const events = row.raw.events as Array<{ body: Record<string, unknown>; source: string }>;
    expect(events).toHaveLength(1);
    expect(events[0].body).toEqual({ id: `NK-${id.slice(0, 8)}`, orderId: id, status: 'SUCCESS', amount: '200' });
    expect(JSON.stringify(row.raw)).not.toContain('237690000001');
  });

  it('cle « status » en double (echappee) : 401, paiement intact', async () => {
    const id = await openPayment(2);
    const cb = signed(id, 'FAILED', 'nouvelle-cle-FICTIVE-0123456789abcdef');
    const dup = { ...cb, body: cb.body.replace('}', ',"st\\u0061tus":"SUCCESS"}') };
    await post(dup).expect(401);
    expect((await db.query(`SELECT status FROM payments WHERE id = $1`, [id])).rows[0].status).toBe('en_attente');
  });

  it('signature fausse : 401 ; FAILED signe par la version active : echoue', async () => {
    const id = await openPayment(2);
    await post(signed(id, 'FAILED', 'mauvaise-cle-0123456789abcdef')).expect(401);
    await post(signed(id, 'FAILED', 'nouvelle-cle-FICTIVE-0123456789abcdef')).expect(200);
    expect((await db.query(`SELECT status FROM payments WHERE id = $1`, [id])).rows[0].status).toBe('echoue');
  });

  it('revue M1 : statut SUCCESS avec montant absent, "200.5", "1 000" ou 1e21 : jamais confirme (chemin du planificateur)', async () => {
    /* eslint-disable @typescript-eslint/no-var-requires */
    const { BillingService } = require('../src/billing/billing.service');
    /* eslint-enable @typescript-eslint/no-var-requires */
    const billing = app.get(BillingService);
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), { knows: () => true, client: () => clients.v1, inboundCandidates: () => [], codes: () => [] });
    for (const ref of ['NK-E2E-ABSENT', 'NK-E2E-DEC', 'NK-E2E-SPACE', 'NK-E2E-EXP']) {
      await db.query(`UPDATE payments SET status = 'echoue' WHERE status IN ('initie', 'en_attente', 'a_verifier')`);
      const id = await openPayment(1);
      const row = Object.assign(new Payment(), (await db.query(`SELECT * FROM payments WHERE id = $1`, [id])).rows[0], { provider_ref: ref, amount_minor: 200 });
      const st = await p.status(row);
      expect(st?.status).toBe('confirme');
      // Same call as PaymentOpsService.checkOne.
      const res = await billing.applyResult(
        { payment_id: id, status: st!.status },
        { source: 'statut', connector: 'nokash', body: { status: st!.raw_status }, ...(st!.amount_minor !== undefined ? { amount_minor: st!.amount_minor } : {}) },
      );
      expect(res.status).not.toBe('confirme');
      const raw = (await db.query(`SELECT raw FROM payments WHERE id = $1`, [id])).rows[0].raw;
      expect(raw.events.pop()).toMatchObject({ ignored: true, reason: 'montant' });
    }
  });

  it('montant different : confirmation ignoree (journalisee, raison montant)', async () => {
    const id = await openPayment(2);
    const key = 'nouvelle-cle-FICTIVE-0123456789abcdef';
    const body = `{"id":"NK-${id.slice(0, 8)}","amount":"150","orderId":"${id}","status":"SUCCESS","phone":"237690000001"}`;
    const s = createHmac('sha256', key).update(`NK-${id.slice(0, 8)}:150:${id}:SUCCESS:237690000001`).digest('hex');
    await post({ body, header: `t=1,s=${s}` }).expect(200);
    const row = (await db.query(`SELECT status, raw FROM payments WHERE id = $1`, [id])).rows[0];
    expect(row.status).toBe('en_attente');
    expect(row.raw.events[0]).toMatchObject({ ignored: true, reason: 'montant' });
  });
});
