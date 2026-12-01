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

afterEach(() => jest.restoreAllMocks());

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

  it('an unexpected failure of the recomputation never rejects the pushed act: applied, subject in recompute_pending, then taken up', async () => {
    const { farmId, owner } = await setup('Coop pending', 'chien');
    const dog = await dogOf(owner, farmId);
    const reminders = app.get(RemindersService) as unknown as { recomputeNow: (...a: unknown[]) => Promise<unknown> };
    const real = reminders.recomputeNow.bind(reminders);
    const spy = jest.spyOn(reminders, 'recomputeNow').mockImplementation(async (...a: unknown[]) => {
      if (a[1] === dog) throw new TypeError('boom');
      return real(...a);
    });
    const act = randomUUID();
    const r = await pushAct(owner, dog, act);
    expect(r.status).toBe(200);
    expect(r.body.rejected).toEqual([]);
    expect(await sql(`SELECT 1 FROM health_events WHERE id = $1`, [act])).toHaveLength(1);
    expect(await sql(`SELECT subject_type, subject_id, farm_id, attempts, last_error FROM reminder_recompute_pending WHERE subject_id = $1`, [dog])).toEqual([
      { subject_type: 'dog', subject_id: dog, farm_id: farmId, attempts: 1, last_error: 'TypeError' },
    ]);
    // Still failing: the marker stays, attempts + 1.
    await app.get(RemindersService).retryPendingRecomputes();
    expect((await sql(`SELECT attempts FROM reminder_recompute_pending WHERE subject_id = $1`, [dog]))[0].attempts).toBe(2);
    // The failure is over: the subject is recomputed and leaves the list.
    spy.mockRestore();
    expect(await app.get(RemindersService).retryPendingRecomputes()).toBeGreaterThanOrEqual(1);
    expect(await sql(`SELECT 1 FROM reminder_recompute_pending WHERE subject_id = $1`, [dog])).toEqual([]);
    expect((await openReminders(dog)).some((x) => x.disease === 'rage')).toBe(true);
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
