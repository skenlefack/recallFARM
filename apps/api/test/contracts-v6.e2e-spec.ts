/**
 * Contracts of POST /studio/versions/{id}/validate (Studio_validate, revue v11 M1 du web) and GET/POST /me/consents
 * (Me_consents, revue M4 du mobile) against apps/api/openapi.json, both ways (openapi-contract.ts).
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { check, OPENAPI, response } from './openapi-contract';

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

async function sql(query: string, params: unknown[] = []): Promise<any[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

async function login(phone: string, roles: string[] = []): Promise<Record<string, string>> {
  const once = async () => {
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
    return { authorization: `Bearer ${r2.body.access_token}` };
  };
  const auth = await once();
  if (!roles.length) return auth;
  await sql(`UPDATE users SET platform_roles = $2 WHERE phone = $1`, [phone, roles]);
  return once();
}

beforeAll(async () => {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await runMigrations(TEST_DB);
  reloadConfig();
  app = await createApp({ databaseUrl: TEST_DB, logger: false });
  await app.init();
  await prepareRuntime(app);
  http = request(app.getHttpServer());
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 300));
  await app?.close();
});

describe('Studio_validate', () => {
  it('documents the id as uuid and a response schema with the properties of ValidationResultDto', () => {
    const op = OPENAPI.paths['/v1/studio/versions/{id}/validate'].post as unknown as { parameters: Array<{ name: string; schema: { format?: string } }> };
    expect(op.parameters.find((p) => p.name === 'id')!.schema.format).toBe('uuid');
    const schema = response('/v1/studio/versions/{id}/validate', 'post', '200') as { properties: Record<string, unknown>; required: string[] };
    const dto = OPENAPI.components.schemas.ValidationResultDto as { properties: Record<string, unknown>; required: string[] };
    expect(Object.keys(schema.properties).sort()).toEqual(Object.keys(dto.properties).sort());
    expect([...schema.required].sort()).toEqual([...dto.required].sort());
  });

  it('a valid draft ({ valid, errors }) and an invalid one (errors) conform to the schema', async () => {
    const author = await login('+237690008801', ['param_author']);
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author).send({ changelog: 'contrat' }).expect(201);
    const ok = await http.post(`/v1/studio/versions/${draft.body.id}/validate`).set(author).expect(200);
    expect(ok.body).toEqual({ valid: true, errors: [] });
    expect(check(ok.body, response('/v1/studio/versions/{id}/validate', 'post', '200'))).toEqual([]);
    const { phone: _phone, timezone: _tz, ...content } = draft.body.content;
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(author).send({ content: { ...content, objects: [...content.objects, { kind: 'alert_rule', code: 'sans_condition', source: 'daily_logs' }] } }).expect(200);
    const bad = await http.post(`/v1/studio/versions/${draft.body.id}/validate`).set(author).expect(200);
    expect(bad.body.valid).toBe(false);
    expect(bad.body.errors.length).toBeGreaterThan(0);
    expect(check(bad.body, response('/v1/studio/versions/{id}/validate', 'post', '200'))).toEqual([]);
    await http.post('/v1/studio/versions/not-a-uuid/validate').set(author).expect(422); // ParseUUIDPipe, VALIDATION_ERROR of the API
  });
});

describe('Me_consents', () => {
  it('POST answers a consent line; GET pages them, latest first (created_at DESC, id DESC), following next_cursor', async () => {
    const auth = await login('+237690008802');
    const scopes = ['cgu_confidentialite', 'partage_organisation', 'messages_sms'];
    const created: string[] = [];
    for (const [i, scope] of scopes.entries()) {
      const id = randomUUID();
      const r = await http.post('/v1/me/consents').set(auth).send({ id, scope, granted: i !== 2, text_version: '2026-10' }).expect(201);
      expect(check(r.body, OPENAPI.components.schemas.ConsentView)).toEqual([]);
      created.push(id);
      await new Promise((res) => setTimeout(res, 20));
    }
    const page1 = await http.get('/v1/me/consents?limit=2').set(auth).expect(200);
    expect(check(page1.body, response('/v1/me/consents', 'get', '200'))).toEqual([]);
    expect(page1.body.data.map((c: any) => c.id)).toEqual([created[2], created[1]]);
    expect(page1.body.next_cursor).toEqual(expect.any(String));
    const page2 = await http.get(`/v1/me/consents?limit=2&cursor=${page1.body.next_cursor}`).set(auth).expect(200);
    expect(page2.body).toMatchObject({ next_cursor: null });
    expect(page2.body.data.map((c: any) => c.id)).toEqual([created[0]]);
    expect(page2.body.data[0]).toMatchObject({ scope: 'cgu_confidentialite', granted: true, revoked_at: null, channel: 'app', organisation_id: null, farm_id: null });
    const all = await http.get('/v1/me/consents').set(auth).expect(200);
    expect(all.body.data.map((c: any) => c.id)).toEqual([...created].reverse());
    expect(all.body.data[0].revoked_at).toEqual(expect.any(String)); // a refusal is recorded with its revocation date
    await http.get('/v1/me/consents?limit=501').set(auth).expect(422);
  });
});
