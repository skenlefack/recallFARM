/**
 * Reglages de ferme (Q-PAR-WF-06 point 3, ADR-015, RG-PAR-01) : fuite de l'astreinte a la reponse du PUT, cles
 * __proto__/constructor/prototype refusees (resolution-f n2), corps avec `constructor` imbrique (h1) : 4xx, jamais 500.
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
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
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp, prepareRuntime } = require('../src/bootstrap');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
type Who = { h: Record<string, string>; id: string; phone: string };

async function sql(query: string, params: unknown[] = []): Promise<any[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

let seq = 0;
const nextPhone = () => `+2376900${String(70000 + ++seq).padStart(5, '0')}`;

async function login(phone = nextPhone(), roles: string[] = []): Promise<Who> {
  const once = async () => {
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
    return { h: { authorization: `Bearer ${r2.body.access_token}` }, id: r2.body.user.id as string, phone };
  };
  const a = await once();
  if (!roles.length) return a;
  await sql(`UPDATE users SET platform_roles = $2 WHERE phone = $1`, [phone, roles]);
  return once();
}
async function org(name: string): Promise<string> {
  return (await sql(`INSERT INTO organisations (name, country, currency) VALUES ($1,'CM','XAF') RETURNING id`, [name]))[0].id;
}
async function member(userId: string, orgId: string, role: string, scope: string[] = []): Promise<string> {
  return (await sql(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope, status) VALUES ($1,$2,$3,$4::jsonb,'actif') RETURNING id`, [userId, orgId, role, JSON.stringify(scope)]))[0].id;
}
async function consent(owner: Who, organisationId: string, granted = true, scope = 'partage_organisation') {
  return http.post('/v1/me/consents').set(owner.h).send({ scope, granted, text_version: 'v1', organisation_id: organisationId });
}
/** An org with an owner (member), its farm attached with the consent, and one person per role. */
async function setup(label: string, speculation = 'volaille') {
  const o = await org(label);
  const owner = await login();
  await member(owner.id, o, 'membre');
  expect((await consent(owner, o)).status).toBe(201);
  const farmId = randomUUID();
  await http.post('/v1/farms').set(owner.h).send({ id: farmId, name: 'Ferme', speculations: [speculation], country: 'CM', organisation_id: o }).expect(201);
  const who: Record<string, Who> = {};
  for (const role of ['admin', 'proprietaire', 'veterinaire', 'agent', 'membre']) {
    who[role] = await login();
    await member(who[role].id, o, role, role === 'agent' ? [farmId] : []);
  }
  return { o, owner, farmId, who };
}

beforeAll(async () => {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  reloadConfig();
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await prepareRuntime(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 300));
  await app?.close();
});

describe('PUT /farms/{id}/settings : reponse = meme vue que GET, astreinte masquee', () => {
  it('an agent who saves his thresholds does not receive the on-call phone in the PUT response; the owner does', async () => {
    const { farmId, owner, who } = await setup('Coop fuite');
    await http.put(`/v1/farms/${farmId}/settings`).set(owner.h).send({ oncall_default: { phone: '+237690009997', name: 'owner' } }).expect(200);
    const asAgent = await http.put(`/v1/farms/${farmId}/settings`).set(who.agent.h).send({ targets: { mortalite_max_pct: 4 } }).expect(200);
    expect(asAgent.body.oncall_default).toEqual({});
    expect(JSON.stringify(asAgent.body)).not.toContain('237690009997');
    expect(asAgent.body).toMatchObject({ farm_id: farmId, targets: { mortalite_max_pct: 4 }, rejected: [] });
    const asOwner = await http.put(`/v1/farms/${farmId}/settings`).set(owner.h).send({ targets: { mortalite_max_pct: 5 } }).expect(200);
    expect(asOwner.body.oncall_default).toMatchObject({ phone: '+237690009997' });
    expect(Object.keys(asOwner.body).sort()).toEqual(Object.keys((await http.get(`/v1/farms/${farmId}/settings`).set(owner.h)).body).sort());
  });

  it('authorisation refused: a member and the vet get 403 on PUT, and nothing is stored', async () => {
    const { farmId, who } = await setup('Coop 403');
    for (const role of ['membre', 'veterinaire']) {
      const r = await http.put(`/v1/farms/${farmId}/settings`).set(who[role].h).send({ overrides: { 'alert_rule:x': {} } });
      expect(r.status).toBe(403);
    }
    expect(await sql(`SELECT 1 FROM param_override_events WHERE farm_id = $1`, [farmId])).toEqual([]);
    expect(await sql(`SELECT 1 FROM farm_settings WHERE farm_id = $1`, [farmId])).toEqual([]);
  });
});

describe('cles du prototype dans les reglages (resolution-f n2) et h1', () => {
  const RAW = (farmId: string, h: Record<string, string>, body: string) =>
    http.put(`/v1/farms/${farmId}/settings`).set(h).set('content-type', 'application/json').send(body);

  it.each([
    ['top-level __proto__', '{"overrides":{"__proto__":{"x":1}}}', 'overrides.__proto__'],
    ['top-level constructor', '{"overrides":{"constructor":{"x":1}}}', 'overrides.constructor'],
    ['nested __proto__', '{"overrides":{"vaccination_protocol:chien_cm":{"recurring":{"__proto__":{"policy":"libre"}}}}}', 'overrides.vaccination_protocol:chien_cm.recurring.__proto__'],
    ['nested constructor (h1: 500 in class-transformer before)', '{"overrides":{"a:b":{"constructor":{"x":1}}}}', 'overrides.a:b.constructor'],
    ['prototype in a list', '{"overrides":{"vaccination_protocol:chien_cm":{"steps":[{"code":"rage_m3","prototype":1}]}}}', 'overrides.vaccination_protocol:chien_cm.steps.0.prototype'],
    ['targets', '{"targets":{"constructor":{"prototype":{"x":1}}}}', 'targets.constructor'],
    ['on-call', '{"oncall_default":{"a":{"constructor":{"b":1}}}}', 'oncall_default.a.constructor'],
  ])('%s: 422 VALIDATION_ERROR (never 500), nothing stored', async (_n, body, field) => {
    const { farmId, owner } = await setup('Coop proto');
    const r = await RAW(farmId, owner.h, body);
    expect(r.status).toBe(422);
    expect(r.body.error.code).toBe('VALIDATION_ERROR');
    expect(r.body.error.fields).toEqual(expect.objectContaining({ [field]: 'clé interdite' }));
    expect(await sql(`SELECT 1 FROM farm_settings WHERE farm_id = $1`, [farmId])).toEqual([]);
  });

  it('every route is protected, not only the settings: POST /farms and a query string', async () => {
    const { owner } = await setup('Coop h1 global');
    const post = await http.post('/v1/farms').set(owner.h).set('content-type', 'application/json').send('{"name":"x","constructor":{"a":{"b":1}}}');
    expect(post.status).toBe(422);
    const get = await http.get('/v1/farms?constructor[a]=1').set(owner.h);
    expect(get.status).toBe(422);
  });

  it('GET lists a stored setting with such a key without resolving it (no crash): verrouillee on the path, objet_inconnu for a key', async () => {
    const { farmId, owner } = await setup('Coop proto GET', 'chien');
    await sql(`INSERT INTO farm_settings (farm_id, overrides) VALUES ($1, $2::jsonb)`, [farmId, '{"vaccination_protocol:chien_cm":{"recurring":{"constructor":{"a":1}}},"constructor":{"x":1}}']);
    const r = await http.get(`/v1/farms/${farmId}/settings`).set(owner.h).expect(200);
    expect(r.body.rejected).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ property: 'recurring.constructor', reason: 'verrouillee' }),
        expect.objectContaining({ kind: 'constructor', property: null, reason: 'objet_inconnu' }),
      ]),
    );
  });
});
