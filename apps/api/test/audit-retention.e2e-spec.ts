/**
 * Journal d'audit (revue securite v5 M11) et conservation des donnees (M9, loi 2024/017, EF-CON-04, GOV-07).
 * Un scenario par action tracee ; un scenario par effacement. Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { existsSync, mkdirSync, mkdtempSync, utimesSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const EXPORTS_DIR = mkdtempSync(join(tmpdir(), 'rf-exports-'));
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  PACKS_DIR: resolve(__dirname, '../../../packages/params/packs'),
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR,
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp, prepareRuntime } = require('../src/bootstrap');
const { RetentionService } = require('../src/users/retention.service');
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
const nextPhone = () => `+2376900${String(40000 + ++seq).padStart(5, '0')}`;

async function login(roles: string[] = []): Promise<Who> {
  const phone = nextPhone();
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
async function farm(owner: Who, extra: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  await http.post('/v1/farms').set(owner.h).send({ id, name: 'Ferme', speculations: ['chien'], country: 'CM', ...extra }).expect(201);
  return id;
}
/** The owner consents to the sharing with the organisation (needed before attaching a farm, EF-CON-02). */
const consent = (owner: Who, organisationId: string) =>
  http.post('/v1/me/consents').set(owner.h).send({ scope: 'partage_organisation', granted: true, text_version: 'v1', organisation_id: organisationId }).expect(201);
const dog = async (who: Who, farmId: string, expected = 201): Promise<string> => {
  const id = randomUUID();
  await http.post(`/v1/farms/${farmId}/dogs`).set(who.h).send({ id, name: 'Rex', sex: 'M', birth_date: '2024-01-01' }).expect(expected);
  return id;
};
/** DELETE /me with a fresh OTP of the account's number (05 section 3). */
const deletion = async (who: Who) => {
  const code = (await http.post('/v1/auth/otp/request').send({ phone: who.phone }).expect(200)).body.dev_code as string;
  return http.delete('/v1/me').set(who.h).send({ otp_code: code });
};
const trail = (where: string, params: unknown[]) =>
  sql(`SELECT entity, entity_id, action, actor_id, actor_role, on_behalf_of_farm_id, diff FROM audit_log WHERE ${where} ORDER BY id`, params);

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

describe('M11 : journal d audit, une ligne par action sensible, dans la transaction de l action', () => {
  it('membres : ajout, changement de role, retrait ; acteur, role et cible en identifiants, sans telephone ni nom', async () => {
    const admin = await login();
    const o = await org('Coop audit membres');
    await member(admin.id, o, 'admin');
    const phone = nextPhone();
    const added = await http.post(`/v1/organisations/${o}/members`).set(admin.h).send({ phone, name: 'Nom Secret', role: 'agent' }).expect(201);
    await http.patch(`/v1/members/${added.body.id}`).set(admin.h).send({ role: 'veterinaire' }).expect(200);
    await http.patch(`/v1/members/${added.body.id}`).set(admin.h).send({ farmer_scope: [] }).expect(200);
    await http.delete(`/v1/members/${added.body.id}`).set(admin.h).expect(204);
    const rows = await trail(`entity = 'memberships' AND entity_id = $1`, [added.body.id]);
    expect(rows.map((r) => r.action)).toEqual(['create', 'role_change', 'update', 'delete']);
    for (const r of rows) expect(r).toMatchObject({ actor_id: admin.id, actor_role: 'admin' });
    expect(rows[0].diff).toMatchObject({ organisation_id: o, user_id: added.body.user_id, role: 'agent' });
    expect(rows[1].diff.before.role).toBe('agent');
    expect(rows[1].diff.after.role).toBe('veterinaire');
    const raw = JSON.stringify(rows);
    expect(raw).not.toContain(phone);
    expect(raw).not.toContain('Nom Secret');
  });

  it('un refus (403) n ecrit aucune ligne : l action et sa trace vont ensemble', async () => {
    const o = await org('Coop audit refus');
    const simple = await login();
    const m = await member(simple.id, o, 'membre');
    const other = await login();
    const before = (await sql(`SELECT count(*)::int AS n FROM audit_log`))[0].n;
    await http.patch(`/v1/members/${m}`).set(other.h).send({ role: 'admin' }).expect(403);
    expect((await sql(`SELECT count(*)::int AS n FROM audit_log`))[0].n).toBe(before);
  });

  it('suppression d une ferme, d un chien, d un acte de sante, d un lot et d un animal : une ligne chacun', async () => {
    const owner = await login();
    const f = await farm(owner);
    const d = await dog(owner, f);
    const act = randomUUID();
    await http.post('/v1/health-events').set(owner.h).send({ id: act, subject_type: 'dog', subject_id: d, event_type: 'vaccination', event_date: '2026-01-10', disease: 'rage' }).expect(201);
    await http.delete(`/v1/health-events/${act}`).set(owner.h).expect(204);
    await http.delete(`/v1/dogs/${d}`).set(owner.h).expect(204);
    const farmer = await login();
    const f2 = await farm(farmer, { speculations: ['volaille'] });
    const batch = randomUUID();
    const b = await http.post(`/v1/farms/${f2}/batches`).set(farmer.h).send({ id: batch, name: 'L1', start_date: '2026-01-01', initial_count: 10, species: 'poulet_chair' });
    expect(b.status).toBe(201);
    await http.delete(`/v1/batches/${batch}`).set(farmer.h).expect(204);
    await http.delete(`/v1/farms/${f}`).set(owner.h).expect(204);
    const rows = await trail(`action = 'delete' AND actor_id = ANY($1)`, [[owner.id, farmer.id]]);
    const got = rows.map((r) => `${r.entity}:${r.entity_id}`);
    expect(got).toEqual(expect.arrayContaining([`health_events:${act}`, `dogs:${d}`, `farms:${f}`]));
    expect(got).toContain(`batches:${batch}`);
    for (const r of rows) expect(r).toMatchObject({ actor_role: 'eleveur', on_behalf_of_farm_id: null });
  });

  it('suppression par /sync/push : une ligne, comme en REST', async () => {
    const owner = await login();
    const f = await farm(owner);
    const d = await dog(owner, f);
    const res = await http.post('/v1/sync/push').set(owner.h).send({ device_id: 'dev-audit', changes: [{ entity: 'dogs', op: 'delete', id: d, client_rev: 9 }] }).expect(200);
    expect(res.body.rejected).toEqual([]);
    expect(await trail(`entity = 'dogs' AND entity_id = $1 AND action = 'delete'`, [d])).toHaveLength(1);
  });

  it('rattachement d une ferme a une organisation : avant et apres, par le proprietaire', async () => {
    const owner = await login();
    const o = await org('Coop audit rattachement');
    await member(owner.id, o, 'membre');
    await consent(owner, o);
    const f = await farm(owner);
    const att = await http.patch(`/v1/farms/${f}`).set(owner.h).send({ organisation_id: o, speculations: ['chien'] });
    expect(att.status).toBe(200);
    await http.patch(`/v1/farms/${f}`).set(owner.h).send({ organisation_id: null, speculations: ['chien'] }).expect(200);
    const rows = await trail(`entity = 'farms' AND entity_id = $1 AND action = 'update'`, [f]);
    expect(rows.map((r) => r.diff.organisation_id)).toEqual([{ from: null, to: o }, { from: o, to: null }]);
    expect(rows[0]).toMatchObject({ actor_id: owner.id, actor_role: 'eleveur' });
  });

  it('import (commit et annulation) : acteur, organisation, nombre de lignes, jamais les numeros', async () => {
    const admin = await login();
    const o = await org('Coop audit import');
    await member(admin.id, o, 'admin');
    const phone = nextPhone();
    const csv = `phone,name,farm_name,region,speculations\n${phone},Eleveur Importe,Ferme importee,Centre,volaille\n`;
    const imp = await http.post('/v1/imports').set(admin.h).send({ kind: 'farmers', organisation_id: o, csv }).expect(201);
    await http.post(`/v1/imports/${imp.body.job_id}/commit`).set(admin.h).expect(200);
    await http.post(`/v1/imports/${imp.body.job_id}/cancel`).set(admin.h).expect(200);
    const rows = await trail(`entity = 'import_jobs' AND entity_id = $1`, [imp.body.job_id]);
    expect(rows.map((r) => [r.action, r.diff.step])).toEqual([['import', 'commit'], ['import', 'cancel']]);
    expect(rows[0]).toMatchObject({ actor_id: admin.id, actor_role: 'admin' });
    expect(rows[0].diff).toMatchObject({ organisation_id: o, rows: 1, created_farms: 1, new_members: 1 });
    expect(JSON.stringify(rows)).not.toContain(phone);
    expect(JSON.stringify(rows)).not.toContain('Eleveur Importe');
  });

  it('export CSV (propre et d organisation) et export de portabilite : une ligne, avec l empreinte du fichier, sans le contenu', async () => {
    const admin = await login();
    const o = await org('Coop audit export');
    await member(admin.id, o, 'admin');
    await consent(admin, o);
    await farm(admin, { organisation_id: o, manager_name: 'Gerant Secret' });
    const mine = await http.post('/v1/exports').set(admin.h).send({ kind: 'csv', scope: 'farms' }).expect(200);
    const orgs = await http.post('/v1/exports').set(admin.h).send({ kind: 'csv', scope: 'farms', organisation_id: o }).expect(200);
    const portability = await http.post('/v1/me/export').set(admin.h);
    expect([200, 201, 202]).toContain(portability.status);
    const jobMine = await trail(`entity = 'export_jobs' AND entity_id = $1`, [mine.headers['x-export-job-id']]);
    const jobOrg = await trail(`entity = 'export_jobs' AND entity_id = $1`, [orgs.headers['x-export-job-id']]);
    expect(jobMine[0]).toMatchObject({ action: 'export', actor_id: admin.id, actor_role: 'eleveur' });
    expect(jobOrg[0]).toMatchObject({ action: 'export', actor_id: admin.id, actor_role: 'admin' });
    expect(jobOrg[0].diff).toMatchObject({ scope: 'farms', organisation_id: o, farms: 1 });
    expect(jobOrg[0].diff.file_hash).toMatch(/^[0-9a-f]{64}$/);
    const file = (await sql(`SELECT file_hash FROM export_jobs WHERE id = $1`, [orgs.headers['x-export-job-id']]))[0];
    expect(file.file_hash).toBe(jobOrg[0].diff.file_hash);
    expect(await trail(`entity = 'account_requests' AND action = 'export' AND actor_id = $1`, [admin.id])).toHaveLength(1);
    expect(JSON.stringify([jobMine, jobOrg])).not.toContain('Gerant Secret');
  });

  it('lectures du role support : une ligne par requete GET (acteur support), aucune pour un autre role ni pour une ecriture', async () => {
    const owner = await login();
    const o = await org('Coop audit support');
    await member(owner.id, o, 'admin');
    const f = await farm(owner);
    const support = await login(['support']);
    // Whatever the access matrix answers (Q-SEC-02), the read of `support` is traced once, before the answer.
    await http.get(`/v1/organisations/${o}`).set(support.h);
    const rows = await trail(`action = 'access' AND actor_id = $1 AND entity_id = $2`, [support.id, o]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_role: 'support', entity: 'organisations/:id', diff: { method: 'GET' } });
    await http.get(`/v1/farms/${f}`).set(owner.h).expect(200);
    expect(await trail(`action = 'access' AND actor_id = $1`, [owner.id])).toHaveLength(0);
    // A refused read is traced too (an attempt), and the query keeps identifiers only, with a request id sent back in the header.
    const denied = await http.get(`/v1/farms/${randomUUID()}?q=Awa%20Secrete&farm_id=${f}`).set(support.h).set('x-request-id', 'req-support-0001');
    expect(denied.status).toBe(404);
    expect(denied.headers['x-request-id']).toBe('req-support-0001');
    const attempts = await trail(`action = 'access' AND actor_id = $1 AND diff->>'request_id' = 'req-support-0001'`, [support.id]);
    expect(attempts).toHaveLength(1);
    expect(attempts[0].diff.query).toEqual({ q: '[omis]', farm_id: f });
    expect(JSON.stringify(attempts)).not.toContain('Secrete');
    expect(rows[0].diff.request_id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('ecriture d un agent : on_behalf_of_farm_id = la ferme ; l ecriture du proprietaire n en ecrit pas', async () => {
    const owner = await login();
    const o = await org('Coop audit agent');
    await member(owner.id, o, 'membre');
    await consent(owner, o);
    const f = await farm(owner, { organisation_id: o });
    const agent = await login();
    await member(agent.id, o, 'agent', [f]);
    const ownDog = await dog(owner, f);
    const agentDog = await dog(agent, f);
    expect(await trail(`entity_id = $1`, [ownDog])).toHaveLength(0);
    const rows = await trail(`entity = 'dogs' AND entity_id = $1`, [agentDog]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'create', actor_id: agent.id, actor_role: 'agent', on_behalf_of_farm_id: f });
    // The same through the sync (agent updates the dog).
    const push = await http
      .post('/v1/sync/push')
      .set(agent.h)
      .send({ device_id: 'dev-agent-audit', changes: [{ entity: 'dogs', op: 'upsert', id: agentDog, client_rev: 3, data: { id: agentDog, farm_id: f, name: 'Rex2', sex: 'M', birth_date: '2024-01-01' } }] })
      .expect(200);
    expect(push.body.rejected).toEqual([]);
    const after = await trail(`entity = 'dogs' AND entity_id = $1`, [agentDog]);
    expect(after.map((r) => r.action)).toEqual(['create', 'update']);
    expect(after[1]).toMatchObject({ on_behalf_of_farm_id: f, actor_role: 'agent' });
  });

  it('suppression de compte : une ligne systeme, avec la demande et le nombre de fermes', async () => {
    const u = await login();
    await farm(u);
    const req = await deletion(u);
    expect([200, 201, 202]).toContain(req.status);
    await sql(`UPDATE account_requests SET scheduled_for = now() - interval '1 minute' WHERE id = $1`, [req.body.request_id]);
    await app.get(RetentionService).purgeExpiredDeletions();
    const rows = await trail(`entity = 'users' AND entity_id = $1`, [u.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ action: 'delete', actor_id: null, actor_role: 'systeme', diff: { request_id: req.body.request_id, farms: 1 } });
  });

  it('B-A1 : une fusion de conflit de synchro ne journalise que les NOMS des champs, jamais les valeurs (nom, lieu, gerant)', async () => {
    const owner = await login();
    const f = randomUUID();
    const data = { id: f, name: 'Ferme Nom Tres Secret', speculations: ['chien'], country: 'CM', locality: 'Quartier Secret', manager_name: 'Gerant Secret' };
    const push = (device: string, rev: number, d: Record<string, unknown>) =>
      http.post('/v1/sync/push').set(owner.h).send({ device_id: device, changes: [{ entity: 'farms', op: 'upsert', id: f, client_rev: rev, data: d }] }).expect(200);
    await push('dev-A', 5, data);
    const second = await push('dev-B', 3, { ...data, name: 'Autre Nom Secret', manager_name: 'Autre Gerant' });
    expect(second.body.conflicts?.length ?? 0).toBeGreaterThanOrEqual(1);
    const rows = await trail(`entity = 'farms' AND entity_id = $1 AND action = 'conflict_merge'`, [f]);
    expect(rows).toHaveLength(1);
    expect(rows[0].diff).toEqual({ fields: ['manager_name', 'name'] });
    expect(JSON.stringify(rows)).not.toMatch(/Secret|Autre/);
  });

  it('un UPDATE, un DELETE recent et un TRUNCATE de audit_log echouent (ajout seul)', async () => {
    const owner = await login();
    const f = await farm(owner);
    await http.delete(`/v1/farms/${f}`).set(owner.h).expect(204);
    await expect(sql(`UPDATE audit_log SET actor_id = NULL WHERE entity_id = $1`, [f])).rejects.toThrow(/ajout seul/);
    await expect(sql(`DELETE FROM audit_log WHERE entity_id = $1`, [f])).rejects.toThrow(/ajout seul/);
    await expect(sql(`TRUNCATE audit_log`)).rejects.toThrow(/ajout seul/);
    expect(await trail(`entity_id = $1`, [f])).toHaveLength(1);
  });
});

describe('M9 : suppression de compte et conservation', () => {
  it('EF-CON-04 : apres l execution, ni telephone ni nom en base ; jetons, OTP, evenements, prospects et fichiers d export effaces ; messages anonymises', async () => {
    const u = await login();
    const f = await farm(u, { manager_name: 'Gerant Secret', locality: 'Village Secret', gps_lat: 3.85, gps_lng: 11.5 });
    await sql(`UPDATE users SET full_name = 'Awa Secrete', email = 'awa@example.org' WHERE id = $1`, [u.id]);
    await http.post('/v1/me/export').set(u.h);
    const exportReq = (await sql(`SELECT id FROM account_requests WHERE user_id = $1 AND type = 'export'`, [u.id]))[0].id;
    const exportDir = join(EXPORTS_DIR, 'account', exportReq);
    expect(existsSync(join(exportDir, 'export.json'))).toBe(true);
    const csv = await http.post('/v1/exports').set(u.h).send({ kind: 'csv', scope: 'farms' }).expect(200);
    const csvFile = (await sql(`SELECT file_uri FROM export_jobs WHERE id = $1`, [csv.headers['x-export-job-id']]))[0].file_uri.replace('file://', '');
    expect(existsSync(csvFile)).toBe(true);
    await sql(`INSERT INTO analytics_events (user_id, name, ts) VALUES ($1, 'app_open', now()), ($1, 'screen', now())`, [u.id]);
    await sql(`INSERT INTO leads (phone, name, source) VALUES ($1, 'Awa Secrete', 'site')`, [u.phone]);
    await sql(`INSERT INTO outbound_messages (recipient_user_id, recipient_phone, channel, template_code, body) VALUES ($1, $2, 'sms', 'rappel', 'Rex doit etre vaccine')`, [u.id, u.phone]);
    await sql(`INSERT INTO outbound_messages (recipient_phone, channel, template_code, body) VALUES ($1, 'sms', 'rappel', 'Sans compte')`, [u.phone]);
    expect((await sql(`SELECT count(*)::int AS n FROM refresh_tokens WHERE user_id = $1`, [u.id]))[0].n).toBeGreaterThan(0);
    expect((await sql(`SELECT count(*)::int AS n FROM otp_codes WHERE phone = $1`, [u.phone]))[0].n).toBeGreaterThan(0);

    const req = (await deletion(u)).body;
    // Within the withdrawal period nothing is touched.
    await app.get(RetentionService).purgeExpiredDeletions();
    expect((await sql(`SELECT phone FROM users WHERE id = $1`, [u.id]))[0].phone).toBe(u.phone);
    await sql(`UPDATE account_requests SET scheduled_for = now() - interval '1 minute' WHERE id = $1`, [req.request_id]);
    await app.get(RetentionService).purgeExpiredDeletions();

    const user = (await sql(`SELECT phone, full_name, email, account_status, deleted_at, platform_roles FROM users WHERE id = $1`, [u.id]))[0];
    expect(user).toMatchObject({ phone: `supprime:${u.id}`, full_name: null, email: null, account_status: 'cloture', platform_roles: [] });
    expect(user.deleted_at).not.toBeNull();
    // Nothing identifying left anywhere in the tables that carried it.
    for (const [table, col] of [['users', 'phone'], ['otp_codes', 'phone'], ['leads', 'phone'], ['outbound_messages', 'recipient_phone']] as const) {
      expect(await sql(`SELECT 1 FROM ${table} WHERE ${col} = $1`, [u.phone])).toHaveLength(0);
    }
    expect(await sql(`SELECT 1 FROM users WHERE full_name = 'Awa Secrete' OR email = 'awa@example.org'`)).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM leads WHERE name = 'Awa Secrete'`)).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM refresh_tokens WHERE user_id = $1`, [u.id])).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM analytics_events WHERE user_id = $1`, [u.id])).toHaveLength(0);
    const msgs = await sql(`SELECT recipient_phone, body FROM outbound_messages WHERE template_code = 'rappel'`);
    expect(msgs.length).toBeGreaterThanOrEqual(2);
    expect(msgs.every((m) => m.recipient_phone === '***' && m.body === null)).toBe(true);
    // Export files and links.
    expect(existsSync(exportDir)).toBe(false);
    expect(existsSync(csvFile)).toBe(false);
    expect((await sql(`SELECT export_uri FROM account_requests WHERE id = $1`, [exportReq]))[0].export_uri).toBeNull();
    expect((await sql(`SELECT file_uri FROM export_jobs WHERE id = $1`, [csv.headers['x-export-job-id']]))[0].file_uri).toBeNull();
    // The farm is closed and stripped of what identifies a person.
    const farmRow = (await sql(`SELECT name, manager_name, locality, gps_lat, gps_lng, deleted_at FROM farms WHERE id = $1`, [f]))[0];
    expect(farmRow).toMatchObject({ name: 'Exploitation supprimee', manager_name: null, locality: null, gps_lat: null, gps_lng: null });
    expect(farmRow.deleted_at).not.toBeNull();
    expect((await sql(`SELECT status FROM account_requests WHERE id = $1`, [req.request_id]))[0].status).toBe('executee');
    // The old tokens no longer open anything and the number can sign up again as a new account.
    await http.get('/v1/me').set(u.h).expect(401);
    const again = await http.post('/v1/auth/otp/request').send({ phone: u.phone }).expect(200);
    const verified = await http.post('/v1/auth/otp/verify').send({ phone: u.phone, code: again.body.dev_code }).expect(200);
    expect(verified.body.user.id).not.toBe(u.id);
  });

  it('M-A3 : import_jobs, alert_events et payments ne gardent ni numero ni nom ; les ids crees restent ; l annulation de l import marche encore', async () => {
    const admin = await login();
    const o = await org('Coop M-A3');
    await member(admin.id, o, 'admin');
    const phone = nextPhone();
    const other = nextPhone();
    const csv = `phone,name,farm_name,region,speculations
${phone},Awa Secrete,Ferme Awa,Centre,volaille
${other},Autre Eleveur,Ferme Autre,Centre,volaille
`;
    const imp = await http.post('/v1/imports').set(admin.h).send({ kind: 'farmers', organisation_id: o, csv }).expect(201);
    await http.post(`/v1/imports/${imp.body.job_id}/commit`).set(admin.h).expect(200);
    // The farmer claims the account by OTP, then asks for the deletion.
    const code = (await http.post('/v1/auth/otp/request').send({ phone }).expect(200)).body.dev_code;
    const v = await http.post('/v1/auth/otp/verify').send({ phone, code }).expect(200);
    const farmer: Who = { h: { authorization: `Bearer ${v.body.access_token}` }, id: v.body.user.id, phone };
    const farmId = (await sql(`SELECT id FROM farms WHERE owner_id = $1`, [farmer.id]))[0].id;
    // A key the import keeps for its cancellation (R1 of the rights branch): it must survive.
    await sql(`UPDATE import_jobs SET rows = (SELECT jsonb_agg(e || '{"created": ["keep-me"]}'::jsonb) FROM jsonb_array_elements(rows) e) WHERE id = $1`, [imp.body.job_id]);
    await sql(`INSERT INTO alert_events (id, farm_id, rule_code, source, severity, title, escalation) VALUES (gen_random_uuid(), $1, 'r', 'manuel', 'critique', 'T', $2::jsonb)`, [
      farmId,
      JSON.stringify([{ level: 1, target: 'proprietaire', name: 'Awa Secrete', phone, channel: 'sms', at: '2026-01-01T00:00:00Z', done: true }]),
    ]);
    await sql(`INSERT INTO payments (payer_type, payer_id, amount_minor, currency, method, phone) VALUES ('user', $1, 1000, 'XAF', 'mobile_money', $2)`, [farmer.id, phone]);
    const refused = await http.delete('/v1/me').set(farmer.h).send({});
    expect(refused.status).toBe(422);
    const wrong = await http.delete('/v1/me').set(farmer.h).send({ otp_code: '000000' });
    expect(wrong.status).toBe(401);
    expect(await sql(`SELECT 1 FROM account_requests WHERE user_id = $1 AND type = 'suppression'`, [farmer.id])).toHaveLength(0);
    const req = (await deletion(farmer)).body;
    await sql(`UPDATE account_requests SET scheduled_for = now() - interval '1 minute' WHERE id = $1`, [req.request_id]);
    await app.get(RetentionService).purgeExpiredDeletions();

    const rows = (await sql(`SELECT rows FROM import_jobs WHERE id = $1`, [imp.body.job_id]))[0].rows;
    expect(JSON.stringify(rows)).not.toContain(phone);
    expect(JSON.stringify(rows)).not.toContain('Awa');
    expect(rows[0]).toEqual({ row: 2, phone: `supprime:${farmer.id}`, speculations: ['volaille'], created: ['keep-me'] });
    expect(rows[1]).toMatchObject({ phone: other, name: 'Autre Eleveur' }); // somebody else's line is untouched
    const esc = (await sql(`SELECT escalation FROM alert_events WHERE farm_id = $1`, [farmId]))[0].escalation;
    expect(esc).toEqual([{ level: 1, target: 'proprietaire', channel: 'sms', at: '2026-01-01T00:00:00Z', done: true }]);
    const pay = (await sql(`SELECT phone, amount_minor FROM payments WHERE payer_id = $1`, [farmer.id]))[0];
    expect(pay).toEqual({ phone: `supprime:${farmer.id}`, amount_minor: 1000 });
    // The cancellation of the import still works (the closed account is skipped, the other line is handled).
    await http.post(`/v1/imports/${imp.body.job_id}/cancel`).set(admin.h).expect(200);
  });

  it('GOV-07 : un export de plus de 7 jours est purge (fichier et lien), un export recent reste', async () => {
    const u = await login();
    await farm(u);
    const oldJob = await http.post('/v1/exports').set(u.h).send({ kind: 'csv', scope: 'farms' }).expect(200);
    const freshJob = await http.post('/v1/exports').set(u.h).send({ kind: 'csv', scope: 'farms' }).expect(200);
    const uri = async (id: string) => (await sql(`SELECT file_uri FROM export_jobs WHERE id = $1`, [id]))[0].file_uri as string | null;
    const oldFile = (await uri(oldJob.headers['x-export-job-id']))!.replace('file://', '');
    const freshFile = (await uri(freshJob.headers['x-export-job-id']))!.replace('file://', '');
    await http.post('/v1/me/export').set(u.h);
    const accountReq = (await sql(`SELECT id FROM account_requests WHERE user_id = $1 AND type = 'export'`, [u.id]))[0].id;
    const accountDir = join(EXPORTS_DIR, 'account', accountReq);
    mkdirSync(join(EXPORTS_DIR, 'account'), { recursive: true });
    const eightDays = new Date(Date.now() - 8 * 86400_000);
    const sixDays = new Date(Date.now() - 6 * 86400_000);
    utimesSync(oldFile, eightDays, eightDays);
    utimesSync(freshFile, sixDays, sixDays);
    utimesSync(accountDir, eightDays, eightDays);
    await sql(`UPDATE export_jobs SET created_at = now() - interval '8 days' WHERE id = $1`, [oldJob.headers['x-export-job-id']]);
    await sql(`UPDATE export_jobs SET created_at = now() - interval '6 days' WHERE id = $1`, [freshJob.headers['x-export-job-id']]);
    await sql(`UPDATE account_requests SET requested_at = now() - interval '8 days' WHERE id = $1`, [accountReq]);
    // A stranger file in the directory of the csv is purged on age as well (nothing but exports lives there).
    const stray = join(EXPORTS_DIR, 'csv', 'orphelin.csv');
    writeFileSync(stray, 'x');
    utimesSync(stray, eightDays, eightDays);

    const purged = await app.get(RetentionService).purgeExports();
    expect(purged).toBeGreaterThanOrEqual(3);
    expect(existsSync(oldFile)).toBe(false);
    expect(existsSync(stray)).toBe(false);
    expect(existsSync(accountDir)).toBe(false);
    expect(existsSync(freshFile)).toBe(true);
    expect(await uri(oldJob.headers['x-export-job-id'])).toBeNull();
    expect(await uri(freshJob.headers['x-export-job-id'])).not.toBeNull();
    expect((await sql(`SELECT export_uri FROM account_requests WHERE id = $1`, [accountReq]))[0].export_uri).toBeNull();
  });

  it('GOV-07 : prospects, evenements analytiques, journaux d envoi et audit au dela de leur duree ; le reste est garde', async () => {
    const owner = await login();
    const lead = (months: number, phone: string) => sql(`INSERT INTO leads (phone, source, created_at) VALUES ($1, 'site', now() - make_interval(months => $2))`, [phone, months]);
    await lead(14, '+237600000001');
    await lead(2, '+237600000002');
    const ev = (months: number) => sql(`INSERT INTO analytics_events (user_id, name, ts, received_at) VALUES ($1, 'old', now(), now() - make_interval(months => $2))`, [owner.id, months]);
    await ev(25);
    await ev(3);
    await sql(`INSERT INTO outbound_messages (recipient_phone, channel, template_code, body, queued_at) VALUES ('+237600000003', 'sms', 'old', 'texte', now() - interval '25 months'), ('+237600000004', 'sms', 'recent', 'texte', now() - interval '23 months')`);
    const oldAudit = randomUUID();
    await sql(`INSERT INTO audit_log (entity, entity_id, action, at) VALUES ('farms', $1, 'delete', now() - interval '5 years 2 days'), ('farms', $2, 'delete', now() - interval '4 years')`, [oldAudit, randomUUID()]);

    const r = app.get(RetentionService);
    expect(await r.purgeLeads()).toBe(1);
    expect(await r.purgeAnalyticsEvents()).toBe(1);
    expect(await r.anonymizeOldLogs()).toBe(1);
    expect(await r.purgeAuditLog()).toBe(1);
    expect(await sql(`SELECT 1 FROM leads WHERE phone IN ('+237600000001')`)).toHaveLength(0);
    expect(await sql(`SELECT 1 FROM leads WHERE phone IN ('+237600000002')`)).toHaveLength(1);
    expect(await sql(`SELECT 1 FROM analytics_events WHERE user_id = $1`, [owner.id])).toHaveLength(1);
    expect((await sql(`SELECT recipient_phone, body FROM outbound_messages WHERE template_code = 'old'`))[0]).toEqual({ recipient_phone: '***', body: null });
    expect((await sql(`SELECT recipient_phone, body FROM outbound_messages WHERE template_code = 'recent'`))[0]).toEqual({ recipient_phone: '+237600000004', body: 'texte' });
    expect(await sql(`SELECT 1 FROM audit_log WHERE entity_id = $1`, [oldAudit])).toHaveLength(0);
    expect((await sql(`SELECT count(*)::int AS n FROM audit_log WHERE at < now() - interval '3 years'`))[0].n).toBe(1);
  });
});

describe('journal des e-mails sans numero (DI-EM-03) : la conservation et l effacement de compte', () => {
  it('RetentionService.anonymizeOldLogs : une ligne e-mail ancienne sans numero perd son corps et garde NULL ; une recente est intacte ; un sms devient ***', async () => {
    const old = await sql(`INSERT INTO outbound_messages (recipient_phone, channel, template_code, body, queued_at) VALUES (NULL, 'email', 'old-mail', 'corps', now() - interval '25 months') RETURNING id`);
    await sql(`INSERT INTO outbound_messages (recipient_phone, channel, template_code, body, queued_at) VALUES (NULL, 'email', 'recent-mail', 'corps', now() - interval '23 months')`);
    await sql(`INSERT INTO outbound_messages (recipient_phone, channel, template_code, body, queued_at) VALUES ('+237600000005', 'sms', 'old-sms-mail', 'texte', now() - interval '25 months')`);
    expect(await app.get(RetentionService).anonymizeOldLogs()).toBe(2);
    expect((await sql(`SELECT recipient_phone, body FROM outbound_messages WHERE id = $1`, [old[0].id]))[0]).toEqual({ recipient_phone: null, body: null });
    expect((await sql(`SELECT recipient_phone, body FROM outbound_messages WHERE template_code = 'recent-mail'`))[0]).toEqual({ recipient_phone: null, body: 'corps' });
    expect((await sql(`SELECT recipient_phone, body FROM outbound_messages WHERE template_code = 'old-sms-mail'`))[0]).toEqual({ recipient_phone: '***', body: null });
    expect(await app.get(RetentionService).anonymizeOldLogs()).toBe(0); // second pass: nothing left to do
  });

  it('effacement d un compte (purgeExpiredDeletions) : sa ligne e-mail sans numero perd son corps et garde NULL, sa ligne sms devient ***', async () => {
    const u = await login();
    await farm(u);
    const mail = await sql(`INSERT INTO outbound_messages (recipient_user_id, recipient_phone, channel, template_code, body) VALUES ($1, NULL, 'email', 'del-mail', 'corps') RETURNING id`, [u.id]);
    const sms = await sql(`INSERT INTO outbound_messages (recipient_user_id, recipient_phone, channel, template_code, body) VALUES ($1, $2, 'sms', 'del-sms', 'texte') RETURNING id`, [u.id, u.phone]);
    const req = await deletion(u);
    await sql(`UPDATE account_requests SET scheduled_for = now() - interval '1 minute' WHERE id = $1`, [req.body.request_id]);
    await app.get(RetentionService).purgeExpiredDeletions();
    expect((await sql(`SELECT recipient_phone, body FROM outbound_messages WHERE id = $1`, [mail[0].id]))[0]).toEqual({ recipient_phone: null, body: null });
    expect((await sql(`SELECT recipient_phone, body FROM outbound_messages WHERE id = $1`, [sms[0].id]))[0]).toEqual({ recipient_phone: '***', body: null });
  });
});

describe('balayage final du journal', () => {
  it('aucune ligne du journal ne contient une chaine connue (nom, lieu, gerant, client) ni un numero de telephone', async () => {
    const known = ['Nom Tres Secret', 'Autre Nom', 'Quartier Secret', 'Gerant Secret', 'Autre Gerant', 'Awa Secrete', 'Nom Secret', 'Village Secret', 'Eleveur Importe', 'Ferme importee', 'awa@example.org', 'Rex doit'];
    for (const str of known) {
      const hits = await sql(`SELECT entity, action FROM audit_log WHERE diff::text ILIKE $1 OR actor_role ILIKE $1`, [`%${str}%`]);
      expect({ str, hits }).toEqual({ str, hits: [] });
    }
    const phones = await sql(`SELECT entity, action FROM audit_log WHERE diff::text ~ '[+][0-9]{8,}|237[0-9]{9}|6900[0-9]{5}'`);
    expect(phones).toEqual([]);
  });
});
