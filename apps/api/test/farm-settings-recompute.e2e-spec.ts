/**
 * Q-PAR-WF-08 (3) : un reglage invalide ne casse ni le recalcul ni la synchro (revue v9-ferme-fermee B1, m3, m11).
 * PUT du scenario B1 et offset_days 1e9 -> 422 sans rien enregistrer ; reglage invalide deja en base -> les rappels de rage restent,
 * l'acte pousse est accepte ; une erreur inattendue du recalcul n'invalide jamais l'acte (recompute_pending, puis reprise) ;
 * un protocole en erreur est saute sans fermer ses rappels. Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import { Logger } from '@nestjs/common';
import { RemindersService } from '../src/health/reminders.service';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  PACKS_DIR: resolve(__dirname, '../../../packages/params/packs'),
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp, prepareRuntime } = require('../src/bootstrap');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
type Who = { h: Record<string, string>; id: string; phone: string };

async function sql(query: string, params: unknown[] = []): Promise<any[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

let seq = 0;
const nextPhone = () => `+2376900${String(80000 + ++seq).padStart(5, '0')}`;

async function login(phone = nextPhone(), roles: string[] = []): Promise<Who> {
  const once = async () => {
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
    return { h: { authorization: `Bearer ${r2.body.access_token}` }, id: r2.body.user.id as string, phone };
  };
  const a = await once();
  if (!roles.length) return a;
  await sql(`UPDATE users SET platform_roles = $2 WHERE phone = $1`, [phone, roles]);
  return once();
}
async function org(name: string): Promise<string> {
  return (await sql(`INSERT INTO organisations (name, country, currency) VALUES ($1,'CM','XAF') RETURNING id`, [name]))[0].id;
}
async function member(userId: string, orgId: string, role: string, scope: string[] = []): Promise<string> {
  return (await sql(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope, status) VALUES ($1,$2,$3,$4::jsonb,'actif') RETURNING id`, [userId, orgId, role, JSON.stringify(scope)]))[0].id;
}
async function consent(owner: Who, organisationId: string, granted = true, scope = 'partage_organisation') {
  return http.post('/v1/me/consents').set(owner.h).send({ scope, granted, text_version: 'v1', organisation_id: organisationId });
}
/** An org with an owner (member), its farm attached with the consent, and one person per role. */
async function setup(label: string, speculation = 'volaille') {
  const o = await org(label);
  const owner = await login();
  await member(owner.id, o, 'membre');
  expect((await consent(owner, o)).status).toBe(201);
  const farmId = randomUUID();
  await http.post('/v1/farms').set(owner.h).send({ id: farmId, name: 'Ferme', speculations: [speculation], country: 'CM', organisation_id: o }).expect(201);
  const who: Record<string, Who> = {};
  for (const role of ['admin', 'proprietaire', 'veterinaire', 'agent', 'membre']) {
    who[role] = await login();
    await member(who[role].id, o, role, role === 'agent' ? [farmId] : []);
  }
  return { o, owner, farmId, who };
}

beforeAll(async () => {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  reloadConfig();
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await prepareRuntime(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
});

afterAll(async () => {
  await new Promise((r) => setTimeout(r, 300));
  await app?.close();
});

// Each test starts and ends with an empty table: counts of subjects retried do not depend on the order of the tests.
beforeEach(async () => {
  await sql(`DELETE FROM reminder_recompute_pending`);
});
afterEach(async () => {
  jest.restoreAllMocks();
  await sql(`DELETE FROM reminder_recompute_pending`);
});

const PROTO = 'vaccination_protocol:chien_cm';
const today = () => new Date().toISOString().slice(0, 10);
const addDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

async function dogOf(owner: Who, farmId: string): Promise<string> {
  const dog = randomUUID();
  await http.post(`/v1/farms/${farmId}/dogs`).set(owner.h).send({ id: dog, name: 'Rex', sex: 'M', birth_date: addDays(today(), -40) }).expect(201);
  return dog;
}
const openReminders = (dog: string) => sql(`SELECT step, disease, protocol_code, kind FROM reminders WHERE subject_id = $1 AND status IN ('a_venir','envoye') ORDER BY step`, [dog]);
const pushAct = (who: Who, dog: string, id: string, rev = 1) =>
  http.post('/v1/sync/push').set(who.h).send({ device_id: 'dev-w8', changes: [{ entity: 'health_events', op: 'upsert', id, client_rev: rev, data: { subject_type: 'dog', subject_id: dog, event_type: 'vaccination', event_date: today(), disease: 'rage' } }] });

describe('PUT /farms/{id}/settings : element nouveau invalide (scenario B1) -> 422, rien enregistre', () => {
  it.each([
    ['offset_days text', { steps: [{ code: 'zz', offset_days: 'abc', disease: 'rage' }] }],
    ['offset_days 1e9', { steps: [{ code: 'zz', offset_days: 1e9, disease: 'rage' }] }],
    ['offset_days 1e7', { steps: [{ code: 'zz', offset_days: 1e7, disease: 'rage' }] }],
  ])('%s', async (_n, value) => {
    const { farmId, owner } = await setup('Coop B1', 'chien');
    const r = await http.put(`/v1/farms/${farmId}/settings`).set(owner.h).send({ overrides: { [PROTO]: value } });
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe('RG-PAR-01');
    expect(r.body.error.details.rejected.length).toBeGreaterThan(0);
    expect(await sql(`SELECT 1 FROM farm_settings WHERE farm_id = $1`, [farmId])).toEqual([]);
    expect((await sql(`SELECT object_ref FROM param_override_events WHERE farm_id = $1`, [farmId])).every((e) => e.object_ref === PROTO)).toBe(true);
  });

  it('object_ref of the journal is the whole key received (message_template:<code>:<channel>:<lang>), m3', async () => {
    const { farmId, owner } = await setup('Coop m3', 'chien');
    const r = await http
      .put(`/v1/farms/${farmId}/settings`)
      .set(owner.h)
      .send({ overrides: { 'message_template:rappel_sms:sms:fr': { text: 'x' }, 'message_template:rappel_sms:sms:en': { text: 'y' } } });
    expect(r.status).toBe(422);
    const refs = (await sql(`SELECT DISTINCT object_ref FROM param_override_events WHERE farm_id = $1`, [farmId])).map((e) => e.object_ref as string);
    expect(refs.length).toBeGreaterThan(0);
    for (const ref of refs) expect(ref.split(':')).toHaveLength(4);
  });
});

describe('PUT : un element nouveau que le moteur ignorerait est refuse (n5)', () => {
  it.each([
    ['{code, route}', { steps: [{ code: 'zz', route: 'orale' }] }],
    ['{code, note}', { steps: [{ code: 'zz', note: 'x' }] }],
  ])('%s sur chien_cm : 422 RG-PAR-01, rien enregistre', async (_n, value) => {
    const { farmId, owner } = await setup('Coop n5', 'chien');
    const r = await http.put(`/v1/farms/${farmId}/settings`).set(owner.h).send({ overrides: { [PROTO]: value } });
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe('RG-PAR-01');
    const props = r.body.error.details.rejected.map((x: { property: string }) => x.property);
    expect(props).toEqual(['steps.zz.offset_days', 'steps.zz.disease']);
    expect(r.body.error.details.rejected.every((x: { reason: string }) => x.reason === 'element_invalide')).toBe(true);
    expect(await sql(`SELECT 1 FROM farm_settings WHERE farm_id = $1`, [farmId])).toEqual([]);
  });

  it('a change the engine accepts (route of an existing step) is still saved', async () => {
    const { farmId, owner } = await setup('Coop n5 ok', 'chien');
    await http.put(`/v1/farms/${farmId}/settings`).set(owner.h).send({ overrides: { [PROTO]: { steps: [{ code: 'rage_m3', route: 'orale' }] } } }).expect(200);
  });
});

describe('un reglage invalide deja en base ne casse ni le recalcul ni la synchro', () => {
  it('stored B1 setting: the act pushed is accepted, the rabies reminder is there', async () => {
    const { farmId, owner } = await setup('Coop base', 'chien');
    await sql(`INSERT INTO farm_settings (farm_id, overrides) VALUES ($1, $2::jsonb)`, [
      farmId,
      JSON.stringify({ [PROTO]: { steps: [{ code: 'zz', offset_days: 'abc', disease: 'rage' }, { code: 'yy', offset_days: 1e9, disease: 'rage' }] } }),
    ]);
    const dog = await dogOf(owner, farmId);
    const act = randomUUID();
    const r = await pushAct(owner, dog, act);
    expect(r.status).toBe(200);
    expect(r.body.rejected).toEqual([]);
    expect(await sql(`SELECT 1 FROM health_events WHERE id = $1`, [act])).toHaveLength(1);
    const open = await openReminders(dog);
    expect(open.some((x) => x.disease === 'rage')).toBe(true);
    expect(open.some((x) => x.step === 'zz' || x.step === 'yy')).toBe(false);
    const got = await http.get(`/v1/farms/${farmId}/settings`).set(owner.h).expect(200);
    expect(got.body.rejected.length).toBeGreaterThan(0);
  });

  const due = (dog: string) => sql(`UPDATE reminder_recompute_pending SET next_attempt_at = now() WHERE subject_id = $1`, [dog]);
  const marker = (dog: string) => sql(`SELECT attempts, last_error, abandoned_at, next_attempt_at > now() AS later FROM reminder_recompute_pending WHERE subject_id = $1`, [dog]);
  const failFor = (dog: string) => {
    const reminders = app.get(RemindersService) as unknown as { recomputeNow: (...a: unknown[]) => Promise<unknown> };
    const real = reminders.recomputeNow.bind(reminders);
    return jest.spyOn(reminders, 'recomputeNow').mockImplementation(async (...a: unknown[]) => {
      if (a[1] === dog) throw new TypeError('boom');
      return real(...a);
    });
  };

  it('an unexpected failure of the recomputation never rejects the pushed act: applied, subject pending, retried with a doubling delay, abandoned after RECOMPUTE_MAX_RETRIES (row kept), then settled', async () => {
    const { farmId, owner } = await setup('Coop pending', 'chien');
    const dog = await dogOf(owner, farmId);
    const spy = failFor(dog);
    const act = randomUUID();
    const r = await pushAct(owner, dog, act);
    expect(r.status).toBe(200);
    expect(r.body.rejected).toEqual([]);
    expect(await sql(`SELECT 1 FROM health_events WHERE id = $1`, [act])).toHaveLength(1);
    expect(await sql(`SELECT subject_type, subject_id, farm_id, attempts, last_error FROM reminder_recompute_pending WHERE subject_id = $1`, [dog])).toEqual([
      { subject_type: 'dog', subject_id: dog, farm_id: farmId, attempts: 1, last_error: 'TypeError' },
    ]);
    const svc = app.get(RemindersService);
    // A marker written by a push is due at once: the retry fails, attempts 2, next attempt in the future.
    await svc.retryPendingRecomputes();
    expect(await marker(dog)).toEqual([{ attempts: 2, last_error: 'TypeError', abandoned_at: null, later: true }]);
    expect(await svc.retryPendingRecomputes()).toBe(0); // not due: nothing is tried (no starvation of the others)
    expect((await marker(dog))[0].attempts).toBe(2);
    // Third failure = RECOMPUTE_MAX_RETRIES (3): abandoned, the row is kept.
    await due(dog);
    await svc.retryPendingRecomputes();
    const abandoned = (await marker(dog))[0];
    expect(abandoned.attempts).toBe(3);
    expect(abandoned.abandoned_at).not.toBeNull();
    await due(dog);
    expect(await svc.retryPendingRecomputes()).toBe(0); // an abandoned subject is not retried
    // A new failing act reopens the abandoned row (attempts 1); the failure is over: the retry settles it and deletes it.
    await pushAct(owner, dog, randomUUID(), 2);
    expect((await marker(dog))[0]).toMatchObject({ attempts: 1, abandoned_at: null });
    spy.mockRestore();
    expect(await svc.retryPendingRecomputes()).toBe(1);
    expect(await marker(dog)).toEqual([]);
    expect((await openReminders(dog)).some((x) => x.disease === 'rage')).toBe(true);
  });

  it('a subject locked by another run is skipped (FOR UPDATE SKIP LOCKED), its row is kept; once free it is settled', async () => {
    const { farmId, owner } = await setup('Coop skip', 'chien');
    const dog = await dogOf(owner, farmId);
    await sql(`INSERT INTO reminder_recompute_pending (subject_type, subject_id, farm_id, last_error) VALUES ('dog', $1, $2, 'x')`, [dog, farmId]);
    const c = new Client({ connectionString: TEST_DB });
    await c.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT 1 FROM reminder_recompute_pending WHERE subject_id = $1 FOR UPDATE`, [dog]);
      expect(await app.get(RemindersService).retryPendingRecomputes()).toBe(0);
      expect(await marker(dog)).toHaveLength(1);
      await c.query('COMMIT');
    } finally {
      await c.end();
    }
    expect(await app.get(RemindersService).retryPendingRecomputes()).toBe(1);
    expect(await marker(dog)).toEqual([]);
  });

  it('the table refuses a subject type other than batch, dog, animal (R4)', async () => {
    await expect(sql(`INSERT INTO reminder_recompute_pending (subject_type, subject_id) VALUES ('farm', $1)`, [randomUUID()])).rejects.toThrow(/check/i);
  });

  it('a recomputation that succeeds the normal way deletes the marker of the subject (R6)', async () => {
    const { farmId, owner } = await setup('Coop r6', 'chien');
    const dog = await dogOf(owner, farmId);
    await sql(`INSERT INTO reminder_recompute_pending (subject_type, subject_id, farm_id, last_error) VALUES ('dog', $1, $2, 'x')`, [dog, farmId]);
    await app.get(RemindersService).recompute('dog', dog);
    expect(await marker(dog)).toEqual([]);
  });

  it('M1 race: a marker rewritten by a push not yet committed survives the DELETE of a recomputation that did not see its act', async () => {
    const { farmId, owner } = await setup('Coop course', 'chien');
    const dog = await dogOf(owner, farmId);
    await sql(`INSERT INTO reminder_recompute_pending (subject_type, subject_id, farm_id, last_error) VALUES ('dog', $1, $2, 'old')`, [dog, farmId]);
    const push = new Client({ connectionString: TEST_DB });
    await push.connect();
    try {
      await push.query('BEGIN');
      // What the failing push writes in its transaction (same statement as RemindersService.recompute, tolerant mode).
      await push.query(`UPDATE reminder_recompute_pending SET marked_at = clock_timestamp(), last_error = 'race', attempts = attempts + 1 WHERE subject_id = $1`, [dog]);
      const web = app.get(RemindersService).recompute('dog', dog); // normal path: its DELETE waits for the push
      await new Promise((r) => setTimeout(r, 800));
      await push.query('COMMIT');
      await web;
    } finally {
      await push.end();
    }
    expect(await sql(`SELECT last_error FROM reminder_recompute_pending WHERE subject_id = $1`, [dog])).toEqual([{ last_error: 'race' }]);
  });

  it('M1 race B: the marker is rewritten between the read of the version and the DELETE (push started before, committed long after): kept', async () => {
    const { farmId, owner } = await setup('Coop course B', 'chien');
    const dog = await dogOf(owner, farmId);
    await sql(`INSERT INTO reminder_recompute_pending (subject_type, subject_id, farm_id, last_error) VALUES ('dog', $1, $2, 'old')`, [dog, farmId]);
    const reminders = app.get(RemindersService) as unknown as { recomputeNow: (...a: unknown[]) => Promise<unknown> };
    const real = reminders.recomputeNow.bind(reminders);
    jest.spyOn(reminders, 'recomputeNow').mockImplementation(async (...a: unknown[]) => {
      const r = await real(...a);
      // A push commits its rewritten marker well after the recomputation started (no margin could cover an arbitrary delay).
      await sql(`UPDATE reminder_recompute_pending SET marked_at = clock_timestamp(), last_error = 'later' WHERE subject_id = $1`, [dog]);
      return r;
    });
    await app.get(RemindersService).recompute('dog', dog);
    expect(await sql(`SELECT last_error FROM reminder_recompute_pending WHERE subject_id = $1`, [dog])).toEqual([{ last_error: 'later' }]);
  });

  it('M1 race C: a marker written just before the recomputation (committed) is the version it saw: deleted at once', async () => {
    const { farmId, owner } = await setup('Coop course C', 'chien');
    const dog = await dogOf(owner, farmId);
    await sql(`INSERT INTO reminder_recompute_pending (subject_type, subject_id, farm_id, last_error) VALUES ('dog', $1, $2, 'fresh')`, [dog, farmId]);
    await app.get(RemindersService).recompute('dog', dog);
    expect(await marker(dog)).toEqual([]);
  });

  it('sync path: the marker this instance wrote is deleted by its own successful recomputation, a rewritten one is not', async () => {
    const { farmId, owner } = await setup('Coop sync marque', 'chien');
    const dog = await dogOf(owner, farmId);
    const svc = app.get(RemindersService);
    const reminders = svc as unknown as { recomputeNow: (...a: unknown[]) => Promise<unknown> };
    const real = reminders.recomputeNow.bind(reminders);
    let fail = true;
    jest.spyOn(reminders, 'recomputeNow').mockImplementation(async (...a: unknown[]) => {
      if (fail) throw new TypeError('boom');
      return real(...a);
    });
    await svc.recompute('dog', dog, { tolerant: true });
    expect(await marker(dog)).toHaveLength(1);
    fail = false;
    await svc.recompute('dog', dog, { tolerant: true }); // succeeds: deletes the version it wrote
    expect(await marker(dog)).toEqual([]);
    fail = true;
    await svc.recompute('dog', dog, { tolerant: true });
    await sql(`UPDATE reminder_recompute_pending SET marked_at = clock_timestamp(), last_error = 'other push' WHERE subject_id = $1`, [dog]);
    fail = false;
    await svc.recompute('dog', dog, { tolerant: true });
    expect(await sql(`SELECT last_error FROM reminder_recompute_pending WHERE subject_id = $1`, [dog])).toEqual([{ last_error: 'other push' }]);
  });

  it('failure AFTER partial writes of reminders (n3): act and partial state are committed, the retry brings a coherent state', async () => {
    const { farmId, owner } = await setup('Coop partiel', 'chien');
    const dog = await dogOf(owner, farmId);
    const { Repository } = require('typeorm'); // eslint-disable-line @typescript-eslint/no-var-requires
    const realSave = Repository.prototype.save;
    const spy = jest.spyOn(Repository.prototype, 'save').mockImplementation(function (this: { metadata: { name: string } }, ent: unknown, ...rest: unknown[]) {
      const open = Array.isArray(ent) && ent.some((x: { status?: string }) => x?.status === 'a_venir' || x?.status === 'envoye');
      if (this.metadata?.name === 'Reminder' && open) throw new TypeError('boom after the closing rows were written');
      return realSave.call(this, ent, ...rest);
    });
    const act = randomUUID();
    const r = await pushAct(owner, dog, act);
    spy.mockRestore();
    expect(r.status).toBe(200);
    expect(r.body.rejected).toEqual([]);
    expect(await sql(`SELECT 1 FROM health_events WHERE id = $1`, [act])).toHaveLength(1);
    expect(await marker(dog)).toHaveLength(1);
    expect(await app.get(RemindersService).retryPendingRecomputes()).toBe(1);
    expect(await marker(dog)).toEqual([]);
    const open = await openReminders(dog);
    expect(new Set(open.map((x) => x.step)).size).toBe(open.length); // no duplicated open step
    expect(open.some((x) => x.disease === 'rage')).toBe(true);
  });

  it('a business error (AppError) keeps rejecting the change, as before', async () => {
    const { farmId, owner } = await setup('Coop apperror', 'chien');
    const dog = await dogOf(owner, farmId);
    const r = await http.post('/v1/sync/push').set(owner.h).send({ device_id: 'dev-w8', changes: [{ entity: 'health_events', op: 'upsert', id: randomUUID(), client_rev: 1, data: { subject_type: 'dog', subject_id: dog, event_type: 'inconnu' } }] });
    expect(r.status).toBe(200);
    expect(r.body.rejected).toHaveLength(1);
  });
});

describe('isolation par protocole au recalcul', () => {
  it('a protocol failing unexpectedly is skipped (error logged), its open reminders stay open', async () => {
    const { farmId, owner } = await setup('Coop isolement', 'chien');
    const dog = await dogOf(owner, farmId);
    const before = await openReminders(dog);
    expect(before.length).toBeGreaterThan(0);
    const codes = [...new Set(before.map((b) => b.protocol_code as string))].filter(Boolean);
    expect(codes.length).toBeGreaterThan(0);
    const mod = require('../src/params/engine/reminders'); // eslint-disable-line @typescript-eslint/no-var-requires
    const real = mod.computeProtocolReminders;
    const logger = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    jest.spyOn(mod, 'computeProtocolReminders').mockImplementation((...a: unknown[]) => {
      if ((a[0] as { code: string }).code === codes[0]) throw new RangeError('Invalid time value');
      return real(...a);
    });
    await app.get(RemindersService).recompute('dog', dog);
    expect(await openReminders(dog)).toEqual(before); // nothing closed « hors protocole », nothing lost
    expect(logger).toHaveBeenCalledWith(expect.stringContaining(`protocole ${codes[0]} saute`));
    expect(logger.mock.calls.map((c) => String(c[0])).join('\n')).not.toContain('Rex');
  });

  it('an invalid element of a protocol is warned about once per farm and protocol, without personal data', async () => {
    const { farmId, owner } = await setup('Coop warn', 'chien');
    const dog = await dogOf(owner, farmId);
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const mod = require('../src/params/engine/reminders'); // eslint-disable-line @typescript-eslint/no-var-requires
    const real = mod.computeProtocolReminders;
    jest.spyOn(mod, 'computeProtocolReminders').mockImplementation((...a: unknown[]) => real(a[0], ...a.slice(1)));
    const svc = app.get(RemindersService);
    const resolved = svc as unknown as { params: { protocols: (...x: unknown[]) => Array<{ steps: unknown[] }> } };
    const origProtocols = resolved.params.protocols.bind(resolved.params);
    jest.spyOn(resolved.params, 'protocols').mockImplementation((...x: unknown[]) => origProtocols(...x).map((p) => ({ ...p, steps: [...p.steps, { code: 'zz', offset_days: 'abc', disease: 'rage' }] })));
    await svc.recompute('dog', dog);
    await svc.recompute('dog', dog);
    const lines = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('reglage de protocole invalide'));
    expect(lines.length).toBeGreaterThan(0);
    expect(new Set(lines).size).toBe(lines.length); // each line once, however many recomputations
    expect(lines.join('')).toContain(farmId);
    expect(lines.join('')).not.toContain('Rex');
  });
});
