/**
 * Securite des comptes et des acces (revue de securite v5 : B1, M10, M3, M1, M2, m1, m2, m3, m6).
 * Chaque scenario reprend l'exploitation prouvee par la sonde de la revue ; il doit echouer sans la correction.
 * La matrice role x action est PROVISOIRE (Q-SEC-02, docs/plan/questions.md).
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { OPENAPI } from './openapi-contract';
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
const { HealthEventsService } = require('../src/health/health-events.service');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
type Who = { h: Record<string, string>; id: string };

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
const nextPhone = () => `+2376900${String(30000 + ++seq).padStart(5, '0')}`;

async function login(phone = nextPhone(), roles: string[] = [], provisional?: string): Promise<Who> {
  const once = async (p?: string) => {
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code, ...(p ? { provisional_user_id: p } : {}) }).expect(200);
    return { h: { authorization: `Bearer ${r2.body.access_token}` }, id: r2.body.user.id as string };
  };
  const a = await once(provisional);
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
/** The owner's consent (03 §8): the latest record per (user, scope, organisation) counts. */
async function consent(owner: Who, organisationId: string, granted = true, scope = 'partage_organisation'): Promise<void> {
  await http.post('/v1/me/consents').set(owner.h).send({ scope, granted, text_version: 'v1', organisation_id: organisationId }).expect(201);
}
async function farm(owner: Who, organisationId?: string): Promise<string> {
  const id = randomUUID();
  if (organisationId) await consent(owner, organisationId);
  await http.post('/v1/farms').set(owner.h).send({ id, name: 'Ferme', speculations: ['volaille'], country: 'CM', ...(organisationId ? { organisation_id: organisationId } : {}) }).expect(201);
  return id;
}
const alive = async (farmId: string) => (await sql(`SELECT deleted_at FROM farms WHERE id = $1`, [farmId]))[0].deleted_at === null;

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

describe('B1 : un compte provisoire ne se prend pas avec son identifiant', () => {
  it('EF-AUT-02 / B1: invited admin and imported farmer accounts are not merged into the account of another number', async () => {
    const admin = await login();
    const o = await org('Coop B1');
    await member(admin.id, o, 'admin');
    const member1 = await login();
    await member(member1.id, o, 'membre');
    const invitedPhone = nextPhone();
    const importedPhone = nextPhone();
    await http.post(`/v1/organisations/${o}/members`).set(admin.h).send({ phone: invitedPhone, name: 'Futur admin', role: 'admin' }).expect(201);
    const csv = `phone,name,farm_name,region,speculations\n${importedPhone},Eleveur importe,Ferme importee,Centre,volaille\n`;
    const imp = await http.post('/v1/imports').set(admin.h).send({ kind: 'farmers', organisation_id: o, csv }).expect(201);
    await http.post(`/v1/imports/${imp.body.job_id}/commit`).set(admin.h).expect(200);
    const invited = (await sql(`SELECT id FROM users WHERE phone = $1`, [invitedPhone]))[0].id;
    const imported = (await sql(`SELECT id FROM users WHERE phone = $1`, [importedPhone]))[0].id;
    // The attacker logs in with his own number and the ids of the victims.
    const a1 = await login(nextPhone(), [], invited);
    const a2 = await login(nextPhone(), [], imported);
    expect((await http.get(`/v1/organisations/${o}/farms`).set(a1.h)).status).toBe(403);
    expect(await sql(`SELECT 1 FROM memberships WHERE user_id = $1 AND role = 'admin'`, [a1.id])).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM farms WHERE owner_id = $1`, [a2.id])).toHaveLength(0);
    // Nothing moved: the victims keep their rows, still provisional.
    expect((await sql(`SELECT account_status FROM users WHERE id = ANY($1)`, [[invited, imported]])).map((r) => r.account_status)).toEqual(['provisoire', 'provisoire']);
    expect(await sql(`SELECT 1 FROM memberships WHERE user_id = $1 AND role = 'admin' AND deleted_at IS NULL`, [invited])).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM farms WHERE owner_id = $1 AND deleted_at IS NULL`, [imported])).toHaveLength(1);
  });

  it('EF-AUT-02 / B1: an account that is already a member of the organisation leaves no partial merge (no 500, nothing moved)', async () => {
    const admin = await login();
    const o = await org('Coop B1 doublon');
    await member(admin.id, o, 'admin');
    const attacker = await login();
    await member(attacker.id, o, 'membre');
    const victimPhone = nextPhone();
    await http.post(`/v1/organisations/${o}/members`).set(admin.h).send({ phone: victimPhone, role: 'admin' }).expect(201);
    const victim = (await sql(`SELECT id FROM users WHERE phone = $1`, [victimPhone]))[0].id;
    await sql(`INSERT INTO farms (id, owner_id, name, speculations, country, currency) VALUES ($1, $2, 'Ferme victime', ARRAY['volaille'], 'CM', 'XAF')`, [randomUUID(), victim]);
    const phone = (await sql(`SELECT phone FROM users WHERE id = $1`, [attacker.id]))[0].phone;
    await login(phone, [], victim); // 200 (login() expects it), but nothing is merged
    expect(await sql(`SELECT 1 FROM farms WHERE owner_id = $1`, [attacker.id])).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM memberships WHERE user_id = $1`, [victim])).toHaveLength(1);
  });

  it('EF-AUT-02 / B1: an invited account is claimed by the OTP of its own number and keeps its role', async () => {
    const admin = await login();
    const o = await org('Coop B1 reclamation');
    await member(admin.id, o, 'admin');
    const phone = nextPhone();
    await http.post(`/v1/organisations/${o}/members`).set(admin.h).send({ phone, role: 'agent' }).expect(201);
    const invitee = await login(phone);
    const me = await http.get('/v1/me').set(invitee.h).expect(200);
    expect(JSON.stringify(me.body)).toContain(o);
    expect((await sql(`SELECT account_status FROM users WHERE phone = $1`, [phone]))[0].account_status).toBe('actif');
  });

  it('EF-AUT-02 (mobile): an offline account, unknown to the server, logs in with its local id and its farm is created under the real account', async () => {
    const local = randomUUID();
    const s = await login(nextPhone(), [], local);
    const id = await farm(s);
    const farms = await http.get('/v1/farms').set(s.h).expect(200);
    expect(farms.body.data.map((f: any) => f.id)).toEqual([id]);
    expect((await sql(`SELECT owner_id FROM farms WHERE id = $1`, [id]))[0].owner_id).toBe(s.id);
  });
});

describe('M10 : la liste des membres', () => {
  it('a simple member only gets his own line; a manager gets all lines with user_id and phone', async () => {
    const admin = await login();
    const simple = await login();
    const agent = await login();
    const o = await org('Coop M10');
    await member(admin.id, o, 'admin');
    await member(simple.id, o, 'membre');
    await member(agent.id, o, 'agent');
    const asMember = await http.get(`/v1/organisations/${o}/members`).set(simple.h).expect(200);
    expect(asMember.body.data).toHaveLength(1);
    expect(asMember.body.data[0].user_id).toBe(simple.id);
    expect(JSON.stringify(asMember.body)).not.toContain(admin.id);
    expect(JSON.stringify(asMember.body)).not.toContain((await sql(`SELECT phone FROM users WHERE id = $1`, [agent.id]))[0].phone);
    const asAgent = await http.get(`/v1/organisations/${o}/members`).set(agent.h).expect(200);
    expect(asAgent.body.data.map((m: any) => m.user_id)).toEqual([agent.id]);
    const asAdmin = await http.get(`/v1/organisations/${o}/members`).set(admin.h).expect(200);
    expect(asAdmin.body.data).toHaveLength(3);
    expect(asAdmin.body.data.every((m: any) => typeof m.phone === 'string' && typeof m.user_id === 'string')).toBe(true);
    // The count remains available to every member (GET /organisations/:id).
    expect((await http.get(`/v1/organisations/${o}`).set(simple.h).expect(200)).body.members_count).toBe(3);
  });

  it('contract: the rule is described in openapi.json', () => {
    const op = OPENAPI.paths['/v1/organisations/{id}/members'].get as unknown as { description?: string };
    expect(op.description).toContain('uniquement sa propre ligne');
    expect(op.description).toContain('user_id');
  });
});

describe('M3 : elevation de role', () => {
  it('a veterinaire cannot grant himself admin, grant admin, nor remove or edit an admin; the last admin stays', async () => {
    const admin = await login();
    const vet = await login();
    const o = await org('Coop M3');
    const mAdmin = await member(admin.id, o, 'admin');
    const mVet = await member(vet.id, o, 'veterinaire');
    expect((await http.patch(`/v1/members/${mVet}`).set(vet.h).send({ role: 'admin' })).status).toBe(403);
    expect((await http.patch(`/v1/members/${mAdmin}`).set(vet.h).send({ role: 'membre' })).status).toBe(403);
    expect((await http.delete(`/v1/members/${mAdmin}`).set(vet.h)).status).toBe(403);
    expect((await http.post(`/v1/organisations/${o}/members`).set(vet.h).send({ phone: nextPhone(), role: 'admin' })).status).toBe(403);
    expect((await http.post(`/v1/organisations/${o}/members`).set(vet.h).send({ phone: nextPhone(), role: 'proprietaire' })).status).toBe(403);
    expect((await http.post(`/v1/organisations/${o}/members`).set(vet.h).send({ phone: nextPhone(), role: 'agent' })).status).toBe(403); // not a manager (01 §3.2)
    expect((await sql(`SELECT role FROM memberships WHERE id = $1`, [mVet]))[0].role).toBe('veterinaire');
    expect(await sql(`SELECT 1 FROM memberships WHERE id = $1 AND deleted_at IS NULL`, [mAdmin])).toHaveLength(1);
  });

  it('the last admin cannot be removed nor demoted (409); with a second admin, one can be removed; nobody edits his own membership', async () => {
    const a1 = await login();
    const a2 = await login();
    const o = await org('Coop M3 dernier admin');
    const m1 = await member(a1.id, o, 'admin');
    expect((await http.delete(`/v1/members/${m1}`).set(a1.h)).status).toBe(409);
    expect((await http.patch(`/v1/members/${m1}`).set(a1.h).send({ role: 'membre' })).status).toBe(403); // own membership
    const m2 = await member(a2.id, o, 'admin');
    expect((await http.patch(`/v1/members/${m1}`).set(a2.h).send({ status: 'retire' })).status).toBe(200);
    expect((await http.delete(`/v1/members/${m2}`).set(a2.h)).status).toBe(409); // a1 is retired: a2 is the last one again
    expect((await http.patch(`/v1/members/${m2}`).set(a1.h).send({ role: 'membre' })).status).toBe(403); // a1 is no longer a member
  });

  it('an admin grants and removes roles up to his own', async () => {
    const admin = await login();
    const o = await org('Coop M3 admin');
    await member(admin.id, o, 'admin');
    const added = await http.post(`/v1/organisations/${o}/members`).set(admin.h).send({ phone: nextPhone(), role: 'admin' }).expect(201);
    await http.patch(`/v1/members/${added.body.id}`).set(admin.h).send({ role: 'veterinaire' }).expect(200);
    await http.delete(`/v1/members/${added.body.id}`).set(admin.h).expect(204);
  });
});

describe('M1 : propriete de la ferme (provisoire, Q-SEC-02)', () => {
  it('an agent cannot move, detach or delete the farm, even when he is admin of the target organisation', async () => {
    const owner = await login();
    const oA = await org('Coop A');
    await member(owner.id, oA, 'membre');
    const farmId = await farm(owner, oA);
    const agent = await login();
    await member(agent.id, oA, 'agent', [farmId]);
    const oB = await org('Coop B');
    await member(agent.id, oB, 'admin');
    expect((await http.patch(`/v1/farms/${farmId}`).set(agent.h).send({ organisation_id: oB, speculations: ['volaille'] })).status).toBe(403);
    expect((await http.patch(`/v1/farms/${farmId}`).set(agent.h).send({ organisation_id: null, speculations: ['volaille'] })).status).toBe(403);
    expect((await sql(`SELECT organisation_id FROM farms WHERE id = $1`, [farmId]))[0].organisation_id).toBe(oA);
    expect((await http.delete(`/v1/farms/${farmId}`).set(agent.h)).status).toBe(403);
    expect(await alive(farmId)).toBe(true);
    // The agent keeps what his role is for: he writes in the farm.
    expect((await http.patch(`/v1/farms/${farmId}`).set(agent.h).send({ name: 'Renommee', speculations: ['volaille'] })).status).toBe(200);
  });

  it('an org manager cannot delete a farm of the organisation; the owner can detach it from the organisation and delete it', async () => {
    const owner = await login();
    const o = await org('Coop M1 gestionnaire');
    await member(owner.id, o, 'membre');
    const farmId = await farm(owner, o);
    const admin = await login();
    await member(admin.id, o, 'admin');
    expect((await http.delete(`/v1/farms/${farmId}`).set(admin.h)).status).toBe(403);
    expect(await alive(farmId)).toBe(true);
    // Withdrawal: the owner leaves the organisation, which loses the access.
    expect((await http.patch(`/v1/farms/${farmId}`).set(owner.h).send({ organisation_id: null, speculations: ['volaille'] })).status).toBe(200);
    expect((await sql(`SELECT organisation_id FROM farms WHERE id = $1`, [farmId]))[0].organisation_id).toBeNull();
    expect((await http.get(`/v1/farms/${farmId}`).set(admin.h)).status).toBe(403);
    await http.delete(`/v1/farms/${farmId}`).set(owner.h).expect(204);
  });

  it('/sync/push: an agent cannot move nor delete the farm; the owner pushes his own farm', async () => {
    const owner = await login();
    const oA = await org('Coop sync A');
    await member(owner.id, oA, 'membre');
    const farmId = await farm(owner, oA);
    const agent = await login();
    await member(agent.id, oA, 'agent', [farmId]);
    const oB = await org('Coop sync B');
    await member(agent.id, oB, 'admin');
    const data = { id: farmId, name: 'Ferme', speculations: ['volaille'], country: 'CM' };
    const moved = await http.post('/v1/sync/push').set(agent.h).send({ device_id: 'dev-agent', changes: [{ entity: 'farms', op: 'upsert', id: farmId, client_rev: 5, data: { ...data, organisation_id: oB } }] });
    expect(moved.body.rejected).toHaveLength(1);
    const del = await http.post('/v1/sync/push').set(agent.h).send({ device_id: 'dev-agent', changes: [{ entity: 'farms', op: 'delete', id: farmId, client_rev: 6 }] });
    expect(del.body.rejected).toHaveLength(1);
    expect((await sql(`SELECT organisation_id, deleted_at FROM farms WHERE id = $1`, [farmId]))[0]).toEqual({ organisation_id: oA, deleted_at: null });
    const own = await http.post('/v1/sync/push').set(owner.h).send({ device_id: 'dev-owner', changes: [{ entity: 'farms', op: 'upsert', id: farmId, client_rev: 5, data: { ...data, name: 'Renommee' } }] });
    expect(own.body.rejected).toEqual([]);
  });

  it('m2: nobody but the owner restores a farm deleted by its owner', async () => {
    const owner = await login();
    const o = await org('Coop m2');
    await member(owner.id, o, 'membre');
    const farmId = await farm(owner, o);
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    await http.delete(`/v1/farms/${farmId}`).set(owner.h).expect(204);
    expect((await http.post('/v1/farms').set(agent.h).send({ id: farmId, name: 'Ressuscitee', speculations: ['volaille'], country: 'CM' })).status).toBe(404);
    expect(await alive(farmId)).toBe(false);
  });
});

describe('M2 : matrice role x action (provisoire, Q-SEC-02)', () => {
  it('support is read only: reads a farm, writes nothing (farm, dog, settings, member)', async () => {
    const owner = await login();
    const o = await org('Coop M2 support');
    await member(owner.id, o, 'membre');
    const farmId = await farm(owner, o);
    const support = await login(nextPhone(), ['support']);
    expect((await http.get(`/v1/farms/${farmId}`).set(support.h)).status).toBe(200);
    expect((await http.patch(`/v1/farms/${farmId}`).set(support.h).send({ name: 'X', speculations: ['volaille'] })).status).toBe(403);
    expect((await http.put(`/v1/farms/${farmId}/settings`).set(support.h).send({ oncall_default: { phone: '+237690009999' } })).status).toBe(403);
    expect((await http.delete(`/v1/farms/${farmId}`).set(support.h)).status).toBe(403);
    expect((await http.post(`/v1/farms/${farmId}/dogs`).set(support.h).send({ id: randomUUID(), name: 'Rex', sex: 'M' })).status).toBe(403);
    expect((await http.post(`/v1/organisations/${o}/members`).set(support.h).send({ phone: nextPhone(), role: 'admin' })).status).toBe(403);
    expect((await http.get(`/v1/organisations/${o}/farms`).set(support.h)).status).toBe(200);
    expect((await sql(`SELECT name FROM farms WHERE id = $1`, [farmId]))[0].name).toBe('Ferme');
  });

  it('settings (on-call phone): owner and org admin only; agent, veterinaire, org proprietaire and support are refused', async () => {
    const owner = await login();
    const o = await org('Coop M2 settings');
    await member(owner.id, o, 'membre');
    const farmId = await farm(owner, o);
    const roles: Record<string, Who> = {};
    for (const role of ['agent', 'veterinaire', 'proprietaire', 'admin']) {
      roles[role] = await login();
      await member(roles[role].id, o, role, role === 'agent' ? [farmId] : []);
    }
    const put = (who: Who) => http.put(`/v1/farms/${farmId}/settings`).set(who.h).send({ oncall_default: { phone: '+237690009999', name: 'x' } });
    for (const role of ['agent', 'veterinaire', 'proprietaire']) expect((await put(roles[role])).status).toBe(403);
    expect((await put(roles.admin)).status).toBe(200);
    expect((await put(owner)).status).toBe(200);
    // Reading the settings stays open to the roles that read the farm.
    expect((await http.get(`/v1/farms/${farmId}/settings`).set(roles.agent.h)).status).toBe(200);
  });

  it('a member without role on the farm reads nothing, writes nothing', async () => {
    const owner = await login();
    const o = await org('Coop M2 membre');
    const farmId = await farm(owner);
    const other = await login();
    await member(other.id, o, 'membre');
    expect((await http.get(`/v1/farms/${farmId}`).set(other.h)).status).toBe(403);
  });
});

describe('Mineurs', () => {
  it('m3: the body of a reminder confirmation cannot move the act to another subject', async () => {
    const owner = await login();
    const farmId = randomUUID();
    await http.post('/v1/farms').set(owner.h).send({ id: farmId, name: 'Chiens', speculations: ['chien'], country: 'CM' }).expect(201);
    const dog = randomUUID();
    const other = randomUUID();
    await http.post(`/v1/farms/${farmId}/dogs`).set(owner.h).send({ id: dog, name: 'Rex', sex: 'M', birth_date: '2026-10-01' }).expect(201);
    await http.post(`/v1/farms/${farmId}/dogs`).set(owner.h).send({ id: other, name: 'Autre', sex: 'M', birth_date: '2020-01-01' }).expect(201);
    const reminders = await http.get(`/v1/reminders?farm_id=${farmId}&status=ouvert`).set(owner.h).expect(200);
    const mine = reminders.body.data.find((r: any) => r.subject_id === dog);
    expect(mine).toBeDefined();
    // The REST body refuses subject_* (whitelist); the service is also reached by other channels (USSD, SMS) with a free body.
    const events = app.get(HealthEventsService);
    const r = await events.confirmReminder({ id: owner.id, phone: '', platform_roles: [] }, mine.id, { subject_id: other, subject_type: 'dog' } as never);
    expect(r.health_event?.subject_id).toBe(dog);
  });

  it('m6: a consent only refers to an organisation of the user and to a farm of the user', async () => {
    const u = await login();
    const foreignOrg = await org('Coop etrangere');
    const stranger = await login();
    const foreignFarm = await farm(stranger);
    const consent = (extra: Record<string, unknown>) => http.post('/v1/me/consents').set(u.h).send({ scope: 'partage_organisation', granted: true, text_version: 'v1', ...extra });
    expect((await consent({ organisation_id: foreignOrg })).status).toBe(403);
    expect((await consent({ farm_id: foreignFarm })).status).toBe(403);
    const mine = await org('Ma coop');
    await member(u.id, mine, 'membre');
    const myFarm = await farm(u, mine);
    expect((await consent({ organisation_id: mine, farm_id: myFarm })).status).toBe(201);
  });

  it('m1: a dog of another farm cannot be declared as a parent; a stored foreign parent keeps its name hidden in the pedigree', async () => {
    const a = await login();
    const b = await login();
    const farmA = randomUUID();
    const farmB = randomUUID();
    await http.post('/v1/farms').set(a.h).send({ id: farmA, name: 'A', speculations: ['chien'], country: 'CM' }).expect(201);
    await http.post('/v1/farms').set(b.h).send({ id: farmB, name: 'B', speculations: ['chien'], country: 'CM' }).expect(201);
    const secret = randomUUID();
    await http.post(`/v1/farms/${farmB}/dogs`).set(b.h).send({ id: secret, name: 'Secret du voisin', sex: 'M', birth_date: '2020-01-01' }).expect(201);
    const pup = randomUUID();
    const res = await http.post(`/v1/farms/${farmA}/dogs`).set(a.h).send({ id: pup, name: 'Chiot', sex: 'F', birth_date: '2024-01-01', sire_id: secret });
    expect(res.status).toBe(422);
    expect(JSON.stringify(res.body)).not.toContain('Secret du voisin');
    // A link stored before the fix: the tree keeps the id, never the name.
    await http.post(`/v1/farms/${farmA}/dogs`).set(a.h).send({ id: pup, name: 'Chiot', sex: 'F', birth_date: '2024-01-01' }).expect(201);
    await sql(`UPDATE dogs SET sire_id = $2 WHERE id = $1`, [pup, secret]);
    const ped = await http.get(`/v1/dogs/${pup}/pedigree`).set(a.h).expect(200);
    expect(JSON.stringify(ped.body)).not.toContain('Secret du voisin');
    expect(ped.body.tree.sire.id).toBe(secret);
  });
});
