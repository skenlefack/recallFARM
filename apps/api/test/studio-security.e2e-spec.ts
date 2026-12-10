/**
 * Studio security (revue securite v5, M4 and M5, RG-PAR-04): four eyes against every editor of a version, studio routes
 * restricted to studio roles with their scope (an organisation pack to its organisation), rate limit of validate, test and
 * simulate. Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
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
  THROTTLE_LIMIT: '3000', // global per IP; studio limits derive from it (validate 200, test 50 per minute here)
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
let seq = 0;

async function sql(query: string, params: unknown[] = []): Promise<any[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

/** A new account with the platform [roles]; returns its auth header and id. */
async function account(roles: string[] = []): Promise<{ auth: Record<string, string>; id: string }> {
  const phone = `+23769330${String(++seq).padStart(4, '0')}`;
  const once = async () => {
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
    return { auth: { authorization: `Bearer ${r2.body.access_token}` }, id: r2.body.user.id as string };
  };
  const first = await once();
  if (!roles.length) return first;
  await sql(`UPDATE users SET platform_roles = $2 WHERE id = $1`, [first.id, roles]);
  return once();
}

async function orgManager(orgId: string): Promise<{ auth: Record<string, string>; id: string }> {
  const a = await account();
  await sql(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'admin', 'actif')`, [a.id, orgId]);
  return a;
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
  http = request(app.getHttpServer());
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 300));
  await app?.close();
});

// First describe of the file: no earlier call to /test in the throttling window of this client.
describe('M5 — debit de validate, test et simulate limite', () => {
  it('test is limited per minute (429 beyond, the other routes keep working)', async () => {
    const author = await account(['param_author']);
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author.auth).send({}).expect(201);
    const statuses: number[] = [];
    for (let i = 0; i < 52; i++) statuses.push((await http.post(`/v1/studio/versions/${draft.body.id}/test`).set(author.auth)).status);
    expect(statuses.slice(0, 50).every((s) => s === 200)).toBe(true);
    expect(statuses.slice(50)).toEqual([429, 429]);
    await http.get(`/v1/studio/versions/${draft.body.id}`).set(author.auth).expect(200);
  });
});

describe('M5 — routes du studio reservees aux roles du studio, avec leur portee', () => {
  it('an account without studio role reads nothing and runs nothing (versions, get, diff, validate, test, simulate)', async () => {
    const author = await account(['param_author']);
    const farmer = await account();
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author.auth).send({ changelog: 'm5' }).expect(201);
    const runs = async () => Number((await sql(`SELECT count(*)::int AS n FROM param_test_runs`))[0].n);
    const before = await runs();
    await http.get('/v1/studio/packs/pays.CM/versions').set(farmer.auth).expect(403);
    await http.get(`/v1/studio/versions/${draft.body.id}`).set(farmer.auth).expect(403);
    await http.get(`/v1/studio/versions/${draft.body.id}/diff`).set(farmer.auth).expect(403);
    await http.post(`/v1/studio/versions/${draft.body.id}/validate`).set(farmer.auth).expect(403);
    await http.post(`/v1/studio/versions/${draft.body.id}/test`).set(farmer.auth).expect(403);
    await http.post('/v1/studio/simulate-protocol').set(farmer.auth).send({ version_id: draft.body.id, protocol_code: 'chien_cm', birth_or_start_date: '2026-11-01' }).expect(403);
    expect(await runs()).toBe(before); // nothing written
    // The author (studio role) still does.
    await http.get(`/v1/studio/versions/${draft.body.id}`).set(author.auth).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/validate`).set(author.auth).expect(200);
  });

  // Q-PARC-SEC-12 (MP-PARC-05): another Structure gets the 404 of an unknown resource, no longer a 403.
  it('an organisation pack is accessible to that organisation only (and to the platform studio roles)', async () => {
    const orgA = randomUUID();
    const orgB = randomUUID();
    for (const o of [orgA, orgB]) await sql(`INSERT INTO organisations (id, name, type, country, currency) VALUES ($1, 'Coop', 'cooperative', 'CM', 'XAF')`, [o]);
    const [p] = await sql(`INSERT INTO param_packs (code, level, scope_ref, title) VALUES ('org.sec-a', 'org', $1, 'A') RETURNING id`, [orgA]);
    const [v] = await sql(
      `INSERT INTO param_pack_versions (pack_id, version, status, content) VALUES ($1, '0.1.0', 'brouillon', $2) RETURNING id`,
      [p.id, { pack: 'org.sec-a', version: '0.1.0', level: 'org', objects: [] }],
    );
    const managerA = await orgManager(orgA);
    const managerB = await orgManager(orgB);
    const reviewer = await account(['param_reviewer']);
    await http.get(`/v1/studio/versions/${v.id}`).set(managerA.auth).expect(200);
    await http.get('/v1/studio/packs/org.sec-a/versions').set(managerA.auth).expect(200);
    await http.get(`/v1/studio/versions/${v.id}`).set(managerB.auth).expect(404);
    await http.get('/v1/studio/packs/org.sec-a/versions').set(managerB.auth).expect(404);
    await http.post(`/v1/studio/versions/${v.id}/validate`).set(managerB.auth).expect(404);
    await http.get(`/v1/studio/versions/${v.id}`).set(reviewer.auth).expect(200);
    // An organisation manager reads the packs of the base (stack of its organisation), as GET /studio/packs lists them.
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set((await account(['param_author'])).auth).send({}).expect(201);
    await http.get(`/v1/studio/versions/${draft.body.id}`).set(managerB.auth).expect(200);
  });
});

describe('M4 — quatre yeux contre tout editeur de la version', () => {
  it('a publisher who edited the draft of another author can neither approve nor publish it; another person does', async () => {
    const author = await account(['param_author']);
    const publisher = await account(['param_author', 'param_reviewer', 'param_publisher']);
    const reviewer = await account(['param_reviewer']);
    const publisher2 = await account(['param_publisher']);
    const farmer = await account();
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author.auth).send({ changelog: 'm4' }).expect(201);
    // Only the author or an authorised role edits a draft; every edit is journalled.
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(farmer.auth).send({ content: draft.body.content }).expect(403);
    const content = { ...draft.body.content, objects: draft.body.content.objects.map((o: any) => (o.kind === 'message_template' ? { ...o, text: `${o.text} !` } : o)) };
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(publisher.auth).send({ content }).expect(200);
    expect(await sql(`SELECT actor_id FROM param_publications WHERE version_id = $1 AND action = 'edit'`, [draft.body.id])).toEqual([{ actor_id: publisher.id }]);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(publisher.auth).expect(200);
    const selfReview = await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(publisher.auth).send({ decision: 'approuve' }).expect(422);
    expect(selfReview.body.error.details.rule).toBe('RG-PAR-04');
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(reviewer.auth).send({ decision: 'approuve' }).expect(201);
    const selfPublish = await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(publisher.auth).send({}).expect(422);
    expect(selfPublish.body.error.details.rule).toBe('RG-PAR-04');
    expect((await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(publisher2.auth).send({}).expect(200)).body.status).toBe('publie');
  });

  it('an approval given by an editor never counts; an approval older than the last submission neither', async () => {
    const author = await account(['param_author']);
    const coEditor = await account(['param_author', 'param_reviewer']);
    const publisher = await account(['param_publisher']);
    const reviewer = await account(['param_reviewer']);
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author.auth).send({}).expect(201);
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(coEditor.auth).send({ content: draft.body.content }).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(author.auth).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(coEditor.auth).send({ decision: 'approuve' }).expect(422);
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(reviewer.auth).send({ decision: 'approuve' }).expect(201);
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(reviewer.auth).send({ decision: 'refuse' }).expect(201);
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(author.auth).send({ content: draft.body.content }).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(author.auth).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(publisher.auth).send({}).expect(422); // approval of the previous round
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(reviewer.auth).send({ decision: 'approuve' }).expect(201);
    await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(publisher.auth).send({}).expect(200);
  });
});
