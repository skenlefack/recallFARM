/**
 * DI-PARC-01 (lot P2-parcours, ADR-023): migration 1761500000034 Parcours. Up, down, up on a COPY OF THE SEED (rows kept, tables moved to
 * rf_backup_parcours and back), the triggers (SEC-PARC-13 immutability of a version, SEC-PARC-29 append-only journals), the CHECKs (k >= 5),
 * the synchronisation trigger, the rights of the application role, the closed lists against the OpenAPI contract, and the EXPLAIN of the
 * pull and report queries (printed, and asserted to use the index). Runs against TEST_DATABASE_URL (PostgreSQL 5452 for the team harness).
 */
import { mkdtempSync, readFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl, itTwoRoles } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5452/recallfarm_test';
if (/localhost:5432/.test(TEST_DB)) throw new Error('jamais la base localhost:5432 : utiliser PostgreSQL localhost:5452');
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  PAYMENT_SIM_AUTOCONFIRM_MS: '0',
  THROTTLE_LIMIT: '100000',
  PAYMENT_WEBHOOK_SECRET: process.env.PAYMENT_WEBHOOK_SECRET || 'e2e-webhook-secret',
  KEYS_DIR: mkdtempSync(`${tmpdir()}/rf-keys-`),
  EXPORTS_DIR: mkdtempSync(`${tmpdir()}/rf-exports-`),
  SMS_PROVIDER: 'simulator',
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { createDataSource, runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const M = require('../src/database/migrations/1761500000034-Parcours');
/* eslint-enable @typescript-eslint/no-var-requires */

const HASH = 'a'.repeat(64);
const HASH2 = 'b'.repeat(64);
const SEED_TABLES = ['users', 'farms', 'batches', 'dogs', 'animals', 'reminders', 'organisations', 'audit_log'];
let db: Client;
let ds: DataSource;
let app: NestExpressApplication;
let farmId: string;
let ownerId: string;
let orgId: string;

const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const exists = async (schema: string, t: string) => !!(await one(`SELECT to_regclass($1) AS t`, [`${schema}.${t}`])).t;
const count = async (t: string) => (await one(`SELECT count(*)::int AS n FROM ${t}`)).n as number;
const refused = (sql: string, p: unknown[], re: RegExp) => expect(db.query(sql, p)).rejects.toThrow(re);

async function newParcours(level = 'global', code = `c_${randomUUID().slice(0, 8)}`) {
  const id = randomUUID();
  await db.query(`INSERT INTO parcours (id, code, level, organisation_id, subject_type, mode, title) VALUES ($1, $2, $3, $4, 'batch', 'nouveau', 'Parcours test')`, [
    id, code, level, level === 'org' ? orgId : null,
  ]);
  return id;
}
async function newVersion(parcoursId: string, version = '1.0.0', status = 'brouillon', content: object = { a: 1 }) {
  const id = randomUUID();
  await db.query(`INSERT INTO parcours_versions (id, parcours_id, version, status, content, author_id, editors) VALUES ($1, $2, $3, 'brouillon', $4, $5, ARRAY[$5]::uuid[])`, [
    id, parcoursId, version, JSON.stringify(content), ownerId,
  ]);
  const path: Record<string, string[]> = {
    brouillon: [], en_revision: ['en_revision'], valide: ['en_revision', 'valide'], publie: ['en_revision', 'valide', 'publie'], archive: ['en_revision', 'valide', 'publie', 'archive'],
  };
  for (const s of path[status]) {
    if (s === 'valide') await db.query(`UPDATE parcours_versions SET status = 'valide', content_hash = $2, attestation = '{"quality":"veterinaire"}' WHERE id = $1`, [id, HASH]);
    else if (s === 'publie') await db.query(`UPDATE parcours_versions SET status = 'publie', signature = 'sig', published_at = now() WHERE id = $1`, [id]);
    else await db.query(`UPDATE parcours_versions SET status = $2 WHERE id = $1`, [id, s]);
  }
  return id;
}
async function newEnrollment(vId: string, farm = farmId) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO parcours_enrollments (id, farm_id, subject_type, subject_id, version_id, stamp, start_date) VALUES ($1, $2, 'batch', $3, $4, 'global:x@1.0.0', '2026-12-01')`,
    [id, farm, randomUUID(), vId],
  );
  return id;
}
const adjust = (enr: string, farm = farmId) => {
  const id = randomUUID();
  return db.query(
    `INSERT INTO parcours_adjustments (id, farm_id, enrollment_id, type, payload, at, actor_id, outcome, version_hash) VALUES ($1, $2, $3, 'param', '{"k":1}', now(), $4, 'accepte', $5)`,
    [id, farm, enr, ownerId, HASH],
  ).then(() => id);
};

beforeAll(async () => {
  reloadConfig();
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  ds = createDataSource(TEST_DB);
  await ds.initialize();
  farmId = (await one(`SELECT id FROM farms ORDER BY created_at LIMIT 1`)).id;
  ownerId = (await one(`SELECT owner_id FROM farms WHERE id = $1`, [farmId])).owner_id;
  orgId = (await one(`SELECT id FROM organisations ORDER BY created_at LIMIT 1`)).id;
}, 180000);
afterAll(async () => {
  await ds?.destroy();
  await app?.close();
  await db?.end();
});

describe('contract', () => {
  it('the closed lists of the CHECKs equal the enums of docs/contracts/parcours.openapi.json', () => {
    const s = JSON.parse(readFileSync(resolve(__dirname, '../../../docs/contracts/parcours.openapi.json'), 'utf8')).components.schemas;
    expect(M.PARCOURS_VERSION_STATUSES).toEqual(s.ParcoursVersionView.properties.status.enum);
    expect(M.PARCOURS_ACTIONS).toEqual(s.TransitionRecord.properties.action.enum);
    expect(M.PARCOURS_MODES).toEqual(s.CreateParcoursDto.properties.mode.enum);
    expect(M.PARCOURS_LEVELS).toEqual(s.CreateParcoursDto.properties.level.enum);
    expect(M.PARCOURS_SUBJECT_TYPES).toEqual(s.EnrollmentView.properties.subject_type.enum);
    expect(M.ENROLLMENT_STATUSES).toEqual(s.EnrollmentView.properties.status.enum);
    expect(M.ENROLLMENT_CLOSE_REASONS).toEqual(s.EnrollmentView.properties.close_reason.oneOf[0].enum);
    expect(M.ENROLLMENT_CLOSE_REASONS).toEqual(s.TaskEntryDto.properties.reason.enum);
    expect(M.ADJUSTMENT_TYPES).toEqual(s.AdjustmentDto.properties.type.enum);
    expect(M.ADJUSTMENT_OUTCOMES).toEqual(s.AdjustmentView.properties.outcome.enum);
    expect(M.ATTESTATION_STATUSES).toEqual(s.ExpertAttestationView.properties.status.enum);
    expect(M.ATTESTATION_QUALITIES).toEqual(s.ExpertAttestationView.properties.quality.enum);
    expect(M.PARCOURS_UPGRADES).toEqual(s.ParcoursVersionView.properties.upgrade.enum);
    expect(M.OBSERVANCE_CLASSES).toEqual(s.OrgImpactCell.properties.observance_class.enum);
  });
  it('the 11 tables exist and every synchronised one carries the fields of 03 section 0.1', async () => {
    expect(M.PARCOURS_TABLES).toHaveLength(11);
    for (const t of M.PARCOURS_TABLES) expect(await exists('public', t)).toBe(true);
    for (const t of ['parcours_enrollments', 'parcours_adjustments', 'parcours_task_logs', 'farm_baselines']) {
      const cols = (await db.query(`SELECT column_name FROM information_schema.columns WHERE table_name = $1`, [t])).rows.map((r) => r.column_name);
      for (const c of ['id', 'created_at', 'updated_at', 'deleted_at', 'created_by', 'updated_by', 'sync_version', 'client_rev', 'last_device_id', 'farm_id']) expect(cols).toContain(c);
    }
  });
});

describe('SEC-PARC-13: immutability of a version, in the database', () => {
  it('a draft is editable and deletable', async () => {
    const v = await newVersion(await newParcours());
    await db.query(`UPDATE parcours_versions SET content = '{"b":2}' WHERE id = $1`, [v]);
    await db.query(`DELETE FROM parcours_versions WHERE id = $1`, [v]);
    expect(await count('parcours_versions WHERE id = \'' + v + "'")).toBe(0);
  });
  it.each(['en_revision', 'valide', 'publie', 'archive'])('a version %s refuses a change of content, identity and authors, and a deletion', async (status) => {
    const p = await newParcours();
    const v = await newVersion(p, '1.0.0', status);
    await refused(`UPDATE parcours_versions SET content = '{"x":9}' WHERE id = $1`, [v], /contenu .* immuable/);
    await refused(`UPDATE parcours_versions SET version = '9.9.9' WHERE id = $1`, [v], /identite et auteurs/);
    await refused(`UPDATE parcours_versions SET editors = '{}' WHERE id = $1`, [v], /identite et auteurs/);
    await refused(`UPDATE parcours_versions SET author_id = NULL WHERE id = $1`, [v], /identite et auteurs/);
    await refused(`DELETE FROM parcours_versions WHERE id = $1`, [v], /immuable/);
    expect((await one(`SELECT content FROM parcours_versions WHERE id = $1`, [v])).content).toEqual({ a: 1 });
  });
  it.each(['valide', 'publie', 'archive'])('a version %s refuses to change its hash, signature or attestation (write once)', async (status) => {
    const v = await newVersion(await newParcours(), '1.0.0', status);
    await refused(`UPDATE parcours_versions SET content_hash = $2 WHERE id = $1`, [v, HASH2], /empreinte, signature et attestation/);
    await refused(`UPDATE parcours_versions SET attestation = '{"quality":"zootechnicien"}' WHERE id = $1`, [v], /empreinte, signature et attestation/);
    await refused(`UPDATE parcours_versions SET content_hash = NULL WHERE id = $1`, [v], /empreinte, signature et attestation/);
    if (status !== 'valide') await refused(`UPDATE parcours_versions SET signature = 'autre' WHERE id = $1`, [v], /empreinte, signature et attestation/);
  });
  it('the fixed machine: only the legal transitions pass, archive keeps everything and goes back to publie (retour_arriere)', async () => {
    const p = await newParcours();
    const v = await newVersion(p, '1.0.0', 'brouillon');
    await refused(`UPDATE parcours_versions SET status = 'publie' WHERE id = $1`, [v], /transition brouillon -> publie/);
    await db.query(`UPDATE parcours_versions SET status = 'en_revision' WHERE id = $1`, [v]);
    await refused(`UPDATE parcours_versions SET status = 'publie' WHERE id = $1`, [v], /transition en_revision -> publie/);
    await db.query(`UPDATE parcours_versions SET status = 'brouillon' WHERE id = $1`, [v]); // refuser / renvoyer
    await db.query(`UPDATE parcours_versions SET content = '{"c":3}' WHERE id = $1`, [v]);
    const a = await newVersion(p, '1.1.0', 'archive');
    await db.query(`UPDATE parcours_versions SET status = 'publie', published_at = now() WHERE id = $1`, [a]);
    await db.query(`UPDATE parcours_versions SET suspended = true WHERE id = $1`, [a]);
    await refused(`UPDATE parcours_versions SET status = 'brouillon' WHERE id = $1`, [a], /transition publie -> brouillon/);
    await db.query(`UPDATE parcours_versions SET status = 'archive', archived_at = now() WHERE id = $1`, [a]);
    expect((await one(`SELECT content_hash, signature FROM parcours_versions WHERE id = $1`, [a])).content_hash).toBe(HASH);
  });
  it('one published version per journey, and a published version is signed and attested (CHECK)', async () => {
    const p = await newParcours();
    await newVersion(p, '1.0.0', 'publie');
    const v2 = await newVersion(p, '1.1.0', 'valide');
    await refused(`UPDATE parcours_versions SET status = 'publie', signature = 's', published_at = now() WHERE id = $1`, [v2], /one_published|unique/i);
    await refused(`UPDATE parcours_versions SET version = '1.0.0' WHERE id = $1`, [await newVersion(p, '1.2.0')], /unique|version|immuables|duplicate/i);
    const w = await newVersion(await newParcours(), '1.0.0', 'en_revision');
    await db.query(`UPDATE parcours_versions SET status = 'valide', content_hash = $2, attestation = '{}' WHERE id = $1`, [w, HASH]);
    await db.query(`UPDATE parcours_versions SET status = 'publie', signature = 's', published_at = now() WHERE id = $1`, [w]);
    const x = await newVersion(await newParcours(), '1.0.0', 'en_revision');
    await db.query(`UPDATE parcours_versions SET status = 'valide' WHERE id = $1`, [x]);
    await refused(`UPDATE parcours_versions SET status = 'publie', published_at = now() WHERE id = $1`, [x], /signed_chk/);
  });
  it('level and Structure: one code per level and Structure, global without organisation', async () => {
    const code = `u_${randomUUID().slice(0, 6)}`;
    await newParcours('global', code);
    await refused(`INSERT INTO parcours (id, code, level, subject_type, mode, title) VALUES ($1, $2, 'global', 'batch', 'nouveau', 'Doublon')`, [randomUUID(), code], /parcours_code_uq/);
    await newParcours('org', code);
    await refused(`INSERT INTO parcours (id, code, level, organisation_id, subject_type, mode, title) VALUES ($1, 'zz', 'global', $2, 'batch', 'nouveau', 'Titre')`, [randomUUID(), orgId], /parcours_level_org_chk/);
  });
});

describe('MP04 requests: renvoyer, erasing markers, logical deletion, attestation and switch columns', () => {
  const doc = (marks: boolean) => ({
    ...(marks ? { a_valider: true } : {}), tasks: [{ code: 'x', ...(marks ? { a_valider: true } : {}), title: 'T' }, { code: 'y', title: 'U' }],
  });
  it('R-MP04-01: renvoyer (valide -> brouillon) is allowed and clears hash, signature and attestation; publie stays closed', async () => {
    const v = await newVersion(await newParcours(), '1.0.0', 'valide');
    await db.query(`UPDATE parcours_versions SET status = 'brouillon' WHERE id = $1`, [v]);
    const r = await one(`SELECT status, content_hash, signature, attestation FROM parcours_versions WHERE id = $1`, [v]);
    expect(r).toEqual({ status: 'brouillon', content_hash: null, signature: null, attestation: null });
    await db.query(`UPDATE parcours_versions SET content = '{"edited":1}' WHERE id = $1`, [v]);
    const p = await newVersion(await newParcours(), '1.0.0', 'publie');
    await refused(`UPDATE parcours_versions SET status = 'brouillon' WHERE id = $1`, [p], /transition publie -> brouillon/);
  });
  it('R-MP04-02: en_revision -> valide may erase markers (all or some) and nothing else', async () => {
    const mk = async () => {
      const v = await newVersion(await newParcours(), '1.0.0', 'en_revision', doc(true));
      return v;
    };
    const validate = (id: string, content: object) =>
      db.query(`UPDATE parcours_versions SET status = 'valide', content = $2, content_hash = $3, attestation = '{}' WHERE id = $1`, [id, JSON.stringify(content), HASH]);
    const all = await mk();
    await validate(all, { tasks: [{ code: 'x', title: 'T' }, { code: 'y', title: 'U' }] });
    const some = await mk();
    await validate(some, { a_valider: true, tasks: [{ code: 'x', title: 'T' }, { code: 'y', title: 'U' }] });
    const edited = await mk();
    await refused(`UPDATE parcours_versions SET status = 'valide', content = $2, content_hash = $3, attestation = '{}' WHERE id = $1`,
      [edited, JSON.stringify({ tasks: [{ code: 'x', title: 'CHANGE' }, { code: 'y', title: 'U' }] }), HASH], /contenu .* immuable/);
    const added = await newVersion(await newParcours(), '1.0.0', 'en_revision', doc(false));
    await refused(`UPDATE parcours_versions SET status = 'valide', content = $2, content_hash = $3, attestation = '{}' WHERE id = $1`,
      [added, JSON.stringify(doc(true)), HASH], /contenu .* immuable/);
    // once validated the content is frozen, markers included
    await refused(`UPDATE parcours_versions SET content = '{}' WHERE id = $1`, [all], /contenu .* immuable/);
    expect((await one(`SELECT rf_parcours_count_markers($1::jsonb) AS n, rf_parcours_strip_markers($1::jsonb) AS s`, [JSON.stringify(doc(true))])).n).toBe(2);
  });
  it('M1: the signed envelope and the base stamp are written once at publication, then frozen; cleared on return to brouillon', async () => {
    const v = await newVersion(await newParcours('org'), '1.0.0', 'valide');
    await db.query(`UPDATE parcours_versions SET status = 'publie', signature = 's', published_at = now(), envelope = '{"code":"c","version":"1.0.0"}', base_stamp = 'global:x@2.0.0' WHERE id = $1`, [v]);
    await refused(`UPDATE parcours_versions SET envelope = '{"code":"c","version":"9.9.9"}' WHERE id = $1`, [v], /empreinte, signature et attestation/);
    await refused(`UPDATE parcours_versions SET base_stamp = 'global:x@3.0.0' WHERE id = $1`, [v], /empreinte, signature et attestation/);
    await refused(`UPDATE parcours_versions SET envelope = NULL WHERE id = $1`, [v], /empreinte, signature et attestation/);
    await db.query(`UPDATE parcours_versions SET status = 'archive', archived_at = now() WHERE id = $1`, [v]);
    expect((await one(`SELECT base_stamp FROM parcours_versions WHERE id = $1`, [v])).base_stamp).toBe('global:x@2.0.0');
    await refused(`UPDATE parcours_versions SET envelope = '[]' WHERE id = $1`, [await newVersion(await newParcours(), '1.0.0')], /envelope/);
    const w = await newVersion(await newParcours(), '1.0.0', 'valide');
    await db.query(`UPDATE parcours_versions SET envelope = '{"a":1}', base_stamp = 'b' WHERE id = $1`, [w]);
    await db.query(`UPDATE parcours_versions SET status = 'brouillon' WHERE id = $1`, [w]);
    expect(await one(`SELECT envelope, base_stamp FROM parcours_versions WHERE id = $1`, [w])).toEqual({ envelope: null, base_stamp: null });
  });
  it('R-MP04-03: attestation columns (display_consent, revoked_fraud, revoked_at, revoked_by) and the fraud CHECK', async () => {
    const ins = `INSERT INTO expert_attestations (id, user_id, quality, country, scope, proof_ref, verified_by, verified_at, expires_on, status, revoked_reason, revoked_fraud, revoked_at, revoked_by, display_consent)
      VALUES ($1, $2, 'veterinaire', 'CM', 'plateforme', 'r', $3, now(), '2028-12-10', $4, $5, $6, $7, $8, true)`;
    const admin = randomUUID();
    await refused(ins, [randomUUID(), ownerId, admin, 'active', null, true, null, null], /fraud_chk/);
    await db.query(ins, [randomUUID(), ownerId, admin, 'retiree', 'fraude', true, new Date(), admin]);
    const id = randomUUID();
    await db.query(ins, [id, ownerId, admin, 'active', null, false, null, null]);
    expect((await one(`SELECT display_consent, revoked_fraud FROM expert_attestations WHERE id = $1`, [id]))).toEqual({ display_consent: true, revoked_fraud: false });
  });
  it('R-MP04-04: logical deletion of a draft only, never undone, no way out of it, and not on a version that left brouillon', async () => {
    const d = await newVersion(await newParcours(), '1.0.0');
    await db.query(`UPDATE parcours_versions SET deleted_at = now() WHERE id = $1`, [d]);
    await refused(`UPDATE parcours_versions SET deleted_at = NULL WHERE id = $1`, [d], /supprime ne revient pas/);
    await refused(`UPDATE parcours_versions SET status = 'en_revision' WHERE id = $1`, [d], /supprime ne revient pas/);
    const r = await newVersion(await newParcours(), '1.0.0', 'en_revision');
    await refused(`UPDATE parcours_versions SET deleted_at = now() WHERE id = $1`, [r], /identite et auteurs/);
    await refused(`UPDATE parcours_versions SET status = 'en_revision', deleted_at = now() WHERE id = $1`, [await newVersion(await newParcours())], /deleted_chk/);
    expect((await one(`SELECT indexdef FROM pg_indexes WHERE indexname = 'parcours_versions_live_idx'`)).indexdef).toMatch(/WHERE \(deleted_at IS NULL\)/);
  });
  it('BE01: the enrollment keeps the version it was switched from, the date of the switch and the final indicators', async () => {
    const p = await newParcours();
    const v1 = await newVersion(p, '1.0.0', 'archive');
    const v2 = await newVersion(p, '1.1.0', 'publie');
    const enr = await newEnrollment(v2);
    await db.query(`UPDATE parcours_enrollments SET switched_from_version_id = $2, switched_from_org_version_id = $2, switched_at = now(), kpi_finals = '{"mortalite_bp": 420, "marge": null}' WHERE id = $1`, [enr, v1]);
    expect((await one(`SELECT switched_from_version_id AS a, kpi_finals AS k FROM parcours_enrollments WHERE id = $1`, [enr]))).toEqual({ a: v1, k: { mortalite_bp: 420, marge: null } });
    await refused(`UPDATE parcours_enrollments SET kpi_finals = '[]' WHERE id = $1`, [enr], /kpi_finals/);
    await refused(`UPDATE parcours_enrollments SET switched_from_version_id = $2 WHERE id = $1`, [enr, randomUUID()], /foreign key/);
  });
});

describe('SEC-PARC-29: journals in append-only', () => {
  it('an adjustment cannot be updated, deleted or truncated, even by the owner; a transition neither', async () => {
    const enr = await newEnrollment(await newVersion(await newParcours(), '1.0.0', 'publie'));
    const a = await adjust(enr);
    await refused(`UPDATE parcours_adjustments SET payload = '{}' WHERE id = $1`, [a], /ajout seul : UPDATE refuse/);
    await refused(`UPDATE parcours_adjustments SET deleted_at = now() WHERE id = $1`, [a], /ajout seul/);
    await refused(`DELETE FROM parcours_adjustments WHERE id = $1`, [a], /ajout seul : DELETE refuse/);
    await refused(`TRUNCATE parcours_adjustments CASCADE`, [], /ajout seul : TRUNCATE refuse/);
    expect(await count(`parcours_adjustments WHERE id = '${a}'`)).toBe(1);
    const p = await newParcours();
    const v = await newVersion(p);
    const t = randomUUID();
    await db.query(`INSERT INTO parcours_transitions (id, parcours_id, version_id, action, to_status, actor_id, content_hash_after) VALUES ($1, $2, $3, 'creer', 'brouillon', $4, $5)`, [t, p, v, ownerId, HASH]);
    await refused(`UPDATE parcours_transitions SET reason = 'x' WHERE id = $1`, [t], /ajout seul/);
    await refused(`DELETE FROM parcours_transitions WHERE id = $1`, [t], /ajout seul/);
  });
  it('the setting rf.parcours_purge alone does not open the DELETE of an active farm; the erasure function does it for a closed farm only', async () => {
    const enr = await newEnrollment(await newVersion(await newParcours(), '1.0.0', 'publie'));
    const a = await adjust(enr);
    await db.query('BEGIN');
    await db.query(`SELECT set_config('rf.parcours_purge', 'on', true)`);
    await expect(db.query(`DELETE FROM parcours_adjustments WHERE id = $1`, [a])).rejects.toThrow(/ajout seul/);
    await db.query('ROLLBACK');
    await expect(db.query(`SELECT rf_purge_parcours_adjustments($1)`, [farmId])).rejects.toThrow(/ajout seul/); // active farm: refused
    expect(await count(`parcours_adjustments WHERE id = '${a}'`)).toBe(1);
    const closed = randomUUID();
    await db.query(`INSERT INTO farms (id, owner_id, name) VALUES ($1, $2, 'Ferme fermee')`, [closed, ownerId]);
    const ce = await newEnrollment(await newVersion(await newParcours(), '1.0.0', 'publie'), closed);
    await adjust(ce, closed);
    await db.query(`UPDATE farms SET deleted_at = now() WHERE id = $1`, [closed]);
    expect(Number((await one(`SELECT rf_purge_parcours_adjustments($1) AS n`, [closed])).n)).toBe(1);
    expect(await count(`parcours_adjustments WHERE farm_id = '${closed}'`)).toBe(0);
  });
  it('a refused adjustment must carry its reason; the server date received_at is set by the database', async () => {
    const enr = await newEnrollment(await newVersion(await newParcours(), '1.0.0', 'publie'));
    await refused(`INSERT INTO parcours_adjustments (id, farm_id, enrollment_id, type, at, actor_id, outcome) VALUES ($1, $2, $3, 'param', now(), $4, 'refuse')`, [randomUUID(), farmId, enr, ownerId], /refused_reason_chk/);
    const a = await adjust(enr);
    expect((await one(`SELECT received_at IS NOT NULL AS ok FROM parcours_adjustments WHERE id = $1`, [a])).ok).toBe(true);
  });
});

describe('synchronisation, k-anonymity and constraints', () => {
  it('every synchronised table bumps sync_version at INSERT and (except the journal) at UPDATE', async () => {
    const enr = await newEnrollment(await newVersion(await newParcours(), '1.0.0', 'publie'));
    const s1 = Number((await one(`SELECT sync_version FROM parcours_enrollments WHERE id = $1`, [enr])).sync_version);
    await db.query(`UPDATE parcours_enrollments SET status = 'clos', closed_on = '2026-12-10', close_reason = 'lot_vendu' WHERE id = $1`, [enr]);
    const s2 = Number((await one(`SELECT sync_version FROM parcours_enrollments WHERE id = $1`, [enr])).sync_version);
    expect(s2).toBeGreaterThan(s1);
    const a = await adjust(enr);
    expect(Number((await one(`SELECT sync_version FROM parcours_adjustments WHERE id = $1`, [a])).sync_version)).toBeGreaterThan(s2);
    const b = randomUUID();
    await db.query(`INSERT INTO farm_baselines (id, farm_id, speculation, param_version) VALUES ($1, $2, 'volaille', 'p1')`, [b, farmId]);
    const b1 = Number((await one(`SELECT sync_version FROM farm_baselines WHERE id = $1`, [b])).sync_version);
    await db.query(`UPDATE farm_baselines SET period_months = 6 WHERE id = $1`, [b]);
    expect(Number((await one(`SELECT sync_version FROM farm_baselines WHERE id = $1`, [b])).sync_version)).toBeGreaterThan(b1);
  });
  it('closed enrollment needs a date; reminders accept the source parcours_task', async () => {
    const v = await newVersion(await newParcours(), '1.0.0', 'publie');
    const enr = await newEnrollment(v);
    await refused(`UPDATE parcours_enrollments SET status = 'clos' WHERE id = $1`, [enr], /closed_chk/);
    await db.query(`INSERT INTO reminders (id, farm_id, source_type, source_id, due_date) VALUES ($1, $2, 'parcours_task', $3, '2026-12-20')`, [randomUUID(), farmId, enr]);
  });
  it.each([
    ['impact', `INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, masked, farms) VALUES ($1, $2, '2026-S2', 'volaille', false, $3)`],
    ['execution', `INSERT INTO parcours_execution_stats (id, organisation_id, period, speculation, masked, farms) VALUES ($1, $2, '2026-S2', 'volaille', false, $3)`],
  ])('k >= 5 on the %s aggregate: 4 farms refused, 5 accepted, a masked row carries no value', async (_n, sql) => {
    await refused(sql, [randomUUID(), orgId, 4], /_k_chk/);
    await refused(sql, [randomUUID(), orgId, null], /_k_chk/);
    await db.query(sql.replace('volaille', `v_${randomUUID().slice(0, 6)}`), [randomUUID(), orgId, 5]);
  });
  it('a masked impact row with a value is refused; a masked empty row is accepted', async () => {
    await refused(`INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, masked, farms, on_time_bp) VALUES ($1, $2, '2026-S2', 'chien', true, 7, 5000)`, [randomUUID(), orgId], /_k_chk/);
    await db.query(`INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, masked) VALUES ($1, $2, '2026-S2', 'chien', true)`, [randomUUID(), orgId]);
  });
  it('an expert attestation cannot be verified by its beneficiary, and a platform one has no Structure', async () => {
    const ins = `INSERT INTO expert_attestations (id, user_id, quality, country, scope, organisation_id, proof_ref, verified_by, verified_at, expires_on) VALUES ($1, $2, 'veterinaire', 'CM', $3, $4, 'r', $5, now(), '2028-12-10')`;
    await refused(ins, [randomUUID(), ownerId, 'plateforme', null, ownerId], /other_verifier_chk/);
    await refused(ins, [randomUUID(), ownerId, 'plateforme', orgId, randomUUID()], /scope_chk/);
    await db.query(ins, [randomUUID(), ownerId, 'plateforme', null, randomUUID()]);
  });
});

describe('B4: parcours_task_logs, entries immutable by id, union only', () => {
  it('one row per (enrollment, day); an UPDATE can add entries but never replace or remove one; identity of the row is frozen', async () => {
    const enr = await newEnrollment(await newVersion(await newParcours(), '1.0.0', 'publie'));
    const row = randomUUID();
    const e1 = randomUUID();
    const e2 = randomUUID();
    const ins = `INSERT INTO parcours_task_logs (id, farm_id, enrollment_id, log_date, entries) VALUES ($1, $2, $3, '2026-12-10', $4)`;
    await db.query(ins, [row, farmId, enr, JSON.stringify({ [e1]: { key: 'vacc#1', state: 'fait' } })]);
    await refused(ins, [randomUUID(), farmId, enr, '{}'], /parcours_task_logs_day_uq/); // two phones, same day: ONE row (the service computes the same UUID v5)
    await refused(`UPDATE parcours_task_logs SET entries = '[]' WHERE id = $1`, [row], /ne se remplace ni ne se supprime|check/i);
    await db.query(`UPDATE parcours_task_logs SET entries = entries || $2::jsonb WHERE id = $1`, [row, JSON.stringify({ [e2]: { key: 'vacc#1', state: 'annule' } })]);
    expect(Object.keys((await one(`SELECT entries FROM parcours_task_logs WHERE id = $1`, [row])).entries)).toHaveLength(2);
    await refused(`UPDATE parcours_task_logs SET entries = entries - $2 WHERE id = $1`, [row, e1], /ne se remplace ni ne se supprime/);
    await refused(`UPDATE parcours_task_logs SET entries = jsonb_set(entries, ARRAY[$2], '{"key":"vacc#1","state":"annule"}') WHERE id = $1`, [row, e1], /ne se remplace ni ne se supprime/);
    await refused(`UPDATE parcours_task_logs SET entries = '{}' WHERE id = $1`, [row], /ne se remplace ni ne se supprime/);
    await refused(`UPDATE parcours_task_logs SET log_date = '2026-12-11' WHERE id = $1`, [row], /immuables/);
    const s1 = Number((await one(`SELECT sync_version FROM parcours_task_logs WHERE id = $1`, [row])).sync_version);
    await db.query(`UPDATE parcours_task_logs SET entries = entries WHERE id = $1`, [row]);
    expect(Number((await one(`SELECT sync_version FROM parcours_task_logs WHERE id = $1`, [row])).sync_version)).toBeGreaterThan(s1);
  });
});

describe('rights of the application role', () => {
  itTwoRoles('no DELETE or TRUNCATE on the journals, DELETE of a version only through the trigger, EXECUTE of the erasure function', async () => {
    const role = process.env.DB_APP_ROLE as string;
    for (const t of ['parcours_adjustments', 'parcours_transitions']) {
      expect((await one(`SELECT has_table_privilege($1, $2, 'DELETE') AS ok`, [role, t])).ok).toBe(false);
      expect((await one(`SELECT has_table_privilege($1, $2, 'TRUNCATE') AS ok`, [role, t])).ok).toBe(false);
      expect((await one(`SELECT has_table_privilege($1, $2, 'INSERT') AS ok`, [role, t])).ok).toBe(true);
    }
    expect((await one(`SELECT has_function_privilege($1, 'rf_purge_parcours_adjustments(uuid)', 'EXECUTE') AS ok`, [role])).ok).toBe(true);
    const app = new Client({ connectionString: appUrl(TEST_DB) });
    await app.connect();
    try {
      const v = await newVersion(await newParcours(), '1.0.0', 'publie');
      await expect(app.query(`UPDATE parcours_versions SET content = '{"hack":1}' WHERE id = $1`, [v])).rejects.toThrow(/immuable/);
      await expect(app.query(`ALTER TABLE parcours_versions DISABLE TRIGGER parcours_versions_guard`)).rejects.toThrow(/must be owner|permission/);
    } finally {
      await app.end();
    }
  });
});

describe('up, down, up on a copy of the seed (rows kept)', () => {
  it('the down moves the tables to rf_backup_parcours (nothing lost, outside keys and guards removed), the up takes them back', async () => {
    const p = await newParcours();
    const v = await newVersion(p, '1.0.0', 'publie');
    const enr = await newEnrollment(v);
    const adj = await adjust(enr);
    const before: Record<string, number> = {};
    for (const t of SEED_TABLES) before[t] = await count(t);
    expect(before.farms).toBeGreaterThan(0);
    const parcoursRows = await count('parcours');
    const versionRows = await count('parcours_versions');
    const adjRows = await count('parcours_adjustments');

    await ds.undoLastMigration({ transaction: 'each' });
    const last = (await ds.query(`SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 1`))[0].name;
    expect(last).toBe('RetentionIndexes1761500000033');
    for (const t of M.PARCOURS_TABLES) {
      expect(await exists('public', t)).toBe(false);
      expect(await exists(M.PARCOURS_BACKUP_SCHEMA, t)).toBe(true);
    }
    for (const t of SEED_TABLES) expect(await count(t)).toBe(before[t]);
    expect((await one(`SELECT count(*)::int AS n FROM pg_proc WHERE proname IN ('rf_parcours_version_guard', 'rf_parcours_journal_guard', 'rf_purge_parcours_adjustments', 'rf_parcours_task_log_guard', 'rf_parcours_strip_markers', 'rf_parcours_count_markers')`)).n).toBe(0);
    // nothing in the backup blocks a farm: no foreign key from the backup to public.farms / organisations
    expect((await one(`SELECT count(*)::int AS n FROM pg_constraint c JOIN pg_class t ON t.oid = c.conrelid JOIN pg_namespace n ON n.oid = t.relnamespace
      WHERE n.nspname = $1 AND c.contype = 'f' AND c.confrelid::regclass::text IN ('farms', 'organisations')`, [M.PARCOURS_BACKUP_SCHEMA])).n).toBe(0);
    expect(await count(`${M.PARCOURS_BACKUP_SCHEMA}.parcours_adjustments`)).toBe(adjRows);

    const redone = await ds.runMigrations({ transaction: 'each' });
    expect(redone.map((m: { name: string }) => m.name)).toEqual(['Parcours1761500000034']);
    for (const t of M.PARCOURS_TABLES) expect(await exists('public', t)).toBe(true);
    expect((await one(`SELECT count(*)::int AS n FROM pg_namespace WHERE nspname = $1`, [M.PARCOURS_BACKUP_SCHEMA])).n).toBe(0);
    expect(await count('parcours')).toBe(parcoursRows);
    expect(await count('parcours_versions')).toBe(versionRows);
    expect((await one(`SELECT enrollment_id FROM parcours_adjustments WHERE id = $1`, [adj])).enrollment_id).toBe(enr);
    for (const t of SEED_TABLES) expect(await count(t)).toBe(before[t]);
    // guards are back after the up
    await refused(`UPDATE parcours_versions SET content = '{"x":1}' WHERE id = $1`, [v], /immuable/);
    await refused(`DELETE FROM parcours_adjustments WHERE id = $1`, [adj], /ajout seul/);
    // second cycle: a stale copy is replaced, a farm can still be written
    await ds.undoLastMigration({ transaction: 'each' });
    await ds.runMigrations({ transaction: 'each' });
    expect(await count('parcours_adjustments')).toBeGreaterThanOrEqual(1);
  });
});

describe('EXPLAIN of the pull and report queries', () => {
  const N_FARMS = 40;
  const farms: string[] = [];
  const plans: Record<string, string> = {};
  const explain = async (name: string, sql: string, params: unknown[]) => {
    const rows = (await db.query(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF) ${sql}`, params)).rows.map((r) => r['QUERY PLAN']);
    plans[name] = rows.join('\n');
    // eslint-disable-next-line no-console
    console.log(`EXPLAIN ${name}\n${plans[name]}`);
    return plans[name];
  };

  beforeAll(async () => {
    const v = await newVersion(await newParcours(), '1.0.0', 'publie');
    for (let i = 0; i < N_FARMS; i++) {
      const id = randomUUID();
      farms.push(id);
      await db.query(`INSERT INTO farms (id, owner_id, name) VALUES ($1, $2, $3)`, [id, ownerId, `Ferme parcours ${i}`]);
    }
    // 40 farms x 750 enrollments = 30 000 rows; 4 adjustments for every 5th one; a few thousand task-less rows are enough for the planner
    await db.query(
      `INSERT INTO parcours_enrollments (id, farm_id, subject_type, subject_id, version_id, stamp, start_date, status, closed_on, close_reason)
       SELECT gen_random_uuid(), f, 'batch', gen_random_uuid(), $2, 'global:x@1.0.0', date '2026-01-01' + (g % 300),
              CASE WHEN g % 4 = 0 THEN 'clos' ELSE 'en_cours' END, CASE WHEN g % 4 = 0 THEN date '2026-12-01' END, CASE WHEN g % 4 = 0 THEN 'lot_vendu' END
         FROM unnest($1::uuid[]) f, generate_series(1, 750) g`,
      [farms, v],
    );
    await db.query(
      `INSERT INTO parcours_adjustments (id, farm_id, enrollment_id, type, payload, at, actor_id, outcome)
       SELECT gen_random_uuid(), e.farm_id, e.id, 'param', '{}', now() - (g || ' hours')::interval, $2, 'accepte'
         FROM (SELECT id, farm_id FROM parcours_enrollments WHERE farm_id = ANY($1::uuid[]) AND start_date < '2026-03-01') e, generate_series(1, 4) g`,
      [farms, ownerId],
    );
    for (let i = 0; i < 300; i++) {
      await db.query(`INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, parcours, masked) VALUES ($1, $2, $3, $4, $5, true)`, [
        randomUUID(), orgId, i % 2 ? '2026-S1' : '2026-S2', `s${i % 7}`, `p${i}`,
      ]);
    }
    await db.query(`ANALYZE parcours_enrollments; ANALYZE parcours_adjustments; ANALYZE parcours_impact_snapshots`);
  }, 120000);

  it('pull (sync): farms of the user, after the cursor, capped, ordered by sync_version: uses (farm_id, sync_version) (top-N sort of the page, as the other synchronised tables)', async () => {
    const cursor = Number((await one(`SELECT min(sync_version) AS m FROM parcours_enrollments`)).m);
    const plan = await explain(
      'pull enrollments',
      `SELECT t.* FROM parcours_enrollments t WHERE t.farm_id = ANY($1) AND t.sync_version > $2 AND t.sync_version <= $4 ORDER BY t.sync_version LIMIT $3`,
      [farms.slice(0, 3), cursor, 200, cursor + 100000000],
    );
    expect(plan).toMatch(/parcours_enrollments_farm_sync_idx/);
    const adj = await explain(
      'pull adjustments',
      `SELECT t.* FROM parcours_adjustments t WHERE t.farm_id = ANY($1) AND t.sync_version > $2 AND t.sync_version <= $4 ORDER BY t.sync_version LIMIT $3`,
      [farms.slice(0, 3), cursor, 200, cursor + 100000000],
    );
    expect(adj).toMatch(/parcours_adjustments_farm_sync_idx/);
  });
  it('report: active plans of a farm, enrollments of a subject, journal of an enrollment in replay order, org snapshots', async () => {
    const sub = await one(`SELECT subject_type, subject_id, id FROM parcours_enrollments WHERE farm_id = $1 LIMIT 1 OFFSET 10`, [farms[0]]);
    expect(await explain('active plans of a farm', `SELECT * FROM parcours_enrollments WHERE farm_id = $1 AND status = 'en_cours' AND deleted_at IS NULL`, [farms[0]])).toMatch(
      /parcours_enrollments_farm_status_idx|parcours_enrollments_farm_sync_idx/,
    );
    expect(await explain('enrollments of a subject', `SELECT * FROM parcours_enrollments WHERE subject_type = $1 AND subject_id = $2 AND deleted_at IS NULL`, [sub.subject_type, sub.subject_id])).toMatch(
      /parcours_enrollments_subject_idx/,
    );
    const withAdj = await one(`SELECT enrollment_id FROM parcours_adjustments LIMIT 1`);
    const replay = await explain('replay of the journal', `SELECT * FROM parcours_adjustments WHERE enrollment_id = $1 ORDER BY at, id`, [withAdj.enrollment_id]);
    expect(replay).toMatch(/parcours_adjustments_enrollment_idx/);
    // a handful of rows: the planner may sort them after a bitmap scan; the index (enrollment_id, at, id) must still deliver the order itself
    await db.query('BEGIN');
    await db.query('SET LOCAL enable_bitmapscan = off');
    const ordered = await explain('replay of the journal (index order, bitmap off)', `SELECT * FROM parcours_adjustments WHERE enrollment_id = $1 ORDER BY at, id`, [withAdj.enrollment_id]);
    await db.query('ROLLBACK');
    expect(ordered).toMatch(/Index Scan using parcours_adjustments_enrollment_idx/);
    expect(ordered).not.toMatch(/Sort/);
    expect(await explain('org report (snapshots)', `SELECT * FROM parcours_impact_snapshots WHERE organisation_id = $1 AND period = '2026-S2' AND speculation = 's3'`, [orgId])).toMatch(
      /parcours_impact_snapshots_key_uq/,
    );
    expect(await explain('enrollments of a version', `SELECT count(*) FROM parcours_enrollments WHERE version_id = $1`, [(await one(`SELECT version_id FROM parcours_enrollments LIMIT 1`)).version_id])).toBeDefined();
  });
});
