/**
 * DI-01 (D-11, ADR-018, E6, E8, E9): migrations 1761500000026 (TrialAccountColumns) and 1761500000027 (SignupTrialTables).
 * Up, down, up without loss (values kept in rf_backup_trial and put back), the control of the duplicates of lower(email) BEFORE the index
 * (clean failure, nothing changed), the CHECKs, the unique fingerprints, the indexes of every filter key, the rights of the application role.
 */
import { createHash, randomUUID } from 'crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { EMAIL_PROOF_FUNCTION, EMAIL_PROOF_TRIGGER, TRIAL_BACKUP_SCHEMA } from '../src/database/migrations/1761500000026-TrialAccountColumns';
import { EMAIL_STATUSES, PURGE_ITEM_REASON_CHECK, PURGE_ITEM_REASONS, SIGNUP_TRIAL_TABLES } from '../src/database/migrations/1761500000027-SignupTrialTables';
import { EMAIL_DUPLICATES_SQL } from '../src/database/email-duplicates';
import { itTwoRoles, RESET_SQL } from './db-harness';
import { executedMigrations, undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const NAMES = ['TrialAccountColumns1761500000026', 'SignupTrialTables1761500000027'];
let db: Client;
let ds: DataSource;
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const exists = async (schema: string, t: string) => !!(await one(`SELECT to_regclass($1) AS t`, [`${schema}.${t}`])).t;
const index = async (name: string) => !!(await one(`SELECT 1 AS x FROM pg_indexes WHERE indexname = $1`, [name]));
const column = async (t: string, c: string) => !!(await one(`SELECT 1 AS x FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, [t, c]));
/** SQLSTATE (and constraint) of a failing statement: the server speaks French, a message is never asserted (23502 not null, 23503 foreign key, 23505 unique, 23514 check). */
const fail = async (p: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> => {
  try {
    await p;
    return null;
  } catch (e) {
    const err = e as { code?: string; constraint?: string };
    return { code: err.code, constraint: err.constraint };
  }
};
/** Fingerprint-shaped value (lower-case hex, 64 characters). */
const H = (s: string) => createHash('sha256').update(s).digest('hex');
/** The migrations executed from `name` on (it and every later one): what `undoThrough` undoes and `runMigrations` replays. */
const executedFrom = async (name: string) => {
  const all = await executedMigrations(ds);
  return all.slice(all.indexOf(name));
};
/** SQL list of literals. */
const list = (v: readonly string[]) => v.map((x) => `'${x}'`).join(', ');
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

describe('migration 026 TrialAccountColumns', () => {
  it('EF-AUT-01 : adds email_verified_at and trial_code, the case-insensitive unique index of lower(email) among live accounts, the partial index of trials', async () => {
    expect(await column('users', 'email_verified_at')).toBe(true);
    expect(await column('subscriptions', 'trial_code')).toBe(true);
    expect((await one(`SELECT indexdef FROM pg_indexes WHERE indexname = 'users_email_lower_uq'`)).indexdef).toMatch(/UNIQUE.*lower\(email\).*deleted_at IS NULL/);
    expect((await one(`SELECT indexdef FROM pg_indexes WHERE indexname = 'subscriptions_trial_expires_idx'`)).indexdef).toMatch(/\(expires_at\) WHERE \(status = 'essai'/);
    await user('Eleveur.Casse@Exemple.cm');
    await expect(fail(user('eleveur.casse@exemple.cm'))).resolves.toMatchObject({ code: '23505', constraint: 'users_email_lower_uq' });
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
    await expect(fail(sub('essai', null))).resolves.toMatchObject({ code: '23514', constraint: 'subscriptions_trial_code_chk' });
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

    const expected = await executedFrom(NAMES[0]);
    const undone = await undoThrough(ds, NAMES[0]);
    expect(undone).toEqual(expected);
    expect(undone.slice(0, 2)).toEqual(NAMES); // 026 and 027, then the later ones (028): `undone` starts with these two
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
    expect(await undoThrough(ds, NAMES[0])).toEqual(expected);
    expect(await rerun()).toEqual(expected);
    expect((await one(`SELECT email_verified_at IS NOT NULL AS ok FROM users WHERE id = $1`, [proven])).ok).toBe(true);
  });

  it('D-11 / E6 : with duplicates of lower(email) the migration stops BEFORE any change, with a message listing identifiers only; the control query finds them', async () => {
    const undoneAll = await undoThrough(ds, NAMES[0]);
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
    expect(message).toMatch(/Migration 1761500000026 arretee/);
    expect(message).toContain(a);
    expect(message).toContain(b);
    expect(message).not.toMatch(/doublon@/i); // identifiers only: no address in the message
    expect(await column('users', 'email_verified_at')).toBe(false);
    expect(await index('users_email_lower_uq')).toBe(false);
    expect(await exists('public', 'trial_grants')).toBe(false); // 027 never ran after the failure
    expect((await one(`SELECT count(*)::int AS n FROM typeorm_migrations WHERE name = $1`, [NAMES[0]])).n).toBe(0);

    // resolution by the support (one address per account), then the migrations run
    await db.query(`UPDATE users SET email = NULL WHERE id = $1`, [b]);
    expect(await rerun()).toEqual(undoneAll);
    expect(await index('users_email_lower_uq')).toBe(true);
  });

  it('a soft-deleted duplicate does not block the migration (control limited to live accounts)', async () => {
    const undoneAll = await undoThrough(ds, NAMES[0]);
    await user('vivant@exemple.cm');
    await user('VIVANT@exemple.cm', 'deleted_at=now()');
    expect(await rerun()).toEqual(undoneAll);
  });
});

describe('migration 027 SignupTrialTables', () => {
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
      db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ($1, $2, $3, 'essai_standard', 'web')`, [H(phone), H(email), key]);
    await grant('p1', 'e1', 'k1');
    await expect(fail(grant('p1', 'e2', 'k1'))).resolves.toMatchObject({ code: '23505', constraint: 'trial_grants_phone_uq' });
    await expect(fail(grant('p2', 'e1', 'k1'))).resolves.toMatchObject({ code: '23505', constraint: 'trial_grants_email_uq' });
    await grant('p1', 'e1', 'k2'); // other key, other fingerprint value
    await expect(fail(db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code) VALUES ($1, $2, 'k1', 'essai_standard')`, [H('p9'), H('e9')]))).resolves.toMatchObject({ code: '23502' });
  });

  it('a grant survives the deletion of the account (no foreign key to users)', async () => {
    const u = await user();
    await db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, user_id, trial_code, source) VALUES ($2, $3, 'k1', $1, 'essai_standard', 'web')`, [u, H('pu'), H('eu')]);
    await db.query(`DELETE FROM users WHERE id = $1`, [u]);
    expect((await one(`SELECT count(*)::int AS n FROM trial_grants WHERE phone_hmac = $1`, [H('pu')])).n).toBe(1);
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
    await expect(fail(req(id))).resolves.toMatchObject({ code: '23505', constraint: 'signup_requests_pkey' });
    await req(randomUUID()); // same phone and address, another request: allowed
    await expect(fail(req(randomUUID(), { step: 'autre' }))).resolves.toMatchObject({ code: '23514' });
    await expect(fail(req(randomUUID(), { outcome: 'inconnu' }))).resolves.toMatchObject({ code: '23514' });
    await expect(fail(req(randomUUID(), { attempts: -1 }))).resolves.toMatchObject({ code: '23514' });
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
    await expect(fail(db.query(`INSERT INTO account_purge_runs (criteria_version, status) VALUES ('1.0.0', 'autre')`))).resolves.toMatchObject({ code: '23514' });
    const u = randomUUID();
    await db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [run.id, u]);
    await expect(fail(db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [run.id, u]))).resolves.toMatchObject({ code: '23505', constraint: 'account_purge_items_run_user_uq' });
    await expect(fail(db.query(`INSERT INTO account_purge_items (run_id, user_id, status) VALUES ($1, $2, 'supprime')`, [run.id, randomUUID()]))).resolves.toMatchObject({ code: '23514' });
    await expect(fail(db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [randomUUID(), randomUUID()]))).resolves.toMatchObject({ code: '23503' });
    await expect(fail(db.query(`DELETE FROM account_purge_runs WHERE id = $1`, [run.id]))).resolves.toMatchObject({ code: '23503' });
    for (const s of ['a_traiter', 'efface', 'exclu', 'reporte']) await db.query(`INSERT INTO account_purge_items (run_id, user_id, status, reason) VALUES ($1, $2, $3, $4)`, [run.id, randomUUID(), s, s === 'exclu' ? 'adhesion' : null]); // exclu carries its reason (ADR-018)
  });

  it('down then up without loss: the five tables are MOVED to rf_backup_trial with their rows and come back unchanged', async () => {
    await db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ($1, $2, 'k1', 'essai_standard', 'web')`, [H('keep-p'), H('keep-e')]);
    const runId = (await one(`INSERT INTO account_purge_runs (criteria_version) VALUES ('keep') RETURNING id`)).id;
    await db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [runId, randomUUID()]);
    await db.query(`INSERT INTO outbound_emails (recipient_email, template_code) VALUES ('keep@x.cm', 'trial_notice')`);
    const before = (await one(`SELECT (SELECT count(*) FROM trial_grants)::int AS g, (SELECT count(*) FROM signup_requests)::int AS s, (SELECT count(*) FROM outbound_emails)::int AS e, (SELECT count(*) FROM account_purge_runs)::int AS r, (SELECT count(*) FROM account_purge_items)::int AS i`));

    const expected = await executedFrom(NAMES[1]);
    const undone = await undoThrough(ds, NAMES[1]);
    expect(undone).toEqual(expected); // 027 is the last migration
    expect(undone[0]).toBe(NAMES[1]);
    for (const t of SIGNUP_TRIAL_TABLES) {
      expect(await exists('public', t)).toBe(false);
      expect(await exists(TRIAL_BACKUP_SCHEMA, t)).toBe(true);
    }
    expect(await column('users', 'email_verified_at')).toBe(true); // 026 stays

    expect(await rerun()).toEqual(undone);
    const after = (await one(`SELECT (SELECT count(*) FROM trial_grants)::int AS g, (SELECT count(*) FROM signup_requests)::int AS s, (SELECT count(*) FROM outbound_emails)::int AS e, (SELECT count(*) FROM account_purge_runs)::int AS r, (SELECT count(*) FROM account_purge_items)::int AS i`));
    expect(after).toEqual(before);
    expect(before.g).toBeGreaterThan(0);
    // constraints and indexes came back with the tables: the foreign key of the items still holds, the unique fingerprints too
    await expect(fail(db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [randomUUID(), randomUUID()]))).resolves.toMatchObject({ code: '23503' });
    await expect(fail(db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ($1, $2, 'k1', 'essai_standard', 'web')`, [H('keep-p'), H('x')]))).resolves.toMatchObject({ code: '23505', constraint: 'trial_grants_phone_uq' });
    expect((await one(`SELECT to_regnamespace($1) AS s`, [TRIAL_BACKUP_SCHEMA])).s).toBeNull();
    // a second cycle (copy replaced, FK intact)
    expect(await undoThrough(ds, NAMES[1])).toEqual(expected);
    expect(await rerun()).toEqual(expected);
    expect((await one(`SELECT count(*)::int AS n FROM account_purge_items`)).n).toBe(before.i);
    await expect(fail(db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2)`, [randomUUID(), randomUUID()]))).resolves.toMatchObject({ code: '23503' });
  });

  it('full return: down of both then up of both keeps the data of 026 and 027', async () => {
    const full = await undoThrough(ds, NAMES[0]);
    expect(full.slice(0, 2)).toEqual(NAMES);
    expect(await rerun()).toEqual(full);
    expect((await one(`SELECT count(*)::int AS n FROM trial_grants WHERE phone_hmac = $1`, [H('keep-p')])).n).toBe(1);
  });

  itTwoRoles('the application role reads and writes the new tables and the new columns (not owner, no DDL, no TRUNCATE)', async () => {
    const role = process.env.DB_APP_ROLE as string;
    for (const t of SIGNUP_TRIAL_TABLES) {
      for (const p of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) expect((await one(`SELECT has_table_privilege($1, $2, $3) AS ok`, [role, t, p])).ok).toBe(true);
      expect((await one(`SELECT has_table_privilege($1, $2, 'TRUNCATE') AS ok`, [role, t])).ok).toBe(false);
    }
  });
});

describe('the proof of the address follows the address (026, review point 2)', () => {
  const proven = async (email: string) => {
    const id = await user(email);
    await db.query(`UPDATE users SET email_verified_at = '2026-12-01T10:00:00Z' WHERE id = $1`, [id]);
    return id;
  };
  const proof = async (id: string) => (await one(`SELECT email_verified_at FROM users WHERE id = $1`, [id])).email_verified_at as Date | null;

  it('a change of lower(email) puts the proof back to NULL (whatever wrote it: profile, accounts:set-email); a change of case, of another column or the same address keeps it', async () => {
    const id = await proven('preuve.un@exemple.cm');
    await db.query(`UPDATE users SET email = 'PREUVE.UN@exemple.cm' WHERE id = $1`, [id]);
    expect(await proof(id)).not.toBeNull(); // case only
    await db.query(`UPDATE users SET email = email, full_name = 'Nouveau nom' WHERE id = $1`, [id]);
    expect(await proof(id)).not.toBeNull(); // same address, other column
    await db.query(`UPDATE users SET full_name = 'Autre' WHERE id = $1`, [id]);
    expect(await proof(id)).not.toBeNull();
    await db.query(`UPDATE users SET email = 'preuve.deux@exemple.cm' WHERE id = $1`, [id]);
    expect(await proof(id)).toBeNull(); // another address
    const other = await proven('preuve.trois@exemple.cm');
    await db.query(`UPDATE users SET email = NULL WHERE id = $1`, [other]);
    expect(await proof(other)).toBeNull(); // address removed
  });

  it('a statement that changes the address AND sets a new proof keeps that proof; one that forgets it is protected (NULL); a proof cannot outlive the address (CHECK 23514)', async () => {
    const id = await proven('un.chemin@exemple.cm');
    await db.query(`UPDATE users SET email = 'nouvelle.preuve@exemple.cm', email_verified_at = '2026-12-05T08:00:00Z' WHERE id = $1`, [id]);
    expect((await proof(id))?.toISOString()).toBe('2026-12-05T08:00:00.000Z'); // explicit proof of the new address
    await db.query(`UPDATE users SET email = 'oubli@exemple.cm' WHERE id = $1`, [id]);
    expect(await proof(id)).toBeNull(); // the path forgot: protected
    await db.query(`UPDATE users SET email = 'prouvee.ensuite@exemple.cm', email_verified_at = now() WHERE id = $1`, [id]);
    expect(await proof(id)).not.toBeNull();
    await expect(fail(db.query(`UPDATE users SET email = NULL, email_verified_at = '2026-12-06T08:00:00Z' WHERE id = $1`, [id]))).resolves.toMatchObject({ code: '23514', constraint: 'users_email_proof_chk' });
    await expect(fail(db.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [await user(null)]))).resolves.toMatchObject({ code: '23514', constraint: 'users_email_proof_chk' });
    await db.query(`UPDATE users SET email = NULL WHERE id = $1`, [id]); // removing the address alone clears the proof (trigger): the CHECK holds
    expect(await proof(id)).toBeNull();
  });

  it('026 up refuses cleanly (identifiers only, nothing changed) when a kept column holds a proof without an address', async () => {
    const undone = await undoThrough(ds, NAMES[0]);
    expect(await column('users', 'email_verified_at')).toBe(false);
    await db.query(`ALTER TABLE users ADD COLUMN email_verified_at timestamptz`); // a column left by an older copy of a dev database
    const id = await user(null);
    await db.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [id]);
    let message = '';
    try {
      await ds.runMigrations({ transaction: 'each' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toContain(id);
    expect(message).toMatch(/preuve d'adresse/);
    expect(await index('users_email_lower_uq')).toBe(false); // nothing created
    await db.query(`UPDATE users SET email_verified_at = NULL WHERE id = $1`, [id]);
    await db.query(`ALTER TABLE users DROP COLUMN email_verified_at`);
    expect(await rerun()).toEqual(undone);
    expect((await one(`SELECT count(*)::int AS n FROM pg_constraint WHERE conname = 'users_email_proof_chk'`)).n).toBe(1);
  });

  it('down removes the trigger and its function; up puts them back', async () => {
    const trigger = async () => (await one(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname = $1 AND NOT tgisinternal`, [EMAIL_PROOF_TRIGGER])).n;
    const fn = async () => (await one(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = $1`, [EMAIL_PROOF_FUNCTION])).n;
    expect([await trigger(), await fn()]).toEqual([1, 1]);
    const undone = await undoThrough(ds, NAMES[0]);
    expect([await trigger(), await fn()]).toEqual([0, 0]);
    await rerun();
    expect([await trigger(), await fn()]).toEqual([1, 1]);
    expect(undone.slice(0, 2)).toEqual(NAMES);
  });

  it('down then up: the proof comes back only where lower(email) is unchanged since (an address changed while the migration was down loses it)', async () => {
    const same = await proven('inchangee@exemple.cm');
    const caseOnly = await proven('Casse.Seule@exemple.cm');
    const changed = await proven('avant@exemple.cm');
    const undone = await undoThrough(ds, NAMES[0]);
    expect((await one(`SELECT count(*)::int AS n FROM ${TRIAL_BACKUP_SCHEMA}.users_email_verified WHERE id = $1 AND email = 'avant@exemple.cm'`, [changed])).n).toBe(1); // the copy keeps the address
    // no trigger while the migration is down: the application of the older version writes the address freely
    await db.query(`UPDATE users SET email = 'casse.seule@EXEMPLE.cm' WHERE id = $1`, [caseOnly]);
    await db.query(`UPDATE users SET email = 'apres@exemple.cm' WHERE id = $1`, [changed]);
    expect(await rerun()).toEqual(undone);
    expect(await proof(same)).not.toBeNull();
    expect(await proof(caseOnly)).not.toBeNull();
    expect(await proof(changed)).toBeNull(); // the proof of the old address is not given to the new one
  });
});

describe('guards and details of the migrations (review points 4 to 9)', () => {
  const undoUntilError = async (n: number): Promise<string> => {
    for (let i = 0; i < n; i++) {
      try {
        await ds.undoLastMigration({ transaction: 'each' });
      } catch (e) {
        return (e as Error).message;
      }
    }
    return '';
  };
  const runError = async (): Promise<string> => {
    try {
      await ds.runMigrations({ transaction: 'each' });
    } catch (e) {
      return (e as Error).message;
    }
    return '';
  };

  it('026 up locks users before the control of the duplicates: a concurrent writer holds the migration back (no duplicate between the control and the index)', async () => {
    const undone = await undoThrough(ds, NAMES[0]);
    const writer = new Client({ connectionString: TEST_DB });
    await writer.connect();
    try {
      await writer.query('BEGIN');
      await writer.query(`INSERT INTO users (id, phone, email) VALUES ($1, '+237680099999', 'verrou@exemple.cm')`, [randomUUID()]);
      const running = rerun();
      let waiting = false;
      for (let i = 0; i < 50 && !waiting; i++) {
        waiting = !!(await one(`SELECT 1 AS x FROM pg_stat_activity WHERE wait_event_type = 'Lock' AND query ILIKE 'LOCK TABLE users%'`));
        if (!waiting) await new Promise((r) => setTimeout(r, 100));
      }
      expect(waiting).toBe(true); // the migration asked for the lock and waits for the open writer
      await writer.query('COMMIT');
      expect(await running).toEqual(undone);
    } finally {
      await writer.end();
    }
  });

  it('027 up refuses, before any change and with a clear message, when public.<table> already exists (with or without a copy in the backup schema)', async () => {
    const undone = await undoThrough(ds, NAMES[1]);
    await db.query(`CREATE TABLE public.trial_grants (id int)`);
    let message = await runError();
    expect(message).toMatch(/public\.trial_grants existe deja/);
    expect(message).toContain(`${TRIAL_BACKUP_SCHEMA}.trial_grants`); // the copy of the previous down is named too
    for (const t of SIGNUP_TRIAL_TABLES) expect(await exists(TRIAL_BACKUP_SCHEMA, t)).toBe(true); // nothing moved
    expect(await exists('public', 'signup_requests')).toBe(false);
    await db.query(`DROP TABLE public.trial_grants`);
    // without any copy: same refusal, the message does not claim a backup
    await db.query(`DROP SCHEMA ${TRIAL_BACKUP_SCHEMA} CASCADE`);
    await db.query(`CREATE TABLE public.outbound_emails (id int)`);
    message = await runError();
    expect(message).toMatch(/public\.outbound_emails existe deja/);
    expect(message).not.toContain('sauvegarde');
    await db.query(`DROP TABLE public.outbound_emails`);
    expect(await rerun()).toEqual(undone);
  });

  it('027 down refuses, and changes nothing, when the backup schema already holds a copy that no up took back', async () => {
    const before = await executedMigrations(ds);
    await db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ($1, $2, 'kz', 'essai_standard', 'web')`, [H('stale-p'), H('stale-e')]);
    await db.query(`CREATE SCHEMA ${TRIAL_BACKUP_SCHEMA}`);
    await db.query(`CREATE TABLE ${TRIAL_BACKUP_SCHEMA}.trial_grants (marque text)`);
    const message = await undoUntilError((await executedFrom(NAMES[1])).length); // the migrations after 027 (if any) go, then 027 refuses
    expect(message).toMatch(/SignupTrialTables down : rf_backup_trial\.trial_grants existe deja/);
    expect(await exists('public', 'trial_grants')).toBe(true);
    expect((await one(`SELECT count(*)::int AS n FROM trial_grants WHERE hash_key_id = 'kz'`)).n).toBe(1);
    expect((await one(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = $1 AND table_name = 'trial_grants' AND column_name = 'marque'`, [TRIAL_BACKUP_SCHEMA])).n).toBe(1); // the copy is not overwritten
    await db.query(`DROP SCHEMA ${TRIAL_BACKUP_SCHEMA} CASCADE`);
    await rerun();
    expect(await executedMigrations(ds)).toEqual(before);
    await db.query(`DELETE FROM trial_grants WHERE hash_key_id = 'kz'`);
  });

  it('026 down refuses, and changes nothing, when the backup schema already holds a copy of its columns', async () => {
    const before = await executedMigrations(ds);
    const keep = await one(`SELECT count(*)::int AS n FROM users WHERE email_verified_at IS NOT NULL`);
    await db.query(`CREATE SCHEMA ${TRIAL_BACKUP_SCHEMA}`);
    await db.query(`CREATE TABLE ${TRIAL_BACKUP_SCHEMA}.users_email_verified (id uuid, email text, email_verified_at timestamptz)`);
    const message = await undoUntilError((await executedFrom(NAMES[0])).length); // the migrations from 027 on go, then 026 refuses
    expect(message).toMatch(/TrialAccountColumns down : rf_backup_trial contient deja une sauvegarde/);
    expect(await column('users', 'email_verified_at')).toBe(true);
    expect(await index('users_email_lower_uq')).toBe(true);
    expect((await one(`SELECT count(*)::int AS n FROM users WHERE email_verified_at IS NOT NULL`)).n).toBe(keep.n);
    expect((await one(`SELECT count(*)::int AS n FROM ${TRIAL_BACKUP_SCHEMA}.users_email_verified`)).n).toBe(0);
    await db.query(`DROP TABLE ${TRIAL_BACKUP_SCHEMA}.users_email_verified`);
    await rerun();
    expect(await executedMigrations(ds)).toEqual(before);
  });

  it('027 down deletes the expired sign-up requests (phone and address in clear) before moving the tables; the live ones are kept', async () => {
    const req = async (expires: string): Promise<string> => {
      const id = randomUUID();
      await db.query(
        `INSERT INTO signup_requests (id, body_hash, phone, phone_range, email, email_norm, expires_at) VALUES ($1, 'h', '+237690000777', '+237690000', 'exp@x.cm', 'exp@x.cm', now() + $2::interval)`,
        [id, expires],
      );
      return id;
    };
    const expired = await req('-1 hour');
    const live = await req('2 hours');
    const undone = await undoThrough(ds, NAMES[1]);
    const inBackup = (await db.query(`SELECT id FROM ${TRIAL_BACKUP_SCHEMA}.signup_requests`)).rows.map((r) => r.id);
    expect(inBackup).not.toContain(expired);
    expect(inBackup).toContain(live);
    await rerun();
    expect(undone[0]).toBe(NAMES[1]);
    expect((await one(`SELECT count(*)::int AS n FROM signup_requests WHERE id = $1`, [live])).n).toBe(1);
  });

  it('fingerprints are 64 lower-case hex characters (CHECK 23514): no number, no address, no upper case', async () => {
    const grant = (phone: string, email: string) =>
      db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ($1, $2, 'kh', 'essai_standard', 'web')`, [phone, email]);
    await expect(fail(grant('+237690000001', H('e')))).resolves.toMatchObject({ code: '23514' });
    await expect(fail(grant(H('p'), 'a@x.cm'))).resolves.toMatchObject({ code: '23514' });
    await expect(fail(grant(H('p').toUpperCase(), H('e')))).resolves.toMatchObject({ code: '23514' });
    await expect(fail(grant(H('p').slice(1), H('e')))).resolves.toMatchObject({ code: '23514' });
    await grant(H('ph-ok'), H('eh-ok'));
  });

  it('outbound_emails : status and lang are closed lists (23514); body may be NULL (a secret is never stored)', async () => {
    const mail = (status: string, lang: string, body: string | null = null) =>
      db.query(`INSERT INTO outbound_emails (recipient_email, template_code, status, lang, body) VALUES ('a@x.cm', 'signup_code_email', $1, $2, $3)`, [status, lang, body]);
    for (const s of ['en_file', 'envoye', 'delivre', 'echoue', 'rebondi', 'reporte', 'inconnu']) await mail(s, 'fr'); // inconnu: Postmark has no idempotency key (ADR-018)
    await mail('en_file', 'en');
    await expect(fail(mail('envoi', 'fr'))).resolves.toMatchObject({ code: '23514' });
    await expect(fail(mail('en_file', 'de'))).resolves.toMatchObject({ code: '23514' });
    const r = await one(`INSERT INTO outbound_emails (recipient_email, template_code) VALUES ('b@x.cm', 'signup_code_email') RETURNING body`);
    expect(r.body).toBeNull();
  });

  it('account_purge_items.reason : NULL or one of the reasons of docs/contracts/purge-decouverte.criteria.json (the two lists are identical)', async () => {
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    const criteria = require('../../../docs/contracts/purge-decouverte.criteria.json') as { exclusions: Array<{ reason: string }> };
    expect([...PURGE_ITEM_REASONS].sort()).toEqual(criteria.exclusions.map((e) => e.reason).sort());
    const run = (await one(`INSERT INTO account_purge_runs (criteria_version) VALUES ('reasons') RETURNING id`)).id;
    const item = (reason: string | null) => db.query(`INSERT INTO account_purge_items (run_id, user_id, status, reason) VALUES ($1, $2, 'exclu', $3)`, [run, randomUUID(), reason]);
    for (const r of PURGE_ITEM_REASONS) await item(r);
    await expect(fail(item('motif_libre'))).resolves.toMatchObject({ code: '23514' });
  });

  it('account_purge_items : an exclu item carries its reason and only an exclu item does; reporte (lock busy) stays without reason (ADR-018)', async () => {
    const run = (await one(`INSERT INTO account_purge_runs (criteria_version) VALUES ('exclu-motif') RETURNING id`)).id;
    const item = (status: string, reason: string | null) => db.query(`INSERT INTO account_purge_items (run_id, user_id, status, reason) VALUES ($1, $2, $3, $4)`, [run, randomUUID(), status, reason]);
    await expect(fail(item('exclu', null))).resolves.toMatchObject({ code: '23514', constraint: PURGE_ITEM_REASON_CHECK });
    await expect(fail(item('reporte', 'adhesion'))).resolves.toMatchObject({ code: '23514', constraint: PURGE_ITEM_REASON_CHECK });
    await expect(fail(item('efface', 'adhesion'))).resolves.toMatchObject({ code: '23514', constraint: PURGE_ITEM_REASON_CHECK });
    await item('exclu', 'adhesion');
    await item('reporte', null);
    await item('a_traiter', null);
    await item('efface', null);
  });

  it('027 up refuses a copy taken back whose outbound_emails.body is NOT NULL (a secret must never be forced into the column)', async () => {
    const undone = await undoThrough(ds, NAMES[1]);
    await db.query(`UPDATE ${TRIAL_BACKUP_SCHEMA}.outbound_emails SET body = '' WHERE body IS NULL`);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.outbound_emails ALTER COLUMN body SET NOT NULL`);
    expect(await runError()).toMatch(/copie reprise de rf_backup_trial\.outbound_emails n'a pas les colonnes attendues \(body doit accepter NULL\)/);
    for (const t of SIGNUP_TRIAL_TABLES) expect(await exists(TRIAL_BACKUP_SCHEMA, t)).toBe(true);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.outbound_emails ALTER COLUMN body DROP NOT NULL`);
    expect(await rerun()).toEqual(undone);
  });

  it('account_purge_items : a restored account is exclu / restaure, never a_traiter with a reason (23514 on the reason CHECK); a copy without restaure in its CHECK is refused by the up (Q-ESSAI-23)', async () => {
    const run = (await one(`INSERT INTO account_purge_runs (criteria_version) VALUES ('restaure') RETURNING id`)).id;
    const item = (status: string, reason: string | null) => db.query(`INSERT INTO account_purge_items (run_id, user_id, status, reason) VALUES ($1, $2, $3, $4)`, [run, randomUUID(), status, reason]);
    await item('exclu', 'restaure');
    await expect(fail(item('a_traiter', 'restaure'))).resolves.toMatchObject({ code: '23514', constraint: PURGE_ITEM_REASON_CHECK });
    // a copy made by a version of 027 that did not know `restaure`
    const undone = await undoThrough(ds, NAMES[1]);
    const c = (await one(`SELECT conname FROM pg_constraint WHERE conrelid = '${TRIAL_BACKUP_SCHEMA}.account_purge_items'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%actif_pendant_preavis%'`)).conname;
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.account_purge_items DROP CONSTRAINT ${c}`);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.account_purge_items ADD CONSTRAINT old_reason CHECK (reason IS NULL OR reason IN ('adhesion', 'actif_pendant_preavis')) NOT VALID`);
    expect(await runError()).toMatch(/copie reprise de rf_backup_trial\.account_purge_items n'a pas les CHECK attendus/);
    for (const x of SIGNUP_TRIAL_TABLES) expect(await exists(TRIAL_BACKUP_SCHEMA, x)).toBe(true);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.account_purge_items DROP CONSTRAINT old_reason`);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.account_purge_items ADD CONSTRAINT ${c} CHECK (reason IS NULL OR reason IN (${list(PURGE_ITEM_REASONS)}))`);
    expect(await rerun()).toEqual(undone);
  });

  it('027 up refuses a copy taken back from the backup schema that lacks the expected CHECKs (a copy of an older 027), changing nothing', async () => {
    const undone = await undoThrough(ds, NAMES[1]);
    // weaken the copy: the status CHECK of the journal loses 'inconnu' (what a copy made by the first version of 027 looked like)
    const c = (await one(`SELECT conname FROM pg_constraint WHERE conrelid = '${TRIAL_BACKUP_SCHEMA}.outbound_emails'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%rebondi%'`)).conname;
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.outbound_emails DROP CONSTRAINT ${c}`);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.outbound_emails ADD CONSTRAINT old_status CHECK (status IN ('en_file', 'envoye', 'delivre', 'echoue', 'rebondi', 'reporte')) NOT VALID`); // NOT VALID: the check does not depend on the content of the copy
    let message = '';
    try {
      await ds.runMigrations({ transaction: 'each' });
    } catch (e) {
      message = (e as Error).message;
    }
    expect(message).toMatch(/copie reprise de rf_backup_trial\.outbound_emails n'a pas les CHECK attendus/);
    for (const t of SIGNUP_TRIAL_TABLES) expect(await exists(TRIAL_BACKUP_SCHEMA, t)).toBe(true); // the moves were rolled back
    expect(await exists('public', 'outbound_emails')).toBe(false);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.outbound_emails DROP CONSTRAINT old_status`);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.outbound_emails ADD CONSTRAINT ${c} CHECK (status IN (${list(EMAIL_STATUSES)}))`);
    expect(await rerun()).toEqual(undone);
  });

  it('027 up refuses a copy that lacks an OLD value of a closed list (complete comparison, not only the newest value)', async () => {
    const undone = await undoThrough(ds, NAMES[1]);
    const c = (await one(`SELECT conname FROM pg_constraint WHERE conrelid = '${TRIAL_BACKUP_SCHEMA}.account_purge_items'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE '%actif_pendant_preavis%'`)).conname;
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.account_purge_items DROP CONSTRAINT ${c}`);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.account_purge_items ADD CONSTRAINT old_reason CHECK (reason IS NULL OR reason IN (${list(PURGE_ITEM_REASONS.filter((x) => x !== 'adhesion'))})) NOT VALID`);
    expect(await runError()).toMatch(/account_purge_items n'a pas les CHECK attendus \(reason : manque adhesion\)/);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.account_purge_items DROP CONSTRAINT old_reason`);
    await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.account_purge_items ADD CONSTRAINT ${c} CHECK (reason IS NULL OR reason IN (${list(PURGE_ITEM_REASONS)}))`);
    expect(await rerun()).toEqual(undone);
  });

  it('recovery of a base that ran the OLD 024: copy with the old CHECKs refused, then the documented DROP of the five copies, then the up is green', async () => {
    const undone = await undoThrough(ds, NAMES[1]);
    // what the down of the old 024 left: no 'restaure' in the reasons, no 'inconnu' in the statuses
    const weaken = async (t: string, like: string, add: string) => {
      const c = (await one(`SELECT conname FROM pg_constraint WHERE conrelid = '${TRIAL_BACKUP_SCHEMA}.${t}'::regclass AND contype = 'c' AND pg_get_constraintdef(oid) LIKE $1`, [like])).conname;
      await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.${t} DROP CONSTRAINT ${c}`);
      await db.query(`ALTER TABLE ${TRIAL_BACKUP_SCHEMA}.${t} ADD CONSTRAINT ${c} ${add} NOT VALID`);
    };
    await weaken('account_purge_items', '%actif_pendant_preavis%', `CHECK (reason IS NULL OR reason IN (${list(PURGE_ITEM_REASONS.filter((x) => x !== 'restaure'))}))`);
    await weaken('outbound_emails', '%rebondi%', `CHECK (status IN (${list(EMAIL_STATUSES.filter((x) => x !== 'inconnu'))}))`);
    expect(await runError()).toMatch(/n'a pas les CHECK attendus/);
    // the procedure of the README and of the CHANGELOG (trial data of a dev/recette base is disposable; users_email_verified and subscriptions_trial_code are kept)
    await db.query(`DROP TABLE ${SIGNUP_TRIAL_TABLES.map((t) => `${TRIAL_BACKUP_SCHEMA}.${t}`).join(', ')}`);
    expect(await rerun()).toEqual(undone);
    for (const t of SIGNUP_TRIAL_TABLES) expect(await exists('public', t)).toBe(true);
  });

  it('026 up refuses, before any change, a users_email_verified copy of the first version (no email column); the documented instruction (drop it) then gives a green up', async () => {
    const undone = await undoThrough(ds, NAMES[0]);
    await db.query(`DROP TABLE ${TRIAL_BACKUP_SCHEMA}.users_email_verified`); // the copy of the current code
    await db.query(`CREATE TABLE ${TRIAL_BACKUP_SCHEMA}.users_email_verified AS SELECT id, now() AS email_verified_at FROM users WHERE false`); // format of 8793fa9 (code of 5 December)
    expect(await runError()).toMatch(/users_email_verified sans colonne email \(code du 5\/12\) : la supprimer.*puis relancer/);
    expect(await column('users', 'email_verified_at')).toBe(false); // nothing changed
    await db.query(`DROP TABLE ${TRIAL_BACKUP_SCHEMA}.users_email_verified`);
    expect(await rerun()).toEqual(undone);
  });

  it('026 up refuses, with identifiers only, a trial without trial_code (its copy was lost) instead of a raw 23514', async () => {
    const undone = await undoThrough(ds, NAMES[0]);
    const id = randomUUID();
    await db.query(`INSERT INTO subscriptions (id, account_type, account_id, plan, status) VALUES ($1, 'user', $2, 'pro', 'essai')`, [id, randomUUID()]);
    const refusal = await runError();
    expect(refusal).toContain('en essai sans trial_code');
    expect(refusal).toContain(id);
    expect(await column('subscriptions', 'trial_code')).toBe(false); // nothing changed
    await db.query(`DELETE FROM subscriptions WHERE id = $1`, [id]);
    expect(await rerun()).toEqual(undone);
  });

  it('the new CHECKs come back with the tables after down and up (the tables are moved with their constraints)', async () => {
    const undone = await undoThrough(ds, NAMES[1]);
    await rerun();
    expect(undone[0]).toBe(NAMES[1]);
    await expect(fail(db.query(`INSERT INTO outbound_emails (recipient_email, template_code, status) VALUES ('c@x.cm', 't', 'envoi')`))).resolves.toMatchObject({ code: '23514' });
    await expect(fail(db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ('x', 'y', 'k', 't', 's')`))).resolves.toMatchObject({ code: '23514' });
  });
});

describe('base de production (...022 et 025) puis 026 et 027 (Q-MDP-08, A-02 point 10)', () => {
  /** Everything a migration can change, as text: columns, indexes, constraints, triggers, functions of the public schema. */
  const signature = async (): Promise<string[]> => {
    const rows = [
      ...(await db.query(`SELECT 'col ' || table_name || '.' || column_name || ' ' || data_type || ' ' || is_nullable || ' ' || coalesce(column_default, '') AS s FROM information_schema.columns WHERE table_schema = 'public'`)).rows,
      ...(await db.query(`SELECT 'idx ' || indexdef AS s FROM pg_indexes WHERE schemaname = 'public'`)).rows,
      ...(await db.query(`SELECT 'con ' || conrelid::regclass::text || ' ' || conname || ' ' || pg_get_constraintdef(oid) AS s FROM pg_constraint WHERE connamespace = 'public'::regnamespace`)).rows,
      ...(await db.query(`SELECT 'trg ' || pg_get_triggerdef(oid) AS s FROM pg_trigger WHERE NOT tgisinternal`)).rows,
      ...(await db.query(`SELECT 'fn ' || pg_get_functiondef(oid) AS s FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prokind = 'f' AND oid NOT IN (SELECT objid FROM pg_depend WHERE classid = 'pg_proc'::regclass AND deptype = 'e')`)).rows,
    ];
    return rows.map((r) => r.s as string).sort();
  };

  it('025 alone, then 026 and 027 on the same base: the final schema is the one of a base migrated in order, and the full return then forward gives it again', async () => {
    /* eslint-disable-next-line @typescript-eslint/no-var-requires */
    const { MIGRATIONS, dataSourceOptions } = require('../src/database/data-source');
    /** 026 and 027, then 028 (SignupPassword, DI-03) and 029 (DI-EM-01), executed after 025 in this order. */
    const WITH_LATER = [...NAMES, 'SignupPassword1761500000028', 'OutboundMessagesEmailIndexes1761500000029', 'OutboundMessagesEmailRecipient1761500000030', 'PurgeNoticeChannels1761500000031', 'UsersAccountOrigin1761500000032', 'RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036'];
    const base = await signature(); // base migrated in the order of the list (022, 025, 026, 027, 028, 029)
    expect(base.some((s) => s.includes('users_email_proof_reset'))).toBe(true);
    const names = async () => executedMigrations(ds);
    const full = await executedFrom('PasswordAuth1761500000025');
    expect(full).toEqual(['PasswordAuth1761500000025', ...WITH_LATER]); // the same execution order as production will see
    await db.query(`DELETE FROM subscriptions WHERE status = 'essai'`); // production holds no trial yet; the backup dropped below would not give their trial_code back
    await undoThrough(ds, 'PasswordAuth1761500000025');
    await db.query(`DROP SCHEMA IF EXISTS ${TRIAL_BACKUP_SCHEMA} CASCADE`); // production has no backup schema: 026, 027 and 028 are really CREATED after 025

    // the state of production: everything up to 022 and 025, without 026, 027 and 028
    const production = new DataSource({
      ...dataSourceOptions(TEST_DB, { extra: { max: 2 } }),
      migrations: (MIGRATIONS as Array<{ name: string }>).filter((m) => !WITH_LATER.includes(m.name)),
    });
    await production.initialize();
    try {
      expect((await production.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name)).toEqual(['PasswordAuth1761500000025']);
    } finally {
      await production.destroy();
    }
    const executed = await names();
    expect(executed.slice(-2)).toEqual(['AdminNotifications1761500000022', 'PasswordAuth1761500000025']);
    expect(await column('users', 'email_verified_at')).toBe(false);

    // the release arrives: 026, 027 and 028 run AFTER 025
    expect(await rerun()).toEqual(WITH_LATER);
    expect((await names()).slice(-(WITH_LATER.length + 2))).toEqual(['AdminNotifications1761500000022', 'PasswordAuth1761500000025', ...WITH_LATER]);
    expect(await signature()).toEqual(base);

    // full return (the down of the five, in the reverse order of execution), then forward in the order of the list
    const undone = await undoThrough(ds, 'AdminNotifications1761500000022');
    expect(undone).toEqual(['AdminNotifications1761500000022', 'PasswordAuth1761500000025', ...WITH_LATER]);
    expect(await column('users', 'email_verified_at')).toBe(false);
    expect(await column('users', 'password_hash')).toBe(false);
    expect(await rerun()).toEqual(['AdminNotifications1761500000022', 'PasswordAuth1761500000025', ...WITH_LATER]); // same order forward as in production
    expect(await signature()).toEqual(base);
  });
});
