/**
 * S-04 (ADR-017 D1, D2 ; EF-ABO-01, RG-PAR-04) : routes des secrets d'agregateur par l'API reelle, avec le vrai coffre de S-01.
 * - ecriture seule (204 sans corps), generation rattachee au brouillon, chiffre en base (aucune forme de la valeur), audit {nom, generation, kid} ;
 * - etat des secrets sans valeur (SecretStatusView), Cache-Control no-store ;
 * - import-env : variables declarees par le modele seulement, R6 (le brouillon passe a ${secret:}), audit des noms, idempotent ;
 * - quatre yeux : qui definit un secret d'un brouillon ne peut pas l'approuver ;
 * - trousseau : kid, compte de secrets et de versions, retirable ; cle absente -> 422 PAY-AGG-KEYRING ;
 * - droits (platform_admin ecrit, ops lit l'etat, eleveur 403, anonyme 401) ; formes invalides (422) sans echo de la valeur.
 * Toutes les valeurs sont aleatoires, generees ici : jamais un secret reel.
 */
import { randomBytes, randomUUID } from 'crypto';
import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import { Logger } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { check, OPENAPI } from './openapi-contract';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const KEYS = { k1: randomBytes(32).toString('base64'), k2: randomBytes(32).toString('base64') };
const KEYRING_DIR = mkdtempSync(join(tmpdir(), 'rf-s04-keys-'));
const KEYRING_FILE = join(KEYRING_DIR, 'keyring.json');
const KEYRING_TEXT = JSON.stringify({ format: 'rf-keyring-v1', active: 'k1', keys: [{ kid: 'k1', key: KEYS.k1 }, { kid: 'k2', key: KEYS.k2 }] });
writeFileSync(KEYRING_FILE, KEYRING_TEXT);
chmodSync(KEYRING_FILE, 0o400);

const TEMPLATES = mkdtempSync(join(tmpdir(), 'rf-s04-templates-'));
writeFileSync(
  join(TEMPLATES, 'demo.json'),
  JSON.stringify({
    template: { code: 'demo', version: '1.0.0', label: 'Demo', hosts: ['agg.example'], default_code: 'demo', modes: ['integration', 'production'] },
    fields: [
      { name: 'api_key', kind: 'secret', label: 'Cle', required: true, min_length: 16, env: 'S04_DEMO_API_KEY' },
      { name: 'hdr_key', kind: 'secret', label: 'En-tete', required: true, min_length: 16 },
      { name: 'deny_key', kind: 'secret', label: 'Variable de l application', required: false, min_length: 16, env: 'JWT_S04_TEST' },
      { name: 'other_key', kind: 'secret', label: 'Hors liste', required: false, min_length: 16, env: 'OTHER_S04_KEY' },
      { name: 'country', kind: 'param', label: 'Pays', required: false },
    ],
    secret_paths: ['payment.initiate.headers.*', 'inbound_auth.value'],
    // A descriptor the complete validator (I-06) accepts: callback key, webhook, explicit outcome classes (N3, X3).
    descriptor: {
      base_url: 'https://agg.example/api',
      inbound_auth: { type: 'header', name: 'x-agg-key', value: '${secret:hdr_key}' },
      payment: {
        methods: { orange_money: {} },
        initiate: {
          url: '/pay', headers: { 'x-key': '${env:S04_DEMO_API_KEY}', 'x-hdr': '${secret:hdr_key}' }, result: { ref: 'id' },
          outcome: { path: 'code', rules: [{ match: { equals: 'OK' }, class: 'accepte' }], default: 'inconnu' },
        },
        webhook: { status: 'status', payment_id: 'reference', status_map: { OK: 'confirme' }, amount_minor: 'amount' },
      },
    },
  }),
);

const ENV_VALUE = randomBytes(20).toString('hex'); // 40 caracteres, valeur de la variable declaree par le modele
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
  PAYMENT_TEMPLATES_DIR: TEMPLATES,
  PAYMENT_ALLOWED_HOSTS: 'agg.example',
  PAYMENT_SECRETS_KEYRING_FILE: KEYRING_FILE,
  PUBLIC_API_URL: 'https://farm.example',
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
  S04_DEMO_API_KEY: ENV_VALUE,
  PAYMENT_ENV_ALLOWLIST: 'S04_*,JWT_S04_TEST',
  JWT_S04_TEST: randomBytes(20).toString('hex'),
  OTHER_S04_KEY: randomBytes(20).toString('hex'),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { PaymentSecretsService } = require('../src/billing/aggregators/secrets.service');
const { AggregatorService } = require('../src/billing/aggregators/aggregator.service');
const { Keyring, SecretBox } = require('../src/common/security/secret-box');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let db: Client;
type Who = { token: string; id: string };
let A: Who; // auteur (platform_admin)
let B: Who; // approbateur (platform_admin)
let C: Who; // pose un secret (platform_admin)
let D: Who; // tiers independant (platform_admin)
let OPS: Who;
let FARMER: Who;
const API = '/v1/admin/payment-aggregators';
const CODE = 'demo';
const aggId = randomUUID();
const as = (w: Who) => ({ authorization: `Bearer ${w.token}` });
const box = new SecretBox(Keyring.fromJson(KEYRING_TEXT));

/** Formes sous lesquelles une valeur secrete ne doit apparaitre nulle part. */
const forms = (v: string): string[] => [
  v, v.toUpperCase(), v.toLowerCase(), v.slice(0, 12), v.slice(-12), encodeURIComponent(v), Buffer.from(v).toString('base64'),
  Buffer.from(v).toString('base64url'), Buffer.from(v).toString('hex'), JSON.stringify(v).slice(1, -1),
];
const hidden = (haystack: unknown, values: string[]) => {
  const text = typeof haystack === 'string' ? haystack : JSON.stringify(haystack);
  for (const v of values) for (const f of forms(v)) expect(text).not.toContain(f);
};
const rule = (r: { body: { error?: { details?: { rule?: string } } } }) => r.body.error?.details?.rule;
const value = () => `${randomBytes(18).toString('base64url')}Zz`; // 26 caracteres, assez longs pour un indice

async function login(phone: string, roles: string[] = []): Promise<Who> {
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const w = { token: r2.body.access_token as string, id: r2.body.user.id as string };
  await db.query(`UPDATE users SET platform_roles = $2 WHERE id = $1`, [w.id, `{${roles.join(',')}}`]);
  return w;
}

const versionId = async (n: number) => (await db.query(`SELECT id FROM payment_aggregator_versions WHERE aggregator_id = $1 AND version = $2`, [aggId, n])).rows[0].id as string;
const secretsRows = async () => (await db.query(`SELECT name, generation, version_id, source, kid, envelope, hint, set_by FROM payment_aggregator_secrets WHERE aggregator_id = $1 ORDER BY name, generation`, [aggId])).rows;
const auditRows = async () => (await db.query(`SELECT action, actor_id, diff FROM audit_log WHERE entity = 'payment_aggregator' AND entity_id = $1 ORDER BY at, id`, [aggId])).rows;
const conforms = (name: string, body: unknown) => check(body, { $ref: `#/components/schemas/${name}` });
const put = (who: Who, name: string, body: Record<string, unknown>) => http.put(`${API}/${CODE}/secrets/${name}`).set(as(who)).send(body);
const importEnv = (who: Who, body: Record<string, unknown>) => http.post(`${API}/${CODE}/secrets/import-env`).set(as(who)).send(body);

async function recordConnexion(n: number) {
  const sha256 = (await http.get(`${API}/${CODE}/versions/${n}`).set(as(A)).expect(200)).body.sha256 as string;
  await db.query(
    `INSERT INTO payment_aggregator_tests (aggregator_id, version_id, kind, passed, sha256, ran_by, steps) VALUES ($1, $2, 'connexion', true, $3, $4, $5)`,
    [aggId, await versionId(n), sha256, A.id, JSON.stringify([{ name: 'probe', ok: true, http_status: 200, outcome: 'accepte' }])],
  );
}

const written: string[] = []; // toutes les valeurs envoyees : aucune ne doit ressortir

beforeAll(async () => {
  const fragment = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', 'docs', 'contracts', 'paiement-agregateurs.openapi.json'), 'utf8'));
  Object.assign(OPENAPI.components.schemas, fragment.components.schemas);
  reloadConfig();
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  A = await login('+237690041001', ['platform_admin']);
  B = await login('+237690041002', ['platform_admin']);
  C = await login('+237690041003', ['platform_admin']);
  D = await login('+237690041006', ['platform_admin']);
  OPS = await login('+237690041004', ['ops']);
  FARMER = await login('+237690041005');
  // Verrou fail-closed (revue M1) : soumission et activation exigent le validateur COMPLET (I-06, pas encore lie). Ce fichier eprouve
  // les secrets : il marque complet le validateur lie, memes controles. Le verrou lui-meme : sec-paiement-s03.e2e-spec.ts.
  const agg = app.get(AggregatorService) as { validator: { validate: (d: unknown, c: unknown) => unknown } };
  const bound = agg.validator;
  agg.validator = { isComplete: true, validate: (d, c) => bound.validate(d, c) } as typeof bound;
  await http.post(API).set(as(A)).send({ id: aggId, code: CODE, label: 'Demo', source: 'modele', template_code: 'demo' }).expect(201);
});

afterAll(async () => {
  await app?.close();
  await db?.end();
});

describe('S-04 droits (EF-ABO-01) : ecriture platform_admin, lecture de l etat platform_admin ou ops', () => {
  it('ops, eleveur, anonyme : 403/401 sur toute ecriture et sur le trousseau ; ops lit l etat', async () => {
    const body = { version: 1, value: value() };
    for (const who of [OPS, FARMER]) {
      await put(who, 'hdr_key', body).expect(403);
      await importEnv(who, { version: 1, names: ['api_key'] }).expect(403);
      await http.get('/v1/admin/payment-secrets/keyring').set(as(who)).expect(403);
    }
    await http.put(`${API}/${CODE}/secrets/hdr_key`).send(body).expect(401);
    await http.post(`${API}/${CODE}/secrets/import-env`).send({ version: 1, names: ['api_key'] }).expect(401);
    await http.get('/v1/admin/payment-secrets/keyring').expect(401);
    await http.get(`${API}/${CODE}/secrets`).expect(401);
    await http.get(`${API}/${CODE}/secrets`).set(as(FARMER)).expect(403);
    await http.get(`${API}/${CODE}/secrets`).set(as(OPS)).expect(200);
    expect(await secretsRows()).toEqual([]);
  });
});

describe('S-04 formes invalides : 422/404 sans jamais renvoyer la valeur', () => {
  it('nom, champ inconnu, version, longueur, caracteres de controle, espaces, agregateur ou version inconnus', async () => {
    const v = value();
    written.push(v);
    const cases: Array<[() => request.Test, number, string?]> = [
      [() => put(A, 'Bad-Name', { version: 1, value: v }), 422],
      [() => put(A, 'inconnu', { version: 1, value: v }), 422, 'PAY-AGG-SECRET-FORMAT'],
      [() => put(A, 'hdr_key', { version: 1, value: v, extra: 1 }), 422],
      [() => put(A, 'hdr_key', { version: 0, value: v }), 422],
      [() => put(A, 'hdr_key', { version: 1 }), 422],
      [() => put(A, 'hdr_key', { version: 1, value: 'x'.repeat(4097) }), 422],
      [() => put(A, 'hdr_key', { version: 1, value: v.slice(0, 15) }), 422, 'PAY-AGG-SECRET-FORMAT'],
      [() => put(A, 'hdr_key', { version: 1, value: `${v}\n` }), 422, 'PAY-AGG-SECRET-FORMAT'],
      [() => put(A, 'hdr_key', { version: 1, value: ` ${v}` }), 422, 'PAY-AGG-SECRET-FORMAT'],
      [() => put(A, 'hdr_key', { version: 99, value: v }), 404],
      [() => http.put(`${API}/inconnu/secrets/hdr_key`).set(as(A)).send({ version: 1, value: v }), 404],
      [() => importEnv(A, { version: 1, names: [] }), 422],
      [() => importEnv(A, { version: 1, names: ['Bad-Name'] }), 422],
      [() => importEnv(A, { version: 99, names: ['api_key'] }), 404],
      // M2 : le brouillon lit encore api_key par ${env:} : un PUT creerait une generation que la soumission ne figerait pas.
      [() => put(A, 'api_key', { version: 1, value: v }), 422, 'PAY-AGG-ENV-FORBIDDEN'],
      // PAY-SEC-11 : variable declaree par le modele mais de l'application (liste noire) ou hors PAYMENT_ENV_ALLOWLIST.
      [() => importEnv(A, { version: 1, names: ['deny_key'] }), 422, 'PAY-AGG-ENV-FORBIDDEN'],
      [() => importEnv(A, { version: 1, names: ['other_key'] }), 422, 'PAY-AGG-ENV-FORBIDDEN'],
    ];
    for (const [call, status, r] of cases) {
      const res = await call();
      expect(res.status).toBe(status);
      if (r) expect(rule(res)).toBe(r);
      hidden(res.body, [v]);
    }
    const short = await put(A, 'hdr_key', { version: 1, value: v.slice(0, 15) });
    expect(short.body.error.details).toMatchObject({ reason: 'trop_court', min_length: 16 });
    expect((await put(A, 'api_key', { version: 1, value: v })).body.error.details).toEqual({ rule: 'PAY-AGG-ENV-FORBIDDEN', name: 'api_key', variables: ['S04_DEMO_API_KEY'] });
    const deny = await importEnv(A, { version: 1, names: ['deny_key'] });
    expect(deny.body.error.details).toMatchObject({ variables: ['JWT_S04_TEST'] });
    hidden(deny.body, [process.env.JWT_S04_TEST as string, process.env.OTHER_S04_KEY as string]);
    expect(await secretsRows()).toEqual([]);
  });

  it('R3 : une valeur deja ecrite en clair dans le brouillon est refusee (PAY-AGG-LITERAL-SECRET), chemin cite, valeur jamais', async () => {
    const v = value();
    written.push(v);
    const d = (await http.get(`${API}/${CODE}/versions/1`).set(as(A)).expect(200)).body.descriptor;
    await http.put(`${API}/${CODE}/versions/1`).set(as(A)).send({ descriptor: { ...d, label: `Demo ${v}` } }).expect(200);
    const r = await put(A, 'hdr_key', { version: 1, value: v }).expect(422);
    expect(rule(r)).toBe('PAY-AGG-LITERAL-SECRET');
    expect(r.body.error.details.paths).toEqual(['label']);
    hidden(r.body, [v]);
    await http.put(`${API}/${CODE}/versions/1`).set(as(A)).send({ descriptor: d, mode: 'integration' }).expect(200);
    expect(await secretsRows()).toEqual([]);
  });
});

describe('S-04 ecriture seule (ADR-017 D2)', () => {
  let v1: string;
  let v2: string;
  it('204 sans corps ; generation 1 rattachee au brouillon ; chiffree (le coffre l ouvre, aucune forme en base) ; indice ; audit {nom, generation, kid}', async () => {
    v1 = value();
    written.push(v1);
    const r = await put(A, 'hdr_key', { version: 1, value: v1 }).expect(204);
    expect(r.text).toBe('');
    const rows = await secretsRows();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ name: 'hdr_key', generation: 1, version_id: await versionId(1), source: 'magasin', kid: 'k1', hint: v1.slice(-4), set_by: A.id });
    hidden(rows[0].envelope, [v1]);
    expect(box.open({ aggregatorId: aggId, name: 'hdr_key', generation: 1 }, { kid: rows[0].kid, envelope: rows[0].envelope })).toBe(v1);
    const audit = (await auditRows()).filter((x) => x.action === 'secret_defini');
    expect(audit).toHaveLength(1);
    expect(audit[0].actor_id).toBe(A.id);
    expect(audit[0].diff).toEqual({ nom: 'hdr_key', generation: 1, kid: 'k1' });
  });

  it('une nouvelle valeur = une nouvelle generation (2), la precedente reste (aucune suppression, aucun UPDATE)', async () => {
    v2 = value();
    written.push(v2);
    await put(A, 'hdr_key', { version: 1, value: v2 }).expect(204);
    expect((await secretsRows()).map((x) => x.generation)).toEqual([1, 2]);
  });

  it('etat : SecretStatusView sans valeur, no-store ; api_key lue de l environnement (avant import), hdr_key en attente (generation 2)', async () => {
    const r = await http.get(`${API}/${CODE}/secrets`).set(as(OPS)).expect(200);
    expect(r.headers['cache-control']).toBe('no-store');
    for (const item of r.body.data) expect(conforms('SecretStatusView', item)).toEqual([]);
    const by = Object.fromEntries(r.body.data.map((x: { name: string }) => [x.name, x]));
    expect(by.api_key).toMatchObject({ defined: true, source: 'env', generation: null, pending_generation: null, hint: null });
    expect(by.hdr_key).toMatchObject({ defined: true, source: 'magasin', generation: null, pending_generation: 2, kid: 'k1', set_by: A.id, hint: v2.slice(-4) });
    const sansIndice = JSON.stringify(r.body).replace(/"hint":"[^"]{4}"/g, '');
    hidden(sansIndice, [v1, v2, ENV_VALUE]);
  });
});

describe('S-04 import-env (R6, Q-PAY-19) : variables declarees seulement, le brouillon passe a ${secret:}, audit des noms', () => {
  it('nom sans variable declaree par le modele : 422 PAY-AGG-ENV-MISSING (non_declaree), rien n est ecrit', async () => {
    const r = await importEnv(A, { version: 1, names: ['hdr_key'] }).expect(422);
    expect(rule(r)).toBe('PAY-AGG-ENV-MISSING');
    expect(r.body.error.details).toMatchObject({ missing: ['hdr_key'], reason: 'non_declaree' });
  });

  it('variable absente : 422 PAY-AGG-ENV-MISSING avec le NOM de la variable, jamais une valeur ; rien n est ecrit', async () => {
    delete process.env.S04_DEMO_API_KEY;
    try {
      const r = await importEnv(A, { version: 1, names: ['api_key'] }).expect(422);
      expect(rule(r)).toBe('PAY-AGG-ENV-MISSING');
      expect(r.body.error.details).toMatchObject({ missing: ['api_key'], variables: ['S04_DEMO_API_KEY'], reason: 'absente' });
    } finally {
      process.env.S04_DEMO_API_KEY = ENV_VALUE;
    }
    expect((await secretsRows()).filter((x) => x.name === 'api_key')).toEqual([]);
  });

  it('import : 200, etat sans valeur ; generation source env rattachee au brouillon ; ${env:} remplace par ${secret:api_key} ; audit secret_importe {nom, generation, kid}', async () => {
    const r = await importEnv(C, { version: 1, names: ['api_key', 'api_key'] }).expect(200);
    for (const item of r.body.data) expect(conforms('SecretStatusView', item)).toEqual([]);
    expect(r.body.data.find((x: { name: string }) => x.name === 'api_key')).toMatchObject({ defined: true, source: 'env', pending_generation: 1, set_by: C.id });
    hidden(JSON.stringify(r.body).replace(/"hint":"[^"]{4}"/g, ''), [ENV_VALUE]);
    const rows = (await secretsRows()).filter((x) => x.name === 'api_key');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ generation: 1, source: 'env', version_id: await versionId(1), set_by: C.id });
    expect(box.open({ aggregatorId: aggId, name: 'api_key', generation: 1 }, { kid: rows[0].kid, envelope: rows[0].envelope })).toBe(ENV_VALUE);
    const d = (await http.get(`${API}/${CODE}/versions/1`).set(as(A)).expect(200)).body.descriptor;
    expect(d.payment.initiate.headers['x-key']).toBe('${secret:api_key}');
    expect(JSON.stringify(d)).not.toContain('${env:');
    const audit = await auditRows();
    expect(audit.filter((x) => x.action === 'secret_importe').map((x) => x.diff)).toEqual([{ nom: 'api_key', generation: 1, kid: 'k1' }]);
    expect(audit.filter((x) => x.action === 'brouillon_modifie' && x.diff.references)).toEqual([expect.objectContaining({ actor_id: C.id, diff: { version: 1, references: ['api_key'] } })]);
  });

  it('rejeu : 200, aucune nouvelle generation (POST idempotent) ; un rejeu sans effet ne rend personne editeur', async () => {
    await importEnv(C, { version: 1, names: ['api_key'] }).expect(200);
    await importEnv(D, { version: 1, names: ['api_key'] }).expect(200);
    expect((await secretsRows()).filter((x) => x.name === 'api_key')).toHaveLength(1);
    expect((await http.get(`${API}/${CODE}/versions/1`).set(as(A)).expect(200)).body.editors).not.toContain(D.id);
  });

  it('audit_log de l agregateur : aucune valeur ni forme encodee', async () => {
    hidden(await auditRows(), [...written, ENV_VALUE]);
  });
});

describe('S-04 quatre yeux (RG-PAR-04) : qui definit un secret compte comme editeur', () => {
  it('C a importe un secret du brouillon : il figure parmi les editeurs et ne peut pas approuver ; B approuve puis active', async () => {
    const v = await http.get(`${API}/${CODE}/versions/1`).set(as(A)).expect(200);
    expect(v.body.editors).toEqual(expect.arrayContaining([A.id, C.id]));
    await recordConnexion(1);
    await http.post(`${API}/${CODE}/versions/1/submit`).set(as(A)).expect(200);
    const r = await http.post(`${API}/${CODE}/versions/1/approve`).set(as(C)).send({}).expect(422);
    expect(rule(r)).toBe('PAY-AGG-4YEUX');
    // Le declencheur des versions le refuse aussi, meme en contournant le service.
    await expect(db.query(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2, approved_at = now() WHERE id = $1`, [await versionId(1), C.id])).rejects.toThrow(/quatre yeux/);
    await http.post(`${API}/${CODE}/versions/1/approve`).set(as(B)).send({}).expect(200);
    await http.post(`${API}/${CODE}/versions/1/activate`).set(as(B)).send({ reason: 'mise en service e2e' }).expect(200);
  });

  it('un secret ne se rattache qu a un brouillon : 409 PAY-AGG-STATE sur une version active (PUT et import-env)', async () => {
    const r = await put(A, 'hdr_key', { version: 1, value: value() }).expect(409);
    expect(rule(r)).toBe('PAY-AGG-STATE');
    expect(rule(await importEnv(A, { version: 1, names: ['api_key'] }).expect(409))).toBe('PAY-AGG-STATE');
  });

  it('apres activation : generation en vigueur = celle figee par la version, plus rien en attente', async () => {
    const r = await http.get(`${API}/${CODE}/secrets`).set(as(A)).expect(200);
    const by = Object.fromEntries(r.body.data.map((x: { name: string }) => [x.name, x]));
    expect(by.api_key).toMatchObject({ generation: 1, pending_generation: null, source: 'env' });
    expect(by.hdr_key).toMatchObject({ generation: 2, pending_generation: null, source: 'magasin' });
  });

  it('nouveau brouillon : B y definit un secret et devient editeur (refuse) ; C, auteur d un secret fige, aussi ; un tiers approuve', async () => {
    await http.post(`${API}/${CODE}/versions`).set(as(A)).send({ id: randomUUID() }).expect(201);
    const v = value();
    written.push(v);
    await put(B, 'hdr_key', { version: 2, value: v }).expect(204);
    expect((await http.get(`${API}/${CODE}/versions/2`).set(as(A)).expect(200)).body.editors).toEqual(expect.arrayContaining([A.id, B.id]));
    await recordConnexion(2);
    await http.post(`${API}/${CODE}/versions/2/submit`).set(as(A)).expect(200);
    expect(rule(await http.post(`${API}/${CODE}/versions/2/approve`).set(as(B)).send({}).expect(422))).toBe('PAY-AGG-4YEUX');
    // C a importe api_key (generation figee par la version 2) : il en est auteur, lui non plus ne peut pas approuver.
    expect(rule(await http.post(`${API}/${CODE}/versions/2/approve`).set(as(C)).send({}).expect(422))).toBe('PAY-AGG-4YEUX');
    await http.post(`${API}/${CODE}/versions/2/approve`).set(as(D)).send({}).expect(200);
  });
});

describe('S-04 trousseau (ADR-017 D1)', () => {
  it('kid actif, compte de secrets et de versions par kid ; la cle active n est jamais retirable ; une cle chargee inutilisee l est', async () => {
    const r = await http.get('/v1/admin/payment-secrets/keyring').set(as(A)).expect(200);
    expect(conforms('KeyringView', r.body)).toEqual([]);
    expect(r.headers['cache-control']).toBe('no-store');
    expect(r.body.active_kid).toBe('k1');
    const k1 = r.body.keys.find((k: { kid: string }) => k.kid === 'k1');
    const k2 = r.body.keys.find((k: { kid: string }) => k.kid === 'k2');
    expect(k1).toEqual({ kid: 'k1', loaded: true, secrets: 4, versions: 2, removable: false });
    expect(k2).toEqual({ kid: 'k2', loaded: true, secrets: 0, versions: 0, removable: true });
    expect(JSON.stringify(r.body)).not.toContain(KEYS.k1);
    expect(JSON.stringify(r.body)).not.toContain(KEYS.k2);
  });

  it('cle maitresse absente (agregateur deja actif, neutralisee ensuite) : 422 PAY-AGG-KEYRING, rien n est ecrit ; la vue montre les kid encore utilises, non charges', async () => {
    // D'abord activer la version 2 et ouvrir la 3 AVEC le coffre ; seulement ensuite le neutraliser.
    await http.post(`${API}/${CODE}/versions/2/activate`).set(as(D)).send({ reason: 'e2e' }).expect(200);
    await http.post(`${API}/${CODE}/versions`).set(as(A)).send({ id: randomUUID() }).expect(201);
    const svc = app.get(PaymentSecretsService) as unknown as { box: unknown };
    const saved = svc.box;
    svc.box = null;
    try {
      const before = (await secretsRows()).length;
      const v = value();
      written.push(v);
      expect(rule(await put(A, 'hdr_key', { version: 3, value: v }).expect(422))).toBe('PAY-AGG-KEYRING');
      expect((await secretsRows()).length).toBe(before);
      const k = await http.get('/v1/admin/payment-secrets/keyring').set(as(A)).expect(200);
      expect(k.body.active_kid).toBeNull();
      expect(k.body.keys).toEqual([{ kid: 'k1', loaded: false, secrets: 4, versions: 2, removable: false }]);
    } finally {
      svc.box = saved;
    }
  });
});

describe('S-04 import unique (R6) : un nom deja au magasin ne se reimporte pas', () => {
  it('nom deja en vigueur (importe pour la version 1) : 409 PAY-AGG-STATE deja_au_magasin sur le brouillon 3', async () => {
    const r = await importEnv(A, { version: 3, names: ['api_key'] }).expect(409);
    expect(r.body.error.details).toMatchObject({ rule: 'PAY-AGG-STATE', reason: 'deja_au_magasin', names: ['api_key'] });
  });

  it('generation « magasin » deja rattachee au brouillon : 409 (un import ne la remplace pas en silence)', async () => {
    const id = randomUUID();
    await http.post(API).set(as(A)).send({ id, code: 'demo2', label: 'Demo 2', source: 'modele', template_code: 'demo' }).expect(201);
    const d = (await http.get(`${API}/demo2/versions/1`).set(as(A)).expect(200)).body.descriptor;
    d.payment.initiate.headers['x-key'] = '${secret:api_key}';
    await http.put(`${API}/demo2/versions/1`).set(as(A)).send({ descriptor: d }).expect(200);
    const v = value();
    written.push(v);
    await http.put(`${API}/demo2/secrets/api_key`).set(as(A)).send({ version: 1, value: v }).expect(204);
    const r = await http.post(`${API}/demo2/secrets/import-env`).set(as(A)).send({ version: 1, names: ['api_key'] }).expect(409);
    expect(r.body.error.details).toMatchObject({ reason: 'deja_au_magasin' });
    expect((await db.query(`SELECT count(*)::int AS n FROM payment_aggregator_secrets WHERE aggregator_id = $1`, [id])).rows[0].n).toBe(1);
  });
});

describe('S-04 aucune valeur dans les journaux de l application (logger actif)', () => {
  const captured: string[] = [];
  const capture = (...a: unknown[]) => void captured.push(a.map((x) => (x instanceof Error ? `${x.message}\n${x.stack}` : String(x))).join(' '));
  beforeAll(() => app.useLogger({ log: capture, error: capture, warn: capture, debug: capture, verbose: capture, fatal: capture }));
  afterAll(() => Logger.overrideLogger(false));

  it('ecriture, refus et import : aucun journal ni sortie ne contient une valeur ou une forme encodee', async () => {
    const out: string[] = [];
    const spies = [process.stdout, process.stderr].map((w) =>
      jest.spyOn(w, 'write').mockImplementation(((chunk: string | Uint8Array) => {
        out.push(String(chunk));
        return true;
      }) as never),
    );
    const v = value();
    written.push(v);
    try {
      await put(A, 'hdr_key', { version: 3, value: v }).expect(204);
      await put(A, 'hdr_key', { version: 3, value: `${v}\u0007` }).expect(422);
      await put(A, 'inconnu', { version: 3, value: v }).expect(422);
      await http.put(`${API}/${CODE}/secrets/hdr_key`).set(as(A)).set('content-type', 'application/json').send(`{"version":3,"value":"${v}`).expect(422);
    } finally {
      spies.forEach((x) => x.mockRestore());
    }
    hidden([...out, ...captured].join('\n'), [v, ENV_VALUE]);
    hidden(await auditRows(), [...written, ENV_VALUE]);
  });

  it('erreur interne (coffre qui leve une erreur inconnue) : 500 journalise AVEC sa pile, sans la valeur', async () => {
    const svc = app.get(PaymentSecretsService) as unknown as { box: unknown };
    const saved = svc.box as { keyring: unknown };
    svc.box = { keyring: saved.keyring, seal: () => { throw new Error('panne inattendue du coffre'); } };
    const v = value();
    captured.length = 0;
    try {
      const r = await put(A, 'hdr_key', { version: 3, value: v }).expect(500);
      hidden(r.body, [v]);
    } finally {
      svc.box = saved;
    }
    const text = captured.join('\n');
    expect(text).toContain('panne inattendue du coffre'); // preuve que le journal est actif et que la pile est ecrite
    expect(text).toMatch(/at .*secrets\.service/);
    hidden(text, [v]);
  });
});
