/**
 * E-21 (SEC-02, decision PO Q-D14-04 du 2026-12-08, rappels-email.spec.json `scheduler.consent_filter`) : un rappel ne part par SMS
 * que si le DERNIER consentement `messages_sms` du proprietaire de la ferme est accorde ; par WhatsApp, il faut AUSSI `messages_whatsapp`
 * (EM-07). Sans accord (aucune ligne, ou dernier choix = refus) : notification dans l'application seulement, aucun SMS et aucune ligne
 * `outbound_messages` pour un canal externe. Un retrait prend effet a la passe suivante. Pile reelle : seed de demonstration, import CSV
 * par l'administratrice de la cooperative (comptes avec droit aux SMS), POST /v1/me/consents, ordonnanceur ; simulateurs (aucun envoi reel).
 */
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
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
  PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
delete process.env.REDIS_URL;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
const { DEMO } = require('../src/seed/demo');
const { todayIn } = require('../src/common/dates');
const { NotificationsScheduler } = require('../src/notifications/notifications.scheduler');
const { ParamsService } = require('../src/params/params.service');
const { EntitlementsService } = require('../src/billing/entitlements.service');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let db: Client;
const today: string = todayIn('Africa/Douala');
const auth = (t: string) => ({ authorization: `Bearer ${t}` });
const GRANTED = '+237690009961';
const NO_ROW = '+237690009962';
const REFUSED = '+237690009963';
const WITHDRAWN = '+237690009964';
const WA_BOTH = '+237690009965';
const WA_SMS_ONLY = '+237690009966';
const WA_NONE = '+237690009967';
const ALL = [GRANTED, NO_ROW, REFUSED, WITHDRAWN, WA_BOTH, WA_SMS_ONLY, WA_NONE];
const TEXT_VERSION = 'confidentialite-2026-12';

beforeAll(async () => {
  reloadConfig();
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  // Eleveurs importes par la cooperative de demonstration (sans smartphone : le plan choisit le SMS, droits de la cooperative).
  const o = await http.post('/v1/auth/otp/request').send({ phone: DEMO.phones.aicha }).expect(200);
  const aicha = (await http.post('/v1/auth/otp/verify').send({ phone: DEMO.phones.aicha, code: o.body.dev_code }).expect(200)).body.access_token;
  const csv = ['phone,name,farm_name,region,speculations', ...ALL.map((p, i) => `${p},Eleveur ${i},Ferme ${i},Centre,volaille`)].join('\n') + '\n';
  const imp = await http.post('/v1/imports').set(auth(aicha)).send({ kind: 'farmers', organisation_id: DEMO.orgId, csv }).expect(201);
  await http.post(`/v1/imports/${imp.body.job_id}/commit`).set(auth(aicha)).expect(200);
}, 180_000);
afterAll(async () => {
  jest.restoreAllMocks();
  await db?.end();
  await app?.close();
});

const userId = async (phone: string): Promise<string> => (await db.query(`SELECT id FROM users WHERE phone = $1`, [phone])).rows[0].id;
const consent = (id: string, scope: string, granted: boolean) =>
  db.query(`INSERT INTO consents (user_id, scope, granted, text_version, revoked_at) VALUES ($1, $2, $3, $4, CASE WHEN $3 THEN NULL ELSE now() END)`, [
    id,
    scope,
    granted,
    TEXT_VERSION,
  ]);
const reminderFor = async (phone: string): Promise<string> => {
  const farm = (await db.query(`SELECT f.id FROM farms f JOIN users u ON u.id = f.owner_id WHERE u.phone = $1 AND f.deleted_at IS NULL LIMIT 1`, [phone])).rows[0];
  const id = randomUUID();
  await db.query(
    `INSERT INTO reminders (id, farm_id, source_type, subject_ref, disease, kind, due_date, status, priority, short_code)
     VALUES ($1, $2, 'manuel', 'Lot 1', 'newcastle', 'protocole', $3::date, 'a_venir', 'haute', $4)`,
    [id, farm.id, today, `C${Math.floor(1000 + Math.random() * 8999)}`],
  );
  return id;
};
const journal = async (reminderId: string) =>
  (await db.query(`SELECT channel, status, recipient_phone FROM outbound_messages WHERE reminder_id = $1 ORDER BY channel`, [reminderId])).rows;
const external = async (reminderId: string) => (await journal(reminderId)).filter((j: { channel: string }) => j.channel !== 'push');
const pass = (hhmm: string) => app.get(NotificationsScheduler).runOnce(new Date(`${today}T${hhmm}:00+01:00`));

describe('E-21 : consentement aux rappels par SMS et WhatsApp (ordonnanceur)', () => {
  it('accord -> SMS ; aucune ligne ou refus (meme apres un ancien accord) -> notification dans l application seulement, aucune ligne SMS', async () => {
    const granted = await userId(GRANTED);
    const refused = await userId(REFUSED);
    await consent(granted, 'messages_sms', true);
    // Un ancien accord puis un refus : le dernier choix compte.
    await consent(refused, 'messages_sms', true);
    await db.query(`UPDATE consents SET created_at = now() - interval '2 days' WHERE user_id = $1`, [refused]);
    await consent(refused, 'messages_sms', false);
    // Un accord a une AUTRE portee (WhatsApp seul) n'ouvre pas le SMS.
    await consent(await userId(NO_ROW), 'messages_whatsapp', true);
    const rGranted = await reminderFor(GRANTED);
    const rNoRow = await reminderFor(NO_ROW);
    const rRefused = await reminderFor(REFUSED);

    await pass('09:00');

    expect(await external(rGranted)).toEqual([{ channel: 'sms', status: 'envoye', recipient_phone: GRANTED }]);
    for (const r of [rNoRow, rRefused]) {
      expect(await external(r)).toEqual([]);
      expect((await journal(r)).map((j: { channel: string }) => j.channel)).toEqual(['push']);
    }
    // Le rappel reste suivi comme envoye (la notification de l'application est partie).
    const st = (await db.query(`SELECT id, status FROM reminders WHERE id = ANY($1::uuid[]) ORDER BY id`, [[rNoRow, rRefused]])).rows;
    expect(st.every((s: { status: string }) => s.status === 'envoye')).toBe(true);
  });

  it('retrait par POST /v1/me/consents -> effet a la passe suivante (aucun SMS au pas suivant du plan)', async () => {
    const id = await userId(WITHDRAWN);
    await consent(id, 'messages_sms', true);
    // Rappel du lendemain : le pas J-1 part aujourd'hui (SMS), le pas J partira demain.
    const r = randomUUID();
    const farm = (await db.query(`SELECT id FROM farms WHERE owner_id = $1 LIMIT 1`, [id])).rows[0];
    await db.query(
      `INSERT INTO reminders (id, farm_id, source_type, subject_ref, disease, kind, due_date, status, priority, short_code)
       VALUES ($1, $2, 'manuel', 'Lot 1', 'newcastle', 'protocole', $3::date + 1, 'a_venir', 'haute', 'C7777')`,
      [r, farm.id, today],
    );
    await pass('09:00');
    expect(await external(r)).toEqual([{ channel: 'sms', status: 'envoye', recipient_phone: WITHDRAWN }]);

    // L'eleveur se connecte et retire son accord.
    const o = await http.post('/v1/auth/otp/request').send({ phone: WITHDRAWN }).expect(200);
    const token = (await http.post('/v1/auth/otp/verify').send({ phone: WITHDRAWN, code: o.body.dev_code }).expect(200)).body.access_token;
    await http.post('/v1/me/consents').set(auth(token)).send({ id: randomUUID(), scope: 'messages_sms', granted: false, text_version: TEXT_VERSION }).expect(201);

    // Passe suivante, le lendemain (jour J du rappel) : plus aucun SMS, la notification de l'application part.
    const tomorrow = (await db.query(`SELECT ($1::date + 1)::text AS d`, [today])).rows[0].d;
    await app.get(NotificationsScheduler).runOnce(new Date(`${tomorrow}T09:00:00+01:00`));
    const rows = (await db.query(`SELECT channel, plan_offset FROM outbound_messages WHERE reminder_id = $1 ORDER BY plan_offset, channel`, [r])).rows;
    expect(rows).toEqual([
      { channel: 'push', plan_offset: -1 },
      { channel: 'sms', plan_offset: -1 },
      { channel: 'push', plan_offset: 0 },
    ]);
  });

  it('WhatsApp : accord SMS ET WhatsApp -> WhatsApp ; accord SMS seul -> SMS du plan ; refus SMS -> rien (meme avec accord WhatsApp)', async () => {
    // Plan d'un pack qui declare WhatsApp avant le SMS, et formule qui donne droit a WhatsApp (contenu de pack et droits, pas le code teste).
    const params = app.get(ParamsService);
    const realPlan = params.reminderPlan.bind(params);
    jest.spyOn(params, 'reminderPlan').mockImplementation((...a: unknown[]) => {
      const p = realPlan(...(a as [never]));
      return p ? { ...p, channels: { ...p.channels, '0': ['app', 'whatsapp', 'sms'] } } : p;
    });
    const ents = app.get(EntitlementsService);
    const realFor = ents.forFarm.bind(ents);
    jest.spyOn(ents, 'forFarm').mockImplementation(async (...a: unknown[]) => {
      const e = await realFor(...(a as [never]));
      return { ...e, features: [...e.features, 'rappels_whatsapp'] };
    });
    const both = await userId(WA_BOTH);
    const smsOnly = await userId(WA_SMS_ONLY);
    const none = await userId(WA_NONE);
    await consent(both, 'messages_sms', true);
    await consent(both, 'messages_whatsapp', true);
    await consent(smsOnly, 'messages_sms', true);
    await consent(smsOnly, 'messages_whatsapp', false);
    await consent(none, 'messages_whatsapp', true);
    const rBoth = await reminderFor(WA_BOTH);
    const rSmsOnly = await reminderFor(WA_SMS_ONLY);
    const rNone = await reminderFor(WA_NONE);

    await pass('10:00');

    expect(await external(rBoth)).toEqual([{ channel: 'whatsapp', status: 'envoye', recipient_phone: WA_BOTH }]);
    expect(await external(rSmsOnly)).toEqual([{ channel: 'sms', status: 'envoye', recipient_phone: WA_SMS_ONLY }]);
    expect(await external(rNone)).toEqual([]);
    expect((await journal(rNone)).map((j: { channel: string }) => j.channel)).toEqual(['push']);

    // Retrait de WhatsApp : la passe suivante n'envoie plus par WhatsApp (nouveau rappel du jour : le plan est rejoue).
    await consent(both, 'messages_whatsapp', false);
    const rBoth2 = await reminderFor(WA_BOTH);
    await pass('10:01');
    expect(await external(rBoth2)).toEqual([{ channel: 'sms', status: 'envoye', recipient_phone: WA_BOTH }]);
    // Le rappel deja parti par WhatsApp ne repart pas par SMS au meme pas du plan.
    expect(await external(rBoth)).toEqual([{ channel: 'whatsapp', status: 'envoye', recipient_phone: WA_BOTH }]);
  });
});
