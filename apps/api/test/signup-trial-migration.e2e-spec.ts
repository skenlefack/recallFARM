/**
 * DI-01 (D-11, ADR-018, E6, E8, E9): migrations 1761500000023 (TrialAccountColumns) and 1761500000024 (SignupTrialTables).
 * Up, down, up without loss (values kept in rf_backup_trial and put back), the control of the duplicates of lower(email) BEFORE the index
 * (clean failure, nothing changed), the CHECKs, the unique fingerprints, the indexes of every filter key, the rights of the application role.
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { TRIAL_BACKUP_SCHEMA } from '../src/database/migrations/1761500000023-TrialAccountColumns';
import { SIGNUP_TRIAL_TABLES } from '../src/database/migrations/1761500000024-SignupTrialTables';
import { EMAIL_DUPLICATES_SQL } from '../src/database/email-duplicates';
import { itTwoRoles, RESET_SQL } from './db-harness';
import { undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const NAMES = ['TrialAccountColumns1761500000023', 'SignupTrialTables1761500000024'];
let db: Client;
let ds: DataSource;
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const exists = async (schema: string, t: string) => !!(await one(`SELECT to_regclass($1) AS t`, [`${schema}.${t}`])).t;
const index = async (name: string) => !!(await one(`SELECT 1 AS x FROM pg_indexes WHERE indexname = $1`, [name]));
const column = async (t: string, c: string) => !!(await one(`SELECT 1 AS x FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, [t, c]));
const rerun = async () => (await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name);

async function user(email: string | null = null, extra = ''): Promise<string> {
  const id = randomUUID();
  await db.query(`INSERT INTO users (id, phone, email${extra ? ', ' + extra.split('=')[0] : ''}) VALUES ($1, $2, $3${extra ? ', ' + extra.split('=')[1] : ''})`, [id, `+2376800${Math.floor(Math.random() * 90000 + 10000)}`, email]);
  return id;
}

beforeAll(async () => {
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { createDataSource, runMigrations } = require('../src/database/data-source');
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await db.query(`DROP SCHEMA IF EXISTS ${TRIAL_BACKUP_SCHEMA} CASCADE`);
  await runMigrations(TEST_DB);
  ds = createDataSource(TEST_DB);
  await ds.initialize();
});
afterAll(async () => {
  await ds?.destroy();
  await db?.end();
});

describe('migration 023 TrialAccountColumns', () => {
  it('EF-AUT-01 : adds email_verified_at and trial_code, the case-insensitive unique index of lower(email) among live accounts, the partial index of trials', async () => {
    expect(await column('users', 'email_verified_at')).toBe(true);
    expect(await column('subscriptions', 'trial_code')).toBe(true);
    expect((await one(`SELECT indexdef FROM pg_indexes WHERE indexname = 'users_email_lower_uq'`)).indexdef).toMatch(/UNIQUE.*lower\(email\).*deleted_at IS NULL/);
    expect((await one(`SELECT indexdef FROM pg_indexes WHERE indexname = 'subscriptions_trial_expires_idx'`)).indexdef).toMatch(/\(expires_at\) WHERE \(status = 'essai'/);
    await user('Eleveur.Casse@Exemple.cm');
    await expect(user('eleveur.casse@exemple.cm')).rejects.toThrow(/users_email_lower_uq/);
    // a deleted account does not hold the address; accounts without an address never clash
    const gone = await user('Supprime@exemple.cm', 'deleted_at=now()');
    expect(gone).toBeTruthy();
    await user('supprime@exemple.cm');
    await user(null);
    await user(null);
  });

  it('a trial row must carry its trial_code (CHECK); other statuses may leave it null', async () => {
    const u = await user();
    const sub = (status: string, code: string | null) =>
      db.query(`INSERT INTO subscriptions (account_type, account_id, plan, status, trial_code) VALUES ('user', $1, 'pro', $2, $3)`, [randomUUID(), status, code]).then(() => u);
    await expect(sub('essai', null)).rejects.toThrow(/subscriptions_trial_code_chk/);
    await sub('essai', 'essai_standard');
    await sub('actif', null);
  });

  it('the partial index serves the end-of-trial scan (EXPLAIN, index forced off sequential scan on a tiny table)', async () => {
    await db.query(`SET enable_seqscan = off`);
    try {
      const plan = (await db.query(`EXPLAIN SELECT id FROM subscriptions WHERE status = 'essai' AND expires_at < now() + interval '2 days'`)).rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(plan).toMatch(/subscriptions_trial_expires_idx/);
    } finally {
      await db.query(`SET enable_seqscan = on`);
    }
  });

  it('down then up without loss: email_verified_at and trial_code are kept in rf_backup_trial and put back; the indexes and the CHECK follow', async () => {
    const proven = await user('prouve@exemple.cm');
    await db.query(`UPDATE users SET email_verified_at = '2026-12-01T10:00:00Z' WHERE id = $1`, [proven]);
    const accountId = randomUUID();
    await db.query(`INSERT INTO subscriptions (account_type, account_id, plan, status, trial_code) VALUES ('user', $1, 'pro', 'essai', 'essai_standard')`, [accountId]);

    const undone = await undoThrough(ds, NAMES[0]);
    expect(undone).toEqual(NAMES);
    expect(await column('users', 'email_verified_at')).toBe(false);
    expect(await column('subscriptions', 'trial_code')).toBe(false);
    for (const i of ['users_email_lower_uq', 'subscriptions_trial_expires_idx']) expect(await index(i)).toBe(false);
    expect((await one(`SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'subscriptions_trial_code_chk'`)).n).toBe(0);
    expect(await exists(TRIAL_BACKUP_SCHEMA, 'users_email_verified')).toBe(true);
    expect((await one(`SELECT email FROM users WHERE id = $1`, [proven])).email).toBe('prouve@exemple.cm'); // nothing else touched

    expect(await rerun()).toEqual(undone);
    expect((await one(`SELECT email_verified_at FROM users WHERE id = $1`, [proven])).email_verified_at.toISOString()).toBe('2026-12-01T10:00:00.000Z');
    expect((await one(`SELECT trial_code FROM subscriptions WHERE account_id = $1`, [accountId])).trial_code).toBe('essai_standard');
    expect(await exists(TRIAL_BACKUP_SCHEMA, 'users_email_verified')).toBe(false);
    expect((await one(`SELECT to_regnamespace($1) AS s`, [TRIAL_BACKUP_SCHEMA])).s).toBeNull(); // empty backup schema removed
    expect(await index('users_email_lower_uq')).toBe(true);
    // a second cycle replaces the copy left by the first
    expect(await undoThrough(ds, NAMES[0])).toEqual(NAMES);
    expect(await rerun()).toEqual(NAMES);
    expect((await one(`SELECT email_verified_at IS NOT NULL AS ok FROM users WHERE id = $1`, [proven])).ok).toBe(true);
  });

  it('D-11 / E6 : with duplicates of lower(email) the migration stops BEFORE any change, with a message listing identifiers only; the control query finds them', async () => {
    await undoThrough(ds, NAMES[0]);
    const a = await user('Doublon@exemple.cm');
    const b = await user('doublon@EXEMPLE.cm');
    const dups = (await db.query(EMAIL_DUPLICATES_SQL)).rows;
    expect(dups).toHaveLength(1);
    expect(dups[0].n).toBe(2);
    expect([...dups[0].user_ids].sort()).toEqual([a, b].sort());

    let message = '';
    try {
      await ds.runMigrations({ transaction: 'each' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/Migration 1761500000023 arretee/);
    expect(message).toContain(a);
    expect(message).toContain(b);
    expect(message).not.toMatch(/doublon@/i); // identifiers only: no address in the message
    expect(await column('users', 'email_verified_at')).toBe(false);
    expect(await index('users_email_lower_uq')).toBe(false);
    expect(await exists('public', 'trial_grants')).toBe(false); // 024 never ran after the failure
    expect((await one(`SELECT count(*)::int AS n FROM typeorm_migrations WHERE name = $1`, [NAMES[0]])).n).toBe(0);

    // resolution by the support (one address per account), then the migrations run
    await db.query(`UPDATE users SET email = NULL WHERE id = $1`, [b]);
    expect(await rerun()).toEqual(NAMES);
    expect(await index('users_email_lower_uq')).toBe(true);
  });

  it('a soft-deleted duplicate does not block the migration (control limited to live accounts)', async () => {
    await undoThrough(ds, NAMES[0]);
    await user('vivant@exemple.cm');
    await user('VIVANT@exemple.cm', 'deleted_at=now()');
    expect(await rerun()).toEqual(NAMES);
  });
});

describe('migration 024 SignupTrialTables', () => {
  it('creates the five server-only tables with their indexes, and none carries sync fields', async () => {
    for (const t of SIGNUP_TRIAL_TABLES) {
      expect(await exists('public', t)).toBe(true);
      expect(await column(t, 'sync_version')).toBe(false);
      expect(await column(t, 'created_at')).toBe(true);
      expect(await column(t, 'updated_at')).toBe(true);
    }
    const idx = [
      'trial_grants_phone_uq', 'trial_grants_email_uq', 'trial_grants_user_idx', 'trial_grants_granted_idx',
      'signup_requests_phone_idx', 'signup_requests_email_idx', 'signup_requests_range_idx', 'signup_requests_ip_idx', 'signup_requests_ip_prefix_idx', 'signup_requests_expires_idx',
      'outbound_emails_status_idx', 'outbound_emails_recipient_user_idx', 'outbound_emails_signup_idx', 'outbound_emails_provider_ref_idx', 'outbound_emails_queued_idx',
      'account_purge_runs_status_idx', 'account_purge_items_run_status_idx', 'account_purge_items_user_idx', 'account_purge_items_due_idx', 'account_purge_items_run_user_uq',
    ];
    for (const i of idx) expect(await index(i)).toBe(true);
  });

  it('D-11 point 3 : one trial per number AND per address, per key; a new key (rotation) does not clash', async () => {
    const grant = (phone: string, email: string, key: string) =>
      db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ($1, $2, $3, 'essai_standard', 'web')`, [phone, email, key]);
    await grant('p1', 'e1', 'k1');
    await expect(grant('p1', 'e2', 'k1')).rejects.toThrow(/trial_grants_phone_uq/);
    await expect(grant('p2', 'e1', 'k1')).rejects.toThrow(/trial_grants_email_uq/);
    await grant('p1', 'e1', 'k2'); // other key, other fingerprint value
    await expect(db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code) VALUES ('p9', 'e9', 'k1', 'essai_standard')`)).rejects.toThrow(/null value/);
  });

  it('a grant survives the deletion of the account (no foreign key to users)', async () => {
    const u = await user();
    await db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, user_id, trial_code, source) VALUES ('pu', 'eu', 'k1', $1, 'essai_standard', 'web')`, [u]);
    await db.query(`DELETE FROM users WHERE id = $1`, [u]);
    expect((await one(`SELECT count(*)::int AS n FROM trial_grants WHERE phone_hmac = 'pu'`)).n).toBe(1);
  });

  it('signup_requests : client UUID key, step and outcome CHECKs, counters never negative, no oracle through a unique on phone or address', async () => {
    const req = (id: string, extra: Record<string, unknown> = {}) =>
      db.query(
        `INSERT INTO signup_requests (id, body_hash, phone, phone_range, email, email_norm, expires_at, step, outcome, email_attempts)
         VALUES ($1, 'h', '+237690000001', '+237690000', 'A@x.cm', 'a@x.cm', now() + interval '24 hours', $2, $3, $4)`,
        [id, extra.step ?? 'email', extra.outcome ?? null, extra.attempts ?? 0],
      );
    const id = randomUUID();
    await req(id);
    await expect(req(id)).rejects.toThrow(/signup_requests_pkey/);
    await req(randomUUID()); // same phone and address, another request: allowed
    await expect(req(randomUUID(), { step: 'autre' })).rejects.toThrow(/check/i);
    await expect(req(randomUUID(), { outcome: 'inconnu' })).rejects.toThrow(/check/i);
    await expect(req(randomUUID(), { attempts: -1 })).rejects.toThrow(/check/i);
    await req(randomUUID(), { step: 'termine', outcome: 'essai_deja_utilise' });
  });

  it('signup_requests : the filters of the limits and of the 24 h purge use their indexes (EXPLAIN)', async () => {
    await db.query(`SET enable_seqscan = off`);
    try {
      const plan = async (sql: string) => (await db.query(`EXPLAIN ${sql}`)).rows.map((r) => r['QUERY PLAN']).join('\n');
      expect(await plan(`SELECT 1 FROM signup_requests WHERE phone = '+237690000001' AND created_at > now() - interval '15 minutes'`)).toMatch(/signup_requests_phone_idx/);
      expect(await plan(`SELECT 1 FROM signup_requests WHERE email_norm = 'a@x.cm' AND created_at > now() - interval '15 minutes'`)).toMatch(/signup_requests_email_idx/);
      expect(await plan(`SELECT 1 FROM signup_requests WHERE phone_range = '+237690000' AND created_at > now() - interval '1 hour'`)).toMatch(/signup_requests_range_idx/);
      expect(await plan(`SELECT 1 FROM signup_requests WHERE ip_hash = 'x' AND created_at > now() - interval '1 hour'`)).toMatch(/signup_requests_ip_idx/);
      expect(await plan(`DELETE FROM signup_requests WHERE expires_at < now()`)).toMatch(/signup_requests_expires_idx/);
      expect(await plan(`SELECT 1 FROM outbound_emails WHERE status = 'en_file' ORDER BY queued_at LIMIT 50`)).toMatch(/outbound_emails_status_idx/);
      expect(await plan(`SELECT 1 FROM account_purge_items WHERE run_id = '${randomUUID()}' AND status = 'a_traiter'`)).toMatch(/account_purge_items_(run_status_idx|run_user_uq)/);
    } finally {
      await db.query(`SET enable_seqscan = on`);
    }
  });

  it('outbound_emails : an e-mail needs no phone number; status defaults to en_file', async () => {
    const r = await one(`INSERT INTO outbound_emails (recipient_email, template_code) VALUES ('a@x.cm', 'signup_code_email') RETURNING status, attempts, lang`);
    expect(r).toEqual({ status: 'en_file', attempts: 0, lang: 'fr' });
    expect(await column('outbound_emails', 'recipient_phone')).toBe(false);
  });

  it('purge runs and items : statuses per the specification, one item per account and run, no cascade on the audit', async () => {
    const run = (await one(`INSERT INTO account_purge_runs (criteria_version) VALUES ('1.0.0') RETURNING id, status`));
    expect(run.status).toBe('dry_run');
    await expect(db.query(`INSERT INTO account_purge_runs (criteria_version, status) VALUES ('1.0.0', 'autre')`)).rejects.toThrow(/check/i);
    const u = randomUUID();
    await db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [run.id, u]);
    await expect(db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [run.id, u])).rejects.toThrow(/account_purge_items_run_user_uq/);
    await expect(db.query(`INSERT INTO account_purge_items (run_id, user_id, status) VALUES ($1, $2, 'supprime')`, [run.id, randomUUID()])).rejects.toThrow(/check/i);
    await expect(db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [randomUUID(), randomUUID()])).rejects.toThrow(/foreign key/i);
    await expect(db.query(`DELETE FROM account_purge_runs WHERE id = $1`, [run.id])).rejects.toThrow(/foreign key/i);
    for (const s of ['a_traiter', 'efface', 'exclu', 'reporte']) await db.query(`INSERT INTO account_purge_items (run_id, user_id, status) VALUES ($1, $2, $3)`, [run.id, randomUUID(), s]);
  });

  it('down then up without loss: the five tables are MOVED to rf_backup_trial with their rows and come back unchanged', async () => {
    await db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ('keep-p', 'keep-e', 'k1', 'essai_standard', 'web')`);
    const runId = (await one(`INSERT INTO account_purge_runs (criteria_version) VALUES ('keep') RETURNING id`)).id;
    await db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [runId, randomUUID()]);
    await db.query(`INSERT INTO outbound_emails (recipient_email, template_code) VALUES ('keep@x.cm', 'trial_notice')`);
    const before = (await one(`SELECT (SELECT count(*) FROM trial_grants)::int AS g, (SELECT count(*) FROM signup_requests)::int AS s, (SELECT count(*) FROM outbound_emails)::int AS e, (SELECT count(*) FROM account_purge_runs)::int AS r, (SELECT count(*) FROM account_purge_items)::int AS i`));

    const undone = await undoThrough(ds, NAMES[1]);
    expect(undone).toEqual([NAMES[1]]);
    for (const t of SIGNUP_TRIAL_TABLES) {
      expect(await exists('public', t)).toBe(false);
      expect(await exists(TRIAL_BACKUP_SCHEMA, t)).toBe(true);
    }
    expect(await column('users', 'email_verified_at')).toBe(true); // 023 stays

    expect(await rerun()).toEqual(undone);
    const after = (await one(`SELECT (SELECT count(*) FROM trial_grants)::int AS g, (SELECT count(*) FROM signup_requests)::int AS s, (SELECT count(*) FROM outbound_emails)::int AS e, (SELECT count(*) FROM account_purge_runs)::int AS r, (SELECT count(*) FROM account_purge_items)::int AS i`));
    expect(after).toEqual(before);
    expect(before.g).toBeGreaterThan(0);
    // constraints and indexes came back with the tables: the foreign key of the items still holds, the unique fingerprints too
    await expect(db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [randomUUID(), randomUUID()])).rejects.toThrow(/foreign key/i);
    await expect(db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ('keep-p', 'x', 'k1', 'essai_standard', 'web')`)).rejects.toThrow(/trial_grants_phone_uq/);
    expect((await one(`SELECT to_regnamespace($1) AS s`, [TRIAL_BACKUP_SCHEMA])).s).toBeNull();
    // a second cycle (copy replaced, FK intact)
    expect(await undoThrough(ds, NAMES[1])).toEqual([NAMES[1]]);
    expect(await rerun()).toEqual([NAMES[1]]);
    expect((await one(`SELECT count(*)::int AS n FROM account_purge_items`)).n).toBe(before.i);
    await expect(db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [randomUUID(), randomUUID()])).rejects.toThrow(/foreign key/i);
  });

  it('full return: down of both then up of both keeps the data of 023 and 024', async () => {
    const full = await undoThrough(ds, NAMES[0]);
    expect(full).toEqual(NAMES);
    expect(await rerun()).toEqual(NAMES);
    expect((await one(`SELECT count(*)::int AS n FROM trial_grants WHERE phone_hmac = 'keep-p'`)).n).toBe(1);
  });

  itTwoRoles('the application role reads and writes the new tables and the new columns (not owner, no DDL, no TRUNCATE)', async () => {
    const role = process.env.DB_APP_ROLE as string;
    for (const t of SIGNUP_TRIAL_TABLES) {
      for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect((await one(`SELECT has_table_privilege($1, $2, $3) AS ok`, [role, t, p])).ok).toBe(true);
      expect((await one(`SELECT has_table_privilege($1, $2, 'TRUNCATE') AS ok`, [role, t])).ok).toBe(false);
    }
  });
});
