/**
 * Entites d'une ferme : espece du lot et du chien, validite reglementaire, param_version de repli, sujets du recalcul,
 * mating-check sans sire_type (EF-PAR-04, EF-VAC-04, RG-PAR-01, RG-PAR-03, Q-PAR-SPEC-01, R-SPEC-3, R-SPEC-4).
 * Packs FICTIFS (especes esp_z / esp_o / esp_a, maladies mal_z / mal_o) : le code ne connait aucune espece ni maladie.
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { copyFileSync, mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const SOURCE_PACKS = resolve(__dirname, '../../../packages/params/packs');
// Versions of the repository sources copied below (global.core, pays.CM): read, not hard-coded, so a source bump
// (pays.CM 1.2.0, R-SPEC-6) keeps the param_version expectations exact.
const srcVersion = (f: string): string => (JSON.parse(readFileSync(join(SOURCE_PACKS, f), 'utf8')) as { version: string }).version;
const CORE = `global.core@${srcVersion('global.core.json')}`;
const CM = `pays.CM@${srcVersion('pays.CM.json')}`;

/** Real global and country packs, plus fictitious filieres. */
function packsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-ent-'));
  for (const f of ['global.core.json', 'pays.CM.json']) copyFileSync(join(SOURCE_PACKS, f), join(dir, f));
  const base = { version: '1.0.0', level: 'filiere', requires: { 'global.core': '^1.0.0' }, i18n: { fr: {}, en: {} } };
  const form = (species: string, extra: Array<Record<string, unknown>> = []) => ({
    kind: 'form',
    code: `dog_${species}`,
    applies_to: 'dog',
    species,
    fields: [
      { code: 'name', type: 'text', label: 'nom', required: true, maps_to: 'name' },
      { code: 'sex', type: 'select', label: 'sexe', options: ['M', 'F'], required: true, maps_to: 'sex' },
      ...extra,
    ],
  });
  const packs: Array<Record<string, unknown>> = [
    {
      ...base,
      pack: 'filiere.zeta',
      speculations: ['zeta'],
      entities: { batch: { species: 'esp_z' }, dog: { species: 'esp_z', validity_rule: { disease: 'mal_z', default_every_days: 200 } } },
      objects: [
        { kind: 'species_profile', code: 'esp_z', management: 'individuel', categories: ['adulte'] },
        { kind: 'disease', code: 'mal_z', species: ['esp_z'], notifiable: false },
        form('esp_z', [{ code: 'taille_z', type: 'text', label: 'taille', required: true }]),
        { kind: 'vaccination_protocol', code: 'prot_z', species: 'esp_z', reference: 'birth_date', steps: [], recurring: { disease: 'mal_z', every_days: 100, route: 'injection' } },
      ],
    },
    {
      ...base,
      pack: 'filiere.alpha',
      speculations: ['alpha'],
      entities: { batch: { species: 'esp_a' } },
      objects: [{ kind: 'species_profile', code: 'esp_a', management: 'lot', categories: ['x'] }],
    },
    {
      ...base,
      pack: 'filiere.zomega',
      speculations: ['omega'],
      objects: [
        { kind: 'species_profile', code: 'esp_o', management: 'individuel', categories: ['adulte'] },
        { kind: 'disease', code: 'mal_o', species: ['esp_o'], notifiable: false },
        form('esp_o'),
        { kind: 'vaccination_protocol', code: 'prot_o', species: 'esp_o', reference: 'birth_date', steps: [], recurring: { disease: 'mal_o', every_days: 50, certificate: true, route: 'injection' } },
      ],
    },
  ];
  for (const p of packs) writeFileSync(join(dir, `${p.pack}.json`), JSON.stringify(p));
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
const { SubjectsService } = require('../src/health/subjects.service');
const { HealthEventsService } = require('../src/health/health-events.service');
const { ParamsService } = require('../src/params/params.service');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
const today: string = todayIn('Africa/Douala');
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

async function login(phone: string): Promise<string> {
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  return r2.body.access_token;
}

async function farm(token: string, speculations: string[]): Promise<string> {
  const id = randomUUID();
  await http.post('/v1/farms').set(auth(token)).send({ id, name: `Ferme ${speculations.join('-')}`, speculations, country: 'CM' }).expect((r) => { if (r.status !== 201) throw new Error(JSON.stringify(r.body)); });
  return id;
}

async function sql(query: string, params: unknown[] = []): Promise<any[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

beforeAll(async () => {
  process.env.PACKS_DIR = packsDir();
  reloadConfig();
  await sql(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await prepareRuntime(app);
  // A filiere published BEFORE `entities` existed (the startup import now requires the field): served without entities.
  await sql(`UPDATE param_pack_versions SET status = 'publie', published_at = now()
              WHERE pack_id = (SELECT id FROM param_packs WHERE code = 'filiere.zomega')`);
  app.get(ParamsService).invalidate();
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
});

afterAll(async () => {
  await app?.close();
});

describe('dog entity and validity (R-SPEC-3)', () => {
  let owner = '';
  let other = '';
  let zeta = '';
  let alpha = '';
  let omega = '';
  let alphaOwner = '';
  let omegaOwner = '';

  beforeAll(async () => {
    owner = await login('+237690010001');
    other = await login('+237690010002');
    // The free plan allows one farm per account: one account per farm, the same person is not needed here.
    zeta = await farm(owner, ['zeta']);
    alpha = await farm((alphaOwner = await login('+237690010006')), ['alpha']);
    omega = await farm((omegaOwner = await login('+237690010007')), ['omega']);
  });

  const dog = (farmId: string, token: string, body: Record<string, unknown>) =>
    http.post(`/v1/farms/${farmId}/dogs`).set(auth(token)).send({ id: randomUUID(), name: 'C', sex: 'M', ...body });
  const act = (token: string, subject: string, disease: string, date: string, id = randomUUID()) =>
    http.post('/v1/health-events').set(auth(token)).send({ id, subject_type: 'dog', subject_id: subject, event_type: 'vaccination', event_date: date, disease });

  it('EF-PAR-04 : le formulaire du chien est celui de l\'espece de l\'entite ; 422 sans le champ requis', async () => {
    const bad = await dog(zeta, owner, {}).expect(422);
    expect(bad.body.error.fields).toMatchObject({ 'attributes.taille_z': expect.any(String) });
    const r = await dog(zeta, owner, { attributes: { taille_z: 'm' } }).expect(201);
    expect(r.body).toMatchObject({ rabies_status: 'inconnu', rabies_valid_until: null });
    expect(r.body.param_version).toContain('filiere.zeta@1.0.0');
  });

  it('EF-VAC-04 : la validite suit la maladie et la duree de l\'entite (mal_z, protocole 100 j) ; un acte d\'une autre maladie ne compte pas', async () => {
    const id = randomUUID();
    await dog(zeta, owner, { id, attributes: { taille_z: 's' } }).expect(201);
    const date = addDays(today, -30);
    await act(owner, id, 'mal_z', date).expect(201);
    const d = await http.get(`/v1/dogs/${id}`).set(auth(owner)).expect(200);
    expect(d.body).toMatchObject({ rabies_status: 'a_jour', rabies_valid_until: addDays(date, 100) });
    const id2 = randomUUID();
    await dog(zeta, owner, { id: id2, attributes: { taille_z: 's' } }).expect(201);
    await act(owner, id2, 'mal_o', date).expect(422);
    expect((await http.get(`/v1/dogs/${id2}`).set(auth(owner)).expect(200)).body.rabies_status).toBe('inconnu');
  });

  it('EF-VAC-04 : expire quand le dernier acte est plus ancien que la duree', async () => {
    const id = randomUUID();
    await dog(zeta, owner, { id, attributes: { taille_z: 's' } }).expect(201);
    await act(owner, id, 'mal_z', addDays(today, -150)).expect(201);
    expect((await http.get(`/v1/dogs/${id}`).set(auth(owner)).expect(200)).body).toMatchObject({ rabies_status: 'expire', rabies_valid_until: addDays(today, -50) });
  });

  it('RG-PAR-03 : ferme sans filiere du chien (repli) : chien accepte, param_version exact avec le pack de repli, validite par la regle declaree du repli', async () => {
    const id = randomUUID();
    const r = await dog(alpha, alphaOwner, { id }).expect(201);
    expect(r.body.param_version).toBe(`${CORE}+filiere.alpha@1.0.0+${CM}+filiere.zeta@1.0.0`);
    expect((await http.get(`/v1/dogs/${id}`).set(auth(alphaOwner)).expect(200)).body.rabies_status).toBe('inconnu');
    // The fallback disease is not in the farm's own stack (the API refuses the act): the act is stored directly.
    const date = addDays(today, -40);
    const farmRow = await sql('SELECT farm_id FROM dogs WHERE id = $1', [id]);
    await sql(`INSERT INTO health_events (id, farm_id, subject_type, subject_id, event_type, event_date, disease) VALUES ($1, $2, 'dog', $3, 'vaccination', $4, 'mal_z')`, [randomUUID(), farmRow[0].farm_id, id, date]);
    expect((await http.get(`/v1/dogs/${id}`).set(auth(alphaOwner)).expect(200)).body).toMatchObject({ rabies_status: 'a_jour', rabies_valid_until: addDays(date, 200) });
  });

  it('filiere servie sans entities (implicite) : chien accepte, validite par la recurrence a certificat', async () => {
    const id = randomUUID();
    const r = await dog(omega, omegaOwner, { id }).expect(201);
    expect(r.body.param_version).toBe(`${CORE}+filiere.zomega@1.0.0+${CM}`);
    const date = addDays(today, -20);
    await act(omegaOwner, id, 'mal_o', date).expect(201);
    expect((await http.get(`/v1/dogs/${id}`).set(auth(omegaOwner)).expect(200)).body).toMatchObject({ rabies_status: 'a_jour', rabies_valid_until: addDays(date, 50) });
  });

  it('autorisation : un autre proprietaire ne cree pas de chien dans la ferme', async () => {
    await dog(zeta, other, { attributes: { taille_z: 's' } }).expect(403);
  });

  it('lot : espece fournie d\'abord, sinon entite batch de la ferme ; sans espece de lot : 422 fields.species', async () => {
    const mk = (farmId: string, body: Record<string, unknown>, token = owner) =>
      http.post(`/v1/farms/${farmId}/batches`).set(auth(token)).send({ id: randomUUID(), name: 'L', start_date: addDays(today, -3), initial_count: 10, ...body });
    expect((await mk(zeta, {}).expect(201)).body.species).toBe('esp_z');
    expect((await mk(alpha, {}, alphaOwner).expect(201)).body.species).toBe('esp_a');
    expect((await mk(alpha, { species: 'esp_x' }, alphaOwner).expect(201)).body.species).toBe('esp_x');
    const none = await mk(omega, {}, omegaOwner).expect(422);
    expect(none.body.error.fields).toHaveProperty('species');
    // blank column = absent (m4); species joins the other errors (m5)
    expect((await mk(alpha, { species: '   ' }, alphaOwner).expect(201)).body.species).toBe('esp_a');
    const both = await mk(omega, { species: '   ', name: '' }, omegaOwner).expect(422);
    expect(Object.keys(both.body.error.fields)).toEqual(expect.arrayContaining(['species', 'name']));
  });
});

describe('sujets du recalcul (R-SPEC-4)', () => {
  it('l\'espece du chien vient de l\'entite de la ferme, une seule resolution par ferme ; null : sujet sans protocole', async () => {
    const subjects = app.get(SubjectsService);
    const token = await login('+237690010003');
    const f = await farm(token, ['zeta']);
    const id = randomUUID();
    await http.post(`/v1/farms/${f}/dogs`).set(auth(token)).send({ id, name: 'R1', sex: 'M', attributes: { taille_z: 'x' } }).expect(201);
    const cache = new Map<string, string | null>();
    const spy = jest.spyOn(ParamsService.prototype, 'entityOf');
    const a = await subjects.load('dog', id, { speciesCache: cache });
    const b = await subjects.load('dog', id, { speciesCache: cache });
    expect(spy).toHaveBeenCalledTimes(1);
    spy.mockRestore();
    expect([a.species, b.species]).toEqual(['esp_z', 'esp_z']);
    expect([...cache.entries()]).toEqual([[f, 'esp_z']]);
    expect(subjects.fromDog(a.entity, null)).toMatchObject({ species: '', type: 'dog' });
    expect(await subjects.dogSpecies(randomUUID())).toBeNull();
  });
});

describe('mating-check sans sire_type (R-SPEC-4)', () => {
  let owner = '';
  let other = '';
  const ids = { m: randomUUID(), f: randomUUID(), am: randomUUID(), af: randomUUID() };

  beforeAll(async () => {
    owner = await login('+237690010004');
    other = await login('+237690010005');
    const f = await farm(owner, ['zeta']);
    await http.post(`/v1/farms/${f}/dogs`).set(auth(owner)).send({ id: ids.m, name: 'P', sex: 'M', attributes: { taille_z: 'x' } }).expect(201);
    await http.post(`/v1/farms/${f}/dogs`).set(auth(owner)).send({ id: ids.f, name: 'M', sex: 'F', attributes: { taille_z: 'x' } }).expect(201);
    await http.post(`/v1/farms/${f}/animals`).set(auth(owner)).send({ id: ids.am, species: 'esp_z', tag: 'T1', sex: 'M' }).expect(201);
    await http.post(`/v1/farms/${f}/animals`).set(auth(owner)).send({ id: ids.af, species: 'esp_z', tag: 'T2', sex: 'F' }).expect(201);
  });

  it('chiens : la table est trouvee par l\'UUID, quelle que soit l\'espece fournie (stockee telle quelle)', async () => {
    const r = await http.post('/v1/mating-checks').set(auth(owner)).send({ species: 'esp_q', sire_id: ids.m, dam_id: ids.f }).expect(200);
    expect(r.body).toMatchObject({ species: 'esp_q', verdict: 'ok' });
    const row = await sql('SELECT sire_type, dam_type, species FROM mating_checks WHERE id = $1', [r.body.id]);
    expect(row[0]).toEqual({ sire_type: 'dog', dam_type: 'dog', species: 'esp_q' });
  });

  it('animaux : meme chose', async () => {
    const r = await http.post('/v1/mating-checks').set(auth(owner)).send({ species: 'esp_z', sire_id: ids.am, dam_id: ids.af }).expect(200);
    const row = await sql('SELECT sire_type, dam_type FROM mating_checks WHERE id = $1', [r.body.id]);
    expect(row[0]).toEqual({ sire_type: 'animal', dam_type: 'animal' });
  });

  it('sire_type explicite respecte ; UUID inconnu 404 ; types melanges 422 ; species requis 422 ; autre proprietaire 403', async () => {
    await http.post('/v1/mating-checks').set(auth(owner)).send({ species: 'x', sire_type: 'animal', dam_type: 'animal', sire_id: ids.am, dam_id: ids.af }).expect(200);
    await http.post('/v1/mating-checks').set(auth(owner)).send({ species: 'x', sire_id: randomUUID(), dam_id: ids.f }).expect(404);
    const mixed = await http.post('/v1/mating-checks').set(auth(owner)).send({ species: 'x', sire_id: ids.m, dam_id: ids.af }).expect(422);
    expect(mixed.body.error.fields).toHaveProperty('dam_id');
    await http.post('/v1/mating-checks').set(auth(owner)).send({ sire_id: ids.m, dam_id: ids.f }).expect(422);
    await http.post('/v1/mating-checks').set(auth(other)).send({ species: 'x', sire_id: ids.m, dam_id: ids.f }).expect(403);
    // access is checked on every row found before the mixed-types 422 (m1)
    await http.post('/v1/mating-checks').set(auth(other)).send({ species: 'x', sire_id: ids.m, dam_id: ids.af }).expect(403);
  });
});

describe('date future : tolerance J+1 dans le fuseau du pays (Q-SYNC-05)', () => {
  let token = '';
  let farmId = '';
  const batchId = randomUUID();

  beforeAll(async () => {
    token = await login('+237690010008');
    farmId = await farm(token, ['alpha']);
    await http.post(`/v1/farms/${farmId}/batches`).set(auth(token)).send({ id: batchId, name: 'L', start_date: addDays(today, -3), initial_count: 10 }).expect(201);
  });

  const act = (date: string) =>
    http.post('/v1/health-events').set(auth(token)).send({ id: randomUUID(), subject_type: 'batch', subject_id: batchId, event_type: 'traitement', event_date: date });
  const log = (date: string) =>
    http.post(`/v1/farms/${farmId}/daily-logs`).set(auth(token)).send({ id: randomUUID(), subject_type: 'batch', subject_id: batchId, log_date: date, mortality: 0 });

  it('acte de sante : demain (fuseau du pays) accepte, apres-demain refuse (422 fields.event_date)', async () => {
    await act(addDays(today, 1)).expect(201);
    const r = await act(addDays(today, 2)).expect(422);
    expect(r.body.error.fields).toHaveProperty('event_date');
  });

  it('journal : demain accepte, apres-demain refuse (422 fields.log_date) ; validation : date mal formee 422', async () => {
    await log(addDays(today, 1)).expect(201);
    const r = await log(addDays(today, 2)).expect(422);
    expect(r.body.error.fields).toHaveProperty('log_date');
    await log('demain').expect(422);
  });

  it('autorisation : un autre compte ne saisit pas dans ce lot', async () => {
    const other = await login('+237690010009');
    await http.post('/v1/health-events').set(auth(other)).send({ id: randomUUID(), subject_type: 'batch', subject_id: batchId, event_type: 'traitement', event_date: today }).expect(403);
  });

  it('push : acte et journal dates de demain acceptes, apres-demain rejetes dans le recu (a3)', async () => {
    const pushBatch = randomUUID();
    await http.post(`/v1/farms/${farmId}/batches`).set(auth(token)).send({ id: pushBatch, name: 'P', start_date: addDays(today, -3), initial_count: 10 }).expect(201);
    const mk = (entity: string, date: string) => {
      const id = randomUUID();
      const data =
        entity === 'health_events'
          ? { farm_id: farmId, subject_type: 'batch', subject_id: pushBatch, event_type: 'traitement', event_date: date }
          : { farm_id: farmId, subject_type: 'batch', subject_id: pushBatch, log_date: date, mortality: 0 };
      return { entity, op: 'upsert', id, client_rev: 1, data };
    };
    const ok = [mk('health_events', addDays(today, 1)), mk('daily_logs', addDays(today, 2 - 1))];
    const bad = [mk('health_events', addDays(today, 2)), mk('daily_logs', addDays(today, 3))];
    const r = await http.post('/v1/sync/push').set(auth(token)).send({ device_id: 'tol', changes: [...ok, ...bad] }).expect(200);
    expect(r.body.applied.map((a: { id: string }) => a.id)).toEqual([ok[0].id, ok[1].id]);
    expect(r.body.rejected.map((x: { id: string }) => x.id)).toEqual([bad[0].id, bad[1].id]);
    expect(r.body.rejected[0].error.fields).toHaveProperty('event_date');
    expect(r.body.rejected[1].error.fields).toHaveProperty('log_date');
  });

  it('upsertForSync hors transaction du changement : refuse (atomicite acte + mouvement de stock, s2)', async () => {
    await expect(app.get(HealthEventsService).upsertForSync({ id: 'u' }, { id: randomUUID() }, {})).rejects.toThrow(/transaction/);
  });
});
