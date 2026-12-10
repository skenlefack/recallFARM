/**
 * BB-PARC-01 (lot P2-parcours): Structure views of the breeding paths on a real PostgreSQL (TEST_DATABASE_URL, localhost:5452; never 5432).
 *  - SEC-PARC-31, 32: the impact is READ from the nightly snapshots (DI-PARC-02): 4 farms masked; 5 of which 1 without consent masked; a
 *    value of fewer than 5 contributors masked inside a published cell (F6); 3 classes always rendered; labels by Accept-Language.
 *  - SEC-PARC-02, 43: another Structure (or an unknown id, or a platform role) gets the same 404; role per route (403 PARC-ROLE); by farm only
 *    the consenting farms, the farmer_scope of an agent, never a free text.
 *  - SEC-PARC-37, 42, D-17 P-12: messaging ceilings, 422 PARC-QUOTA-PLAFOND, the rules written in the DRAFT of the org pack, nothing published.
 *  - every 200 and error answer is checked against docs/contracts/parcours.openapi.json (test/fragment-contract.ts).
 */
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';
import { loadFragment, makeChecker } from './fragment-contract';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5452/recallfarm_test';
if (/localhost:5432/.test(TEST_DB)) throw new Error('jamais la base localhost:5432 : utiliser PostgreSQL localhost:5452');

// Packs of the repository plus the task tracking policies of MP-PARC-06 (global.core: full object; pays.CM: P-12 quotas), not merged yet.
const PACKS = mkdtempSync(join(tmpdir(), 'rf-packs-'));
const SRC = resolve(__dirname, '../../../packages/params/packs');
for (const f of readdirSync(SRC)) copyFileSync(join(SRC, f), join(PACKS, f));
const GLOBAL_POLICY = {
  kind: 'task_tracking_policy', code: 'suivi_taches', optional_statuses: ['reportee'], grave_delay_days: 3,
  reminders: { before_open_days: 1, at_close: true, after_close_days: 2, critical_reminders: true, escalation: { after_close_days: 3, to: ['organisation', 'veterinaire'], critical_only: true } },
  limits: { max_personal_tasks: 20, max_relances_per_task: 3, external_per_farm_day: 0, quiet_hours: { from: '20:00', to: '07:00' } },
  recalc: 'preserver_realisees',
  reasons: ['lot_vendu', 'lot_cloture', 'sujet_mort', 'produit_indisponible', 'materiel_indisponible', 'avis_veterinaire', 'meteo', 'deja_fait_ailleurs', 'autre'],
  override: {
    recalc: { policy: 'verrouillee' }, grave_delay_days: { policy: 'bornee', min: 1, max: 30 }, 'reminders.critical_reminders': { policy: 'verrouillee' },
    'reminders.before_open_days': { policy: 'bornee', min_delta: 0, max_delta: 7 }, 'reminders.after_close_days': { policy: 'bornee', min_delta: -1, max_delta: 0 },
    'limits.max_personal_tasks': { policy: 'bornee', min: 0, max: 200 }, 'limits.max_relances_per_task': { policy: 'bornee', min: 0, max: 3 },
    'limits.external_per_farm_day': { policy: 'bornee', min: 0, max: 2 }, 'limits.quiet_hours': { policy: 'bornee', values: [{ from: '20:00', to: '07:00' }] },
  },
};
const COUNTRY_POLICY = { kind: 'task_tracking_policy', code: 'suivi_taches', limits: { max_relances_per_task: 3, external_per_farm_day: 2, quiet_hours: { from: '20:00', to: '07:00' } } };
for (const [file, obj] of [['global.core.json', GLOBAL_POLICY], ['pays.CM.json', COUNTRY_POLICY]] as const) {
  const doc = JSON.parse(readFileSync(join(PACKS, file), 'utf8'));
  if (!doc.objects.some((o: { kind: string }) => o.kind === 'task_tracking_policy')) doc.objects.push(obj);
  writeFileSync(join(PACKS, file), JSON.stringify(doc));
}

Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  PAYMENT_SIM_AUTOCONFIRM_MS: '0',
  THROTTLE_LIMIT: '100000',
  PAYMENT_WEBHOOK_SECRET: process.env.PAYMENT_WEBHOOK_SECRET || 'e2e-webhook-secret',
  PACKS_DIR: PACKS,
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
  SMS_PROVIDER: 'simulator',
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { ParcoursImpactService } = require('../src/analytics/parcours-impact/parcours-impact.service');
const { todayIn, addDays } = require('../src/common/dates');
const { quarterOf } = require('../src/analytics/parcours-impact/periods');
const { ParamsService } = require('../src/params/params.service');
/* eslint-enable @typescript-eslint/no-var-requires */

const contract = makeChecker(loadFragment('parcours.openapi.json'));
const conform = (body: unknown, schema: string) => expect(contract.errors(body, schema)).toEqual([]);

let db: Client;
let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let svc: { run(now?: Date): Promise<Record<string, number>> };
let versionId: string;
let seq = 0;

const TODAY = todayIn('Africa/Douala');
const START = addDays(TODAY, -40);
const CLOSED = addDays(START, 10);
const PERIOD = quarterOf(CLOSED);
const one = async (sql: string, p: unknown[] = []) => (await db.query(sql, p)).rows[0];

async function account(roles: string[] = []): Promise<{ auth: Record<string, string>; id: string }> {
  const phone = `+23769440${String(++seq).padStart(4, '0')}`;
  const once = async () => {
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
    return { auth: { authorization: `Bearer ${r2.body.access_token}` }, id: r2.body.user.id as string };
  };
  const first = await once();
  if (!roles.length) return first;
  await db.query(`UPDATE users SET platform_roles = $2 WHERE id = $1`, [first.id, roles]);
  return once();
}

async function member(org: string, role: string, scope: string[] = []) {
  const a = await account();
  await db.query(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope) VALUES ($1, $2, $3, $4)`, [a.id, org, role, JSON.stringify(scope)]);
  return a;
}

const newOrg = async (): Promise<string> => (await one(`INSERT INTO organisations (name, country, currency) VALUES ($1, 'CM', 'XAF') RETURNING id`, [`Coop ${randomUUID().slice(0, 6)}`])).id;

interface FarmerOpts {
  consent?: boolean;
  sale?: number | null;
  journal?: Array<{ type: string; payload: Record<string, unknown> }>;
}

/** A member farmer with one closed batch on the parcours `mini`, optionally consenting, with sales and adjustments. */
async function farmer(org: string, o: FarmerOpts = {}): Promise<{ user: string; farm: string; enrollment: string }> {
  const { consent = true, sale = 800000, journal = [] } = o;
  const user = (await one(`INSERT INTO users (phone) VALUES ($1) RETURNING id`, [`+2376${Math.floor(10000000 + Math.random() * 89999999)}`])).id;
  await db.query(`INSERT INTO memberships (user_id, organisation_id, role) VALUES ($1, $2, 'membre')`, [user, org]);
  if (consent) await db.query(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version) VALUES ($1, $2, 'partage_organisation', true, 'v1')`, [user, org]);
  const farm = (await one(`INSERT INTO farms (id, owner_id, name, organisation_id, speculations, country, currency) VALUES ($1, $2, 'Ferme', $3, ARRAY['volaille'], 'CM', 'XAF') RETURNING id`, [randomUUID(), user, org])).id;
  const batch = (
    await one(
      `INSERT INTO batches (id, farm_id, code, name, species, initial_count, current_count, mortality_total, start_date, status)
       VALUES ($1, $2, 'B1', 'Bande 1', 'poulet', 100, 96, 4, $3, 'clos') RETURNING id`,
      [randomUUID(), farm, START],
    )
  ).id;
  const enrollment = randomUUID();
  await db.query(
    `INSERT INTO parcours_enrollments (id, farm_id, subject_type, subject_id, version_id, stamp, start_date, status, closed_on, close_reason)
     VALUES ($1, $2, 'batch', $3, $4, 'global:mini@1.0.0', $5, 'clos', $6, 'lot_vendu')`,
    [enrollment, farm, batch, versionId, START, CLOSED],
  );
  if (sale !== null) {
    await db.query(
      `INSERT INTO products_sales (id, farm_id, product, quantity, unit, unit_price_minor, amount_minor, currency, sale_date, subject_type, subject_id)
       VALUES ($1, $2, 'poulet', 100, 'tete', $3, $4, 'XAF', $5, 'batch', $6)`,
      [randomUUID(), farm, sale / 100, sale, CLOSED, batch],
    );
  }
  let i = 0;
  for (const j of journal) {
    await db.query(
      `INSERT INTO parcours_adjustments (id, farm_id, enrollment_id, type, payload, at, received_at, actor_id, outcome) VALUES ($1, $2, $3, $4, $5, $6, $6, $7, 'accepte')`,
      [randomUUID(), farm, enrollment, j.type, JSON.stringify(j.payload), `${addDays(START, 1)}T0${++i}:00:00.000Z`, user],
    );
  }
  return { user, farm, enrollment };
}
const farmers = async (org: string, n: number, o: FarmerOpts = {}) => {
  const out: Array<{ user: string; farm: string; enrollment: string }> = [];
  for (let i = 0; i < n; i++) out.push(await farmer(org, o));
  return out;
};
const impact = (org: string, auth: Record<string, string>, lang = 'fr') => http.get(`/v1/organisations/${org}/parcours-impact`).query({ period: PERIOD }).set(auth).set('Accept-Language', lang);
const faible = (cells: Array<Record<string, unknown>>) => cells.find((c) => c.parcours === 'mini' && c.observance_class === 'faible')!;

beforeAll(async () => {
  reloadConfig();
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer());
  svc = app.get(ParcoursImpactService, { strict: false });
  const mini = JSON.parse(readFileSync(resolve(__dirname, '../../../packages/params/vectors/parcours.json'), 'utf8')).fixtures.mini;
  mini.kpis[0].kpi = 'mortalite_cumulee';
  mini.speculation = 'volaille';
  mini.i18n = { fr: { t: 'Parcours mini', k1: 'Mortalite du lot' }, en: { t: 'Mini path' } };
  const parcoursId = randomUUID();
  versionId = randomUUID();
  await db.query(`INSERT INTO parcours (id, code, level, speculation, subject_type, mode, title) VALUES ($1, 'mini', 'global', 'volaille', 'batch', 'nouveau', 'Parcours mini')`, [parcoursId]);
  // published version (labels are read from a published version only, review F3), and a newer draft whose title must never leak
  await db.query(
    `INSERT INTO parcours_versions (id, parcours_id, version, status, content, editors, content_hash, attestation, published_at)
     VALUES ($1, $2, '1.0.0', 'publie', $3, '{}', $4, '{}'::jsonb, now())`,
    [versionId, parcoursId, JSON.stringify(mini), 'a'.repeat(64)],
  );
  const draft = { ...mini, version: '1.1.0', i18n: { fr: { t: 'Brouillon secret' }, en: { t: 'Secret draft' } } };
  await db.query(`INSERT INTO parcours_versions (id, parcours_id, version, content, editors) VALUES ($1, $2, '1.1.0', $3, '{}')`, [randomUUID(), parcoursId, JSON.stringify(draft)]);
}, 240000);
afterAll(async () => {
  await app?.close();
  await db?.end();
});

describe('Impact_org : lecture des instantanes, k >= 5 (SEC-PARC-31, 32, F6)', () => {
  it('4 farms: every cell is masked, without label nor value (3 classes rendered)', async () => {
    const org = await newOrg();
    await farmers(org, 4);
    const admin = await member(org, 'admin');
    await svc.run();
    const r = await impact(org, admin.auth).expect(200);
    conform(r.body, 'OrgImpactView');
    const mini = r.body.cells.filter((c: { parcours: string }) => c.parcours === 'mini');
    expect(mini.map((c: { observance_class: string }) => c.observance_class)).toEqual(['faible', 'moyenne', 'forte']);
    for (const c of r.body.cells) expect(c).toMatchObject({ masked: true, contributors: null, indicators: null, on_time_bp: null, parcours_label: null });
    expect(JSON.stringify(r.body)).not.toContain('Parcours mini');
  });

  it('5 farms of which 1 without consent: masked', async () => {
    const org = await newOrg();
    await farmers(org, 4);
    await farmer(org, { consent: false });
    const admin = await member(org, 'admin');
    await svc.run();
    const r = await impact(org, admin.auth).expect(200);
    conform(r.body, 'OrgImpactView');
    expect(faible(r.body.cells)).toMatchObject({ masked: true, contributors: null, indicators: null });
  });

  it('5 consenting farms: published with the label of Accept-Language; a margin known of 1 farm stays masked (F6)', async () => {
    const org = await newOrg();
    await farmer(org, { sale: 900000 });
    await farmers(org, 4, { sale: null });
    const admin = await member(org, 'admin');
    await svc.run();
    const fr = await impact(org, admin.auth, 'fr').expect(200);
    conform(fr.body, 'OrgImpactView');
    const c = faible(fr.body.cells);
    expect(c).toMatchObject({ masked: false, contributors: 5, parcours_label: 'Parcours mini' });
    const mort = c.indicators.find((i: { kpi: string }) => i.kpi === 'mortalite_cumulee');
    expect(mort).toMatchObject({ contributors: 5, label: 'Mortalite du lot', kind: 'nombre' });
    const marge = c.indicators.find((i: { kpi: string }) => i.kpi === 'marge_par_sujet');
    expect(marge).toMatchObject({ contributors: null, before: null, now: null, target: null, label: null, evolution: 'inconnu' });
    expect(marge).not.toHaveProperty('gap');
    expect(JSON.stringify(c)).not.toMatch(/"(total|by_status|critical_missed|grave|adjusted|farms)"/);
    const en = await impact(org, admin.auth, 'en-GB,fr;q=0.5').expect(200);
    expect(faible(en.body.cells).parcours_label).toBe('Mini path');
    // labels from the published version only, never from a newer draft (review F3)
    expect(JSON.stringify([fr.body, en.body])).not.toMatch(/Brouillon secret|Secret draft/);
    // the other classes are always present, masked
    expect(fr.body.cells.filter((x: { parcours: string; masked: boolean }) => x.parcours === 'mini' && x.masked)).toHaveLength(2);
  });

  it('withdrawal of a consent: masked at the next night (read at the calculation)', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 5);
    const admin = await member(org, 'admin');
    await svc.run();
    expect(faible((await impact(org, admin.auth).expect(200)).body.cells).masked).toBe(false);
    await db.query(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version, revoked_at, created_at) VALUES ($1, $2, 'partage_organisation', false, 'v1', now(), now() + interval '1 second')`, [fs[0].user, org]);
    await svc.run();
    expect(faible((await impact(org, admin.auth).expect(200)).body.cells).masked).toBe(true);
  });

  it('3e revue de securite : la ligne englobante (classe nulle, compte exact) n est JAMAIS servie ; aucun compte non arrondi au multiple de 5', async () => {
    const org = await newOrg();
    await farmers(org, 7);
    const admin = await member(org, 'admin');
    await svc.run();
    // DI-PARC-02 keeps the rollups (observance_class NULL) with their exact count for the complementary suppression
    const rollups = (await db.query(`SELECT parcours, contributors FROM parcours_impact_snapshots WHERE organisation_id = $1 AND period = $2 AND observance_class IS NULL`, [org, PERIOD])).rows;
    expect(rollups.length).toBeGreaterThan(0);
    // and a hand-made faulty night: a rollup and a class row with an exact, unrounded count (13), never to be served as such
    const indicator = (n: number) => [{ kpi: 'mortalite_cumulee', kind: 'nombre', direction: 'max', contributors: n, before: null, now: 4, target: 5, evolution: 'inconnu', gap: 'atteint' }];
    await db.query(`DELETE FROM parcours_impact_snapshots WHERE organisation_id = $1 AND period = $2 AND parcours = 'mini' AND observance_class = 'moyenne'`, [org, PERIOD]);
    await db.query(
      `INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, parcours, observance_class, masked, contributors, indicators, on_time_bp, on_time_contributors)
       VALUES ($1, $2, $3, 'volaille', 'autre_parcours', NULL, false, 13, $4, 6000, 13), ($5, $2, $3, 'volaille', 'mini', 'moyenne', false, 13, $4, 6123, 13)`,
      [randomUUID(), org, PERIOD, JSON.stringify(indicator(13)), randomUUID()],
    );
    const r = await impact(org, admin.auth).expect(200);
    conform(r.body, 'OrgImpactView');
    for (const c of r.body.cells) {
      expect(c.parcours).not.toBeNull();
      expect(['faible', 'moyenne', 'forte']).toContain(c.observance_class);
    }
    // the parcours that only has a rollup row is still rendered as its 3 classes, all masked (no value of the rollup leaks)
    const autre = r.body.cells.filter((c: { parcours: string }) => c.parcours === 'autre_parcours');
    expect(autre.map((c: { observance_class: string; masked: boolean }) => [c.observance_class, c.masked])).toEqual([['faible', true], ['moyenne', true], ['forte', true]]);
    // every published count is a multiple of 5; the exact counts of the rollups (7) and of the faulty row (13) never appear
    const counts: number[] = [];
    for (const c of r.body.cells) {
      if (c.contributors !== null) counts.push(c.contributors);
      if (c.on_time_contributors !== null) counts.push(c.on_time_contributors);
      for (const i of c.indicators ?? []) if (i.contributors !== null && i.contributors !== undefined) counts.push(i.contributors);
    }
    expect(counts.length).toBeGreaterThan(0);
    for (const n of counts) expect([n, n % 5]).toEqual([n, 0]);
    const moyenne = r.body.cells.find((c: { parcours: string; observance_class: string }) => c.parcours === 'mini' && c.observance_class === 'moyenne');
    expect(moyenne).toMatchObject({ masked: false, contributors: 10, on_time_contributors: 10, on_time_bp: 6000 });
    expect(moyenne.indicators[0].contributors).toBe(10);
    const text = JSON.stringify(r.body);
    const exacts = [...new Set(rollups.map((x: { contributors: number | null }) => x.contributors).filter((n: number | null): n is number => n !== null && n % 5 !== 0)), 13];
    for (const exact of exacts) expect(text).not.toMatch(new RegExp(`"(contributors|on_time_contributors)":${exact}[,}]`));
  });

  it('a semester or another speculation: no cell (fixed periods), never a live calculation', async () => {
    const org = await newOrg();
    await farmers(org, 5);
    const admin = await member(org, 'admin');
    await svc.run();
    const s = await http.get(`/v1/organisations/${org}/parcours-impact`).query({ period: `${PERIOD.slice(0, 4)}-S1` }).set(admin.auth).expect(200);
    conform(s.body, 'OrgImpactView');
    expect(s.body.cells).toEqual([]);
    const o = await http.get(`/v1/organisations/${org}/parcours-impact`).query({ period: PERIOD, speculation: 'autre' }).set(admin.auth).expect(200);
    expect(o.body.cells).toEqual([]);
  });
});

describe('Execution_org : instantane servi tel quel, aucune somme absolue (x-impact.org_no_sums)', () => {
  const execution = (org: string, auth: Record<string, string>) => http.get(`/v1/organisations/${org}/parcours-execution`).query({ period: PERIOD }).set(auth);

  it('4 farms: masked rows; 5 consenting farms: rates on the 500 grid with their owners, label, conform to the contract', async () => {
    const few = await newOrg();
    await farmers(few, 4);
    const many = await newOrg();
    await farmers(many, 5);
    const a1 = await member(few, 'admin');
    const a2 = await member(many, 'admin');
    await svc.run();
    const m = await execution(few, a1.auth).expect(200);
    conform(m.body, 'OrgExecutionView');
    expect(m.body.rows.length).toBeGreaterThan(0);
    for (const r of m.body.rows) expect(r).toMatchObject({ masked: true, contributors: null, stats: null, parcours_label: null });
    const p = await execution(many, a2.auth).expect(200);
    conform(p.body, 'OrgExecutionView');
    const row = p.body.rows.find((r: { parcours: string | null }) => r.parcours === 'mini');
    expect(row).toMatchObject({ masked: false, parcours_label: 'Parcours mini' });
    expect(row.contributors).toBeGreaterThanOrEqual(5);
    const stored = (await one(`SELECT stats FROM parcours_execution_stats WHERE organisation_id = $1 AND period = $2 AND parcours = 'mini'`, [many, PERIOD])).stats;
    for (const k of ['on_time_bp', 'share_contributors', 'adjusted_bp']) expect([k, row.stats[k]]).toEqual([k, stored[k] ?? null]);
    // shares of owners in default: only from 20 owners (x-impact.org_sensitive_min); 5 here, so never served
    expect(stored.share_contributors).toBeLessThan(20);
    expect([row.stats.critical_missed_bp, row.stats.grave_bp]).toEqual([null, null]);
    expect(JSON.stringify(p.body)).not.toMatch(/"(total|by_status|critical_missed|grave|adjusted|farms)"/);
  });
});

describe('IDOR et droits par role (SEC-PARC-01, 02)', () => {
  it('another Structure, an unknown id and a platform role get the same 404; a member without the role 403 PARC-ROLE', async () => {
    const a = await newOrg();
    const b = await newOrg();
    await farmers(a, 5);
    const adminB = await member(b, 'admin');
    const support = await account(['support', 'platform_admin']);
    const routes = (org: string) => [
      () => http.get(`/v1/organisations/${org}/parcours-impact`).query({ period: PERIOD }),
      () => http.get(`/v1/organisations/${org}/parcours-execution`).query({ period: PERIOD }),
      () => http.get(`/v1/organisations/${org}/parcours-adjustments`).query({ period: PERIOD }),
      () => http.get(`/v1/organisations/${org}/parcours-messaging`),
    ];
    const bodies: string[] = [];
    for (const who of [adminB, support]) {
      for (const org of [a, randomUUID()]) {
        for (const req of routes(org)) {
          const r = await req().set(who.auth).expect(404);
          conform(r.body, 'Error');
          bodies.push(JSON.stringify(r.body));
        }
      }
    }
    expect(new Set(bodies).size).toBe(1);
    const put = await http.put(`/v1/organisations/${a}/parcours-messaging`).set(adminB.auth).send({ reminders: { before_open_days: 1, at_close: true, after_close_days: 2 }, limits: { external_per_farm_day: 2, max_relances_per_task: 3, quiet_hours: { from: '20:00', to: '07:00' } } });
    expect(put.status).toBe(404);
    expect(await one(`SELECT count(*)::int AS n FROM param_packs WHERE scope_ref = $1`, [a])).toEqual({ n: 0 });
  });

  it('roles of each route: impact and execution admin only (2nd security review: the veterinaire is refused); adjustments admin and agent; messaging admin', async () => {
    const org = await newOrg();
    const who = { admin: await member(org, 'admin'), veterinaire: await member(org, 'veterinaire'), agent: await member(org, 'agent'), membre: await member(org, 'membre'), proprietaire: await member(org, 'proprietaire') };
    const expected: Record<string, [number, number, number, number]> = {
      admin: [200, 200, 200, 200], veterinaire: [403, 403, 403, 403], agent: [403, 403, 200, 403], membre: [403, 403, 403, 403], proprietaire: [403, 403, 403, 403],
    };
    for (const [role, codes] of Object.entries(expected)) {
      const auth = who[role as keyof typeof who].auth;
      const got = [
        (await http.get(`/v1/organisations/${org}/parcours-impact`).query({ period: PERIOD }).set(auth)).status,
        (await http.get(`/v1/organisations/${org}/parcours-execution`).query({ period: PERIOD }).set(auth)).status,
        (await http.get(`/v1/organisations/${org}/parcours-adjustments`).query({ period: PERIOD }).set(auth)).status,
        (await http.get(`/v1/organisations/${org}/parcours-messaging`).set(auth)).status,
      ];
      expect([role, ...got]).toEqual([role, ...codes]);
    }
    const r = await http.get(`/v1/organisations/${org}/parcours-messaging`).set(who.membre.auth).expect(403);
    expect(r.body.error.code).toBe('PARC-ROLE');
    conform(r.body, 'Error');
    // the veterinaire of the Structure: 403 PARC-ROLE on the aggregates (member of the Structure, so not a 404); another Structure: 404
    for (const route of ['parcours-impact', 'parcours-execution']) {
      const v = await http.get(`/v1/organisations/${org}/${route}`).query({ period: PERIOD }).set(who.veterinaire.auth).expect(403);
      expect(v.body.error.code).toBe('PARC-ROLE');
      await http.get(`/v1/organisations/${randomUUID()}/${route}`).query({ period: PERIOD }).set(who.veterinaire.auth).expect(404);
    }
    await http.get(`/v1/organisations/${org}/parcours-impact`).set(who.admin.auth).expect(422);
    await http.get(`/v1/organisations/${org}/parcours-impact`).query({ period: '2026-13' }).set(who.admin.auth).expect(422);
    await http.get(`/v1/organisations/not-a-uuid/parcours-impact`).query({ period: PERIOD }).set(who.admin.auth).expect(422);
    await http.get(`/v1/organisations/${org}/parcours-impact`).query({ period: PERIOD }).expect(401);
  });
});

describe('Adjustments_org : par ferme sous consentement, farmer_scope, jamais de texte libre (SEC-PARC-43)', () => {
  const journal = [
    { type: 'param', payload: { code: 'p_day', value: 8 } },
    { type: 'task_add', payload: { task: { code: 'f_perso', label: 'Note privee de la ferme', day: 2 } } },
    { type: 'reminder_off', payload: { task: 't_j5' } },
  ];

  it('admin: only the consenting farms, codes and counts, no free text; no aggregate computed at the request', async () => {
    const org = await newOrg();
    const ok = await farmers(org, 2, { journal });
    const refused = await farmer(org, { consent: false, journal });
    const admin = await member(org, 'admin');
    const r = await http.get(`/v1/organisations/${org}/parcours-adjustments`).query({ period: PERIOD, parcours: 'mini' }).set(admin.auth).expect(200);
    conform(r.body, 'OrgAdjustmentsView');
    expect(r.body.aggregate).toEqual([]);
    expect(r.body.by_farm.map((f: { farm_id: string }) => f.farm_id).sort()).toEqual(ok.map((f) => f.farm).sort());
    for (const f of r.body.by_farm) expect(f).toEqual({ farm_id: f.farm_id, adjusted_params: ['p_day'], reminders_off: 1, personal_tasks: 1 });
    expect(JSON.stringify(r.body)).not.toContain('Note privee');
    expect(JSON.stringify(r.body)).not.toContain(refused.farm);
    const other = await http.get(`/v1/organisations/${org}/parcours-adjustments`).query({ period: PERIOD, parcours: 'autre' }).set(admin.auth).expect(200);
    expect(other.body.by_farm).toEqual([]);
  });

  it('agent: only the farms of the farmer_scope; another Structure: 404', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 3, { journal });
    const agent = await member(org, 'agent', [fs[0].farm]);
    const r = await http.get(`/v1/organisations/${org}/parcours-adjustments`).query({ period: PERIOD }).set(agent.auth).expect(200);
    conform(r.body, 'OrgAdjustmentsView');
    expect(r.body.by_farm.map((f: { farm_id: string }) => f.farm_id)).toEqual([fs[0].farm]);
    const other = await newOrg();
    await http.get(`/v1/organisations/${other}/parcours-adjustments`).query({ period: PERIOD }).set(agent.auth).expect(404);
  });

  const adjustments = (org: string, auth: Record<string, string>, q: Record<string, string> = {}) =>
    http.get(`/v1/organisations/${org}/parcours-adjustments`).query({ period: PERIOD, ...q }).set(auth);
  const ids = (body: { by_farm: Array<{ farm_id: string }> }) => body.by_farm.map((f) => f.farm_id).sort();

  it('revue F7 : consentement retire puis proprietaire retire de la Structure : absents de by_farm, au prochain appel', async () => {
    const org = await newOrg();
    const fs = await farmers(org, 3, { journal });
    const admin = await member(org, 'admin');
    expect(ids((await adjustments(org, admin.auth).expect(200)).body)).toEqual(fs.map((f) => f.farm).sort());
    await db.query(
      `INSERT INTO consents (user_id, organisation_id, scope, granted, text_version, revoked_at, created_at) VALUES ($1, $2, 'partage_organisation', false, 'v1', now(), now() + interval '1 second')`,
      [fs[0].user, org],
    );
    expect(ids((await adjustments(org, admin.auth).expect(200)).body)).toEqual([fs[1].farm, fs[2].farm].sort());
    await db.query(`UPDATE memberships SET status = 'retire' WHERE user_id = $1 AND organisation_id = $2`, [fs[1].user, org]);
    expect(ids((await adjustments(org, admin.auth).expect(200)).body)).toEqual([fs[2].farm]);
  });

  it('revue F7 et F1 : agent avec farmer_scope nul ou vide = aucune ferme, jamais l agregat ; veterinaire = 403 PARC-ROLE', async () => {
    const org = await newOrg();
    await farmers(org, 3, { journal });
    const agent = await member(org, 'agent');
    await db.query(`UPDATE memberships SET farmer_scope = 'null'::jsonb WHERE user_id = $1`, [agent.id]);
    const r = await adjustments(org, agent.auth).expect(200);
    conform(r.body, 'OrgAdjustmentsView');
    expect(r.body).toMatchObject({ aggregate: [], by_farm: [] });
    await db.query(`UPDATE memberships SET farmer_scope = '[]'::jsonb WHERE user_id = $1`, [agent.id]);
    expect((await adjustments(org, agent.auth).expect(200)).body.by_farm).toEqual([]);
    const vet = await member(org, 'veterinaire');
    expect((await adjustments(org, vet.auth).expect(403)).body.error.code).toBe('PARC-ROLE');
  });

  it('revue F5 : une ligne audit_log par lecture de by_farm (pas une par ferme), sans texte libre', async () => {
    const org = await newOrg();
    await farmers(org, 3, { journal });
    const admin = await member(org, 'admin');
    await adjustments(org, admin.auth, { parcours: 'mini' }).expect(200);
    const rows = (await db.query(`SELECT action, actor_id, actor_role, diff FROM audit_log WHERE entity = 'organisation' AND entity_id = $1 AND action = 'access'`, [org])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ actor_id: admin.id, actor_role: 'admin_structure', diff: { view: 'parcours-adjustments', period: PERIOD, parcours: 'mini', farms: 3, next_page: false } });
    expect(JSON.stringify(rows[0])).not.toContain('Note privee');
  });

  it('revue M1 : volume, 505 fermes consentantes servies par pages de 500 avec curseur, sans doublon ni perte', async () => {
    const org = await newOrg();
    const admin = await member(org, 'admin');
    const base = 10000000 + Math.floor(Math.random() * 80000000);
    await db.query(
      `WITH u AS (INSERT INTO users (phone) SELECT '+2376' || ($2::bigint + g)::text FROM generate_series(1, 505) g RETURNING id),
            m AS (INSERT INTO memberships (user_id, organisation_id, role) SELECT id, $1, 'membre' FROM u RETURNING user_id),
            c AS (INSERT INTO consents (user_id, organisation_id, scope, granted, text_version) SELECT user_id, $1, 'partage_organisation', true, 'v1' FROM m RETURNING user_id)
       INSERT INTO farms (id, owner_id, name, organisation_id, speculations, country, currency) SELECT gen_random_uuid(), user_id, 'Ferme', $1, ARRAY['volaille'], 'CM', 'XAF' FROM c`,
      [org, base],
    );
    await db.query(
      `WITH b AS (INSERT INTO batches (id, farm_id, code, name, species, initial_count, current_count, mortality_total, start_date, status)
                  SELECT gen_random_uuid(), f.id, 'B1', 'Bande 1', 'poulet', 100, 96, 4, $2, 'clos' FROM farms f WHERE f.organisation_id = $1 RETURNING id, farm_id)
       INSERT INTO parcours_enrollments (id, farm_id, subject_type, subject_id, version_id, stamp, start_date, status, closed_on, close_reason)
       SELECT gen_random_uuid(), b.farm_id, 'batch', b.id, $3, 'global:mini@1.0.0', $2, 'clos', $4, 'lot_vendu' FROM b`,
      [org, START, versionId, CLOSED],
    );
    const t0 = Date.now();
    const p1 = await adjustments(org, admin.auth).expect(200);
    const cursor = p1.body.next_cursor;
    expect(p1.body.by_farm).toHaveLength(500);
    expect(typeof cursor).toBe('string');
    expect(p1.headers['x-next-cursor']).toBeUndefined();
    conform(p1.body, 'OrgAdjustmentsView');
    const p2 = await adjustments(org, admin.auth, { cursor }).expect(200);
    conform(p2.body, 'OrgAdjustmentsView');
    expect(p2.body.next_cursor).toBeNull();
    expect(p2.body.by_farm).toHaveLength(5);
    expect(p2.body.aggregate).toEqual(p1.body.aggregate);
    expect(new Set([...ids(p1.body), ...ids(p2.body)]).size).toBe(505);
    expect(Date.now() - t0).toBeLessThan(30000);
    await adjustments(org, admin.auth, { cursor: 'pas-un-uuid' }).expect(422);
  }, 120000);
});

describe('OrgMessaging : plafonds P-12, brouillon du pack org, rien de publie (SEC-PARC-37, 42)', () => {
  const body = (limits: Record<string, unknown> = {}, reminders: Record<string, unknown> = {}, extra: Record<string, unknown> = {}) => ({
    reminders: { before_open_days: 2, at_close: true, after_close_days: 2, ...reminders },
    limits: { external_per_farm_day: 1, max_relances_per_task: 3, quiet_hours: { from: '20:00', to: '07:00' }, ...limits },
    ...extra,
  });
  const published = async (org: string) => (await one(`SELECT count(*)::int AS n FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.scope_ref = $1 AND v.status = 'publie'`, [org])).n;

  it('GET: rules of the country, P-12 ceilings, usage of the month by channel with cost and budget', async () => {
    const org = await newOrg();
    const admin = await member(org, 'admin');
    const month = TODAY.slice(0, 7);
    for (const [channel, status, cost] of [['sms', 'envoye', 25], ['sms', 'delivre', 25], ['voice', 'envoye', 100], ['sms', 'ignore', null], ['whatsapp', 'echoue', 0]] as const) {
      await db.query(`INSERT INTO outbound_messages (organisation_id, recipient_phone, channel, template_code, status, cost_minor, currency) VALUES ($1, '+237690000000', $2, 'rappel', $3, $4, 'XAF')`, [org, channel, status, cost]);
    }
    const r = await http.get(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).expect(200);
    conform(r.body, 'OrgMessagingView');
    expect(r.body.source).toMatchObject({ level: 'pays', status: 'publie', draft_version_id: null });
    expect(r.body.ceilings).toEqual({ external_per_farm_day: 2, max_relances_per_task: 3, quiet_hours_default: { from: '20:00', to: '07:00' } });
    expect(r.body.effective).toMatchObject({ reminders: { before_open_days: 1, at_close: true, after_close_days: 2 }, limits: { external_per_farm_day: 2, max_relances_per_task: 3 }, monthly_budget: null });
    expect(r.body.usage).toMatchObject({ month, total_cost: { amount_minor: 150, currency: 'XAF' }, budget: null, budget_used_bp: null, refused: 1 });
    expect(r.body.usage.by_channel.find((c: { channel: string }) => c.channel === 'sms')).toEqual({ channel: 'sms', messages: 2, cost: { amount_minor: 50, currency: 'XAF' } });
    expect(r.body.usage.by_channel.find((c: { channel: string }) => c.channel === 'voix').messages).toBe(1);
    const past = await http.get(`/v1/organisations/${org}/parcours-messaging`).query({ month: '2020-01' }).set(admin.auth).expect(200);
    expect(past.body.usage).toMatchObject({ month: '2020-01', total_cost: { amount_minor: 0 }, refused: 0 });
  });

  it('PUT beyond the ceilings or weaker than the country: 422 PARC-QUOTA-PLAFOND with issues, nothing written', async () => {
    const org = await newOrg();
    const admin = await member(org, 'admin');
    const cases: Array<[Record<string, unknown>, string]> = [
      [body({ external_per_farm_day: 50 }), 'limits.external_per_farm_day'],
      [body({ max_relances_per_task: 9 }), 'limits.max_relances_per_task'],
      [body({}, { at_close: false }), 'reminders.at_close'],
      [body({}, { escalation: null }), 'reminders.escalation'],
      [body({ quiet_hours: { from: '19:00', to: '08:00' } }), 'limits.quiet_hours'],
      [body({ quiet_hours: { from: '21:00', to: '06:00' } }), 'limits.quiet_hours'], // narrower, refused by the country policy (bornee)
      [body({}, { before_open_days: 0 }), 'reminders.before_open_days'],
    ];
    for (const [b, path] of cases) {
      const r = await http.put(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).send(b).expect(422);
      conform(r.body, 'Error');
      expect(r.body.error.code).toBe('PARC-QUOTA-PLAFOND');
      expect(r.body.error.details.issues.map((i: { path: string }) => i.path)).toContain(path);
    }
    expect(await one(`SELECT count(*)::int AS n FROM param_packs WHERE scope_ref = $1`, [org])).toEqual({ n: 0 });
    const bad = await http.put(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).send({ ...body(), extra: 1 }).expect(422);
    expect(bad.body.error.code).toBe('VALIDATION_ERROR');
    const cur = await http.put(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).send(body({}, {}, { monthly_budget: { amount_minor: 1000, currency: 'EUR' } })).expect(422);
    expect(cur.body.error.fields).toHaveProperty(['monthly_budget.currency']);
  });

  it('PUT within the ceilings: written in the DRAFT of the org pack (editor journal, audit), nothing published, budget saved', async () => {
    const org = await newOrg();
    const admin = await member(org, 'admin');
    const r = await http.put(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).send(body({}, {}, { monthly_budget: { amount_minor: 20000, currency: 'XAF' } }));
    expect([r.status, r.status === 200 ? null : r.body]).toEqual([200, null]);
    conform(r.body, 'OrgMessagingView');
    expect(r.body.source).toMatchObject({ level: 'org', status: 'brouillon', pack_version: '0.1.0' });
    expect(r.body.effective).toMatchObject({ reminders: { before_open_days: 2 }, limits: { external_per_farm_day: 1 }, monthly_budget: { amount_minor: 20000, currency: 'XAF' } });
    expect(r.body.usage.budget).toEqual({ amount_minor: 20000, currency: 'XAF' });
    const v = await one(`SELECT v.id, v.status, v.content, p.level, p.review_required FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.scope_ref = $1`, [org]);
    expect(v).toMatchObject({ status: 'brouillon', level: 'org', review_required: true });
    expect(r.body.source.draft_version_id).toBe(v.id);
    const policy = v.content.objects.find((o: { kind: string }) => o.kind === 'task_tracking_policy');
    // only the differences with the upper policy: the locked keys (recalc, critical_reminders) are never restated
    expect(policy).toEqual({ kind: 'task_tracking_policy', code: 'suivi_taches', reminders: { before_open_days: 2 }, limits: { external_per_farm_day: 1 } });
    expect(await one(`SELECT count(*)::int AS n FROM param_publications WHERE version_id = $1 AND action = 'edit' AND actor_id = $2`, [v.id, admin.id])).toEqual({ n: 1 });
    expect((await one(`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'param_pack_version' AND entity_id = $1`, [v.id])).n).toBeGreaterThanOrEqual(2);
    expect(await published(org)).toBe(0);
    // a second PUT edits the same draft
    const r2 = await http.put(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).send(body({ external_per_farm_day: 2 }, { before_open_days: 3 })).expect(200);
    expect(r2.body.source.draft_version_id).toBe(v.id);
    expect(r2.body.effective).toMatchObject({ reminders: { before_open_days: 3 }, limits: { external_per_farm_day: 2 }, monthly_budget: { amount_minor: 20000, currency: 'XAF' } });
    expect((await one(`SELECT count(*)::int AS n FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.scope_ref = $1`, [org])).n).toBe(1);
    expect(await published(org)).toBe(0);
    // the studio still refuses its publication to the same admin when a review is required (four eyes)
    const pub = await http.post(`/v1/studio/versions/${v.id}/publish`).set(admin.auth).send({});
    expect(pub.status).toBeGreaterThanOrEqual(400);
    expect(await published(org)).toBe(0);
  });

  it('revue F7 : PUT par agent, veterinaire, proprietaire ou membre de la meme Structure = 403 PARC-ROLE, rien ecrit', async () => {
    const org = await newOrg();
    for (const role of ['agent', 'veterinaire', 'proprietaire', 'membre']) {
      const who = await member(org, role);
      const r = await http.put(`/v1/organisations/${org}/parcours-messaging`).set(who.auth).send(body()).expect(403);
      expect([role, r.body.error.code]).toEqual([role, 'PARC-ROLE']);
    }
    expect(await one(`SELECT count(*)::int AS n FROM param_packs WHERE scope_ref = $1`, [org])).toEqual({ n: 0 });
    expect((await one(`SELECT settings FROM organisations WHERE id = $1`, [org])).settings).toEqual({});
  });

  it('revue F6 et F4 : budget au-dela de MAX_SAFE_INTEGER refuse ; brouillon impossible (version en revue) = budget remis tel quel', async () => {
    const org = await newOrg();
    const admin = await member(org, 'admin');
    const big = await http.put(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).send(body({}, {}, { monthly_budget: { amount_minor: Number.MAX_SAFE_INTEGER + 2, currency: 'XAF' } })).expect(422);
    expect(big.body.error.code).toBe('VALIDATION_ERROR');
    await http.put(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).send(body({}, {}, { monthly_budget: { amount_minor: 5000, currency: 'XAF' } })).expect(200);
    // the open version goes to review: the studio refuses any edit (RG-PAR-03), the budget must come back to 5000
    await db.query(`UPDATE param_pack_versions v SET status = 'en_revue' FROM param_packs p WHERE p.id = v.pack_id AND p.scope_ref = $1`, [org]);
    const r = await http.put(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).send(body({ external_per_farm_day: 2 }, {}, { monthly_budget: { amount_minor: 9000, currency: 'XAF' } }));
    expect(r.status).toBe(422);
    expect((await one(`SELECT settings FROM organisations WHERE id = $1`, [org])).settings).toEqual({ parcours_messaging_budget: { amount_minor: 5000, currency: 'XAF' } });
    const trail = (await db.query(`SELECT diff FROM audit_log WHERE entity = 'organisation' AND entity_id = $1 AND action = 'update' ORDER BY id`, [org])).rows;
    expect(trail).toHaveLength(3);
    expect(await published(org)).toBe(0);
  });

  it('PUT on a Structure that already has a published pack: a new draft of that pack', async () => {
    const org = await newOrg();
    const admin = await member(org, 'admin');
    const pack = await one(`INSERT INTO param_packs (code, level, scope_ref, title) VALUES ($1, 'org', $2, 'P') RETURNING id`, [`org.t-${org.slice(0, 8)}`, org]);
    await db.query(`INSERT INTO param_pack_versions (pack_id, version, status, content, published_at) VALUES ($1, '0.2.0', 'publie', $2, now())`, [
      pack.id, JSON.stringify({ pack: `org.t-${org.slice(0, 8)}`, version: '0.2.0', level: 'org', objects: [] }),
    ]);
    app.get(ParamsService).invalidate();
    const r = await http.put(`/v1/organisations/${org}/parcours-messaging`).set(admin.auth).send(body()).expect(200);
    expect(r.body.source).toMatchObject({ level: 'org', status: 'brouillon', pack_version: '0.2.1' });
    expect(await published(org)).toBe(1);
  });
});
