/**
 * IN-EM-01 (D-14, ADR-021) de bout en bout sur TEST_DATABASE_URL : e-mails envoyes par le modele Postmark du depot
 * (infra/providers/modeles/postmark.json, seule l'URL de base remplacee par un faux serveur LOCAL : aucun appel a Postmark, aucun
 * e-mail reel) puis webhooks Postmark (corps de src/connectors/fixtures/postmark.webhooks.json) sur
 * POST /v1/connectors/postmark/dlr?channel=email : statut ecrit sur la ligne outbound_messages par provider_ref (MessageID),
 * rebondi final, jamais de recul, jeton d'en-tete verifie ; flux « rappels » pour rappel_email, « outbound » pour l'authentification.
 */
import { randomUUID } from 'crypto';
import { mkdtempSync, readFileSync } from 'fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const ROOT = join(__dirname, '..', '..', '..');
const MODEL = JSON.parse(readFileSync(join(ROOT, 'infra/providers/modeles/postmark.json'), 'utf8')) as { descriptor: Record<string, unknown> };
const WEBHOOKS = JSON.parse(readFileSync(join(__dirname, '..', 'src/connectors/fixtures/postmark.webhooks.json'), 'utf8')) as Record<string, Record<string, unknown>>;
const WEBHOOK_TOKEN = 'jeton-webhook-e2e-factice-000000000000';
const REMINDER_STREAM = 'rappels-e2e';
const PHONE = '+237690770001';

/** Faux Postmark : enregistre les corps recus, repond comme la documentation (200, ErrorCode 0, MessageID neuf). */
const received: Array<Record<string, unknown>> = [];
/** Next answers forced by a test (status, body), else the documented success. */
const forced: Array<{ status: number; body: unknown }> = [];
const fake: Server = createServer((req: IncomingMessage, res: ServerResponse) => {
  let raw = '';
  req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
  req.on('end', () => {
    const body = JSON.parse(raw) as Record<string, unknown>;
    received.push({ ...body, token: req.headers['x-postmark-server-token'] });
    const next = forced.shift();
    if (next) {
      res.writeHead(next.status, { 'content-type': 'application/json' });
      res.end(JSON.stringify(next.body));
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ To: body.To, SubmittedAt: '2026-12-08T07:00:00Z', MessageID: randomUUID(), ErrorCode: 0, Message: 'OK' }));
  });
});

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let db: Client;
/* eslint-disable-next-line @typescript-eslint/no-explicit-any -- service Nest charge par require apres la configuration de l'environnement */
let messaging: any;

const HOOK = { 'X-RecallFarm-Webhook-Token': WEBHOOK_TOKEN };
const hook = (fixture: string, messageId: string, token: Record<string, string> = HOOK, query = '?channel=email') =>
  http.post(`/v1/connectors/postmark/dlr${query}`).set(token).send({ ...WEBHOOKS[fixture], MessageID: messageId });
const row = async (id: string) =>
  (await db.query('SELECT status, provider, provider_ref, error_code, delivered_at IS NOT NULL AS delivered, template_code FROM outbound_messages WHERE id = $1', [id])).rows[0];

/** Un e-mail envoye par le vrai service de messagerie (adaptateur du connecteur Postmark) ; renvoie la ligne du journal. */
async function sendMail(templateCode: string): Promise<{ id: string; provider_ref: string; status: string }> {
  return messaging.send({ channel: 'email', phone: PHONE, email: 'eleveur@exemple.cm', subject: 'Rappel RecallFarm', text: 'Rappel de vaccin.', template_code: templateCode, lang: 'fr' });
}

beforeAll(async () => {
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok));
  const port = (fake.address() as AddressInfo).port;
  const providers = { connectors: { postmark: { ...MODEL.descriptor, base_url: `http://127.0.0.1:${port}` } }, routing: { email: 'postmark' } };
  Object.assign(process.env, {
    NODE_ENV: 'test',
    TZ: 'Africa/Douala',
    DATABASE_URL: TEST_DB,
    OTP_DEV_ECHO: 'false',
    SCHEDULER_ENABLED: 'false',
    THROTTLE_LIMIT: '100000',
    PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
    KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
    EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
    EMAIL_PROVIDER: 'connector',
    POSTMARK_SERVER_TOKEN: 'jeton-serveur-e2e-factice',
    POSTMARK_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
    POSTMARK_REMINDER_STREAM: REMINDER_STREAM,
    PROVIDERS_CONFIG: JSON.stringify(providers),
  });
  delete process.env.REDIS_URL;
  /* eslint-disable @typescript-eslint/no-var-requires */
  const { reloadConfig } = require('../src/config');
  const { runMigrations } = require('../src/database/data-source');
  const { createApp } = require('../src/bootstrap');
  const { MessagingService } = require('../src/notifications/messaging.service');
  /* eslint-enable @typescript-eslint/no-var-requires */
  reloadConfig();
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
  messaging = app.get(MessagingService);
});

afterAll(async () => {
  await app?.close();
  await db?.end();
  await new Promise((ok) => fake.close(ok));
});

describe('e-mails Postmark : flux par code de gabarit', () => {
  it('rappel_email et alerte partent sur le flux des rappels, les e-mails d authentification sur outbound', async () => {
    received.length = 0;
    for (const code of ['rappel_email', 'alerte', 'auth_password_reset', 'otp_email']) expect((await sendMail(code)).status).toBe('envoye');
    expect(received.map((b) => [b.MessageStream, b.token])).toEqual([
      [REMINDER_STREAM, 'jeton-serveur-e2e-factice'],
      [REMINDER_STREAM, 'jeton-serveur-e2e-factice'],
      ['outbound', 'jeton-serveur-e2e-factice'],
      ['outbound', 'jeton-serveur-e2e-factice'],
    ]);
  });
});

describe('refus immediat de Postmark (Q-D14-IN-02)', () => {
  it('422 ErrorCode 406 (destinataire desactive) : ligne rebondi, pas echoue ; un autre refus 422 reste echoue', async () => {
    forced.push({ status: 422, body: { ErrorCode: 406, Message: 'You tried to send to recipient(s) that have been marked as inactive.' } });
    const dead = (await sendMail('rappel_email')) as unknown as { id: string };
    expect(await row(dead.id)).toMatchObject({ status: 'rebondi', error_code: 'http_422:406', provider_ref: null });
    forced.push({ status: 422, body: { ErrorCode: 300, Message: 'Invalid email request' } });
    const bad = (await sendMail('rappel_email')) as unknown as { id: string };
    expect(await row(bad.id)).toMatchObject({ status: 'echoue', error_code: 'http_422:300' });
  });
});

describe('POST /v1/connectors/postmark/dlr?channel=email', () => {
  it('Delivery -> delivre ; rejoue : rien de plus ; SpamComplaint ensuite -> rebondi (final), plus jamais delivre', async () => {
    const m = await sendMail('rappel_email');
    expect(m.provider_ref).toMatch(/^[0-9a-f-]{36}$/);
    expect((await hook('delivery', m.provider_ref).expect(200)).body).toEqual({ received: true, applied: true });
    expect(await row(m.id)).toMatchObject({ status: 'delivre', provider: 'postmark', delivered: true, error_code: null, template_code: 'rappel_email' });
    expect((await hook('delivery', m.provider_ref).expect(200)).body).toEqual({ received: true, applied: false });
    expect((await hook('spam_complaint', m.provider_ref).expect(200)).body).toEqual({ received: true, applied: true });
    expect(await row(m.id)).toMatchObject({ status: 'rebondi', error_code: 'SpamComplaint' });
    expect((await hook('delivery', m.provider_ref).expect(200)).body).toEqual({ received: true, applied: false });
    expect((await row(m.id)).status).toBe('rebondi');
  });

  it('HardBounce -> rebondi avec son type ; ni SoftBounce ni Delivery ne le changent ensuite', async () => {
    const m = await sendMail('rappel_email');
    expect((await hook('hard_bounce', m.provider_ref).expect(200)).body).toEqual({ received: true, applied: true });
    expect(await row(m.id)).toMatchObject({ status: 'rebondi', error_code: 'HardBounce', delivered: false });
    for (const later of ['soft_bounce', 'delivery', 'hard_bounce']) expect((await hook(later, m.provider_ref).expect(200)).body).toEqual({ received: true, applied: false });
    expect(await row(m.id)).toMatchObject({ status: 'rebondi', error_code: 'HardBounce' });
  });

  it('SoftBounce -> echoue (repli permis) ; un HardBounce ensuite -> rebondi', async () => {
    const m = await sendMail('rappel_email');
    await hook('soft_bounce', m.provider_ref).expect(200);
    expect(await row(m.id)).toMatchObject({ status: 'echoue', error_code: 'SoftBounce' });
    await hook('hard_bounce', m.provider_ref).expect(200);
    expect(await row(m.id)).toMatchObject({ status: 'rebondi', error_code: 'HardBounce' });
  });

  it('Transient et AutoResponder : accuse recu, rien ecrit (pas d issue finale, aucun repli)', async () => {
    const m = await sendMail('rappel_email');
    for (const f of ['transient', 'auto_responder']) expect((await hook(f, m.provider_ref).expect(200)).body).toEqual({ received: true, applied: false });
    expect(await row(m.id)).toMatchObject({ status: 'envoye', error_code: null });
  });

  it('jeton absent ou faux : 401, rien ecrit ; sans ?channel=email : 404 (pas d accuses SMS chez ce connecteur)', async () => {
    const m = await sendMail('rappel_email');
    await hook('hard_bounce', m.provider_ref, {}).expect(401);
    await hook('hard_bounce', m.provider_ref, { 'X-RecallFarm-Webhook-Token': `${WEBHOOK_TOKEN}-faux` }).expect(401);
    await hook('hard_bounce', m.provider_ref, { 'X-Postmark-Server-Token': WEBHOOK_TOKEN }).expect(401);
    await hook('hard_bounce', m.provider_ref, HOOK, '').expect(404);
    expect(await row(m.id)).toMatchObject({ status: 'envoye' });
  });

  it('apres delivre, un echec (SoftBounce, Blocked) est sans effet ; un SpamComplaint passe a rebondi en gardant delivered_at', async () => {
    const m = await sendMail('rappel_email');
    await hook('delivery', m.provider_ref).expect(200);
    const deliveredAt = (await db.query('SELECT delivered_at FROM outbound_messages WHERE id = $1', [m.id])).rows[0].delivered_at as Date;
    expect(deliveredAt).toBeInstanceOf(Date);
    for (const later of [{ ...WEBHOOKS.soft_bounce }, { ...WEBHOOKS.soft_bounce, Type: 'Blocked', TypeCode: 100006, Name: 'ISP block' }]) {
      const r = await http.post('/v1/connectors/postmark/dlr?channel=email').set(HOOK).send({ ...later, MessageID: m.provider_ref }).expect(200);
      expect(r.body).toEqual({ received: true, applied: false });
    }
    expect(await row(m.id)).toMatchObject({ status: 'delivre', error_code: null });
    await hook('spam_complaint', m.provider_ref).expect(200);
    const after = (await db.query('SELECT status, error_code, delivered_at FROM outbound_messages WHERE id = $1', [m.id])).rows[0];
    expect(after).toEqual({ status: 'rebondi', error_code: 'SpamComplaint', delivered_at: deliveredAt });
  });

  it('GET ?channel=email : 404 (POST seulement), meme avec le bon jeton ; rien ecrit', async () => {
    const m = await sendMail('rappel_email');
    await http.get(`/v1/connectors/postmark/dlr?channel=email&MessageID=${m.provider_ref}&RecordType=Delivery`).set(HOOK).expect(404);
    expect(await row(m.id)).toMatchObject({ status: 'envoye' });
  });

  it('MessageID inconnu : accuse recu, aucune ligne touchee ; sans MessageID : 422', async () => {
    expect((await hook('hard_bounce', randomUUID()).expect(200)).body).toEqual({ received: true, applied: false });
    await http.post('/v1/connectors/postmark/dlr?channel=email').set(HOOK).send({ RecordType: 'Delivery' }).expect(422);
  });
});
