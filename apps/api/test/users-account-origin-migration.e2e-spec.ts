/**
 * DI-06 (ADR-022, `auth-mot-de-passe` 0.3.0 `x-data.migration_032`): migration 1761500000032 (UsersAccountOrigin).
 * Fill by the predicate in force (a site account, an imported account, an invited account with a proved number), trigger active after every up,
 * two cycles down/up (an imported account whose address is proved after 032 stays `hors_site`), pre-existing copy refused at the down.
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { ACCOUNT_ORIGIN_CHECK, ACCOUNT_ORIGIN_COPY, ACCOUNT_ORIGIN_TRIGGER, USERS_BACKUP_SCHEMA } from '../src/database/migrations/1761500000032-UsersAccountOrigin';
import { RESET_SQL } from './db-harness';
import { undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const NAME = 'UsersAccountOrigin1761500000032';
/** Migrations executed after 032 (undone and replayed with it by `undoThrough`); each has its own up/down/up test. */
const LATER = ['RetentionIndexes1761500000033', 'Parcours1761500000034', 'ParcoursImpactContributors1761500000035', 'ParcoursImpactFreezes1761500000036'];
let db: Client;
let ds: DataSource;
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const exists = async (t: string) => !!(await one(`SELECT to_regclass($1) AS t`, [t])).t;
const hasColumn = async () => !!(await one(`SELECT 1 AS x FROM information_schema.columns WHERE table_schema = 'public' AND table_name = 'users' AND column_name = 'account_origin'`));
const triggerOn = async () => !!(await one(`SELECT 1 AS x FROM pg_trigger WHERE tgname = $1 AND NOT tgisinternal`, [ACCOUNT_ORIGIN_TRIGGER]));
const origin = async (id: string) => (await one(`SELECT account_origin AS o FROM users WHERE id = $1`, [id])).o as string;
const rerun = async () => (await ds.runMigrations({ transaction: 'each' })).map((m: { name: string }) => m.name);
/** SQLSTATE of a failing statement (the server speaks French: a message is never asserted). */
const fail = async (p: Promise<unknown>): Promise<string | undefined> => {
  try {
    await p;
    return undefined;
  } catch (e) {
    return (e as { code?: string }).code;
  }
};
let n = 0;
/** A user row as written before the column exists (or with the default after the up): proof of the number and of the address as given. */
async function user(phoneProved: boolean, emailProved: boolean, hasEmail = emailProved): Promise<string> {
  const id = randomUUID();
  n += 1;
  await db.query(`INSERT INTO users (id, phone, email, phone_verified_at, email_verified_at) VALUES ($1, $2, $3, $4, $5)`, [
    id,
    `+2376990${String(n).padStart(5, '0')}`,
    hasEmail ? `u${n}@example.org` : null,
    phoneProved ? new Date() : null,
    emailProved ? new Date() : null,
  ]);
  return id;
}

/** A site account as `email/verify` writes it once the column exists (marker in the INSERT). */
async function siteUser(): Promise<string> {
  const id = await user(false, true);
  await db.query(`DELETE FROM users WHERE id = $1`, [id]);
  n += 1;
  await db.query(`INSERT INTO users (id, phone, email, email_verified_at, account_origin) VALUES ($1, $2, $3, now(), 'site')`, [id, `+2376990${String(n).padStart(5, '0')}`, `u${n}@example.org`]);
  return id;
}

beforeAll(async () => {
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { createDataSource, runMigrations } = require('../src/database/data-source');
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await db.query(`DROP SCHEMA IF EXISTS ${USERS_BACKUP_SCHEMA} CASCADE`); // the shared harness does not know this schema (request to QA-06)
  await runMigrations(TEST_DB);
  ds = createDataSource(TEST_DB);
  await ds.initialize();
});
afterAll(async () => {
  await db?.query(`DROP SCHEMA IF EXISTS ${USERS_BACKUP_SCHEMA} CASCADE`);
  await ds?.destroy();
  await db?.end();
});

describe('migration 032 UsersAccountOrigin', () => {
  it('fill = the predicate in force: only (number not proved AND address proved) becomes site; the rest keeps hors_site', async () => {
    await undoThrough(ds, NAME);
    const site = await user(false, true);
    const imported = await user(false, false);
    const both = await user(true, true);
    const phoneOnly = await user(true, false);
    expect(await hasColumn()).toBe(false);
    expect(await rerun()).toEqual([NAME, ...LATER]);
    expect(await origin(site)).toBe('site');
    expect(await origin(imported)).toBe('hors_site');
    expect(await origin(both)).toBe('hors_site');
    expect(await origin(phoneOnly)).toBe('hors_site');
    expect(await one(`SELECT is_nullable AS n, column_default AS d FROM information_schema.columns WHERE table_name = 'users' AND column_name = 'account_origin'`)).toEqual({ n: 'NO', d: "'hors_site'::text" });
    await db.query(`DELETE FROM users`);
  });

  it('the trigger refuses any change of value in both directions, lets other columns and a same-value write through; the CHECK refuses a bad value', async () => {
    const site = await siteUser();
    const imported = await user(false, false, true);
    expect(await triggerOn()).toBe(true);
    expect(await fail(db.query(`UPDATE users SET account_origin = 'hors_site' WHERE id = $1`, [site]))).toBe('23000');
    expect(await fail(db.query(`UPDATE users SET account_origin = 'site' WHERE id = $1`, [imported]))).toBe('23000');
    expect(await origin(site)).toBe('site');
    expect(await origin(imported)).toBe('hors_site');
    await db.query(`UPDATE users SET account_origin = 'site', full_name = 'Autre' WHERE id = $1`, [site]); // same value: allowed
    await db.query(`UPDATE users SET full_name = 'Autre 2', email_verified_at = now() WHERE id = $1`, [imported]); // proof written later: origin untouched
    expect(await origin(imported)).toBe('hors_site');
    expect(await fail(db.query(`INSERT INTO users (phone, account_origin) VALUES ('+237699099999', 'inconnu')`))).toBe('23514');
    expect((await one(`SELECT pg_get_constraintdef(oid) AS d FROM pg_constraint WHERE conname = $1`, [ACCOUNT_ORIGIN_CHECK])).d).toMatch(/site.*hors_site/);
    await db.query(`DELETE FROM users`);
  });

  it('two cycles down/up: the site account stays site; an imported account whose address is proved AFTER 032 stays hors_site; trigger active after each up', async () => {
    const site = await siteUser();
    const imported = await user(false, false, true);
    await db.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [imported]); // BE-MDP-04bis: the reset proves the address, the origin stays
    const created = await user(true, false);
    expect(await origin(imported)).toBe('hors_site');
    for (let cycle = 1; cycle <= 2; cycle++) {
      expect(await undoThrough(ds, NAME)).toEqual([NAME, ...LATER]);
      expect(await hasColumn()).toBe(false);
      expect(await triggerOn()).toBe(false);
      expect((await one(`SELECT count(*)::int AS n FROM pg_proc WHERE proname = 'users_account_origin_immutable'`)).n).toBe(0);
      expect((await one(`SELECT array_agg(id::text) AS ids FROM ${ACCOUNT_ORIGIN_COPY}`)).ids).toEqual([site]);
      expect((await one(`SELECT count(*)::int AS n FROM users`)).n).toBe(3); // nothing lost
      expect(await rerun()).toEqual([NAME, ...LATER]);
      expect(await origin(site)).toBe('site');
      expect(await origin(imported)).toBe('hors_site'); // the predicate alone would say site now
      expect(await origin(created)).toBe('hors_site');
      expect(await triggerOn()).toBe(true);
      expect(await fail(db.query(`UPDATE users SET account_origin = 'hors_site' WHERE id = $1`, [site]))).toBe('23000');
      expect(await exists(ACCOUNT_ORIGIN_COPY)).toBe(false);
      expect(await one(`SELECT 1 AS x FROM pg_namespace WHERE nspname = $1`, [USERS_BACKUP_SCHEMA])).toBeUndefined();
    }
    await db.query(`DELETE FROM users`);
  });

  it('a site account created while the down is in effect (old code, predicate true) is site after the up; an older imported account proved meanwhile is not', async () => {
    const old = await user(false, false, true);
    const site = await siteUser();
    await undoThrough(ds, NAME);
    const during = await user(false, true); // email/verify of the code of the return
    const duringImported = await user(false, false); // never matches the predicate
    await db.query(`UPDATE users SET email_verified_at = now() WHERE id = $1`, [old]);
    await rerun();
    expect(await origin(site)).toBe('site');
    expect(await origin(during)).toBe('site');
    expect(await origin(duringImported)).toBe('hors_site');
    expect(await origin(old)).toBe('hors_site');
    await db.query(`DELETE FROM users`);
  });

  it('a down finding the copy already there refuses, nothing changed (column, trigger, rows)', async () => {
    const site = await siteUser();
    for (let i = 0; i < LATER.length; i++) await ds.undoLastMigration({ transaction: 'each' }); // the later migrations first (036 to 033): 032 must be the last one executed for this check
    await db.query(`CREATE SCHEMA IF NOT EXISTS ${USERS_BACKUP_SCHEMA}`);
    await db.query(`CREATE TABLE ${ACCOUNT_ORIGIN_COPY} (id uuid)`);
    await expect(ds.undoLastMigration({ transaction: 'each' })).rejects.toThrow(/existe deja/);
    expect(await hasColumn()).toBe(true);
    expect(await triggerOn()).toBe(true);
    expect(await origin(site)).toBe('site');
    expect((await db.query(`SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 1`)).rows[0].name).toBe(NAME);
    await db.query(`DROP SCHEMA ${USERS_BACKUP_SCHEMA} CASCADE`);
    expect(await rerun()).toEqual(LATER);
    await db.query(`DELETE FROM users`);
  });

  it('the up takes the copy back for the ids that still exist (a deleted user is not recreated) and keeps the schema when another copy lives in it', async () => {
    const kept = await siteUser();
    const gone = await siteUser();
    await undoThrough(ds, NAME);
    await db.query(`DELETE FROM users WHERE id = $1`, [gone]);
    await db.query(`CREATE TABLE ${USERS_BACKUP_SCHEMA}.other_copy (id int)`);
    await rerun();
    expect(await origin(kept)).toBe('site');
    expect(await one(`SELECT 1 AS x FROM users WHERE id = $1`, [gone])).toBeUndefined();
    expect(await exists(`${USERS_BACKUP_SCHEMA}.other_copy`)).toBe(true);
    await db.query(`DROP SCHEMA ${USERS_BACKUP_SCHEMA} CASCADE`);
    await db.query(`DELETE FROM users`);
  });
});
