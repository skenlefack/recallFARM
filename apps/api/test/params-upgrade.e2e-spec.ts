/**
 * Montee de version d'un pack de base deja installe (Q-PAR-PHONE-01, RG-PAR-01, RG-PAR-02).
 * Une base de recette deja demarree porte pays.CM@1.0.0 tel que publie (sans bloc `phone`) ;
 * au demarrage avec les sources du depot, ensureSourcePacks publie pays.CM@1.1.0 a cote, sans
 * toucher a 1.0.0 (version publiee immuable), et l'OTP d'un nouveau numero +237 fonctionne.
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { copyFileSync, mkdtempSync, readFileSync, readdirSync } from 'fs';
import { tmpdir } from 'os';
import { join, resolve } from 'path';
import { Client } from 'pg';
import request from 'supertest';
import type { NestExpressApplication } from '@nestjs/platform-express';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const SOURCE_PACKS = resolve(__dirname, '../../../packages/params/packs');
const PUBLISHED_1_0_0 = resolve(__dirname, 'fixtures/packs-published/pays.CM@1.0.0.json');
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
/* eslint-enable @typescript-eslint/no-var-requires */

async function sql(query: string, params: unknown[] = []): Promise<any[]> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  try {
    return (await c.query(query, params)).rows;
  } finally {
    await c.end();
  }
}

/** Starts the API like main.ts (createApp + prepareRuntime) on the packs of [packsDir]. */
async function start(packsDir: string): Promise<NestExpressApplication> {
  process.env.PACKS_DIR = packsDir;
  reloadConfig();
  const app: NestExpressApplication = await createApp({ databaseUrl: TEST_DB, logger: false });
  await app.init();
  await prepareRuntime(app);
  return app;
}

/** Packs installed before the phone block: current base packs, pays.CM as published in 1.0.0. */
function previousPacksDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-1.0.0-'));
  for (const f of readdirSync(SOURCE_PACKS).filter((n) => n.endsWith('.json') && n !== 'pays.CM.json')) {
    copyFileSync(join(SOURCE_PACKS, f), join(dir, f));
  }
  copyFileSync(PUBLISHED_1_0_0, join(dir, 'pays.CM.json'));
  return dir;
}

let app: NestExpressApplication | undefined;

beforeAll(async () => {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await runMigrations(TEST_DB);
});

afterAll(async () => {
  await app?.close();
  delete process.env.PACKS_DIR;
  reloadConfig();
});

describe('Q-PAR-PHONE-01 — base deja installee avec pays.CM@1.0.0 sans bloc phone', () => {
  let hash100 = '';

  it('fixture: pays.CM@1.0.0 is the published 1.0.0 (no phone block) and the source is 1.1.0 = 1.0.0 + phone', () => {
    const published = JSON.parse(readFileSync(PUBLISHED_1_0_0, 'utf8'));
    const source = JSON.parse(readFileSync(join(SOURCE_PACKS, 'pays.CM.json'), 'utf8'));
    expect(published).toMatchObject({ pack: 'pays.CM', version: '1.0.0' });
    expect(published.phone).toBeUndefined();
    expect(source.version).toBe('1.1.0');
    const { phone, version, ...rest } = source;
    expect(phone).toEqual({ calling_code: '237', national_numbers: [{ prefixes: ['6'], length: 9 }], national_example: '6 90 00 00 01' });
    expect(version).toBe('1.1.0');
    const published100 = { ...published };
    delete published100.version;
    expect(rest).toEqual(published100);
  });

  it('before the upgrade: a new +237 number is refused (no published pack owns the calling code)', async () => {
    app = await start(previousPacksDir());
    const rows = await sql(`SELECT v.version, v.content_hash FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM'`);
    expect(rows.map((r) => r.version)).toEqual(['1.0.0']);
    hash100 = rows[0].content_hash;
    const http = request(app.getHttpServer());
    const r = await http.post('/v1/auth/otp/request').send({ phone: '+237690009001' }).expect(422);
    expect(r.body.error.fields.phone).toContain('aucun pays');
    await app.close();
    app = undefined;
  });

  it('after a restart on the repository sources: pays.CM@1.1.0 is published next to an untouched 1.0.0, the +237 OTP works', async () => {
    app = await start(SOURCE_PACKS);
    const rows = await sql(
      `SELECT v.version, v.content_hash, v.content->'phone' AS phone FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id
        WHERE p.code = 'pays.CM' ORDER BY v.published_at`,
    );
    expect(rows.map((r) => r.version)).toEqual(['1.0.0', '1.1.0']);
    expect(rows[0]).toMatchObject({ content_hash: hash100, phone: null });
    expect(rows[1].phone).toMatchObject({ calling_code: '237' });
    expect(rows[1].content_hash).not.toBe(hash100);

    const http = request(app.getHttpServer());
    const r1 = await http.post('/v1/auth/otp/request').send({ phone: '+237690009001' }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone: '+237690009001', code: r1.body.dev_code }).expect(200);
    expect((await sql(`SELECT country FROM users WHERE id = $1`, [r2.body.user.id]))[0].country).toBe('CM');

    const manifest = await http.get('/v1/params/manifest').set({ authorization: `Bearer ${r2.body.access_token}` }).expect(200);
    expect(manifest.body.find((m: any) => m.pack === 'pays.CM')).toMatchObject({ version: '1.1.0' });
  });

  it('a further restart installs nothing (idempotent)', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { ParamsService } = require('../src/params/params.service');
    expect(await app!.get(ParamsService).ensureSourcePacks()).toBe(0);
  });
});
