/**
 * EF-ABO-01, ADR-017 D1/D6 (B-01): migration 1761500000021 PaymentAggregators.
 * Reversible (up, down, up) without loss, filling of payments.connector / connector_version / country, the two indexes,
 * immutability of submitted versions, secrets and tests by trigger, and the rights of the application role.
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { PAYMENT_AGGREGATOR_TABLES, PAYMENT_BACKUP_SCHEMA } from '../src/database/migrations/1761500000021-PaymentAggregators';
import { itTwoRoles, RESET_SQL } from './db-harness';
import { executedMigrations, undoThrough } from './migration-steps';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const TARGET = 'PaymentAggregators1761500000021';

let db: Client;
let ds: DataSource;

const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];
const tableIn = async (schema: string, t: string) => !!(await one(`SELECT to_regclass($1) AS t`, [`${schema}.${t}`])).t;
const col = async (t: string, c: string) =>
  (await one(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_schema = 'public' AND table_name = $1 AND column_name = $2`, [t, c])).n === 1;
const refused = async (sql: string, p: unknown[], re: RegExp) => {
  await expect(db.query(sql, p)).rejects.toThrow(re);
};

async function newPayment(over: { payer_type?: string; payer_id: string; raw?: object; ref?: string | null }) {
  const id = randomUUID();
  await db.query(
    `INSERT INTO payments (id, payer_type, payer_id, plan, amount_minor, currency, method, status, provider_ref, raw) VALUES ($1, $2, $3, 'pro', 2500, 'XAF', 'orange_money', 'confirme', $4, $5)`,
    [id, over.payer_type ?? 'user', over.payer_id, over.ref ?? null, JSON.stringify(over.raw ?? {})],
  );
  return id;
}

async function newAggregator(code = `agg${randomUUID().slice(0, 8)}`) {
  const id = randomUUID();
  await db.query(`INSERT INTO payment_aggregators (id, code, label, source) VALUES ($1, $2, 'Agregateur', 'vide')`, [id, code]);
  return id;
}

async function newVersion(aggregator: string, v: number, editors: string[] = []) {
  const id = randomUUID();
  const list = editors.length ? editors : [randomUUID()];
  await db.query(
    `INSERT INTO payment_aggregator_versions (id, aggregator_id, version, descriptor, mode, created_by, editors) VALUES ($1, $2, $3, '{"base_url":"https://x.example"}', 'integration', $4, $5)`,
    [id, aggregator, v, list[0], list],
  );
  return id;
}

const HASH = 'a'.repeat(64);
const submit = (id: string) => db.query(`UPDATE payment_aggregator_versions SET state = 'soumise', sha256 = $2, integrity = 'hmac', integrity_kid = 'k1', submitted_at = now() WHERE id = $1`, [id, HASH]);

beforeAll(async () => {
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { createDataSource, runMigrations } = require('../src/database/data-source');
  /* eslint-enable @typescript-eslint/no-var-requires */
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  // The shared reset (db-harness.ts) only knows rf_backup: a copy left by an interrupted run must not come back.
  await db.query(`DROP SCHEMA IF EXISTS ${PAYMENT_BACKUP_SCHEMA} CASCADE`);
  await runMigrations(TEST_DB);
  ds = createDataSource(TEST_DB);
  await ds.initialize();
});

afterAll(async () => {
  await ds?.destroy();
  await db?.end();
});

describe('EF-ABO-01 migration PaymentAggregators: up, down, up without loss', () => {
  it('creates the seven tables, the index of ADR-017 D1 and D6, and the singleton rows', async () => {
    for (const t of PAYMENT_AGGREGATOR_TABLES) expect(await tableIn('public', t)).toBe(true);
    const idx = (await db.query(`SELECT indexname, indexdef FROM pg_indexes WHERE schemaname = 'public'`)).rows as Array<{ indexname: string; indexdef: string }>;
    const def = (n: string) => idx.find((i) => i.indexname === n)?.indexdef ?? '';
    expect(def('payment_aggregator_versions_uq')).toMatch(/UNIQUE|payment_aggregator_versions/);
    expect(def('payment_aggregator_secrets_uq')).toBeDefined();
    expect(def('payment_routes_lookup_idx')).toMatch(/\(country, method\) WHERE \(enabled AND \(deleted_at IS NULL\)\)/);
    expect(def('payment_aggregator_tests_ran_idx')).toMatch(/\(aggregator_id, ran_at\)/);
    expect(def('payments_connector_ref_idx')).toMatch(/\(connector, provider_ref\) WHERE \(provider_ref IS NOT NULL\)/);
    expect(def('payments_connector_created_idx')).toMatch(/\(connector, created_at\)/);
    for (const c of ['payment_aggregator_versions_uq', 'payment_aggregator_secrets_uq']) {
      expect((await one(`SELECT contype FROM pg_constraint WHERE conname = $1`, [c])).contype).toBe('u');
    }
    expect((await one(`SELECT generation::int AS g FROM payment_config_state`)).g).toBe(0);
    expect((await one(`SELECT count(*)::int AS n FROM payment_routing_settings`)).n).toBe(1);
    expect((await one(`SELECT breaker_window_s, initiate_budget_s FROM payment_routing_settings`))).toEqual({ breaker_window_s: 300, initiate_budget_s: 25 });
  });

  it('every table carries the synchronisation fields and its trigger', async () => {
    for (const t of PAYMENT_AGGREGATOR_TABLES) {
      for (const c of ['created_at', 'updated_at', 'deleted_at', 'sync_version', 'client_rev']) expect(await col(t, c)).toBe(true);
      expect((await one(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgrelid = $1::regclass AND tgname = $2`, [t, `${t}_sync_version`])).n).toBe(1);
    }
    const before = (await one(`SELECT sync_version FROM payment_config_state`)).sync_version;
    await db.query(`UPDATE payment_config_state SET generation = generation + 1`);
    expect((await one(`SELECT sync_version FROM payment_config_state`)).sync_version).toBeGreaterThan(before);
    await db.query(`UPDATE payment_config_state SET generation = 0`);
  });

  it('fills the new payment columns from raw and from the payer account, then undoes without loss and redoes', async () => {
    // Back to the state before the migration, with real payments.
    const undone = await undoThrough(ds, TARGET);
    expect(await executedMigrations(ds)).not.toContain(TARGET);
    expect(await tableIn('public', 'payment_aggregators')).toBe(false);
    expect(await col('payments', 'connector')).toBe(false);

    const user = randomUUID();
    const org = randomUUID();
    await db.query(`INSERT INTO users (id, phone, country) VALUES ($1, $2, 'SN')`, [user, `+22177${Math.floor(Math.random() * 1e7)}`]);
    await db.query(`INSERT INTO organisations (id, name, country) VALUES ($1, 'Coop', 'CI')`, [org]);
    const p1 = await newPayment({ payer_id: user, ref: 'ref-1', raw: { connector: 'nokash', connector_version: 3 } });
    const p2 = await newPayment({ payer_type: 'organisation', payer_id: org, raw: { connector: 'camp' } });
    const p3 = await newPayment({ payer_id: randomUUID(), raw: { events: [] } }); // unknown payer, no connector

    const done = await ds.runMigrations({ transaction: 'each' });
    expect(done.map((m) => m.name)).toEqual(undone);
    const rows = (await db.query(`SELECT id, connector, connector_version, country FROM payments WHERE id = ANY($1)`, [[p1, p2, p3]])).rows;
    const by = Object.fromEntries(rows.map((r) => [r.id, r]));
    expect(by[p1]).toMatchObject({ connector: 'nokash', connector_version: 3, country: 'SN' });
    expect(by[p2]).toMatchObject({ connector: 'camp', connector_version: null, country: 'CI' });
    expect(by[p3]).toMatchObject({ connector: null, connector_version: null, country: null });

    // New state worth keeping: a payment written by the new code (columns only) and an aggregator with a secret.
    const p4 = randomUUID();
    await db.query(
      `INSERT INTO payments (id, payer_type, payer_id, amount_minor, currency, method, connector, connector_version, country) VALUES ($1, 'user', $2, 2500, 'XAF', 'mtn_momo', 'nokash', 7, 'CM')`,
      [p4, randomUUID()],
    );
    const agg = await newAggregator('nokash');
    const ver = await newVersion(agg, 1);
    await db.query(
      `INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, version_id, envelope, kid, hint) VALUES ($1, $2, 'i_space_key', 1, $3, 'rfsb1.k1.a.b.c.d', 'k1', 'abcd')`,
      [randomUUID(), agg, ver],
    );

    // A payment whose column and raw disagree (written by the new code after a reroute): the column wins in raw on the way down.
    const p5 = randomUUID();
    await db.query(`INSERT INTO payments (id, payer_type, payer_id, amount_minor, currency, method, connector, raw) VALUES ($1, 'user', $2, 2500, 'XAF', 'mtn_momo', 'nokash2', '{"connector":"old"}')`, [p5, randomUUID()]);
    const again = await undoThrough(ds, TARGET);
    // Down: columns gone, what they knew is back in raw (nothing lost).
    expect(await col('payments', 'connector')).toBe(false);
    expect(await col('payments', 'country')).toBe(false);
    const raws = Object.fromEntries((await db.query(`SELECT id, raw FROM payments WHERE id = ANY($1)`, [[p1, p2, p3, p4]])).rows.map((r) => [r.id, r.raw]));
    expect(raws[p1]).toEqual({ connector: 'nokash', connector_version: 3, country: 'SN' });
    expect(raws[p2]).toEqual({ connector: 'camp', country: 'CI' });
    expect(raws[p3]).toEqual({ events: [] });
    expect(raws[p4]).toEqual({ connector: 'nokash', connector_version: 7, country: 'CM' });
    expect((await one(`SELECT raw->>'connector' AS c FROM payments WHERE id = $1`, [p5])).c).toBe('nokash2');
    // Tables are kept in the backup schema (no secret lost), no index nor trigger function left behind.
    for (const t of PAYMENT_AGGREGATOR_TABLES) {
      expect(await tableIn('public', t)).toBe(false);
      expect(await tableIn(PAYMENT_BACKUP_SCHEMA, t)).toBe(true);
    }
    expect((await one(`SELECT count(*)::int AS n FROM pg_proc WHERE proname LIKE 'rf_payment_%'`)).n).toBe(0);
    expect((await one(`SELECT count(*)::int AS n FROM pg_indexes WHERE indexname LIKE 'payments_connector_%'`)).n).toBe(0);

    await ds.runMigrations({ transaction: 'each' });
    expect(again.length).toBeGreaterThanOrEqual(1);
    const back = (await db.query(`SELECT id, connector, connector_version, country FROM payments WHERE id = ANY($1)`, [[p1, p2, p4]])).rows;
    expect(Object.fromEntries(back.map((r) => [r.id, r]))[p4]).toMatchObject({ connector: 'nokash', connector_version: 7, country: 'CM' });
    expect((await one(`SELECT count(*)::int AS n FROM payment_aggregator_secrets WHERE name = 'i_space_key' AND hint = 'abcd'`)).n).toBe(1);
    expect((await one(`SELECT code FROM payment_aggregators WHERE id = $1`, [agg])).code).toBe('nokash');
    expect(await tableIn(PAYMENT_BACKUP_SCHEMA, 'payment_aggregators')).toBe(false);
    // Singletons were restored, not duplicated.
    expect((await one(`SELECT count(*)::int AS n FROM payment_config_state`)).n).toBe(1);
    expect((await one(`SELECT count(*)::int AS n FROM payment_routing_settings`)).n).toBe(1);
    // The triggers are back: a submitted version is still immutable after the round trip.
    await submit(ver);
    await refused(`UPDATE payment_aggregator_versions SET descriptor = '{}' WHERE id = $1`, [ver], /immuable/);
  });

  it('the index payments_connector_ref_idx is usable for the lookup by connector and reference (N11)', async () => {
    await db.query(`SET enable_seqscan = off`);
    const plan = (await db.query(`EXPLAIN SELECT id FROM payments WHERE connector = 'nokash' AND provider_ref = 'ref-1'`)).rows.map((r) => r['QUERY PLAN']).join('\n');
    await db.query(`RESET enable_seqscan`);
    expect(plan).toMatch(/payments_connector_ref_idx/);
  });
});

describe('EF-ABO-01 / RG-PAR-04 immutability by trigger', () => {
  it('a version is created as a draft only, and a draft stays editable', async () => {
    const agg = await newAggregator();
    await refused(
      `INSERT INTO payment_aggregator_versions (id, aggregator_id, version, state, descriptor, created_by, editors) VALUES ($1, $2, 1, 'active', '{}', $3, ARRAY[$3]::uuid[])`,
      [randomUUID(), agg, randomUUID()],
      /nait en brouillon/,
    );
    const v = await newVersion(agg, 1);
    await db.query(`UPDATE payment_aggregator_versions SET descriptor = '{"base_url":"https://y.example"}', mode = 'production' WHERE id = $1`, [v]);
  });

  it('a submitted version refuses any change of its content, and its deletion', async () => {
    const agg = await newAggregator();
    const v = await newVersion(agg, 1);
    await submit(v);
    for (const set of [`descriptor = '{}'`, `mode = 'production'`, `params = '{"a":"b"}'`, `secret_generations = '{"k":2}'`, `sha256 = '${'b'.repeat(64)}'`, `version = 9`]) {
      await refused(`UPDATE payment_aggregator_versions SET ${set} WHERE id = $1`, [v], /immuable/);
    }
    await refused(`DELETE FROM payment_aggregator_versions WHERE id = $1`, [v], /immuable/);
    await refused(`TRUNCATE payment_aggregator_versions CASCADE`, [], /TRUNCATE refuse/);
    // The rewrap may change integrity and its key id.
    await db.query(`UPDATE payment_aggregator_versions SET integrity = 'hmac2', integrity_kid = 'k2' WHERE id = $1`, [v]);
  });

  it('follows the state graph, and only a person who did not write the version approves it (four eyes)', async () => {
    const author = randomUUID();
    const editor = randomUUID();
    const reviewer = randomUUID();
    const agg = await newAggregator();
    const v = await newVersion(agg, 1, [author, editor]);
    await refused(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2 WHERE id = $1`, [v, reviewer], /transition brouillon -> approuvee/);
    await refused(`UPDATE payment_aggregator_versions SET state = 'soumise' WHERE id = $1`, [v], /sans empreinte/);
    await submit(v);
    await refused(`UPDATE payment_aggregator_versions SET state = 'approuvee' WHERE id = $1`, [v], /quatre yeux/);
    await refused(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2 WHERE id = $1`, [v, author], /quatre yeux/);
    await refused(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2 WHERE id = $1`, [v, editor], /quatre yeux/);
    await refused(`UPDATE payment_aggregator_versions SET state = 'active' WHERE id = $1`, [v], /transition soumise -> active/);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2, approved_at = now() WHERE id = $1`, [v, reviewer]);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'active', activated_at = now() WHERE id = $1`, [v]);
    await refused(`UPDATE payment_aggregator_versions SET state = 'brouillon' WHERE id = $1`, [v], /transition active -> brouillon/);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'retiree', retired_at = now() WHERE id = $1`, [v]);
    // A retired version comes back only through a new approval (never straight to active).
    await refused(`UPDATE payment_aggregator_versions SET state = 'active' WHERE id = $1`, [v], /transition retiree -> active/);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2 WHERE id = $1`, [v, randomUUID()]);
  });

  it('M1: after submission the authors, the soft delete, the approval and the review trail cannot be rewritten; an approved version is never edited again', async () => {
    const author = randomUUID();
    const reviewer = randomUUID();
    const agg = await newAggregator();
    const v = await newVersion(agg, 1, [author, randomUUID()]);
    await submit(v);
    // editors cannot be emptied (then approved by an editor), nor deleted_at set.
    await refused(`UPDATE payment_aggregator_versions SET editors = '{}' WHERE id = $1`, [v], /immuable/);
    await refused(`UPDATE payment_aggregator_versions SET deleted_at = now() WHERE id = $1`, [v], /immuable/);
    await refused(`UPDATE payment_aggregator_versions SET submitted_at = now() WHERE id = $1`, [v], /immuable/);
    // reviews move only with a state change; approval cannot be written without the transition.
    await refused(`UPDATE payment_aggregator_versions SET reviews = '[{"x":1}]' WHERE id = $1`, [v], /revues/);
    await refused(`UPDATE payment_aggregator_versions SET approved_by = $2, approved_at = now() WHERE id = $1`, [v, reviewer], /approbation/);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2, approved_at = now(), reviews = '[{"x":1}]' WHERE id = $1`, [v, reviewer]);
    // approved: approved_by cannot be rewritten without a state change; the version cannot go back to draft (descriptor swap, old approval kept).
    await refused(`UPDATE payment_aggregator_versions SET approved_by = $2 WHERE id = $1`, [v, randomUUID()], /approbation/);
    await refused(`UPDATE payment_aggregator_versions SET approved_at = now() WHERE id = $1`, [v], /approbation/);
    await refused(`UPDATE payment_aggregator_versions SET state = 'brouillon' WHERE id = $1`, [v], /transition approuvee -> brouillon/);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'active', activated_at = now() WHERE id = $1`, [v]);
    await refused(`UPDATE payment_aggregator_versions SET deleted_at = now() WHERE id = $1`, [v], /immuable/);
    // unsigned beyond the draft is refused by a constraint (M4).
    await refused(`UPDATE payment_aggregator_versions SET integrity = NULL WHERE id = $1`, [v], /payment_aggregator_versions_signed_ck/);
    await refused(`UPDATE payment_aggregator_versions SET integrity_kid = NULL WHERE id = $1`, [v], /payment_aggregator_versions_signed_ck/);
  });

  it('M1: a version cannot be created without an author, nor with an author who is not among its editors', async () => {
    const agg = await newAggregator();
    await refused(`INSERT INTO payment_aggregator_versions (id, aggregator_id, version, descriptor) VALUES ($1, $2, 1, '{}')`, [randomUUID(), agg], /created_by|author_ck/);
    await refused(`INSERT INTO payment_aggregator_versions (id, aggregator_id, version, descriptor, created_by) VALUES ($1, $2, 1, '{}', $3)`, [randomUUID(), agg, randomUUID()], /author_ck/);
    await refused(`INSERT INTO payment_aggregator_versions (id, aggregator_id, version, descriptor, created_by, editors) VALUES ($1, $2, 1, '{}', $3, ARRAY[$4]::uuid[])`, [randomUUID(), agg, randomUUID(), randomUUID()], /author_ck/);
  });

  it('M1: the re-approval of a retired version must come from somebody else than the previous approver', async () => {
    const agg = await newAggregator();
    const v = await newVersion(agg, 1);
    const first = randomUUID();
    await submit(v);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2, approved_at = now() WHERE id = $1`, [v, first]);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'active' WHERE id = $1`, [v]);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'retiree' WHERE id = $1`, [v]);
    await refused(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2, approved_at = now() WHERE id = $1`, [v, first], /approbation/);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2, approved_at = now() WHERE id = $1`, [v, randomUUID()]);
  });

  it('a rejected version goes back to draft and is editable again; one open version per aggregator', async () => {
    const agg = await newAggregator();
    const v = await newVersion(agg, 1);
    await refused(`INSERT INTO payment_aggregator_versions (id, aggregator_id, version, descriptor, created_by, editors) VALUES ($1, $2, 2, '{}', $3, ARRAY[$3]::uuid[])`, [randomUUID(), agg, randomUUID()], /payment_aggregator_versions_open_uq/);
    await submit(v);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'brouillon' WHERE id = $1`, [v]);
    await db.query(`UPDATE payment_aggregator_versions SET descriptor = '{"base_url":"https://z.example"}' WHERE id = $1`, [v]);
    await db.query(`DELETE FROM payment_aggregator_versions WHERE id = $1`, [v]);
  });

  it('version numbers are unique per aggregator', async () => {
    const agg = await newAggregator();
    const v = await newVersion(agg, 1);
    await submit(v);
    await db.query(`UPDATE payment_aggregator_versions SET state = 'approuvee', approved_by = $2 WHERE id = $1`, [v, randomUUID()]);
    await refused(`INSERT INTO payment_aggregator_versions (id, aggregator_id, version, descriptor, created_by, editors) VALUES ($1, $2, 1, '{}', $3, ARRAY[$3]::uuid[])`, [randomUUID(), agg, randomUUID()], /payment_aggregator_versions_uq/);
  });

  it('a secret keeps its value (IV, ciphertext), its version and hint; only the DEK wrapping (envelope parts 2 to 4) and kid move (rewrap); a generation is unique; nothing is deleted', async () => {
    const agg = await newAggregator();
    const id = randomUUID();
    const insert = (gen: number) =>
      db.query(`INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, envelope, kid) VALUES ($1, $2, 'k', $3, 'rfsb1.k1.a.b.c.d', 'k1')`, [id, agg, gen]);
    await insert(1);
    await db.query(`UPDATE payment_aggregator_secrets SET envelope = 'rfsb1.k2.a.b.c.d', kid = 'k2' WHERE id = $1`, [id]);
    await refused(`UPDATE payment_aggregator_secrets SET source = 'env' WHERE id = $1`, [id], /rewrap/);
    await refused(`UPDATE payment_aggregator_secrets SET envelope = 'rfsb1.k2.a.b.c.CHANGED' WHERE id = $1`, [id], /rewrap/);
    await refused(`UPDATE payment_aggregator_secrets SET envelope = 'rfsb1.k2.a.b.OTHERIV.d' WHERE id = $1`, [id], /rewrap/);
    await refused(`UPDATE payment_aggregator_secrets SET hint = 'zzzz' WHERE id = $1`, [id], /rewrap/);
    // m1: no soft delete of a secret either.
    await refused(`UPDATE payment_aggregator_secrets SET deleted_at = now() WHERE id = $1`, [id], /rewrap/);
    // The key id column must be the one of the envelope; the name follows the contract pattern (secret-box SECRET_NAME).
    await refused(`UPDATE payment_aggregator_secrets SET kid = 'k9' WHERE id = $1`, [id], /payment_aggregator_secrets_kid_ck/);
    await refused(`INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, envelope, kid) VALUES ($1, $2, 'k', 7, 'rfsb1.k1.a.b.c', 'k1')`, [randomUUID(), agg], /envelope/);
    await db.query(`INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, envelope, kid) VALUES ($1, $2, '1key', 1, 'rfsb1.k1.a.b.c.d', 'k1')`, [randomUUID(), agg]);
    await refused(`INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, envelope, kid) VALUES ($1, $2, $3, 1, 'rfsb1.k1.a.b.c.d', 'k1')`, [randomUUID(), agg, 'n'.repeat(41)], /payment_aggregator_secrets_name_check/);
    await refused(`UPDATE payment_aggregator_secrets SET generation = 2 WHERE id = $1`, [id], /rewrap/);
    await refused(`DELETE FROM payment_aggregator_secrets WHERE id = $1`, [id], /ne se supprime pas/);
    await refused(`TRUNCATE payment_aggregator_secrets`, [], /TRUNCATE refuse/);
    await refused(`INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, envelope, kid) VALUES ($1, $2, 'k', 1, 'rfsb1.k1.a.b.c.d', 'k1')`, [randomUUID(), agg], /payment_aggregator_secrets_uq/);
    await refused(`INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, envelope, kid, hint) VALUES ($1, $2, 'k', 5, 'rfsb1.k1.a.b.c.d', 'k1', 'toolong')`, [randomUUID(), agg], /hint/);
  });

  it('m-1: a copy kept by the down of the OLD 021 (before d2ace22: no request_id) comes back with request_id and its unique index; up, down, up', async () => {
    const agg = await newAggregator();
    const ver = await newVersion(agg, 1);
    const kept = randomUUID();
    await db.query(`INSERT INTO payment_aggregator_tests (id, aggregator_id, version_id, kind, passed, sha256, ran_by) VALUES ($1, $2, $3, 'connexion', true, $4, $5)`, [kept, agg, ver, HASH, randomUUID()]);
    const uniqueOnRequestId = async () =>
      (await one(
        `SELECT count(*)::int AS n FROM pg_index i JOIN pg_class t ON t.oid = i.indrelid JOIN pg_namespace s ON s.oid = t.relnamespace
          WHERE s.nspname = 'public' AND t.relname = 'payment_aggregator_tests' AND i.indisunique AND i.indnatts = 1
            AND i.indkey[0] = (SELECT attnum FROM pg_attribute WHERE attrelid = t.oid AND attname = 'request_id')`,
      )).n;
    await undoThrough(ds, TARGET);
    // The old migration had no request_id: the copy in the backup schema looks like it.
    await db.query(`ALTER TABLE ${PAYMENT_BACKUP_SCHEMA}.payment_aggregator_tests DROP COLUMN request_id`);
    await ds.runMigrations({ transaction: 'each' });
    expect(await col('payment_aggregator_tests', 'request_id')).toBe(true);
    expect(await uniqueOnRequestId()).toBe(1);
    const row = await one(`SELECT request_id FROM payment_aggregator_tests WHERE id = $1`, [kept]);
    expect(row.request_id).toMatch(/^[0-9a-f-]{36}$/);
    await expect(db.query(`INSERT INTO payment_aggregator_tests (request_id, aggregator_id, version_id, kind, passed, sha256, ran_by) VALUES ($1, $2, $3, 'connexion', true, $4, $5)`, [row.request_id, agg, ver, HASH, randomUUID()]))
      .rejects.toMatchObject({ code: '23505', constraint: 'payment_aggregator_tests_request_id_key' });
    // down, up again: one unique index, never two
    await undoThrough(ds, TARGET);
    await ds.runMigrations({ transaction: 'each' });
    expect(await uniqueOnRequestId()).toBe(1);
    expect((await one(`SELECT request_id FROM payment_aggregator_tests WHERE id = $1`, [kept])).request_id).toBe(row.request_id);
  });

  it('test reports are append only', async () => {
    const agg = await newAggregator();
    const ver = await newVersion(agg, 1);
    const id = randomUUID();
    await db.query(`INSERT INTO payment_aggregator_tests (id, aggregator_id, version_id, kind, passed, sha256, ran_by) VALUES ($1, $2, $3, 'connexion', true, $4, $5)`, [id, agg, ver, HASH, randomUUID()]);
    await refused(`UPDATE payment_aggregator_tests SET passed = false WHERE id = $1`, [id], /ajout seul/);
    await refused(`DELETE FROM payment_aggregator_tests WHERE id = $1`, [id], /ajout seul/);
    await refused(`TRUNCATE payment_aggregator_tests`, [], /TRUNCATE refuse/);
  });

  it('rejects values outside the contract (code, priority, weight, mode, settings)', async () => {
    const agg = await newAggregator();
    await refused(`INSERT INTO payment_aggregators (id, code, label, source) VALUES ($1, 'Bad Code', 'x y', 'vide')`, [randomUUID()], /code/);
    const route = (country: string | null, method: string, priority: number, weight = 100) =>
      db.query(`INSERT INTO payment_routes (id, country, method, aggregator_id, priority, weight) VALUES ($1, $2, $3, $4, $5, $6)`, [randomUUID(), country, method, agg, priority, weight]);
    await route(null, 'orange_money', 1);
    await route('CM', 'mtn_momo', 9, 0);
    await refused(`INSERT INTO payment_routes (id, method, aggregator_id, priority) VALUES ($1, 'orange_money', $2, 10)`, [randomUUID(), agg], /priority/);
    await refused(`INSERT INTO payment_routes (id, method, aggregator_id, priority, weight) VALUES ($1, 'orange_money', $2, 1, 101)`, [randomUUID(), agg], /weight/);
    await refused(`INSERT INTO payment_routes (id, country, method, aggregator_id, priority) VALUES ($1, 'cm', 'orange_money', $2, 1)`, [randomUUID(), agg], /country/);
    await refused(`UPDATE payment_routing_settings SET initiate_budget_s = 26`, [], /initiate_budget_s/);
    await refused(`INSERT INTO payment_routing_settings (singleton) VALUES (true)`, [], /singleton|duplicate/);
    await refused(`INSERT INTO payment_aggregator_versions (id, aggregator_id, version, descriptor, mode, created_by, editors) VALUES ($1, $2, 3, '{}', 'sandbox', $3, ARRAY[$3]::uuid[])`, [randomUUID(), agg, randomUUID()], /mode/);
  });
});

describe('EF-ABO-01 rights of the application role', () => {
  itTwoRoles('rf_app reads and writes the aggregator tables but cannot lift the triggers', async () => {
    const app = new Client({ connectionString: process.env.TEST_APP_DATABASE_URL });
    await app.connect();
    try {
      const agg = randomUUID();
      await app.query(`INSERT INTO payment_aggregators (id, code, label, source) VALUES ($1, $2, 'Agregateur', 'vide')`, [agg, `a${agg.slice(0, 8)}`]);
      const v = randomUUID();
      await app.query(`INSERT INTO payment_aggregator_versions (id, aggregator_id, version, descriptor, created_by, editors) VALUES ($1, $2, 1, '{}', $3, ARRAY[$3]::uuid[])`, [v, agg, randomUUID()]);
      await app.query(`UPDATE payment_aggregator_versions SET state = 'soumise', sha256 = $2, integrity = 'h', integrity_kid = 'k' WHERE id = $1`, [v, HASH]);
      await expect(app.query(`UPDATE payment_aggregator_versions SET descriptor = '{"a":1}' WHERE id = $1`, [v])).rejects.toThrow(/immuable/);
      // M5: no DELETE on versions and secrets, no UPDATE of kid / envelope, tests append only (INSERT without id nor created_at).
      await expect(app.query(`DELETE FROM payment_aggregator_versions WHERE id = $1`, [v])).rejects.toThrow(/permission|droit/i);
      const sec = randomUUID();
      await app.query(`INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, envelope, kid) VALUES ($1, $2, 'k', 1, 'rfsb1.k1.a.b.c.d', 'k1')`, [sec, agg]);
      await expect(app.query(`DELETE FROM payment_aggregator_secrets WHERE id = $1`, [sec])).rejects.toThrow(/permission|droit/i);
      await expect(app.query(`UPDATE payment_aggregator_secrets SET kid = 'k1' WHERE id = $1`, [sec])).rejects.toThrow(/permission|droit/i);
      await expect(app.query(`UPDATE payment_aggregator_secrets SET envelope = envelope WHERE id = $1`, [sec])).rejects.toThrow(/permission|droit/i);
      await app.query(`UPDATE payment_aggregator_secrets SET hint = NULL WHERE id = $1`, [sec]);
      await app.query(`INSERT INTO payment_aggregator_tests (aggregator_id, version_id, kind, passed, sha256, ran_by) VALUES ($1, $2, 'connexion', true, $3, $4)`, [agg, v, HASH, randomUUID()]);
      await expect(app.query(`INSERT INTO payment_aggregator_tests (id, aggregator_id, version_id, kind, passed, sha256, ran_by) VALUES ($1, $2, $3, 'connexion', true, $4, $5)`, [randomUUID(), agg, v, HASH, randomUUID()])).rejects.toThrow(/permission|droit/i);
      // m2: the date of a test is the server's: rf_app cannot supply ran_at.
      await expect(app.query(`INSERT INTO payment_aggregator_tests (aggregator_id, version_id, kind, passed, sha256, ran_by, ran_at) VALUES ($1, $2, 'connexion', true, $3, $4, now() - interval '1 year')`, [agg, v, HASH, randomUUID()])).rejects.toThrow(/permission|droit/i);
      await expect(app.query(`UPDATE payment_aggregator_tests SET passed = false`)).rejects.toThrow(/permission|droit/i);
      await expect(app.query(`ALTER TABLE payment_aggregator_versions DISABLE TRIGGER payment_aggregator_versions_guard`)).rejects.toThrow(/must be owner|proprietaire/i);
      await expect(app.query(`SET session_replication_role = replica`)).rejects.toThrow(/permission|droit/i);
    } finally {
      await app.end();
    }
  });
});
