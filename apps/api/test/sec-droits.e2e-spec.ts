/**
 * Droits alignes sur le dossier v2.2 (contre-revue securite v5 : R1, R2-a..h, M6).
 *  - matrice : 01 §3.2 ; consentement : 01 EF-CON-02, RG-CON-01, RG-VTR-01 et 03 §8 ; packs : 12 §7 (RG-PAR-05).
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
const nextPhone = () => `+2376900${String(50000 + ++seq).padStart(5, '0')}`;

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
const alive = async (table: string, id: string) => (await sql(`SELECT deleted_at FROM ${table} WHERE id = $1`, [id]))[0].deleted_at === null;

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

describe('R1 : annulation d un import (P7)', () => {
  it('a veterinaire cannot import at all (not an org manager): the admin is not removed by an import and its cancellation', async () => {
    const o = await org('Coop P7');
    const admin = await login();
    const vet = await login();
    await member(admin.id, o, 'admin');
    await member(vet.id, o, 'veterinaire');
    const csv = `phone,name,farm_name,region,speculations\n${admin.phone},Admin,Ferme admin,Centre,volaille\n`;
    expect((await http.post('/v1/imports').set(vet.h).send({ kind: 'farmers', organisation_id: o, csv })).status).toBe(403);
    expect((await http.post('/v1/exports').set(vet.h).send({ kind: 'csv', organisation_id: o, scope: 'farms' })).status).toBe(403);
    expect(await sql(`SELECT 1 FROM memberships WHERE user_id = $1 AND role = 'admin' AND deleted_at IS NULL`, [admin.id])).toHaveLength(1);
  });

  it('a cancellation removes only what the import created: existing memberships and accounts stay, no farm is created for an existing account', async () => {
    const o = await org('Coop R1');
    const admin = await login();
    const other = await login(); // existing account, already admin of the organisation
    await member(admin.id, o, 'admin');
    await member(other.id, o, 'admin');
    const fresh = nextPhone();
    const csv = `phone,name,farm_name,region,speculations\n${other.phone},Autre admin,Ferme autre,Centre,volaille\n${fresh},Nouveau,Ferme neuve,Centre,volaille\n`;
    const imp = await http.post('/v1/imports').set(admin.h).send({ kind: 'farmers', organisation_id: o, csv }).expect(201);
    const com = await http.post(`/v1/imports/${imp.body.job_id}/commit`).set(admin.h).expect(200);
    expect(com.body.created_farms).toBe(1);
    expect(await sql(`SELECT 1 FROM farms WHERE owner_id = $1`, [other.id])).toHaveLength(0); // existing account: no farm
    expect(await sql(`SELECT 1 FROM farms f JOIN users u ON u.id = f.owner_id WHERE u.phone = $1`, [fresh])).toHaveLength(1);
    await http.post(`/v1/imports/${imp.body.job_id}/cancel`).set(admin.h).expect(200);
    expect(await sql(`SELECT 1 FROM memberships WHERE user_id = $1 AND role = 'admin' AND deleted_at IS NULL`, [other.id])).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM memberships WHERE user_id = $1 AND role = 'admin' AND deleted_at IS NULL`, [admin.id])).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM farms f JOIN users u ON u.id = f.owner_id WHERE u.phone = $1 AND f.deleted_at IS NULL`, [fresh])).toHaveLength(0);
    expect((await sql(`SELECT deleted_at FROM users WHERE id = $1`, [other.id]))[0].deleted_at).toBeNull();
  });
});

describe('R2-a : l agent ne supprime rien (01 §3.2 : CLM sans S)', () => {
  it('an agent cannot delete a dog, a batch, an animal or a health act, in REST and in /sync/push; the owner and the org admin can', async () => {
    const { o, owner, farmId, who } = await setup('Coop R2-a', 'chien');
    const dog = randomUUID();
    const act = randomUUID();
    await http.post(`/v1/farms/${farmId}/dogs`).set(who.agent.h).send({ id: dog, name: 'Rex', sex: 'M', birth_date: '2024-01-01' }).expect(201); // C and M stay allowed
    await http.post('/v1/health-events').set(who.agent.h).send({ id: act, subject_type: 'dog', subject_id: dog, event_type: 'vaccination', event_date: '2026-11-01', disease: 'rage' }).expect(201);
    expect((await http.delete(`/v1/health-events/${act}`).set(who.agent.h)).status).toBe(403);
    expect((await http.delete(`/v1/dogs/${dog}`).set(who.agent.h)).status).toBe(403);
    const push = await http.post('/v1/sync/push').set(who.agent.h).send({ device_id: 'dev-a', changes: [
      { entity: 'dogs', op: 'delete', id: dog, client_rev: 9 },
      { entity: 'health_events', op: 'delete', id: act, client_rev: 9 },
    ] });
    expect(push.body.rejected).toHaveLength(2);
    expect(await alive('dogs', dog)).toBe(true);
    expect(await alive('health_events', act)).toBe(true);
    // The veterinaire and the org proprietaire are not owners nor admins either.
    expect((await http.delete(`/v1/dogs/${dog}`).set(who.proprietaire.h)).status).toBe(403);
    expect((await http.delete(`/v1/health-events/${act}`).set(who.veterinaire.h)).status).toBe(403);
    // The org admin and the owner keep S.
    await http.delete(`/v1/health-events/${act}`).set(who.admin.h).expect(204);
    await http.delete(`/v1/dogs/${dog}`).set(owner.h).expect(204);
    expect(o).toBeTruthy();
  });
});

describe('R2-b : le veterinaire (L + actes, RG-VTR-01), pas gestionnaire', () => {
  it('reads and records acts when the owner consented to partage_veterinaire; writes nothing else; no stocks, no members, no import/export, no org packs', async () => {
    const { o, owner, farmId, who } = await setup('Coop R2-b', 'chien');
    const dog = randomUUID();
    await http.post(`/v1/farms/${farmId}/dogs`).set(owner.h).send({ id: dog, name: 'Rex', sex: 'M', birth_date: '2024-01-01' }).expect(201);
    const vet = who.veterinaire;
    // partage_organisation alone does not open the farm to the vétérinaire (RG-VTR-01 : il faut sa désignation).
    expect((await http.get(`/v1/farms/${farmId}/dogs`).set(vet.h)).status).toBe(403);
    expect((await consent(owner, o, true, 'partage_veterinaire')).status).toBe(201);
    expect((await http.get(`/v1/farms/${farmId}/dogs`).set(vet.h)).status).toBe(200);
    expect((await http.get('/v1/farms').set(vet.h)).body.data.map((f: any) => f.id)).toContain(farmId);
    const act = randomUUID();
    await http.post('/v1/health-events').set(vet.h).send({ id: act, subject_type: 'dog', subject_id: dog, event_type: 'vaccination', event_date: '2026-11-01', disease: 'rage' }).expect(201);
    // Nothing else is writable.
    expect((await http.post(`/v1/farms/${farmId}/dogs`).set(vet.h).send({ id: randomUUID(), name: 'X', sex: 'M' })).status).toBe(403);
    expect((await http.patch(`/v1/farms/${farmId}`).set(vet.h).send({ name: 'X', speculations: ['chien'] })).status).toBe(403);
    expect((await http.put(`/v1/farms/${farmId}/settings`).set(vet.h).send({ targets: {} })).status).toBe(403);
    expect((await http.delete(`/v1/health-events/${act}`).set(vet.h)).status).toBe(403);
    // Stocks and sales: « — » for the vétérinaire.
    expect((await http.get(`/v1/farms/${farmId}/stock-summary`).set(vet.h)).status).toBe(403);
    expect((await http.get(`/v1/farms/${farmId}/sales`).set(vet.h)).status).toBe(403);
    // Not an organisation manager.
    expect((await http.post(`/v1/organisations/${o}/members`).set(vet.h).send({ phone: nextPhone(), role: 'agent' })).status).toBe(403);
    expect((await http.get(`/v1/organisations/${o}/farms`).set(vet.h)).status).toBe(403);
    expect((await http.post('/v1/exports').set(vet.h).send({ kind: 'csv', organisation_id: o, scope: 'farms' })).status).toBe(403);
    // The withdrawal of the designation is immediate.
    expect((await consent(owner, o, false, 'partage_veterinaire')).status).toBe(201);
    expect((await http.get(`/v1/farms/${farmId}/dogs`).set(vet.h)).status).toBe(403);
    expect((await http.post('/v1/health-events').set(vet.h).send({ id: randomUUID(), subject_type: 'dog', subject_id: dog, event_type: 'vaccination', event_date: '2026-11-02', disease: 'rage' })).status).toBe(403);
  });

  it('/sync/push: the vétérinaire pushes an act but not a sale', async () => {
    const { o, owner, farmId, who } = await setup('Coop R2-b sync', 'chien');
    await consent(owner, o, true, 'partage_veterinaire');
    const dog = randomUUID();
    await http.post(`/v1/farms/${farmId}/dogs`).set(owner.h).send({ id: dog, name: 'Rex', sex: 'M', birth_date: '2024-01-01' }).expect(201);
    const act = randomUUID();
    const sale = randomUUID();
    const r = await http.post('/v1/sync/push').set(who.veterinaire.h).send({ device_id: 'dev-v', changes: [
      { entity: 'health_events', op: 'upsert', id: act, client_rev: 1, data: { farm_id: farmId, subject_type: 'dog', subject_id: dog, event_type: 'vaccination', event_date: '2026-11-01', disease: 'rage' } },
      { entity: 'sales', op: 'upsert', id: sale, client_rev: 1, data: { farm_id: farmId, sale_date: '2026-11-01', product: 'chiot', quantity: 1, amount_minor: 1000, currency: 'XAF' } },
    ] });
    expect(r.body.rejected.map((x: any) => x.id)).toEqual([sale]);
    expect(await sql(`SELECT 1 FROM health_events WHERE id = $1`, [act])).toHaveLength(1);
    const pull = await http.get('/v1/sync/pull?since=0&entities=farms,dogs,sales').set(who.veterinaire.h).expect(200);
    expect(pull.body.changes.some((c: any) => c.entity === 'dogs')).toBe(true);
    expect(pull.body.changes.some((c: any) => c.entity === 'sales')).toBe(false);
  });
});

describe('R2-c : seuils (agent dans sa portee) et astreinte (proprietaire et admin)', () => {
  it('the agent changes the targets of his farm but not the on-call phone; the org admin and the owner change both', async () => {
    const { farmId, owner, who } = await setup('Coop R2-c');
    const put = (w: Who, body: object) => http.put(`/v1/farms/${farmId}/settings`).set(w.h).send(body);
    expect((await put(who.agent, { targets: { mortalite_max_pct: 4 } })).status).toBe(200);
    expect((await put(who.agent, { targets: {}, oncall_default: { phone: '+237690009999', name: 'agent' } })).status).toBe(403);
    expect((await put(who.membre, { targets: {} })).status).toBe(403);
    expect((await put(who.veterinaire, { targets: {} })).status).toBe(403);
    expect((await put(who.admin, { oncall_default: { phone: '+237690009998', name: 'admin' } })).status).toBe(200);
    expect((await put(owner, { oncall_default: { phone: '+237690009997', name: 'owner' } })).status).toBe(200);
    // The on-call phone is not served to those who cannot change it.
    expect((await http.get(`/v1/farms/${farmId}/settings`).set(who.agent.h)).body.oncall_default).toEqual({});
    expect((await http.get(`/v1/farms/${farmId}/settings`).set(who.admin.h)).body.oncall_default).toMatchObject({ phone: '+237690009997' });
  });
});

describe('R2-d : surveillance (tableau de bord) : l agent la lit dans sa portee', () => {
  it('the agent reads the dashboard on his scope only; a member and the vétérinaire do not; the admin reads every shared farm', async () => {
    const { o, farmId, who } = await setup('Coop R2-d');
    const second = await login();
    await member(second.id, o, 'membre');
    await consent(second, o);
    await http.post('/v1/farms').set(second.h).send({ id: randomUUID(), name: 'Autre', speculations: ['volaille'], country: 'CM', organisation_id: o }).expect(201);
    const dash = (w: Who) => http.get(`/v1/organisations/${o}/dashboard?speculation=volaille&disease=newcastle`).set(w.h);
    const asAdmin = await dash(who.admin);
    const asAgent = await dash(who.agent);
    if (asAdmin.status !== 200) throw new Error(`dashboard admin ${asAdmin.status} ${JSON.stringify(asAdmin.body)}`);
    expect(asAdmin.body.kpis.total_farmers).toBe(2);
    expect(asAgent.status).toBe(200);
    expect(asAgent.body.kpis.total_farmers).toBe(1);
    expect((await dash(who.membre)).status).toBe(403);
    expect((await dash(who.veterinaire)).status).toBe(403);
    expect(farmId).toBeTruthy();
  });
});

describe('R2-e : packs d organisation reserves a l admin', () => {
  it('proprietaire, vétérinaire and agent cannot read nor author the organisation packs; the admin can', async () => {
    const { o, who } = await setup('Coop R2-e');
    const code = `org.droits-${o.slice(0, 8)}`;
    await sql(`INSERT INTO param_packs (code, level, scope_ref, title) VALUES ($1, 'org', $2, 'Pack org')`, [code, o]);
    for (const role of ['proprietaire', 'veterinaire', 'agent', 'membre']) {
      expect((await http.get(`/v1/studio/packs/${code}/versions`).set(who[role].h)).status).toBe(403);
      expect((await http.post(`/v1/studio/packs/${code}/versions`).set(who[role].h).send({ changelog: 'x' })).status).toBe(403);
    }
    expect((await http.get(`/v1/studio/packs/${code}/versions`).set(who.admin.h)).status).toBe(200);
  });
});

describe('R2-f : support (PROVISOIRE, Q-SEC-02)', () => {
  it('support reads only the farms their owner shares with an organisation; nothing without the consent, nothing in write', async () => {
    const { o, owner, farmId } = await setup('Coop R2-f');
    const support = await login(nextPhone(), ['support']);
    expect((await http.get(`/v1/farms/${farmId}`).set(support.h)).status).toBe(200);
    expect((await http.patch(`/v1/farms/${farmId}`).set(support.h).send({ name: 'X', speculations: ['volaille'] })).status).toBe(403);
    await consent(owner, o, false);
    expect((await http.get(`/v1/farms/${farmId}`).set(support.h)).status).toBe(403);
    // A farm that belongs to no organisation is private to its owner.
    const solo = await login();
    const soloFarm = randomUUID();
    await http.post('/v1/farms').set(solo.h).send({ id: soloFarm, name: 'Privee', speculations: ['volaille'], country: 'CM' }).expect(201);
    expect((await http.get(`/v1/farms/${soloFarm}`).set(support.h)).status).toBe(403);
  });
});

describe('R2-h : RG-PAR-05, protocole sanitaire obligatoire', () => {
  it('a pack that changes a mandatory protocol is not published without the approval of a referent_sanitaire', async () => {
    const author = await login(nextPhone(), ['param_author']);
    const reviewer = await login(nextPhone(), ['param_reviewer']);
    const publisher = await login(nextPhone(), ['param_publisher']);
    const referent = await login(nextPhone(), ['referent_sanitaire']);
    // C-01 (MP-PARC-05): the role alone no longer makes a referent; an active expert attestation verified by another person does.
    await sql(
      `INSERT INTO expert_attestations (id, user_id, quality, country, scope, proof_ref, verified_by, verified_at, expires_on)
       VALUES (gen_random_uuid(), $1, 'veterinaire', 'CM', 'plateforme', 'ONV-CM-0001', $2, now(), '2099-12-31')`,
      [referent.id, publisher.id],
    );
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author.h).send({ changelog: 'protocole' }).expect(201);
    const content = draft.body.content;
    const mandatory = content.objects.find((o: any) => o.kind === 'vaccination_protocol' && o.mandatory === true);
    expect(mandatory).toBeDefined();
    mandatory.steps[0].offset_days = Number(mandatory.steps[0].offset_days) + 1;
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(author.h).send({ content }).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(author.h).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(reviewer.h).send({ decision: 'approuve' }).expect(201);
    const refused = await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(publisher.h).send({}).expect(422);
    expect(refused.body.error.details).toMatchObject({ rule: 'RG-PAR-05' });
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(referent.h).send({ decision: 'approuve' }).expect(201);
    await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(publisher.h).send({}).expect(200);
  });

  it('a pack that touches no mandatory protocol does not need the referent', async () => {
    const author = await login(nextPhone(), ['param_author']);
    const reviewer = await login(nextPhone(), ['param_reviewer']);
    const publisher = await login(nextPhone(), ['param_publisher']);
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author.h).send({ changelog: 'sms' }).expect(201);
    const content = draft.body.content;
    content.objects = content.objects.map((o: any) => (o.kind === 'message_template' && o.code === 'rappel_sms' && o.lang === 'fr' ? { ...o, text: `${o.text} Merci.` } : o));
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(author.h).send({ content }).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(author.h).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(reviewer.h).send({ decision: 'approuve' }).expect(201);
    await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(publisher.h).send({}).expect(200);
  });
});

describe('M6 : consentement avant partage (EF-CON-02, RG-CON-01, 03 §8)', () => {
  it('a farm is attached only with the consent of its owner for that organisation, and a withdrawal cuts the access at once', async () => {
    const o = await org('Coop M6');
    const other = await org('Autre coop');
    const owner = await login();
    await member(owner.id, o, 'membre');
    await member(owner.id, other, 'membre');
    const farmId = randomUUID();
    await http.post('/v1/farms').set(owner.h).send({ id: farmId, name: 'Ferme', speculations: ['volaille'], country: 'CM' }).expect(201);
    const attach = (org_id: string) => http.patch(`/v1/farms/${farmId}`).set(owner.h).send({ organisation_id: org_id, speculations: ['volaille'] });
    expect((await attach(o)).status).toBe(422); // no consent yet
    await consent(owner, other); // another organisation: no use
    expect((await attach(o)).status).toBe(422);
    await consent(owner, o);
    expect((await attach(o)).status).toBe(200);
    const agent = await login();
    const admin = await login();
    await member(agent.id, o, 'agent', [farmId]);
    await member(admin.id, o, 'admin');
    expect((await http.get(`/v1/farms/${farmId}`).set(agent.h)).status).toBe(200);
    expect((await http.get(`/v1/farms/${farmId}`).set(admin.h)).status).toBe(200);
    // Withdrawal: the latest record per (user, scope, organisation) counts; effective at once, the farm stays attached.
    await consent(owner, o, false);
    expect((await http.get(`/v1/farms/${farmId}`).set(agent.h)).status).toBe(403);
    expect((await http.get(`/v1/farms/${farmId}`).set(admin.h)).status).toBe(403);
    expect((await http.get('/v1/farms').set(agent.h)).body.data).toEqual([]);
    const pull = await http.get('/v1/sync/pull?since=0&entities=farms').set(agent.h).expect(200);
    expect(pull.body.changes.filter((c: any) => c.entity === 'farms')).toEqual([]);
    expect((await sql(`SELECT organisation_id FROM farms WHERE id = $1`, [farmId]))[0].organisation_id).toBe(o);
    // The owner is not affected.
    expect((await http.get(`/v1/farms/${farmId}`).set(owner.h)).status).toBe(200);
    // Granting again reopens it (a new record).
    await consent(owner, o, true);
    expect((await http.get(`/v1/farms/${farmId}`).set(agent.h)).status).toBe(200);
  });

  it('an imported farm stays invisible to the organisation (list, dashboard, export, alerts) until the farmer consents; a withdrawal hides it again', async () => {
    const o = await org('Coop M6 import');
    const admin = await login();
    await member(admin.id, o, 'admin');
    const phone = nextPhone();
    const csv = `phone,name,farm_name,region,speculations\n${phone},Eleveur,Ferme importee,Centre,volaille\n`;
    const imp = await http.post('/v1/imports').set(admin.h).send({ kind: 'farmers', organisation_id: o, csv }).expect(201);
    await http.post(`/v1/imports/${imp.body.job_id}/commit`).set(admin.h).expect(200);
    const farmId = (await sql(`SELECT f.id FROM farms f JOIN users u ON u.id = f.owner_id WHERE u.phone = $1`, [phone]))[0].id;
    await sql(`INSERT INTO alert_events (id, farm_id, organisation_id, rule_code, source, severity, status, title) VALUES (gen_random_uuid(), $1, $2, 'mortalite_journaliere', 'daily_logs', 'critique', 'ouverte', 'Mortalité')`, [farmId, o]);
    const view = async () => ({
      list: (await http.get(`/v1/organisations/${o}/farms`).set(admin.h).expect(200)).body.data.map((f: any) => f.id),
      exported: (await http.post('/v1/exports').set(admin.h).send({ kind: 'csv', organisation_id: o, scope: 'farms' }).expect(200)).text,
      alerts: (await http.get(`/v1/alerts?organisation_id=${o}`).set(admin.h).expect(200)).body.data.length,
      farmers: (await http.get(`/v1/organisations/${o}/dashboard?speculation=volaille&disease=newcastle`).set(admin.h)).body.kpis?.total_farmers ?? 0,
      direct: (await http.get(`/v1/farms/${farmId}`).set(admin.h)).status,
    });
    const before = await view();
    expect(before.list).toEqual([]);
    expect(before.exported).not.toContain('Ferme importee');
    expect(before.alerts).toBe(0);
    expect(before.farmers).toBe(0);
    // The farmer claims the account by OTP, then consents through the app.
    const farmer = await login(phone);
    expect((await consent(farmer, o)).status).toBe(201);
    const shared = await view();
    expect(shared.list).toEqual([farmId]);
    expect(shared.exported).toContain('Ferme importee');
    expect(shared.alerts).toBe(1);
    expect(shared.farmers).toBe(1);
    await consent(farmer, o, false);
    const after = await view();
    expect(after.list).toEqual([]);
    expect(after.exported).not.toContain('Ferme importee');
    expect(after.alerts).toBe(0);
    expect(after.farmers).toBe(0);
  });
});

describe('contrat openapi', () => {
  it('describes the rules of the matrix (settings, members, farm write) and the consent required to attach', () => {
    const { OPENAPI } = require('./openapi-contract'); // eslint-disable-line @typescript-eslint/no-var-requires
    const op = (path: string, method: string) => (OPENAPI.paths[path][method] as { description?: string }).description ?? '';
    expect(op('/v1/farms/{id}/settings', 'put')).toContain("oncall_default) : propriétaire et administrateur seulement");
    expect(op('/v1/farms/{id}/settings', 'put')).toContain('agent dans sa portée');
    expect(op('/v1/farms/{id}', 'patch')).toContain('RG-CON-01');
    expect(op('/v1/organisations/{id}/members', 'get')).toContain('le vétérinaire compris');
    expect(op('/v1/organisations/{id}/members', 'post')).toContain("le vétérinaire n'en est pas un");
  });
});

describe('M6 : adhesion retiree (EF-CON-02)', () => {
  it('when the organisation removes the farmer, the farm leaves the list, dashboard, export and sync at once; it stays attached and returns with a readmission', async () => {
    const o = await org('Coop retrait');
    const admin = await login();
    const agent = await login();
    const owner = await login();
    await member(admin.id, o, 'admin');
    const memberId = await member(owner.id, o, 'membre');
    expect((await consent(owner, o)).status).toBe(201);
    const farmId = randomUUID();
    await http.post('/v1/farms').set(owner.h).send({ id: farmId, name: 'Ferme retrait', speculations: ['volaille'], country: 'CM', organisation_id: o }).expect(201);
    await member(agent.id, o, 'agent', [farmId]);
    const view = async () => ({
      list: (await http.get(`/v1/organisations/${o}/farms`).set(admin.h).expect(200)).body.data.length,
      farmers: (await http.get(`/v1/organisations/${o}/dashboard?speculation=volaille&disease=newcastle`).set(admin.h)).body.kpis?.total_farmers ?? 0,
      exported: (await http.post('/v1/exports').set(admin.h).send({ kind: 'csv', organisation_id: o, scope: 'farms' }).expect(200)).text.includes('Ferme retrait'),
      pulled: (await http.get('/v1/sync/pull?since=0&entities=farms').set(agent.h).expect(200)).body.changes.length,
    });
    expect(await view()).toEqual({ list: 1, farmers: 1, exported: true, pulled: 1 });
    await http.delete(`/v1/members/${memberId}`).set(admin.h).expect(204);
    expect(await view()).toEqual({ list: 0, farmers: 0, exported: false, pulled: 0 });
    expect((await sql(`SELECT organisation_id FROM farms WHERE id = $1`, [farmId]))[0].organisation_id).toBe(o);
    // Readmitted: the sharing resumes (the latest consent still counts).
    await member(owner.id, o, 'membre');
    expect((await view()).list).toBe(1);
  });

  it('a removed member can still withdraw the consent (201); a grant without an active membership is refused (403)', async () => {
    const o = await org('Coop retrait consentement');
    const owner = await login();
    const mid = await member(owner.id, o, 'membre');
    expect((await consent(owner, o)).status).toBe(201);
    await sql(`UPDATE memberships SET status = 'retire', deleted_at = now() WHERE id = $1`, [mid]);
    expect((await consent(owner, o, true)).status).toBe(403);
    expect((await consent(owner, o, false)).status).toBe(201);
    const stranger = await login();
    expect((await consent(stranger, o, true)).status).toBe(403);
    expect((await consent(stranger, o, false)).status).toBe(201);
  });
});
