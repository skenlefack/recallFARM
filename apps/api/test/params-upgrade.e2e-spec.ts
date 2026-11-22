/**
 * Montee de version d'un pack de base deja installe (Q-PAR-PHONE-01, RG-PAR-01, RG-PAR-02).
 * Une base de recette deja demarree porte pays.CM@1.0.0 tel que publie (sans bloc `phone`) ;
 * au demarrage avec les sources du depot, ensureSourcePacks publie pays.CM@1.1.0 a cote, sans
 * toucher a 1.0.0 (version publiee immuable), et l'OTP d'un nouveau numero +237 fonctionne.
 * Runs against TEST_DATABASE_URL (schema reset + migrations, sans seed).
 */
import { copyFileSync, mkdtempSync, readFileSync, readdirSync, writeFileSync } from 'fs';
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
  try {
    await prepareRuntime(app);
  } catch (e) {
    await app.close();
    throw e;
  }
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

async function resetDatabase(): Promise<void> {
  await app?.close();
  app = undefined;
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  await c.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await c.end();
  await runMigrations(TEST_DB);
}

/** pays.CM rows, oldest publication first. */
async function paysCmVersions(): Promise<Array<{ version: string; status: string; content_hash: string; phone: unknown }>> {
  return sql(
    `SELECT v.version, v.status, v.content_hash, v.content->'phone' AS phone FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id
      WHERE p.code = 'pays.CM' ORDER BY v.published_at, v.version`,
  );
}

/** Logs in a new number by OTP and returns the pays.CM version served in its manifest. */
async function servedPaysCm(phone: string): Promise<string> {
  const http = request(app!.getHttpServer());
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  const manifest = await http.get('/v1/params/manifest').set({ authorization: `Bearer ${r2.body.access_token}` }).expect(200);
  return manifest.body.find((m: any) => m.pack === 'pays.CM').version;
}

beforeAll(resetDatabase);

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

  it('before the upgrade: a new +237 number gets no code (no published pack owns the calling code), with the uniform answer', async () => {
    app = await start(previousPacksDir());
    const rows = await sql(`SELECT v.version, v.content_hash FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM'`);
    expect(rows.map((r) => r.version)).toEqual(['1.0.0']);
    hash100 = rows[0].content_hash;
    const http = request(app.getHttpServer());
    // Same answer as for any number (contre-revue v7 B1/M2); a decoy code only, no SMS (v8 M-1).
    const r = await http.post('/v1/auth/otp/request').send({ phone: '+237690009001' }).expect(200);
    expect(r.body).toEqual({ sent: true, retry_after_s: 60 });
    await new Promise((done) => setTimeout(done, 300)); // the SMS would leave outside the answer path
    expect(await sql(`SELECT 1 FROM outbound_messages WHERE recipient_phone = '+237690009001'`)).toEqual([]);
    await app.close();
    app = undefined;
  });

  it('after a restart on the repository sources: pays.CM@1.1.0 is published, 1.0.0 is retired with its content untouched, the +237 OTP works', async () => {
    app = await start(SOURCE_PACKS);
    const rows = await sql(
      `SELECT v.version, v.status, v.content_hash, v.content->'phone' AS phone FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id
        WHERE p.code = 'pays.CM' ORDER BY v.published_at`,
    );
    expect(rows.map((r) => r.version)).toEqual(['1.0.0', '1.1.0']);
    // Same rule as a full studio publication: the previous version is retired, its content untouched.
    expect(rows.map((r) => r.status)).toEqual(['retire', 'publie']);
    expect(rows[0]).toMatchObject({ content_hash: hash100, phone: null });
    expect(rows[1].phone).toMatchObject({ calling_code: '237' });
    expect(rows[1].content_hash).not.toBe(hash100);
    // The retirement is journalled like any publication change (revue v7 M-A).
    const journal = await sql(
      `SELECT v.version, pub.action, pub.reason FROM param_publications pub JOIN param_pack_versions v ON v.id = pub.version_id
        JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM' ORDER BY v.version, pub.action`,
    );
    expect(journal).toEqual([
      { version: '1.0.0', action: 'publish', reason: 'seed' },
      { version: '1.0.0', action: 'retire', reason: 'source pays.CM@1.1.0 publiee au demarrage' },
      { version: '1.1.0', action: 'publish', reason: 'seed' },
    ]);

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

describe('M3 — la version servie est la plus haute (semver), jamais une source plus ancienne', () => {
  beforeAll(resetDatabase);

  it('studio published pays.CM@1.2.0, then a restart on the 1.1.0 sources: 1.1.0 is ignored, 1.2.0 stays served', async () => {
    app = await start(previousPacksDir());
    // What a full studio publication does (studio.service.ts publish): retire the published versions, publish 1.2.0 signed.
    const source = JSON.parse(readFileSync(join(SOURCE_PACKS, 'pays.CM.json'), 'utf8'));
    const studio120 = {
      ...source,
      version: '1.2.0',
      objects: source.objects.map((o: any) => (o.kind === 'message_template' ? { ...o, text: `${o.text} (studio)` } : o)),
    };
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { KeysService } = require('../src/common/keys.service');
    const { hash, signature } = app.get(KeysService).signPack(studio120);
    const [pack] = await sql(`SELECT id FROM param_packs WHERE code = 'pays.CM'`);
    await sql(`UPDATE param_pack_versions SET status = 'retire', retired_at = now() WHERE pack_id = $1 AND status = 'publie'`, [pack.id]);
    await sql(
      `INSERT INTO param_pack_versions (pack_id, version, status, content, content_hash, signature, requires, published_at)
       VALUES ($1, '1.2.0', 'publie', $2, $3, $4, $5, now())`,
      [pack.id, studio120, hash, signature, studio120.requires],
    );
    await app.close();
    app = undefined;

    app = await start(SOURCE_PACKS);
    expect((await paysCmVersions()).map((r) => [r.version, r.status])).toEqual([
      ['1.0.0', 'retire'],
      ['1.2.0', 'publie'],
    ]);
    expect(await servedPaysCm('+237690009101')).toBe('1.2.0');
  });

  it('a studio rollback to 1.0.0 is not undone by a newer source below the rolled-back 1.2.0', async () => {
    const [pack] = await sql(`SELECT id FROM param_packs WHERE code = 'pays.CM'`);
    await sql(`UPDATE param_pack_versions SET status = 'retire', retired_at = now() WHERE pack_id = $1 AND version = '1.2.0'`, [pack.id]);
    await sql(`UPDATE param_pack_versions SET status = 'publie', retired_at = NULL, published_at = now() WHERE pack_id = $1 AND version = '1.0.0'`, [pack.id]);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { ParamsService } = require('../src/params/params.service');
    expect(await app!.get(ParamsService).ensureSourcePacks()).toBe(0);
    expect((await paysCmVersions()).map((r) => r.version)).toEqual(['1.2.0', '1.0.0']);
  });

  it('two published base versions (state left by an earlier start): the highest semver is served, not the latest published', async () => {
    const [pack] = await sql(`SELECT id FROM param_packs WHERE code = 'pays.CM'`);
    await sql(`UPDATE param_pack_versions SET status = 'publie', retired_at = NULL, published_at = now() - interval '1 day' WHERE pack_id = $1 AND version = '1.2.0'`, [pack.id]);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    app!.get(require('../src/params/params.service').ParamsService).invalidate();
    expect(await servedPaysCm('+237690009102')).toBe('1.2.0');

    // m-c: the studio shows and diffs against the served version, not the latest published_at.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const studio = app!.get(require('../src/studio/studio.service').StudioService);
    const publisher = { id: '00000000-0000-4000-8000-0000000000a2', phone: '+237690009199', platform_roles: ['param_publisher'] };
    const listed = (await studio.listPacks(publisher)).find((p: any) => p.code === 'pays.CM');
    const v120 = await sql(`SELECT jsonb_array_length(content->'objects') AS n FROM param_pack_versions WHERE pack_id = $1 AND version = '1.2.0'`, [pack.id]);
    expect(listed).toMatchObject({ published_version: '1.2.0', objects: v120[0].n });
    const draft = await studio.createDraft(publisher, 'pays.CM', {});
    expect(draft.version).toBe('1.2.1');
    expect(await studio.diff(publisher, draft.id)).toMatchObject({ base_version: '1.2.0', changes: [] });
  });
});

describe('Q-PAR-SEMVER-01 — une source de version hors MAJOR.MINOR.PATCH strict arrete le demarrage', () => {
  beforeAll(resetDatabase);

  it.each(['1.1', '01.1.0', '1.1.0-rc.1'])('pays.CM version %j: explicit startup error, nothing installed', async (version) => {
    const dir = previousPacksDir();
    const doc = JSON.parse(readFileSync(join(SOURCE_PACKS, 'pays.CM.json'), 'utf8'));
    writeFileSync(join(dir, 'pays.CM.json'), JSON.stringify({ ...doc, version }));
    await expect(start(dir)).rejects.toThrow(`pays.CM@${version}`);
    expect(await sql(`SELECT count(*)::int AS n FROM param_pack_versions`)).toEqual([{ n: 0 }]);
  });
});

/** What a studio publication leaves behind: signed version, published_by set, journal row with the actor. */
async function studioPublish(version: string, rollout: { percent: number } | null): Promise<void> {
  const published = JSON.parse(readFileSync(PUBLISHED_1_0_0, 'utf8'));
  const doc = {
    ...published,
    version,
    objects: published.objects.map((o: any) => (o.kind === 'message_template' ? { ...o, text: `${o.text} (studio)` } : o)),
  };
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { KeysService } = require('../src/common/keys.service');
  const { hash, signature } = app!.get(KeysService).signPack(doc);
  const publisher = '00000000-0000-4000-8000-0000000000a1';
  const [pack] = await sql(`SELECT id FROM param_packs WHERE code = 'pays.CM'`);
  if (!rollout) await sql(`UPDATE param_pack_versions SET status = 'retire', retired_at = now() WHERE pack_id = $1 AND status = 'publie'`, [pack.id]);
  const [v] = await sql(
    `INSERT INTO param_pack_versions (pack_id, version, status, content, content_hash, signature, requires, published_at, published_by, rollout)
     VALUES ($1, $2, 'publie', $3, $4, $5, $6, now(), $7, $8) RETURNING id`,
    [pack.id, version, doc, hash, signature, doc.requires, publisher, rollout],
  );
  await sql(`INSERT INTO param_publications (version_id, action, actor_id, reason) VALUES ($1, $2, $3, $4)`, [
    v.id, rollout ? 'rollout_change' : 'publish', publisher, rollout ? `rollout ${rollout.percent}%` : null,
  ]);
}

describe('M-A — un demarrage ne defait jamais une publication du studio (complete ou progressive)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const params = () => app!.get(require('../src/params/params.service').ParamsService);

  it.each([
    ['complete', null, [['1.0.0', 'retire'], ['1.0.1', 'publie'], ['1.1.0', 'teste']], '1.0.1'],
    ['progressive 20 %', { percent: 20 }, [['1.0.0', 'publie'], ['1.0.1', 'publie'], ['1.1.0', 'teste']], '1.0.0'],
  ])('studio publication %s of pays.CM@1.0.1, restart on the 1.1.0 sources: 1.1.0 is proposed (teste), nothing served changes', async (_label, rollout, expected, served) => {
    await resetDatabase();
    app = await start(previousPacksDir());
    await studioPublish('1.0.1', rollout as { percent: number } | null);
    await app.close();
    app = undefined;
    const journalBefore = await sql(`SELECT action, reason FROM param_publications ORDER BY at, action`);

    app = await start(SOURCE_PACKS);
    const rows = await sql(
      `SELECT v.version, v.status, v.rollout, v.signature, v.published_at FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id
        WHERE p.code = 'pays.CM' ORDER BY v.version`,
    );
    expect(rows.map((r) => [r.version, r.status])).toEqual(expected);
    expect(rows.find((r) => r.version === '1.0.1').rollout).toEqual(rollout);
    expect(rows.find((r) => r.version === '1.1.0')).toMatchObject({ signature: null, published_at: null });
    expect(await sql(`SELECT action, reason FROM param_publications ORDER BY at, action`)).toEqual(journalBefore);
    expect((await params().countryPack('CM')).version).toBe(served);
    // Idempotent: the proposed version is not re-inserted nor published at the next start.
    expect(await params().ensureSourcePacks()).toBe(0);
  });

  it('source-only history: the source is published and open reminders are recomputed like a studio publication', async () => {
    await resetDatabase();
    app = await start(previousPacksDir());
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { StudioService } = require('../src/studio/studio.service');
    const recompute = jest.spyOn(app.get(StudioService), 'recomputeAffectedReminders').mockResolvedValue(0);
    process.env.PACKS_DIR = SOURCE_PACKS;
    reloadConfig();
    expect(await params().ensureSourcePacks()).toBe(1);
    const source = JSON.parse(readFileSync(join(SOURCE_PACKS, 'pays.CM.json'), 'utf8'));
    const protocols = source.objects.filter((o: any) => o.kind === 'vaccination_protocol').map((o: any) => o.code);
    expect(recompute).toHaveBeenCalledTimes(1);
    expect(recompute).toHaveBeenCalledWith(protocols, expect.objectContaining({ pack: 'pays.CM', version: '1.1.0' }));
    recompute.mockRestore();
  });
});
