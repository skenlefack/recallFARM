/**
 * Tableau de bord d'organisation sur les packs servis (R-SPEC-5, Q-PAR-SPEC-01, ADR-011, ENGINES.md §4.1) :
 * filtre = alias de la filiere, couverture = speculations couvrant l'espece de la maladie (entites implicites
 * comprises), maladie par defaut du serveur ; k-anonymat inchange (RG-SUR-02, k >= 5).
 * Deux piles : packs fictifs (le code ne connait aucune espece) puis packs du depot (CM).
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { check, response } from './openapi-contract';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const SOURCE_PACKS = resolve(__dirname, '../../../packages/params/packs');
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
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication | undefined;
let http: ReturnType<typeof request>;
let phoneSeq = 0;

async function sql(query: string, params: unknown[] = []): Promise<any[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

/** Lets the fire-and-forget `last_active_at` updates of the last requests finish before the pool closes. */
async function stop(): Promise<void> {
  await new Promise((r) => setTimeout(r, 500));
  await app?.close();
}

async function start(packsDir: string): Promise<void> {
  await stop();
  app = undefined;
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  process.env.PACKS_DIR = packsDir;
  reloadConfig();
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app!.init();
  await prepareRuntime(app);
  http = request(app!.getHttpServer());
}

afterAll(async () => {
  await stop();
  delete process.env.PACKS_DIR;
  reloadConfig();
});

const auth = (token: string) => ({ authorization: `Bearer ${token}` });

async function login(phone: string): Promise<{ token: string; user: any }> {
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  return { token: r2.body.access_token, user: r2.body.user };
}

interface Org {
  id: string;
  token: string;
}

async function organisation(): Promise<Org> {
  const manager = await login(`+23769100${String(++phoneSeq).padStart(4, '0')}`);
  const id = randomUUID();
  await sql(`INSERT INTO organisations (id, name, type, country, currency) VALUES ($1, 'Cooperative', 'cooperative', 'CM', 'XAF')`, [id]);
  await sql(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'admin', 'actif')`, [manager.user.id, id]);
  return { id, token: manager.token };
}

/** One farm with its own owner; `vaccinated` records a health event of that disease today. */
async function farm(org: Org, zone: string, speculations: string[], vaccinated?: string): Promise<void> {
  const owner = randomUUID();
  const farmId = randomUUID();
  await sql(`INSERT INTO users (id, phone, full_name, country) VALUES ($1, $2, 'Eleveur', 'CM')`, [owner, `+23769200${String(++phoneSeq).padStart(4, '0')}`]);
  await sql(`INSERT INTO farms (id, owner_id, organisation_id, name, speculations, country, locality, currency) VALUES ($1, $2, $3, 'Ferme', $4, 'CM', $5, 'XAF')`, [farmId, owner, org.id, speculations, zone]);
  // The farm is shared with the organisation (EF-CON-02): without this record the dashboard counts nothing of it.
  await sql(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'membre', 'actif')`, [owner, org.id]);
  await sql(`INSERT INTO consents (user_id, organisation_id, scope, granted, text_version, granted_at, channel) VALUES ($1, $2, 'partage_organisation', true, 'v1', now(), 'agent')`, [owner, org.id]);
  if (vaccinated) {
    await sql(`INSERT INTO health_events (id, farm_id, subject_type, subject_id, event_type, disease, event_date) VALUES ($1, $2, 'batch', $3, 'vaccination', $4, CURRENT_DATE)`, [randomUUID(), farmId, randomUUID(), vaccinated]);
  }
}

const dashboard = (org: Org, query = '') => http.get(`/v1/organisations/${org.id}/dashboard${query}`).set(auth(org.token));
const cell = (body: any, zone: string) => body.coverage.cells.find((c: any) => c.zone === zone);

function fictivePacks(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-fictifs-'));
  const write = (name: string, doc: unknown) => writeFileSync(join(dir, `${name}.json`), JSON.stringify(doc));
  // Plans, currencies and units (neutral) come from the repository pack: login needs the plans ; species and diseases are fictive.
  const repoCore = JSON.parse(readFileSync(join(SOURCE_PACKS, 'global.core.json'), 'utf8'));
  const neutral = repoCore.objects.filter((o: { kind: string }) => ['plan', 'currency', 'unit'].includes(o.kind));
  write('global.core', {
    pack: 'global.core', version: '1.0.0', level: 'global',
    objects: [
      ...neutral,
      { kind: 'species_profile', code: 'esp_a', management: 'lot' },
      { kind: 'species_profile', code: 'esp_b', management: 'individuel' },
      { kind: 'species_profile', code: 'esp_g', management: 'individuel' },
      { kind: 'disease', code: 'mal_a', species: ['esp_a'], notifiable: true },
      { kind: 'disease', code: 'mal_b', species: ['esp_b'], notifiable: true },
      { kind: 'disease', code: 'mal_g', species: ['esp_g'], notifiable: false },
    ],
  });
  write('filiere.alpha', {
    pack: 'filiere.alpha', version: '1.2.0', level: 'filiere', requires: { 'global.core': '^1.0.0' },
    speculations: ['alpha', 'alpha_bis', 'commun'], entities: { batch: { species: 'esp_a' } },
    objects: [{ kind: 'production_type', code: 'prod_a', species: 'esp_a' }],
  });
  write('filiere.beta', {
    pack: 'filiere.beta', version: '1.0.0', level: 'filiere', requires: { 'global.core': '^1.0.0' },
    speculations: ['beta'], entities: { dog: { species: 'esp_b' } },
    objects: [{ kind: 'production_type', code: 'prod_b', species: 'esp_b' }],
  });
  // No declared entity: esp_g is carried by implicit entities (forms), aliases = [esp_g, gamma].
  write('filiere.gamma', {
    pack: 'filiere.gamma', version: '1.0.0', level: 'filiere', requires: { 'global.core': '^1.0.0' },
    objects: [
      { kind: 'production_type', code: 'prod_g', species: 'esp_g' },
      { kind: 'form', code: 'form_g', applies_to: 'dog', species: 'esp_g', fields: [] },
      { kind: 'form', code: 'form_g_batch', applies_to: 'batch', species: 'esp_g', fields: [] },
    ],
  });
  copyFileSync(join(SOURCE_PACKS, 'pays.CM.json'), join(dir, 'pays.CM.json'));
  return dir;
}

describe("R-SPEC-5 — tableau de bord d'organisation, packs fictifs", () => {
  let org: Org;
  beforeAll(async () => {
    await start(fictivePacks());
    org = await organisation();
    // Z5: 5 farms of the alpha pack (three aliases), 2 with mal_a ; Z4: 4 farms (masked) ; ZB: 5 beta farms all with mal_b ; ZG: 5 gamma farms, 1 with mal_g.
    await farm(org, 'Z5', ['alpha'], 'mal_a');
    await farm(org, 'Z5', ['alpha_bis'], 'mal_a');
    await farm(org, 'Z5', ['commun']);
    await farm(org, 'Z5', ['alpha']);
    await farm(org, 'Z5', ['alpha']);
    for (let i = 0; i < 4; i++) await farm(org, 'Z4', ['alpha'], 'mal_a');
    for (let i = 0; i < 5; i++) await farm(org, 'ZB', ['beta'], 'mal_b');
    for (let i = 0; i < 5; i++) await farm(org, 'ZX', ['alpha']);
    for (let i = 0; i < 2; i++) await farm(org, 'ZX', ['beta'], 'mal_b');
    await farm(org, 'ZN', [' Alpha_Bis	'], 'mal_a'); // stored as typed: counted by the normalised comparison (m4)
    for (let i = 0; i < 5; i++) await farm(org, 'ZG', ['esp_g'], i === 0 ? 'mal_g' : undefined);
  });

  it('the filter is every alias of the pack: alpha_bis and commun keep the alpha, alpha_bis and commun farms (15), not beta', async () => {
    const r = await dashboard(org, '?speculation=alpha_bis').expect(200);
    expect(r.body.kpis.total_farmers).toBe(15);
    expect(r.body.speculation).toBe('alpha_bis');
    expect((await dashboard(org).expect(200)).body.kpis.total_farmers).toBe(27);
    expect((await dashboard(org, '?speculation=beta').expect(200)).body.kpis.total_farmers).toBe(7);
    expect((await dashboard(org, '?speculation=commun').expect(200)).body.kpis.total_farmers).toBe(15);
  });

  it('M2: a disease outside the resolved packs is a 422 fields.disease, constructor and prototype names included', async () => {
    for (const d of ['mal_inconnue', 'constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      const r = await dashboard(org, `?disease=${d}`).expect(422);
      expect(r.body.error).toMatchObject({ code: 'VALIDATION_ERROR', fields: { disease: expect.any(String) } });
    }
  });

  it('m1: disease and speculation are strict snake ASCII codes of at most 50 characters', async () => {
    for (const q of ['disease=mal%20a', 'disease=mal-a', `disease=${'a'.repeat(51)}`, 'speculation=al%27pha', `speculation=${'a'.repeat(51)}`, 'speculation=%C3%A9']) {
      await dashboard(org, `?${q}`).expect(422);
    }
  });

  it('n1: a code starting with a digit is valid (ENGINES §4): unknown speculation 200, unknown disease 422 from the packs, not from the pattern', async () => {
    expect((await dashboard(org, '?speculation=1a&disease=mal_a').expect(200)).body.kpis.total_farmers).toBe(0);
    const r = await dashboard(org, '?disease=1a').expect(422);
    expect(r.body.error.fields.disease).toBe('maladie inconnue du référentiel');
  });

  it('m4: farms stored as typed (blanks, upper case) are counted by the filter and the coverage', async () => {
    const r = await dashboard(org, '?speculation=alpha&disease=mal_a').expect(200);
    expect(cell(r.body, 'ZN')).toMatchObject({ masked: true });
    expect(r.body.kpis.total_farmers).toBe(15);
  });

  it('RG-SUR-02 M1: the coverage map depends on the disease only; a masked cell cannot be deduced by difference between filters', async () => {
    for (const disease of ['mal_a', 'mal_b']) {
      const maps = [];
      for (const f of ['', '&speculation=alpha', '&speculation=beta', '&speculation=gamma']) maps.push((await dashboard(org, `?disease=${disease}${f}`).expect(200)).body.coverage.cells);
      for (const m of maps.slice(1)) expect(m).toEqual(maps[0]);
    }
    // ZX holds 5 alpha farms and 2 beta farms: for mal_b only the 2 beta farms are covered, so the cell stays masked whatever the filter.
    const zx = cell((await dashboard(org, '?disease=mal_b&speculation=beta').expect(200)).body, 'ZX');
    expect(zx).toMatchObject({ rate: null, masked: true });
    expect(zx.farms).toBeUndefined();
  });

  it('an unknown speculation filters on itself only (no farm), never on a hard-coded list', async () => {
    const r = await dashboard(org, '?speculation=inconnue&disease=mal_a').expect(200);
    expect(r.body.kpis.total_farmers).toBe(0);
  });

  it('absent disease: the default of the filiere (first notifiable disease whose species an entity carries)', async () => {
    expect((await dashboard(org).expect(200)).body.coverage.disease).toBe('mal_a');
    expect((await dashboard(org, '?speculation=alpha').expect(200)).body.coverage.disease).toBe('mal_a');
    expect((await dashboard(org, '?speculation=beta').expect(200)).body.coverage.disease).toBe('mal_b');
  });

  it('coverage covers the farms whose aliases carry the species of the disease, whatever the filter', async () => {
    const r = await dashboard(org, '?speculation=beta&disease=mal_a').expect(200);
    expect(r.body.kpis.total_farmers).toBe(7);
    expect(cell(r.body, 'Z5')).toMatchObject({ rate: 40, masked: false, farms: 5 });
    expect(cell(r.body, 'ZB')).toBeUndefined();
    const b = await dashboard(org, '?disease=mal_b').expect(200);
    expect(cell(b.body, 'ZB')).toMatchObject({ rate: 100, farms: 5 });
    expect(cell(b.body, 'Z5')).toBeUndefined();
  });

  it('implicit entities count: a disease of an entity-less filiere is covered (aliases esp_g, gamma)', async () => {
    const r = await dashboard(org, '?disease=mal_g').expect(200);
    expect(cell(r.body, 'ZG')).toMatchObject({ rate: 20, masked: false, farms: 5 });
  });

  it('RG-SUR-02: a zone under 5 farms is masked (no rate, no farm count), 5 is shown', async () => {
    const r = await dashboard(org, '?disease=mal_a').expect(200);
    expect(r.body.coverage.k_min).toBe(5);
    expect(cell(r.body, 'Z4')).toMatchObject({ rate: null, masked: true });
    expect(cell(r.body, 'Z4').farms).toBeUndefined();
    expect(cell(r.body, 'Z5')).toMatchObject({ masked: false, farms: 5 });
    expect(JSON.stringify(r.body.coverage)).not.toContain('"farms":4');
  });

  it('a filiere without notifiable disease and no disease given: 422 fields.disease; the disease given works', async () => {
    const r = await dashboard(org, '?speculation=gamma').expect(422);
    expect(r.body.error).toMatchObject({ code: 'VALIDATION_ERROR', fields: { disease: expect.any(String) } });
    await dashboard(org, '?speculation=gamma&disease=mal_g').expect(200);
  });

  it('contract (openapi.json): the 200 (masked and shown cells) and the 422 fields.disease conform to the documented schemas', async () => {
    const ok = await dashboard(org, '?disease=mal_a').expect(200);
    expect(ok.body.coverage.cells.some((c: any) => c.masked) && ok.body.coverage.cells.some((c: any) => !c.masked)).toBe(true);
    expect(check(ok.body, response('/v1/organisations/{id}/dashboard', 'get', '200'))).toEqual([]);
    for (const q of ['?speculation=gamma', '?disease=maladie_absente']) {
      const bad = await dashboard(org, q).expect(422);
      expect(check(bad.body, response('/v1/organisations/{id}/dashboard', 'get', '422'))).toEqual([]);
      expect(Object.keys(bad.body.error.fields)).toEqual(['disease']);
    }
    // m3: an id that is not a UUID is a 422 with fields too.
    const badId = await http.get('/v1/organisations/pas-un-uuid/dashboard').set(auth(org.token)).expect(422);
    expect(check(badId.body, response('/v1/organisations/{id}/dashboard', 'get', '422'))).toEqual([]);
    expect(badId.body.error.fields).toEqual({ id: 'UUID attendu' });
    // m4: the cells are a oneOf: a masked cell that exposed its rate or its farm count would break the contract.
    const cells = response('/v1/organisations/{id}/dashboard', 'get', '200');
    const masked = ok.body.coverage.cells.find((c: any) => c.masked);
    expect(check({ ...ok.body, coverage: { ...ok.body.coverage, cells: [{ ...masked, farms: 4 }] } }, cells)).not.toEqual([]);
    expect(check({ ...ok.body, coverage: { ...ok.body.coverage, cells: [{ ...masked, rate: 50 }] } }, cells)).not.toEqual([]);
  });

  it('contract: pending_change of the organisation pack under review conforms to the schema', async () => {
    const [p] = await sql(`INSERT INTO param_packs (code, level, scope_ref, title) VALUES ($1, 'org', $2, 'Pack org') RETURNING id`, [`org.contrat-${org.id.slice(0, 8)}`, org.id]);
    const content = { pack: `org.contrat-${org.id.slice(0, 8)}`, version: '0.1.0', level: 'org', objects: [] };
    await sql(`INSERT INTO param_pack_versions (pack_id, version, status, content, changelog) VALUES ($1, '0.1.0', 'en_revue', $2, 'Relecture demandée à Dr Test.')`, [p.id, content]);
    const r = await dashboard(org, '?disease=mal_a').expect(200);
    expect(r.body.pending_change).toMatchObject({ version: '0.1.0', status: 'en_revue', reviewer_name: 'Dr Test' });
    expect(check(r.body, response('/v1/organisations/{id}/dashboard', 'get', '200'))).toEqual([]);
  });
});

describe("R-SPEC-5 — tableau de bord d'organisation, packs CM du depot", () => {
  let org: Org;
  beforeAll(async () => {
    await start(SOURCE_PACKS);
    org = await organisation();
    const canine = ['canin', 'chien', 'pension_canine', 'dressage', 'elevage_canin', 'canin'];
    for (const [i, s] of canine.entries()) await farm(org, 'Bikok', [s], i < 3 ? 'rage' : undefined);
    for (let i = 0; i < 5; i++) await farm(org, 'Mbalmayo', ['volaille'], i < 2 ? 'newcastle' : undefined);
    for (let i = 0; i < 4; i++) await farm(org, 'Nkolafamba', ['pension_canine'], 'rage');
  });

  it('canine filter: canin, chien, pension_canine and dressage are the same filiere (10 owners)', async () => {
    for (const s of ['canin', 'chien', 'pension_canine', 'dressage', 'elevage_canin']) {
      const r = await dashboard(org, `?speculation=${s}`).expect(200);
      expect(r.body.kpis.total_farmers).toBe(10);
    }
  });

  it('canine default disease is rage ; no filter keeps the first notifiable disease of the packs', async () => {
    expect((await dashboard(org, '?speculation=canin').expect(200)).body.coverage.disease).toBe('rage');
    expect((await dashboard(org, '?speculation=pension_canine').expect(200)).body.coverage.disease).toBe('rage');
    expect((await dashboard(org, '?speculation=volaille').expect(200)).body.coverage.disease).toBe('newcastle');
    expect((await dashboard(org).expect(200)).body.coverage.disease).toBe('newcastle');
  });

  it('rabies coverage covers pension_canine, dressage and canin farms, whichever filter is chosen', async () => {
    for (const s of ['canin', 'dressage', 'pension_canine', 'volaille']) {
      const r = await dashboard(org, `?speculation=${s}&disease=rage`).expect(200);
      expect(cell(r.body, 'Bikok')).toMatchObject({ rate: 50, masked: false, farms: 6 });
      expect(cell(r.body, 'Mbalmayo')).toBeUndefined();
      // RG-SUR-02: 4 farms stay masked.
      expect(cell(r.body, 'Nkolafamba')).toMatchObject({ rate: null, masked: true });
      expect(cell(r.body, 'Nkolafamba').farms).toBeUndefined();
    }
  });

  it('poultry coverage by default is unchanged and masks nothing above 5 farms', async () => {
    const r = await dashboard(org, '?speculation=volaille').expect(200);
    expect(r.body.kpis.total_farmers).toBe(5);
    expect(cell(r.body, 'Mbalmayo')).toMatchObject({ rate: 40, masked: false, farms: 5 });
    expect(cell(r.body, 'Bikok')).toBeUndefined();
  });

  it('403 for a member, a veterinaire and a prestataire, 403 for a non-member (scope unchanged)', async () => {
    // The agent reads the surveillance inside their scope (01 §3.2, R2-d): an agent without scope reads nothing, but is not refused.
    for (const role of ['membre', 'veterinaire', 'prestataire']) {
      const member = await login(`+23769300${String(++phoneSeq).padStart(4, '0')}`);
      await sql(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, $3, 'actif')`, [member.user.id, org.id, role]);
      await http.get(`/v1/organisations/${org.id}/dashboard`).set(auth(member.token)).expect(403);
    }
    const stranger = await login(`+23769300${String(++phoneSeq).padStart(4, '0')}`);
    await http.get(`/v1/organisations/${org.id}/dashboard`).set(auth(stranger.token)).expect(403);
  });
});
