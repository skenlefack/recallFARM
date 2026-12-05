/**
 * Escalation of a critical alert on a REAL database (contre-revue P1.3 mn-3): the journal query of `notify`
 * (outbound_messages by alert_event_id + plan_offset, status, queued_at) runs for real, and each channel of a level is
 * sent once: never again once handled, again with THE SAME row id after a crash during its send, not yet when its
 * row is recent. Runs against TEST_DATABASE_URL (schema reset + migrations + seed), two roles when configured.
 */
import { mkdtempSync } from 'fs';
import { randomUUID } from 'crypto';
import { tmpdir } from 'os';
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
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { Farm } = require('../src/database/entities');
const { AlertsService } = require('../src/alerts/alerts.service');
const { MessagingService } = require('../src/notifications/messaging.service');
const { DataSource } = require('typeorm');
/* eslint-enable @typescript-eslint/no-var-requires */

const PHONE = '+237690008822';
let app: NestExpressApplication;
let owner: Client;
let alerts: { open: (i: Record<string, unknown>) => Promise<{ id: string }>; escalate: (now?: Date, deadline?: number) => Promise<number> };
const farmId = randomUUID();
let alertId = '';

type Row = { id: string; channel: string; status: string; plan_offset: number };
const rows = async (level: number): Promise<Row[]> =>
  (await owner.query(`SELECT id, channel, status, plan_offset FROM outbound_messages WHERE alert_event_id = $1 AND plan_offset = $2 ORDER BY channel`, [alertId, level])).rows;
const step2 = async () => ((await owner.query(`SELECT escalation FROM alert_events WHERE id = $1`, [alertId])).rows[0].escalation as Array<{ level: number; done: boolean; state?: string }>).find((s) => s.level === 2);
/** Puts step 2 back to "en_cours" (as after a crash), due now. */
const reopenStep2 = () =>
  owner.query(
    `UPDATE alert_events SET escalation = (SELECT jsonb_agg(CASE WHEN (e->>'level')::int = 2 THEN e || '{"done": false, "state": "en_cours"}'::jsonb ELSE e END) FROM jsonb_array_elements(escalation) e) WHERE id = $1`,
    [alertId],
  );
const escalate = () => alerts.escalate(new Date(), Date.now() + 50_000);

beforeAll(async () => {
  reloadConfig();
  owner = new Client({ connectionString: TEST_DB });
  await owner.connect();
  await owner.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  const http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  const r1 = await http.post('/v1/auth/otp/request').send({ phone: PHONE }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone: PHONE, code: r1.body.dev_code }).expect(200);
  await http.post('/v1/farms').set({ authorization: `Bearer ${r2.body.access_token}` }).send({ id: farmId, name: 'Ferme Escalade', speculations: ['volaille'], country: 'CM' }).expect(201);
  alerts = app.get(AlertsService);
  const farm = await app.get(DataSource).getRepository(Farm).findOne({ where: { id: farmId } });
  const a = await alerts.open({ farm, rule_code: 'temp_haute', source: 'iot', severity: 'critique', title: 'Temperature', reason: '41 °C', trigger_value: { value: 41 } });
  alertId = a.id;
  // Step 2 due now (normally 15 min after the opening).
  await owner.query(
    `UPDATE alert_events SET escalation = (SELECT jsonb_agg(CASE WHEN (e->>'level')::int = 2 THEN jsonb_set(e, '{at}', to_jsonb((now() - interval '1 minute')::text)) ELSE e END) FROM jsonb_array_elements(escalation) e) WHERE id = $1`,
    [alertId],
  );
});

afterAll(async () => {
  await owner?.end();
  await app?.close();
});

describe('escalade sur une vraie base : un envoi par canal et par niveau (mn-3, MB-1)', () => {
  it('a l’ouverture, le niveau 1 journalise push et SMS avec plan_offset = 1', async () => {
    expect((await rows(1)).map((r) => [r.channel, r.status])).toEqual([
      ['push', 'envoye'],
      ['sms', 'envoye'],
    ]);
  });

  it('le passage d’escalade envoie le niveau 2 une fois et ferme l’etape', async () => {
    expect(await escalate()).toBe(1);
    expect((await rows(2)).map((r) => [r.channel, r.status])).toEqual([
      ['push', 'envoye'],
      ['sms', 'envoye'],
    ]);
    expect(await step2()).toMatchObject({ done: true });
    expect((await step2())?.state).toBeUndefined();
  });

  it('etape retrouvee en_cours avec ses canaux deja traites : aucun nouvel envoi, etape fermee', async () => {
    await reopenStep2();
    expect(await escalate()).toBe(1);
    expect(await rows(2)).toHaveLength(2);
    expect(await step2()).toMatchObject({ done: true });
  });

  it('ligne SMS restee en_file depuis plus de 30 s (arret pendant l’envoi) : renvoyee avec le MEME id', async () => {
    const sms = (await rows(2)).find((r) => r.channel === 'sms')!;
    await owner.query(`UPDATE outbound_messages SET status = 'en_file', queued_at = now() - interval '1 minute' WHERE id = $1`, [sms.id]);
    await reopenStep2();
    expect(await escalate()).toBe(1);
    const after = await rows(2);
    expect(after).toHaveLength(2);
    expect(after.find((r) => r.channel === 'sms')).toMatchObject({ id: sms.id, status: 'envoye' });
    expect(await step2()).toMatchObject({ done: true });
  });

  it('seuil compte par l’horloge de la base : en_file depuis 33 s (< 30 s + 5 s) n’est pas reprise (mn-B)', async () => {
    const sms = (await rows(2)).find((r) => r.channel === 'sms')!;
    await owner.query(`UPDATE outbound_messages SET status = 'en_file', queued_at = now() - interval '33 seconds' WHERE id = $1`, [sms.id]);
    await reopenStep2();
    expect(await escalate()).toBe(0);
    expect((await rows(2)).find((r) => r.channel === 'sms')).toMatchObject({ id: sms.id, status: 'en_file' });
  });

  it('reservation atomique : deux reprises simultanees de la meme ligne, un seul envoi (mn-A)', async () => {
    const sms = (await rows(2)).find((r) => r.channel === 'sms')!;
    await owner.query(`UPDATE outbound_messages SET status = 'en_file', queued_at = now() - interval '1 minute' WHERE id = $1`, [sms.id]);
    const messaging = app.get(MessagingService);
    const input = { channel: 'sms', phone: PHONE, text: 'test', template_code: 'alerte', alert_event_id: alertId, plan_offset: 2 };
    const [a, b] = await Promise.all([messaging.resend(sms.id, input), messaging.resend(sms.id, input)]);
    expect([a, b].filter((r) => r !== null)).toHaveLength(1);
    expect((await rows(2)).find((r) => r.channel === 'sms')).toMatchObject({ id: sms.id, status: 'envoye' });
    expect(await rows(2)).toHaveLength(2);
    // Back to the state of the previous test for the next one.
    await owner.query(`UPDATE outbound_messages SET status = 'en_file', queued_at = now() WHERE id = $1`, [sms.id]);
  });

  it('ligne SMS en_file recente : aucun envoi, l’etape reste en_cours', async () => {
    const sms = (await rows(2)).find((r) => r.channel === 'sms')!;
    await owner.query(`UPDATE outbound_messages SET status = 'en_file', queued_at = now() WHERE id = $1`, [sms.id]);
    await reopenStep2();
    expect(await escalate()).toBe(0);
    expect((await rows(2)).find((r) => r.channel === 'sms')).toMatchObject({ id: sms.id, status: 'en_file' });
    expect(await step2()).toMatchObject({ done: false, state: 'en_cours' });
  });
});
