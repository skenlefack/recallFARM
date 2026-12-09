/**
 * Q-MDP-01bis (decision PO du 2026-12-08, revue R-1/B1) : la regle « aucun SMS vers un numero non prouve » vise SEULEMENT le numero saisi a
 * l'inscription du site (compte du site : adresse prouvee, numero jamais prouve). Un eleveur importe ou invite par une cooperative, sans smartphone
 * et sans aucune preuve, recoit ses rappels SMS (rage comprise) et la reponse a ses SMS entrants. Pile reelle : seed de demonstration,
 * import CSV par l'administratrice de la cooperative, ordonnanceur des rappels, SMS entrant ; fournisseur simulateur (aucun envoi reel).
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
const { MessagingService } = require('../src/notifications/messaging.service');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let db: Client;
const today: string = todayIn('Africa/Douala');
const auth = (t: string) => ({ authorization: `Bearer ${t}` });
const IMPORTED = '+237690009951';
const SITE_LIKE = '+237690009952';
const SITE = '+237690009954';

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
  // L'administratrice de la cooperative importe deux eleveurs sans smartphone (comptes provisoires, aucune preuve).
  const o = await http.post('/v1/auth/otp/request').send({ phone: DEMO.phones.aicha }).expect(200);
  const aicha = (await http.post('/v1/auth/otp/verify').send({ phone: DEMO.phones.aicha, code: o.body.dev_code }).expect(200)).body.access_token;
  const csv = `phone,name,farm_name,region,speculations\n${IMPORTED},Eleveur Importe,Ferme Importee,Centre,volaille\n${SITE_LIKE},Eleveur Site,Ferme Site,Centre,volaille\n`;
  const imp = await http.post('/v1/imports').set(auth(aicha)).send({ kind: 'farmers', organisation_id: DEMO.orgId, csv }).expect(201);
  await http.post(`/v1/imports/${imp.body.job_id}/commit`).set(auth(aicha)).expect(200);
}, 180_000);
afterAll(async () => {
  await db?.end();
  await app?.close();
});

const userOf = async (phone: string) => (await db.query(`SELECT id, account_status, has_smartphone, phone_verified_at, email_verified_at, otp_verified FROM users WHERE phone = $1`, [phone])).rows[0];
const reminderFor = async (ownerId: string): Promise<string> => {
  const farm = (await db.query(`SELECT id FROM farms WHERE owner_id = $1 AND deleted_at IS NULL LIMIT 1`, [ownerId])).rows[0];
  const id = randomUUID();
  await db.query(
    `INSERT INTO reminders (id, farm_id, source_type, subject_ref, disease, kind, due_date, status, priority, short_code)
     VALUES ($1, $2, 'manuel', 'Lot 1', 'newcastle', 'protocole', $3::date, 'a_venir', 'haute', $4)`,
    [id, farm.id, today, `R${Math.floor(1000 + Math.random() * 8999)}`],
  );
  return id;
};
// Compte du site (ADR-022) : cree par email/verify avec account_origin = 'site' (immuable, migration 032), numero jamais prouve ; sans smartphone
// pour que le plan d'envoi choisisse le SMS, comme le compte importe : c'est le filtre du numero non prouve qui doit l'arreter.
let siteId: string | undefined;
const siteAccount = async (): Promise<string> => {
  if (siteId) return siteId;
  const id = randomUUID();
  await db.query(
    `INSERT INTO users (id, phone, email, email_verified_at, account_origin, country, account_status, has_smartphone) VALUES ($1, $2, 'eleveur.site@exemple.cm', now(), 'site', 'CM', 'actif', false)`,
    [id, SITE],
  );
  // Ferme rattachee a la cooperative de demonstration, comme celles de l'import : memes droits (SMS compris), seule l'origine du compte differe.
  await db.query(
    `INSERT INTO farms (id, owner_id, organisation_id, name, speculations, country, currency) VALUES ($1, $2, $3, 'Ferme Site', ARRAY['volaille'], 'CM', 'XAF')`,
    [randomUUID(), id, DEMO.orgId],
  );
  siteId = id;
  return id;
};
const journal = async (reminderId: string) =>
  (await db.query(`SELECT channel, status, error_code, recipient_phone FROM outbound_messages WHERE reminder_id = $1 AND channel IN ('sms', 'whatsapp')`, [reminderId])).rows;

describe('Q-MDP-01bis : SMS des comptes importes, invites et du site', () => {
  it('compte importe provisoire sans smartphone (aucune preuve) : le SMS de rappel part ; importe dont l adresse est prouvee : part aussi (ADR-022) ; compte du site (origine site, numero non prouve) : ignore', async () => {
    const imported = await userOf(IMPORTED);
    expect(imported).toMatchObject({ account_status: 'provisoire', has_smartphone: false, phone_verified_at: null, email_verified_at: null, otp_verified: false });
    // Compte importe qui a prouve son adresse (reset par lien, BE-MDP-04bis) : reste hors_site et garde ses SMS (MAJEUR du relecteur, revue vague 2).
    const importedWithEmail = await userOf(SITE_LIKE);
    await db.query(`UPDATE users SET email = 'eleveur.importe@exemple.cm', email_verified_at = now() WHERE id = $1`, [importedWithEmail.id]);
    const site = await siteAccount();
    const r1 = await reminderFor(imported.id);
    const r2 = await reminderFor(site);
    const r3 = await reminderFor(importedWithEmail.id);
    // E-21 (Q-D14-04) : les trois comptes ont accepte les rappels par SMS ; sans cet accord l'ordonnanceur n'enverrait rien (prouve dans
    // reminders-consent.e2e-spec.ts). Ici c'est le filtre du numero non prouve qui doit arreter le compte du site.
    for (const id of [imported.id, site, importedWithEmail.id]) {
      await db.query(`INSERT INTO consents (user_id, scope, granted, text_version) VALUES ($1, 'messages_sms', true, 'confidentialite-2026-12')`, [id]);
    }

    await app.get(NotificationsScheduler).runOnce(new Date(`${today}T09:00:00+01:00`));

    const sent = await journal(r1);
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ status: 'envoye', recipient_phone: IMPORTED });
    expect(await journal(r2)).toEqual([expect.objectContaining({ status: 'ignore', error_code: 'phone_unproven', recipient_phone: '-' })]);
    expect(await journal(r3)).toEqual([expect.objectContaining({ status: 'envoye', recipient_phone: SITE_LIKE })]);
  });

  it('reponse a un SMS entrant d un compte importe : part (journal reponse_sms envoye)', async () => {
    const imported = await userOf(IMPORTED);
    const r = await http.post('/v1/inbound/sms').send({ from: IMPORTED, text: 'bonjour' }).expect(200);
    expect(r.body.handled).toBe(false);
    const rows = (await db.query(`SELECT status, recipient_phone FROM outbound_messages WHERE recipient_user_id = $1 AND template_code = 'reponse_sms'`, [imported.id])).rows;
    expect(rows).toEqual([{ status: 'envoye', recipient_phone: IMPORTED }]);
  });

  it('compte invite par la cooperative (aucune preuve) : un SMS lui part ; compte du site : ignore, sauf le code de connexion', async () => {
    const invited = randomUUID();
    await db.query(`INSERT INTO users (id, phone, account_status, country) VALUES ($1, '+237690009953', 'provisoire', 'CM')`, [invited]);
    const messaging = app.get(MessagingService);
    const base = { text: 'Rappel : rage', lang: 'fr', channel: 'sms' as const, template_code: 'rappel_sms' };
    expect((await messaging.send({ ...base, phone: '+237690009953', user_id: invited })).status).toBe('envoye');
    const site = await siteAccount();
    expect((await messaging.send({ ...base, phone: SITE, user_id: site })).status).toBe('ignore');
    expect((await messaging.send({ ...base, phone: SITE, user_id: site, template_code: 'otp_sms' })).status).toBe('envoye');
  });
});
