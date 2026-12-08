/**
 * DI-03 (D-13, ADR-018): migration 1761500000028 (SignupPassword).
 * Up, down, up on a real database, two cycles: a live request keeps its password hash, an expired one is not copied, partial rows of
 * `trial_grants` (one fingerprint NULL) get a random fingerprint of their own at the down and their NULL back at the up, a copy already
 * present makes the down refuse, a row without any fingerprint is refused by the CHECK (23514).
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { TRIAL_BACKUP_SCHEMA } from '../src/database/migrations/1761500000026-TrialAccountColumns';
import { HMAC_HEX_RE } from '../src/database/migrations/1761500000027-SignupTrialTables';
import { SIGNUP_PASSWORD_CHECK, TRIAL_ONE_FINGERPRINT_CHECK } from '../src/database/migrations/1761500000028-SignupPassword';
import { PASSWORD_BACKUP_SCHEMA } from '../src/database/migrations/1761500000025-PasswordAuth';
import { appUrl, itTwoRoles, RESET_SQL } from './db-harness';
import { executedMigrations, undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const NAME = 'SignupPassword1761500000028';
let db: Client;
let ds: DataSource;
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const rows = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows;
const exists = async (schema: string, t: string) => !!(await one(`SELECT to_regclass($1) AS t`, [`${schema}.${t}`])).t;
const column = async (t: string, c: string) => one(`SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, [t, c]);
/** SQLSTATE (and constraint) of a failing statement: the server speaks French, a message is never asserted. */
const fail = async (p: Promise<unknown>): Promise<{ code?: string; constraint?: string } | null> => {
  try {
    await p;
    return null;
  } catch (e) {
    const err = e as { code?: string; constraint?: string };
    return { code: err.code, constraint: err.constraint };
  }
};
const H = (c: string) => c.repeat(64).slice(0, 64);
const HASH = '$scrypt$v=1$ln=15,r=8,p=3$c2VsCg$aGFzaAo';
const executedFrom = async () => {
  const all = await executedMigrations(ds);
  return all.slice(all.indexOf(NAME));
};
const rerun = async () => (await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name);

async function request(id: string, expiresSql: string, hash: string | null): Promise<void> {
  await db.query(
    `INSERT INTO signup_requests (id, body_hash, phone, phone_range, email, email_norm, expires_at, password_hash)
     VALUES ($1, 'b', '+237680000001', '+237680000', 'a@exemple.cm', 'a@exemple.cm', ${expiresSql}, $2)`,
    [id, hash],
  );
}
async function grant(id: string, phone: string | null, email: string | null, key = 'k1'): Promise<void> {
  await db.query(`INSERT INTO trial_grants (id, phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES ($1, $2, $3, $4, 'essai', 'web')`, [id, phone, email, key]);
}

beforeAll(async () => {
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { createDataSource, runMigrations } = require('../src/database/data-source');
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  ds = createDataSource(TEST_DB);
  await ds.initialize();
  // The migrations that run AFTER 028 (029, 030...) are independent of it. These tests assume 028 is the LAST migration (undoLastMigration,
  // rerun === [NAME]): everything executed after 028 is undone (read from the executed list, no later migration is named), then this file works
  // on a data source that knows the migrations up to 028 only (filtered by timestamp). Each later migration has its own up/down/up test.
  const executed = await executedMigrations(ds);
  const after = executed[executed.indexOf(NAME) + 1];
  if (after) await undoThrough(ds, after);
  await ds.destroy();
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { MIGRATIONS, dataSourceOptions } = require('../src/database/data-source');
  const stamp = (n: string) => Number(/(\d{13})$/.exec(n)![1]);
  ds = new DataSource({
    ...dataSourceOptions(TEST_DB, { extra: { max: 2 } }),
    migrations: (MIGRATIONS as Array<{ name: string }>).filter((m) => stamp(m.name) <= stamp(NAME)),
  });
  await ds.initialize();
});
afterAll(async () => {
  await ds?.destroy();
  await db?.end();
});

describe('migration 028 SignupPassword', () => {
  it('D-13 : up leaves nullable password_hash with its shape CHECK, nullable fingerprints with the at-least-one CHECK, the formats and the UNIQUEs', async () => {
    expect(await column('signup_requests', 'password_hash')).toMatchObject({ is_nullable: 'YES' });
    expect(await column('trial_grants', 'phone_hmac')).toMatchObject({ is_nullable: 'YES' });
    expect(await column('trial_grants', 'email_hmac')).toMatchObject({ is_nullable: 'YES' });
    // R2: the shape CHECK of the request is the one of `users` (same regular expression in the catalogue)
    const shape = async (name: string) => ((await one(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = $1`, [name])).d as string).match(/~ '([^']*)'/)?.[1];
    expect(await shape(SIGNUP_PASSWORD_CHECK)).toBeDefined();
    expect(await shape(SIGNUP_PASSWORD_CHECK)).toBe(await shape('users_password_hash_format_ck'));
    await request(randomUUID(), `now() + interval '1 hour'`, HASH);
    await request(randomUUID(), `now() + interval '1 hour'`, null);
    await expect(fail(request(randomUUID(), `now() + interval '1 hour'`, 'motdepasse'))).resolves.toMatchObject({ code: '23514', constraint: SIGNUP_PASSWORD_CHECK });
    // partial rows are accepted, a row with no fingerprint is refused (23514), the format and the UNIQUEs still hold
    await grant(randomUUID(), H('a'), null);
    await grant(randomUUID(), null, H('b'));
    await grant(randomUUID(), null, H('c'));
    await grant(randomUUID(), null, H('d'), 'k2');
    await expect(fail(grant(randomUUID(), null, null))).resolves.toMatchObject({ code: '23514', constraint: TRIAL_ONE_FINGERPRINT_CHECK });
    await expect(fail(grant(randomUUID(), 'pas-hex', null))).resolves.toMatchObject({ code: '23514' });
    await expect(fail(grant(randomUUID(), H('a'), null))).resolves.toMatchObject({ code: '23505', constraint: 'trial_grants_phone_uq' });
    await expect(fail(grant(randomUUID(), null, H('b')))).resolves.toMatchObject({ code: '23505', constraint: 'trial_grants_email_uq' });
    await db.query(`DELETE FROM trial_grants`);
    await db.query(`DELETE FROM signup_requests`);
  });

  it('D-13 : two cycles up, down, up lose nothing (live hash identical, expired not copied, NULL fingerprints back, no UNIQUE collision)', async () => {
    const live = randomUUID();
    const expired = randomUUID();
    const noHash = randomUUID();
    await request(live, `now() + interval '1 hour'`, HASH);
    await request(expired, `now() - interval '1 hour'`, HASH);
    await request(noHash, `now() + interval '1 hour'`, null);
    const noPhone = randomUUID();
    const noEmail = randomUUID();
    const noPhone2 = randomUUID();
    const full = randomUUID();
    await grant(noPhone, null, H('1'));
    await grant(noPhone2, null, H('2')); // a second NULL phone must not collide with the first at the down
    await grant(noEmail, H('3'), null);
    await grant(full, H('4'), H('5'));
    const before = await rows(`SELECT id, phone_hmac, email_hmac FROM trial_grants ORDER BY id`);

    for (let cycle = 1; cycle <= 2; cycle++) {
      const undone = await undoThrough(ds, NAME);
      expect(undone).toEqual([NAME]);
      // down: the column and the at-least-one CHECK are gone, NOT NULL is back
      expect(await column('signup_requests', 'password_hash')).toBeUndefined();
      expect(await column('trial_grants', 'phone_hmac')).toMatchObject({ is_nullable: 'NO' });
      expect(await column('trial_grants', 'email_hmac')).toMatchObject({ is_nullable: 'NO' });
      expect(await one(`SELECT 1 AS x FROM pg_constraint WHERE conname = $1`, [TRIAL_ONE_FINGERPRINT_CHECK])).toBeUndefined();
      // copies: the live hash only; the partial rows only, flagged
      expect(await rows(`SELECT id, password_hash FROM ${PASSWORD_BACKUP_SCHEMA}.signup_requests_password`)).toEqual([{ id: live, password_hash: HASH }]);
      const partial = await rows(`SELECT id, phone_was_null, email_was_null FROM ${TRIAL_BACKUP_SCHEMA}.trial_grants_partial ORDER BY id`);
      expect(partial).toEqual(
        [
          { id: noPhone, phone_was_null: true, email_was_null: false },
          { id: noPhone2, phone_was_null: true, email_was_null: false },
          { id: noEmail, phone_was_null: false, email_was_null: true },
        ].sort((a, b) => (a.id < b.id ? -1 : 1)),
      );
      // every fingerprint is a real one (HMAC_HEX_RE), distinct per row, and the untouched ones keep their value
      const down = await rows(`SELECT id, phone_hmac, email_hmac FROM trial_grants`);
      expect(down).toHaveLength(4);
      const all = down.flatMap((r) => [r.phone_hmac, r.email_hmac]) as string[];
      for (const f of all) expect(f).toMatch(new RegExp(HMAC_HEX_RE));
      expect(new Set(all).size).toBe(8);
      expect(down.find((r) => r.id === noPhone)).toMatchObject({ email_hmac: H('1') });
      expect(down.find((r) => r.id === noEmail)).toMatchObject({ phone_hmac: H('3') });
      expect(down.find((r) => r.id === full)).toMatchObject({ phone_hmac: H('4'), email_hmac: H('5') });
      // a trial is never blocked by the random fingerprints: a new identity inserts
      const probe = randomUUID();
      await grant(probe, H('e'), H('f'));
      await db.query(`DELETE FROM trial_grants WHERE id = $1`, [probe]);

      expect(await rerun()).toEqual([NAME]);
      expect(await rows(`SELECT id, password_hash FROM signup_requests ORDER BY id`)).toEqual(
        [
          { id: live, password_hash: HASH },
          { id: expired, password_hash: null },
          { id: noHash, password_hash: null },
        ].sort((a, b) => (a.id < b.id ? -1 : 1)),
      );
      expect(await rows(`SELECT id, phone_hmac, email_hmac FROM trial_grants ORDER BY id`)).toEqual(before);
      expect(await exists(PASSWORD_BACKUP_SCHEMA, 'signup_requests_password')).toBe(false);
      expect(await exists(TRIAL_BACKUP_SCHEMA, 'trial_grants_partial')).toBe(false);
      expect(await one(`SELECT 1 AS x FROM pg_namespace WHERE nspname IN ($1, $2)`, [PASSWORD_BACKUP_SCHEMA, TRIAL_BACKUP_SCHEMA])).toBeUndefined();
      expect(await executedFrom()).toEqual([NAME]);
      // the shape CHECK is back after the up (a hash without the `$algorithm$` shape is refused)
      expect(await fail(db.query(`UPDATE signup_requests SET password_hash = 'x' WHERE id = $1`, [live]))).toMatchObject({ code: '23514' });
    }
  });

  it('D-13 : a down finding a copy already there refuses and changes nothing; each copy alone is enough to refuse', async () => {
    await db.query(`DELETE FROM trial_grants`);
    await db.query(`DELETE FROM signup_requests`);
    const keepReq = randomUUID();
    const keepGrant = randomUUID();
    await request(keepReq, `now() + interval '1 hour'`, HASH);
    await grant(keepGrant, null, H('6'));
    for (const copy of [`${PASSWORD_BACKUP_SCHEMA}.signup_requests_password`, `${TRIAL_BACKUP_SCHEMA}.trial_grants_partial`]) {
      const [schema] = copy.split('.');
      await db.query(`CREATE SCHEMA IF NOT EXISTS ${schema}`);
      await db.query(`CREATE TABLE ${copy} (id uuid)`);
      await expect(ds.undoLastMigration({ transaction: 'each' })).rejects.toThrow(/existe deja/);
      expect(await column('trial_grants', 'phone_hmac')).toMatchObject({ is_nullable: 'YES' });
      expect(await column('signup_requests', 'password_hash')).toMatchObject({ is_nullable: 'YES' });
      expect((await executedMigrations(ds)).slice(-1)).toEqual([NAME]);
      // the rows are intact: hash kept, partial fingerprint still NULL
      expect(await rows(`SELECT id, password_hash FROM signup_requests`)).toEqual([{ id: keepReq, password_hash: HASH }]);
      expect(await rows(`SELECT id, phone_hmac, email_hmac FROM trial_grants`)).toEqual([{ id: keepGrant, phone_hmac: null, email_hmac: H('6') }]);
      await db.query(`DROP TABLE ${copy}`);
      await db.query(`DROP SCHEMA ${schema}`);
    }
    await db.query(`DELETE FROM trial_grants`);
    await db.query(`DELETE FROM signup_requests`);
  });

  it('D-13 : the up takes back the ids that still exist only (a request purged or a grant erased between down and up is not recreated)', async () => {
    await db.query(`DELETE FROM trial_grants`);
    await db.query(`DELETE FROM signup_requests`);
    const live = randomUUID();
    const gone = randomUUID();
    const kept = randomUUID();
    const erased = randomUUID();
    await request(live, `now() + interval '1 hour'`, HASH);
    await request(gone, `now() + interval '1 hour'`, HASH);
    await grant(kept, null, H('7'));
    await grant(erased, H('8'), null);
    await undoThrough(ds, NAME);
    await db.query(`DELETE FROM signup_requests WHERE id = $1`, [gone]);
    await db.query(`DELETE FROM trial_grants WHERE id = $1`, [erased]);
    await rerun();
    expect(await rows(`SELECT id FROM signup_requests`)).toEqual([{ id: live }]);
    expect(await rows(`SELECT id, phone_hmac, email_hmac FROM trial_grants`)).toEqual([{ id: kept, phone_hmac: null, email_hmac: H('7') }]);
  });

  it('D-13 : a real fingerprint written between the down and the up is kept; the NULL comes back only where the random value is still there', async () => {
    await db.query(`DELETE FROM trial_grants`);
    const written = randomUUID();
    const untouched = randomUUID();
    await grant(written, null, H('a'));
    await grant(untouched, H('b'), null);
    await undoThrough(ds, NAME);
    const random = await one(`SELECT phone_hmac FROM trial_grants WHERE id = $1`, [written]);
    expect(random.phone_hmac).toMatch(new RegExp(HMAC_HEX_RE));
    // the number is proven in the meantime (the code of before 028 wrote a real fingerprint over the random one)
    await db.query(`UPDATE trial_grants SET phone_hmac = $2 WHERE id = $1`, [written, H('c')]);
    await rerun();
    expect(await rows(`SELECT id, phone_hmac, email_hmac FROM trial_grants ORDER BY id`)).toEqual(
      [
        { id: written, phone_hmac: H('c'), email_hmac: H('a') },
        { id: untouched, phone_hmac: H('b'), email_hmac: null },
      ].sort((a, b) => (a.id < b.id ? -1 : 1)),
    );
  });

  it('D-13 : a live request with its hash and a partial grant cross a down and an up of 027 between the down and the up of 028', async () => {
    await db.query(`DELETE FROM trial_grants`);
    await db.query(`DELETE FROM signup_requests`);
    const live = randomUUID();
    const partial = randomUUID();
    await request(live, `now() + interval '1 hour'`, HASH);
    await grant(partial, null, H('9'));
    const undone = await undoThrough(ds, 'SignupTrialTables1761500000027');
    expect(undone).toEqual(['SignupTrialTables1761500000027', NAME]);
    expect(await rerun()).toEqual(undone);
    expect(await rows(`SELECT id, phone_hmac, email_hmac FROM trial_grants`)).toEqual([{ id: partial, phone_hmac: null, email_hmac: H('9') }]);
    expect(await rows(`SELECT id, password_hash FROM signup_requests`)).toEqual([{ id: live, password_hash: HASH }]);
  });

  itTwoRoles('D-13 : the application role cannot read the copies the down leaves (hashes and fingerprints stay with the owner: 42501)', async () => {
    await request(randomUUID(), `now() + interval '1 hour'`, HASH);
    await grant(randomUUID(), null, H('d'));
    await undoThrough(ds, NAME);
    const app = new Client({ connectionString: appUrl(TEST_DB) });
    await app.connect();
    try {
      await expect(fail(app.query(`SELECT * FROM ${PASSWORD_BACKUP_SCHEMA}.signup_requests_password`))).resolves.toMatchObject({ code: '42501' });
      await expect(fail(app.query(`SELECT * FROM ${TRIAL_BACKUP_SCHEMA}.trial_grants_partial`))).resolves.toMatchObject({ code: '42501' });
    } finally {
      await app.end();
    }
    await rerun();
  });
});
