/**
 * BE-16 (D-15 Q-SEC05-01), auth-mot-de-passe x-operations['accounts:release-phone'].test, de bout en bout sur TEST_DATABASE_URL (base jetable) :
 * la commande est lancee pour de vrai (`src/scripts/release-phone.ts`, processus separe, compte applicatif) :
 *   compte du site a numero non prouve -> essai a blanc sans ecriture -> --execute -> numero pseudonymise, codes supprimes, audit sans numero,
 *   e-mail auth_phone_released journalise (simulateur, aucun envoi reel) -> otp/verify du titulaire cree son compte ;
 *   compte hors_site ou numero prouve -> refus ; sans --operator ou --ticket -> refus ; relance -> refus « compte inconnu », rien ecrit.
 */
import { spawnSync } from 'child_process';
import { randomUUID } from 'crypto';
import { mkdtempSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';
import Redis from 'ioredis';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const TEST_REDIS = process.env.TEST_REDIS_URL;
Object.assign(process.env, {
  NODE_ENV: 'test',
  TZ: 'Africa/Douala',
  DATABASE_URL: TEST_DB,
  OTP_DEV_ECHO: 'true',
  SCHEDULER_ENABLED: 'false',
  THROTTLE_LIMIT: '100000',
  EMAIL_PROVIDER: 'simulator',
  PAYMENT_WEBHOOK_SECRET: 'e2e-webhook-secret',
  KEYS_DIR: mkdtempSync(join(tmpdir(), 'rf-keys-')),
  EXPORTS_DIR: mkdtempSync(join(tmpdir(), 'rf-exports-')),
});
// The command runs in ANOTHER process: the code counters it resets must be shared with the API under test, hence a real Redis (the CI has one).
if (!TEST_REDIS) throw new Error('TEST_REDIS_URL requis : la commande remet a zero les compteurs de code dans le Redis partage avec l API');
process.env.REDIS_URL = TEST_REDIS;

/* eslint-disable @typescript-eslint/no-var-requires */
const { reloadConfig } = require('../src/config');
const { runMigrations } = require('../src/database/data-source');
const { createApp } = require('../src/bootstrap');
const { runSeed } = require('../src/seed/seed');
/* eslint-enable @typescript-eslint/no-var-requires */

let app: NestExpressApplication;
let http: ReturnType<typeof request>;
let db: Client;
let ipCounter = 10;
const nextIp = () => `198.51.100.${ipCounter++}`;

const SITE = '+237690016001';
const IMPORTED = '+237690016002';
const PROVEN = '+237690016003';
const NATIONAL = (p: string) => p.slice(-8);
/** A hash of the stored format (users_password_hash_format_ck); never checked here, the account only has to keep it. */
const HASH = `$scrypt$v=1$ln=14,r=8,p=1$${'A'.repeat(22)}$${'B'.repeat(43)}`;

const run = (args: string[]) =>
  spawnSync(process.execPath, ['-r', 'ts-node/register/transpile-only', 'src/scripts/release-phone.ts', ...args], {
    cwd: join(__dirname, '..'),
    encoding: 'utf8',
    env: { ...process.env, NODE_ENV: 'test', DATABASE_URL: appUrl(TEST_DB) },
    timeout: 120_000,
  });
const userByPhone = async (phone: string) => (await db.query(`SELECT * FROM users WHERE phone = $1`, [phone])).rows[0];
const userById = async (id: string) => (await db.query(`SELECT * FROM users WHERE id = $1`, [id])).rows[0];
const audits = async (id: string) => (await db.query(`SELECT action, actor_role, diff FROM audit_log WHERE entity = 'users' AND entity_id = $1 AND diff->>'source' = 'accounts:release-phone'`, [id])).rows;
const snapshot = async (phone: string) => ({
  user: await userByPhone(phone),
  codes: (await db.query(`SELECT count(*)::int AS n FROM otp_codes WHERE phone = $1`, [phone])).rows[0].n,
  audit: (await db.query(`SELECT count(*)::int AS n FROM audit_log WHERE diff->>'source' = 'accounts:release-phone'`)).rows[0].n,
});

async function siteAccount(phone: string, opts: { proven?: boolean; emailProven?: boolean } = {}): Promise<string> {
  const id = randomUUID();
  await db.query(
    `INSERT INTO users (id, phone, email, email_verified_at, password_hash, account_origin, country, account_status, phone_verified_at)
     VALUES ($1, $2, $3, $6, $5, 'site', 'CM', 'actif', $4)`,
    [id, phone, `tiers.${phone.slice(-4)}@exemple.cm`, opts.proven ? new Date() : null, HASH, opts.emailProven === false ? null : new Date()],
  );
  return id;
}

beforeAll(async () => {
  const r = new Redis(TEST_REDIS);
  await r.flushdb(); // Redis jetable : jamais celui d'un autre projet
  await r.quit();
  reloadConfig();
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  app = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
  await app.init();
  await runSeed(app);
  http = request(app.getHttpServer()) as unknown as ReturnType<typeof request>;
}, 180_000);
afterAll(async () => {
  await db?.end();
  await app?.close();
});

describe('accounts:release-phone (x-operations.test)', () => {
  it('compte du site a numero non prouve : essai a blanc sans ecriture, --execute, audit sans numero, e-mail, puis le titulaire se connecte par code', async () => {
    const thirdParty = await siteAccount(SITE);
    await db.query(`INSERT INTO refresh_tokens (id, user_id, expires_at) VALUES ($1, $2, now() + interval '1 day')`, [randomUUID(), thirdParty]);
    // Avant : le titulaire ne recoit qu'un code leurre (compte du site sur son numero, x-otp-deprecation.unverified_phone).
    const before = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone: SITE }).expect(200);
    expect(before.body.dev_code).toBeUndefined();
    expect((await db.query(`SELECT count(*)::int AS n FROM otp_codes WHERE phone = $1`, [SITE])).rows[0].n).toBe(1);

    // Essai a blanc (par defaut) : sortie masquee, rien ecrit.
    const start = await snapshot(SITE);
    const dry = run(['--phone', SITE]);
    expect(dry.stderr).toBe('');
    expect(dry.status).toBe(0);
    expect(dry.stdout).toMatch(/SIMULATION, rien ecrit/);
    expect(dry.stdout).toContain(thirdParty);
    expect(dry.stdout).toMatch(/origine site, numero non prouve, adresse prouvee/);
    expect(dry.stdout).toMatch(/1 code\(s\)/);
    expect(dry.stdout).not.toContain(NATIONAL(SITE));
    expect(dry.stdout).not.toContain(`tiers.${SITE.slice(-4)}@exemple.cm`);
    expect(await snapshot(SITE)).toEqual(start);

    // Execution.
    const done = run(['--phone', SITE, '--execute', '--operator', 'S K', '--ticket', 'SUP-2026-12-09-A']);
    expect(done.status).toBe(0);
    expect(done.stdout).toMatch(/numero LIBERE/);
    expect(done.stdout).toContain(`libere:${thirdParty}`);
    expect(done.stdout).toMatch(/e-mail « numero retire » transmis/);
    expect(done.stdout).toMatch(/compteurs de code remis a zero/);
    expect(done.stdout).not.toContain(NATIONAL(SITE));

    const after = await userById(thirdParty);
    expect(after.phone).toBe(`libere:${thirdParty}`);
    // Rien d'autre ne change : origine, adresse, mot de passe, statut ; aucune session revoquee ; numero toujours non prouve.
    expect(after).toMatchObject({ account_origin: 'site', email: start.user.email, password_hash: HASH, account_status: 'actif', phone_verified_at: null, deleted_at: null });
    expect((await db.query(`SELECT count(*)::int AS n FROM refresh_tokens WHERE user_id = $1 AND revoked_at IS NULL`, [thirdParty])).rows[0].n).toBe(1);
    expect((await db.query(`SELECT count(*)::int AS n FROM otp_codes WHERE phone = $1`, [SITE])).rows[0].n).toBe(0);

    const trail = await audits(thirdParty);
    expect(trail).toEqual([{ action: 'update', actor_role: 'exploitation', diff: { field: 'phone', action: 'phone_released', source: 'accounts:release-phone', operator: 'S K', ticket: 'SUP-2026-12-09-A' } }]);
    expect(JSON.stringify(trail)).not.toContain(NATIONAL(SITE));

    const mails = (await db.query(`SELECT channel, recipient_phone, template_code, lang, status FROM outbound_messages WHERE recipient_user_id = $1`, [thirdParty])).rows;
    expect(mails).toEqual([{ channel: 'email', recipient_phone: '-', template_code: 'auth_phone_released', lang: 'fr', status: 'envoye' }]);
    // Le numero libere n'apparait nulle part dans le journal des messages.
    expect((await db.query(`SELECT count(*)::int AS n FROM outbound_messages WHERE recipient_phone = $1`, [SITE])).rows[0].n).toBe(0);

    // Relance (idempotence) : le numero n'est plus porte -> refus « compte inconnu », rien ecrit.
    const again = run(['--phone', SITE, '--execute', '--operator', 'S K', '--ticket', 'SUP-2026-12-09-A']);
    expect(again.status).toBe(2);
    expect(again.stderr).toMatch(/refuse \(no_account\) : compte inconnu/);
    expect(await audits(thirdParty)).toHaveLength(1);

    // Le titulaire s'inscrit par code : otp/verify cree SON compte (hors_site, numero prouve), distinct de celui du tiers.
    const otp = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone: SITE }).expect(200);
    expect(otp.body.dev_code).toMatch(/^\d{6}$/);
    const ok = await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone: SITE, code: otp.body.dev_code }).expect(200);
    expect(ok.body.access_token).toBeTruthy();
    const holder = await userByPhone(SITE);
    expect(holder.id).not.toBe(thirdParty);
    expect(holder.account_origin).toBe('hors_site');
    expect(holder.phone_verified_at).not.toBeNull();
    // Le compte du tiers est intact.
    expect((await userById(thirdParty)).phone).toBe(`libere:${thirdParty}`);
  });

  it('compte hors_site (importe, par code) ou compte du site a numero prouve : refus nommant la raison, rien ecrit', async () => {
    await db.query(`INSERT INTO users (id, phone, account_status, country) VALUES ($1, $2, 'provisoire', 'CM')`, [randomUUID(), IMPORTED]);
    await siteAccount(PROVEN, { proven: true });
    for (const [phone, reason] of [
      [IMPORTED, /refuse \(hors_site\) : hors_site/],
      [PROVEN, /refuse \(phone_proven\) : numero prouve/],
    ] as const) {
      const start = await snapshot(phone);
      for (const args of [['--phone', phone], ['--phone', phone, '--execute', '--operator', 'SK', '--ticket', 'SUP-1']]) {
        const r = run(args);
        expect(r.status).toBe(2);
        expect(r.stderr).toMatch(reason);
        expect(r.stderr).toMatch(/rien ecrit/);
        expect(r.stderr).not.toContain(NATIONAL(phone));
      }
      expect(await snapshot(phone)).toEqual(start);
    }
  });

  it('--execute sans --operator ou sans --ticket, option inconnue, numero invalide : refus avant toute lecture, rien ecrit', async () => {
    const phone = '+237690016004';
    await siteAccount(phone);
    const start = await snapshot(phone);
    for (const [args, code, msg] of [
      [['--phone', phone, '--execute', '--ticket', 'SUP-1'], 64, /--operator requis avec --execute/],
      [['--phone', phone, '--execute', '--operator', 'SK'], 64, /--ticket requis avec --execute/],
      [['--phone', phone, '--execute', '--operator', 'SK', '--ticket', `SUP-${phone.slice(1)}`], 64, /ne doivent pas contenir le numero/],
      [['--phone', phone, '--apply'], 64, /option inconnue : --apply/],
      [['--phone', '12'], 2, /refuse \(invalid_phone\)/],
    ] as const) {
      const r = run([...args]);
      expect(r.status).toBe(code);
      expect(r.stderr).toMatch(msg);
      expect(r.stdout).toBe('');
    }
    expect(await snapshot(phone)).toEqual(start);
  });

  it('MAJEUR-1 : le titulaire bloque par les plafonds par defaut (429 et verrou) se connecte des la liberation ; MINEUR-1 : adresse non prouvee, aucun e-mail', async () => {
    const phone = '+237690016005';
    const thirdParty = await siteAccount(phone, { emailProven: false });
    // Plafonds par defaut (OTP_MAX_PER_WINDOW 3 par 15 min) : 10 demandes, les 3 premieres repondent (code leurre), les autres 429.
    const statuses: number[] = [];
    for (let i = 0; i < 10; i++) statuses.push((await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone })).status);
    expect(statuses).toEqual([200, 200, 200, 429, 429, 429, 429, 429, 429, 429]);
    // 5 codes faux (aucun code ne vaut pour un compte du site) : verrou du numero, puis 429 meme a la verification.
    for (let i = 0; i < 5; i++) await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: '000000' }).expect(401);
    await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: '000000' }).expect(429);

    const done = run(['--phone', phone, '--execute', '--operator', 'SK', '--ticket', 'SUP-2026-12-09-B']);
    expect(done.status).toBe(0);
    expect(done.stderr).toBe('');
    expect(done.stdout).toMatch(/compteurs de code remis a zero/);
    expect(done.stdout).toMatch(/aucun e-mail : l adresse du compte n a jamais ete prouvee/);
    expect(done.stdout).not.toContain(NATIONAL(phone));
    expect((await userById(thirdParty)).phone).toBe(`libere:${thirdParty}`);
    expect((await db.query(`SELECT count(*)::int AS n FROM outbound_messages WHERE recipient_user_id = $1`, [thirdParty])).rows[0].n).toBe(0);

    const otp = await http.post('/v1/auth/otp/request').set('X-Forwarded-For', nextIp()).send({ phone }).expect(200);
    expect(otp.body.dev_code).toMatch(/^\d{6}$/);
    await http.post('/v1/auth/otp/verify').set('X-Forwarded-For', nextIp()).send({ phone, code: otp.body.dev_code }).expect(200);
    expect((await userByPhone(phone)).account_origin).toBe('hors_site');
  });
});
