/**
 * EF-VAC-06 / T-35 / GOV-06 : certificat de vaccination (PDF serveur, QR signe, verification publique).
 * Un endpoint = un test nominal + un refus d'autorisation + un test de validation.
 * Tourne contre TEST_DATABASE_URL (remise a zero du schema + migrations + seed), harnais test/db-harness.ts.
 */
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { RESET_SQL, appUrl } from './db-harness';
import { check, response } from './openapi-contract';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  PAYMENT_WEBHOOK_SECRET: process.env.PAYMENT_WEBHOOK_SECRET || 'e2e-webhook-secret',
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
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;

async function login(phone: string): Promise<{ token: string; user: any }> {
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  return { token: r2.body.access_token, user: r2.body.user };
}
const auth = (t: string) => ({ authorization: `Bearer ${t}` });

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
  reloadConfig();
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query(RESET_SQL);
  await c.end();
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
});

afterAll(async () => {
  await app?.close();
});

describe('certificate (EF-VAC-06)', () => {
  let marthe: { token: string; user: any };
  let rabiesId = '';
  const unknownId = '99999999-9999-4999-8999-999999999999';

  beforeAll(async () => {
    marthe = await login(DEMO.phones.marthe);
    const book = await http.get(`/v1/dogs/${DEMO.marthe.rex}`).set(auth(marthe.token)).expect(200);
    rabiesId = book.body.health_book.find((h: any) => h.disease === 'rage' && !h.protocol_step).id;
  });

  describe('GET /health-events/:id/certificate (PDF)', () => {
    it('nominal: an inline PDF carrying the QR (content asserted on the decoded lines in the unit spec)', async () => {
      const res = await http.get(`/v1/health-events/${rabiesId}/certificate`).set(auth(marthe.token)).buffer(true).parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      }).expect(200);
      expect(res.headers['content-type']).toBe('application/pdf');
      expect(res.headers['content-disposition']).toContain(`certificat-${rabiesId}.pdf`);
      const raw = (res.body as Buffer).toString('latin1');
      expect(raw.startsWith('%PDF-')).toBe(true);
      expect(raw).toContain('/Subtype /Image'); // the QR
      // The served PDF is compressed and its text is hexadecimal glyphs: the content of the document (chip, owner, farm) is
      // asserted on the decoded lines in src/health/certificates.service.spec.ts (B2), not on these bytes.
    });

    it('authorization: anonymous 401; an account with no access to the farm is refused', async () => {
      await http.get(`/v1/health-events/${rabiesId}/certificate`).expect(401);
      const stranger = await login('+237690007777');
      const r = await http.get(`/v1/health-events/${rabiesId}/certificate`).set(auth(stranger.token));
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('FORBIDDEN');
      expect(r.headers['content-type']).not.toBe('application/pdf');
    });

    it('validation: identifier must be a UUID; unknown act is a 404', async () => {
      const bad = await http.get('/v1/health-events/not-a-uuid/certificate').set(auth(marthe.token));
      expect(bad.status).toBe(422); // uniform VALIDATION_ERROR of the API (ParseUUIDPipe is mapped to 422)
      expect(bad.body.error.code).toBe('VALIDATION_ERROR');
      await http.get(`/v1/health-events/${unknownId}/certificate`).set(auth(marthe.token)).expect(404);
    });
  });

  describe('GET /health-events/:id/certificate.json and GET /certificates/verify', () => {
    it('nominal (T-35): signed payload + verify_url; the public verification shows validity and no personal data', async () => {
      const cert = await http.get(`/v1/health-events/${rabiesId}/certificate.json`).set(auth(marthe.token)).expect(200);
      // M5: the documented shape is the real one, both ways (apps/api/openapi.json).
      expect(check(cert.body, response('/v1/health-events/{id}/certificate.json', 'get', '200'))).toEqual([]);
      expect(cert.body.verify_url).toContain(encodeURIComponent(cert.body.qr_payload));
      const v = await http.get('/v1/certificates/verify').query({ payload: cert.body.qr_payload }).expect(200);
      expect(check(v.body, response('/v1/certificates/verify', 'get', '200'))).toEqual([]);
      expect(v.body).toMatchObject({ valid: true, animal_name: 'Rex', valid_until: cert.body.valid_until, expired: false });
      expect(Object.keys(v.body).sort()).toEqual(['animal_name', 'disease', 'disease_code', 'event_date', 'expired', 'species', 'valid', 'valid_until']);
      expect(JSON.stringify(v.body)).not.toContain(DEMO.phones.marthe);
    });

    it('authorization: the certificate of someone else is refused; verify stays public', async () => {
      await http.get(`/v1/health-events/${rabiesId}/certificate.json`).expect(401);
      const stranger = await login('+237690007778');
      const r = await http.get(`/v1/health-events/${rabiesId}/certificate.json`).set(auth(stranger.token));
      expect(r.status).toBe(403);
      expect(r.body.error.code).toBe('FORBIDDEN');
      await http.get('/v1/certificates/verify').query({ payload: 'abc.def' }).expect(200);
    });

    it('validation: verify requires a base64url.signature payload; a tampered one is invalid, not an error', async () => {
      await http.get('/v1/certificates/verify').expect(422);
      await http.get('/v1/certificates/verify').query({ payload: 'pas un payload' }).expect(422);
      const cert = await http.get(`/v1/health-events/${rabiesId}/certificate.json`).set(auth(marthe.token)).expect(200);
      const [body, sig] = cert.body.qr_payload.split('.');
      const flipped = `${body.replace(/^./, (ch: string) => (ch === 'e' ? 'f' : 'e'))}.${sig}`;
      const v = await http.get('/v1/certificates/verify').query({ payload: flipped }).expect(200);
      expect(v.body).toMatchObject({ valid: false });
      expect(check(v.body, response('/v1/certificates/verify', 'get', '200'))).toEqual([]);
    });
  });
  describe('M6 : who may read a certificate (owner consent, vet, agent scope)', () => {
    const o = { id: '' };
    let farmId = '';
    let vet: { token: string; user: any };
    let agentIn: { token: string; user: any };
    let agentOut: { token: string; user: any };
    const consent = (granted: boolean, scope: string) =>
      http.post('/v1/me/consents').set(auth(marthe.token)).send({ scope, granted, text_version: 'v1', organisation_id: o.id });
    const read = (who: { token: string }) => http.get(`/v1/health-events/${rabiesId}/certificate.json`).set(auth(who.token));

    beforeAll(async () => {
      farmId = (await sql(`SELECT farm_id FROM health_events WHERE id = $1`, [rabiesId]))[0].farm_id;
      o.id = (await sql(`INSERT INTO organisations (name, country, currency) VALUES ('Coop certificat','CM','XAF') RETURNING id`))[0].id;
      await sql(`UPDATE farms SET organisation_id = $1 WHERE id = $2`, [o.id, farmId]);
      vet = await login('+237690008001');
      agentIn = await login('+237690008002');
      agentOut = await login('+237690008003');
      const member = (u: { user: any }, role: string, scope: string[]) =>
        sql(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope, status) VALUES ($1,$2,$3,$4::jsonb,'actif')`, [u.user.id, o.id, role, JSON.stringify(scope)]);
      await member(marthe, 'membre', []); // the owner belongs to the organisation: a consent can then be given to it
      await member(vet, 'veterinaire', []);
      await member(agentIn, 'agent', [farmId]);
      await member(agentOut, 'agent', []);
    });

    it('without consent nobody of the organisation reads it (403)', async () => {
      for (const who of [vet, agentIn, agentOut]) expect((await read(who)).status).toBe(403);
    });

    it('vet: 200 with partage_veterinaire, 403 again once the owner withdraws it', async () => {
      expect((await consent(true, 'partage_veterinaire')).status).toBe(201);
      const ok = await read(vet);
      expect(ok.status).toBe(200);
      expect(ok.body.qr_payload).toEqual(expect.any(String));
      expect((await consent(false, 'partage_veterinaire')).status).toBe(201);
      expect((await read(vet)).status).toBe(403);
    });

    it('agent: 200 inside his scope with partage_organisation, 403 outside it, 403 after withdrawal', async () => {
      expect((await consent(true, 'partage_organisation')).status).toBe(201);
      expect((await read(agentIn)).status).toBe(200);
      const out = await read(agentOut);
      expect(out.status).toBe(403);
      expect(out.body.error.code).toBe('FORBIDDEN');
      expect((await consent(false, 'partage_organisation')).status).toBe(201);
      expect((await read(agentIn)).status).toBe(403);
    });
  });
});
