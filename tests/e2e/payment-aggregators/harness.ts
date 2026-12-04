/**
 * Harnais commun des scenarios e2e des agregateurs de paiement (ADR-017, lot P1.2). PRET A BRANCHER, NON EXECUTE :
 * il suppose les routes du fragment 0.4.0 (B-03, S-04, B-04, B-06) et l'injection d'un faux agregateur (I-09).
 * Branchement (vague 2) : copier ce dossier a plat dans apps/api/test/ (les imports `./db-harness` et `../src/...`
 * sont ceux de cet emplacement) ; jest-e2e.config.js le prend alors (testRegex `test/.*\.e2e-spec\.ts$`).
 *
 * Aucun appel reseau reel : l'agregateur est un FAUX (`Sim`) branche sur le `fetchLike` de ConnectorHttp (I-09).
 * Les secrets des tests sont des valeurs aleatoires generees ici, jamais celles de NOKASH.
 */
import { randomBytes, randomUUID } from 'crypto';
import { mkdtempSync, readFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

export const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';

export type Http = ReturnType<typeof request>;
export interface Actor {
  id: string;
  phone: string;
  h: Record<string, string>;
}
export interface Stack {
  apps: NestExpressApplication[]; // plusieurs instances sur la meme base (rechargement, PA-10)
  https: Http[];
  http: Http; // instance 0
  secretsFile: string; // trousseau (PAYMENT_SECRETS_KEYRING_FILE)
  sim: Sim;
}

/** Reponse programmee du faux agregateur : classee par chemin (sans query). */
export interface SimReply {
  status: number;
  body: unknown;
  delayMs?: number;
}
export interface SimCall {
  method: string;
  url: string;
  path: string;
  headers: Record<string, string>;
  body: string;
}

/** Faux NOKASH : enregistre chaque appel sortant ; repond depuis une file par chemin, sinon REQUEST_OK. */
export class Sim {
  calls: SimCall[] = [];
  private queue = new Map<string, SimReply[]>();
  private n = 0;
  reply(path: string, ...r: SimReply[]): void {
    this.queue.set(path, [...(this.queue.get(path) ?? []), ...r]);
  }
  count(pathPart: string): number {
    return this.calls.filter((c) => c.path.includes(pathPart)).length;
  }
  reset(): void {
    this.calls = [];
    this.queue.clear();
  }
  /** Signature de fetch : a donner au ConnectorHttp (I-09). */
  fetch = async (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }): Promise<{ status: number; text(): Promise<string>; headers: { get(n: string): string | null } }> => {
    const u = new URL(url);
    this.calls.push({ method: init?.method ?? 'GET', url, path: u.pathname, headers: { ...(init?.headers ?? {}) }, body: init?.body ?? '' });
    const next = this.queue.get(u.pathname)?.shift();
    if (next?.delayMs) await new Promise((r) => setTimeout(r, next.delayMs));
    this.n += 1;
    const body = next?.body ?? { status: 'REQUEST_OK', message: 'ok', data: { id: `SIM-${this.n}`, payment_url: 'https://api.nokash.app/pay/sim' } };
    return { status: next?.status ?? 200, text: async () => JSON.stringify(body), headers: { get: () => 'application/json' } };
  };
}

/** Modele NOKASH livre (infra/providers/modeles/nokash.json), lu sur disque : un seul exemplaire de verite. */
export const NOKASH = JSON.parse(readFileSync(resolve(__dirname, '../../../infra/providers/modeles/nokash.json'), 'utf8')) as {
  fields: Array<{ name: string; env?: string }>;
  descriptor: Record<string, unknown>;
};

/** Secret factice de 32 caracteres, unique par appel. */
export const fakeSecret = (): string => randomBytes(16).toString('hex');

export async function sql(query: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

/** Remise a zero, migrations, N instances (meme base), faux agregateur branche sur chacune. */
export async function bootStack(instances = 1, extraEnv: Record<string, string> = {}): Promise<Stack> {
  const secretsFile = join(mkdtempSync(join(tmpdir(), 'rf-paykeys-')), 'keyring.json');
  Object.assign(process.env, {
    NODE_ENV: 'test',
    TZ: 'Africa/Douala',
    DATABASE_URL: TEST_DB,
    OTP_DEV_ECHO: 'true',
    SCHEDULER_ENABLED: 'false',
    THROTTLE_LIMIT: '100000',
    PACKS_DIR: resolve(__dirname, '../../../packages/params/packs'),
    KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
    EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
    PAYMENT_SECRETS_KEYRING_FILE: secretsFile,
    PAYMENT_ALLOWED_HOSTS: 'api.nokash.app',
    PAYMENT_ENV_ALLOWLIST: '',
    PAYMENT_TEMPLATES_DIR: resolve(__dirname, '../../../infra/providers/modeles'),
    ...extraEnv,
  });
  delete process.env.REDIS_URL;
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { runMigrations } = require('../src/database/data-source');
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  const s: Stack = { apps: [], https: [], http: undefined as unknown as Http, secretsFile, sim: new Sim() };
  await startApps(s, instances);
  return s;
}

/** (Re)demarre les instances SANS toucher a la base : rechargement, rotation de cle, redemarrage. */
export async function startApps(s: Stack, instances = 1): Promise<void> {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { reloadConfig } = require('../src/config');
  const { createApp, prepareRuntime } = require('../src/bootstrap');
  const { ConnectorHttp } = require('../src/connectors/connector-http');
  /* eslint-enable @typescript-eslint/no-var-requires */
  for (const a of s.apps) await a.close();
  s.apps = [];
  reloadConfig();
  for (let i = 0; i < instances; i++) {
    const app: NestExpressApplication = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
    await app.init();
    await prepareRuntime(app);
    app.get(ConnectorHttp).useFetch(s.sim.fetch); // I-09 : nom a confirmer avec integrations (requests.md)
    s.apps.push(app);
  }
  s.https = s.apps.map((a) => request(a.getHttpServer()) as unknown as Http);
  s.http = s.https[0];
}

export async function closeStack(s: Stack | undefined): Promise<void> {
  await new Promise((r) => setTimeout(r, 300));
  for (const a of s?.apps ?? []) await a.close();
}

let phoneSeq = 0;
/** Compte connecte (OTP de dev), avec ces roles de plateforme. */
export async function actor(s: Stack, platformRoles: string[] = []): Promise<Actor> {
  const phone = `+2376900810${String(++phoneSeq).padStart(2, '0')}`;
  const r1 = await s.http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await s.http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const id = r2.body.user?.id ?? (await sql('SELECT id FROM users WHERE phone = $1', [phone]))[0].id;
  if (platformRoles.length) await sql('UPDATE users SET platform_roles = $2 WHERE phone = $1', [phone, platformRoles]);
  return { id: String(id), phone, h: { authorization: `Bearer ${r2.body.access_token}` } };
}

export const admin = (s: Stack): Promise<Actor> => actor(s, ['platform_admin']);

/** Cree l'agregateur « nokash » depuis le modele (sans secret : ils se rattachent a un brouillon). */
export async function createNokash(s: Stack, by: Actor): Promise<void> {
  await s.http.post('/v1/admin/payment-aggregators').set(by.h)
    .send({ id: randomUUID(), code: 'nokash', label: 'NOKASH', source: 'modele', template_code: 'nokash' }).expect(201);
}

/** Secrets du brouillon : nom -> valeur (aleatoire). */
export async function setSecrets(s: Stack, by: Actor, version: number): Promise<Record<string, string>> {
  const values: Record<string, string> = {};
  for (const f of NOKASH.fields) {
    values[f.name] = fakeSecret();
    await s.http.put(`/v1/admin/payment-aggregators/nokash/secrets/${f.name}`).set(by.h).send({ version, value: values[f.name] }).expect(204);
  }
  return values;
}

/** Descripteur NOKASH avec ${secret:nom} a la place de ${env:...} (R6 : aucun repli sur l'environnement apres import). */
export function descriptorWithSecrets(): Record<string, unknown> {
  let text = JSON.stringify(NOKASH.descriptor);
  for (const f of NOKASH.fields) if (f.env) text = text.split(`\${env:${f.env}}`).join(`\${secret:${f.name}}`);
  return JSON.parse(text);
}

export async function createDraft(s: Stack, by: Actor, mode: 'integration' | 'production' = 'integration', mutate?: (d: any) => void): Promise<number> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const descriptor = descriptorWithSecrets();
  mutate?.(descriptor);
  const r = await s.http.post('/v1/admin/payment-aggregators/nokash/versions').set(by.h)
    .send({ id: randomUUID(), descriptor, mode }).expect(201);
  return r.body.version as number;
}

const vurl = (v: number, verb: string) => `/v1/admin/payment-aggregators/nokash/versions/${v}/${verb}`;

/** Test de connexion reussi (obligatoire avant soumission). */
export async function testConnexion(s: Stack, by: Actor, version: number, kind: 'connexion' | 'solde' | 'paiement_plafonne' = 'connexion') {
  return s.http.post('/v1/admin/payment-aggregators/nokash/tests').set(by.h)
    .send({ id: randomUUID(), kind, version, country: 'CM', method: 'mtn_momo', phone: '+237690000001', amount: { amount_minor: 200, currency: 'XAF' } });
}

export async function submit(s: Stack, by: Actor, v: number) {
  await testConnexion(s, by, v).then((r) => { if (r.status !== 200) throw new Error(`test connexion ${r.status}`); });
  return s.http.post(vurl(v, 'submit')).set(by.h).send({});
}
export const approve = (s: Stack, by: Actor, v: number) => s.http.post(vurl(v, 'approve')).set(by.h).send({});
export const activate = (s: Stack, by: Actor, v: number) => s.http.post(vurl(v, 'activate')).set(by.h).send({});

/** Cycle complet a deux administrateurs : a ecrit, pose les secrets et soumet ; b approuve et active. */
export async function goLive(s: Stack, a: Actor, b: Actor, mode: 'integration' | 'production' = 'integration', mutate?: (d: any) => void): Promise<{ version: number; secrets: Record<string, string> }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const version = await createDraft(s, a, mode, mutate);
  const secrets = await setSecrets(s, a, version);
  expectOk(await submit(s, a, version), 'submit');
  expectOk(await approve(s, b, version), 'approve');
  expectOk(await activate(s, b, version), 'activate');
  return { version, secrets };
}

/** Route CM mtn_momo / orange_money / carte vers nokash (un seul administrateur, Q-PAY-06). */
export async function routeAll(s: Stack, by: Actor, reason = 'Routage initial'): Promise<void> {
  const cur = await s.http.get('/v1/admin/payment-routing').set(by.h).expect(200);
  const routes = ['mtn_momo', 'orange_money'].map((method) => ({ country: 'CM', method, aggregator: 'nokash', priority: 1 }));
  await s.http.put('/v1/admin/payment-routing').set(by.h).send({ expected_generation: cur.body.generation, routes, reason }).expect(200);
}

export function expectOk(r: { status: number; body: unknown }, what: string): void {
  if (r.status >= 300) throw new Error(`${what} : HTTP ${r.status} ${JSON.stringify(r.body)}`);
}

/** Abonne (payeur) avec une ferme, pret pour POST /v1/subscriptions/checkout. */
export async function payer(s: Stack): Promise<Actor> {
  const a = await actor(s);
  await s.http.post('/v1/farms').set(a.h).send({ id: randomUUID(), name: 'Ferme', speculations: ['chien'], country: 'CM' }).expect(201);
  return a;
}

export const checkout = (s: Stack, by: Actor, body: Record<string, unknown> = {}) =>
  s.http.post('/v1/subscriptions/checkout').set(by.h)
    .send({ id: randomUUID(), account_type: 'user', account_id: by.id, plan: 'pro', period: 'monthly', method: 'mtn_momo', phone: '+237690000002', ...body });

/** En-tete `hmac-signature` NOKASH : HMAC-SHA256 (hex) des valeurs `fields` jointes par ':' ; `t` n'est pas signe. */
export function nokashHeader(secret: string, values: Array<string | number | null>): string {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { createHmac } = require('crypto') as typeof import('crypto');
  const s = createHmac('sha256', secret).update(values.map((v) => (v === null ? 'null' : String(v))).join(':')).digest('hex');
  return `t=${Math.floor(Date.now() / 1000)},s=${s}`;
}

/** Rappel de paiement : `rawBody` est envoye TEL QUEL (octets exacts : cle dupliquee, echappements \uXXXX). */
export function postCallback(s: Stack, rawBody: string, header: string | null, instance = 0) {
  let r = s.https[instance].post('/v1/connectors/nokash/payment').set('content-type', 'application/json');
  if (header !== null) r = r.set('hmac-signature', header);
  return r.send(rawBody);
}

/** Valeurs de la variante mobile money, dans l'ordre signe : id, amount, orderId, status, phone. */
export const mobileValues = (b: { id: string; amount: number | string; orderId: string; status: string; phone: string }) =>
  [b.id, b.amount, b.orderId, b.status, b.phone];
