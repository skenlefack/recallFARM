/**
 * Reglages de ferme d'une forme qui contournerait les politiques pointees (Q-PAR-WF-05 f, RG-PAR-01, ENGINES.md §1) :
 * PUT /v1/farms/{id}/settings resout la pile de la ferme avec les surcharges et refuse (422) toute surcharge rejetee.
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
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

async function sql(query: string, params: unknown[] = []): Promise<Array<Record<string, unknown>>> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

async function ownerWithFarm(phone: string, speculation: string): Promise<{ h: Record<string, string>; farmId: string }> {
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const h = { authorization: `Bearer ${r2.body.access_token}` };
  const farmId = randomUUID();
  await http.post('/v1/farms').set(h).send({ id: farmId, name: 'Ferme', speculations: [speculation], country: 'CM' }).expect(201);
  return { h, farmId };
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

describe('PUT /v1/farms/{id}/settings : forme d un objet gouverne (Q-PAR-WF-05 f, RG-PAR-01)', () => {
  it('refuses {"recurring": null} and {"recurring": 400} on the rabies protocol (422), nothing stored, attempt journaled', async () => {
    const { h, farmId } = await ownerWithFarm('+237690071001', 'chien');
    for (const recurring of [null, 400]) {
      const r = await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: { 'vaccination_protocol:chien_cm': { recurring } } });
      expect(r.status).toBe(422);
      expect(JSON.stringify(r.body)).toContain('RG-PAR-01');
      expect(JSON.stringify(r.body)).toContain('"property":"recurring"');
    }
    expect((await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200)).body.overrides).toEqual({});
    const events = await sql(`SELECT object_ref, property, policy, by_pack FROM param_override_events WHERE farm_id = $1 ORDER BY at`, [farmId]);
    expect(events).toEqual([
      { object_ref: 'vaccination_protocol:chien_cm', property: 'recurring', policy: 'verrouillee', by_pack: 'ferme' },
      { object_ref: 'vaccination_protocol:chien_cm', property: 'recurring', policy: 'verrouillee', by_pack: 'ferme' },
    ]);
  });

  it('refuses {"params": 5} on the mortality alert (bounded threshold), accepts a threshold within the bounds', async () => {
    const { h, farmId } = await ownerWithFarm('+237690071002', 'volaille');
    const bad = await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: { 'alert_rule:mortalite_journaliere': { params: 5 } } });
    expect(bad.status).toBe(422);
    expect(JSON.stringify(bad.body)).toContain('"property":"params"');
    const ok = { 'alert_rule:mortalite_journaliere': { params: { seuil_mortalite_jour_pct: 2 } } };
    await http.put(`/v1/farms/${farmId}/settings`).set(h).send({ overrides: ok }).expect(200);
    expect((await http.get(`/v1/farms/${farmId}/settings`).set(h).expect(200)).body.overrides).toEqual(ok);
  });
});
