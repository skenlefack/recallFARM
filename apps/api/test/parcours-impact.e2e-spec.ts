/**
 * DI-PARC-02 (lot P2-parcours, P-8, P-10, SEC-PARC-31, 32): nightly snapshots of the contribution and the execution, on a real PostgreSQL
 * (TEST_DATABASE_URL, localhost:5452 for the team harness; never 5432).
 *  - 4 farms: masked; 5 of which 1 without consent: masked; 5 consenting: published.
 *  - consent read AT THE CALCULATION (withdrawal: the cell is masked at the next run, every period).
 *  - a median/margin backed by fewer than 5 farms is masked inside a published cell (F6).
 *  - no masked cell can be deduced as a published total minus its published siblings.
 *  - a rerun gives the same rows; migration 035 up/down/up; EXPLAIN of the report and job queries.
 */
import { mkdtempSync, readFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { resolve } from 'path';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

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
const { ParcoursImpactService } = require('../src/analytics/parcours-impact/parcours-impact.service');
const { loadFarmInputs, consentingFarms } = require('../src/analytics/parcours-impact/loader');
const { computeCycle } = require('../src/analytics/parcours-impact/farm-impact');
const { ParamsService } = require('../src/params/params.service');
const { ParcoursImpactScheduler } = require('../src/analytics/parcours-impact/parcours-impact.scheduler');
const { generateTasks, taskLogId } = require('../src/params/engine/parcours');
const { todayIn, addDays } = require('../src/common/dates');
const { quarterOf } = require('../src/analytics/parcours-impact/periods');
const { ParcoursImpactContributors1761500000035: M35 } = require('../src/database/migrations/1761500000035-ParcoursImpactContributors');
/* eslint-enable @typescript-eslint/no-var-requires */

type Row = Record<string, unknown> & { masked: boolean; contributors: number | null; indicators: Array<Record<string, unknown>> | null; period: string; parcours: string | null; observance_class: string | null };

let db: Client;
let ds: DataSource;
let app: NestExpressApplication;
let svc: { run(now?: Date): Promise<Record<string, number>> };
let versionId: string;
let parcoursId: string;
let doc: Record<string, unknown>;

const TODAY = todayIn('Africa/Douala');
const START_DEFAULT = addDays(TODAY, -40);
const CLOSED_DEFAULT = addDays(START_DEFAULT, 10);
const PERIOD = quarterOf(CLOSED_DEFAULT);
const PAST = quarterOf(addDays(TODAY, -130));
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];

function mini(): Record<string, unknown> {
  const v = JSON.parse(readFileSync(resolve(__dirname, '../../../packages/params/vectors/parcours.json'), 'utf8')).fixtures.mini;
  v.kpis[0].kpi = 'mortalite_cumulee'; // a kpi object of filiere.volaille: the server reads its expression from the pack
  v.speculation = 'volaille';
  return v;
}

async function newOrg(): Promise<string> {
  // The farms of the earlier tests leave their Structure: a run only works on the current one (the whole file stays fast).
  await db.query(`UPDATE farms SET organisation_id = NULL WHERE organisation_id IS NOT NULL`);
  return (await one(`INSERT INTO organisations (name) VALUES ($1) RETURNING id`, [`Coop ${randomUUID().slice(0, 6)}`])).id;
}

interface FarmerOpts {
  consent?: boolean;
  /** Deaths of the batch out of 100 (mortality of the cycle). */
  deaths?: number;
  /** Sales and expenses assigned to the batch (minor units); null = none recorded. */
  sale?: number | null;
  expense?: number | null;
  /** Every task of the parcours done on time (class forte), else none (class faible). */
  diligent?: boolean;
  /** Days between today and the start of the cycle (default 40: the current quarter; 140 puts the cycle in a CLOSED quarter). */
  startAgo?: number;
}

async function farmer(org: string, o: FarmerOpts = {}): Promise<{ user: string; farm: string }> {
  const { consent = true, deaths = 4, sale = 800000, expense = 300000, diligent = false, startAgo = 40 } = o;
  const START = addDays(TODAY, -startAgo);
  const CLOSED = addDays(START, 10);
  const user = (await one(`INSERT INTO users (phone) VALUES ($1) RETURNING id`, [`+2376${Math.floor(10000000 + Math.random() * 89999999)}`])).id;
  await db.query(`INSERT INTO memberships (user_id, organisation_id, role) VALUES ($1, $2, 'membre')`, [user, org]);
  if (consent) await db.query(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version) VALUES ($1, $2, 'partage_organisation', true, 'v1')`, [user, org]);
  const farm = (
    await one(`INSERT INTO farms (id, owner_id, name, organisation_id, speculations, country, currency) VALUES ($1, $2, 'Ferme', $3, ARRAY['volaille'], 'CM', 'XAF') RETURNING id`, [
      randomUUID(), user, org,
    ])
  ).id;
  const batch = (
    await one(
      `INSERT INTO batches (id, farm_id, code, name, species, initial_count, current_count, mortality_total, start_date, status)
       VALUES ($1, $2, 'B1', 'Bande 1', 'poulet', 100, $3, $4, $5, 'clos') RETURNING id`,
      [randomUUID(), farm, 100 - deaths, deaths, START],
    )
  ).id;
  const enr = randomUUID();
  await db.query(
    `INSERT INTO parcours_enrollments (id, farm_id, subject_type, subject_id, version_id, stamp, start_date, status, closed_on, close_reason)
     VALUES ($1, $2, 'batch', $3, $4, 'global:mini@1.0.0', $5, 'clos', $6, 'lot_vendu')`,
    [enr, farm, batch, versionId, START, CLOSED],
  );
  if (sale !== null) {
    await db.query(
      `INSERT INTO products_sales (id, farm_id, product, quantity, unit, unit_price_minor, amount_minor, currency, sale_date, subject_type, subject_id)
       VALUES ($1, $2, 'poulet', 100, 'tete', $3, $4, 'XAF', $5, 'batch', $6)`,
      [randomUUID(), farm, sale / 100, sale, CLOSED, batch],
    );
  }
  if (expense !== null) {
    await db.query(`INSERT INTO expenses (id, farm_id, category, amount_minor, currency, expense_date, subject_type, subject_id) VALUES ($1, $2, 'aliment', $3, 'XAF', $4, 'batch', $5)`, [
      randomUUID(), farm, expense, START, batch,
    ]);
  }
  if (diligent) {
    const gen = generateTasks(doc, { start_date: START, start_day: 0, closed_on: CLOSED }, null, [], { today: TODAY, utc_offset_minutes: 60 });
    const byDay = new Map<string, Record<string, unknown>>();
    for (const occ of gen.occurrences) {
      if (occ.status === 'sans_objet') continue;
      const id = randomUUID();
      const e = byDay.get(occ.due_date) ?? {};
      e[id] = { id, key: occ.key, state: 'fait', at: `${occ.due_date}T08:00:00.000Z`, done_date: occ.due_date };
      byDay.set(occ.due_date, e);
    }
    for (const [day, entries] of byDay) {
      await db.query(`INSERT INTO parcours_task_logs (id, farm_id, enrollment_id, log_date, entries) VALUES ($1, $2, $3, $4, $5)`, [taskLogId(enr, day), farm, enr, day, JSON.stringify(entries)]);
    }
  }
  return { user, farm };
}

const farmers = async (org: string, n: number, o: FarmerOpts | ((i: number) => FarmerOpts) = {}) => {
  const out: Array<{ user: string; farm: string }> = [];
  for (let i = 0; i < n; i++) out.push(await farmer(org, typeof o === 'function' ? o(i) : o));
  return out;
};
const withdraw = (user: string, org: string) =>
  db.query(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version, revoked_at, created_at) VALUES ($1, $2, 'partage_organisation', false, 'v1', now(), now() + interval '1 second')`, [user, org]);
const rows = async (org: string, table = 'parcours_impact_snapshots'): Promise<Row[]> =>
  (await db.query(`SELECT * FROM ${table} WHERE organisation_id = $1 ORDER BY period, speculation, COALESCE(parcours, ''), id`, [org])).rows;
const cell = (rs: Row[], parcours: string | null, cls: string | null = null, period = PERIOD) => rs.find((r) => r.period === period && r.parcours === parcours && r.observance_class === cls);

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
  svc = app.get(ParcoursImpactService, { strict: false });
  doc = mini();
  parcoursId = randomUUID();
  versionId = randomUUID();
  await db.query(`INSERT INTO parcours (id, code, level, speculation, subject_type, mode, title) VALUES ($1, 'mini', 'global', 'volaille', 'batch', 'nouveau', 'Parcours mini')`, [parcoursId]);
  await db.query(`INSERT INTO parcours_versions (id, parcours_id, version, content, editors) VALUES ($1, $2, '1.0.0', $3, '{}')`, [versionId, parcoursId, JSON.stringify(doc)]);
}, 180000);
afterAll(async () => {
  await ds?.destroy();
  await app?.close();
  await db?.end();
});

describe('SEC-PARC-31 : k >= 5 distinct consenting farms', () => {
  it('4 farms: every cell is masked, and the stored row holds no value', async () => {
    const org = await newOrg();
    await farmers(org, 4);
    await svc.run();
    const rs = await rows(org);
    expect(rs.length).toBeGreaterThan(0);
    expect(rs.every((r) => r.masked)).toBe(true);
    for (const r of rs) expect([r.contributors, r.indicators, r.on_time_bp, r.on_time_contributors]).toEqual([null, null, null, null]);
    for (const r of await rows(org, 'parcours_execution_stats')) expect([r.masked, r.contributors, r.stats]).toEqual([true, null, null]);
  });

  it('5 farms of which 1 without consent: masked (4 consenting farms)', async () => {
    const org = await newOrg();
    await farmers(org, 4);
    await farmer(org, { consent: false });
    await svc.run();
    const c = cell(await rows(org), 'mini')!;
    expect(c.masked).toBe(true);
    expect(c.contributors).toBeNull();
  });

  it('5 consenting farms: published, with contributors, a median per value and the margin as a Money', async () => {
    const org = await newOrg();
    await farmers(org, 5, (i) => ({ deaths: 2 + i, sale: 800000 + i * 100000 }));
    await svc.run();
    const c = cell(await rows(org), 'mini')!;
    expect(c.masked).toBe(false);
    expect(c.contributors).toBe(5);
    const mort = c.indicators!.find((i) => i.kpi === 'mortalite_cumulee')!;
    expect(mort).toMatchObject({ contributors: 5, now: 4, target: 5, kind: 'nombre', direction: 'max', gap: 'atteint' });
    const marge = c.indicators!.find((i) => i.kpi === 'marge_par_sujet')!;
    // margins per subject: (sale - 300000) / 100 = 5000, 6000, 7000, 8000, 9000; median 7000
    expect(marge).toMatchObject({ kind: 'montant', contributors: 5, now: { amount_minor: 7000, currency: 'XAF' }, before: null, target: null });
    expect(Number.isInteger((marge.now as { amount_minor: number }).amount_minor)).toBe(true);
    const ex = (await rows(org, 'parcours_execution_stats')).find((r) => r.parcours === 'mini' && r.period === PERIOD);
    expect(ex).toMatchObject({ masked: false, contributors: 5 });
  });

  it('the CHECK of the table refuses a published row under 5 farms and a rate without 5 contributors', async () => {
    const org = await newOrg();
    await expect(db.query(`INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, masked, contributors) VALUES ($1, $2, '2026-Q1', 'volaille', false, 4)`, [randomUUID(), org])).rejects.toThrow(/k_chk/);
    await expect(
      db.query(`INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, masked, contributors, indicators, on_time_bp, on_time_contributors) VALUES ($1, $2, '2026-Q1', 'volaille', false, 9, '[]', 9000, 4)`, [randomUUID(), org]),
    ).rejects.toThrow(/on_time_k_chk/);
    await expect(
      db.query(`INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, masked, contributors, indicators, on_time_bp) VALUES ($1, $2, '2026-Q1', 'volaille', false, 9, '[]', 9000)`, [randomUUID(), org]),
    ).rejects.toThrow(/on_time_k_chk/);
  });
});

describe('SEC-PARC-32 : the consent is read at the calculation', () => {
  it('a withdrawal takes effect at the next run, for every period at once', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 5);
    await svc.run();
    expect(cell(await rows(org), 'mini')!.masked).toBe(false);
    await withdraw(fs[0].user, org);
    await svc.run();
    const rs = await rows(org);
    expect(rs.length).toBeGreaterThan(0);
    expect(rs.every((r) => r.masked)).toBe(true); // 4 farms left in every period
  });

  it('a Structure left without any consenting farm keeps no row at all', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 5);
    await svc.run();
    expect((await rows(org)).length).toBeGreaterThan(0);
    for (const f of fs) await withdraw(f.user, org);
    await svc.run();
    expect(await rows(org)).toEqual([]);
    expect(await rows(org, 'parcours_execution_stats')).toEqual([]);
  });

  it('a farm that belongs to another Structure does not count', async () => {
    const org = await newOrg();
    const other = await newOrg();
    await farmers(org, 3);
    await farmers(other, 3);
    await svc.run();
    expect(cell(await rows(org), 'mini')!.masked).toBe(true);
    expect(cell(await rows(other), 'mini')!.masked).toBe(true);
  });

  it('a member who left the Structure no longer shares the farm (same rule as every shared read)', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 5);
    await db.query(`UPDATE memberships SET status = 'suspendu' WHERE user_id = $1`, [fs[0].user]);
    await svc.run();
    expect(cell(await rows(org), 'mini')!.masked).toBe(true);
  });
});

describe('F6 : a value known by fewer than 5 farms is masked inside a published cell', () => {
  it('6 farms, 4 with sales: the margin median would be that of 4 farms: masked; mortality of 6 farms is published', async () => {
    const org = await newOrg();
    await farmers(org, 6, (i) => (i < 4 ? {} : { sale: null, expense: null }));
    await svc.run();
    const c = cell(await rows(org), 'mini')!;
    expect(c.masked).toBe(false);
    expect(c.contributors).toBe(6);
    expect(c.indicators!.find((i) => i.kpi === 'mortalite_cumulee')).toMatchObject({ contributors: 5 }); // 6 owners, published rounded down to a multiple of 5
    expect(c.indicators!.find((i) => i.kpi === 'marge_par_sujet')).toEqual({ kpi: 'marge_par_sujet', kind: 'montant', direction: 'min', contributors: null, before: null, now: null, target: null, evolution: 'inconnu' });
  });

  it('the margin of a single contributing farm is not in the row (no median of one)', async () => {
    const org = await newOrg();
    await farmers(org, 6, (i) => (i === 0 ? { sale: 1234500 } : { sale: null, expense: null }));
    await svc.run();
    const c = cell(await rows(org), 'mini')!;
    expect(JSON.stringify(c.indicators)).not.toMatch(/1234500|11945/); // (1234500 - 300000) / 100
  });
});

describe('complementary suppression : a masked cell is not total minus the published siblings', () => {
  it('7 forte + 3 faible: the masked class (3) forces the only published sibling (7) to be masked, the total (10) stays published', async () => {
    const org = await newOrg();
    await farmers(org, 7, { diligent: true });
    await farmers(org, 3, { diligent: false });
    await svc.run();
    const rs = await rows(org);
    expect(cell(rs, 'mini')).toMatchObject({ masked: false, contributors: 10 });
    expect(cell(rs, 'mini', 'faible')!.masked).toBe(true);
    // forte has 7 farms, but faible = total - forte = 3 would be public if forte stayed published
    expect(cell(rs, 'mini', 'forte')!.masked).toBe(true);
  });

  it('7 forte + 7 faible: both classes and the total are published', async () => {
    const org = await newOrg();
    await farmers(org, 7, { diligent: true });
    await farmers(org, 7, { diligent: false });
    await svc.run();
    const rs = await rows(org);
    expect(cell(rs, 'mini')).toMatchObject({ masked: false, contributors: 14 });
    expect(cell(rs, 'mini', 'forte')).toMatchObject({ masked: false, contributors: 5 }); // 7 owners, rounded down to 5
    expect(cell(rs, 'mini', 'faible')).toMatchObject({ masked: false, contributors: 5 });
  });

  it('two runs that differ by one farm never expose that farm: the stored state of each run is a valid k-anonymous state on its own', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 6);
    await svc.run();
    const a = cell(await rows(org), 'mini')!;
    await withdraw(fs[0].user, org);
    await svc.run();
    const b = cell(await rows(org), 'mini')!;
    expect([a.masked, a.contributors]).toEqual([false, 6]);
    expect([b.masked, b.contributors]).toEqual([false, 5]);
    await withdraw(fs[1].user, org);
    await svc.run();
    const c = cell(await rows(org), 'mini')!;
    expect([c.masked, c.contributors, c.indicators]).toEqual([true, null, null]);
    // across all stored rows, no published row exists below 5 farms (the CHECK also holds it)
    expect((await one(`SELECT count(*)::int AS n FROM parcours_impact_snapshots WHERE NOT masked AND contributors < 5`)).n).toBe(0);
  });

  it('on the whole table: every parcours with a published total has its 3 classes (masked or not), whatever the data', async () => {
    const rs: Row[] = (await db.query(`SELECT * FROM parcours_impact_snapshots`)).rows;
    const key = (r: Row) => `${r.organisation_id}|${r.period}|${r.speculation}|${r.parcours}`;
    const byKey = new Map<string, Row[]>();
    for (const r of rs) if (r.parcours !== null) byKey.set(key(r), [...(byKey.get(key(r)) ?? []), r]);
    for (const [k, list] of byKey) {
      expect({ k, classes: list.filter((r) => r.observance_class !== null).map((r) => r.observance_class).sort() }).toEqual({ k, classes: ['faible', 'forte', 'moyenne'] });
    }
  });

  it('T1 (e2e) : a farm that joins the next night does not add or remove any row', async () => {
    const org = await newOrg();
    await farmers(org, 5, { diligent: true });
    await farmers(org, 5, { diligent: false });
    await svc.run();
    const shape = async () => (await rows(org)).map((r) => `${r.period}|${r.parcours}|${r.observance_class}`).sort();
    const night0 = await shape();
    await farmer(org, { diligent: true });
    await svc.run();
    expect(await shape()).toEqual(night0);
  });

  it('T3 (e2e) : the execution rows hold no absolute sum, only rates at the step of 500 and counts of owners', async () => {
    const org = await newOrg();
    await farmers(org, 6, { diligent: false });
    await svc.run();
    const ex = (await rows(org, 'parcours_execution_stats')).find((r) => r.parcours === 'mini' && r.masked === false);
    expect(ex).toBeDefined();
    const stats = ex!.stats as Record<string, unknown>;
    for (const k of ['total', 'by_status', 'critical_missed', 'grave', 'adjusted']) expect(Object.keys(stats)).not.toContain(k);
    for (const k of ['on_time_bp', 'critical_missed_bp', 'grave_bp', 'adjusted_bp']) if (stats[k] !== null) expect((stats[k] as number) % 500).toBe(0);
    for (const v of Object.values(stats.by_status_bp as Record<string, number>)) expect(v % 500).toBe(0);
    expect(stats.share_contributors).toBe(5); // 6 owners, rounded down to 5
  });
});

describe('k counts distinct OWNERS and honours the refusal of the measure (SEC-PARC-31 bis, SEC-PARC-33)', () => {
  it('5 farms of 4 owners: masked; the fifth owner makes it published and counts once', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 4);
    // a second farm (with its own closed cycle) owned by the first owner: 5 farms, 4 owners
    const owner = fs[0].user;
    const farm2 = (await one(`INSERT INTO farms (id, owner_id, name, organisation_id, speculations, country, currency) VALUES ($1, $2, 'Ferme 2', $3, ARRAY['volaille'], 'CM', 'XAF') RETURNING id`, [randomUUID(), owner, org])).id;
    const batch = (await one(`INSERT INTO batches (id, farm_id, code, name, species, initial_count, current_count, mortality_total, start_date, status) VALUES ($1, $2, 'B2', 'Bande', 'poulet', 100, 96, 4, $3, 'clos') RETURNING id`, [randomUUID(), farm2, START_DEFAULT])).id;
    await db.query(
      `INSERT INTO parcours_enrollments (id, farm_id, subject_type, subject_id, version_id, stamp, start_date, status, closed_on, close_reason) VALUES ($1, $2, 'batch', $3, $4, 'global:mini@1.0.0', $5, 'clos', $6, 'lot_vendu')`,
      [randomUUID(), farm2, batch, versionId, START_DEFAULT, CLOSED_DEFAULT],
    );
    await svc.run();
    expect(cell(await rows(org), 'mini')).toMatchObject({ masked: true, contributors: null });
    await farmer(org);
    await svc.run();
    expect(cell(await rows(org), 'mini')).toMatchObject({ masked: false, contributors: 5 });
  });

  it('an owner who refused the measure (analytics_opt_out) is excluded from every aggregate', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 5);
    await svc.run();
    expect(cell(await rows(org), 'mini')).toMatchObject({ masked: false, contributors: 5 });
    await db.query(`UPDATE users SET analytics_opt_out = true WHERE id = $1`, [fs[0].user]);
    await svc.run();
    expect(cell(await rows(org), 'mini')).toMatchObject({ masked: true, contributors: null });
    await db.query(`UPDATE users SET analytics_opt_out = false WHERE id = $1`, [fs[0].user]);
  });

  it('T4 (e2e) : the published margin is not the margin of any single farm', async () => {
    const org = await newOrg();
    await farmers(org, 5, (i) => ({ sale: [400000, 500000, 600000, 90000000, 99000000][i], expense: 300000 }));
    await svc.run();
    const m = cell(await rows(org), 'mini')!.indicators!.find((i) => i.kpi === 'marge_par_sujet')!;
    // per-subject margins: 1000, 2000, 3000, 897000, 987000 ; 3 central values 2000, 3000, 897000 -> 300667
    expect((m.now as { amount_minor: number }).amount_minor).toBe(300667);
  });
});

describe('closed periods are frozen (x-impact.org_frozen_periods)', () => {
  const snapshot = async (org: string, period: string) =>
    JSON.stringify([(await rows(org)).filter((r) => r.period === period).map(({ computed_at: _c, ...r }) => r), (await rows(org, 'parcours_execution_stats')).filter((r) => r.period === period).map(({ computed_at: _c, ...r }) => r)]);

  it('a farm that enters later is never added to a closed quarter (5 owners stay 5, not 10)', async () => {
    expect(PAST).not.toBe(PERIOD);
    const org = await newOrg();
    await farmers(org, 5, { startAgo: 140 });
    await svc.run();
    const before = await snapshot(org, PAST);
    expect(cell(await rows(org), 'mini', null, PAST)).toMatchObject({ masked: false, contributors: 5 });
    await farmers(org, 5, { startAgo: 140 });
    await svc.run();
    expect(await snapshot(org, PAST)).toBe(before);
    expect((await one(`SELECT array_length(farm_ids, 1) AS n FROM parcours_impact_freezes WHERE organisation_id = $1 AND period = $2`, [org, PAST])).n).toBe(5);
  });

  it('a contributor who withdraws masks the WHOLE closed period, for good, with no recomputation on the owners left', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 7, { startAgo: 140 });
    await svc.run();
    expect(cell(await rows(org), 'mini', null, PAST)!.masked).toBe(false);
    await withdraw(fs[0].user, org);
    await svc.run();
    const past = (await rows(org)).filter((r) => r.period === PAST);
    expect(past.length).toBeGreaterThan(0);
    for (const r of past) expect([r.masked, r.contributors, r.indicators, r.on_time_bp, r.on_time_contributors]).toEqual([true, null, null, null, null]);
    for (const r of (await rows(org, 'parcours_execution_stats')).filter((x) => x.period === PAST)) expect([r.masked, r.stats]).toEqual([true, null]);
    // the owner comes back: the past stays masked
    await db.query(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version, created_at) VALUES ($1, $2, 'partage_organisation', true, 'v2', now() + interval '2 seconds')`, [fs[0].user, org]);
    await svc.run();
    expect(cell(await rows(org), 'mini', null, PAST)!.masked).toBe(true);
  });

  it('a refusal of the measure by a contributor masks the closed period as well', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 6, { startAgo: 140 });
    await svc.run();
    await db.query(`UPDATE users SET analytics_opt_out = true WHERE id = $1`, [fs[2].user]);
    await svc.run();
    expect(cell(await rows(org), 'mini', null, PAST)!.masked).toBe(true);
    await db.query(`UPDATE users SET analytics_opt_out = false WHERE id = $1`, [fs[2].user]);
  });

  it('the withdrawal of a farm that did NOT contribute leaves the closed period as it was', async () => {
    const org = await newOrg();
    await farmers(org, 5, { startAgo: 140 });
    await svc.run();
    const before = await snapshot(org, PAST);
    const late = await farmer(org, { startAgo: 140 });
    await svc.run();
    await withdraw(late.user, org);
    await svc.run();
    expect(await snapshot(org, PAST)).toBe(before);
  });

  it('the current quarter is recomputed every night while the closed one stays', async () => {
    const org = await newOrg();
    await farmers(org, 5);
    await svc.run();
    expect(cell(await rows(org), 'mini')!.contributors).toBe(5);
    await farmers(org, 5);
    await svc.run();
    expect(cell(await rows(org), 'mini')!.contributors).toBe(10);
  });

  const noPublishedPast = async (org: string) => {
    const past = (await rows(org)).filter((r) => r.period === PAST);
    expect(past.filter((r) => !r.masked)).toEqual([]);
    expect((await rows(org, 'parcours_execution_stats')).filter((r) => r.period === PAST && !r.masked)).toEqual([]);
  };

  it('case A : a night that fails keeps the freezes (withdrawn); the republication leaves the closed period masked', async () => {
    const org = await newOrg();
    await farmers(org, 6, { startAgo: 140 });
    await svc.run();
    expect(cell(await rows(org), 'mini', null, PAST)!.masked).toBe(false);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const spy = jest.spyOn(svc as any, 'cellsOf');
    spy.mockImplementation(async () => {
      throw new Error('boom');
    });
    try {
      expect((await svc.run()).failed_organisations).toBeGreaterThanOrEqual(1);
    } finally {
      spy.mockRestore();
    }
    expect(await rows(org)).toEqual([]);
    expect((await one(`SELECT count(*)::int AS n FROM parcours_impact_freezes WHERE organisation_id = $1 AND withdrawn AND farm_ids = '{}'`, [org])).n).toBeGreaterThan(0);
    await svc.run(); // the Structure is republished
    await noPublishedPast(org);
    expect(cell(await rows(org), 'mini', null, PAST) ?? { masked: true }).toMatchObject({ masked: true });
  });

  it('case B : everybody withdraws, then 6 owners come back: the closed period stays masked', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 6, { startAgo: 140 });
    await svc.run();
    for (const f of fs) await withdraw(f.user, org);
    await svc.run();
    expect(await rows(org)).toEqual([]);
    expect((await one(`SELECT count(*)::int AS n FROM parcours_impact_freezes WHERE organisation_id = $1`, [org])).n).toBeGreaterThan(0);
    for (const f of fs) {
      await db.query(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version, created_at) VALUES ($1, $2, 'partage_organisation', true, 'v2', now() + interval '5 seconds')`, [f.user, org]);
    }
    await svc.run();
    await noPublishedPast(org);
  });

  it('a period nobody contributed to is not frozen while it stays empty', async () => {
    const org = await newOrg();
    await farmers(org, 5); // current quarter only
    await svc.run();
    expect((await one(`SELECT count(*)::int AS n FROM parcours_impact_freezes WHERE organisation_id = $1`, [org])).n).toBe(0);
  });

  it('the erasure of a farm withdraws the periods it contributed to and forgets its id', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 5, { startAgo: 140 });
    await svc.run();
    expect((await one(`SELECT count(*)::int AS n FROM parcours_impact_freezes WHERE organisation_id = $1 AND $2::uuid = ANY(farm_ids)`, [org, fs[0].farm])).n).toBe(1);
    await db.query(`UPDATE parcours_impact_freezes SET withdrawn = true, farm_ids = '{}' WHERE farm_ids && $1::uuid[]`, [[fs[0].farm]]); // the statement of retention.service.ts
    expect((await one(`SELECT count(*)::int AS n FROM parcours_impact_freezes WHERE organisation_id = $1 AND $2::uuid = ANY(farm_ids)`, [org, fs[0].farm])).n).toBe(0);
    await svc.run();
    await noPublishedPast(org);
  });

  it('migration 036 up/down/up keeps the frozen periods', async () => {
    const org = await newOrg();
    await farmers(org, 5, { startAgo: 140 });
    await svc.run();
    const { ParcoursImpactFreezes1761500000036: M36 } = require('../src/database/migrations/1761500000036-ParcoursImpactFreezes'); // eslint-disable-line @typescript-eslint/no-var-requires
    const qr = ds.createQueryRunner();
    try {
      await new M36().down(qr);
      expect((await one(`SELECT to_regclass('parcours_impact_freezes') AS t`)).t).toBeNull();
      await new M36().up(qr);
      await new M36().up(qr);
    } finally {
      await qr.release();
    }
    expect((await one(`SELECT count(*)::int AS n FROM parcours_impact_freezes WHERE organisation_id = $1 AND period = $2`, [org, PAST])).n).toBe(1);
    expect((await one(`SELECT to_regclass('rf_backup_parcours_freeze.parcours_impact_freezes') AS t`)).t).toBeNull();
  });
});

describe('failure of one Structure, stale passes, scheduler without Redis', () => {
  it('a Structure whose calculation fails loses its rows, the others are written, the failure is counted', async () => {
    const good = await newOrg();
    const bad = await newOrg();
    await farmers(good, 5);
    await farmers(bad, 5);
    await svc.run();
    expect((await rows(bad)).length).toBeGreaterThan(0);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const spy = jest.spyOn(svc as any, 'cellsOf');
    const real = spy.getMockImplementation();
    spy.mockImplementation(async (...args: unknown[]) => {
      if ((args[0] as Array<{ organisation_id: string }>)[0].organisation_id === bad) throw new Error('boom');
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      return Object.getPrototypeOf(svc).cellsOf.apply(svc, args);
    });
    try {
      const r = await svc.run();
      expect(r.failed_organisations).toBe(1);
    } finally {
      spy.mockRestore();
      void real;
    }
    expect(await rows(bad)).toEqual([]);
    expect(await rows(bad, 'parcours_execution_stats')).toEqual([]);
    expect(cell(await rows(good), 'mini')).toMatchObject({ masked: false, contributors: 5 });
  });

  it('a pass that started before the last change of the rows does not overwrite them', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 6);
    await svc.run();
    const before = cell(await rows(org), 'mini')!;
    expect(before.contributors).toBe(6);
    await db.query(`UPDATE parcours_impact_snapshots SET computed_at = now() + interval '1 hour' WHERE organisation_id = $1`, [org]);
    await withdraw(fs[0].user, org);
    await svc.run();
    expect(cell(await rows(org), 'mini')!.contributors).toBe(6); // the "newer" state is kept, the older pass writes nothing
  });

  it('the scheduler computes nothing without the Redis lock', async () => {
    const sched = app.get(ParcoursImpactScheduler, { strict: false });
    expect(await sched.tick()).toBeNull();
    process.env.SCHEDULER_ENABLED = 'true';
    reloadConfig();
    try {
      expect(await sched.tick()).toBeNull(); // memory backend: refused
    } finally {
      process.env.SCHEDULER_ENABLED = 'false';
      reloadConfig();
    }
  });
});

describe('kpi_finals (Q-PARC-BE01-02): the Structure reads the values written at closing', () => {
  it('the written final value wins over the subject as it is now', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 5, { deaths: 4 });
    // the server wrote 9 (not the 4 of the batch row) at closing, under the code of the indicator in the parcours
    await db.query(`UPDATE parcours_enrollments SET kpi_finals = '{"k1": 9}'::jsonb WHERE farm_id = ANY($1::uuid[])`, [fs.map((f) => f.farm)]);
    await svc.run();
    const mort = cell(await rows(org), 'mini')!.indicators!.find((i) => i.kpi === 'mortalite_cumulee')!;
    expect(mort).toMatchObject({ now: 9, contributors: 5 });
  });
});

describe('the adjustment journal of a farm reaches the snapshot (R-BB01-02)', () => {
  it('the loader unfolds the payload: a parameter adjusted by the farm moves the occurrences used by the snapshot', async () => {
    const org = await newOrg();
    const [f] = await farmers(org, 1);
    const enr = (await one(`SELECT id FROM parcours_enrollments WHERE farm_id = $1`, [f.farm])).id;
    const load = async () => {
      const farms = (await consentingFarms(ds)).filter((x: { id: string }) => x.id === f.farm);
      const params = app.get(ParamsService, { strict: false });
      const inputs = await loadFarmInputs(ds, params, farms, { from: addDays(TODAY, -800), todayOf: async () => ({ today: TODAY, tz: 'Africa/Douala' }) });
      return inputs[0];
    };
    const due = (input: { cycles: unknown[] } & Record<string, unknown>) => computeCycle(input.cycles[0], input).occurrences.find((o: { key: string }) => o.key === 't_param#0').due_date;
    const before = await load();
    const base = due(before);
    await db.query(
      `INSERT INTO parcours_adjustments (id, farm_id, enrollment_id, type, payload, at, actor_id, outcome) VALUES ($1, $2, $3, 'param', '{"code":"p_day","value":9}', $4, $5, 'accepte')`,
      [randomUUID(), f.farm, enr, `${addDays(TODAY, -39)}T08:00:00.000Z`, f.user],
    );
    await db.query(`INSERT INTO parcours_adjustments (id, farm_id, enrollment_id, type, payload, at, actor_id, outcome, reason) VALUES ($1, $2, $3, 'param', '{"code":"p_day","value":6}', $4, $5, 'refuse', 'hors bornes')`, [
      randomUUID(), f.farm, enr, `${addDays(TODAY, -38)}T08:00:00.000Z`, f.user,
    ]);
    const after = await load();
    expect(after.cycles[0].journal).toHaveLength(1); // the refused entry is not replayed
    expect(after.cycles[0].journal[0]).toMatchObject({ type: 'param', code: 'p_day', value: 9 });
    expect(due(after) > base).toBe(true);
  });
});

describe('idempotence', () => {
  it('a rerun of the night gives the same rows (ids and content), and does not touch an unchanged row', async () => {
    const org = await newOrg();
    await farmers(org, 6, (i) => ({ diligent: i % 2 === 0, deaths: 1 + i }));
    await svc.run();
    const first = await db.query(`SELECT * FROM parcours_impact_snapshots WHERE organisation_id = $1 ORDER BY id`, [org]);
    const firstExec = await db.query(`SELECT * FROM parcours_execution_stats WHERE organisation_id = $1 ORDER BY id`, [org]);
    await svc.run();
    await svc.run();
    expect((await db.query(`SELECT * FROM parcours_impact_snapshots WHERE organisation_id = $1 ORDER BY id`, [org])).rows).toEqual(first.rows);
    expect((await db.query(`SELECT * FROM parcours_execution_stats WHERE organisation_id = $1 ORDER BY id`, [org])).rows).toEqual(firstExec.rows);
    expect(first.rows.length).toBeGreaterThan(0);
  });
});

describe('migration 035 up/down/up on the data of the run', () => {
  it('down drops the column and the indexes, up brings them back; the next run rewrites the rows', async () => {
    const org = await newOrg();
    await farmers(org, 5);
    await svc.run();
    const before = (await rows(org)).length;
    const qr = ds.createQueryRunner();
    try {
      await new M35().down(qr);
      expect(await one(`SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'parcours_impact_snapshots' AND column_name = 'on_time_contributors'`)).toEqual({ n: 0 });
      expect((await one(`SELECT count(*)::int AS n FROM pg_indexes WHERE indexname IN ('products_sales_subject_idx', 'expenses_subject_idx')`)).n).toBe(0);
      await new M35().up(qr);
      await new M35().up(qr); // idempotent
    } finally {
      await qr.release();
    }
    expect((await one(`SELECT count(*)::int AS n FROM pg_indexes WHERE indexname IN ('products_sales_subject_idx', 'expenses_subject_idx')`)).n).toBe(2);
    await svc.run();
    expect((await rows(org)).length).toBe(before);
    expect(cell(await rows(org), 'mini')!.masked).toBe(false);
  });
});

describe('EXPLAIN of the report and job queries', () => {
  const plans: Record<string, string> = {};
  const explain = async (name: string, sql: string, params: unknown[], settings: string[] = []) => {
    await db.query('BEGIN');
    try {
      for (const s of settings) await db.query(`SET LOCAL ${s}`);
      const r = (await db.query(`EXPLAIN (ANALYZE, BUFFERS, COSTS OFF, TIMING OFF) ${sql}`, params)).rows.map((x) => x['QUERY PLAN']).join('\n');
      plans[name] = r;
      // eslint-disable-next-line no-console
      console.log(`EXPLAIN ${name}\n${r}`);
      return r;
    } finally {
      await db.query('ROLLBACK');
    }
  };

  beforeAll(async () => {
    // volume: 3 000 sales and expenses on 3 000 subjects, 600 farms' rows in the snapshots
    const farm = (await one(`SELECT id FROM farms LIMIT 1`)).id;
    const v = (await one(`SELECT id FROM parcours_versions LIMIT 1`)).id;
    const farms = (await db.query(`SELECT id FROM farms WHERE organisation_id IS NOT NULL ORDER BY id LIMIT 20`)).rows.map((r) => r.id);
    await db.query(
      `INSERT INTO parcours_enrollments (id, farm_id, subject_type, subject_id, version_id, stamp, start_date, status, closed_on, close_reason)
       SELECT gen_random_uuid(), f, 'batch', gen_random_uuid(), $2, 'global:x@1.0.0', date '2026-01-01' + (g % 300),
              CASE WHEN g % 4 = 0 THEN 'clos' ELSE 'en_cours' END, CASE WHEN g % 4 = 0 THEN date '2026-12-01' END, CASE WHEN g % 4 = 0 THEN 'lot_vendu' END
         FROM unnest($1::uuid[]) f, generate_series(1, 1500) g`,
      [farms, v],
    );
    await db.query(`ANALYZE parcours_enrollments`);
    await db.query(
      `INSERT INTO products_sales (id, farm_id, product, quantity, unit, unit_price_minor, amount_minor, currency, sale_date, subject_type, subject_id)
       SELECT gen_random_uuid(), $1, 'x', 1, 'u', 1, 1, 'XAF', date '2026-01-01', 'batch', gen_random_uuid() FROM generate_series(1, 3000)`,
      [farm],
    );
    await db.query(
      `INSERT INTO expenses (id, farm_id, category, amount_minor, currency, expense_date, subject_type, subject_id)
       SELECT gen_random_uuid(), $1, 'x', 1, 'XAF', date '2026-01-01', 'batch', gen_random_uuid() FROM generate_series(1, 3000)`,
      [farm],
    );
    await db.query(`ANALYZE products_sales; ANALYZE expenses; ANALYZE parcours_impact_snapshots; ANALYZE parcours_execution_stats`);
  }, 60000);

  it('report: all cells of a Structure for a period use the unique key (organisation_id, period, ...)', async () => {
    const org = (await one(`SELECT organisation_id AS o FROM parcours_impact_snapshots LIMIT 1`)).o;
    const p = await explain('impact report (org, period)', `SELECT * FROM parcours_impact_snapshots WHERE organisation_id = $1 AND period = $2 ORDER BY speculation, parcours NULLS FIRST, observance_class NULLS FIRST`, [org, PERIOD], ['enable_seqscan = off']);
    expect(p).toMatch(/parcours_impact_snapshots_key_uq/);
    const e = await explain('execution report (org, period, speculation)', `SELECT * FROM parcours_execution_stats WHERE organisation_id = $1 AND period = $2 AND speculation = 'volaille'`, [org, PERIOD], ['enable_seqscan = off']);
    expect(e).toMatch(/parcours_execution_stats_key_uq/);
  });

  it('job: the margin per subject reads sales and expenses by subject through the partial indexes', async () => {
    const ids = (await db.query(`SELECT subject_id FROM products_sales WHERE subject_id IS NOT NULL LIMIT 20`)).rows.map((r) => r.subject_id);
    const sql = `SELECT t.subject_id, sum(t.amount) AS net FROM (
         SELECT s.subject_id, s.amount_minor AS amount FROM products_sales s JOIN farms f ON f.id = s.farm_id WHERE s.subject_id = ANY($1::uuid[]) AND s.deleted_at IS NULL AND s.currency = f.currency
         UNION ALL
         SELECT x.subject_id, -x.amount_minor FROM expenses x JOIN farms f ON f.id = x.farm_id WHERE x.subject_id = ANY($1::uuid[]) AND x.deleted_at IS NULL AND x.currency = f.currency) t GROUP BY t.subject_id`;
    const p = await explain('margin per subject', sql, [ids], ['enable_seqscan = off']);
    expect(p).toMatch(/products_sales_subject_idx/);
    expect(p).toMatch(/expenses_subject_idx/);
    expect(p).not.toMatch(/Seq Scan on (products_sales|expenses)/);
  });

  it('job: enrollments of the consenting farms, journal and task logs of the enrollments use indexes', async () => {
    const farms = (await db.query(`SELECT id FROM farms WHERE organisation_id IS NOT NULL ORDER BY id LIMIT 20`)).rows.map((r) => r.id);
    const enr = await explain(
      'enrollments of the farms',
      `SELECT e.id FROM parcours_enrollments e WHERE e.farm_id = ANY($1::uuid[]) AND e.deleted_at IS NULL AND (e.status = 'en_cours' OR e.closed_on >= $2::date)`,
      [farms, addDays(TODAY, -800)],
      ['enable_seqscan = off'],
    );
    expect(enr).toMatch(/parcours_enrollments_(farm_status_idx|farm_sync_idx)/);
    expect(enr).not.toMatch(/Seq Scan/);
    const ids = (await db.query(`SELECT id FROM parcours_enrollments LIMIT 20`)).rows.map((r) => r.id);
    expect(await explain('task logs of the enrollments', `SELECT enrollment_id, entries FROM parcours_task_logs WHERE enrollment_id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY log_date, id`, [ids], ['enable_seqscan = off'])).toMatch(
      /parcours_task_logs_day_uq/,
    );
    expect(await explain('journal of the enrollments', `SELECT id FROM parcours_adjustments WHERE enrollment_id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY at, id`, [ids], ['enable_seqscan = off'])).toMatch(
      /parcours_adjustments_enrollment_idx/,
    );
  });
});
