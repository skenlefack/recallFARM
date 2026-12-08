/**
 * Demarrage commun des e2e de securite des agregateurs de paiement (S-03) : base remise a zero, migrations, API, trousseau
 * de test (cles aleatoires en memoire, fichier 0400 temporaire), modele « demo » et administrateurs. Aucune valeur reelle.
 * Les variables d'environnement sont posees AVANT le premier require de src/ (la configuration les lit au chargement).
 */
import { randomBytes } from 'crypto';
import { chmodSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

export const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
export const API = '/v1/admin/payment-aggregators';

/** Modele de test : un secret importable (variable declaree), un secret de rappel, un parametre. */
export const S03_TEMPLATE = {
  fields: [
    { name: 'api_key', kind: 'secret' as const, label: 'Cle', required: true, min_length: 16, env: 'S03_API_KEY' },
    { name: 'hook_key', kind: 'secret' as const, label: 'Cle de rappel', required: true, min_length: 16 },
    { name: 'country', kind: 'param' as const, label: 'Pays', required: false },
  ],
  secret_paths: ['payment.*.headers.x-key', 'auth.client_secret', 'inbound_auth.secret'],
};

/**
 * Descripteur valide pour le validateur I-06 (verifie par les tests) : hote en clair dans PAYMENT_ALLOWED_HOSTS, references aux
 * seuls chemins de secret, rappel signe par champs (hmac_fields), sonde sans argent.
 */
export function s03Descriptor(): Record<string, unknown> {
  return {
    base_url: 'https://agg.example/api',
    auth: { type: 'none' },
    inbound_auth: {
      type: 'hmac_fields', algo: 'sha256', secret: '${secret:hook_key}', encoding: 'hex', header: 'x-sig', separator: ':', missing: 'null',
      variants: [{ name: 'tous', fields: ['id', 'amount', 'status'], methods: ['orange_money'] }],
    },
    payment: {
      methods: { orange_money: {} },
      initiate: { method: 'POST', url: '/pay', format: 'json', headers: { 'x-key': '${secret:api_key}' }, body: { amount: '{{amount}}', ref: '{{reference}}' }, result: { ref: 'data.id' }, outcome: { path: 'status', rules: [{ match: { equals: 'OK' }, class: 'accepte' }], default: 'inconnu' } },
      webhook: { ref: 'id', status: 'status', status_map: { SUCCESS: 'confirme', FAILED: 'echoue' }, amount_minor: 'amount', keep_fields: ['id', 'status', 'amount'] },
      probe: { method: 'GET', url: '/probe', headers: { 'x-key': '${secret:api_key}' }, outcome: { path: 'status', rules: [{ match: { equals: 'OK' }, class: 'accepte' }], default: 'inconnu' } },
    },
  };
}

export type Who = { token: string; id: string };

export interface SecStack {
  app: NestExpressApplication;
  http: ReturnType<typeof request>;
  db: Client;
  login(phone: string, roles?: string[]): Promise<Who>;
  close(): Promise<void>;
}

/** Valeur aleatoire (26 caracteres), jamais un secret reel. */
export const randomSecret = (): string => `${randomBytes(18).toString('base64url')}Zz`;
export const as = (w: Who) => ({ authorization: `Bearer ${w.token}` });
export const rule = (r: { body: { error?: { details?: { rule?: string } } } }): string | undefined => r.body.error?.details?.rule;

/** Formes sous lesquelles une valeur secrete ne doit apparaitre nulle part (brute, casse, tronquee, encodee). */
export function secretForms(v: string): string[] {
  return [
    v, v.toUpperCase(), v.toLowerCase(), v.slice(0, 10), v.slice(-10), encodeURIComponent(v), encodeURIComponent(encodeURIComponent(v)),
    Buffer.from(v).toString('base64'), Buffer.from(v).toString('base64url'), Buffer.from(v).toString('hex'), Buffer.from(v).toString('hex').toUpperCase(),
    JSON.stringify(v).slice(1, -1),
  ];
}

/** Options of the stack (not environment variables). */
export interface SecStackOptions {
  /**
   * Since TRIAL_STARTER is bound to TrialService (BE-02), `otp/verify` starts the trial of an account it CREATES (source otp_verify, contract
   * x-trial-start) whenever TRIAL_HASH_PEPPER is set. The suites that exercise TrialService or the rights engine themselves need an authenticated
   * account whose trial does not exist yet (the state of a fixture account before any trigger): with `loginWithoutTrial`, `login` removes, for an
   * account created BY THIS LOGIN only, the trial_grants row and the trial subscription that otp/verify has just written, and forgets the cached rights.
   * An account that already existed is never touched. The automatic start itself is proven by test/trial-starter.e2e-spec.ts.
   */
  loginWithoutTrial?: boolean;
}

export async function bootSecStack(extraEnv: Record<string, string> = {}, options: SecStackOptions = {}): Promise<SecStack> {
  const dir = mkdtempSync(join(tmpdir(), 'rf-s03-'));
  const keyring = join(dir, 'keyring.json');
  writeFileSync(keyring, JSON.stringify({ format: 'rf-keyring-v1', active: 'k1', keys: [{ kid: 'k1', key: randomBytes(32).toString('base64') }] }));
  chmodSync(keyring, 0o400);
  const templates = mkdtempSync(join(tmpdir(), 'rf-s03-tpl-'));
  writeFileSync(
    join(templates, 'demo.json'),
    JSON.stringify({
      template: { code: 'demo', version: '1.0.0', label: 'Demo', hosts: ['agg.example'], default_code: 'demo', modes: ['integration', 'production'] },
      fields: S03_TEMPLATE.fields,
      secret_paths: S03_TEMPLATE.secret_paths,
      descriptor: s03Descriptor(),
    }),
  );
  Object.assign(process.env, {
    NODE_ENV: 'test',
    TZ: 'Africa/Douala',
    DATABASE_URL: TEST_DB,
    OTP_DEV_ECHO: 'true',
    SCHEDULER_ENABLED: 'false',
    THROTTLE_LIMIT: '100000',
    PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
    PAYMENT_TEMPLATES_DIR: templates,
    PAYMENT_ALLOWED_HOSTS: 'agg.example',
    PAYMENT_ENV_ALLOWLIST: 'S03_*',
    PAYMENT_SECRETS_KEYRING_FILE: keyring,
    PUBLIC_API_URL: 'https://farm.example',
    KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
    EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
    ...extraEnv,
  });
  delete process.env.REDIS_URL;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { reloadConfig } = require('../src/config');
  const { runMigrations } = require('../src/database/data-source');
  const { createApp } = require('../src/bootstrap');
  const { runSeed } = require('../src/seed/seed');
  /* eslint-enable @typescript-eslint/no-var-requires */
  reloadConfig();
  const db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  const app: NestExpressApplication = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  // The stack starts with the fail-closed lock ON (revue S-04 M1): the bound validator keeps its checks but declares itself incomplete, so
  // submit and activate answer PAY-AGG-VALIDATOR-INCOMPLETE until a test lifts it with `markValidatorComplete`. In production the complete
  // validator (I-06) declares `isComplete = true` itself.
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const aggregators = app.get(require('../src/billing/aggregators/aggregator.service').AggregatorService) as { validator: { isComplete?: boolean; validate: (d: unknown, c: unknown) => unknown } };
  const complete = aggregators.validator;
  aggregators.validator = { isComplete: false, validate: (d, c) => complete.validate(d, c) };
  const http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const entitlements = app.get(require('../src/billing/entitlements.service').EntitlementsService) as { invalidate(type: 'user', id: string): void };
  // Only what otp/verify writes for a NEW account (BE-02): its trial_grants row (source otp_verify) and its trial subscription row.
  const removeLoginTrial = async (userId: string): Promise<void> => {
    await db.query(`DELETE FROM trial_grants WHERE user_id = $1 AND source = 'otp_verify'`, [userId]);
    await db.query(`DELETE FROM subscriptions WHERE account_type = 'user' AND account_id = $1 AND status = 'essai'`, [userId]);
    entitlements.invalidate('user', userId);
  };
  const login = async (phone: string, roles: string[] = []): Promise<Who> => {
    const existed = options.loginWithoutTrial ? (await db.query(`SELECT 1 FROM users WHERE phone = $1`, [phone])).rowCount !== 0 : true;
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
    const w = { token: r2.body.access_token as string, id: r2.body.user.id as string };
    if (!existed) await removeLoginTrial(w.id);
    await db.query(`UPDATE users SET platform_roles = $2 WHERE id = $1`, [w.id, `{${roles.join(',')}}`]);
    return w;
  };
  return {
    app, http, db, login,
    close: async () => {
      await app.close();
      await db.end();
    },
  };
}

/** Enregistre un test « connexion » reussi sur l'empreinte actuelle du brouillon (en attendant l'executeur I-07). */
export async function recordConnexion(s: SecStack, by: Who, code: string, n: number): Promise<void> {
  const sha256 = (await s.http.get(`${API}/${code}/versions/${n}`).set(as(by)).expect(200)).body.sha256 as string;
  const ids = (await s.db.query(
    `SELECT a.id AS aggregator, v.id AS version FROM payment_aggregators a JOIN payment_aggregator_versions v ON v.aggregator_id = a.id WHERE a.code = $1 AND v.version = $2`,
    [code, n],
  )).rows[0];
  await s.db.query(
    `INSERT INTO payment_aggregator_tests (aggregator_id, version_id, kind, passed, sha256, ran_by, steps) VALUES ($1, $2, 'connexion', true, $3, $4, $5)`,
    [ids.aggregator, ids.version, sha256, by.id, JSON.stringify([{ name: 'probe', ok: true, http_status: 200, outcome: 'accepte' }])],
  );
}

/**
 * Verrou fail-closed (revue S-04, M1) : la soumission et l'activation exigent le validateur COMPLET (I-06). Tant qu'il n'est pas lie,
 * un test du cycle marque complet le validateur lie (memes controles) et retablit l'original ensuite. Rend la fonction de retour.
 */
export function markValidatorComplete(s: SecStack): () => void {
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { AggregatorService } = require('../src/billing/aggregators/aggregator.service');
  const agg = s.app.get(AggregatorService) as { validator: { isComplete?: boolean; validate: (d: unknown, c: unknown) => unknown } };
  const bound = agg.validator;
  agg.validator = { isComplete: true, validate: (d, c) => bound.validate(d, c) };
  return () => {
    agg.validator = bound;
  };
}
