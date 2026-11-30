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

describe('revue contrats v6 : POST idempotents sans reecriture, curseurs forges, pagination par cles', () => {
  const forge = (raw: string) => Buffer.from(raw).toString('base64url');

  it('M1: replaying a consent POST returns the stored line unchanged (dates included)', async () => {
    const auth = await login('+237690008811');
    const body = { id: randomUUID(), scope: 'messages_sms', granted: false, text_version: '2026-10' };
    const first = await http.post('/v1/me/consents').set(auth).send(body).expect(201);
    await new Promise((r) => setTimeout(r, 30));
    const again = await http.post('/v1/me/consents').set(auth).send(body).expect(201);
    expect(again.body).toEqual(first.body);
    // Same id, another content (a withdrawal turned into a grant): 409, never answered as recorded (contre-revue n1).
    for (const other of [{ granted: true }, { scope: 'messages_whatsapp' }, { text_version: '2026-11' }, { channel: 'ussd' }]) {
      const r = await http.post('/v1/me/consents').set(auth).send({ ...body, ...other }).expect(409);
      expect(r.body.error).toMatchObject({ code: 'CONFLICT', details: { existing_id: body.id } });
    }
    const [row] = await sql(`SELECT granted, granted_at, revoked_at FROM consents WHERE id = $1`, [body.id]);
    expect(row.granted).toBe(false);
    expect(new Date(row.granted_at).toISOString()).toBe(first.body.granted_at);
    expect(new Date(row.revoked_at).toISOString()).toBe(first.body.revoked_at);
  });

  it("M1: the id of another account's consent is a 409 revealing nothing; that line stays intact", async () => {
    const a = await login('+237690008812');
    const b = await login('+237690008813');
    const id = randomUUID();
    await http.post('/v1/me/consents').set(a).send({ id, scope: 'cgu_confidentialite', granted: true, text_version: '2026-10' }).expect(201);
    const before = await sql(`SELECT * FROM consents WHERE id = $1`, [id]);
    const r = await http.post('/v1/me/consents').set(b).send({ id, scope: 'partage_organisation', granted: true, text_version: '2026-10' }).expect(409);
    expect(r.body.error.code).toBe('CONFLICT');
    expect(JSON.stringify(r.body)).not.toContain('cgu_confidentialite');
    expect(await sql(`SELECT * FROM consents WHERE id = $1`, [id])).toEqual(before);
    expect((await http.get('/v1/me/consents').set(b).expect(200)).body.data).toEqual([]);
  });

  it("M1 (sweep): the id of another farm's mating check is a 409, its check stays intact; a replay of the same farm keeps the stored check", async () => {
    const farmer = async (phone: string) => {
      const auth = await login(phone);
      const farm = randomUUID();
      await http.post('/v1/farms').set(auth).send({ id: farm, name: 'F', speculations: ['chien'], country: 'CM' }).expect(201);
      const dog = async (sex: 'M' | 'F') => {
        const id = randomUUID();
        await http.post(`/v1/farms/${farm}/dogs`).set(auth).send({ id, name: sex, sex, birth_date: '2023-01-01' }).expect(201);
        return id;
      };
      return { auth, farm, sire: await dog('M'), dam: await dog('F') };
    };
    const a = await farmer('+237690008814');
    const b = await farmer('+237690008815');
    const id = randomUUID();
    await http.post('/v1/mating-checks').set(a.auth).send({ id, species: 'chien', sire_id: a.sire, dam_id: a.dam }).expect(200);
    const before = await sql(`SELECT * FROM mating_checks WHERE id = $1`, [id]);
    expect(before[0].farm_id).toBe(a.farm);
    await http.post('/v1/mating-checks').set(b.auth).send({ id, species: 'chien', sire_id: b.sire, dam_id: b.dam }).expect(409);
    expect(await sql(`SELECT * FROM mating_checks WHERE id = $1`, [id])).toEqual(before);
    // Identical replay: same answer, stored check unchanged; other parameters: 409 (contre-revue n2), stored check unchanged.
    const replay = await http.post('/v1/mating-checks').set(a.auth).send({ id, species: 'chien', sire_id: a.sire, dam_id: a.dam }).expect(200);
    expect(replay.body).toMatchObject({ id, sire_id: a.sire, dam_id: a.dam });
    for (const other of [{ threshold: 0.5 }, { generations: 2 }, { species: 'autre' }]) {
      await http.post('/v1/mating-checks').set(a.auth).send({ id, species: 'chien', sire_id: a.sire, dam_id: a.dam, ...other }).expect(409);
    }
    expect(await sql(`SELECT * FROM mating_checks WHERE id = $1`, [id])).toEqual(before);
  });

  it('M2: forged offset cursors (1e300, 1e400, 1.5, -1) and keyset cursors are 422 fields.cursor, never 500', async () => {
    const auth = await login('+237690008816');
    for (const raw of ['{"o":1e300}', '{"o":1e400}', '{"o":1.5}', '{"o":-1}']) {
      const r = await http.get(`/v1/farms?cursor=${forge(raw)}`).set(auth).expect(422);
      expect(r.body.error.fields).toEqual({ cursor: 'curseur invalide' });
    }
    const someId = '00000000-0000-4000-8000-000000000001';
    for (const raw of ['{"o":10}', '{"k":"2026-11-30T08:00:00Z","i":"x"}', `{"k":"2026-02-30T08:00:00.123456Z","i":"${someId}"}`, `{"k":"0000-01-01T00:00:00.000000Z","i":"${someId}"}`]) {
      const r = await http.get(`/v1/me/consents?cursor=${forge(raw)}`).set(auth).expect(422);
      expect(r.body.error.fields).toEqual({ cursor: 'curseur invalide' });
    }
  });

  it('m1: a consent recorded between two pages repeats no line and loses none (keyset on created_at, id)', async () => {
    const auth = await login('+237690008817');
    const ids: string[] = [];
    for (const scope of ['cgu_confidentialite', 'partage_organisation', 'partage_veterinaire', 'messages_sms']) {
      const id = randomUUID();
      await http.post('/v1/me/consents').set(auth).send({ id, scope, granted: true, text_version: '2026-10' }).expect(201);
      ids.push(id);
    }
    const page1 = await http.get('/v1/me/consents?limit=2').set(auth).expect(200);
    await http.post('/v1/me/consents').set(auth).send({ id: randomUUID(), scope: 'messages_whatsapp', granted: true, text_version: '2026-10' }).expect(201);
    const page2 = await http.get(`/v1/me/consents?limit=2&cursor=${page1.body.next_cursor}`).set(auth).expect(200);
    const seen = [...page1.body.data, ...page2.body.data].map((c: any) => c.id);
    expect(new Set(seen).size).toBe(seen.length);
    expect(seen).toEqual([...ids].reverse());
    expect(page2.body.next_cursor).toBeNull();
    const [idx] = await sql(`SELECT indexdef FROM pg_indexes WHERE indexname = 'consents_user_created_id_idx'`);
    expect(idx.indexdef).toContain('(user_id, created_at DESC, id DESC)');
  });

  it('m5: validate with warnings, forcible and forced_counts conforms to the schema (types of the map values included)', async () => {
    const owner = await login('+237690008818');
    const farm = randomUUID();
    await http.post('/v1/farms').set(owner).send({ id: farm, name: 'Chiens', speculations: ['chien'], country: 'CM' }).expect(201);
    await http.post(`/v1/farms/${farm}/dogs`).set(owner).send({ id: randomUUID(), name: 'Rex', sex: 'M', birth_date: '2024-01-01' }).expect(201);
    const author = await login('+237690008819', ['param_author']);
    const draft = await http.post('/v1/studio/packs/filiere.canin/versions').set(author).send({}).expect(201);
    const content = { ...draft.body.content, entities: {}, speculations: draft.body.content.speculations.filter((s: string) => s !== 'dressage') };
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(author).send({ content }).expect(200);
    const v = await http.post(`/v1/studio/versions/${draft.body.id}/validate`).set(author).expect(200);
    // Every dog of the base depends on filiere.canin (the mating-check test created some): the exact count of the base.
    const [{ n }] = await sql(`SELECT count(*)::int AS n FROM dogs WHERE deleted_at IS NULL`);
    expect(v.body).toMatchObject({ valid: false, forced_counts: { dog: n } });
    expect(v.body.warnings.map((w: any) => w.path)).toContain('speculations');
    expect(v.body.forcible.map((e: any) => e.path)).toEqual(['entities.dog']);
    expect(check(v.body, response('/v1/studio/versions/{id}/validate', 'post', '200'))).toEqual([]);
    // The checker reads the values of forced_counts (integer): a forged answer would be reported.
    expect(check({ ...v.body, forced_counts: { dog: 'x' } }, response('/v1/studio/versions/{id}/validate', 'post', '200'))).toEqual(['$.forced_counts.dog: type string, attendu integer']);
  });
});
