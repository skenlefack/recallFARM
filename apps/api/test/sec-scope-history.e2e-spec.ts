/**
 * Historique de portee hors de audit_log (revue securite finale m-7, revue adverse v8 ; EF-CON-02, RG-CON-01). `revoked_farm_ids` se calcule
 * sur `membership_scope_history` : en ajout seul, lisible seulement par le role applicatif, ecrite par `rf_sync_record_visible` (la meme
 * instruction calcule ce que le pull livre et l'enregistre), purgee par le seul proprietaire. Une ligne d'audit falsifiee ne nomme rien ; une
 * portee changee sans trace est vue ; le passage veterinaire -> membre est vu ; rf_app ne peut effacer une revocation ni directement, ni en
 * basculant users.deleted_at ou farms.deleted_at (P1, P1b).
 * Lancer avec les deux roles : TEST_DATABASE_URL (rf_owner), TEST_APP_DATABASE_URL (rf_app), DB_APP_ROLE=rf_app. En CI, sans eux, les tests
 * de droits echouent (itTwoRoles).
 */
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl, itTwoRoles } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
/** Connexion du role applicatif (rf_app) quand le harnais a deux roles : c'est elle qui joue l'attaquant maitre de l'API. */
const APP_DB = appUrl(TEST_DB);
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
const { AccessService } = require('../src/common/access.service');
const { SyncService } = require('../src/sync/sync.service');
const { purgeScopeHistory } = require('../src/common/security/scope-history-purge');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
type Who = { h: Record<string, string>; id: string };

async function run(url: string, query: string, params: unknown[] = []): Promise<Array<Record<string, any>>> {
  const c = new Client({ connectionString: url });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}
/** SQL du proprietaire (preparation, verification, cron de purge). */
const sql = (query: string, params: unknown[] = []) => run(TEST_DB, query, params);
/** SQL du role applicatif : ce que peut faire un attaquant qui tient l'API (injection SQL, execution de code). */
const asApp = (query: string, params: unknown[] = []) => run(APP_DB, query, params);
/** The nightly purge as the operator runs it: OWNER account (migrate service, mode purge-scope-history). */
const ownerPurge = (): Promise<number> => purgeScopeHistory({ query: (q: string) => sql(q) });

let seq = 0;
async function login(): Promise<Who> {
  const phone = `+2376910${String(10000 + ++seq).padStart(5, '0')}`;
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  return { h: { authorization: `Bearer ${r2.body.access_token}` }, id: r2.body.user.id as string };
}
async function org(name: string): Promise<string> {
  return (await sql(`INSERT INTO organisations (name, country, currency) VALUES ($1,'CM','XAF') RETURNING id`, [name]))[0].id;
}
async function member(userId: string, orgId: string, role: string, scope: string[] = []): Promise<string> {
  return (await sql(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope, status) VALUES ($1,$2,$3,$4::jsonb,'actif') RETURNING id`, [userId, orgId, role, JSON.stringify(scope)]))[0].id;
}
async function consent(owner: Who, organisationId: string, granted = true, scope = 'partage_organisation') {
  expect((await http.post('/v1/me/consents').set(owner.h).send({ scope, granted, text_version: 'v1', organisation_id: organisationId })).status).toBe(201);
}
/** A farmer of `o` who shares one farm (organisation and vétérinaire sharing). */
async function sharedFarm(o: string, name = 'Ferme partagee'): Promise<{ owner: Who; farmId: string }> {
  const owner = await login();
  await member(owner.id, o, 'membre');
  await consent(owner, o);
  await consent(owner, o, true, 'partage_veterinaire');
  const farmId = randomUUID();
  await http.post('/v1/farms').set(owner.h).send({ id: farmId, name, speculations: ['volaille'], country: 'CM', organisation_id: o }).expect(201);
  return { owner, farmId };
}
const pullAt = async (who: Who, since: number) => (await http.get(`/v1/sync/pull?since=${since}&entities=farms`).set(who.h).expect(200)).body;
const cursor = async (who: Who) => (await pullAt(who, 0)).server_version as number;
const proofs = async (subject: string, id: string) =>
  ((await sql(`SELECT count(*)::int AS n FROM scope_history_retention_proofs WHERE subject = $1 AND subject_id = $2`, [subject, id]))[0].n as number);
const history = async (userId: string) =>
  (await sql(`SELECT farm_id, first_role FROM membership_scope_history WHERE user_id = $1 ORDER BY farm_id`, [userId])) as Array<{ farm_id: string; first_role: string }>;

beforeAll(async () => {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  reloadConfig();
  app = await createApp({ databaseUrl: APP_DB, logger: false });
  await app.init();
  await prepareRuntime(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 300));
  await app?.close();
});

describe('m-7 : la decision ne depend plus d une table que le role applicatif peut ecrire', () => {
  itTwoRoles('rf_app ne peut ni inserer, ni modifier, ni effacer, ni vider membership_scope_history, ni lancer la purge (droits ET trigger)', async () => {
    const o = await org('Coop m-7 droits');
    const { farmId } = await sharedFarm(o);
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    await cursor(agent);
    expect(await history(agent.id)).toEqual([{ farm_id: farmId, first_role: 'agent' }]);
    await expect(asApp(`INSERT INTO membership_scope_history (user_id, farm_id, organisation_id, first_role) VALUES ($1, $2, $3, 'agent')`, [agent.id, randomUUID(), o])).rejects.toThrow(/permission denied/);
    await expect(asApp(`UPDATE membership_scope_history SET farm_id = $2 WHERE user_id = $1`, [agent.id, randomUUID()])).rejects.toThrow(/permission denied/);
    await expect(asApp(`DELETE FROM membership_scope_history WHERE user_id = $1`, [agent.id])).rejects.toThrow(/permission denied/);
    await expect(asApp(`TRUNCATE membership_scope_history`)).rejects.toThrow(/permission denied/);
    // MAJ-1: the purge, the retention predicate and the visibility helper are not callable by the application role.
    await expect(asApp(`SELECT rf_purge_membership_scope_history()`)).rejects.toThrow(/permission denied/);
    await expect(asApp(`INSERT INTO scope_history_retention_proofs (subject, subject_id) VALUES ('account', $1)`, [agent.id])).rejects.toThrow(/permission denied/);
    await expect(asApp(`SELECT rf_scope_history_purgeable($1, $2)`, [agent.id, farmId])).rejects.toThrow(/permission denied/);
    await expect(asApp(`SELECT * FROM rf_scope_visible_farms($1)`, [agent.id])).rejects.toThrow(/permission denied/);
    // The owner account itself is held by the trigger (only the retention purge may delete, and only what it allows).
    await expect(sql(`UPDATE membership_scope_history SET first_role = 'x' WHERE user_id = $1`, [agent.id])).rejects.toThrow(/ajout seul/);
    await expect(sql(`DELETE FROM membership_scope_history WHERE user_id = $1`, [agent.id])).rejects.toThrow(/ajout seul/);
    await expect(sql(`TRUNCATE membership_scope_history`)).rejects.toThrow(/ajout seul/);
    expect(await history(agent.id)).toEqual([{ farm_id: farmId, first_role: 'agent' }]);
  });

  it('falsifier : une ligne d audit forgee par rf_app (removed_farm_ids = E, jamais vue) ne fait nommer aucune ferme', async () => {
    const o = await org('Coop m-7 falsification');
    const a = await sharedFarm(o, 'Ferme A');
    const e = await sharedFarm(o, 'Ferme E');
    const agent = await login();
    const mId = await member(agent.id, o, 'agent', [a.farmId]);
    const sv = await cursor(agent);
    await asApp(`INSERT INTO audit_log (entity, entity_id, action, actor_id, diff) VALUES ('memberships', $1, 'update', $2, $3::jsonb)`, [
      mId, agent.id, JSON.stringify({ removed_farm_ids: [e.farmId] }),
    ]);
    await consent(e.owner, o, false);
    expect((await pullAt(agent, sv)).revoked_farm_ids).toEqual([]);
    expect(await history(agent.id)).toEqual([{ farm_id: a.farmId, first_role: 'agent' }]);
  });

  it('omettre : une portee videe par SQL direct de rf_app (aucune ligne d audit) est quand meme vue par le pull', async () => {
    const o = await org('Coop m-7 omission');
    const { farmId } = await sharedFarm(o);
    const agent = await login();
    const mId = await member(agent.id, o, 'agent', [farmId]);
    const sv = await cursor(agent);
    await asApp(`UPDATE memberships SET farmer_scope = '[]'::jsonb WHERE id = $1`, [mId]);
    expect((await sql(`SELECT count(*)::int AS n FROM audit_log WHERE entity_id = $1`, [mId]))[0].n).toBe(0);
    expect((await pullAt(agent, sv)).revoked_farm_ids).toEqual([farmId]);
    // And the membership row deleted outright (hard DELETE, which the former query could not see at all).
    await asApp(`DELETE FROM memberships WHERE id = $1`, [mId]);
    expect((await pullAt(agent, sv)).revoked_farm_ids).toEqual([farmId]);
  });

  itTwoRoles('effacer la trace (P1, C-MIN-1) : rf_app clot et anonymise le compte, plante une ligne d audit, rouvre le compte ; le cron ne purge rien et retire sa preuve, la revocation reste vue', async () => {
    const o = await org('Coop m-7 P1');
    const { owner, farmId } = await sharedFarm(o);
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    const sv = await cursor(agent);
    await consent(owner, o, false);
    const phone = (await sql(`SELECT phone FROM users WHERE id = $1`, [agent.id]))[0].phone as string;
    await asApp(`UPDATE users SET deleted_at = now() - interval '400 days', account_status = 'cloture', phone = 'supprime:' || id::text WHERE id = $1`, [agent.id]);
    await asApp(`INSERT INTO audit_log (entity, entity_id, action, actor_role) VALUES ('users', $1, 'delete', 'systeme')`, [agent.id]);
    await expect(asApp(`INSERT INTO audit_log (entity, entity_id, action, at) VALUES ('users', $1, 'delete', now() - interval '1 year')`, [agent.id])).rejects.toThrow(/permission denied/);
    await expect(asApp(`INSERT INTO scope_history_retention_proofs (subject, subject_id, observed_at) VALUES ('account', $1, now() - interval '1 year')`, [agent.id])).rejects.toThrow(/permission denied/);
    await expect(asApp(`SELECT rf_purge_membership_scope_history()`)).rejects.toThrow(/permission denied/);
    // The nightly owner purge runs during the window: it only observes the closure (proof dated tonight), it purges nothing.
    expect(await ownerPurge()).toBe(0);
    expect(await proofs('account', agent.id)).toBe(1);
    await asApp(`UPDATE users SET deleted_at = NULL, account_status = 'actif', phone = $2 WHERE id = $1`, [agent.id, phone]);
    // Next night: the account is no longer closed, the proof is withdrawn (the 35 days start again from zero).
    expect(await ownerPurge()).toBe(0);
    expect(await proofs('account', agent.id)).toBe(0);
    expect(await history(agent.id)).toEqual([{ farm_id: farmId, first_role: 'agent' }]);
    expect((await pullAt(agent, sv)).revoked_farm_ids).toEqual([farmId]);
  });

  it('imiter un compte clos autour du cron (V-MIN-1) : un pull du compte retire sa preuve « account », la purge ne retire rien', async () => {
    const o = await org('Coop V-MIN-1');
    const { farmId } = await sharedFarm(o);
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    await cursor(agent);
    // A proof as if the cron had seen the account closed and anonymised 40 nights ago (the imitation reverted since).
    await sql(`INSERT INTO scope_history_retention_proofs (subject, subject_id, observed_at) VALUES ('account', $1, now() - interval '40 days')`, [agent.id]);
    expect(await proofs('account', agent.id)).toBe(1);
    await cursor(agent); // the account pulls: it is active
    expect(await proofs('account', agent.id)).toBe(0);
    expect(await ownerPurge()).toBe(0);
    expect(await history(agent.id)).toEqual([{ farm_id: farmId, first_role: 'agent' }]);
  });

  itTwoRoles('effacer la trace (P1b) : rf_app antidate la suppression de la ferme de 6 ans, le cron passe, puis il la remet ; la revocation reste vue', async () => {
    const o = await org('Coop m-7 P1b');
    const { owner, farmId } = await sharedFarm(o);
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    const sv = await cursor(agent);
    await consent(owner, o, false);
    await asApp(`UPDATE farms SET deleted_at = now() - interval '6 years' WHERE id = $1`, [farmId]);
    await asApp(`INSERT INTO audit_log (entity, entity_id, action) VALUES ('farms', $1, 'delete')`, [farmId]);
    expect(await ownerPurge()).toBe(0);
    expect(await proofs('farm', farmId)).toBe(1);
    await asApp(`UPDATE farms SET deleted_at = NULL WHERE id = $1`, [farmId]);
    expect(await ownerPurge()).toBe(0);
    expect(await proofs('farm', farmId)).toBe(0);
    expect(await history(agent.id)).toEqual([{ farm_id: farmId, first_role: 'agent' }]);
    expect((await pullAt(agent, sv)).revoked_farm_ids).toEqual([farmId]);
  });

  itTwoRoles('effacer la ferme (Q2, C-MAJ-2) : DELETE FROM farms par rf_app ; la ferme absente reste nommee a chaque pull', async () => {
    const o = await org('Coop m-7 Q2');
    const { owner, farmId } = await sharedFarm(o);
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    const sv = await cursor(agent);
    await consent(owner, o, false);
    expect((await pullAt(agent, sv)).revoked_farm_ids).toEqual([farmId]);
    await asApp(`DELETE FROM farm_settings WHERE farm_id = $1`, [farmId]);
    await asApp(`DELETE FROM farms WHERE id = $1`, [farmId]);
    expect(await sql(`SELECT 1 FROM farms WHERE id = $1`, [farmId])).toEqual([]);
    const after = await pullAt(agent, sv);
    expect(after.revoked_farm_ids).toEqual([farmId]);
    expect((await pullAt(agent, after.server_version)).revoked_farm_ids).toEqual([farmId]); // at every pull, not once
    expect(await ownerPurge()).toBe(0); // gone for less than 5 years: kept
    expect((await pullAt(agent, sv)).revoked_farm_ids).toEqual([farmId]);
  });
});

describe('une seule source pour livrer et enregistrer (revue v8 MAJ-2)', () => {
  it('un partage retire juste apres l enregistrement, pendant le pull qui livre la ferme, est nomme au pull suivant', async () => {
    const o = await org('Coop MAJ-2');
    const { owner, farmId } = await sharedFarm(o);
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    const svc = app.get(SyncService);
    const orig = SyncService.prototype.deliveredFarms;
    // The withdrawal commits between the first statement of the pull (record + delivered set) and the rest of the pull.
    const spy = jest.spyOn(svc, 'deliveredFarms').mockImplementationOnce(async (user: unknown) => {
      const r = await orig.call(svc, user);
      await sql(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version, revoked_at) VALUES ($1, $2, 'partage_organisation', false, 'v1', now())`, [owner.id, o]);
      return r;
    });
    try {
      const first = await pullAt(agent, 0);
      expect(first.changes.map((c: { id: string }) => c.id)).toEqual([farmId]); // delivered...
      expect(await history(agent.id)).toEqual([{ farm_id: farmId, first_role: 'agent' }]); // ...and recorded by the same statement
      expect((await pullAt(agent, first.server_version)).revoked_farm_ids).toEqual([farmId]);
    } finally {
      spy.mockRestore();
    }
  });

  it('le pull livre au veterinaire les fermes partagees mais pas leurs finances ; a l agent les deux (filtre finance de la source unique)', async () => {
    const o = await org('Coop finance');
    const { owner, farmId } = await sharedFarm(o);
    await http.post(`/v1/sync/push`).set(owner.h).send({
      device_id: 'own-1',
      changes: [{ entity: 'expenses', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: farmId, category: 'aliment', amount_minor: 1000, currency: 'XAF', expense_date: '2026-11-01' } }],
    }).expect(200);
    const vet = await login();
    await member(vet.id, o, 'veterinaire');
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    const kinds = async (who: Who) =>
      [...new Set((await http.get('/v1/sync/pull?since=0&entities=farms,expenses').set(who.h).expect(200)).body.changes.map((c: { entity: string }) => c.entity))].sort();
    expect(await kinds(vet)).toEqual(['farms']);
    expect(await kinds(agent)).toEqual(['expenses', 'farms']);
  });
});

describe('veterinaire repasse membre (trou voisin de m-7)', () => {
  it('un veterinaire repasse « membre » par l admin est invite a purger les fermes qu il voyait ; un agent hors portee aussi', async () => {
    const o = await org('Coop vet membre');
    const { farmId } = await sharedFarm(o);
    const admin = await login();
    await member(admin.id, o, 'admin');
    const vet = await login();
    const vetId = await member(vet.id, o, 'veterinaire');
    const sv = await cursor(vet);
    expect((await pullAt(vet, 0)).changes.map((c: { id: string }) => c.id)).toEqual([farmId]);
    await http.patch(`/v1/members/${vetId}`).set(admin.h).send({ role: 'membre' }).expect(200);
    expect((await pullAt(vet, sv)).revoked_farm_ids).toEqual([farmId]);
    const vet2 = await login();
    const vet2Id = await member(vet2.id, o, 'veterinaire');
    const sv2 = await cursor(vet2);
    await http.patch(`/v1/members/${vet2Id}`).set(admin.h).send({ role: 'agent' }).expect(200);
    expect((await pullAt(vet2, sv2)).revoked_farm_ids).toEqual([farmId]);
    expect(await history(vet2.id)).toEqual([{ farm_id: farmId, first_role: 'veterinaire' }]); // the FIRST role it was seen with
    await http.patch(`/v1/members/${vetId}`).set(admin.h).send({ role: 'veterinaire' }).expect(200);
    expect((await pullAt(vet, sv)).revoked_farm_ids).toEqual([]);
  });

  it('un membre qui n a jamais ete veterinaire ni agent n est jamais nomme', async () => {
    const o = await org('Coop jamais vu');
    const { owner } = await sharedFarm(o);
    const m = await login();
    await member(m.id, o, 'membre');
    const sv = await cursor(m);
    await consent(owner, o, false, 'partage_veterinaire');
    await consent(owner, o, false);
    expect((await pullAt(m, sv)).revoked_farm_ids).toEqual([]);
    expect(await history(m.id)).toEqual([]);
  });
});

describe('borne de 1000 sans famine (revue v8 MIN-6)', () => {
  it('au-dela de 1000, les fermes changees depuis le dernier pull passent en tete et les autres tournent avec le curseur', async () => {
    const o = await org('Coop borne');
    const owner = await login();
    await member(owner.id, o, 'membre');
    await consent(owner, o);
    await sql(`INSERT INTO farms (id, owner_id, organisation_id, name, speculations, country, currency)
               SELECT gen_random_uuid(), $1, $2, 'F' || g, ARRAY['volaille'], 'CM', 'XAF' FROM generate_series(1, 1003) g`, [owner.id, o]);
    const ids = (await sql(`SELECT id FROM farms WHERE owner_id = $1`, [owner.id])).map((r) => r.id as string);
    const agent = await login();
    const mId = await member(agent.id, o, 'agent', ids);
    await http.get('/v1/sync/pull?since=0&entities=reminders').set(agent.h).expect(200);
    expect((await history(agent.id)).length).toBe(1003);
    await asApp(`UPDATE memberships SET farmer_scope = '[]'::jsonb WHERE id = $1`, [mId]);
    // A gap in the versions, then one farm detached: with a cursor in the gap, it is the only farm changed since the last pull.
    await sql(`SELECT nextval('sync_version_seq') FROM generate_series(1, 5)`);
    const moved = ids[0];
    await sql(`UPDATE farms SET organisation_id = NULL WHERE id = $1`, [moved]);
    const mv = Number((await sql(`SELECT sync_version FROM farms WHERE id = $1`, [moved]))[0].sync_version);
    const at = async (since: number) => (await http.get(`/v1/sync/pull?since=${since}&entities=reminders`).set(agent.h).expect(200)).body.revoked_farm_ids as string[];
    const a = await at(mv - 1);
    const b = await at(mv - 2);
    expect(a).toHaveLength(1000);
    expect(a[0]).toBe(moved);
    expect(b[0]).toBe(moved);
    expect(new Set([...a, ...b]).size).toBeGreaterThan(1000); // another cursor names other farms: none is starved
  });
});

describe('parite : la visibilite calculee en SQL est celle de AccessService.farmIds (revue v8 MIN-8)', () => {
  it('rf_scope_visible_farms(user) = farmIds(user) sans les fermes possedees, et le pull livre farmIds(user), sur les cas limites', async () => {
    const o = await org('Coop parite');
    const o2 = await org('Coop parite 2');
    const a = await sharedFarm(o, 'A');
    const b = await sharedFarm(o, 'B');
    await consent(b.owner, o, false, 'partage_veterinaire'); // B: organisation sharing only
    const c = await sharedFarm(o, 'C');
    await sql(`UPDATE memberships SET status = 'retire' WHERE user_id = $1`, [c.owner.id]); // C: owner no longer a member
    const d = await sharedFarm(o, 'D');
    await http.delete(`/v1/farms/${d.farmId}`).set(d.owner.h).expect(204); // D: deleted
    const e = await sharedFarm(o, 'E');
    await sql(`UPDATE farms SET organisation_id = NULL WHERE id = $1`, [e.farmId]); // E: no organisation any more
    const f = await sharedFarm(o, 'F');
    await sql(`UPDATE consents SET revoked_at = now() WHERE user_id = $1 AND scope = 'partage_organisation'`, [f.owner.id]); // F: consent revoked_at
    const g = await sharedFarm(o2, 'G'); // G: other organisation
    const agent = await login();
    await member(agent.id, o, 'agent', [a.farmId, b.farmId, c.farmId, d.farmId, e.farmId, f.farmId, g.farmId]); // G in scope but of o2
    const vet = await login();
    await member(vet.id, o, 'veterinaire');
    const twoOrgs = await login();
    await member(twoOrgs.id, o, 'agent', [a.farmId]);
    await member(twoOrgs.id, o2, 'veterinaire');
    const removed = await login();
    const removedM = await member(removed.id, o, 'agent', [a.farmId]);
    await sql(`UPDATE memberships SET status = 'retire', deleted_at = now() WHERE id = $1`, [removedM]);
    const plain = await login();
    await member(plain.id, o, 'membre');
    const admin = await login();
    await member(admin.id, o, 'admin');
    const access = app.get(AccessService);
    for (const who of [agent, vet, twoOrgs, removed, plain, admin, a.owner]) {
      const owned = (await sql(`SELECT id FROM farms WHERE owner_id = $1`, [who.id])).map((r) => r.id);
      const expected = (await access.farmIds({ id: who.id })).filter((id: string) => !owned.includes(id)).sort();
      const got = (await sql(`SELECT farm_id FROM rf_scope_visible_farms($1) ORDER BY farm_id`, [who.id])).map((r) => r.farm_id);
      expect(got).toEqual(expected);
      const delivered = await app.get(SyncService).deliveredFarms({ id: who.id });
      expect(delivered.all.slice().sort()).toEqual((await access.farmIds({ id: who.id })).slice().sort());
      expect(delivered.finance.slice().sort()).toEqual((await access.farmIds({ id: who.id }, { finance: true })).slice().sort());
    }
    expect((await sql(`SELECT farm_id FROM rf_scope_visible_farms($1)`, [agent.id])).map((r) => r.farm_id).sort()).toEqual([a.farmId, b.farmId].sort());
    // F: only the organisation consent is revoked, the vétérinaire sharing still holds.
    expect((await sql(`SELECT farm_id FROM rf_scope_visible_farms($1)`, [vet.id])).map((r) => r.farm_id).sort()).toEqual([a.farmId, f.farmId].sort());
    expect((await sql(`SELECT farm_id FROM rf_scope_visible_farms($1)`, [twoOrgs.id])).map((r) => r.farm_id).sort()).toEqual([a.farmId, g.farmId].sort());
    expect(await sql(`SELECT farm_id FROM rf_scope_visible_farms($1)`, [removed.id])).toEqual([]);
  });
});

describe('plus de 1000 fermes supprimees ou detachees (Q4, contre-revue v8 C-MAJ-3)', () => {
  it('1003 fermes detachees : toutes nommees en au plus deux pulls (curseur retenu et has_more au premier)', async () => {
    const o = await org('Coop Q4');
    const owner = await login();
    await member(owner.id, o, 'membre');
    await consent(owner, o);
    await sql(`INSERT INTO farms (id, owner_id, organisation_id, name, speculations, country, currency)
               SELECT gen_random_uuid(), $1, $2, 'F' || g, ARRAY['volaille'], 'CM', 'XAF' FROM generate_series(1, 1003) g`, [owner.id, o]);
    const ids = (await sql(`SELECT id FROM farms WHERE owner_id = $1`, [owner.id])).map((r) => r.id as string);
    const agent = await login();
    await member(agent.id, o, 'agent', ids);
    const sv = (await http.get('/v1/sync/pull?since=0&entities=reminders').set(agent.h).expect(200)).body.server_version as number;
    await sql(`UPDATE farms SET organisation_id = NULL WHERE owner_id = $1`, [owner.id]); // dissolution: every farm detached
    const p1 = (await http.get(`/v1/sync/pull?since=${sv}&entities=reminders`).set(agent.h).expect(200)).body;
    expect(p1.revoked_farm_ids).toHaveLength(1000);
    expect(p1.has_more).toBe(true);
    const p2 = (await http.get(`/v1/sync/pull?since=${p1.server_version}&entities=reminders`).set(agent.h).expect(200)).body;
    expect(p2.revoked_farm_ids).toHaveLength(3);
    expect(p2.has_more).toBe(false);
    expect(new Set([...p1.revoked_farm_ids, ...p2.revoked_farm_ids])).toEqual(new Set(ids));
    // Once named and passed, a detachment is not repeated.
    expect((await http.get(`/v1/sync/pull?since=${p2.server_version}&entities=reminders`).set(agent.h).expect(200)).body.revoked_farm_ids).toEqual([]);
  });
});

describe('conservation et minimisation de l historique (loi 2024/017, revue v8 MAJ-1, contre-revue C-MAJ-1)', () => {
  it('identifiants, premier role, date ; apres la purge d audit, le cron ne retire qu un compte clos et anonymise depuis plus de 35 jours et une ferme supprimee depuis plus de 5 ans, et journalise chaque couple', async () => {
    const cols = (await sql(`SELECT column_name FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'membership_scope_history' ORDER BY ordinal_position`)).map((r) => r.column_name);
    expect(cols).toEqual(['id', 'user_id', 'farm_id', 'organisation_id', 'first_membership_id', 'first_role', 'created_at']);
    const o = await org('Coop purge');
    const kept = await sharedFarm(o, 'Gardee');
    const old = await sharedFarm(o, 'Ancienne');
    const agent = await login();
    const closed = await login();
    const recent = await login();
    await member(agent.id, o, 'agent', [kept.farmId, old.farmId]);
    await member(closed.id, o, 'agent', [kept.farmId]);
    await member(recent.id, o, 'agent', [kept.farmId]);
    for (const w of [agent, closed, recent]) await cursor(w);
    expect((await history(agent.id)).length).toBe(2);
    await expect(sql(`DELETE FROM membership_scope_history WHERE user_id = $1`, [closed.id])).rejects.toThrow(/ajout seul/);
    // Account deletions executed (closed AND anonymised), farm deleted; the proofs of nights long past (written by the owner, as the cron did).
    for (const u of [closed, recent]) {
      await sql(`UPDATE users SET deleted_at = now() - interval '40 days', account_status = 'cloture', phone = 'supprime:' || id::text WHERE id = $1`, [u.id]);
    }
    await sql(`INSERT INTO scope_history_retention_proofs (subject, subject_id, observed_at) VALUES ('account', $1, now() - interval '36 days'), ('account', $2, now() - interval '10 days')`, [closed.id, recent.id]);
    await sql(`UPDATE farms SET deleted_at = now() - interval '5 years 2 days' WHERE id = $1`, [old.farmId]);
    await sql(`INSERT INTO audit_log (entity, entity_id, action, at) VALUES ('farms', $1, 'delete', now() - interval '5 years 2 days')`, [old.farmId]);
    await sql(`INSERT INTO scope_history_retention_proofs (subject, subject_id, observed_at) VALUES ('farm', $1, now() - interval '5 years 1 day')`, [old.farmId]);
    // The audit purge runs first, every night (GOV-07): the farm's deletion line goes; the history purge does not depend on it.
    await sql(`SELECT rf_purge_audit_log()`);
    expect(await sql(`SELECT 1 FROM audit_log WHERE entity = 'farms' AND entity_id = $1 AND action = 'delete'`, [old.farmId])).toEqual([]);
    expect(await ownerPurge()).toBe(2);
    expect(await history(closed.id)).toEqual([]);
    expect(await history(recent.id)).toEqual([{ farm_id: kept.farmId, first_role: 'agent' }]); // closed 10 days ago (proof): kept
    expect(await history(agent.id)).toEqual([{ farm_id: kept.farmId, first_role: 'agent' }]);
    const logged = await sql(`SELECT diff FROM audit_log WHERE entity = 'membership_scope_history' AND action = 'purge' AND (diff->>'user_id' = ANY($1))`, [[closed.id, agent.id]]);
    expect(logged.map((r) => `${r.diff.user_id}:${r.diff.farm_id}`).sort()).toEqual([`${agent.id}:${old.farmId}`, `${closed.id}:${kept.farmId}`].sort());
    // Proofs no line needs any more are dropped; the recent one stays.
    expect(await proofs('account', closed.id)).toBe(0);
    expect(await proofs('farm', old.farmId)).toBe(0);
    expect(await proofs('account', recent.id)).toBe(1);
    expect(await ownerPurge()).toBe(0);
  });
});
