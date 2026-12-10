/**
 * MP-PARC-05 : corrections de securite du studio des packs (docs/security/modele-menace-parcours.md, constats C-01 a C-05).
 *   C-01 / SEC-PARC-07 : platform_admin ne vaut jamais referent ; la qualite d'expert vient d'une attestation active.
 *   C-02 / SEC-PARC-12 : pack org touchant un contenu sanitaire -> referent atteste requis, meme sans review_required.
 *   C-03 / SEC-PARC-05 : role et portee reverifies pour l'auteur (PATCH, soumission).
 *   C-04 / SEC-PARC-16 : journal audit_log avec empreintes et diff RFC 6902 rejouable.
 *   Q-PARC-SEC-12 / SEC-PARC-02 : 404 uniforme entre Structures, aucune ligne ecrite.
 *   C-05 / SEC-PARC-18 (serveur) : contenu signe avec scope_ref.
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
  THROTTLE_LIMIT: '3000',
  PACKS_DIR: resolve(__dirname, '../../../packages/params/packs'),
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp, prepareRuntime } = require('../src/bootstrap');
const { KeysService, canonicalJson, sha256Hex } = require('../src/common/keys.service');
const { applyJsonPatch } = require('../src/studio/studio-guards');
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

type Account = { auth: Record<string, string>; id: string };

/** A new account with the platform [roles] (read from the database at each request). */
async function account(roles: string[] = []): Promise<Account> {
  const phone = `+23769550${String(++seq).padStart(4, '0')}`;
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const id = r2.body.user.id as string;
  if (roles.length) await sql(`UPDATE users SET platform_roles = $2 WHERE id = $1`, [id, roles]);
  return { auth: { authorization: `Bearer ${r2.body.access_token}` }, id };
}

async function org(): Promise<string> {
  const id = randomUUID();
  await sql(`INSERT INTO organisations (id, name, type, country, currency) VALUES ($1, 'Coop', 'cooperative', 'CM', 'XAF')`, [id]);
  return id;
}

async function member(orgId: string, role = 'admin'): Promise<Account> {
  const a = await account();
  await sql(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, $3, 'actif')`, [a.id, orgId, role]);
  return a;
}

/** Expert attestation of [user], verified by [verifier] (never the same person: CHECK of the table). */
async function attest(user: string, verifier: string, opts: { scope?: 'plateforme' | 'organisation'; orgId?: string | null; expires?: string; status?: string } = {}): Promise<string> {
  const id = randomUUID();
  await sql(
    `INSERT INTO expert_attestations (id, user_id, quality, country, scope, organisation_id, proof_ref, verified_by, verified_at, expires_on, status, revoked_reason)
     VALUES ($1, $2, 'veterinaire', 'CM', $3, $4, 'ONV-CM-0042', $5, now(), $6::date, $7, $8)`,
    [id, user, opts.scope ?? 'plateforme', opts.orgId ?? null, verifier, opts.expires ?? '2099-12-31', opts.status ?? 'active', opts.status === 'retiree' ? 'fraude' : null],
  );
  return id;
}

/** Organisation pack with a published signed base 0.1.0 (empty), as the studio needs to open a draft. */
async function orgPack(orgId: string, code: string, reviewRequired = false): Promise<void> {
  const [p] = await sql(`INSERT INTO param_packs (code, level, scope_ref, title, review_required) VALUES ($1, 'org', $2, 'Coop', $3) RETURNING id`, [code, orgId, reviewRequired]);
  const content = { pack: code, version: '0.1.0', level: 'org', objects: [] };
  const { hash, signature } = app.get(KeysService).signPack(content);
  await sql(`INSERT INTO param_pack_versions (pack_id, version, status, content, content_hash, signature, published_at) VALUES ($1, '0.1.0', 'publie', $2, $3, $4, now())`, [p.id, content, hash, signature]);
}

/** Copy of the mandatory protocol of the served pays.CM with one step moved by a day (RG-PAR-05). */
function moveMandatory(content: any): any {
  const c = JSON.parse(JSON.stringify(content));
  const mandatory = c.objects.find((o: any) => o.kind === 'vaccination_protocol' && o.mandatory === true);
  mandatory.steps[0].offset_days = Number(mandatory.steps[0].offset_days) + 1;
  return c;
}

/** Non mandatory protocol of the served pays.CM, moved by a day: health content of an org override (C-02). */
async function servedNonMandatoryProtocol(auth: Record<string, string>): Promise<any> {
  const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(auth).send({ changelog: 'lecture' }).expect(201);
  const p = JSON.parse(JSON.stringify(draft.body.content.objects.find((o: any) => o.kind === 'vaccination_protocol' && o.mandatory === false)));
  p.steps[p.steps.length - 1].offset_days = Number(p.steps[p.steps.length - 1].offset_days) + 1;
  return p;
}

const counts = async () =>
  (
    await sql(`SELECT (SELECT count(*)::int FROM param_publications) AS pub, (SELECT count(*)::int FROM param_reviews) AS rev,
                      (SELECT count(*)::int FROM param_test_runs) AS runs, (SELECT count(*)::int FROM audit_log) AS audit,
                      (SELECT count(*)::int FROM param_pack_versions) AS versions`)
  )[0];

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

describe('C-01 (SEC-PARC-07) : le referent sanitaire est prouve par une attestation, jamais par platform_admin', () => {
  let author: Account, reviewer: Account, publisher: Account, admin: Account;
  beforeAll(async () => {
    author = await account(['param_author']);
    reviewer = await account(['param_reviewer']);
    publisher = await account(['param_publisher']);
    admin = await account(['platform_admin']);
  });

  async function mandatoryDraft(): Promise<string> {
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author.auth).send({ changelog: 'protocole' }).expect(201);
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(author.auth).send({ content: moveMandatory(draft.body.content) }).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(author.auth).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(reviewer.auth).send({ decision: 'approuve' }).expect(201);
    return draft.body.id;
  }
  const publish = (id: string) => http.post(`/v1/studio/versions/${id}/publish`).set(publisher.auth).send({});

  it('platform_admin approves a mandatory protocol change: not a referent, publication refused 422 RG-PAR-05', async () => {
    const id = await mandatoryDraft();
    await http.post(`/v1/studio/versions/${id}/reviews`).set(admin.auth).send({ decision: 'approuve' }).expect(201);
    expect((await publish(id).expect(422)).body.error.details.rule).toBe('RG-PAR-05');
    expect(await sql(`SELECT 1 FROM param_publications WHERE version_id = $1 AND action = 'referent_review'`, [id])).toEqual([]);
  });

  it('platform_admin holding an attestation but not the role: still not a referent', async () => {
    const adminVet = await account(['platform_admin']);
    await attest(adminVet.id, admin.id);
    const id = await mandatoryDraft();
    await http.post(`/v1/studio/versions/${id}/reviews`).set(adminVet.auth).send({ decision: 'approuve' }).expect(201);
    expect((await publish(id).expect(422)).body.error.details.rule).toBe('RG-PAR-05');
  });

  it.each([
    ['sans attestation', null],
    ['attestation expiree', { expires: '2020-01-01' }],
    ['attestation retiree', { status: 'retiree' }],
    ['attestation d une Structure sur un pack pays', { scope: 'organisation' as const, orgId: 'org' }],
  ])('referent_sanitaire %s : aucun acces au pack pays par ce role (403, E-3) ; relecteur, approbation ordinaire et 422 RG-PAR-05', async (_label, opts) => {
    const referent = await account(['referent_sanitaire']);
    if (opts) await attest(referent.id, admin.id, { ...opts, orgId: opts.orgId ? await org() : null });
    const id = await mandatoryDraft();
    await http.post(`/v1/studio/versions/${id}/reviews`).set(referent.auth).send({ decision: 'approuve' }).expect(403);
    await sql(`UPDATE users SET platform_roles = '{referent_sanitaire,param_reviewer}' WHERE id = $1`, [referent.id]);
    await http.post(`/v1/studio/versions/${id}/reviews`).set(referent.auth).send({ decision: 'approuve' }).expect(201);
    expect((await publish(id).expect(422)).body.error.details.rule).toBe('RG-PAR-05');
  });

  it('attested referent: publication accepted; the attestation withdrawn after approval does not erase the proof', async () => {
    const referent = await account(['referent_sanitaire']);
    const att = await attest(referent.id, admin.id);
    const id = await mandatoryDraft();
    await http.post(`/v1/studio/versions/${id}/reviews`).set(referent.auth).send({ decision: 'approuve' }).expect(201);
    await sql(`UPDATE expert_attestations SET status = 'retiree', revoked_reason = 'fin de mission' WHERE id = $1`, [att]);
    expect((await publish(id).expect(200)).body.status).toBe('publie');
    const [row] = await sql(`SELECT reason FROM param_publications WHERE version_id = $1 AND action = 'referent_review'`, [id]);
    const [version] = await sql(`SELECT content FROM param_pack_versions WHERE id = $1`, [id]);
    expect(JSON.parse(row.reason)).toMatchObject({ attestation_id: att, quality: 'veterinaire', scope: 'plateforme', content_hash: sha256Hex(canonicalJson(version.content)) });
  });
});

describe('C-02 (SEC-PARC-12) : pack de Structure touchant un contenu sanitaire', () => {
  it('without review_required: a non health change is still published alone by the admin; a protocol change needs an attested referent of the Structure', async () => {
    const orgA = await org();
    const orgB = await org();
    await orgPack(orgA, 'org.mp05-c02');
    const manager = await member(orgA);
    const platformAdmin = await account(['platform_admin']);
    // Legitimate path kept: no health content, published alone from the draft (review not required).
    const plain = await http.post('/v1/studio/packs/org.mp05-c02/versions').set(manager.auth).send({ changelog: 'sans sante' }).expect(201);
    expect(plain.body.content.scope_ref).toBe(orgA);
    expect((await http.post(`/v1/studio/versions/${plain.body.id}/publish`).set(manager.auth).send({}).expect(200)).body.status).toBe('publie');

    // Health content: refused, force_entities changes nothing.
    const protocol = await servedNonMandatoryProtocol((await account(['param_author'])).auth);
    const draft = await http.post('/v1/studio/packs/org.mp05-c02/versions').set(manager.auth).send({ changelog: 'protocole coop' }).expect(201);
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(manager.auth).send({ content: { ...draft.body.content, objects: [protocol] } }).expect(200);
    const alone = await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(manager.auth).send({}).expect(422);
    expect(alone.body.error.details.rule).toBe('RG-PAR-05');
    const forced = await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(manager.auth).send({ force_entities: { reason: 'forcer sans expert' } }).expect(422);
    expect(forced.body.error.details.rule).toBe('RG-PAR-05');

    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(manager.auth).expect(200);
    // The expert of ANOTHER Structure does not even see it (404, E-3), platform_admin does not count.
    const otherVet = await member(orgB, 'veterinaire');
    await attest(otherVet.id, platformAdmin.id, { scope: 'organisation', orgId: orgB });
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(otherVet.auth).send({ decision: 'approuve' }).expect(404);
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(platformAdmin.auth).send({ decision: 'approuve' }).expect(201);
    expect((await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(manager.auth).send({}).expect(422)).body.error.details.rule).toBe('RG-PAR-05');
    // The expert of this Structure (membership + attestation of organisation scope, no platform role) does.
    const coopVet = await member(orgA, 'veterinaire');
    await attest(coopVet.id, platformAdmin.id, { scope: 'organisation', orgId: orgA });
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(coopVet.auth).send({ decision: 'approuve' }).expect(201);
    const ok = await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(manager.auth).send({}).expect(200);
    expect(ok.body.status).toBe('publie');

    // C-05: the signed content names its Structure; hash and signature cover it.
    const [v] = await sql(`SELECT content, content_hash, signature FROM param_pack_versions WHERE id = $1`, [draft.body.id]);
    expect(v.content).toMatchObject({ pack: 'org.mp05-c02', level: 'org', scope_ref: orgA });
    expect(v.content_hash).toBe(sha256Hex(canonicalJson(v.content)));
    expect(app.get(KeysService).verify(v.content_hash, v.signature)).toBe(true);
    const otherStructure = { ...v.content, scope_ref: orgB };
    expect(sha256Hex(canonicalJson(otherStructure))).not.toBe(v.content_hash);
  });
});

describe('C-03 (SEC-PARC-05) : role et portee reverifies pour l auteur', () => {
  it('an org admin author whose membership is closed edits and submits nothing (404); demoted to member: 403', async () => {
    const orgA = await org();
    await orgPack(orgA, 'org.mp05-c03');
    const manager = await member(orgA);
    const draft = await http.post('/v1/studio/packs/org.mp05-c03/versions').set(manager.auth).send({}).expect(201);
    await sql(`UPDATE memberships SET role = 'membre' WHERE user_id = $1`, [manager.id]);
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(manager.auth).send({ content: draft.body.content }).expect(403);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(manager.auth).expect(403);
    await sql(`UPDATE memberships SET status = 'inactif' WHERE user_id = $1`, [manager.id]);
    const before = await counts();
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(manager.auth).send({ content: draft.body.content }).expect(404);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(manager.auth).expect(404);
    expect(await counts()).toEqual(before);
  });

  it('a param_author whose role is removed neither edits nor submits his own draft (403)', async () => {
    const author = await account(['param_author']);
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author.auth).send({}).expect(201);
    await sql(`UPDATE users SET platform_roles = '{}' WHERE id = $1`, [author.id]);
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(author.auth).send({ content: draft.body.content }).expect(403);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(author.auth).expect(403);
    expect((await sql(`SELECT status FROM param_pack_versions WHERE id = $1`, [draft.body.id]))[0].status).toBe('brouillon');
  });
});

describe('Q-PARC-SEC-12 (SEC-PARC-02) : 404 uniforme entre Structures, rien d ecrit', () => {
  it('the admin of B replays every studio route on the pack and versions of A: 404 like an unknown id', async () => {
    const orgA = await org();
    const orgB = await org();
    await orgPack(orgA, 'org.mp05-a');
    const managerA = await member(orgA);
    const managerB = await member(orgB);
    const draft = await http.post('/v1/studio/packs/org.mp05-a/versions').set(managerA.auth).send({}).expect(201);
    const id = draft.body.id;
    const unknown = randomUUID();
    const before = await counts();
    const routes: Array<[string, (v: string) => request.Test]> = [
      ['get', (v) => http.get(`/v1/studio/versions/${v}`)],
      ['diff', (v) => http.get(`/v1/studio/versions/${v}/diff`)],
      ['validate', (v) => http.post(`/v1/studio/versions/${v}/validate`)],
      ['test', (v) => http.post(`/v1/studio/versions/${v}/test`)],
      ['patch', (v) => http.patch(`/v1/studio/versions/${v}`).send({ content: draft.body.content })],
      ['submit', (v) => http.post(`/v1/studio/versions/${v}/submit`)],
      ['review', (v) => http.post(`/v1/studio/versions/${v}/reviews`).send({ decision: 'approuve' })],
      ['publish', (v) => http.post(`/v1/studio/versions/${v}/publish`).send({})],
      ['simulate', (v) => http.post('/v1/studio/simulate-protocol').send({ version_id: v, protocol_code: 'x', birth_or_start_date: '2026-11-01' })],
    ];
    for (const [name, call] of routes) {
      const theirs = await call(id).set(managerB.auth);
      const missing = await call(unknown).set(managerB.auth);
      expect([name, theirs.status]).toEqual([name, 404]);
      expect([name, theirs.body.error]).toEqual([name, missing.body.error]);
    }
    const packRoutes: Array<[string, (c: string) => request.Test]> = [
      ['versions', (c) => http.get(`/v1/studio/packs/${c}/versions`)],
      ['create', (c) => http.post(`/v1/studio/packs/${c}/versions`).send({})],
      ['rollback', (c) => http.post(`/v1/studio/packs/${c}/rollback`).send({ to_version: '0.1.0', reason: 'essai' })],
    ];
    for (const [name, call] of packRoutes) {
      const theirs = await call('org.mp05-a').set(managerB.auth);
      const missing = await call('org.inexistant').set(managerB.auth);
      expect([name, theirs.status]).toEqual([name, 404]);
      expect([name, theirs.body.error]).toEqual([name, missing.body.error]);
    }
    expect(await counts()).toEqual(before);
    // The list of B never shows the pack of A; A still works on its own pack.
    const list = await http.get('/v1/studio/packs').set(managerB.auth).expect(200);
    expect(list.body.data.map((p: any) => p.code)).not.toContain('org.mp05-a');
    await http.get(`/v1/studio/versions/${id}`).set(managerA.auth).expect(200);
  });
});

describe('C-04 (SEC-PARC-16) : journal audit_log avec empreintes et diff rejouable', () => {
  it('create -> edit x2 -> submit -> review -> publish -> rollback: exact lines, chained hashes, diff replays the initial content into the published one', async () => {
    const author = await account(['param_author']);
    const reviewer = await account(['param_reviewer']);
    const publisher = await account(['param_publisher']);
    const draft = await http.post('/v1/studio/packs/pays.CM/versions').set(author.auth).send({ changelog: 'journal' }).expect(201);
    const id = draft.body.id;
    const initial = draft.body.content;
    expect(initial.scope_ref).toBe('CM');
    const edit = (n: number) => ({
      ...initial,
      objects: initial.objects.map((o: any) => (o.kind === 'message_template' && o.code === 'rappel_sms' && o.lang === 'fr' ? { ...o, text: `${o.text} (${n})` } : o)),
    });
    await http.patch(`/v1/studio/versions/${id}`).set(author.auth).send({ content: edit(1) }).expect(200);
    await http.patch(`/v1/studio/versions/${id}`).set(author.auth).send({ content: edit(2) }).expect(200);
    await http.post(`/v1/studio/versions/${id}/submit`).set(author.auth).expect(200);
    await http.post(`/v1/studio/versions/${id}/reviews`).set(reviewer.auth).send({ decision: 'approuve' }).expect(201);
    const served = (await sql(`SELECT version FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM' AND v.status = 'publie'`))[0].version;
    await http.post(`/v1/studio/versions/${id}/publish`).set(publisher.auth).send({}).expect(200);
    await http.post('/v1/studio/packs/pays.CM/rollback').set(publisher.auth).send({ to_version: served, reason: 'retour journal' }).expect(200);

    const rows = await sql(`SELECT entity, entity_id, action, actor_id, actor_role, diff FROM audit_log WHERE entity = 'param_pack_version' AND entity_id = $1 ORDER BY id`, [id]);
    expect(rows.map((r) => [r.action, r.diff.studio_action, r.actor_id])).toEqual([
      ['create', 'create', author.id],
      ['update', 'edit', author.id],
      ['update', 'edit', author.id],
      ['update', 'submit', author.id],
      ['update', 'review', reviewer.id],
      ['update', 'publish', publisher.id],
    ]);
    expect(rows.every((r) => r.diff.pack === 'pays.CM' && r.diff.scope_ref === 'CM' && r.diff.version === draft.body.version)).toBe(true);
    expect(rows[0].actor_role).toBe('param_author');
    const [, e1, e2, submit, review, pub] = rows.map((r) => r.diff);
    expect(rows[0].diff.hash_after).toBe(e1.hash_before);
    expect(e1.hash_after).toBe(e2.hash_before);
    expect([submit.content_hash, review.content_hash, pub.content_hash]).toEqual([e2.hash_after, e2.hash_after, e2.hash_after]);
    const replayed = applyJsonPatch(applyJsonPatch(initial, e1.patch), e2.patch);
    const [published] = await sql(`SELECT content, content_hash FROM param_pack_versions WHERE id = $1`, [id]);
    expect(replayed).toEqual(published.content);
    expect(published.content_hash).toBe(pub.content_hash);
    // The edit lines of param_publications keep the same hashes.
    const edits = await sql(`SELECT reason FROM param_publications WHERE version_id = $1 AND action = 'edit' ORDER BY at`, [id]);
    expect(edits.map((r) => JSON.parse(r.reason))).toEqual([{ hash_before: e1.hash_before, hash_after: e1.hash_after }, { hash_before: e2.hash_before, hash_after: e2.hash_after }]);
    // The rollback is journalled on the restored version.
    const back = await sql(`SELECT a.diff, a.actor_id FROM audit_log a JOIN param_pack_versions v ON v.id = a.entity_id JOIN param_packs p ON p.id = v.pack_id
                             WHERE p.code = 'pays.CM' AND v.version = $1 AND a.entity = 'param_pack_version' ORDER BY a.id`, [served]);
    // (the served version may have its own earlier lines: published by the studio in an earlier test of this file)
    expect(back.map((r) => r.diff.studio_action).filter((a) => a === 'rollback')).toEqual(['rollback']);
    expect(back[back.length - 1]).toMatchObject({ actor_id: publisher.id, diff: { studio_action: 'rollback', forced: false } });
  });
});

describe('Revue securite MP-PARC-05 (E-1, E-2, E-3, M-1, M-2) : preuves de concept rejouees', () => {
  it('POC-1 / E-1 : approbation du referent, refus, edition du contenu sanitaire puis publication directe -> 422 RG-PAR-05', async () => {
    const o = await org();
    await orgPack(o, 'org.poc1');
    const manager = await member(o);
    const pa = await account(['platform_admin']);
    const vet = await member(o, 'veterinaire');
    await attest(vet.id, pa.id, { scope: 'organisation', orgId: o });
    // F-5: the expert of the Structure lists only the packs he can read (his Structure), no base pack.
    const listed = await http.get('/v1/studio/packs').set(vet.auth).expect(200);
    expect(listed.body.data.map((p: any) => p.code)).toEqual(['org.poc1']);
    const author = await account(['param_author']);
    const v1 = await servedNonMandatoryProtocol(author.auth);
    const draft = await http.post('/v1/studio/packs/org.poc1/versions').set(manager.auth).send({}).expect(201);
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(manager.auth).send({ content: { ...draft.body.content, objects: [v1] } }).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/submit`).set(manager.auth).expect(200);
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(vet.auth).send({ decision: 'approuve' }).expect(201);
    await http.post(`/v1/studio/versions/${draft.body.id}/reviews`).set(vet.auth).send({ decision: 'refuse', comments: 'non' }).expect(201);
    const cur = (await http.get(`/v1/studio/versions/${draft.body.id}`).set(manager.auth).expect(200)).body;
    expect(cur.status).toBe('brouillon');
    const bad = JSON.parse(JSON.stringify(v1));
    bad.steps[bad.steps.length - 1].offset_days = Number(bad.steps[bad.steps.length - 1].offset_days) - 3;
    await http.patch(`/v1/studio/versions/${draft.body.id}`).set(manager.auth).send({ content: { ...cur.content, objects: [bad] } }).expect(200);
    const pub = await http.post(`/v1/studio/versions/${draft.body.id}/publish`).set(manager.auth).send({}).expect(422);
    expect(pub.body.error.details.rule).toBe('RG-PAR-05');
    // Even without the edit, the refusal withdrew the approval: the unchanged content would need a new approval too.
    expect((await sql(`SELECT status FROM param_pack_versions WHERE id = $1`, [draft.body.id]))[0].status).toBe('brouillon');
  });

  it('POC-2 / E-2 : la qualite de referent d un tour precedent ne couvre pas le tour 2 (attestation et role retires) -> 422', async () => {
    const author = await account(['param_author']);
    const reviewer = await account(['param_reviewer']);
    const publisher = await account(['param_publisher']);
    const pa = await account(['platform_admin']);
    const r = await account(['referent_sanitaire']);
    const att = await attest(r.id, pa.id);
    const d = await http.post('/v1/studio/packs/pays.CM/versions').set(author.auth).send({}).expect(201);
    await http.patch(`/v1/studio/versions/${d.body.id}`).set(author.auth).send({ content: moveMandatory(d.body.content) }).expect(200);
    await http.post(`/v1/studio/versions/${d.body.id}/submit`).set(author.auth).expect(200);
    await http.post(`/v1/studio/versions/${d.body.id}/reviews`).set(r.auth).send({ decision: 'approuve' }).expect(201);
    await http.post(`/v1/studio/versions/${d.body.id}/reviews`).set(reviewer.auth).send({ decision: 'refuse' }).expect(201);
    await http.patch(`/v1/studio/versions/${d.body.id}`).set(author.auth).send({ content: moveMandatory(moveMandatory(d.body.content)) }).expect(200);
    await http.post(`/v1/studio/versions/${d.body.id}/submit`).set(author.auth).expect(200);
    await sql(`UPDATE expert_attestations SET status = 'retiree', revoked_reason = 'fraude' WHERE id = $1`, [att]);
    await sql(`UPDATE users SET platform_roles = '{param_reviewer}' WHERE id = $1`, [r.id]);
    await http.post(`/v1/studio/versions/${d.body.id}/reviews`).set(r.auth).send({ decision: 'approuve' }).expect(201);
    const pub = await http.post(`/v1/studio/versions/${d.body.id}/publish`).set(publisher.auth).send({}).expect(422);
    expect(pub.body.error.details.rule).toBe('RG-PAR-05');
  });

  it('POC-3 / E-3 : expert de la Structure A (role referent + attestation de A) : 404 sur B, 403 sur pays.CM', async () => {
    const a = await org();
    const b = await org();
    await orgPack(b, 'org.poc3b');
    const pa = await account(['platform_admin']);
    const vetA = await account(['referent_sanitaire']);
    await attest(vetA.id, pa.id, { scope: 'organisation', orgId: a });
    const mB = await member(b);
    const dB = await http.post('/v1/studio/packs/org.poc3b/versions').set(mB.auth).send({}).expect(201);
    await http.get(`/v1/studio/versions/${dB.body.id}`).set(vetA.auth).expect(404);
    await http.patch(`/v1/studio/versions/${dB.body.id}`).set(vetA.auth).send({ content: dB.body.content }).expect(404);
    await http.get('/v1/studio/packs/org.poc3b/versions').set(vetA.auth).expect(404);
    const author = await account(['param_author']);
    const publisher = await account(['param_publisher']);
    const d = await http.post('/v1/studio/packs/pays.CM/versions').set(author.auth).send({}).expect(201);
    const c = JSON.parse(JSON.stringify(d.body.content));
    const t = c.objects.find((o: any) => o.kind === 'message_template');
    t.text = `${t.text} .`;
    await http.patch(`/v1/studio/versions/${d.body.id}`).set(author.auth).send({ content: c }).expect(200);
    await http.post(`/v1/studio/versions/${d.body.id}/submit`).set(author.auth).expect(200);
    await http.get(`/v1/studio/versions/${d.body.id}`).set(vetA.auth).expect(403);
    await http.post(`/v1/studio/versions/${d.body.id}/reviews`).set(vetA.auth).send({ decision: 'approuve' }).expect(403);
    expect((await http.post(`/v1/studio/versions/${d.body.id}/publish`).set(publisher.auth).send({}).expect(422)).body.error.details.rule).toBe('RG-PAR-04');
    // The same person with a PLATFORM attestation reaches the base packs.
    await attest(vetA.id, pa.id);
    await http.post(`/v1/studio/versions/${d.body.id}/reviews`).set(vetA.auth).send({ decision: 'approuve' }).expect(201);
  });

  it('POC-4 / M-1 : surcharge org d un workflow (ou d un message) publiee seule -> 422 RG-PAR-05', async () => {
    const o = await org();
    await orgPack(o, 'org.poc4');
    const manager = await member(o);
    const wf = {
      kind: 'workflow',
      code: 'boarding_admission',
      states: ['demande', 'admis', 'differe', 'sorti'],
      initial: 'demande',
      final: ['sorti'],
      transitions: [{ code: 'admettre', from: ['demande'], to: 'admis' }, { code: 'sortir', from: ['admis'], to: 'sorti' }],
    };
    const d = await http.post('/v1/studio/packs/org.poc4/versions').set(manager.auth).send({}).expect(201);
    await http.patch(`/v1/studio/versions/${d.body.id}`).set(manager.auth).send({ content: { ...d.body.content, objects: [wf] } }).expect(200);
    expect((await http.post(`/v1/studio/versions/${d.body.id}/publish`).set(manager.auth).send({}).expect(422)).body.error.details.rule).toBe('RG-PAR-05');
    const msg = { kind: 'message_template', code: 'rappel_sms', lang: 'fr', text: 'Pas besoin de vacciner.' };
    await http.patch(`/v1/studio/versions/${d.body.id}`).set(manager.auth).send({ content: { ...d.body.content, objects: [msg] } }).expect(200);
    expect((await http.post(`/v1/studio/versions/${d.body.id}/publish`).set(manager.auth).send({}).expect(422)).body.error.details.rule).toBe('RG-PAR-05');
  });

  it('M-2 : retour arriere org vers une version sanitaire sans referent atteste a la meme empreinte -> 422 ; avec -> 200', async () => {
    const o = await org();
    await orgPack(o, 'org.m2');
    const manager = await member(o);
    const pa = await account(['platform_admin']);
    const protocol = await servedNonMandatoryProtocol((await account(['param_author'])).auth);
    // Legitimate path kept: restoring the served version without health content.
    expect((await http.post('/v1/studio/packs/org.m2/rollback').set(manager.auth).send({ to_version: '0.1.0', reason: 'retour base' }).expect(200)).body.status).toBe('publie');
    const [p] = await sql(`SELECT id FROM param_packs WHERE code = 'org.m2'`);
    const content = { pack: 'org.m2', version: '0.2.0', level: 'org', scope_ref: o, objects: [protocol] };
    const { hash, signature } = app.get(KeysService).signPack(content);
    const [v] = await sql(
      `INSERT INTO param_pack_versions (pack_id, version, status, content, content_hash, signature, published_at, retired_at) VALUES ($1, '0.2.0', 'retire', $2, $3, $4, now(), now()) RETURNING id`,
      [p.id, content, hash, signature],
    );
    const refused = await http.post('/v1/studio/packs/org.m2/rollback').set(manager.auth).send({ to_version: '0.2.0', reason: 'retour essai' }).expect(422);
    expect(refused.body.error.details.rule).toBe('RG-PAR-05');
    // A referent line for ANOTHER content does not count either.
    await sql(`INSERT INTO param_publications (version_id, action, actor_id, reason) VALUES ($1, 'referent_review', $2, $3)`, [v.id, pa.id, JSON.stringify({ attestation_id: randomUUID(), content_hash: 'f'.repeat(64) })]);
    await http.post('/v1/studio/packs/org.m2/rollback').set(manager.auth).send({ to_version: '0.2.0', reason: 'retour essai' }).expect(422);
    await sql(`INSERT INTO param_publications (version_id, action, actor_id, reason) VALUES ($1, 'referent_review', $2, $3)`, [v.id, pa.id, JSON.stringify({ attestation_id: randomUUID(), content_hash: hash })]);
    expect((await http.post('/v1/studio/packs/org.m2/rollback').set(manager.auth).send({ to_version: '0.2.0', reason: 'retour essai' }).expect(200)).body.status).toBe('publie');
    // F-4: going back to 0.1.0 REMOVES the approved health content now served: an attested referent of 0.1.0 is required too.
    const removal = await http.post('/v1/studio/packs/org.m2/rollback').set(manager.auth).send({ to_version: '0.1.0', reason: 'retour base' }).expect(422);
    expect(removal.body.error.details.rule).toBe('RG-PAR-05');
    const [base] = await sql(`SELECT id, content_hash FROM param_pack_versions WHERE pack_id = $1 AND version = '0.1.0'`, [p.id]);
    await sql(`INSERT INTO param_publications (version_id, action, actor_id, reason) VALUES ($1, 'referent_review', $2, $3)`, [base.id, pa.id, JSON.stringify({ attestation_id: randomUUID(), content_hash: base.content_hash })]);
    expect((await http.post('/v1/studio/packs/org.m2/rollback').set(manager.auth).send({ to_version: '0.1.0', reason: 'retour base' }).expect(200)).body.status).toBe('publie');
  });
});
