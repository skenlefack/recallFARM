/**
 * Partage par consentement, sans fuite (revue v7-droits : D1, D2, D3, m-h, m-i, m-j, m-k, m-n ; EF-CON-02, 03 §8, 12 §7).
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
const { StudioService } = require('../src/studio/studio.service');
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


/** The two ways to stop the sharing: the owner withdraws the consent, or the organisation removes the owner. */
const STOPS: Record<string, (s: { o: string; owner: Who; memberId: string }) => Promise<void>> = {
  'consent withdrawn': async ({ o, owner }) => void expect((await consent(owner, o, false)).status).toBe(201),
  'membership removed': async ({ memberId }) => void (await sql(`UPDATE memberships SET status = 'retire', deleted_at = now() WHERE id = $1`, [memberId])),
};

async function sharedOrg(label: string) {
  const o = await org(label);
  const owner = await login();
  const memberId = await member(owner.id, o, 'membre');
  expect((await consent(owner, o)).status).toBe(201);
  const farmId = randomUUID();
  await http.post('/v1/farms').set(owner.h).send({ id: farmId, name: 'Ferme partagee', speculations: ['volaille'], country: 'CM', organisation_id: o }).expect(201);
  const admin = await login();
  const agent = await login();
  await member(admin.id, o, 'admin');
  await member(agent.id, o, 'agent', [farmId]);
  return { o, owner, memberId, farmId, admin, agent };
}

describe('D1 : trois chemins qui passaient a cote du partage', () => {
  for (const [stop, apply] of Object.entries(STOPS)) {
    it(`GET /alerts without parameter, dashboard todo (admin and agent) and /admin/messages stop showing the farm: ${stop}`, async () => {
      const s = await sharedOrg(`Coop D1 ${stop}`);
      const alertId = randomUUID();
      await sql(`INSERT INTO alert_events (id, farm_id, organisation_id, rule_code, source, severity, status, title) VALUES ($1, $2, $3, 'mortalite_journaliere', 'daily_logs', 'critique', 'ouverte', 'Alerte privee')`, [alertId, s.farmId, s.o]);
      await sql(`INSERT INTO outbound_messages (id, alert_event_id, organisation_id, recipient_user_id, recipient_phone, channel, template_code, body) VALUES (gen_random_uuid(), $1, $2, $3, '+237690000999', 'sms', 'alerte', 'Message prive')`, [alertId, s.o, s.owner.id]);
      // A message to the owner that is linked to nothing (the text speaks of his farm).
      await sql(`INSERT INTO outbound_messages (id, recipient_user_id, recipient_phone, channel, template_code, body) VALUES (gen_random_uuid(), $1, '+237690000999', 'sms', 'rappel_sms', 'Rappel rage de Medor')`, [s.owner.id]);
      const views = async () => ({
        alerts: (await http.get('/v1/alerts').set(s.admin.h).expect(200)).body.data.length,
        todoAdmin: (await http.get(`/v1/organisations/${s.o}/dashboard?speculation=volaille&disease=newcastle`).set(s.admin.h).expect(200)).body.todo.length,
        todoAgent: (await http.get(`/v1/organisations/${s.o}/dashboard?speculation=volaille&disease=newcastle`).set(s.agent.h).expect(200)).body.todo.length,
        messages: (await http.get(`/v1/admin/messages?organisation_id=${s.o}`).set(s.admin.h).expect(200)).body.data.length,
      });
      expect(await views()).toEqual({ alerts: 1, todoAdmin: 1, todoAgent: 1, messages: 2 });
      await apply(s);
      expect(await views()).toEqual({ alerts: 0, todoAdmin: 0, todoAgent: 0, messages: 0 });
    });
  }

  it('the agent dashboard todo is limited to his scope', async () => {
    const s = await sharedOrg('Coop D1 portee');
    const other = await login();
    await member(other.id, s.o, 'membre');
    await consent(other, s.o);
    const otherFarm = randomUUID();
    await http.post('/v1/farms').set(other.h).send({ id: otherFarm, name: 'Hors portee', speculations: ['volaille'], country: 'CM', organisation_id: s.o }).expect(201);
    for (const f of [s.farmId, otherFarm]) {
      await sql(`INSERT INTO alert_events (id, farm_id, organisation_id, rule_code, source, severity, status, title) VALUES (gen_random_uuid(), $1, $2, 'mortalite_journaliere', 'daily_logs', 'critique', 'ouverte', 'Alerte')`, [f, s.o]);
    }
    const todo = async (w: Who) => (await http.get(`/v1/organisations/${s.o}/dashboard?speculation=volaille&disease=newcastle`).set(w.h).expect(200)).body.todo.map((t: any) => t.farm_id);
    expect(await todo(s.admin)).toHaveLength(2);
    expect(await todo(s.agent)).toEqual([s.farmId]);
  });

  it('other org views: GET /farms?organisation_id and the counters of GET /organisations/:id follow the sharing (m-i)', async () => {
    const s = await sharedOrg('Coop m-i');
    const priv = (await sql(`INSERT INTO users (id, phone, full_name, country) VALUES (gen_random_uuid(), $1, 'Prive', 'CM') RETURNING id`, [nextPhone()]))[0].id;
    await sql(`INSERT INTO farms (id, owner_id, organisation_id, name, speculations, country, currency) VALUES (gen_random_uuid(), $1, $2, 'Non partagee', ARRAY['volaille'], 'CM', 'XAF')`, [priv, s.o]);
    const org1 = await http.get(`/v1/organisations/${s.o}`).set(s.admin.h).expect(200);
    expect([org1.body.farms_count, org1.body.farmers_count]).toEqual([1, 1]);
    expect((await http.get(`/v1/farms?organisation_id=${s.o}`).set(s.admin.h).expect(200)).body.data.map((f: any) => f.id)).toEqual([s.farmId]);
  });
});

describe('D2 : on ne ressuscite pas ce qu on ne peut pas supprimer', () => {
  it('an agent cannot bring back a dog deleted by the owner (REST and /sync/push); the owner and the admin can', async () => {
    const s = await sharedOrg('Coop D2');
    const dog = randomUUID();
    const body = { id: dog, name: 'Rex', sex: 'M', birth_date: '2024-01-01' };
    await http.post(`/v1/farms/${s.farmId}/dogs`).set(s.owner.h).send(body).expect(201);
    await http.delete(`/v1/dogs/${dog}`).set(s.owner.h).expect(204);
    expect((await http.post(`/v1/farms/${s.farmId}/dogs`).set(s.agent.h).send(body)).status).toBe(409);
    const push = await http.post('/v1/sync/push').set(s.agent.h).send({ device_id: 'dev-d2', changes: [{ entity: 'dogs', op: 'upsert', id: dog, client_rev: 5, data: { ...body, farm_id: s.farmId } }] });
    expect(push.body.rejected.map((r: any) => r.id)).toEqual([dog]);
    expect((await sql(`SELECT deleted_at FROM dogs WHERE id = $1`, [dog]))[0].deleted_at).not.toBeNull();
    expect((await http.post(`/v1/farms/${s.farmId}/dogs`).set(s.admin.h).send(body)).status).toBe(201);
    expect((await sql(`SELECT deleted_at FROM dogs WHERE id = $1`, [dog]))[0].deleted_at).toBeNull();
  });
});

describe('D3 : le pull dit au telephone quelles fermes il ne voit plus', () => {
  for (const [stop, apply] of Object.entries(STOPS)) {
    it(`revoked_farm_ids lists the farm of the agent after: ${stop}; empty at since = 0; conforms to openapi`, async () => {
      const s = await sharedOrg(`Coop D3 ${stop}`);
      const pull = (since: number) => http.get(`/v1/sync/pull?since=${since}&entities=farms`).set(s.agent.h).expect(200);
      const first = await pull(0);
      expect(first.body.changes.map((c: any) => c.id)).toEqual([s.farmId]);
      expect(first.body.revoked_farm_ids).toEqual([]);
      expect((await pull(first.body.server_version)).body.revoked_farm_ids).toEqual([]);
      await apply(s);
      const after = await pull(first.body.server_version);
      expect(after.body.revoked_farm_ids).toEqual([s.farmId]);
      expect(after.body.changes).toEqual([]);
      expect((await pull(0)).body.revoked_farm_ids).toEqual([]);
      expect(check(after.body, response('/v1/sync/pull', 'get', '200'))).toEqual([]);
    });
  }
  it('contract: revoked_farm_ids is described in openapi', () => {
    const schema = (OPENAPI.components.schemas as any).PullResultDto;
    expect(schema.required).toContain('revoked_farm_ids');
    expect(schema.properties.revoked_farm_ids.description).toContain('EF-CON-02');
  });
});

describe('m-5 : revoked_farm_ids couvre aussi la portee, la suppression et le detachement', () => {
  /** Pulls as `who` at the cursor reached before the change, returns the revoked list. */
  async function revokedAfter(who: Who, sinceBefore: number): Promise<{ revoked: string[]; changes: unknown[] }> {
    const r = await http.get(`/v1/sync/pull?since=${sinceBefore}&entities=farms`).set(who.h).expect(200);
    return { revoked: r.body.revoked_farm_ids, changes: r.body.changes };
  }
  const cursor = async (who: Who) => (await http.get('/v1/sync/pull?since=0&entities=farms').set(who.h).expect(200)).body.server_version as number;
  const agentMembership = async (agentId: string, o: string) => (await sql(`SELECT id FROM memberships WHERE user_id = $1 AND organisation_id = $2`, [agentId, o]))[0].id as string;

  it('an agent taken out of his scope is told to purge the farm', async () => {
    const s = await sharedOrg('Coop m-5 portee');
    const sv = await cursor(s.agent);
    await http.patch(`/v1/members/${await agentMembership(s.agent.id, s.o)}`).set(s.admin.h).send({ farmer_scope: [] }).expect(200);
    expect((await revokedAfter(s.agent, sv)).revoked).toEqual([s.farmId]);
    expect((await revokedAfter(s.owner, sv)).revoked).toEqual([]);
  });

  it('an agent who is no longer an agent (role changed, scope kept in the row) is told to purge the farm', async () => {
    const s = await sharedOrg('Coop m-5 role');
    const sv = await cursor(s.agent);
    await http.patch(`/v1/members/${await agentMembership(s.agent.id, s.o)}`).set(s.admin.h).send({ role: 'membre' }).expect(200);
    expect((await revokedAfter(s.agent, sv)).revoked).toEqual([s.farmId]);
  });

  it('a farm deleted by its owner is told to the agent at the next pull, never to the owner', async () => {
    const s = await sharedOrg('Coop m-5 suppression');
    const sv = await cursor(s.agent);
    await http.delete(`/v1/farms/${s.farmId}`).set(s.owner.h).expect(204);
    const agent = await revokedAfter(s.agent, sv);
    expect(agent.revoked).toEqual([s.farmId]);
    expect(agent.changes).toEqual([]);
    expect((await revokedAfter(s.owner, sv)).revoked).toEqual([]);
    // Once the device has moved past the deletion, it is not repeated.
    expect((await revokedAfter(s.agent, (await http.get(`/v1/sync/pull?since=${sv}&entities=farms`).set(s.agent.h)).body.server_version)).revoked).toEqual([]);
  });

  it('a farm detached from the organisation by its owner is told to the agent; the owner other farms and the owner are not named', async () => {
    const s = await sharedOrg('Coop m-5 detachement');
    // A second farm of the same owner, attached but outside the agent scope.
    const other = randomUUID();
    await sql(`INSERT INTO farms (id, owner_id, organisation_id, name, speculations, country, currency) VALUES ($1, $2, $3, 'Autre ferme', ARRAY['volaille'], 'CM', 'XAF')`, [other, s.owner.id, s.o]); // SQL: the free plan allows one farm
    const sv = await cursor(s.agent);
    await http.patch(`/v1/farms/${s.farmId}`).set(s.owner.h).send({ organisation_id: null, speculations: ['volaille'] }).expect(200);
    await http.patch(`/v1/farms/${other}`).set(s.owner.h).send({ organisation_id: null, speculations: ['volaille'] }).expect(200);
    const agent = await revokedAfter(s.agent, sv);
    expect(agent.revoked).toEqual([s.farmId]); // the agent scope names only the first one
    expect(agent.changes).toEqual([]);
    expect((await revokedAfter(s.owner, sv)).revoked).toEqual([]);
  });

  it('never a farm the caller owns, whatever happens to it', async () => {
    const s = await sharedOrg('Coop m-5 proprietaire');
    const sv = await cursor(s.owner);
    await http.patch(`/v1/farms/${s.farmId}`).set(s.owner.h).send({ organisation_id: null, speculations: ['volaille'] }).expect(200);
    await http.delete(`/v1/farms/${s.farmId}`).set(s.owner.h).expect(204);
    expect((await revokedAfter(s.owner, sv)).revoked).toEqual([]);
  });
});

describe('F2 : jamais une ferme que l appelant n a pas pu detenir', () => {
  const pullAt = async (who: Who, since: number) => (await http.get(`/v1/sync/pull?since=${since}&entities=farms`).set(who.h).expect(200)).body;
  const cursor = async (who: Who) => (await pullAt(who, 0)).server_version as number;

  it('an agent with scope A never receives the id of farm D, shared in the organisation but never in his scope', async () => {
    const s = await sharedOrg('Coop F2 agent');
    const d = await login();
    await member(d.id, s.o, 'membre');
    await consent(d, s.o);
    const farmD = randomUUID();
    await http.post('/v1/farms').set(d.h).send({ id: farmD, name: 'Ferme D', speculations: ['volaille'], country: 'CM', organisation_id: s.o }).expect(201);
    const sv = await cursor(s.agent);
    // Every cause at once on D: consent withdrawn, farm deleted (and a second owner detaching a farm that is also out of scope).
    await consent(d, s.o, false);
    await http.delete(`/v1/farms/${farmD}`).set(d.h).expect(204);
    expect((await pullAt(s.agent, sv)).revoked_farm_ids).toEqual([]);
    // The legitimate case stays: the withdrawal of the farm of his scope is named, D is not.
    await consent(s.owner, s.o, false);
    expect((await pullAt(s.agent, sv)).revoked_farm_ids).toEqual([s.farmId]);
  });

  it('a vétérinaire who joined after a withdrawal is not told about that farm; one who was a member while the sharing held is', async () => {
    const o = await org('Coop F2 vet');
    const owner = await login();
    await member(owner.id, o, 'membre');
    await consent(owner, o, true, 'partage_veterinaire');
    const farmId = randomUUID();
    await consent(owner, o);
    await http.post('/v1/farms').set(owner.h).send({ id: farmId, name: 'Ferme vet', speculations: ['chien'], country: 'CM', organisation_id: o }).expect(201);
    const early = await login();
    await member(early.id, o, 'veterinaire');
    const sv = await cursor(early);
    expect((await pullAt(early, 0)).changes.some((c: any) => c.id === farmId)).toBe(true);
    await consent(owner, o, false, 'partage_veterinaire');
    const late = await login(); // joins after the withdrawal
    await member(late.id, o, 'veterinaire');
    expect((await pullAt(early, sv)).revoked_farm_ids).toEqual([farmId]);
    expect((await pullAt(late, 1)).revoked_farm_ids).toEqual([]);
  });
});

describe('Mineurs', () => {
  it('m-j: a consent for an organisation that does not exist is refused (422), grant and withdrawal', async () => {
    const u = await login();
    const ghost = randomUUID();
    expect((await consent(u, ghost, true)).status).toBe(422);
    expect((await consent(u, ghost, false)).status).toBe(422);
  });

  it('m-k: at equal created_at the withdrawal wins', async () => {
    const s = await sharedOrg('Coop m-k');
    const ts = '2026-11-01T10:00:00Z';
    await sql(`DELETE FROM consents WHERE user_id = $1`, [s.owner.id]);
    // The id of the grant sorts after the id of the withdrawal: the former tie-break (id DESC) would keep the grant.
    await sql(`INSERT INTO consents (id, user_id, organisation_id, scope, granted, text_version, granted_at, created_at) VALUES ('ffffffff-0000-4000-8000-000000000001', $1, $2, 'partage_organisation', true, 'v1', $3, $3)`, [s.owner.id, s.o, ts]);
    await sql(`INSERT INTO consents (id, user_id, organisation_id, scope, granted, text_version, granted_at, revoked_at, created_at) VALUES ('00000000-0000-4000-8000-000000000002', $1, $2, 'partage_organisation', false, 'v1', $3, $3, $3)`, [s.owner.id, s.o, ts]);
    expect((await http.get(`/v1/farms/${s.farmId}`).set(s.admin.h)).status).toBe(403);
  });

  it('m-h: a veterinaire cannot decrement the stock through an act (consume_stock refused, nothing created)', async () => {
    const o = await org('Coop m-h');
    const owner = await login();
    await member(owner.id, o, 'membre');
    await consent(owner, o);
    await consent(owner, o, true, 'partage_veterinaire');
    const farmId = randomUUID();
    await http.post('/v1/farms').set(owner.h).send({ id: farmId, name: 'Chiens', speculations: ['chien'], country: 'CM', organisation_id: o }).expect(201);
    const dog = randomUUID();
    await http.post(`/v1/farms/${farmId}/dogs`).set(owner.h).send({ id: dog, name: 'Rex', sex: 'M', birth_date: '2024-01-01' }).expect(201);
    const vet = await login();
    await member(vet.id, o, 'veterinaire');
    const act = { subject_type: 'dog', subject_id: dog, event_type: 'vaccination', event_date: '2026-11-01', disease: 'rage', consume_stock: { item_id: randomUUID(), quantity: 1 } };
    expect((await http.post('/v1/health-events').set(vet.h).send({ id: randomUUID(), ...act })).status).toBe(403);
    expect(await sql(`SELECT 1 FROM stock_movements WHERE farm_id = $1`, [farmId])).toHaveLength(0);
    expect((await http.post('/v1/health-events').set(vet.h).send({ id: randomUUID(), ...act, consume_stock: undefined })).status).toBe(201);
  });

  it('m-n: RG-PAR-05 is judged on the resolved protocol: an org override that omits mandatory still counts', async () => {
    const o = await org('Coop m-n');
    const [p] = await sql(`INSERT INTO param_packs (code, level, scope_ref, title) VALUES ($1, 'org', $2, 'Pack org') RETURNING id`, [`org.mn-${o.slice(0, 8)}`, o]);
    const content = (extra: object[]) => ({ pack: `org.mn-${o.slice(0, 8)}`, version: '0.1.0', level: 'org', objects: extra });
    const studio = app.get(StudioService) as unknown as { touchesMandatoryProtocol(v: unknown, pack: unknown): Promise<boolean> };
    const pack = { id: p.id, level: 'org', scope_ref: o };
    const addStep = { kind: 'vaccination_protocol', code: 'chien_cm', steps: [{ code: 'extra_s16', disease: 'chppil', offset_days: 112, route: 'injection' }] };
    expect(await studio.touchesMandatoryProtocol({ content: content([addStep]) }, pack)).toBe(true);
    expect(await studio.touchesMandatoryProtocol({ content: content([]) }, pack)).toBe(false);
  });
});
