/**
 * Historique de portee hors de audit_log (revue securite finale m-7 ; EF-CON-02, RG-CON-01). `revoked_farm_ids` se calcule sur
 * `membership_scope_history` : en ajout seul, ecrite seulement par la fonction SECURITY DEFINER du pull (rf_sync_revoked_farm_ids), qui
 * calcule elle-meme ce que l'appelant voit. Le role applicatif ne peut ni y ecrire, ni la modifier, ni l'effacer ; une ligne d'audit
 * falsifiee ne nomme plus rien ; une portee changee sans trace est quand meme vue ; le passage veterinaire -> membre est vu.
 * Lancer avec les deux roles : TEST_DATABASE_URL (rf_owner), TEST_APP_DATABASE_URL (rf_app), DB_APP_ROLE=rf_app.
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
/** Connexion du role applicatif (rf_app) quand le harnais a deux roles : c'est elle qui joue l'attaquant maitre de l'API. */
const APP_DB = appUrl(TEST_DB);
const TWO_ROLES = !!process.env.TEST_APP_DATABASE_URL;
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
const { RetentionService } = require('../src/users/retention.service');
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
/** SQL du proprietaire (preparation et verification). */
const sql = (query: string, params: unknown[] = []) => run(TEST_DB, query, params);
/** SQL du role applicatif : ce que peut faire un attaquant qui tient l'API (injection SQL, execution de code). */
const asApp = (query: string, params: unknown[] = []) => run(APP_DB, query, params);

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
const history = async (userId: string) =>
  (await sql(`SELECT farm_id, role FROM membership_scope_history WHERE user_id = $1 ORDER BY farm_id`, [userId])) as Array<{ farm_id: string; role: string }>;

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
  (TWO_ROLES ? it : it.skip)('rf_app ne peut ni inserer, ni modifier, ni effacer, ni vider membership_scope_history (droits ET trigger)', async () => {
    const o = await org('Coop m-7 droits');
    const { farmId } = await sharedFarm(o);
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    await cursor(agent);
    expect(await history(agent.id)).toEqual([{ farm_id: farmId, role: 'agent' }]);
    await expect(asApp(`INSERT INTO membership_scope_history (user_id, farm_id, organisation_id, role) VALUES ($1, $2, $3, 'agent')`, [agent.id, randomUUID(), o])).rejects.toThrow(/permission denied/);
    await expect(asApp(`UPDATE membership_scope_history SET farm_id = $2 WHERE user_id = $1`, [agent.id, randomUUID()])).rejects.toThrow(/permission denied/);
    await expect(asApp(`DELETE FROM membership_scope_history WHERE user_id = $1`, [agent.id])).rejects.toThrow(/permission denied/);
    await expect(asApp(`TRUNCATE membership_scope_history`)).rejects.toThrow(/permission denied/);
    // The owner account itself is held by the trigger (only the retention purge may delete, and only what it allows).
    await expect(sql(`UPDATE membership_scope_history SET role = 'x' WHERE user_id = $1`, [agent.id])).rejects.toThrow(/ajout seul/);
    await expect(sql(`DELETE FROM membership_scope_history WHERE user_id = $1`, [agent.id])).rejects.toThrow(/ajout seul/);
    await expect(sql(`TRUNCATE membership_scope_history`)).rejects.toThrow(/ajout seul/);
    // The visibility helper is not callable by the application role (internal to the pull function).
    await expect(asApp(`SELECT * FROM rf_scope_visible_farms($1)`, [agent.id])).rejects.toThrow(/permission denied/);
    expect(await history(agent.id)).toEqual([{ farm_id: farmId, role: 'agent' }]);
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
    // E is withdrawn (any cause the former query accepted): still never named, E was never visible to this agent.
    await consent(e.owner, o, false);
    expect((await pullAt(agent, sv)).revoked_farm_ids).toEqual([]);
    expect(await history(agent.id)).toEqual([{ farm_id: a.farmId, role: 'agent' }]);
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

  (TWO_ROLES ? it : it.skip)('effacer la trace : rf_app ne peut pas retirer la ligne d historique, la revocation reste vue', async () => {
    const o = await org('Coop m-7 effacement');
    const { owner, farmId } = await sharedFarm(o);
    const agent = await login();
    await member(agent.id, o, 'agent', [farmId]);
    const sv = await cursor(agent);
    await consent(owner, o, false);
    await expect(asApp(`DELETE FROM membership_scope_history WHERE user_id = $1`, [agent.id])).rejects.toThrow(/permission denied/);
    // The purge function only deletes what retention allows (closed account, farm gone): a live line stays.
    expect(Number((await asApp(`SELECT rf_purge_membership_scope_history() AS n`))[0].n)).toBe(0);
    expect((await pullAt(agent, sv)).revoked_farm_ids).toEqual([farmId]);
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
    // vétérinaire -> agent whose scope does not hold the farm: also no longer visible, also named.
    const vet2 = await login();
    const vet2Id = await member(vet2.id, o, 'veterinaire');
    const sv2 = await cursor(vet2);
    await http.patch(`/v1/members/${vet2Id}`).set(admin.h).send({ role: 'agent' }).expect(200);
    expect((await pullAt(vet2, sv2)).revoked_farm_ids).toEqual([farmId]);
    // Made vétérinaire again: visible again, no longer named.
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

describe('parite : la visibilite calculee en SQL est celle de AccessService.farmIds', () => {
  it('rf_scope_visible_farms(user) = farmIds(user) sans les fermes possedees, pour un agent, un veterinaire, un membre, un admin', async () => {
    const o = await org('Coop parite');
    const a = await sharedFarm(o, 'A');
    const b = await sharedFarm(o, 'B');
    await consent(b.owner, o, false, 'partage_veterinaire'); // B: organisation sharing only
    const c = await sharedFarm(o, 'C');
    await sql(`UPDATE memberships SET status = 'retire' WHERE user_id = $1`, [c.owner.id]); // C: owner no longer a member
    const agent = await login();
    await member(agent.id, o, 'agent', [a.farmId, b.farmId, c.farmId]);
    const vet = await login();
    await member(vet.id, o, 'veterinaire');
    const plain = await login();
    await member(plain.id, o, 'membre');
    const admin = await login();
    await member(admin.id, o, 'admin');
    const access = app.get(AccessService);
    for (const who of [agent, vet, plain, admin, a.owner]) {
      const owned = (await sql(`SELECT id FROM farms WHERE owner_id = $1`, [who.id])).map((r) => r.id);
      const expected = (await access.farmIds({ id: who.id })).filter((id: string) => !owned.includes(id)).sort();
      const got = (await sql(`SELECT farm_id FROM rf_scope_visible_farms($1) ORDER BY farm_id`, [who.id])).map((r) => r.farm_id);
      expect(got).toEqual(expected);
    }
    expect((await sql(`SELECT farm_id FROM rf_scope_visible_farms($1)`, [agent.id])).map((r) => r.farm_id).sort()).toEqual([a.farmId, b.farmId].sort());
    expect((await sql(`SELECT farm_id FROM rf_scope_visible_farms($1)`, [vet.id])).map((r) => r.farm_id)).toEqual([a.farmId]);
  });
});

describe('conservation et minimisation de l historique (loi 2024/017)', () => {
  it('ne garde que des identifiants, un role et une date ; la purge nocturne retire un compte cloture et une ferme supprimee depuis plus de 5 ans', async () => {
    const cols = (await sql(`SELECT column_name FROM information_schema.columns WHERE table_name = 'membership_scope_history' ORDER BY ordinal_position`)).map((r) => r.column_name);
    expect(cols).toEqual(['id', 'user_id', 'farm_id', 'organisation_id', 'membership_id', 'role', 'created_at']);
    const o = await org('Coop purge');
    const kept = await sharedFarm(o, 'Gardee');
    const old = await sharedFarm(o, 'Ancienne');
    const agent = await login();
    const closed = await login();
    await member(agent.id, o, 'agent', [kept.farmId, old.farmId]);
    await member(closed.id, o, 'agent', [kept.farmId]);
    await cursor(agent);
    await cursor(closed);
    expect((await history(agent.id)).length).toBe(2);
    expect((await history(closed.id)).length).toBe(1);
    // A live line cannot be deleted, even by the owner account.
    await expect(sql(`DELETE FROM membership_scope_history WHERE user_id = $1`, [closed.id])).rejects.toThrow(/ajout seul/);
    await sql(`UPDATE users SET deleted_at = now(), account_status = 'cloture' WHERE id = $1`, [closed.id]);
    await sql(`UPDATE farms SET deleted_at = now() - interval '5 years 1 day' WHERE id = $1`, [old.farmId]);
    expect(await app.get(RetentionService).purgeMembershipScopeHistory()).toBe(2);
    expect(await history(closed.id)).toEqual([]);
    expect(await history(agent.id)).toEqual([{ farm_id: kept.farmId, role: 'agent' }]);
    expect(await app.get(RetentionService).purgeMembershipScopeHistory()).toBe(0);
  });
});
