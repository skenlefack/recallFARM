/**
 * Farm side of the breeding paths (BE-PARC-01, contract docs/contracts/parcours.openapi.json 0.2.x, D-17 P-2, P-3, P-8, P-10,
 * P-11.3, SEC-PARC-06, 27, 29, 30, 38 to 41). Each route: nominal, refused authorisation (404 outside the scope, 403 PARC-ROLE for a
 * visible farm without the right), validation. Synchronisation: offline then replay, two phones the same day -> one row (union).
 * Packs FICTITIOUS (speculation zeta, species esp_z, disease mal_z): the code knows no species nor country.
 * Runs against TEST_DATABASE_URL (schema reset + migrations): PostgreSQL of the test stack only (localhost:5452), never 5432.
 */
import { randomUUID } from 'crypto';
import { copyFileSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';
import { zetaAnchored, zetaDogPath, zetaOverlay, zetaPath } from '../src/testing/parcours-fixtures';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5452/recallfarm_test';
const SOURCE_PACKS = resolve(__dirname, '../../../packages/params/packs');

function packsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-parc-'));
  for (const f of ['global.core.json', 'pays.CM.json']) copyFileSync(join(SOURCE_PACKS, f), join(dir, f));
  const zeta = {
    pack: 'filiere.zeta',
    version: '1.0.0',
    level: 'filiere',
    requires: { 'global.core': '^1.0.0' },
    speculations: ['zeta'],
    entities: { batch: { species: 'esp_z' }, dog: { species: 'esp_z' } },
    i18n: { fr: {}, en: {} },
    objects: [
      { kind: 'species_profile', code: 'esp_z', management: 'lot', categories: ['adulte'] },
      { kind: 'disease', code: 'mal_z', species: ['esp_z'], notifiable: false },
      { kind: 'kpi', code: 'mortalite_cumulee', unit: '%', expr: 'subject.initial_count > 0 ? round(subject.cumulative_mortality / subject.initial_count * 100, 1) : null' },
      {
        kind: 'form',
        code: 'situation_zeta',
        applies_to: 'farm_baseline',
        fields: [
          { code: 'morts_100', type: 'integer', min: 0, max: 100, kpi: 'mortalite_cumulee', label: 'morts sur 100' },
          { code: 'poids_kg', type: 'decimal', min: 0.5, max: 6, label: 'poids' },
          { code: 'gain', type: 'money', label: 'gain par sujet' },
        ],
      },
    ],
  };
  writeFileSync(join(dir, 'filiere.zeta.json'), JSON.stringify(zeta));
  return dir;
}

Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp, prepareRuntime } = require('../src/bootstrap');
const { todayIn, addDays } = require('../src/common/dates');
const { KeysService, canonicalJson, sha256Hex } = require('../src/common/keys.service');
const { EntitlementsService } = require('../src/billing/entitlements.service');
const { taskLogId } = require('../src/params/engine/parcours');
const { envelopeOf } = require('../src/livestock/parcours/parcours-rules');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
const today: string = todayIn('Africa/Douala');
const HASH = (c: string) => c.repeat(64);
const ATT = { validator_display: null, quality: 'veterinaire', validated_at: '2026-12-01T10:00:00.000Z', content_hash: HASH('a'), proof_ref: 'ORDRE-SECRET-42' };

interface Who {
  h: { authorization: string };
  id: string;
}
let seq = 0;
const nextPhone = () => `+2376950${String(++seq).padStart(5, '0')}`;

async function sql(query: string, params: unknown[] = []): Promise<any[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

async function login(): Promise<Who> {
  const phone = nextPhone();
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  return { h: { authorization: `Bearer ${r2.body.access_token}` }, id: r2.body.user.id };
}

async function org(name: string): Promise<string> {
  return (await sql(`INSERT INTO organisations (name, country, currency) VALUES ($1,'CM','XAF') RETURNING id`, [name]))[0].id;
}
async function member(userId: string, orgId: string, role: string, scope: string[] = []): Promise<void> {
  await sql(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope, status) VALUES ($1,$2,$3,$4::jsonb,'actif')`, [userId, orgId, role, JSON.stringify(scope)]);
}
async function consent(who: Who, organisationId: string, scope = 'partage_organisation'): Promise<void> {
  await http.post('/v1/me/consents').set(who.h).send({ scope, granted: true, text_version: 'v1', organisation_id: organisationId }).expect(201);
}
async function farm(who: Who, organisationId: string | null = null): Promise<string> {
  const id = randomUUID();
  await http
    .post('/v1/farms')
    .set(who.h)
    .send({ id, name: 'Ferme zeta', speculations: ['zeta'], country: 'CM', ...(organisationId ? { organisation_id: organisationId } : {}) })
    .expect((r) => {
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    });
  return id;
}
async function batch(who: Who, farmId: string): Promise<string> {
  const id = randomUUID();
  await http
    .post(`/v1/farms/${farmId}/batches`)
    .set(who.h)
    .send({ id, name: 'Lot', start_date: addDays(today, -3), initial_count: 100 })
    .expect((r) => {
      if (r.status !== 201) throw new Error(JSON.stringify(r.body));
    });
  return id;
}
async function dog(who: Who, farmId: string): Promise<string> {
  const id = randomUUID();
  await http.post(`/v1/farms/${farmId}/dogs`).set(who.h).send({ id, name: 'Rex', sex: 'M' }).expect(201);
  return id;
}

/**
 * A published path version written as the studio does at publication (MP-PARC-04 owns that flow): hash, attestation, and the signed
 * envelope with its signature STORED (x-signature). [base]: the global content an org surcharge is resolved against; [noEnvelope]: a
 * published version without its signed envelope (never served).
 */
async function publish(
  content: Record<string, unknown>,
  opts: { orgId?: string; mode?: string; status?: string; upgrade?: string; parcoursId?: string; title?: string; base?: Record<string, unknown>; noEnvelope?: boolean } = {},
): Promise<{ parcoursId: string; versionId: string }> {
  const parcoursId = opts.parcoursId ?? randomUUID();
  if (!opts.parcoursId) {
    await sql(`INSERT INTO parcours (id, code, level, organisation_id, speculation, subject_type, mode, title) VALUES ($1,$2,$3,$4,'zeta',$5,$6,$7)`, [
      parcoursId,
      content.code,
      content.level,
      opts.orgId ?? null,
      (content.subject as { type?: string } | undefined)?.type ?? 'batch',
      opts.mode ?? 'nouveau',
      opts.title ?? `Parcours ${String(content.code)}`,
    ]);
  }
  const versionId = randomUUID();
  const status = opts.status ?? 'publie';
  const signed = status !== 'brouillon' && !opts.noEnvelope;
  const row = { code: content.code, level: content.level, organisation_id: opts.orgId ?? null, version: content.version, derived_from: null, attestation: ATT, content };
  const base = opts.base ? { code: opts.base.code, level: 'global', organisation_id: null, version: opts.base.version, derived_from: null, attestation: ATT, content: opts.base } : null;
  const envelope = signed ? envelopeOf(row, base) : null;
  await sql(
    `INSERT INTO parcours_versions (id, parcours_id, version, status, content, content_hash, attestation, upgrade, published_at, envelope, signature, base_stamp)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8, CASE WHEN $4 IN ('publie','archive') THEN now() END, $9, $10, $11)`,
    [
      versionId, parcoursId, content.version, status, JSON.stringify(content), status === 'brouillon' ? null : HASH('b'), status === 'brouillon' ? null : JSON.stringify(ATT),
      opts.upgrade ?? 'nouveaux_lots', envelope ? JSON.stringify(envelope) : null, envelope ? app.get(KeysService).signPack(envelope).signature : null,
      signed && base ? `global:${String(base.code)}@${String(base.version)}` : null,
    ],
  );
  return { parcoursId, versionId };
}

const err = (r: request.Response) => r.body?.error ?? {};

// ---- World --------------------------------------------------------------------------------------------------------------------
const W = {} as {
  O: string;
  B: string;
  owner: Who;
  vet: Who;
  agent: Who;
  agentOut: Who;
  stranger: Who;
  ownerB: Who;
  F: string;
  S: string;
  FB: string;
  batchF: string;
  batchS: string;
  dogF: string;
  G1: { parcoursId: string; versionId: string };
  DOG: { versionId: string };
  CIBLE: { versionId: string };
  OV: { versionId: string };
  BV: { versionId: string };
  DRAFT: { versionId: string };
};

beforeAll(async () => {
  process.env.PACKS_DIR = packsDir();
  reloadConfig();
  await sql(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: process.env.PARC_DEBUG ? ['error', 'warn'] : false });
  await app.init();
  await prepareRuntime(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;

  W.O = await org('Coop O');
  W.B = await org('Coop B');
  W.owner = await login();
  await member(W.owner.id, W.O, 'membre');
  await consent(W.owner, W.O);
  await consent(W.owner, W.O, 'partage_veterinaire');
  W.F = await farm(W.owner, W.O);
  W.vet = await login();
  await member(W.vet.id, W.O, 'veterinaire');
  W.agent = await login();
  await member(W.agent.id, W.O, 'agent', [W.F]);
  W.agentOut = await login();
  await member(W.agentOut.id, W.O, 'agent', []);
  W.stranger = await login();
  W.S = await farm(W.stranger);
  W.ownerB = await login();
  await member(W.ownerB.id, W.B, 'membre');
  await consent(W.ownerB, W.B);
  W.FB = await farm(W.ownerB, W.B);
  W.batchF = await batch(W.owner, W.F);
  W.batchS = await batch(W.stranger, W.S);
  W.dogF = await dog(W.owner, W.F);

  W.G1 = await publish(zetaPath());
  W.DOG = await publish(zetaDogPath());
  W.CIBLE = await publish(zetaAnchored());
  W.OV = await publish(zetaOverlay(), { orgId: W.O, mode: 'surcharge', base: zetaPath() });
  W.BV = await publish(zetaPath({ code: 'zeta_b', level: 'org' }), { orgId: W.B, mode: 'copie' });
  W.DRAFT = await publish(zetaPath({ code: 'zeta_brouillon' }), { status: 'brouillon' });
});

afterAll(async () => {
  await app?.close();
});

const enrollBody = (over: Record<string, unknown> = {}) => ({
  id: randomUUID(),
  subject_type: 'batch',
  subject_id: W.batchS,
  version_id: W.G1.versionId,
  start_date: addDays(today, -3),
  client_rev: 1,
  ...over,
});
async function enroll(who: Who, farmId: string, over: Record<string, unknown> = {}): Promise<Record<string, any>> {
  const r = await http.post(`/v1/farms/${farmId}/parcours-enrollments`).set(who.h).send(enrollBody(over));
  if (r.status !== 201) throw new Error(JSON.stringify(r.body));
  return r.body;
}
const nowIso = () => new Date().toISOString();

// ---- Catalogue, manifest, documents ---------------------------------------------------------------------------------------------

describe('FarmParcours_catalogue (SEC-PARC-06, P-2, P-13)', () => {
  it('nominal: globals of the farm speculations + overlay of its active Structure; never another Structure nor a draft', async () => {
    const r = await http.get(`/v1/farms/${W.F}/parcours-catalogue`).set(W.owner.h).expect(200);
    const refs = r.body.data.map((e: any) => [e.ref.code, e.level, e.ref.org_version_id]);
    expect(refs).toEqual([
      ['zeta_chien', 'global', null],
      ['zeta_cible', 'global', null],
      ['zeta_lot_30j', 'org', W.OV.versionId],
    ]);
    const lot = r.body.data.find((e: any) => e.ref.code === 'zeta_lot_30j');
    expect(lot).toMatchObject({
      stamp: 'global:zeta_lot_30j@1.0.0+org:zeta_lot_30j@1.0.0',
      difficulte: 'facile',
      subject_type: 'batch',
      anchor: 'debut',
      budget_preview: { margin_per_subject: { amount_minor: 1400, currency: 'XAF' }, price_basis: 'prix_par_defaut' },
      attestation: { validator_display: null, quality: 'veterinaire' },
    });
    expect(JSON.stringify(r.body)).not.toContain('ORDRE-SECRET-42');
    // x-labels: title resolved from the document (title_key), in the language asked, French fallback.
    expect(lot.title).toBe('Lot zeta 30 j');
    const en = await http.get(`/v1/farms/${W.F}/parcours-catalogue`).set(W.owner.h).set('Accept-Language', 'en').expect(200);
    expect(en.body.data.find((e: any) => e.ref.code === 'zeta_lot_30j').summary).toBe('Un lot court.');
    const s = await http.get(`/v1/farms/${W.S}/parcours-catalogue?subject_type=batch`).set(W.stranger.h).expect(200);
    expect(s.body.data.map((e: any) => [e.ref.code, e.level])).toEqual([
      ['zeta_cible', 'global'],
      ['zeta_lot_30j', 'global'],
    ]);
    const b = await http.get(`/v1/farms/${W.FB}/parcours-catalogue`).set(W.ownerB.h).expect(200);
    expect(b.body.data.map((e: any) => e.ref.code)).toContain('zeta_b');
  });

  it('authorisation: agent in scope 200; vétérinaire 403 PARC-ROLE; stranger and agent out of scope 404', async () => {
    await http.get(`/v1/farms/${W.F}/parcours-catalogue`).set(W.agent.h).expect(200);
    expect(err(await http.get(`/v1/farms/${W.F}/parcours-catalogue`).set(W.vet.h).expect(403)).details).toMatchObject({ rule: 'PARC-ROLE' });
    expect(err(await http.get(`/v1/farms/${W.F}/parcours-catalogue`).set(W.stranger.h).expect(404)).code).toBe('NOT_FOUND');
    await http.get(`/v1/farms/${W.F}/parcours-catalogue`).set(W.agentOut.h).expect(404);
    await http.get(`/v1/farms/${randomUUID()}/parcours-catalogue`).set(W.owner.h).expect(404);
  });

  it('validation: unknown subject type, bad speculation, unknown query field, non uuid farm -> 422', async () => {
    for (const q of ['subject_type=plante', 'speculation=Zeta!', 'autre=1']) {
      expect(err(await http.get(`/v1/farms/${W.F}/parcours-catalogue?${q}`).set(W.owner.h).expect(422)).code).toBe('VALIDATION_ERROR');
    }
    await http.get('/v1/farms/pas-un-uuid/parcours-catalogue').set(W.owner.h).expect(422);
  });
});

describe('FarmParcours_manifest and FarmParcours_document (SEC-PARC-06, 18, 24, Q-PARC-19)', () => {
  it('nominal: catalogue versions signed, the country offset; the envelope verifies with the platform key', async () => {
    const m = await http.get(`/v1/farms/${W.F}/parcours-manifest`).set(W.owner.h).expect(200);
    expect(m.body.utc_offset_minutes).toBe(60);
    const ids = m.body.entries.map((e: any) => e.version_id);
    expect(ids).toEqual(expect.arrayContaining([W.G1.versionId, W.OV.versionId, W.DOG.versionId, W.CIBLE.versionId]));
    expect(ids).not.toContain(W.BV.versionId);
    expect(ids).not.toContain(W.DRAFT.versionId);
    const ov = m.body.entries.find((e: any) => e.version_id === W.OV.versionId);
    expect(ov).toMatchObject({ status: 'publie', suspended: false, reason: 'catalogue', stamp: 'global:zeta_lot_30j@1.0.0+org:zeta_lot_30j@1.0.0' });
    const d = await http.get(`/v1/farms/${W.F}/parcours-documents/${W.OV.versionId}`).set(W.owner.h).expect(200);
    expect(d.body.envelope).toMatchObject({ kind: 'parcours_signe', code: 'zeta_lot_30j', version: '1.0.0', level: 'org', scope_ref: W.O, stamp: ov.stamp });
    expect(d.body.envelope.base).toMatchObject({ code: 'zeta_lot_30j', level: 'global' });
    expect(d.body.signature).toBe(ov.signature);
    expect(app.get(KeysService).verify(sha256Hex(canonicalJson(d.body.envelope)), d.body.signature)).toBe(true);
    expect(d.body.signature).toBe(app.get(KeysService).signPack(d.body.envelope).signature);
    // x-signature: exactly the envelope and signature STORED at publication, never recomputed.
    const stored = (await sql(`SELECT envelope, signature FROM parcours_versions WHERE id = $1`, [W.OV.versionId]))[0];
    expect(d.body).toEqual({ envelope: stored.envelope, signature: stored.signature });
    expect(Object.keys(m.body).sort()).toEqual(['entries', 'timezone', 'utc_offset_minutes']);
    // A published version without its stored envelope is neither offered nor served.
    const bare = await publish(zetaPath({ code: 'zeta_sans_enveloppe' }), { noEnvelope: true });
    expect((await http.get(`/v1/farms/${W.F}/parcours-catalogue`).set(W.owner.h).expect(200)).body.data.map((e: any) => e.ref.code)).not.toContain('zeta_sans_enveloppe');
    expect((await http.get(`/v1/farms/${W.F}/parcours-manifest`).set(W.owner.h).expect(200)).body.entries.map((e: any) => e.version_id)).not.toContain(bare.versionId);
    await http.get(`/v1/farms/${W.F}/parcours-documents/${bare.versionId}`).set(W.owner.h).expect(404);
    expect(JSON.stringify(d.body)).not.toContain('ORDRE-SECRET-42');
  });

  it('authorisation: another Structure version, a draft or an unknown version -> 404; stranger 404; vétérinaire 403', async () => {
    for (const v of [W.BV.versionId, W.DRAFT.versionId, randomUUID()]) await http.get(`/v1/farms/${W.F}/parcours-documents/${v}`).set(W.owner.h).expect(404);
    await http.get(`/v1/farms/${W.F}/parcours-manifest`).set(W.stranger.h).expect(404);
    await http.get(`/v1/farms/${W.F}/parcours-documents/${W.G1.versionId}`).set(W.stranger.h).expect(404);
    expect(err(await http.get(`/v1/farms/${W.F}/parcours-manifest`).set(W.vet.h).expect(403)).details).toMatchObject({ rule: 'PARC-ROLE' });
    await http.get(`/v1/farms/${W.F}/parcours-documents/${W.G1.versionId}`).set(W.vet.h).expect(403);
  });

  it('validation: non uuid ids -> 422', async () => {
    await http.get(`/v1/farms/${W.F}/parcours-documents/v1`).set(W.owner.h).expect(422);
    await http.get('/v1/farms/x/parcours-manifest').set(W.owner.h).expect(422);
  });
});

// ---- Enrollments ----------------------------------------------------------------------------------------------------------------

describe('Enrollments (P-2, ADR-023 point 4)', () => {
  it('create: 201, stamp of the overlay, effective start date; replay of the same id -> 200 with the same view', async () => {
    const body = enrollBody({ subject_id: W.batchF, org_version_id: W.OV.versionId });
    const r = await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.owner.h).send(body).expect(201);
    expect(r.body).toMatchObject({
      id: body.id,
      farm_id: W.F,
      stamp: 'global:zeta_lot_30j@1.0.0+org:zeta_lot_30j@1.0.0',
      version_id: W.G1.versionId,
      org_version_id: W.OV.versionId,
      start_date: body.start_date,
      start_day: 0,
      effective_start_date: body.start_date,
      status: 'en_cours',
      closed_on: null,
      upgrade_offer: null,
      first_realisation_at: null,
    });
    expect(typeof r.body.sync_version).toBe('number');
    const again = await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.owner.h).send(body).expect(200);
    expect(again.body.id).toBe(body.id);
    expect(again.body.sync_version).toBe(r.body.sync_version);
    // Agent in scope may open a batch on a path too (x-roles).
    await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.agent.h).send(enrollBody({ subject_id: W.batchF, org_version_id: W.OV.versionId })).expect(201);
  });

  it('create: anchored path computes day 0 from the target date and refuses a gap (PARC-ANCRE)', async () => {
    const target = addDays(today, 20);
    await http.post(`/v1/farms/${W.S}/parcours-enrollments`).set(W.stranger.h).send(enrollBody({ version_id: W.CIBLE.versionId, target_date: target, start_date: addDays(target, -10) })).expect(201);
    const bad = await http.post(`/v1/farms/${W.S}/parcours-enrollments`).set(W.stranger.h).send(enrollBody({ version_id: W.CIBLE.versionId, target_date: target, start_date: today })).expect(422);
    expect(err(bad).details).toMatchObject({ rule: 'PARC-ANCRE', expected_start_date: addDays(target, -10) });
    const notAnchored = await http.post(`/v1/farms/${W.S}/parcours-enrollments`).set(W.stranger.h).send(enrollBody({ target_date: target })).expect(422);
    expect(err(notAnchored).details).toMatchObject({ rule: 'PARC-ANCRE' });
  });

  it('create: refused out of the catalogue, wrong subject, another farm subject, bad start day or parent', async () => {
    const out = await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.owner.h).send(enrollBody({ subject_id: W.batchF, version_id: W.BV.versionId })).expect(422);
    expect(err(out).details).toMatchObject({ rule: 'PARC-HORS-CATALOGUE' });
    // Overlay of the Structure: the bare global is not what this farm is offered.
    expect(err(await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.owner.h).send(enrollBody({ subject_id: W.batchF })).expect(422)).details).toMatchObject({ rule: 'PARC-HORS-CATALOGUE' });
    expect(err(await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.owner.h).send(enrollBody({ subject_id: W.batchS, org_version_id: W.OV.versionId })).expect(422)).details).toMatchObject({ rule: 'PARC-SUJET' });
    expect(err(await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.owner.h).send(enrollBody({ subject_type: 'dog', subject_id: W.dogF, org_version_id: W.OV.versionId })).expect(422)).details).toMatchObject({ rule: 'PARC-SUJET' });
    await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.owner.h).send(enrollBody({ subject_type: 'dog', subject_id: W.dogF, version_id: W.DOG.versionId })).expect(201);
    expect(err(await http.post(`/v1/farms/${W.S}/parcours-enrollments`).set(W.stranger.h).send(enrollBody({ start_day: 30 })).expect(422)).fields).toHaveProperty('start_day');
    expect(err(await http.post(`/v1/farms/${W.S}/parcours-enrollments`).set(W.stranger.h).send(enrollBody({ parent_enrollment_id: randomUUID() })).expect(422)).fields).toHaveProperty('parent_enrollment_id');
  });

  it('create: validation of the DTO (missing, unknown, malformed) -> 422 VALIDATION_ERROR', async () => {
    const { client_rev: _c, ...noRev } = enrollBody();
    for (const b of [noRev, enrollBody({ extra: 1 }), enrollBody({ start_date: '2026-02-30' }), enrollBody({ subject_type: 'plante' }), enrollBody({ id: 'x' })]) {
      expect(err(await http.post(`/v1/farms/${W.S}/parcours-enrollments`).set(W.stranger.h).send(b).expect(422)).code).toBe('VALIDATION_ERROR');
    }
  });

  it('create: authorisation: stranger 404, vétérinaire 403, nothing written', async () => {
    const body = enrollBody({ subject_id: W.batchF, org_version_id: W.OV.versionId });
    await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.stranger.h).send(body).expect(404);
    expect(err(await http.post(`/v1/farms/${W.F}/parcours-enrollments`).set(W.vet.h).send(body).expect(403)).details).toMatchObject({ rule: 'PARC-ROLE' });
    expect(await sql(`SELECT 1 FROM parcours_enrollments WHERE id = $1`, [body.id])).toHaveLength(0);
  });

  it('list and get: filters, pagination; the vétérinaire reads one enrollment but not the list; stranger 404; validation 422', async () => {
    const all = await http.get(`/v1/farms/${W.F}/parcours-enrollments?subject_id=${W.batchF}&limit=1`).set(W.owner.h).expect(200);
    expect(all.body.data).toHaveLength(1);
    expect(all.body.next_cursor).toEqual(expect.any(String));
    const next = await http.get(`/v1/farms/${W.F}/parcours-enrollments?subject_id=${W.batchF}&limit=1&cursor=${all.body.next_cursor}`).set(W.owner.h).expect(200);
    expect(next.body.data[0].id).not.toBe(all.body.data[0].id);
    const id = all.body.data[0].id;
    await http.get(`/v1/parcours-enrollments/${id}`).set(W.vet.h).expect(200);
    await http.get(`/v1/parcours-enrollments/${id}`).set(W.stranger.h).expect(404);
    await http.get(`/v1/parcours-enrollments/${randomUUID()}`).set(W.owner.h).expect(404);
    await http.get(`/v1/farms/${W.F}/parcours-enrollments`).set(W.vet.h).expect(403);
    await http.get(`/v1/farms/${W.F}/parcours-enrollments`).set(W.stranger.h).expect(404);
    for (const q of ['limit=0', 'limit=201', 'status=fini', 'subject_id=x']) await http.get(`/v1/farms/${W.F}/parcours-enrollments?${q}`).set(W.owner.h).expect(422);
    await http.get('/v1/parcours-enrollments/x').set(W.owner.h).expect(422);
  });

  it('close: 200, replay identical 200, another date 422 (never requalified), future 422; vétérinaire 403, stranger 404, reason 422', async () => {
    const e = await enroll(W.stranger, W.S);
    expect(err(await http.post(`/v1/parcours-enrollments/${e.id}/close`).set(W.stranger.h).send({ closed_on: addDays(today, 5), reason: 'lot_vendu' }).expect(422)).fields).toHaveProperty('closed_on');
    expect(err(await http.post(`/v1/parcours-enrollments/${e.id}/close`).set(W.stranger.h).send({ closed_on: addDays(today, -30), reason: 'lot_vendu' }).expect(422)).fields).toHaveProperty('closed_on');
    await http.post(`/v1/parcours-enrollments/${e.id}/close`).set(W.stranger.h).send({ closed_on: today, reason: 'pas_une_raison' }).expect(422);
    await http.post(`/v1/parcours-enrollments/${e.id}/close`).set(W.owner.h).send({ closed_on: today, reason: 'lot_vendu' }).expect(404);
    const c = await http.post(`/v1/parcours-enrollments/${e.id}/close`).set(W.stranger.h).send({ closed_on: today, reason: 'lot_vendu' }).expect(200);
    expect(c.body).toMatchObject({ status: 'clos', closed_on: today, close_reason: 'lot_vendu' });
    expect(c.body.sync_version).toBeGreaterThan(e.sync_version);
    await http.post(`/v1/parcours-enrollments/${e.id}/close`).set(W.stranger.h).send({ closed_on: today, reason: 'lot_vendu' }).expect(200);
    await http.post(`/v1/parcours-enrollments/${e.id}/close`).set(W.stranger.h).send({ closed_on: addDays(today, -1), reason: 'lot_vendu' }).expect(422);
    // Open occurrences whose window ends on or after the closing date: sans_objet (lot_cloture).
    const t = await http.get(`/v1/parcours-enrollments/${e.id}/tasks?status=sans_objet`).set(W.stranger.h).expect(200);
    expect(t.body.occurrences.length).toBeGreaterThan(0);
    expect(t.body.occurrences.every((o: any) => o.reason === 'lot_cloture')).toBe(true);
    const f = await enroll(W.owner, W.F, { subject_id: W.batchF, org_version_id: W.OV.versionId });
    expect(err(await http.post(`/v1/parcours-enrollments/${f.id}/close`).set(W.vet.h).send({ closed_on: today, reason: 'lot_vendu' }).expect(403)).details).toMatchObject({ rule: 'PARC-ROLE' });
  });
});

// ---- Adjustments ----------------------------------------------------------------------------------------------------------------

describe('Adjustments (P-3, P-11.3, SEC-PARC-27, 29, 40, 41)', () => {
  let E: Record<string, any>;
  let EF: Record<string, any>;
  beforeAll(async () => {
    E = await enroll(W.stranger, W.S);
    EF = await enroll(W.owner, W.F, { subject_id: W.batchF, org_version_id: W.OV.versionId });
  });
  const adj = (over: Record<string, unknown>) => ({ id: randomUUID(), at: nowIso(), ...over });

  it('nominal: a parameter in its bounds -> 201 accepte, journalised with actor, server reception and version hash', async () => {
    const body = adj({ type: 'param', code: 'poids_cible', value: 2.5, device_id: 'tel-1' });
    const r = await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(body).expect(201);
    expect(r.body).toMatchObject({ id: body.id, enrollment_id: E.id, type: 'param', outcome: 'accepte', reason: null, actor_id: W.stranger.id, payload: { code: 'poids_cible', value: 2.5 }, version_hash: HASH('b') });
    expect(r.body.received_at).toEqual(expect.any(String));
    // received_at is the server's reception instant, stored and replayed with the entry: a value sent by the device is ignored.
    const forged = adj({ type: 'reminder_on', task: 'pesee', received_at: '2020-01-01T00:00:00Z' });
    const fr = await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(forged).expect(201);
    expect(fr.body.received_at > '2026-01-01').toBe(true);
    const stored = await sql(`SELECT received_at FROM parcours_adjustments WHERE id = $1`, [forged.id]);
    expect(new Date(stored[0].received_at).toISOString()).toBe(fr.body.received_at);
    // Idempotent on the id; the same id with another content: 409.
    await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(body).expect(201);
    await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send({ ...body, value: 2.6 }).expect(409);
  });

  it('SEC-PARC-27, 29: out of bounds -> 422 PARC-AJUSTEMENT with the reason and the current value; the refused entry is kept; UPDATE refused', async () => {
    const body = adj({ type: 'param', code: 'poids_cible', value: 3.5 });
    const r = await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(body).expect(422);
    expect(err(r).details).toMatchObject({ rule: 'PARC-AJUSTEMENT', reason: 'hors_bornes', current_value: 2.5 });
    const list = await http.get(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).expect(200);
    expect(list.body.data.find((a: any) => a.id === body.id)).toMatchObject({ outcome: 'refuse', reason: 'hors_bornes' });
    await expect(sql(`UPDATE parcours_adjustments SET outcome = 'accepte' WHERE id = $1`, [body.id])).rejects.toThrow(/ajout seul/);
    const unknown = await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(adj({ type: 'param', code: 'pertes_pct', value: 6 })).expect(422);
    expect(err(unknown).details).toMatchObject({ reason: 'non_ajustable' });
  });

  it('SEC-PARC-41, Q-PARC-SEC-13: a parameter locked by the Structure is refused at reception, even dated before (verrouille_structure)', async () => {
    const r = await http.post(`/v1/parcours-enrollments/${EF.id}/adjustments`).set(W.owner.h).send(adj({ type: 'param', code: 'poids_cible', value: 2.5, at: '2026-01-01T08:00:00Z' })).expect(422);
    expect(err(r).details).toMatchObject({ reason: 'verrouille_structure', current_value: 2 });
  });

  it('SEC-PARC-40: reminder off then on -> two entries, final state identical to the initial one; never on a critical task', async () => {
    const off = adj({ type: 'reminder_off', task: 'pesee' });
    await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(off).expect(201);
    let t = await http.get(`/v1/parcours-enrollments/${E.id}/tasks`).set(W.stranger.h).expect(200);
    expect(t.body.occurrences.find((o: any) => o.key === 'pesee#0')).toMatchObject({ reminder: 'aucun', ajuste: true });
    await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(adj({ type: 'reminder_on', task: 'pesee' })).expect(201);
    t = await http.get(`/v1/parcours-enrollments/${E.id}/tasks`).set(W.stranger.h).expect(200);
    expect(t.body.occurrences.find((o: any) => o.key === 'pesee#0')).toMatchObject({ reminder: 'app' });
    const crit = await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(adj({ type: 'reminder_off', task: 'controle' })).expect(422);
    expect(err(crit).details).toMatchObject({ reason: 'non_ajustable', current_value: true });
    // Revert of the accepted parameter: back to the default, a new entry (nothing deleted).
    const first = (await http.get(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).expect(200)).body.data.find((a: any) => a.outcome === 'accepte' && a.type === 'param');
    await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(adj({ type: 'revert', target: first.id })).expect(201);
  });

  it('personal task: plain text of 280 characters at most; a task window within its bounds', async () => {
    await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(adj({ type: 'task_add', task: { code: 'f_cloture', label: 'Reparer la cloture', day: 12 } })).expect(201);
    expect(err(await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(adj({ type: 'task_add', task: { code: 'f_long', label: 'x'.repeat(281), day: 3 } })).expect(422)).code).toBe('VALIDATION_ERROR');
    await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(adj({ type: 'task_window', task: 'pesee', before_days: 3, after_days: 2 })).expect(201);
    const big = await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(adj({ type: 'task_window', task: 'pesee', before_days: 4, after_days: 2 })).expect(422);
    expect(err(big).details).toMatchObject({ reason: 'hors_bornes', current_value: { before_days: 3, after_days: 2 } });
    const t = await http.get(`/v1/parcours-enrollments/${E.id}/tasks`).set(W.stranger.h).expect(200);
    expect(t.body.occurrences.find((o: any) => o.key === 'f_cloture#0')).toMatchObject({ kind: 'perso', ajuste: true });
  });

  it('authorisation and validation: vétérinaire 403 (write and list), stranger 404; unknown type, non UTC instant, extra field 422', async () => {
    const body = adj({ type: 'param', code: 'poids_cible', value: 2.1 });
    expect(err(await http.post(`/v1/parcours-enrollments/${EF.id}/adjustments`).set(W.vet.h).send(body).expect(403)).details).toMatchObject({ rule: 'PARC-ROLE' });
    await http.post(`/v1/parcours-enrollments/${EF.id}/adjustments`).set(W.stranger.h).send(body).expect(404);
    expect(await sql(`SELECT 1 FROM parcours_adjustments WHERE id = $1`, [body.id])).toHaveLength(0);
    await http.get(`/v1/parcours-enrollments/${EF.id}/adjustments`).set(W.vet.h).expect(403);
    await http.get(`/v1/parcours-enrollments/${EF.id}/adjustments`).set(W.stranger.h).expect(404);
    for (const b of [adj({ type: 'bidule' }), adj({ type: 'param', at: '2026-12-01T10:00:00+01:00' }), adj({ type: 'param', extra: 1 }), adj({ type: 'param', before_days: 400 })]) {
      expect(err(await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.stranger.h).send(b).expect(422)).code).toBe('VALIDATION_ERROR');
    }
    await http.get(`/v1/parcours-enrollments/${E.id}/adjustments?limit=0`).set(W.stranger.h).expect(422);
  });
});

// ---- Tasks and task entries -------------------------------------------------------------------------------------------------------

describe('Tasks and task entries (P-10, SEC-PARC-38, 39, B4)', () => {
  let E: Record<string, any>;
  beforeAll(async () => {
    E = await enroll(W.owner, W.F, { subject_id: W.batchF, org_version_id: W.OV.versionId });
  });
  const entry = (over: Record<string, unknown>) => ({ id: randomUUID(), key: 'controle#0', state: 'fait', at: nowIso(), done_date: today, ...over });
  const post = (who: Who, body: Record<string, unknown>) => http.post(`/v1/parcours-enrollments/${E.id}/task-entries`).set(who.h).send(body);

  it('tasks: generated occurrences with stable keys, windows and statuses; filters; the vétérinaire reads them', async () => {
    const r = await http.get(`/v1/parcours-enrollments/${E.id}/tasks`).set(W.owner.h).expect(200);
    expect(r.body.day0_date).toBe(addDays(today, -3));
    const ctrl = r.body.occurrences.find((o: any) => o.key === 'controle#0');
    expect(ctrl).toMatchObject({ code: 'controle', kind: 'tache', due_date: addDays(today, -1), window_start: addDays(today, -1), window_end: today, status: 'en_cours', critical: true });
    expect(r.body.occurrences.find((o: any) => o.key === 'vacc_z#0')).toMatchObject({ kind: 'soin', category: 'sante', critical: true });
    const dues = r.body.occurrences.map((o: any) => o.due_date);
    expect(dues).toEqual([...dues].sort());
    const f = await http.get(`/v1/parcours-enrollments/${E.id}/tasks?from=${today}&to=${addDays(today, 7)}&status=a_venir`).set(W.vet.h).expect(200);
    expect(f.body.occurrences.every((o: any) => o.status === 'a_venir' && o.due_date >= today)).toBe(true);
    await http.get(`/v1/parcours-enrollments/${E.id}/tasks`).set(W.stranger.h).expect(404);
    for (const q of ['from=2026-13-01', 'status=fini', `from=${today}&to=${addDays(today, -1)}`]) await http.get(`/v1/parcours-enrollments/${E.id}/tasks?${q}`).set(W.owner.h).expect(422);
  });

  it('refusals of the engine (point 11, SEC-PARC-38, 39): future, backdated beyond 7 days, before the start, critical cancel, reason, unknown key', async () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [entry({ done_date: addDays(today, 1) }), 'date_future'],
      [entry({ done_date: addDays(today, -9) }), 'antidate'],
      [entry({ done_date: addDays(today, -4) }), 'avant_demarrage'],
      [entry({ state: 'annule', reason: 'meteo', done_date: undefined }), 'critique'],
      [entry({ key: 'pesee#0', state: 'annule', done_date: undefined }), 'motif_requis'],
      [entry({ key: 'inconnue#0' }), 'cle_inconnue'],
      [entry({ key: 'eau#0', state: 'annule', reason: 'meteo', done_date: undefined }), 'tache_close'],
    ];
    for (const [b, reason] of cases) expect([reason, err(await post(W.owner, b).expect(422)).details]).toEqual([reason, expect.objectContaining({ rule: 'PARC-REALISATION', reason })]);
    expect(await sql(`SELECT count(*)::int AS n FROM parcours_task_logs WHERE enrollment_id = $1`, [E.id])).toEqual([{ n: 0 }]);
  });

  it('nominal: realised in its window; window_snapshot recomputed by the server, received_at journalised; replay 200, other content 409', async () => {
    const body = entry({ value: 12.5, note: 'RAS', window_snapshot: { start: '2000-01-01', end: '2099-12-31', due: '2000-01-01' } });
    const r = await post(W.agent, body).expect(200);
    expect(r.body).toMatchObject({ key: 'controle#0', status: 'realisee_dans_les_delais', done_date: today, ecart_jours: 0 });
    const rows = await sql(`SELECT id, log_date::text AS log_date, entries FROM parcours_task_logs WHERE enrollment_id = $1`, [E.id]);
    expect(rows).toHaveLength(1);
    expect(rows[0].id).toBe(taskLogId(E.id, today));
    expect(rows[0].entries[body.id as string].window_snapshot).toEqual({ start: addDays(today, -1), end: today, due: addDays(today, -1) });
    const trace = await sql(`SELECT diff FROM audit_log WHERE entity = 'parcours_task_logs' AND entity_id = $1`, [rows[0].id]);
    expect(trace[0].diff).toMatchObject({ received_at: expect.any(String), entries: [{ entry_id: body.id, key: 'controle#0', state: 'fait', at: expect.any(String) }] });
    await post(W.owner, body).expect(200);
    expect(err(await post(W.owner, { ...body, value: 13 }).expect(409)).details).toMatchObject({ rule: 'PARC-ENTREE-CONFLIT' });
    const enr = await http.get(`/v1/parcours-enrollments/${E.id}`).set(W.owner.h).expect(200);
    expect(enr.body.first_realisation_at).toEqual(expect.any(String));
  });

  it('SEC-PARC-39: a done task is never requalified; a withdrawal (retire) reopens it; the start date is frozen after a realisation', async () => {
    expect(err(await post(W.owner, entry({ done_date: addDays(today, -1) })).expect(422)).details).toMatchObject({ reason: 'tache_close' });
    expect(err(await post(W.owner, entry({ state: 'retire', done_date: undefined })).expect(422)).details).toMatchObject({ reason: 'motif_requis' });
    const r = await post(W.owner, entry({ state: 'retire', reason: 'erreur_de_saisie', done_date: undefined })).expect(200);
    expect(r.body).toMatchObject({ status: 'en_cours', realisation_retiree: true });
    const fr = await http.post(`/v1/parcours-enrollments/${E.id}/adjustments`).set(W.owner.h).send({ id: randomUUID(), type: 'start_date', date: addDays(today, -4), at: nowIso() }).expect(422);
    expect(err(fr).details).toMatchObject({ reason: 'fige' });
  });

  it('authorisation and validation: vétérinaire 403, stranger 404, malformed key or state 422', async () => {
    expect(err(await post(W.vet, entry({})).expect(403)).details).toMatchObject({ rule: 'PARC-ROLE' });
    await post(W.stranger, entry({})).expect(404);
    for (const b of [entry({ key: 'controle' }), entry({ state: 'fini' }), entry({ at: 'hier' }), entry({ link: { kind: 'autre', id: randomUUID() } }), entry({ note: 'x'.repeat(281) }), entry({ extra: true })]) {
      expect(err(await post(W.owner, b).expect(422)).code).toBe('VALIDATION_ERROR');
    }
  });
});

// ---- Reports, baseline, impact ----------------------------------------------------------------------------------------------------

describe('Reports (P-10, ENGINES.md §9.9)', () => {
  it('enrollment report: counts by status, on-time rate, trend; the vétérinaire reads it; stranger 404; bad id 422', async () => {
    const list = await http.get(`/v1/farms/${W.F}/parcours-enrollments?subject_type=batch`).set(W.owner.h).expect(200);
    const id = list.body.data[0].id;
    const r = await http.get(`/v1/parcours-enrollments/${id}/report`).set(W.vet.h).expect(200);
    expect(Object.keys(r.body.by_status).sort()).toEqual(['a_venir', 'annulee', 'en_cours', 'non_realisee', 'realisee_dans_les_delais', 'realisee_hors_delais', 'reportee', 'sans_objet']);
    expect(r.body).toMatchObject({ total: expect.any(Number), critical_missed: expect.any(Number), grave: expect.any(Number), adjusted: expect.any(Number) });
    expect(r.body).not.toHaveProperty('ok');
    expect(Array.isArray(r.body.trend)).toBe(true);
    await http.get(`/v1/parcours-enrollments/${id}/report`).set(W.stranger.h).expect(404);
    await http.get('/v1/parcours-enrollments/123/report').set(W.owner.h).expect(422);
  });

  it('farm report: occurrences due in the period, of a speculation; vétérinaire 403, stranger 404; dates required and ordered', async () => {
    const r = await http.get(`/v1/farms/${W.F}/parcours-report?from=${addDays(today, -10)}&to=${addDays(today, 40)}&speculation=zeta`).set(W.owner.h).expect(200);
    expect(r.body.total).toBeGreaterThan(0);
    const none = await http.get(`/v1/farms/${W.F}/parcours-report?from=${addDays(today, -10)}&to=${addDays(today, 40)}&speculation=omega`).set(W.owner.h).expect(200);
    expect(none.body).toMatchObject({ total: 0, on_time_bp: null });
    await http.get(`/v1/farms/${W.F}/parcours-report?from=${today}&to=${today}`).set(W.vet.h).expect(403);
    await http.get(`/v1/farms/${W.F}/parcours-report?from=${today}&to=${today}`).set(W.stranger.h).expect(404);
    for (const q of [`to=${today}`, `from=${today}&to=${addDays(today, -1)}`, 'from=x&to=y']) await http.get(`/v1/farms/${W.F}/parcours-report?${q}`).set(W.owner.h).expect(422);
  });
});

describe('Baselines and farm impact (P-8, SEC-PARC-30)', () => {
  const base = (over: Record<string, unknown> = {}) => ({
    id: randomUUID(),
    speculation: 'zeta',
    attributes: { morts_100: 8, gain: { amount_minor: 1200, currency: 'XAF' } },
    period_months: 12,
    client_rev: 1,
    ...over,
  });

  it('upsert: 201, fields of the farm_baseline form only, Money in the farm currency; idempotent by id (update)', async () => {
    const b = base();
    const r = await http.post(`/v1/farms/${W.F}/baselines`).set(W.owner.h).send(b).expect(201);
    expect(r.body).toMatchObject({ id: b.id, farm_id: W.F, speculation: 'zeta', attributes: b.attributes, period_months: 12, param_version: expect.stringContaining('filiere.zeta@1.0.0') });
    const u = await http.post(`/v1/farms/${W.F}/baselines`).set(W.owner.h).send({ ...b, attributes: { morts_100: 7 }, client_rev: 2 }).expect(201);
    expect(u.body.attributes).toEqual({ morts_100: 7 });
    expect(u.body.sync_version).toBeGreaterThan(r.body.sync_version);
    const l = await http.get(`/v1/farms/${W.F}/baselines`).set(W.agent.h).expect(200);
    expect(l.body.data.map((x: any) => x.id)).toEqual([b.id]);
  });

  it('validation: unknown field, out of bounds, other currency, free text, speculation of another filiere -> 422', async () => {
    const cases = [
      base({ attributes: { autre: 1 } }),
      base({ attributes: { morts_100: 101 } }),
      base({ attributes: { gain: { amount_minor: 1, currency: 'EUR' } } }),
      base({ attributes: { morts_100: 'beaucoup' } }),
      base({ speculation: 'omega' }),
      base({ period_months: 37 }),
    ];
    for (const b of cases) expect(err(await http.post(`/v1/farms/${W.F}/baselines`).set(W.owner.h).send(b).expect(422)).code).toBe('VALIDATION_ERROR');
  });

  it('authorisation: vétérinaire 403, stranger 404 (write and list)', async () => {
    await http.post(`/v1/farms/${W.F}/baselines`).set(W.vet.h).send(base()).expect(403);
    await http.post(`/v1/farms/${W.F}/baselines`).set(W.stranger.h).send(base()).expect(404);
    await http.get(`/v1/farms/${W.F}/baselines`).set(W.vet.h).expect(403);
    await http.get(`/v1/farms/${W.F}/baselines`).set(W.stranger.h).expect(404);
  });

  it('impact: baseline before, path target, execution of the speculation; vétérinaire 403, stranger 404, speculation required', async () => {
    const r = await http.get(`/v1/farms/${W.F}/parcours-impact?speculation=zeta`).set(W.owner.h).expect(200);
    expect(r.body).toMatchObject({ farm_id: W.F, speculation: 'zeta', baseline_id: expect.any(String), cycles_closed: expect.any(Number), margin_per_subject: null });
    expect(r.body.indicators).toEqual([
      { kpi: 'mortalite_cumulee', label: expect.any(String), kind: 'nombre', direction: 'max', before: 7, now: null, target: 5, evolution: 'inconnu', gap: 'inconnu', provisional: true },
    ]);
    expect(r.body.execution.total).toBeGreaterThan(0);
    await http.get(`/v1/farms/${W.F}/parcours-impact?speculation=zeta`).set(W.vet.h).expect(403);
    await http.get(`/v1/farms/${W.F}/parcours-impact?speculation=zeta`).set(W.stranger.h).expect(404);
    await http.get(`/v1/farms/${W.F}/parcours-impact`).set(W.owner.h).expect(422);
  });
});

// ---- Synchronisation (x-sync, Q-PARC-11) ------------------------------------------------------------------------------------------

describe('Synchronisation of the 4 entities (offline then replay, B4)', () => {
  const push = (who: Who, device: string, changes: Array<Record<string, unknown>>) => http.post('/v1/sync/push').set(who.h).send({ device_id: device, changes });

  it('offline: enrollment, adjustment and realisations pushed later; then pulled', async () => {
    const enrollmentId = randomUUID();
    const adjustmentId = randomUUID();
    const entryId = randomUUID();
    const at = nowIso();
    const r = await push(W.stranger, 'tel-a', [
      { entity: 'parcours_enrollments', op: 'upsert', id: enrollmentId, client_rev: 1, data: { farm_id: W.S, subject_type: 'batch', subject_id: W.batchS, version_id: W.G1.versionId, start_date: addDays(today, -3), start_day: 0, status: 'en_cours' } },
      { entity: 'parcours_adjustments', op: 'upsert', id: adjustmentId, client_rev: 1, data: { farm_id: W.S, enrollment_id: enrollmentId, type: 'param', payload: { code: 'poids_cible', value: 2.2 }, at, device_id: 'tel-a', outcome: 'accepte' } },
      {
        entity: 'parcours_task_logs',
        op: 'upsert',
        id: taskLogId(enrollmentId, today),
        client_rev: 1,
        data: { farm_id: W.S, enrollment_id: enrollmentId, log_date: today, entries: { [entryId]: { id: entryId, key: 'controle#0', state: 'fait', at, done_date: today } } },
      },
    ]).expect(200);
    expect(r.body.rejected).toEqual([]);
    expect(r.body.applied.map((a: any) => a.id)).toEqual([enrollmentId, adjustmentId, taskLogId(enrollmentId, today)]);
    const t = await http.get(`/v1/parcours-enrollments/${enrollmentId}/tasks`).set(W.stranger.h).expect(200);
    expect(t.body.occurrences.find((o: any) => o.key === 'controle#0')).toMatchObject({ status: 'realisee_dans_les_delais' });
    // Replay of the same push: same result, nothing duplicated.
    const again = await push(W.stranger, 'tel-a', [{ entity: 'parcours_adjustments', op: 'upsert', id: adjustmentId, client_rev: 1, data: { farm_id: W.S, enrollment_id: enrollmentId, type: 'param', payload: { code: 'poids_cible', value: 2.2 }, at } }]).expect(200);
    expect(again.body.rejected).toEqual([]);
    const pull = await http.get('/v1/sync/pull?since=0&entities=parcours_enrollments,parcours_adjustments,parcours_task_logs,farm_baselines').set(W.stranger.h).expect(200);
    const kinds = new Set(pull.body.changes.map((c: any) => c.entity));
    expect([...kinds].sort()).toEqual(['parcours_adjustments', 'parcours_enrollments', 'parcours_task_logs']);
    expect(pull.body.changes.filter((c: any) => c.data.farm_id !== W.S)).toEqual([]);
  });

  it('two phones the same day -> one row, union of the entries (never replaced); a wrong row id -> PARC-ID-LIGNE', async () => {
    const e = await enroll(W.stranger, W.S);
    const rowId = taskLogId(e.id, today);
    const a = randomUUID();
    const b = randomUUID();
    const at = nowIso();
    const row = (entries: Record<string, unknown>) => ({ farm_id: W.S, enrollment_id: e.id, log_date: today, entries });
    await push(W.stranger, 'tel-a', [{ entity: 'parcours_task_logs', op: 'upsert', id: rowId, client_rev: 1, data: row({ [a]: { id: a, key: 'controle#0', state: 'fait', at, done_date: today } }) }]).expect(200);
    const rb = await push(W.stranger, 'tel-b', [{ entity: 'parcours_task_logs', op: 'upsert', id: rowId, client_rev: 1, data: row({ [b]: { id: b, key: 'pesee#0', state: 'annule', reason: 'meteo', at } }) }]).expect(200);
    expect(rb.body.rejected).toEqual([]);
    const rows = await sql(`SELECT id, entries FROM parcours_task_logs WHERE enrollment_id = $1`, [e.id]);
    expect(rows).toHaveLength(1);
    expect(Object.keys(rows[0].entries).sort()).toEqual([a, b].sort());
    // A phone resending an entry with another content: the stored one is kept (conflict journalised), never replaced.
    await push(W.stranger, 'tel-b', [{ entity: 'parcours_task_logs', op: 'upsert', id: rowId, client_rev: 2, data: row({ [a]: { id: a, key: 'controle#0', state: 'fait', at, done_date: addDays(today, -1) } }) }]).expect(200);
    expect((await sql(`SELECT entries FROM parcours_task_logs WHERE id = $1`, [rowId]))[0].entries[a].done_date).toBe(today);
    // Replay of the same row (entries already present, the union adds nothing): applied, idempotent, nothing rewritten.
    const v0 = (await sql(`SELECT sync_version, entries FROM parcours_task_logs WHERE id = $1`, [rowId]))[0];
    const replay = await push(W.stranger, 'tel-a', [{ entity: 'parcours_task_logs', op: 'upsert', id: rowId, client_rev: 1, data: row({ [a]: { id: a, key: 'controle#0', state: 'fait', at, done_date: today } }) }]).expect(200);
    expect(replay.body.rejected).toEqual([]);
    expect(replay.body.applied.map((x: any) => x.id)).toEqual([rowId]);
    const v1 = (await sql(`SELECT sync_version, entries FROM parcours_task_logs WHERE id = $1`, [rowId]))[0];
    expect(v1).toEqual(v0);
    const bad = await push(W.stranger, 'tel-a', [{ entity: 'parcours_task_logs', op: 'upsert', id: randomUUID(), client_rev: 1, data: row({}) }]).expect(200);
    expect(bad.body.rejected[0].error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'PARC-ID-LIGNE', expected_id: rowId } });
  });

  it('SEC-PARC-27, 38 by sync: a falsified adjustment is stored refused and acknowledged with its outcome; a critical cancel is not stored', async () => {
    const e = await enroll(W.stranger, W.S);
    const id = randomUUID();
    const r = await push(W.stranger, 'tel-c', [{ entity: 'parcours_adjustments', op: 'upsert', id, client_rev: 1, data: { farm_id: W.S, enrollment_id: e.id, type: 'param', payload: { code: 'poids_cible', value: 9 }, at: nowIso(), outcome: 'accepte' } }]).expect(200);
    expect(r.body.applied[0]).toMatchObject({ id, server_fields: { outcome: 'refuse', reason: 'hors_bornes' } });
    const x = randomUUID();
    const rowId = taskLogId(e.id, today);
    const c = await push(W.stranger, 'tel-c', [{ entity: 'parcours_task_logs', op: 'upsert', id: rowId, client_rev: 1, data: { farm_id: W.S, enrollment_id: e.id, log_date: today, entries: { [x]: { id: x, key: 'controle#0', state: 'annule', reason: 'meteo', at: nowIso() } } } }]).expect(200);
    // Review A2: a row whose entries are all refused is an explicit refusal, never `applied` without state.
    expect(c.body.applied).toEqual([]);
    expect(c.body.rejected[0].error).toMatchObject({ code: 'BUSINESS_RULE', details: { rule: 'PARC-REALISATION', refused: [{ entry_id: x, reason: 'critique' }] } });
    expect(await sql(`SELECT 1 FROM parcours_task_logs WHERE id = $1`, [rowId])).toHaveLength(0);
    const del = await push(W.stranger, 'tel-c', [{ entity: 'parcours_adjustments', op: 'delete', id, client_rev: 2 }]).expect(200);
    expect(del.body.rejected[0].error.code).toBe('VALIDATION_ERROR');
    // Another farm's enrollment through the sync: refused, nothing written.
    const f = await push(W.stranger, 'tel-c', [{ entity: 'parcours_adjustments', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: W.F, enrollment_id: (await enroll(W.owner, W.F, { subject_id: W.batchF, org_version_id: W.OV.versionId })).id, type: 'reminder_off', payload: { task: 'pesee' }, at: nowIso() } }]).expect(200);
    expect(f.body.rejected[0].error.code).toBe('NOT_FOUND');
  });

  it('farm_baselines by sync: form checks as by REST', async () => {
    const id = randomUUID();
    const ok = await push(W.owner, 'tel-d', [{ entity: 'farm_baselines', op: 'upsert', id, client_rev: 1, data: { farm_id: W.F, speculation: 'zeta', attributes: { morts_100: 5 }, period_months: 6 } }]).expect(200);
    expect(ok.body.applied[0]).toMatchObject({ id, server_fields: expect.objectContaining({ param_version: expect.any(String) }) });
    const ko = await push(W.owner, 'tel-d', [{ entity: 'farm_baselines', op: 'upsert', id: randomUUID(), client_rev: 1, data: { farm_id: W.F, speculation: 'zeta', attributes: { libre: 'texte' }, period_months: 6 } }]).expect(200);
    expect(ko.body.rejected[0].error.code).toBe('VALIDATION_ERROR');
  });
});

// ---- Review of BE-PARC-01 (B1, B2, points 1 to 11) and coordinator rules -------------------------------------------------------------

describe('review: reception instant, antidating, freezing, offline revisions (B1, B2, R1)', () => {
  const ago = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
  const adjPost = (who: Who, enr: string, body: Record<string, unknown>) => http.post(`/v1/parcours-enrollments/${enr}/adjustments`).set(who.h).send({ id: randomUUID(), at: nowIso(), ...body });

  it('B1: an adjustment dated more than 7 days before its reception -> 422 antidate (kept refused); a parameter is not concerned', async () => {
    const e = await enroll(W.stranger, W.S);
    const r = await adjPost(W.stranger, e.id, { type: 'task_window', task: 'pesee', before_days: 2, after_days: 2, at: ago(10) }).expect(422);
    expect(err(r).details).toMatchObject({ rule: 'PARC-AJUSTEMENT', reason: 'antidate' });
    expect((await sql(`SELECT outcome, reason FROM parcours_adjustments WHERE id = $1`, [err(r).details.adjustment_id]))[0]).toEqual({ outcome: 'refuse', reason: 'antidate' });
  });

  it('B1: a start date dated BEFORE the first realisation but received after it -> fige (effective instant = reception)', async () => {
    const e = await enroll(W.stranger, W.S);
    const before = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    await http.post(`/v1/parcours-enrollments/${e.id}/task-entries`).set(W.stranger.h).send({ id: randomUUID(), key: 'controle#0', state: 'fait', at: nowIso(), done_date: today }).expect(200);
    const r = await adjPost(W.stranger, e.id, { type: 'start_date', date: addDays(today, -2), at: before }).expect(422);
    expect(err(r).details).toMatchObject({ reason: 'fige' });
  });

  it('R1: at replay, each entry carries ITS reception instant: an entry received 20 days ago stays applied', async () => {
    const e = await enroll(W.stranger, W.S, { start_date: addDays(today, -25) });
    const old = randomUUID();
    // The database sets received_at := now() at insert (migration 034): an entry received 20 days ago is simulated with that trigger
    // disabled for this one insert, in one session (owner account of the test database).
    await sql(
      `BEGIN;
       ALTER TABLE parcours_adjustments DISABLE TRIGGER parcours_adjustments_server_time;
       INSERT INTO parcours_adjustments (id, farm_id, enrollment_id, type, payload, at, received_at, actor_id, outcome, created_by)
         VALUES ('${old}', '${W.S}', '${e.id}', 'task_window', '{"task":"pesee","before_days":3,"after_days":3}', '${ago(20)}', '${ago(20)}', '${W.stranger.id}', 'accepte', '${W.stranger.id}');
       ALTER TABLE parcours_adjustments ENABLE TRIGGER parcours_adjustments_server_time;
       COMMIT;`,
    );
    expect((await sql(`SELECT received_at FROM parcours_adjustments WHERE id = $1`, [old]))[0].received_at.toISOString().slice(0, 10)).toBe(ago(20).slice(0, 10));
    // A new entry triggers the replay of the whole journal at reception: the old one is not refused as antidated.
    await adjPost(W.stranger, e.id, { type: 'reminder_off', task: 'pesee' }).expect(201);
    const t = await http.get(`/v1/parcours-enrollments/${e.id}/tasks`).set(W.stranger.h).expect(200);
    const pesee = t.body.occurrences.find((o: any) => o.key === 'pesee#0');
    expect(pesee).toMatchObject({ window_start: addDays(pesee.due_date, -3), window_end: addDays(pesee.due_date, 3), ajuste: true });
    // The received_at returned by the API is the server's, framed by the request.
    const t0 = new Date().toISOString();
    const fresh = await adjPost(W.stranger, e.id, { type: 'reminder_on', task: 'pesee' }).expect(201);
    expect(fresh.body.received_at >= t0 && fresh.body.received_at <= new Date().toISOString()).toBe(true);
  });

  it('security rule: the adjusted state is never taken from a client (REST field refused, sync fields ignored)', async () => {
    await http.post(`/v1/farms/${W.S}/parcours-enrollments`).set(W.stranger.h).send({ ...enrollBody(), adj: { start_date: '2000-01-01' } }).expect(422);
    const id = randomUUID();
    await http
      .post('/v1/sync/push')
      .set(W.stranger.h)
      .send({ device_id: 'forge', changes: [{ entity: 'parcours_enrollments', op: 'upsert', id, client_rev: 1, data: { farm_id: W.S, subject_type: 'batch', subject_id: W.batchS, version_id: W.G1.versionId, start_date: addDays(today, -3), effective_start_date: '2000-01-01', adj: { start_date: '2000-01-01' }, stamp: 'faux', first_realisation_at: '2000-01-01T00:00:00Z' } }] })
      .expect(200);
    const v = await http.get(`/v1/parcours-enrollments/${id}`).set(W.stranger.h).expect(200);
    expect(v.body).toMatchObject({ effective_start_date: addDays(today, -3), stamp: 'global:zeta_lot_30j@1.0.0', first_realisation_at: null });
  });

  it('B2: device A rev 5, then device B rev 1, then B rev 2 with a new entry: stored (never skipped as stale); a closing too', async () => {
    const e = await enroll(W.stranger, W.S);
    const rowId = taskLogId(e.id, today);
    const row = (entries: Record<string, unknown>) => ({ farm_id: W.S, enrollment_id: e.id, log_date: today, entries });
    const mk = (key: string, state = 'fait') => {
      const id = randomUUID();
      return { [id]: state === 'fait' ? { id, key, state, at: nowIso(), done_date: today } : { id, key, state, reason: 'meteo', at: nowIso() } };
    };
    const a = mk('controle#0');
    const b1 = mk('pesee#0', 'annule');
    const b2 = mk('eau#1', 'annule');
    const push = (dev: string, rev: number, entries: Record<string, unknown>) =>
      http.post('/v1/sync/push').set(W.stranger.h).send({ device_id: dev, changes: [{ entity: 'parcours_task_logs', op: 'upsert', id: rowId, client_rev: rev, data: row(entries) }] }).expect(200);
    await push('tel-A', 5, a);
    await push('tel-B', 1, b1);
    await push('tel-B', 2, b2);
    const stored = (await sql(`SELECT entries, last_device_id, client_rev FROM parcours_task_logs WHERE id = $1`, [rowId]))[0];
    expect(Object.keys(stored.entries).sort()).toEqual([...Object.keys(a), ...Object.keys(b1), ...Object.keys(b2)].sort());
    // last_device_id follows the highest revision only.
    expect(stored).toMatchObject({ last_device_id: 'tel-A', client_rev: 5 });
    const close = await http
      .post('/v1/sync/push')
      .set(W.stranger.h)
      .send({ device_id: 'tel-B', changes: [{ entity: 'parcours_enrollments', op: 'upsert', id: e.id, client_rev: 0, data: { farm_id: W.S, subject_type: 'batch', subject_id: W.batchS, version_id: W.G1.versionId, start_date: e.start_date, status: 'abandonne', closed_on: today, close_reason: 'sujet_mort' } }] })
      .expect(200);
    expect(close.body.rejected).toEqual([]);
    expect((await http.get(`/v1/parcours-enrollments/${e.id}`).set(W.stranger.h).expect(200)).body).toMatchObject({ status: 'abandonne', closed_on: today, close_reason: 'sujet_mort' });
  });
});

describe('review: synchronisation rules (points 1, 2, 4, 5, 6, 8, 11)', () => {
  const push = (who: Who, changes: Array<Record<string, unknown>>) => http.post('/v1/sync/push').set(who.h).send({ device_id: 'tel-r', changes });

  it('point 1: farm_id is mandatory on the 4 entities (422), so the read-only gate always sees the farm; in read-only the row is held', async () => {
    const e = await enroll(W.stranger, W.S);
    const x = randomUUID();
    const data = { enrollment_id: e.id, log_date: today, entries: { [x]: { id: x, key: 'controle#0', state: 'fait', at: nowIso(), done_date: today } } };
    const r = await push(W.stranger, [{ entity: 'parcours_task_logs', op: 'upsert', id: taskLogId(e.id, today), client_rev: 1, data }]).expect(200);
    expect(r.body.rejected[0].error).toMatchObject({ code: 'VALIDATION_ERROR', fields: { farm_id: 'obligatoire' } });
    const ent = app.get(EntitlementsService);
    process.env.TRIAL_ENFORCEMENT = 'on';
    reloadConfig();
    ent.invalidateAll();
    try {
      await sql(
        `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at)
         VALUES ('user', $1, 'pro', 'mensuel', 'essai', 'essai_standard', now() - interval '30 days', now() - interval '73 hours')
         ON CONFLICT (account_type, account_id) DO UPDATE SET status = 'essai', trial_code = 'essai_standard', expires_at = now() - interval '73 hours'`,
        [W.stranger.id],
      );
      ent.invalidateAll();
      const held = await push(W.stranger, [{ entity: 'parcours_task_logs', op: 'upsert', id: taskLogId(e.id, today), client_rev: 1, data: { ...data, farm_id: W.S } }]).expect(200);
      expect(held.body.held.map((h: any) => h.id)).toEqual([taskLogId(e.id, today)]);
      expect(await sql(`SELECT 1 FROM parcours_task_logs WHERE id = $1`, [taskLogId(e.id, today)])).toHaveLength(0);
      const rest = await http.post(`/v1/parcours-enrollments/${e.id}/adjustments`).set(W.stranger.h).send({ id: randomUUID(), type: 'reminder_off', task: 'pesee', at: nowIso() }).expect(403);
      expect(err(rest).details).toMatchObject({ rule: 'SUB-READ-ONLY' });
      // The preview writes nothing: allowed in read-only (inscription-essai 0.5.5).
      await http.post(`/v1/parcours-enrollments/${e.id}/start-date-preview`).set(W.stranger.h).send({ date: addDays(today, -4) }).expect(200);
    } finally {
      await sql(`DELETE FROM subscriptions WHERE account_type = 'user' AND account_id = $1`, [W.stranger.id]);
      process.env.TRIAL_ENFORCEMENT = 'off';
      reloadConfig();
      ent.invalidateAll();
    }
  });

  it('point 2: the vétérinaire pulls the enrollments of a shared farm, never its baseline nor its journal of adjustments', async () => {
    const r = await http.get('/v1/sync/pull?since=0&entities=parcours_enrollments,parcours_adjustments,farm_baselines').set(W.vet.h).expect(200);
    const kinds = new Set(r.body.changes.map((c: any) => c.entity));
    expect(kinds.has('parcours_enrollments')).toBe(true);
    expect(kinds.has('parcours_adjustments')).toBe(false);
    expect(kinds.has('farm_baselines')).toBe(false);
  });

  it('point 4, 5: an unknown key is kept as an orphan by the sync; an entry dated more than 10 minutes after its reception is not stored', async () => {
    const e = await enroll(W.stranger, W.S);
    const o = randomUUID();
    const f = randomUUID();
    const future = new Date(Date.now() + 60 * 60 * 1000).toISOString();
    await push(W.stranger, [
      {
        entity: 'parcours_task_logs',
        op: 'upsert',
        id: taskLogId(e.id, today),
        client_rev: 1,
        data: { farm_id: W.S, enrollment_id: e.id, log_date: today, entries: { [o]: { id: o, key: 'ancienne#0', state: 'annule', reason: 'meteo', at: nowIso() }, [f]: { id: f, key: 'pesee#0', state: 'annule', reason: 'meteo', at: future } } },
      },
    ]).expect(200);
    const row = (await sql(`SELECT entries FROM parcours_task_logs WHERE id = $1`, [taskLogId(e.id, today)]))[0];
    expect(Object.keys(row.entries)).toEqual([o]);
    expect((await http.get(`/v1/parcours-enrollments/${e.id}/tasks`).set(W.stranger.h).expect(200)).body.orphans).toEqual(['ancienne#0']);
    const rest = await http.post(`/v1/parcours-enrollments/${e.id}/task-entries`).set(W.stranger.h).send({ id: randomUUID(), key: 'pesee#0', state: 'annule', reason: 'meteo', at: future }).expect(422);
    expect(err(rest).details).toMatchObject({ reason: 'date_future' });
  });

  it('point 6: concurrent replays of the same adjustment and of the same entry: one write, 201/201 and 200/200, never 409', async () => {
    const e = await enroll(W.stranger, W.S);
    const adj = { id: randomUUID(), type: 'reminder_off', task: 'pesee', at: nowIso() };
    const [a1, a2] = await Promise.all([1, 2].map(() => http.post(`/v1/parcours-enrollments/${e.id}/adjustments`).set(W.stranger.h).send(adj)));
    expect([a1.status, a2.status]).toEqual([201, 201]);
    const entry = { id: randomUUID(), key: 'controle#0', state: 'fait', at: nowIso(), done_date: today };
    const [t1, t2] = await Promise.all([1, 2].map(() => http.post(`/v1/parcours-enrollments/${e.id}/task-entries`).set(W.stranger.h).send(entry)));
    expect([t1.status, t2.status]).toEqual([200, 200]);
    expect(await sql(`SELECT 1 FROM parcours_adjustments WHERE id = $1`, [adj.id])).toHaveLength(1);
  });

  it('J1: a milestone entered after a window closed never moves it (non_realisee unchanged); future, antidated, unknown or without at -> refused', async () => {
    const e = await enroll(W.stranger, W.S, { start_date: addDays(today, -25) });
    const before = (await http.get(`/v1/parcours-enrollments/${e.id}/tasks`).set(W.stranger.h).expect(200)).body.occurrences.find((o: any) => o.key === 'pesee#0');
    expect(before.status).toBe('non_realisee');
    // Planned on day 15 (today - 10); entered now as today - 4: shift + 6 would bring pesee#0 (day 20) to tomorrow.
    await http.post(`/v1/parcours-enrollments/${e.id}/adjustments`).set(W.stranger.h).send({ id: randomUUID(), type: 'milestone', code: 'm_fin', date: addDays(today, -4), at: nowIso() }).expect(201);
    const after = (await http.get(`/v1/parcours-enrollments/${e.id}/tasks`).set(W.stranger.h).expect(200)).body.occurrences.find((o: any) => o.key === 'pesee#0');
    expect(after).toMatchObject({ status: 'non_realisee', due_date: before.due_date, window_end: before.window_end });
    const post = (body: Record<string, unknown>) => http.post(`/v1/parcours-enrollments/${e.id}/adjustments`).set(W.stranger.h).send({ id: randomUUID(), type: 'milestone', code: 'm_fin', ...body });
    expect(err(await post({ date: addDays(today, 2), at: nowIso() }).expect(422)).details).toMatchObject({ reason: 'date_future' });
    expect(err(await post({ date: addDays(today, -12), at: new Date(Date.now() - 10 * 86400000).toISOString() }).expect(422)).details).toMatchObject({ reason: 'antidate' });
    expect(err(await post({ code: 'inconnu', date: addDays(today, -4), at: nowIso() }).expect(422)).details).toMatchObject({ reason: 'inconnu' });
    expect(err(await post({ date: addDays(today, -4) }).expect(422)).code).toBe('VALIDATION_ERROR');
  });

  it('point 11: a stale version_id from a device is ignored (server master); subject or start date change -> 422', async () => {
    const e = await enroll(W.stranger, W.S);
    const base = { farm_id: W.S, subject_type: 'batch', subject_id: W.batchS, start_date: e.start_date };
    const ok = await push(W.stranger, [{ entity: 'parcours_enrollments', op: 'upsert', id: e.id, client_rev: 2, data: { ...base, version_id: randomUUID() } }]).expect(200);
    expect(ok.body.rejected).toEqual([]);
    expect((await http.get(`/v1/parcours-enrollments/${e.id}`).set(W.stranger.h).expect(200)).body.version_id).toBe(W.G1.versionId);
    const ko = await push(W.stranger, [{ entity: 'parcours_enrollments', op: 'upsert', id: e.id, client_rev: 3, data: { ...base, start_date: addDays(today, -1) } }]).expect(200);
    expect(ko.body.rejected[0].error.code).toBe('VALIDATION_ERROR');
  });
});

describe('Enrollments_startDatePreview (D-17 P-14)', () => {
  it('nominal: accepted with the occurrences that would close; refusal reason when frozen; vétérinaire 403, stranger 404, validation 422', async () => {
    const e = await enroll(W.stranger, W.S);
    const ok = await http.post(`/v1/parcours-enrollments/${e.id}/start-date-preview`).set(W.stranger.h).send({ date: addDays(today, -5) }).expect(200);
    expect(ok.body).toMatchObject({ accepted: true, reason: null });
    expect(Array.isArray(ok.body.closing)).toBe(true);
    expect(ok.body.closing.every((c: any) => typeof c.key === 'string' && typeof c.critical === 'boolean')).toBe(true);
    const out = await http.post(`/v1/parcours-enrollments/${e.id}/start-date-preview`).set(W.stranger.h).send({ date: addDays(today, -40) }).expect(200);
    expect(out.body).toEqual({ accepted: false, reason: 'hors_bornes', closing: [] });
    expect(await sql(`SELECT 1 FROM parcours_adjustments WHERE enrollment_id = $1`, [e.id])).toHaveLength(0);
    const f = await enroll(W.owner, W.F, { subject_id: W.batchF, org_version_id: W.OV.versionId });
    expect(err(await http.post(`/v1/parcours-enrollments/${f.id}/start-date-preview`).set(W.vet.h).send({ date: today }).expect(403)).details).toMatchObject({ rule: 'PARC-ROLE' });
    await http.post(`/v1/parcours-enrollments/${f.id}/start-date-preview`).set(W.stranger.h).send({ date: today }).expect(404);
    for (const b of [{}, { date: '2026-13-01' }, { date: today, extra: 1 }, { date: today, at: 'hier' }]) await http.post(`/v1/parcours-enrollments/${e.id}/start-date-preview`).set(W.stranger.h).send(b).expect(422);
  });
});

describe('counter-review: conflit_journal, conflit_entrees, replay without occurrence (N1, point 8)', () => {
  const adjPost = (who: Who, enr: string, body: Record<string, unknown>) => http.post(`/v1/parcours-enrollments/${enr}/adjustments`).set(who.h).send({ id: randomUUID(), at: nowIso(), ...body });

  it('N1 (2): an earlier-dated entry that would make an accepted entry refused -> 422 conflit_journal', async () => {
    const e = await enroll(W.stranger, W.S);
    const h = (n: number) => new Date(Date.now() - n * 3600000).toISOString();
    await adjPost(W.stranger, e.id, { type: 'task_add', task: { code: 'f_x', label: 'Tache x', day: 12 }, at: h(3) }).expect(201);
    await adjPost(W.stranger, e.id, { type: 'task_remove', code: 'f_x', at: h(0) }).expect(201);
    const r = await adjPost(W.stranger, e.id, { type: 'task_remove', code: 'f_x', at: h(1) }).expect(422);
    expect(err(r).details).toMatchObject({ reason: 'conflit_journal' });
  });

  it('N1 (3): an entry that would make a stored realisation ignored -> 422 conflit_entrees', async () => {
    const e = await enroll(W.stranger, W.S);
    // Start moved 2 days earlier (accepted: nothing realised yet), then a realisation on the new day 1.
    await adjPost(W.stranger, e.id, { type: 'start_date', date: addDays(today, -5), at: new Date(Date.now() - 30 * 60000).toISOString() }).expect(201);
    await http.post(`/v1/parcours-enrollments/${e.id}/task-entries`).set(W.stranger.h).send({ id: randomUUID(), key: 'eau#0', state: 'fait', at: nowIso(), done_date: addDays(today, -4) }).expect(200);
    // Dated BEFORE the move: it would freeze the start date (first realisation), so eau#0 (done before the original start) would be ignored.
    const r = await http
      .post(`/v1/parcours-enrollments/${e.id}/task-entries`)
      .set(W.stranger.h)
      .send({ id: randomUUID(), key: 'controle#0', state: 'fait', at: new Date(Date.now() - 5 * 60000).toISOString(), done_date: addDays(today, -3) })
      .expect(422);
    expect(err(r).details).toMatchObject({ rule: 'PARC-REALISATION', reason: 'conflit_entrees' });
  });

  it('point 8: replay of a stored entry whose occurrence no longer exists -> 422 cle_inconnue, never 500', async () => {
    const e = await enroll(W.stranger, W.S);
    await adjPost(W.stranger, e.id, { type: 'task_add', task: { code: 'f_y', label: 'Tache y', day: 3 } }).expect(201);
    const entry = { id: randomUUID(), key: 'f_y#0', state: 'annule', reason: 'meteo', at: nowIso() };
    await http.post(`/v1/parcours-enrollments/${e.id}/task-entries`).set(W.stranger.h).send(entry).expect(200);
    await adjPost(W.stranger, e.id, { type: 'task_remove', code: 'f_y' }).expect(201);
    const r = await http.post(`/v1/parcours-enrollments/${e.id}/task-entries`).set(W.stranger.h).send(entry).expect(422);
    expect(err(r).details).toMatchObject({ reason: 'cle_inconnue' });
  });

  it('N1 (1): a parameter adjusted, then locked by the Structure: the next entries of the farm are still accepted (201)', async () => {
    const e = await enroll(W.owner, W.F, { subject_id: W.batchF, org_version_id: W.OV.versionId });
    // The Structure publishes an overlay WITHOUT the lock, the farm adjusts, then an overlay WITH the lock.
    const ovParcours = (await sql(`SELECT parcours_id FROM parcours_versions WHERE id = $1`, [W.OV.versionId]))[0].parcours_id;
    await sql(`UPDATE parcours_versions SET status = 'archive', archived_at = now() WHERE id = $1`, [W.OV.versionId]);
    const free = await publish(zetaOverlay({ version: '1.0.1', param_locks: [] }), { parcoursId: ovParcours, orgId: W.O, mode: 'surcharge', base: zetaPath() });
    try {
      await adjPost(W.owner, e.id, { type: 'param', code: 'poids_cible', value: 2.5 }).expect(201);
      await sql(`UPDATE parcours_versions SET status = 'archive', archived_at = now() WHERE id = $1`, [free.versionId]);
      const locked = await publish(zetaOverlay({ version: '1.0.2' }), { parcoursId: ovParcours, orgId: W.O, mode: 'surcharge', base: zetaPath() });
      // Premise: replayed under the new lock, the old adjustment is refused (the value in force is back to the default 2).
      const probe = await adjPost(W.owner, e.id, { type: 'param', code: 'poids_cible', value: 2.6 }).expect(422);
      expect(err(probe).details).toMatchObject({ reason: 'verrouille_structure', current_value: 2 });
      await adjPost(W.owner, e.id, { type: 'reminder_off', task: 'pesee' }).expect(201);
      await sql(`UPDATE parcours_versions SET status = 'archive', archived_at = now() WHERE id = $1`, [locked.versionId]);
    } finally {
      await sql(`UPDATE parcours_versions SET status = 'archive', archived_at = now() WHERE parcours_id = $1 AND status = 'publie'`, [ovParcours]);
      await sql(`UPDATE parcours_versions SET status = 'publie', archived_at = NULL WHERE id = $1`, [W.OV.versionId]);
    }
  });
});

// ---- Performance (measure before / after, review point 7) --------------------------------------------------------------------------

describe('performance of the farm side (measure, review point 7)', () => {
  it('one pushed row of 40 entries and 10 REST realisations: elapsed times logged (PERF-PARC)', async () => {
    const e = await enroll(W.stranger, W.S);
    const base = Date.now() - 60 * 60 * 1000;
    const entries: Record<string, unknown> = {};
    for (let i = 0; i < 40; i++) {
      const id = randomUUID();
      const at = new Date(base + i * 1000).toISOString();
      entries[id] = i % 2 === 0 ? { id, key: 'controle#0', state: 'fait', at, done_date: today } : { id, key: 'controle#0', state: 'retire', reason: 'erreur_de_saisie', at };
    }
    let t = Date.now();
    const r = await http
      .post('/v1/sync/push')
      .set(W.stranger.h)
      .send({ device_id: 'perf', changes: [{ entity: 'parcours_task_logs', op: 'upsert', id: taskLogId(e.id, today), client_rev: 1, data: { farm_id: W.S, enrollment_id: e.id, log_date: today, entries } }] })
      .expect(200);
    const push = Date.now() - t;
    expect(r.body.rejected).toEqual([]);
    const e2 = await enroll(W.stranger, W.S);
    t = Date.now();
    for (let i = 0; i < 10; i++) {
      const at = new Date(Date.now() - (10 - i) * 1000).toISOString();
      const body = i % 2 === 0 ? { id: randomUUID(), key: 'controle#0', state: 'fait', at, done_date: today } : { id: randomUUID(), key: 'controle#0', state: 'retire', reason: 'erreur_de_saisie', at };
      await http.post(`/v1/parcours-enrollments/${e2.id}/task-entries`).set(W.stranger.h).send(body).expect(200);
    }
    const rest = Date.now() - t;
    // eslint-disable-next-line no-console
    // Review A1: 200 entries in one pushed row (the cap), and 201 refused at once.
    const e3 = await enroll(W.stranger, W.S);
    const big: Record<string, unknown> = {};
    for (let i = 0; i < 200; i++) {
      const id = randomUUID();
      const at = new Date(base + i * 1000).toISOString();
      big[id] = i % 2 === 0 ? { id, key: 'controle#0', state: 'fait', at, done_date: today } : { id, key: 'controle#0', state: 'retire', reason: 'erreur_de_saisie', at };
    }
    t = Date.now();
    const r200 = await http.post('/v1/sync/push').set(W.stranger.h).send({ device_id: 'perf', changes: [{ entity: 'parcours_task_logs', op: 'upsert', id: taskLogId(e3.id, today), client_rev: 1, data: { farm_id: W.S, enrollment_id: e3.id, log_date: today, entries: big } }] }).expect(200);
    const push200 = Date.now() - t;
    expect(r200.body.rejected).toEqual([]);
    const id201 = randomUUID();
    t = Date.now();
    const r201 = await http
      .post('/v1/sync/push')
      .set(W.stranger.h)
      .send({ device_id: 'perf', changes: [{ entity: 'parcours_task_logs', op: 'upsert', id: taskLogId(e3.id, today), client_rev: 2, data: { farm_id: W.S, enrollment_id: e3.id, log_date: today, entries: { ...big, [id201]: { id: id201, key: 'eau#1', state: 'annule', reason: 'meteo', at: nowIso() } } } }] })
      .expect(200);
    const push201 = Date.now() - t;
    expect(r201.body.rejected[0].error).toMatchObject({ code: 'VALIDATION_ERROR', fields: { entries: expect.any(String) } });
    // eslint-disable-next-line no-console
    console.log(`PERF-PARC push40=${push}ms rest10=${rest}ms push200=${push200}ms push201_refused=${push201}ms`);
    // Ceilings (dedicated test database, one runner): generous, they catch a return of the quadratic cost.
    expect(push).toBeLessThan(5000);
    expect(rest).toBeLessThan(20000);
    expect(push200).toBeLessThan(30000);
    expect(push201).toBeLessThan(2000);
    expect(Object.keys((await sql(`SELECT entries FROM parcours_task_logs WHERE enrollment_id = $1`, [e.id]))[0].entries)).toHaveLength(40);
  });
});


// ---- Upgrade (last: publishes a new version of the global path) ---------------------------------------------------------------------

describe('Enrollments_upgrade and versions followed (ADR-023 point 11, SEC-PARC-27)', () => {
  it('review point 9: a suspended or marked newer version is never offered', async () => {
    const e = await enroll(W.stranger, W.S);
    const S = await publish(zetaPath({ version: '1.0.5' }), { parcoursId: W.G1.parcoursId, upgrade: 'proposee', status: 'archive' });
    await sql(`UPDATE parcours_versions SET suspended = true WHERE id = $1`, [S.versionId]);
    expect((await http.get(`/v1/parcours-enrollments/${e.id}`).set(W.stranger.h).expect(200)).body.upgrade_offer).toBeNull();
  });

  it('a newer version proposee is offered; bounds of the FOLLOWED version judge; upgrade replays the journal; manifest keeps the pinned version', async () => {
    const e = await enroll(W.stranger, W.S);
    await sql(`UPDATE parcours_versions SET status = 'archive', archived_at = now() WHERE id = $1`, [W.G1.versionId]);
    const params = (zetaPath().params as Array<Record<string, unknown>>).map((p) => (p.code === 'poids_cible' ? { ...p, max: 4 } : p));
    const G2 = await publish(zetaPath({ version: '1.1.0', params }), { parcoursId: W.G1.parcoursId, upgrade: 'proposee' });
    const v = await http.get(`/v1/parcours-enrollments/${e.id}`).set(W.stranger.h).expect(200);
    expect(v.body.upgrade_offer).toEqual({ version_id: G2.versionId, stamp: 'global:zeta_lot_30j@1.1.0', mode: 'proposee' });
    // SEC-PARC-27: valid for 1.1.0, not for the followed 1.0.0.
    const r = await http.post(`/v1/parcours-enrollments/${e.id}/adjustments`).set(W.stranger.h).send({ id: randomUUID(), type: 'param', code: 'poids_cible', value: 3.5, at: nowIso() }).expect(422);
    expect(err(r).details).toMatchObject({ reason: 'hors_bornes' });
    const m = await http.get(`/v1/farms/${W.S}/parcours-manifest`).set(W.stranger.h).expect(200);
    expect(m.body.entries.find((x: any) => x.version_id === W.G1.versionId)).toMatchObject({ status: 'archive', reason: 'lot_en_cours' });
    expect(m.body.entries.find((x: any) => x.version_id === G2.versionId)).toMatchObject({ status: 'publie', reason: 'catalogue' });
    await http.post(`/v1/parcours-enrollments/${e.id}/upgrade`).set(W.owner.h).send({ version_id: G2.versionId }).expect(404);
    await http.post(`/v1/parcours-enrollments/${e.id}/upgrade`).set(W.stranger.h).send({ version_id: 'x' }).expect(422);
    expect(err(await http.post(`/v1/parcours-enrollments/${e.id}/upgrade`).set(W.stranger.h).send({ version_id: randomUUID() }).expect(422)).details).toMatchObject({ rule: 'PARC-PAS-DE-PROPOSITION' });
    // A realisation entered before the switch: attached again by code and day (§9.6 bis).
    const done = { id: randomUUID(), key: 'controle#0', state: 'fait', at: nowIso(), done_date: today };
    await http.post(`/v1/parcours-enrollments/${e.id}/task-entries`).set(W.stranger.h).send(done).expect(200);
    const u = await http.post(`/v1/parcours-enrollments/${e.id}/upgrade`).set(W.stranger.h).send({ version_id: G2.versionId }).expect(200);
    expect(u.body.enrollment).toMatchObject({ version_id: G2.versionId, stamp: 'global:zeta_lot_30j@1.1.0', upgrade_offer: null, switched_from_version_id: W.G1.versionId, switched_at: expect.any(String) });
    expect(u.body.rejected).toEqual([]);
    // Idempotent: already on this version.
    await http.post(`/v1/parcours-enrollments/${e.id}/upgrade`).set(W.stranger.h).send({ version_id: G2.versionId }).expect(200);
    const after = await http.get(`/v1/parcours-enrollments/${e.id}/tasks`).set(W.stranger.h).expect(200);
    expect(after.body.occurrences.find((o: any) => o.key === 'controle#0')).toMatchObject({ status: 'realisee_dans_les_delais' });
    expect(after.body.orphans).toEqual([]);
    await http.post(`/v1/parcours-enrollments/${e.id}/adjustments`).set(W.stranger.h).send({ id: randomUUID(), type: 'param', code: 'poids_cible', value: 3.5, at: nowIso() }).expect(201);
    // The surcharge was published against 1.0.0 (base_stamp): with 1.1.0 the farm is offered the global alone.
    const cat = await http.get(`/v1/farms/${W.F}/parcours-catalogue`).set(W.owner.h).expect(200);
    expect(cat.body.data.find((x: any) => x.ref.code === 'zeta_lot_30j')).toMatchObject({ level: 'global', ref: { version_id: G2.versionId, org_version_id: null } });
    const fe = await enroll(W.owner, W.F, { subject_id: W.batchF, version_id: G2.versionId });
    expect(err(await http.post(`/v1/parcours-enrollments/${fe.id}/upgrade`).set(W.vet.h).send({ version_id: G2.versionId }).expect(403)).details).toMatchObject({ rule: 'PARC-ROLE' });
  });
});

describe('kpi_finals and farm impact (x-impact, Q-PARC-BE01-02), imposed sanitary switch (Q-PARC-BE01-07)', () => {
  it('closing writes kpi_finals from the kpi object of the stack; now = mean of the closed enrollments of 12 months', async () => {
    const list = await http.get(`/v1/farms/${W.F}/parcours-enrollments?status=en_cours&subject_type=batch`).set(W.owner.h).expect(200);
    const e = list.body.data[0];
    const c = await http.post(`/v1/parcours-enrollments/${e.id}/close`).set(W.owner.h).send({ closed_on: today, reason: 'lot_vendu' }).expect(200);
    expect(c.body.kpi_finals).toEqual({ mortalite_cumulee: 0 });
    const r = await http.get(`/v1/farms/${W.F}/parcours-impact?speculation=zeta`).set(W.owner.h).expect(200);
    // before: the last baseline saved by the sync test (morts_100 = 5).
    expect(r.body.indicators[0]).toMatchObject({ kpi: 'mortalite_cumulee', before: 5, now: 0, target: 5, evolution: 'amelioration', gap: 'atteint', provisional: false });
  });

  it('imposee_sanitaire: the server switches every open enrollment of an earlier version at publication', async () => {
    const e = await enroll(W.stranger, W.S, { version_id: (await sql(`SELECT id FROM parcours_versions WHERE parcours_id = $1 AND status = 'publie'`, [W.G1.parcoursId]))[0].id });
    await sql(`UPDATE parcours_versions SET status = 'archive', archived_at = now() WHERE parcours_id = $1 AND status = 'publie'`, [W.G1.parcoursId]);
    const G3 = await publish(zetaPath({ version: '2.0.0' }), { parcoursId: W.G1.parcoursId, upgrade: 'imposee_sanitaire' });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { ParcoursFarmService } = require('../src/livestock/parcours/parcours-farm.service');
    expect(await app.get(ParcoursFarmService).imposeSanitaryUpgrade(G3.versionId)).toBeGreaterThanOrEqual(1);
    const v = await http.get(`/v1/parcours-enrollments/${e.id}`).set(W.stranger.h).expect(200);
    expect(v.body).toMatchObject({ version_id: G3.versionId, switched_from_version_id: expect.any(String), switched_at: expect.any(String) });
    expect(await app.get(ParcoursFarmService).imposeSanitaryUpgrade(G3.versionId)).toBe(0);
  });
});
