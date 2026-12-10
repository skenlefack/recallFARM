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
import { check, response } from './openapi-contract';
import { RESET_SQL, appUrl } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const REPO_PACKS = resolve(__dirname, '../../../packages/params/packs');
/**
 * Served versions BEFORE Q-PAR-WF-06 (pays.CM 1.2.0, global.core 1.0.0, filiere.* 1.1.0, kept as published fixtures,
 * ADR-007): the sources the scenarios below were written against. The sources of Q-PAR-WF-06 (WF06_SOURCES: pays.CM 1.3.0,
 * global.core 1.1.0, filiere.* 1.2.0, only `override` changes) are the subject of the Q-PAR-WF-06 scenario; the repository
 * sources (REPO_PACKS: pays.CM 1.4.0 = 1.3.0 + payment method `carte`, M-01) of the last one. Built once, read-only.
 */
const PRE_WF06: Record<string, string> = {
  'pays.CM.json': 'pays.CM@1.2.0.json',
  'global.core.json': 'global.core@1.0.0.json',
  'filiere.volaille.json': 'filiere.volaille@1.1.0.json',
  'filiere.canin.json': 'filiere.canin@1.1.0.json',
};
const SOURCE_PACKS = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-pre-wf06-'));
  for (const f of readdirSync(REPO_PACKS).filter((n) => n.endsWith('.json'))) {
    copyFileSync(f in PRE_WF06 ? resolve(__dirname, 'fixtures/packs-published', PRE_WF06[f]) : join(REPO_PACKS, f), join(dir, f));
  }
  return dir;
})();
const PUBLISHED_1_3_0 = resolve(__dirname, 'fixtures/packs-published/pays.CM@1.3.0.json');
const PUBLISHED_CORE_1_1_0 = resolve(__dirname, 'fixtures/packs-published/global.core@1.1.0.json');
/**
 * Repository sources with pays.CM as published in 1.3.0 and global.core as published in 1.1.0 (Q-PAR-WF-06, before the
 * `carte` method of pays.CM 1.4.0 and the trial of global.core 1.2.0). Built once, read-only.
 */
const WF06_SOURCES = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-wf06-'));
  for (const f of readdirSync(REPO_PACKS).filter((n) => n.endsWith('.json') && n !== 'pays.CM.json' && n !== 'global.core.json')) copyFileSync(join(REPO_PACKS, f), join(dir, f));
  copyFileSync(PUBLISHED_1_3_0, join(dir, 'pays.CM.json'));
  copyFileSync(PUBLISHED_CORE_1_1_0, join(dir, 'global.core.json'));
  return dir;
})();
/** Repository sources with global.core as published in 1.1.0 (M-01 scenario: pays.CM 1.4.0, before the trial of P1.4). Built once, read-only. */
const M01_SOURCES = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-m01-'));
  for (const f of readdirSync(REPO_PACKS).filter((n) => n.endsWith('.json') && n !== 'global.core.json')) copyFileSync(join(REPO_PACKS, f), join(dir, f));
  copyFileSync(PUBLISHED_CORE_1_1_0, join(dir, 'global.core.json'));
  return dir;
})();
const PUBLISHED_CORE_1_2_0 = resolve(__dirname, 'fixtures/packs-published/global.core@1.2.0.json');
const PUBLISHED_CORE_1_3_0 = resolve(__dirname, 'fixtures/packs-published/global.core@1.3.0.json');
/** Repository sources with global.core as published in 1.2.0 (MP-03, production 2026-12-08; before the purge notice templates of 1.3.0). Built once, read-only. */
const P14_SOURCES = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-p14-'));
  for (const f of readdirSync(REPO_PACKS).filter((n) => n.endsWith('.json') && n !== 'global.core.json')) copyFileSync(join(REPO_PACKS, f), join(dir, f));
  copyFileSync(PUBLISHED_CORE_1_2_0, join(dir, 'global.core.json'));
  return dir;
})();
/** Repository sources with global.core as in 1.3.0 (MP-05, int/P1.4-v3; before the auth_password_changed SMS of 1.4.0). Built once, read-only. */
const P15_SOURCES = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-p15-'));
  for (const f of readdirSync(REPO_PACKS).filter((n) => n.endsWith('.json') && n !== 'global.core.json')) copyFileSync(join(REPO_PACKS, f), join(dir, f));
  copyFileSync(PUBLISHED_CORE_1_3_0, join(dir, 'global.core.json'));
  return dir;
})();
const PUBLISHED_1_0_0 = resolve(__dirname, 'fixtures/packs-published/pays.CM@1.0.0.json');
const PUBLISHED_1_1_0 = resolve(__dirname, 'fixtures/packs-published/pays.CM@1.1.0.json');
/**
 * Repository sources with pays.CM as published in 1.1.0 (phone block, before the time zone of 1.2.0): the base the phone
 * and recomputation scenarios below were written against (R-SPEC-6). Built once, read-only.
 */
const PHONE_SOURCES = (() => {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-1.1.0-'));
  for (const f of readdirSync(SOURCE_PACKS).filter((n) => n.endsWith('.json') && n !== 'pays.CM.json')) copyFileSync(join(SOURCE_PACKS, f), join(dir, f));
  copyFileSync(PUBLISHED_1_1_0, join(dir, 'pays.CM.json'));
  return dir;
})();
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
const { createApp, prepareRuntime, startBackgroundJobs } = require('../src/bootstrap');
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
  const app: NestExpressApplication = await createApp({ databaseUrl: appUrl(TEST_DB), logger: false });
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
  await c.query(RESET_SQL);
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
    const source = JSON.parse(readFileSync(PUBLISHED_1_1_0, 'utf8'));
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
    app = await start(PHONE_SOURCES);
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
    const source = JSON.parse(readFileSync(PUBLISHED_1_1_0, 'utf8'));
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

    app = await start(PHONE_SOURCES);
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

    app = await start(PHONE_SOURCES);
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

  it('m-3: the proposed source has no author, so its approving reviewer may not publish it alone (four eyes)', async () => {
    // State left by the progressive case: 1.0.0 + 1.0.1 (rollout 20 %) served, 1.1.0 proposed in teste.
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const studio = app!.get(require('../src/studio/studio.service').StudioService);
    const [proposed] = await sql(`SELECT v.id, v.author_id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM' AND v.status = 'teste'`);
    expect(proposed.author_id).toBeNull();
    const alice = { id: '00000000-0000-4000-8000-0000000000b1', phone: '+237690009401', platform_roles: ['param_publisher'] };
    const bob = { id: '00000000-0000-4000-8000-0000000000b2', phone: '+237690009402', platform_roles: ['param_publisher'] };
    await studio.review(alice, proposed.id, { decision: 'approuve' });
    await expect(studio.publish(alice, proposed.id, {})).rejects.toMatchObject({ code: 'BUSINESS_RULE', extra: { details: { rule: 'RG-PAR-04' } } });
    expect((await studio.publish(bob, proposed.id, {})).status).toBe('publie');
  });

  it('source-only history 1.0.0 -> 1.1.0 (phone block only): published, no reminder recomputation scheduled or run', async () => {
    await resetDatabase();
    app = await start(previousPacksDir());
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { StudioService } = require('../src/studio/studio.service');
    const recompute = jest.spyOn(app.get(StudioService), 'recomputeAffectedReminders');
    process.env.PACKS_DIR = PHONE_SOURCES;
    reloadConfig();
    expect(await params().ensureSourcePacks()).toBe(1);
    expect(await sql(`SELECT 1 FROM param_publications WHERE action LIKE 'recompute%'`)).toEqual([]);
    expect(await params().runPendingRecomputes()).toBe(0);
    expect(recompute).not.toHaveBeenCalled();
    recompute.mockRestore();
  });
});

/** Packs dir = repository sources with [file] (default pays.CM) replaced by [transform] of its source. */
function sourcesWith(transform: (doc: any) => any, file = 'pays.CM.json', base = file === 'pays.CM.json' ? PHONE_SOURCES : SOURCE_PACKS): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-next-'));
  for (const f of readdirSync(base).filter((n) => n.endsWith('.json'))) copyFileSync(join(base, f), join(dir, f));
  writeFileSync(join(dir, file), JSON.stringify(transform(JSON.parse(readFileSync(join(base, file), 'utf8')))));
  return dir;
}

describe('M-2 — recalcul des rappels limite aux protocoles changes, en tache de fond durable, jamais avant /health', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const params = () => app!.get(require('../src/params/params.service').ParamsService);
  const farmId = '00000000-0000-4000-8000-00000000f001';
  const chair = '00000000-0000-4000-8000-00000000b001';
  const ponte = '00000000-0000-4000-8000-00000000b002';
  const reminders = async () => {
    const rows = await sql(`SELECT subject_id, step, due_date, param_version, updated_at FROM reminders WHERE farm_id = $1 AND status IN ('a_venir','envoye') ORDER BY subject_id, step`, [farmId]);
    return rows.map((r) => ({ ...r, updated_at: new Date(r.updated_at).toISOString() }));
  };
  const pending = () => sql(`SELECT action, reason FROM param_publications WHERE action LIKE 'recompute%' AND action <> 'recompute_claimed' ORDER BY at, action`);
  let before: any[] = [];

  beforeAll(async () => {
    await resetDatabase();
    app = await start(PHONE_SOURCES);
    const http = request(app.getHttpServer());
    const r1 = await http.post('/v1/auth/otp/request').send({ phone: '+237690009301' }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone: '+237690009301', code: r1.body.dev_code }).expect(200);
    const auth = { authorization: `Bearer ${r2.body.access_token}` };
    const start8 = new Date(Date.now() - 8 * 86400_000).toISOString().slice(0, 10);
    await http.post('/v1/farms').set(auth).send({ id: farmId, name: 'Ferme M-2', speculations: ['volaille'], country: 'CM' }).expect(201);
    for (const [id, production_type] of [[chair, 'chair'], [ponte, 'ponte']]) {
      await http.post(`/v1/farms/${farmId}/batches`).set(auth).send({ id, name: production_type, production_type, start_date: start8, initial_count: 100 }).expect(201);
    }
    before = await reminders();
    expect(new Set(before.map((r) => r.subject_id))).toEqual(new Set([chair, ponte]));
    expect(before.every((r) => r.param_version.includes('pays.CM@1.1.0'))).toBe(true);
    await app.close();
    app = undefined;
  });

  it('a version that only changes the phone example: no recomputation scheduled, reminders untouched', async () => {
    app = await start(sourcesWith((d) => ({ ...d, version: '1.1.1', phone: { ...d.phone, national_example: '6 77 00 00 01' } })));
    expect(await pending()).toEqual([]);
    expect(await params().runPendingRecomputes()).toBe(0);
    expect(await reminders()).toEqual(before);
    await app.close();
    app = undefined;
  });

  it('a version that changes volaille_chair_cm: /health answers while the recomputation is pending, only the chair batch is recomputed after an interrupted start', async () => {
    const next = (d: any) => ({
      ...d,
      version: '1.2.0',
      objects: d.objects.map((o: any) =>
        o.kind === 'vaccination_protocol' && o.code === 'volaille_chair_cm'
          ? { ...o, steps: o.steps.map((st: any) => (st.code === 'newcastle_bi_j7' ? { ...st, offset_days: 9 } : st)) }
          : o,
      ),
    });
    const dir = sourcesWith(next);
    app = await start(dir);
    // Started (prepareRuntime done) with the recomputation only scheduled, durably.
    expect(await pending()).toEqual([{ action: 'recompute_pending', reason: '["volaille_chair_cm"]' }]);
    await request(app.getHttpServer()).get('/v1/health').expect(200);
    expect(await reminders()).toEqual(before);
    // Interruption: the container stops before the background job ran.
    await app.close();
    app = undefined;

    app = await start(dir);
    await startBackgroundJobs(app);
    const after = await reminders();
    const ponteBefore = before.filter((r) => r.subject_id === ponte);
    expect(after.filter((r) => r.subject_id === ponte)).toEqual(ponteBefore);
    const chairAfter = after.filter((r) => r.subject_id === chair);
    expect(chairAfter.every((r) => r.param_version.includes('pays.CM@1.2.0'))).toBe(true);
    const nd = (rows: any[]) => rows.find((r) => r.step === 'newcastle_bi_j7')?.due_date;
    const chairBefore = before.filter((r) => r.subject_id === chair);
    expect(nd(chairBefore)).toBeDefined();
    expect(nd(chairAfter)).not.toBe(nd(chairBefore));
    expect(await pending()).toEqual([
      { action: 'recompute_pending', reason: '["volaille_chair_cm"]' },
      { action: 'recompute_done', reason: '1 sujet(s) recalcule(s)' },
    ]);
    // Done: a further start does not recompute again.
    expect(await params().runPendingRecomputes()).toBe(0);
  });

  it('N-1: global.core makes variole_aviaire notifiable: only the open reminders of the protocol that schedules it (ponte, pays.CM) are recomputed', async () => {
    await app!.close();
    app = undefined;
    const snapshot = await reminders();
    app = await start(sourcesWith((d) => ({
      ...d,
      version: '1.0.1',
      objects: d.objects.map((o: any) => (o.kind === 'disease' && o.code === 'variole_aviaire' ? { ...o, notifiable: true } : o)),
    }), 'global.core.json'));
    expect((await pending()).at(-1)).toEqual({ action: 'recompute_pending', reason: '["volaille_ponte_cm"]' });
    await startBackgroundJobs(app);
    const after = await reminders();
    expect(after.filter((r) => r.subject_id === chair)).toEqual(snapshot.filter((r) => r.subject_id === chair));
    const variole = (rows: any[]) => rows.filter((r) => r.subject_id === ponte && r.step.startsWith('variole'));
    expect(variole(snapshot).length).toBeGreaterThan(0);
    const prio = await sql(`SELECT step, priority, param_version FROM reminders WHERE subject_id = $1 AND status IN ('a_venir','envoye') ORDER BY step`, [ponte]);
    expect(prio.filter((r) => r.step.startsWith('variole')).every((r) => r.priority === 'haute')).toBe(true);
    expect(prio.every((r) => r.param_version.includes('global.core@1.0.1'))).toBe(true);
    expect((await pending()).at(-1)).toEqual({ action: 'recompute_done', reason: '1 sujet(s) recalcule(s)' });
  });

  it('m-1: a subject that fails keeps the marker open (recompute_partial lists it), resumed until every subject succeeds', async () => {
    const orphan = '00000000-0000-4000-8000-00000000b0ff';
    await sql(
      `INSERT INTO reminders (id, farm_id, source_type, subject_type, subject_id, subject_ref, protocol_code, step, disease, kind, due_date, priority, status, channel_plan, short_code, param_version)
       SELECT gen_random_uuid(), farm_id, source_type, subject_type, $2, subject_ref, protocol_code, step, disease, kind, due_date, priority, status, channel_plan, short_code, param_version
         FROM reminders WHERE subject_id = $1 AND status IN ('a_venir','envoye') ORDER BY step LIMIT 1`,
      [chair, orphan],
    );
    const [v] = await sql(`SELECT v.id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM' AND v.status = 'publie'`);
    await sql(`INSERT INTO param_publications (version_id, action, reason) VALUES ($1, 'recompute_pending', '["volaille_chair_cm"]')`, [v.id]);
    expect(await params().runPendingRecomputes()).toBe(1);
    const last = (await pending()).at(-1);
    expect(last.action).toBe('recompute_partial');
    expect(JSON.parse(last.reason)).toEqual({ ok: 1, failed: [`batch/${orphan}`] });
    // Still open: the next pass retries the whole job.
    expect(await params().runPendingRecomputes()).toBe(1);
    expect((await pending()).at(-1).action).toBe('recompute_partial');
    await sql(`DELETE FROM reminders WHERE subject_id = $1`, [orphan]);
    expect(await params().runPendingRecomputes()).toBe(1);
    expect((await pending()).at(-1)).toEqual({ action: 'recompute_done', reason: '1 sujet(s) recalcule(s)' });
    expect(await params().runPendingRecomputes()).toBe(0);
  });

  it('m-6: a job that stays partial is retried RECOMPUTE_MAX_RETRIES (3) times, then closed as recompute_failed', async () => {
    const orphan = '00000000-0000-4000-8000-00000000b0fe';
    await sql(
      `INSERT INTO reminders (id, farm_id, source_type, subject_type, subject_id, subject_ref, protocol_code, step, disease, kind, due_date, priority, status, channel_plan, short_code, param_version)
       SELECT gen_random_uuid(), farm_id, source_type, subject_type, $2, subject_ref, protocol_code, step, disease, kind, due_date, priority, status, channel_plan, short_code, param_version
         FROM reminders WHERE subject_id = $1 AND status IN ('a_venir','envoye') ORDER BY step LIMIT 1`,
      [chair, orphan],
    );
    const [v] = await sql(`SELECT v.id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM' AND v.status = 'publie'`);
    await sql(`INSERT INTO param_publications (version_id, action, reason) VALUES ($1, 'recompute_pending', '["volaille_chair_cm"]')`, [v.id]);
    for (let i = 0; i < 3; i++) {
      expect(await params().runPendingRecomputes()).toBe(1);
      expect((await pending()).at(-1).action).toBe('recompute_partial');
    }
    expect(await params().runPendingRecomputes()).toBe(0);
    expect((await pending()).at(-1)).toEqual({ action: 'recompute_failed', reason: 'abandonne apres 3 passage(s) partiel(s)' });
    expect(await params().runPendingRecomputes()).toBe(0);
    await sql(`DELETE FROM reminders WHERE subject_id = $1`, [orphan]);
  });

  it('m-5: an unreadable marker is closed (recompute_failed) and never blocks the next ones', async () => {
    const [v] = await sql(`SELECT v.id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM' AND v.status = 'publie'`);
    const [g] = await sql(`SELECT v.id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'global.core' AND v.status = 'publie'`);
    // Deterministic, isolated from the markers of the previous tests (m-6 closes a pays.CM job just before): both pending
    // markers are dated explicitly AFTER every earlier marker (an earlier outcome never closes them) and before now()
    // (their own outcomes, written at now(), come after them), the unreadable one first; only THEIR outcomes are read.
    const [{ t0 }] = await sql(`SELECT max(at) AS t0 FROM param_publications`);
    await new Promise((r) => setTimeout(r, 50));
    await sql(`INSERT INTO param_publications (version_id, action, reason, at) VALUES ($1, 'recompute_pending', 'pas du json', $2::timestamptz + interval '10 milliseconds')`, [g.id, t0]);
    await sql(`INSERT INTO param_publications (version_id, action, reason, at) VALUES ($1, 'recompute_pending', '["volaille_ponte_cm"]', $2::timestamptz + interval '20 milliseconds')`, [v.id, t0]);
    expect(await params().runPendingRecomputes()).toBe(1);
    const rows = await sql(
      `SELECT v.content->>'pack' AS pack, pub.action FROM param_publications pub JOIN param_pack_versions v ON v.id = pub.version_id
        WHERE pub.action IN ('recompute_failed', 'recompute_done') AND pub.version_id IN ($1, $2) AND pub.at > $3::timestamptz + interval '20 milliseconds' ORDER BY pub.at, pub.action`,
      [g.id, v.id, t0],
    );
    // The unreadable job (older) is closed first, the next one still runs: in that order.
    expect(rows).toEqual([{ pack: 'global.core', action: 'recompute_failed' }, { pack: 'pays.CM', action: 'recompute_done' }]);
    expect(await params().runPendingRecomputes()).toBe(0);
  });

  it('m-3: two concurrent runs (two instances) recompute a job once (advisory lock + lease)', async () => {
    const [v] = await sql(`SELECT v.id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM' AND v.status = 'publie'`);
    await sql(`INSERT INTO param_publications (version_id, action, reason) VALUES ($1, 'recompute_pending', '["volaille_chair_cm", "volaille_ponte_cm"]')`, [v.id]);
    const claimsBefore = (await sql(`SELECT count(*)::int AS n FROM param_publications WHERE action = 'recompute_claimed'`))[0].n;
    const [a, b] = await Promise.all([params().runPendingRecomputes(), params().runPendingRecomputes()]);
    expect(a + b).toBe(2);
    expect((await sql(`SELECT count(*)::int AS n FROM param_publications WHERE action = 'recompute_claimed'`))[0].n).toBe(claimsBefore + 1);
    expect((await sql(`SELECT count(*)::int AS n FROM param_publications WHERE action = 'recompute_done' AND version_id = $1 AND at >= (SELECT max(at) FROM param_publications WHERE action = 'recompute_pending')`, [v.id]))[0].n).toBe(1);
  });
});

/** Polls [probe] until it returns true (background recomputation started by the studio). */
async function eventually(probe: () => Promise<boolean>, timeoutMs = 20_000): Promise<void> {
  const end = Date.now() + timeoutMs;
  while (!(await probe())) {
    if (Date.now() > end) throw new Error('condition not met in time');
    await new Promise((r) => setTimeout(r, 100));
  }
}

describe('v10 — publication et retour arriere du studio : marqueur durable et recalcul cible (M-1, m-7, m-8)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const studio = () => app!.get(require('../src/studio/studio.service').StudioService);
  const author = { id: '00000000-0000-4000-8000-0000000000c1', phone: '+237690009501', platform_roles: ['param_author'] };
  const reviewer = { id: '00000000-0000-4000-8000-0000000000c2', phone: '+237690009502', platform_roles: ['param_reviewer'] };
  const publisher = { id: '00000000-0000-4000-8000-0000000000c3', phone: '+237690009503', platform_roles: ['param_publisher'] };
  const dogFarm = '00000000-0000-4000-8000-00000000f101';
  const dog = '00000000-0000-4000-8000-00000000d101';
  const batch = '00000000-0000-4000-8000-00000000b101';
  const rabiesAct = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10);
  const plusDays = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
  const open = (subject: string) =>
    sql(`SELECT step, due_date, priority, param_version, updated_at FROM reminders WHERE subject_id = $1 AND status IN ('a_venir','envoye') ORDER BY step`, [subject]);
  const rabiesDue = async () => (await open(dog)).find((r: any) => r.step.startsWith('rage') && r.step !== 'rage_m3')?.due_date;
  const markers = (versionId: string) =>
    sql(`SELECT action, reason FROM param_publications WHERE version_id = $1 AND action IN ('recompute_pending','recompute_done','recompute_partial') ORDER BY at, action`, [versionId]);
  const done = async (versionId: string, n: number) => (await markers(versionId)).filter((r: any) => r.action === 'recompute_done').length >= n;
  let henBefore: any[] = [];

  beforeAll(async () => {
    await resetDatabase();
    app = await start(PHONE_SOURCES);
    const http = request(app.getHttpServer());
    const r1 = await http.post('/v1/auth/otp/request').send({ phone: '+237690009510' }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone: '+237690009510', code: r1.body.dev_code }).expect(200);
    const auth = { authorization: `Bearer ${r2.body.access_token}` };
    // One farm (free plan) with both speculations: the batch is the subject that must NOT be recomputed.
    await http.post('/v1/farms').set(auth).send({ id: dogFarm, name: 'Ferme mixte', speculations: ['chien', 'volaille'], country: 'CM' }).expect(201);
    await http.post(`/v1/farms/${dogFarm}/dogs`).set(auth).send({ id: dog, name: 'Rex', sex: 'M', birth_date: plusDays(rabiesAct, -400) }).expect(201);
    await http.post('/v1/health-events').set(auth)
      .send({ id: '00000000-0000-4000-8000-00000000e101', subject_type: 'dog', subject_id: dog, event_type: 'vaccination', protocol_step: 'rage_m3', event_date: rabiesAct, product: 'Rabisin' })
      .expect(201);
    await http.post(`/v1/farms/${dogFarm}/batches`).set(auth).send({ id: batch, name: 'B', production_type: 'chair', start_date: plusDays(rabiesAct, 22), initial_count: 50 }).expect(201);
    expect(await rabiesDue()).toBe(plusDays(rabiesAct, 365));
    henBefore = await open(batch);
    expect(henBefore.length).toBeGreaterThan(0);
  });

  it('m-8: the studio diff of a global.core draft changing the rabies disease announces the dog to be recomputed', async () => {
    const draft = await studio().createDraft(author, 'global.core', { changelog: 'rage' });
    const content = { ...draft.content, objects: draft.content.objects.map((o: any) => (o.kind === 'disease' && o.code === 'rage' ? { ...o, label_note: 'v10' } : o)) };
    await studio().patch(author, draft.id, { content });
    const diff = await studio().diff(author, draft.id);
    expect(diff.impact).toEqual({ subjects_recomputed: 1, protocols: ['chien_cm'] });
  });

  it('m-7 + M-1: studio publication of pays.CM changing the rabies period, then rollback: marker, targeted recomputation, dates restored', async () => {
    const draft = await studio().createDraft(author, 'pays.CM', { changelog: 'rage 36 j' });
    const content = {
      ...draft.content,
      objects: draft.content.objects.map((o: any) => (o.kind === 'vaccination_protocol' && o.code === 'chien_cm' ? { ...o, recurring: { ...o.recurring, every_days: 36 } } : o)),
    };
    await studio().patch(author, draft.id, { content });
    await studio().submit(author, draft.id);
    await studio().review(reviewer, draft.id, { decision: 'approuve' });
    // RG-PAR-05: the rabies period of a mandatory protocol changes, an attested referent_sanitaire approves too (C-01, MP-PARC-05).
    await sql(
      `INSERT INTO expert_attestations (id, user_id, quality, country, scope, proof_ref, verified_by, verified_at, expires_on)
       VALUES (gen_random_uuid(), $1, 'veterinaire', 'CM', 'plateforme', 'ONV-CM-0002', $2, now(), '2099-12-31')`,
      ['00000000-0000-4000-8000-0000000000c4', publisher.id],
    );
    await studio().review({ id: '00000000-0000-4000-8000-0000000000c4', phone: '+237690009504', platform_roles: ['referent_sanitaire'] }, draft.id, { decision: 'approuve' });
    expect((await studio().publish(publisher, draft.id, {})).status).toBe('publie');
    await eventually(() => done(draft.id, 1));
    expect(await markers(draft.id)).toEqual([
      { action: 'recompute_pending', reason: '["chien_cm"]' },
      { action: 'recompute_done', reason: '1 sujet(s) recalcule(s)' },
    ]);
    expect(await rabiesDue()).toBe(plusDays(rabiesAct, 36));
    expect(await open(batch)).toEqual(henBefore);

    const [v110] = await sql(`SELECT v.id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM' AND v.version = '1.1.0'`);
    await studio().rollback(publisher, 'pays.CM', { to_version: '1.1.0', reason: 'periode rage erronee' });
    await eventually(() => done(v110.id, 1));
    expect(await markers(v110.id)).toEqual([
      { action: 'recompute_pending', reason: '["chien_cm"]' },
      { action: 'recompute_done', reason: '1 sujet(s) recalcule(s)' },
    ]);
    expect(await rabiesDue()).toBe(plusDays(rabiesAct, 365));
    expect((await open(dog)).every((r: any) => r.param_version.includes('pays.CM@1.1.0'))).toBe(true);
    expect(await open(batch)).toEqual(henBefore);
  });
});

// ---- Q-PAR-SPEC-01 / ADR-011 / R-SPEC-2 : metadonnees des packs filiere (ENGINES.md §4.4-§4.5) ---------------------

const LEGACY = {
  'filiere.canin.json': resolve(__dirname, 'fixtures/packs-published/filiere.canin@1.0.0.json'),
  'filiere.volaille.json': resolve(__dirname, 'fixtures/packs-published/filiere.volaille@1.0.0.json'),
};

/** Repository sources with the filiere packs replaced by their published 1.0.0 (fixtures = vectors/legacy). */
function legacyPacksDir(): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-filiere-1.0.0-'));
  for (const f of readdirSync(SOURCE_PACKS).filter((n) => n.endsWith('.json'))) copyFileSync(join(SOURCE_PACKS, f), join(dir, f));
  for (const [f, src] of Object.entries(LEGACY)) copyFileSync(src, join(dir, f));
  return dir;
}

/**
 * Base as left by earlier deployments: filiere.canin / filiere.volaille 1.0.0 PUBLISHED (signed, by the startup), the
 * other packs from the sources. A 1.0.0 source can no longer be imported (a new filiere version must carry its
 * metadata, ENGINES.md §4.5), so the published rows are written as the former startup wrote them. PACKS_DIR then points
 * to the legacy sources (index of the not yet migrated farm validation, requests R-SPEC-3/R-SPEC-7).
 */
async function startLegacyBase(): Promise<void> {
  await resetDatabase();
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-no-filiere-'));
  for (const f of readdirSync(SOURCE_PACKS).filter((n) => n.endsWith('.json') && !(n in LEGACY))) copyFileSync(join(SOURCE_PACKS, f), join(dir, f));
  app = await start(dir);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const keys = app.get(require('../src/common/keys.service').KeysService);
  for (const file of Object.values(LEGACY)) {
    const doc = JSON.parse(readFileSync(file, 'utf8'));
    const { hash, signature } = keys.signPack(doc);
    const [p] = await sql(`INSERT INTO param_packs (code, level, scope_ref, title, review_required) VALUES ($1, 'filiere', $2, $1, true) RETURNING id`, [doc.pack, doc.pack.split('.')[1]]);
    const [v] = await sql(
      `INSERT INTO param_pack_versions (pack_id, version, status, content, content_hash, signature, requires, changelog, published_at)
       VALUES ($1, $2, 'publie', $3, $4, $5, '{}', 'Import initial depuis packages/params/packs', now()) RETURNING id`,
      [p.id, doc.version, doc, hash, signature],
    );
    await sql(`INSERT INTO param_publications (version_id, action, reason) VALUES ($1, 'publish', 'seed')`, [v.id]);
  }
  process.env.PACKS_DIR = legacyPacksDir();
  reloadConfig();
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  app.get(require('../src/params/params.service').ParamsService).invalidate();
}

/** Account [phone] with the platform [roles] (set before its login); returns the auth header. */
async function withRoles(phone: string, roles: string[]): Promise<Record<string, string>> {
  await login(phone);
  await sql(`UPDATE users SET platform_roles = $2 WHERE phone = $1`, [phone, roles]);
  return login(phone);
}

/** Logs in [phone] (one account per farm: plan quota); returns the auth header. */
async function login(phone: string): Promise<Record<string, string>> {
  const http = request(app!.getHttpServer());
  const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
  const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
  return { authorization: `Bearer ${r2.body.access_token}` };
}

/** Repository sources plus the pack files [extra] (file name -> content). */
function sourcesPlus(extra: Record<string, unknown>): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-plus-'));
  for (const f of readdirSync(SOURCE_PACKS).filter((n) => n.endsWith('.json'))) copyFileSync(join(SOURCE_PACKS, f), join(dir, f));
  for (const [f, doc] of Object.entries(extra)) writeFileSync(join(dir, f), JSON.stringify(doc));
  return dir;
}

async function versionsOf(code: string): Promise<Array<{ version: string; status: string; content_hash: string | null; content: any }>> {
  return sql(
    `SELECT v.version, v.status, v.content_hash, v.content FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = $1 ORDER BY v.version`,
    [code],
  );
}

/** Logs in [phone], creates the farm [farmId] ([speculations], CM) with the dog [dogId]; returns the auth header. */
async function farmWithDog(phone: string, farmId: string, dogId: string, speculations: string[]): Promise<Record<string, string>> {
  const http = request(app!.getHttpServer());
  const auth = await login(phone);
  await http.post('/v1/farms').set(auth).send({ id: farmId, name: 'Ferme', speculations, country: 'CM' }).expect(201);
  await http.post(`/v1/farms/${farmId}/dogs`).set(auth).send({ id: dogId, name: 'Rex', sex: 'M', birth_date: '2025-01-01' }).expect(201);
  return auth;
}

describe('Q-PAR-SPEC-01 — base avec filiere.*@1.0.0 publiees, demarrage sur les sources 1.1.0', () => {
  const farm = '00000000-0000-4000-8000-00000000f201';
  const dog = '00000000-0000-4000-8000-00000000d201';
  let auth: Record<string, string> = {};
  let before: Record<string, Array<{ version: string; content_hash: string | null; content: any }>> = {};

  it('fixtures: the published 1.0.0 are the exact bytes of vectors/legacy', () => {
    for (const name of ['filiere.canin', 'filiere.volaille']) {
      const fixture = readFileSync(resolve(__dirname, `fixtures/packs-published/${name}@1.0.0.json`));
      const vector = readFileSync(resolve(__dirname, `../../../packages/params/vectors/legacy/${name}@1.0.0.json`));
      expect(fixture.equals(vector)).toBe(true);
    }
  });

  it('on 1.0.0: implicit entities keep the dog (chien) and the batch (volaille)', async () => {
    await startLegacyBase();
    auth = await farmWithDog('+237690009601', farm, dog, ['chien', 'volaille']);
    const r = await request(app!.getHttpServer()).get(`/v1/params/resolved?farm_id=${farm}`).set(auth).expect(200);
    expect(r.body.entities).toEqual({
      batch: { species: 'volaille', pack: 'filiere.volaille@1.0.0', source: 'implicite' },
      dog: { species: 'chien', validity_rule: { disease: 'rage', default_every_days: 365 }, pack: 'filiere.canin@1.0.0', source: 'implicite' },
    });
    before = { canin: await versionsOf('filiere.canin'), volaille: await versionsOf('filiere.volaille') };
    await app!.close();
    app = undefined;
  });

  it('restart on the sources: 1.1.0 published, 1.0.0 retired untouched, no recomputation; entities declared, same species', async () => {
    app = await start(SOURCE_PACKS);
    for (const [name, old] of Object.entries(before)) {
      const rows = await versionsOf(`filiere.${name}`);
      expect(rows.map((r) => [r.version, r.status])).toEqual([
        ['1.0.0', 'retire'],
        ['1.1.0', 'publie'],
      ]);
      expect(rows[0].content_hash).toBe(old[0].content_hash);
      expect(rows[0].content).toEqual(old[0].content);
    }
    expect(await sql(`SELECT action FROM param_publications WHERE action LIKE 'recompute%'`)).toEqual([]);
    const http = request(app.getHttpServer());
    const r = await http.get(`/v1/params/resolved?farm_id=${farm}`).set(auth).expect(200);
    expect(r.body.entities.dog).toMatchObject({ species: 'chien', pack: 'filiere.canin@1.1.0', source: 'declaree' });
    expect(r.body.entities.batch).toMatchObject({ species: 'volaille', pack: 'filiere.volaille@1.1.0', source: 'declaree' });
    const manifest = await http.get(`/v1/params/manifest?farm_id=${farm}`).set(auth).expect(200);
    expect(manifest.body.map((m: any) => `${m.pack}@${m.version}`)).toEqual(expect.arrayContaining(['filiere.canin@1.1.0', 'filiere.volaille@1.1.0']));
  });

  it('a farm without the dog filiere receives the fallback filiere in its manifest (ENGINES.md §4.3)', async () => {
    const http = request(app!.getHttpServer());
    const f2 = '00000000-0000-4000-8000-00000000f202';
    const a2 = await login('+237690009602');
    await http.post('/v1/farms').set(a2).send({ id: f2, name: 'Volaille seule', speculations: ['aviculture'], country: 'CM' }).expect(201);
    const manifest = await http.get(`/v1/params/manifest?farm_id=${f2}`).set(a2).expect(200);
    expect(manifest.body.map((m: any) => m.pack)).toEqual(['global.core', 'filiere.volaille', 'pays.CM', 'filiere.canin']);
    const r = await http.get(`/v1/params/resolved?farm_id=${f2}`).set(a2).expect(200);
    expect(Object.keys(r.body.entities)).toEqual(['batch']);
  });

  it('a further restart imports nothing; a rollback of filiere.canin under 1.1.0 is refused while farms use its new aliases', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(await app!.get(require('../src/params/params.service').ParamsService).ensureSourcePacks()).toBe(0);
    const http = request(app!.getHttpServer());
    await http.post('/v1/farms').set(await login('+237690009604')).send({ id: '00000000-0000-4000-8000-00000000f203', name: 'Pension', speculations: ['pension_canine'], country: 'CM' }).expect(201);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const studio = app!.get(require('../src/studio/studio.service').StudioService);
    const publisher = { id: '00000000-0000-4000-8000-0000000000d3', phone: '+237690009603', platform_roles: ['param_publisher'] };
    await expect(studio.rollback(publisher, 'filiere.canin', { to_version: '1.0.0', reason: 'essai de retour' })).rejects.toMatchObject({
      code: 'BUSINESS_RULE',
      extra: { details: { errors: [{ path: 'speculations', message: "alias pension_canine retire alors que 1 ferme(s) l'utilisent" }] } },
    });
  });
});

describe('Q-PAR-SPEC-01 — version servie sans champs, sources en conflit, meme numero autre contenu', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const params = () => app!.get(require('../src/params/params.service').ParamsService);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { Logger } = require('@nestjs/common');

  it('studio-served filiere.canin@1.0.1 without fields: source 1.1.0 stays proposed (teste), dogs keep species chien', async () => {
    await startLegacyBase();
    const [old] = await sql(`SELECT v.pack_id, v.content FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'filiere.canin'`);
    await sql(`UPDATE param_pack_versions SET status = 'retire', retired_at = now() WHERE pack_id = $1`, [old.pack_id]);
    await sql(
      `INSERT INTO param_pack_versions (pack_id, version, status, content, content_hash, signature, published_by, published_at)
       VALUES ($1, '1.0.1', 'publie', $2, 'h', 's', '00000000-0000-4000-8000-0000000000e1', now())`,
      [old.pack_id, { ...old.content, version: '1.0.1' }],
    );
    await app!.close();
    app = undefined;
    app = await start(SOURCE_PACKS);
    expect((await versionsOf('filiere.canin')).map((r) => [r.version, r.status])).toEqual([
      ['1.0.0', 'retire'],
      ['1.0.1', 'publie'],
      ['1.1.0', 'teste'],
    ]);
    const farm = '00000000-0000-4000-8000-00000000f211';
    const auth = await farmWithDog('+237690009611', farm, '00000000-0000-4000-8000-00000000d211', ['chien']);
    const r = await request(app.getHttpServer()).get(`/v1/params/resolved?farm_id=${farm}`).set(auth).expect(200);
    expect(r.body.entities.dog).toEqual({ species: 'chien', validity_rule: { disease: 'rage', default_every_days: 365 }, pack: 'filiere.canin@1.0.1', source: 'implicite' });
  });

  it('two new sources claiming the same alias: both proposed (teste), each journal names the other; an alias already served too', async () => {
    const errors = jest.spyOn(Logger.prototype, 'error');
    const n = (code: string, speculations: string[]) => ({ pack: code, version: '1.0.0', level: 'filiere', speculations, entities: {}, objects: [] });
    process.env.PACKS_DIR = sourcesPlus({
      'filiere.n1.json': n('filiere.n1', ['n1', 'commun']),
      'filiere.n2.json': n('filiere.n2', ['n2', 'commun']),
      'filiere.n3.json': n('filiere.n3', ['n3', 'aviculture']),
      'filiere.n4.json': n('filiere.n4', ['n4']),
    });
    reloadConfig();
    expect(await params().ensureSourcePacks()).toBe(4);
    for (const [code, status] of [
      ['filiere.n1', 'teste'],
      ['filiere.n2', 'teste'],
      ['filiere.n3', 'teste'],
      ['filiere.n4', 'publie'],
    ]) {
      expect([code, (await versionsOf(code)).map((r) => r.status)]).toEqual([code, [status]]);
    }
    const logged = errors.mock.calls.map((c) => String(c[0]));
    expect(logged.some((l) => l.startsWith('filiere.n1@1.0.0') && l.includes('alias commun deja declare par filiere.n2'))).toBe(true);
    expect(logged.some((l) => l.startsWith('filiere.n2@1.0.0') && l.includes('alias commun deja declare par filiere.n1'))).toBe(true);
    expect(logged.some((l) => l.startsWith('filiere.n3@1.0.0') && l.includes('alias aviculture deja declare par filiere.volaille'))).toBe(true);
    errors.mockRestore();
  });

  it('a source with the number of an existing version and another content: error journal, nothing imported', async () => {
    const errors = jest.spyOn(Logger.prototype, 'error');
    const rowsBefore = await versionsOf('filiere.volaille');
    process.env.PACKS_DIR = sourcesWith((d) => ({ ...d, speculations: [...d.speculations, 'nouvel_alias'] }), 'filiere.volaille.json');
    reloadConfig();
    expect(await params().ensureSourcePacks()).toBe(0);
    expect(await versionsOf('filiere.volaille')).toEqual(rowsBefore);
    expect(errors.mock.calls.map((c) => String(c[0]))).toContain(
      "filiere.volaille@1.1.0 : meme version, contenu different : donner un numero libre a la source (rien n'est importe)",
    );
    errors.mockRestore();
    process.env.PACKS_DIR = SOURCE_PACKS;
    reloadConfig();
  });
});

describe('Q-PAR-SPEC-01 — studio : brouillon depuis la version servie, numerotation, forcage du retrait d entite a quatre yeux', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const studio = () => app!.get(require('../src/studio/studio.service').StudioService);
  const author = { id: '00000000-0000-4000-8000-0000000000f1', phone: '+237690009701', platform_roles: ['param_author'] };
  const reviewer = { id: '00000000-0000-4000-8000-0000000000f2', phone: '+237690009702', platform_roles: ['param_reviewer'] };
  const publisher = { id: '00000000-0000-4000-8000-0000000000f3', phone: '+237690009703', platform_roles: ['param_publisher'] };
  const reason = 'chien repris par une autre filiere';

  beforeAll(async () => {
    await startLegacyBase();
    process.env.PACKS_DIR = SOURCE_PACKS; // repository source = 1.1.0 while the base only has 1.0.0
    reloadConfig();
  });

  it('numbering: above the base AND the repository source, else 422 version; content of the served version', async () => {
    await expect(studio().createDraft(author, 'filiere.canin', { version: '1.0.1' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      extra: { fields: { version: expect.stringContaining('1.1.0') } },
    });
    await expect(studio().createDraft(author, 'filiere.canin', { version: '1.0.0' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const draft = await studio().createDraft(author, 'filiere.canin', {});
    expect(draft.version).toBe('1.1.1');
    expect(draft.content.speculations).toBeUndefined(); // content of the served 1.0.0
    const v = await studio().validate(author, draft.id);
    expect(v.errors.map((e: any) => e.path)).toEqual(['speculations', 'entities']);
  });

  it('a draft never starts from a teste / en_revue / brouillon version', async () => {
    const [open] = await sql(`SELECT v.id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'filiere.canin' AND v.version = '1.1.1'`);
    await sql(`UPDATE param_pack_versions SET content = content || '{"marque": 1}'::jsonb, status = 'teste' WHERE id = $1`, [open.id]);
    const next = await studio().createDraft(author, 'filiere.canin', { version: '1.2.0' });
    expect(next.content.marque).toBeUndefined();
  });

  it('removing the dog entity while a dog depends on it: refused, forced only with the approval of another person; journal force_entities', async () => {
    await farmWithDog('+237690009711', '00000000-0000-4000-8000-00000000f311', '00000000-0000-4000-8000-00000000d311', ['chien']);
    const draft = await studio().createDraft(author, 'filiere.canin', { version: '1.3.0' });
    await studio().patch(author, draft.id, { content: { ...draft.content, speculations: ['chien', 'canin'], entities: {} } });
    const v = await studio().validate(author, draft.id);
    expect(v.errors.map((e: any) => e.path)).toEqual(['entities.dog']);
    expect(v.forced_counts).toEqual({ dog: 1 });
    await studio().submit(author, draft.id); // a forcible error does not block the submission
    await expect(studio().publish(publisher, draft.id, { force_entities: { reason } })).rejects.toMatchObject({ extra: { details: { rule: 'RG-PAR-04' } } });
    await studio().review(reviewer, draft.id, { decision: 'approuve' });
    await expect(studio().publish(publisher, draft.id, {})).rejects.toMatchObject({ code: 'BUSINESS_RULE', extra: { details: { rule: 'RG-PAR-01' } } });
    // The approver must be another person than the one who forces.
    const reviewerPublisher = { ...reviewer, platform_roles: ['param_reviewer', 'param_publisher'] };
    await expect(studio().publish(reviewerPublisher, draft.id, { force_entities: { reason } })).rejects.toMatchObject({ extra: { details: { rule: 'RG-PAR-04' } } });
    // That attempt recorded the forcing request: the approval given before it no longer counts (contre-revue v11 M1).
    await expect(studio().publish(publisher, draft.id, { force_entities: { reason } })).rejects.toMatchObject({ extra: { details: { rule: 'RG-PAR-04' } } });
    expect((await studio().get(reviewer, draft.id)).force_request).toMatchObject({ reason, subjects: { dog: 1 } });
    await studio().review(reviewer, draft.id, { decision: 'approuve', comments: 'forcage relu' });
    expect((await studio().publish(publisher, draft.id, { force_entities: { reason } })).status).toBe('publie');
    const [line] = await sql(`SELECT actor_id, reason FROM param_publications WHERE version_id = $1 AND action = 'force_entities'`, [draft.id]);
    expect(line.actor_id).toBe(publisher.id);
    expect(JSON.parse(line.reason)).toEqual({ reason, subjects: { dog: 1 }, author: publisher.id, approver: reviewer.id });
    // The effective dog species changed (chien -> none): the dog protocols are scheduled for recomputation.
    const [pending] = await sql(`SELECT reason FROM param_publications WHERE version_id = $1 AND action = 'recompute_pending'`, [draft.id]);
    expect(JSON.parse(pending.reason)).toContain('chien_cm');
  });

  it('diff shows the metadata; rollback to the version that had the dog: no entity error, nothing forced', async () => {
    const [v100] = await sql(`SELECT v.id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'filiere.canin' AND v.version = '1.0.0'`);
    const d1 = await studio().createDraft(author, 'filiere.canin', { version: '1.4.0' });
    await studio().patch(author, d1.id, { content: { ...d1.content, speculations: ['chien', 'canin', 'dressage'] } });
    const d = await studio().diff(author, d1.id);
    expect(d.changes).toEqual(expect.arrayContaining([{ op: 'change', path: 'speculations', before: ['chien', 'canin'], after: ['chien', 'canin', 'dressage'] }]));
    expect((await studio().rollback(publisher, 'filiere.canin', { to_version: '1.0.0', reason: 'retour au chien' })).status).toBe('publie');
    expect(await sql(`SELECT 1 FROM param_publications WHERE version_id = $1 AND action = 'force_entities'`, [v100.id])).toEqual([]);
  });

  it('rollback removing the dog again: forced only with an approval of the target recorded after its retirement', async () => {
    const [v130] = await sql(`SELECT v.id FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'filiere.canin' AND v.version = '1.3.0'`);
    const force = { force_entities: { reason: 'retour a la 1.3.0 sans chien' } };
    // The approval given before its publication and retirement does not count.
    await expect(studio().rollback(publisher, 'filiere.canin', { to_version: '1.3.0', reason: 'r', ...force })).rejects.toMatchObject({ extra: { details: { rule: 'RG-PAR-04' } } });
    await studio().review(reviewer, v130.id, { decision: 'approuve' });
    expect((await sql(`SELECT status FROM param_pack_versions WHERE id = $1`, [v130.id]))[0].status).toBe('retire');
    await expect(studio().rollback(publisher, 'filiere.canin', { to_version: '1.3.0', reason: 'r' })).rejects.toMatchObject({ extra: { details: { rule: 'RG-PAR-01' } } });
    expect((await studio().rollback(publisher, 'filiere.canin', { to_version: '1.3.0', reason: 'r', ...force })).status).toBe('publie');
    // One line for its forced publication, one for this forced rollback.
    expect(await sql(`SELECT 1 FROM param_publications WHERE version_id = $1 AND action = 'force_entities'`, [v130.id])).toHaveLength(2);
  });

  it('studio adoption counts the farms through the effective aliases (no coded list)', async () => {
    const list = await studio().listPacks(publisher);
    expect(list.find((p: any) => p.code === 'filiere.canin').adoption_farms).toBe(1);
    // Let the background recomputations scheduled above finish before the app closes.
    await eventually(async () => (await sql(
      `SELECT 1 FROM param_publications p WHERE p.action = 'recompute_pending' AND NOT EXISTS (SELECT 1 FROM param_publications d
         WHERE d.version_id = p.version_id AND d.action IN ('recompute_done', 'recompute_failed') AND d.at >= p.at)`,
    )).length === 0);
  });
});

describe('Q-PAR-SPEC-01 — contre-revue v11 (M1 approbations du tour courant, M2 validation des fermes, M3 sort des sources)', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const studio = () => app!.get(require('../src/studio/studio.service').StudioService);
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const params = () => app!.get(require('../src/params/params.service').ParamsService);
  const author = { id: '00000000-0000-4000-8000-0000000001a1', phone: '+237690009801', platform_roles: ['param_author'] };
  const reviewer = { id: '00000000-0000-4000-8000-0000000001a2', phone: '+237690009802', platform_roles: ['param_reviewer'] };
  const publisher = { id: '00000000-0000-4000-8000-0000000001a3', phone: '+237690009803', platform_roles: ['param_publisher'] };

  beforeAll(async () => {
    await resetDatabase();
    app = await start(SOURCE_PACKS);
  });

  it('M1: approval, then refusal, then modification: the old approval no longer counts (ordinary four eyes)', async () => {
    const draft = await studio().createDraft(author, 'pays.CM', { changelog: 'v11 M1' });
    await studio().submit(author, draft.id);
    await studio().review(reviewer, draft.id, { decision: 'approuve' });
    await studio().review({ ...reviewer, id: '00000000-0000-4000-8000-0000000001a4' }, draft.id, { decision: 'refuse', comments: 'a revoir' });
    await studio().patch(author, draft.id, { content: { ...draft.content, objects: [...draft.content.objects] }, changelog: 'corrige' });
    await studio().submit(author, draft.id);
    await expect(studio().publish(publisher, draft.id, {})).rejects.toMatchObject({ extra: { details: { rule: 'RG-PAR-04' } } });
    await studio().review(reviewer, draft.id, { decision: 'approuve' });
    expect((await studio().publish(publisher, draft.id, {})).status).toBe('publie');
  });

  it('M1: the forcing motive is shown with the version; an approval given before the request does not count', async () => {
    const farm = '00000000-0000-4000-8000-00000000f401';
    const owner = await farmWithDog('+237690009811', farm, '00000000-0000-4000-8000-00000000d401', ['chien']);
    const draft = await studio().createDraft(author, 'filiere.canin', {});
    await studio().patch(author, draft.id, { content: { ...draft.content, entities: {} } });
    await studio().submit(author, draft.id);
    await studio().review(reviewer, draft.id, { decision: 'approuve' }); // before any forcing request
    const reason = 'chien fourni par une autre filiere des la 1.2';
    await expect(studio().publish(publisher, draft.id, { force_entities: { reason } })).rejects.toMatchObject({
      extra: { details: { rule: 'RG-PAR-04', force_request: { reason, subjects: { dog: 1 }, requested_by: publisher.id } } },
    });
    expect((await studio().get(reviewer, draft.id)).force_request).toMatchObject({ reason, subjects: { dog: 1 } });
    // Contract (openapi.json): the version with its forcing request, and the 422 that carries it.
    const http = request(app!.getHttpServer());
    const reviewerHttp = await withRoles('+237690009812', ['param_reviewer']);
    const got = await http.get(`/v1/studio/versions/${draft.id}`).set(reviewerHttp).expect(200);
    expect(check(got.body, response('/v1/studio/versions/{id}', 'get', '200'))).toEqual([]);
    expect(got.body.force_request).toMatchObject({ reason, subjects: { dog: 1 }, requested_by: publisher.id });
    const publisherHttp = await withRoles('+237690009813', ['param_publisher']);
    const refused = await http.post(`/v1/studio/versions/${draft.id}/publish`).set(publisherHttp).send({ force_entities: { reason } }).expect(422);
    expect(check(refused.body, response('/v1/studio/versions/{id}/publish', 'post', '422'))).toEqual([]);
    expect(refused.body.error.details).toMatchObject({ rule: 'RG-PAR-04', force_request: { reason, subjects: { dog: 1 } } });
    await studio().review(reviewer, draft.id, { decision: 'approuve', comments: 'forcage relu' });
    // A dog arrives (sync) between the approval and the publication: same motive, same forced types, approval kept;
    // the real count is the one journalled.
    await http.post(`/v1/farms/${farm}/dogs`).set(owner).send({ id: '00000000-0000-4000-8000-00000000d402', name: 'Max', sex: 'F', birth_date: '2025-02-01' }).expect(201);
    expect((await studio().publish(publisher, draft.id, { force_entities: { reason } })).status).toBe('publie');
    const [line] = await sql(`SELECT reason FROM param_publications WHERE version_id = $1 AND action = 'force_entities'`, [draft.id]);
    expect(JSON.parse(line.reason).subjects).toEqual({ dog: 2 });
  });

  it('M2: only added values are checked, through the packs; plural values of dossier 03 refused (no coded species)', async () => {
    const http = request(app!.getHttpServer());
    const auth = await login('+237690009821');
    const farm = '00000000-0000-4000-8000-00000000f421';
    // species_profile of the stack (porcin) and activity (cooperative): accepted.
    await http.post('/v1/farms').set(auth).send({ id: farm, name: 'Porcs', speculations: ['porcin', 'cooperative'], country: 'CM' }).expect(201);
    await sql(`UPDATE farms SET speculations = ARRAY['porcin', 'porcins'] WHERE id = $1`, [farm]);
    // Offline modification of an old farm (stored values sent back, case changed): accepted, the stored value is kept.
    await http.patch(`/v1/farms/${farm}`).set(auth).send({ name: 'Porcs renommee', speculations: ['Porcin', 'porcins'] }).expect(200);
    expect((await sql(`SELECT speculations FROM farms WHERE id = $1`, [farm]))[0].speculations).toEqual(['Porcin', 'porcins']);
    // Added values that no pack, species_profile or activity knows: refused, the message lists the data.
    for (const added of ['cuniculture', 'bovins']) {
      const bad = await http.patch(`/v1/farms/${farm}`).set(auth).send({ speculations: ['porcin', added] }).expect(422);
      expect(bad.body.error.fields.speculations).toMatch(new RegExp(`^spéculation inconnue : ${added} \\(valeurs acceptées : chien, volaille, .*porcin.*cooperative, veterinaire\\)$`));
    }
    const a2 = await login('+237690009822');
    await http.post('/v1/farms').set(a2).send({ id: '00000000-0000-4000-8000-00000000f422', name: 'Porcs 2', speculations: ['porcins'], country: 'CM' }).expect(422);
    // CSV import by a cooperative of CM: porcin accepted, porcins and cuniculture rows in error.
    const manager = await login('+237690009823');
    const [u] = await sql(`SELECT id FROM users WHERE phone = '+237690009823'`);
    const orgId = '00000000-0000-4000-8000-0000000004a1';
    await sql(`INSERT INTO organisations (id, name, type, country, currency) VALUES ($1, 'Coop', 'cooperative', 'CM', 'XAF')`, [orgId]);
    await sql(`INSERT INTO memberships (user_id, organisation_id, role, status) VALUES ($1, $2, 'admin', 'actif')`, [u.id, orgId]);
    const imp = await http
      .post('/v1/imports')
      .set(manager)
      .send({
        kind: 'farmers',
        organisation_id: orgId,
        csv: 'phone,name,farm_name,region,speculations\n+237690009824,Awa,Porcherie,Centre,porcin\n+237690009825,Ali,X,Centre,porcins\n+237690009826,Ada,Y,Centre,cuniculture\n',
      })
      .expect(201);
    expect(imp.body.valid_rows).toBe(1);
    expect(imp.body.errors.map((e: any) => [e.row, e.field, e.message.split(' (')[0]])).toEqual([
      [3, 'speculations', 'spéculation inconnue : porcins'],
      [4, 'speculations', 'spéculation inconnue : cuniculture'],
    ]);
  });

  it('M3: the fate of every source is decided first; a source compared to a candidate that fails is checked again', async () => {
    const pack = (code: string, version: string, speculations: string[], extra: Record<string, unknown> = { entities: {} }) => ({ pack: code, version, level: 'filiere', speculations, ...extra, objects: [] });
    process.env.PACKS_DIR = sourcesPlus({ 'filiere.qa.json': pack('filiere.qa', '1.0.0', ['qa', 'x']) });
    reloadConfig();
    expect(await params().ensureSourcePacks()).toBe(1);
    // A 1.1.0 drops x but fails (no entities); C declares x: compared to the SERVED A 1.0.0, C fails too.
    process.env.PACKS_DIR = sourcesPlus({ 'filiere.qa.json': pack('filiere.qa', '1.1.0', ['qa'], {}), 'filiere.qc.json': pack('filiere.qc', '1.0.0', ['qc', 'x']) });
    reloadConfig();
    expect(await params().ensureSourcePacks()).toBe(2);
    expect((await versionsOf('filiere.qa')).map((r) => [r.version, r.status])).toEqual([
      ['1.0.0', 'publie'],
      ['1.1.0', 'teste'],
    ]);
    expect((await versionsOf('filiere.qc')).map((r) => r.status)).toEqual(['teste']);
    process.env.PACKS_DIR = SOURCE_PACKS;
    reloadConfig();
  });

  it('m2: a malformed source (objects not a list) never stops the startup: proposed (teste) with an error journal', async () => {
    process.env.PACKS_DIR = sourcesPlus({ 'filiere.qm.json': { pack: 'filiere.qm', version: '1.0.0', level: 'filiere', speculations: ['qm'], entities: {}, objects: { a: 1 } } });
    reloadConfig();
    expect(await params().ensureSourcePacks()).toBe(1);
    expect((await versionsOf('filiere.qm')).map((r) => r.status)).toEqual(['teste']);
    process.env.PACKS_DIR = SOURCE_PACKS;
    reloadConfig();
  });
});

describe('R-SPEC-6 — pays.CM@1.1.0 publie, demarrage sur les sources 1.2.0 (fuseau des dates metier, ENGINES.md §6)', () => {
  it('fixture: pays.CM@1.1.0 is the published 1.1.0 and the source is 1.2.0 = 1.1.0 + timezone', () => {
    const published = JSON.parse(readFileSync(PUBLISHED_1_1_0, 'utf8'));
    const source = JSON.parse(readFileSync(join(SOURCE_PACKS, 'pays.CM.json'), 'utf8'));
    expect(published).toMatchObject({ pack: 'pays.CM', version: '1.1.0' });
    expect(published.timezone).toBeUndefined();
    const { timezone, version, ...rest } = source;
    expect(version).toBe('1.2.0');
    expect(typeof timezone).toBe('string');
    const { version: _v, ...published110 } = published;
    expect(rest).toEqual(published110);
  });

  it('restart on the sources: 1.2.0 published, 1.1.0 retired untouched, no recomputation; /plans gives the zone of the pack', async () => {
    await resetDatabase();
    app = await start(PHONE_SOURCES);
    const [old] = await sql(`SELECT v.content_hash FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = 'pays.CM' AND v.version = '1.1.0'`);
    await app.close();
    app = undefined;
    app = await start(SOURCE_PACKS);
    expect((await paysCmVersions()).map((r) => [r.version, r.status])).toEqual([
      ['1.1.0', 'retire'],
      ['1.2.0', 'publie'],
    ]);
    expect((await paysCmVersions())[0].content_hash).toBe(old.content_hash);
    expect(await sql(`SELECT 1 FROM param_publications WHERE action LIKE 'recompute%'`)).toEqual([]);
    const source = JSON.parse(readFileSync(join(SOURCE_PACKS, 'pays.CM.json'), 'utf8'));
    const plans = await request(app.getHttpServer()).get('/v1/plans?country=CM').expect(200);
    expect(plans.body.timezone).toBe(source.timezone);
    expect(check(plans.body, response('/v1/plans', 'get', '200'))).toEqual([]);
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(await app.get(require('../src/params/params.service').ParamsService).countryTimezone('CM')).toBe(source.timezone);
  });

  it('m4: a studio rollback 1.2.0 -> 1.1.0 (no zone) is refused, 422 « fuseau obligatoire »; a draft without zone fails validation', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const studio = app!.get(require('../src/studio/studio.service').StudioService);
    const publisher = { id: '00000000-0000-4000-8000-0000000002a3', phone: '+237690009903', platform_roles: ['param_publisher'] };
    const author = { id: '00000000-0000-4000-8000-0000000002a1', phone: '+237690009901', platform_roles: ['param_author'] };
    await expect(studio.rollback(publisher, 'pays.CM', { to_version: '1.1.0', reason: 'retour sans fuseau' })).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      extra: { fields: { to_version: expect.stringContaining('fuseau obligatoire') } },
    });
    expect((await paysCmVersions()).find((r) => r.status === 'publie')!.version).toBe('1.2.0');
    const draft = await studio.createDraft(author, 'pays.CM', {});
    const { timezone: _tz, ...content } = draft.content;
    await studio.patch(author, draft.id, { content });
    const v = await studio.validate(author, draft.id);
    expect(v.errors).toEqual([expect.objectContaining({ path: 'timezone', message: expect.stringContaining('fuseau obligatoire') })]);
    await studio.patch(author, draft.id, { content: { ...content, timezone: '+01:00' } });
    expect((await studio.validate(author, draft.id)).errors).toEqual([expect.objectContaining({ path: 'timezone', message: expect.stringContaining('fuseau inconnu') })]);
  });

  it('M1: a country source whose zone is not a canonical IANA name is never published: teste + journal error', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const errors = jest.spyOn(require('@nestjs/common').Logger.prototype, 'error');
    process.env.PACKS_DIR = sourcesWith((d) => ({ ...d, version: '1.3.0', timezone: '+01:00' }), 'pays.CM.json', SOURCE_PACKS);
    reloadConfig();
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(await app!.get(require('../src/params/params.service').ParamsService).ensureSourcePacks()).toBe(1);
    expect((await paysCmVersions()).filter((r) => r.version === '1.3.0').map((r) => r.status)).toEqual(['teste']);
    expect(errors.mock.calls.map((c) => String(c[0])).some((l) => l.startsWith('pays.CM@1.3.0') && l.includes('timezone : fuseau IANA canonique attendu (+01:00)'))).toBe(true);
    errors.mockRestore();
    process.env.PACKS_DIR = SOURCE_PACKS;
    reloadConfig();
  });
});

describe('Q-PAR-WF-06 (1) — versions servies avant, demarrage sur les sources du depot (seul override change)', () => {
  it('fixtures: the served versions are kept; each source differs from them by its override (and version) only', () => {
    for (const [file, fixture] of Object.entries(PRE_WF06)) {
      const before = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/packs-published', fixture), 'utf8'));
      const after = JSON.parse(readFileSync(join(WF06_SOURCES, file), 'utf8'));
      const strip = (d: any) => JSON.stringify({ ...d, version: '', objects: d.objects.map(({ override: _o, ...o }: any) => o) });
      expect([file, strip(after)]).toEqual([file, strip(before)]);
    }
  });

  it('restart on the repository sources: the 4 new versions published, the served ones retired untouched, no recomputation without farm settings', async () => {
    await resetDatabase();
    app = await start(SOURCE_PACKS);
    const hashes = await sql(`SELECT p.code, v.version, v.content_hash FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE v.status = 'publie' ORDER BY p.code`);
    await app.close();
    app = undefined;
    app = await start(WF06_SOURCES);
    const rows = await sql(`SELECT p.code, v.version, v.status, v.content_hash FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id ORDER BY p.code, v.published_at`);
    const status = (code: string) => rows.filter((r) => r.code === code).map((r) => [r.version, r.status]);
    expect(status('pays.CM')).toEqual([['1.2.0', 'retire'], ['1.3.0', 'publie']]);
    expect(status('global.core')).toEqual([['1.0.0', 'retire'], ['1.1.0', 'publie']]);
    expect(status('filiere.volaille')).toEqual([['1.1.0', 'retire'], ['1.2.0', 'publie']]);
    expect(status('filiere.canin')).toEqual([['1.1.0', 'retire'], ['1.2.0', 'publie']]);
    for (const h of hashes.filter((x) => x.code in { 'pays.CM': 1, 'global.core': 1, 'filiere.volaille': 1, 'filiere.canin': 1 })) {
      expect(rows.find((r) => r.code === h.code && r.version === h.version)!.content_hash).toBe(h.content_hash);
    }
    // Policies only, no farm setting targets them: nothing to recompute (ADR-007 scope, Q-PAR-WF-06).
    expect(await sql(`SELECT 1 FROM param_publications WHERE action LIKE 'recompute%'`)).toEqual([]);
  });
});

describe('M-01 (Q-PAY-15, ADR-007) — pays.CM 1.3.0 servie, demarrage sur les sources du depot (1.4.0, moyen carte)', () => {
  it('1.4.0 published with the carte method, 1.3.0 retired untouched, other packs unchanged, no recomputation', async () => {
    await resetDatabase();
    app = await start(WF06_SOURCES);
    const before = await sql(`SELECT p.code, v.version, v.content_hash FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE v.status = 'publie' ORDER BY p.code`);
    expect(before.find((r) => r.code === 'pays.CM')!.version).toBe('1.3.0');
    await app.close();
    app = undefined;
    // global.core stays at its published 1.1.0 here: its 1.2.0 (P1.4) is the subject of the next scenario.
    app = await start(M01_SOURCES);
    const rows = await sql(`SELECT p.code, v.version, v.status, v.content_hash, v.content FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id ORDER BY p.code, v.published_at`);
    expect(rows.filter((r) => r.code === 'pays.CM').map((r) => [r.version, r.status])).toEqual([['1.3.0', 'retire'], ['1.4.0', 'publie']]);
    for (const h of before) {
      expect([h.code, h.version, rows.find((r) => r.code === h.code && r.version === h.version)!.content_hash]).toEqual([h.code, h.version, h.content_hash]);
      if (h.code !== 'pays.CM') expect([h.code, rows.filter((r) => r.code === h.code).map((r) => [r.version, r.status])]).toEqual([h.code, [[h.version, 'publie']]]);
    }
    const served = rows.find((r) => r.code === 'pays.CM' && r.version === '1.4.0')!.content as { objects: Array<{ kind: string; code: string; label?: string }> };
    expect(served.objects.filter((o) => o.kind === 'payment_method').map((o) => [o.code, o.label])).toEqual([['orange_money', 'Orange Money'], ['mtn_momo', 'MTN MoMo'], ['carte', 'Carte bancaire']]);
    // A payment method is neither a protocol, a disease, a reminder plan nor a plan: nothing to recompute (ADR-007 scope).
    expect(await sql(`SELECT 1 FROM param_publications WHERE action LIKE 'recompute%'`)).toEqual([]);
  });
});

describe('P1.4 MP-03 (D-11, ADR-018, ADR-007) — global.core 1.1.0 servie, demarrage sur les sources 1.2.0 publiees (fixture : essai, politique, Decouverte retiree)', () => {
  it('1.2.0 published and signed, 1.1.0 retired untouched, other packs unchanged, the plan change schedules the recomputation of every protocol', async () => {
    await resetDatabase();
    app = await start(M01_SOURCES);
    const before = await sql(`SELECT p.code, v.version, v.content_hash FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE v.status = 'publie' ORDER BY p.code`);
    expect(before.find((r) => r.code === 'global.core')!.version).toBe('1.1.0');
    await app.close();
    app = undefined;
    app = await start(P14_SOURCES);
    const rows = await sql(`SELECT p.code, v.id, v.version, v.status, v.content_hash, v.signature, v.content FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id ORDER BY p.code, v.published_at`);
    expect(rows.filter((r) => r.code === 'global.core').map((r) => [r.version, r.status])).toEqual([['1.1.0', 'retire'], ['1.2.0', 'publie']]);
    for (const h of before) {
      expect([h.code, h.version, rows.find((r) => r.code === h.code && r.version === h.version)!.content_hash]).toEqual([h.code, h.version, h.content_hash]);
      if (h.code !== 'global.core') expect([h.code, rows.filter((r) => r.code === h.code).map((r) => [r.version, r.status])]).toEqual([h.code, [[h.version, 'publie']]]);
    }
    const served = rows.find((r) => r.code === 'global.core' && r.version === '1.2.0')!;
    expect(typeof served.signature).toBe('string');
    expect(served.signature.length).toBeGreaterThan(40);
    const objects = served.content.objects as Array<{ kind: string; code: string; retired?: boolean; plan?: string; duration_days?: number }>;
    expect(objects.filter((o) => o.kind === 'trial').map((o) => [o.code, o.plan, o.duration_days])).toEqual([['essai_standard', 'pro', 5]]);
    expect(objects.find((o) => o.kind === 'plan' && o.code === 'decouverte')!.retired).toBe(true);
    // plan:decouverte changed (retired): every served protocol is recomputed once, in the background (questions.md Q-ESSAI-MP-02).
    const marks = await sql(`SELECT action, reason FROM param_publications WHERE version_id = $1 AND action LIKE 'recompute%'`, [served.id]);
    expect(marks.map((m) => m.action)).toEqual(['recompute_pending']);
    expect((JSON.parse(marks[0].reason) as string[]).length).toBeGreaterThan(0);
    // The manifest of a new account serves 1.2.0 (the phones pull it; their bundled copy was the same 1.2.0).
    const http = request(app.getHttpServer());
    const phone = '+237690004401';
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
    const manifest = await http.get('/v1/params/manifest').set({ authorization: `Bearer ${r2.body.access_token}` }).expect(200);
    expect(manifest.body.find((m: any) => m.pack === 'global.core')).toMatchObject({ version: '1.2.0', signature: served.signature });
  });
});

describe('P1.4 MP-05 (D-11 point 10, Q-D14-02, ADR-007) — global.core 1.2.0 servie, demarrage sur les sources 1.3.0 (fixture : gabarits du preavis de purge)', () => {
  it('1.3.0 published and signed with the four purge notice templates, 1.2.0 retired untouched, other packs unchanged, nothing to recompute', async () => {
    await resetDatabase();
    app = await start(P14_SOURCES);
    const before = await sql(`SELECT p.code, v.version, v.content_hash FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE v.status = 'publie' ORDER BY p.code`);
    expect(before.find((r) => r.code === 'global.core')!.version).toBe('1.2.0');
    await app.close();
    app = undefined;
    app = await start(P15_SOURCES);
    const rows = await sql(`SELECT p.code, v.id, v.version, v.status, v.content_hash, v.signature, v.content FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id ORDER BY p.code, v.published_at`);
    expect(rows.filter((r) => r.code === 'global.core').map((r) => [r.version, r.status])).toEqual([['1.2.0', 'retire'], ['1.3.0', 'publie']]);
    for (const h of before) {
      expect([h.code, h.version, rows.find((r) => r.code === h.code && r.version === h.version)!.content_hash]).toEqual([h.code, h.version, h.content_hash]);
      if (h.code !== 'global.core') expect([h.code, rows.filter((r) => r.code === h.code).map((r) => [r.version, r.status])]).toEqual([h.code, [[h.version, 'publie']]]);
    }
    const served = rows.find((r) => r.code === 'global.core' && r.version === '1.3.0')!;
    expect(typeof served.signature).toBe('string');
    expect(served.signature.length).toBeGreaterThan(40);
    const objects = served.content.objects as Array<{ kind: string; code: string; channel?: string; lang?: string }>;
    expect(objects.filter((o) => o.kind === 'message_template' && o.code.startsWith('purge_notice_')).map((o) => `${o.code}/${o.channel}/${o.lang}`)).toEqual([
      'purge_notice_email/email/fr', 'purge_notice_email/email/en', 'purge_notice_sms/sms/fr', 'purge_notice_sms/sms/en',
    ]);
    // Message templates are neither a protocol, a disease, a reminder plan nor a plan: nothing to recompute (ADR-007 scope).
    expect(await sql(`SELECT 1 FROM param_publications WHERE version_id = $1 AND action LIKE 'recompute%'`, [served.id])).toEqual([]);
    // The manifest of a new account serves 1.3.0 (the phones pull it; their bundled copy was the same 1.3.0).
    const http = request(app.getHttpServer());
    const phone = '+237690004402';
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
    const manifest = await http.get('/v1/params/manifest').set({ authorization: `Bearer ${r2.body.access_token}` }).expect(200);
    expect((manifest.body as Array<{ pack: string }>).find((m) => m.pack === 'global.core')).toMatchObject({ version: '1.3.0', signature: served.signature });
  });
});

describe('P1.4 MP-06 (SEC-05 C24, ADR-007) — global.core 1.3.0 servie, demarrage sur les sources du depot (1.4.0 : SMS auth_password_changed)', () => {
  it('1.4.0 published and signed with the auth_password_changed SMS template, 1.3.0 retired untouched, other packs unchanged, nothing to recompute', async () => {
    await resetDatabase();
    app = await start(P15_SOURCES);
    const before = await sql(`SELECT p.code, v.version, v.content_hash FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE v.status = 'publie' ORDER BY p.code`);
    expect(before.find((r) => r.code === 'global.core')!.version).toBe('1.3.0');
    await app.close();
    app = undefined;
    app = await start(REPO_PACKS);
    const rows = await sql(`SELECT p.code, v.id, v.version, v.status, v.content_hash, v.signature, v.content FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id ORDER BY p.code, v.published_at`);
    expect(rows.filter((r) => r.code === 'global.core').map((r) => [r.version, r.status])).toEqual([['1.3.0', 'retire'], ['1.4.0', 'publie']]);
    for (const h of before) {
      expect([h.code, h.version, rows.find((r) => r.code === h.code && r.version === h.version)!.content_hash]).toEqual([h.code, h.version, h.content_hash]);
      if (h.code !== 'global.core') expect([h.code, rows.filter((r) => r.code === h.code).map((r) => [r.version, r.status])]).toEqual([h.code, [[h.version, 'publie']]]);
    }
    const served = rows.find((r) => r.code === 'global.core' && r.version === '1.4.0')!;
    expect(typeof served.signature).toBe('string');
    expect(served.signature.length).toBeGreaterThan(40);
    const objects = served.content.objects as Array<{ kind: string; code: string; channel?: string; lang?: string }>;
    expect(objects.filter((o) => o.kind === 'message_template' && o.code === 'auth_password_changed').map((o) => `${o.channel}/${o.lang}`)).toEqual(['sms/fr', 'sms/en']);
    // A message template is neither a protocol, a disease, a reminder plan nor a plan: nothing to recompute (ADR-007 scope).
    expect(await sql(`SELECT 1 FROM param_publications WHERE version_id = $1 AND action LIKE 'recompute%'`, [served.id])).toEqual([]);
    // The manifest of a new account serves 1.4.0 (the phones pull it; their bundled copy is the same 1.4.0).
    const http = request(app.getHttpServer());
    const phone = '+237690004403';
    const r1 = await http.post('/v1/auth/otp/request').send({ phone }).expect(200);
    const r2 = await http.post('/v1/auth/otp/verify').send({ phone, code: r1.body.dev_code }).expect(200);
    const manifest = await http.get('/v1/params/manifest').set({ authorization: `Bearer ${r2.body.access_token}` }).expect(200);
    expect((manifest.body as Array<{ pack: string }>).find((m) => m.pack === 'global.core')).toMatchObject({ version: '1.4.0', signature: served.signature });
  });
});
