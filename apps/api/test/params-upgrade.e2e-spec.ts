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
    process.env.PACKS_DIR = SOURCE_PACKS;
    reloadConfig();
    expect(await params().ensureSourcePacks()).toBe(1);
    expect(await sql(`SELECT 1 FROM param_publications WHERE action LIKE 'recompute%'`)).toEqual([]);
    expect(await params().runPendingRecomputes()).toBe(0);
    expect(recompute).not.toHaveBeenCalled();
    recompute.mockRestore();
  });
});

/** Packs dir = repository sources with [file] (default pays.CM) replaced by [transform] of its source. */
function sourcesWith(transform: (doc: any) => any, file = 'pays.CM.json'): string {
  const dir = mkdtempSync(join(tmpdir(), 'rf-packs-next-'));
  for (const f of readdirSync(SOURCE_PACKS).filter((n) => n.endsWith('.json'))) copyFileSync(join(SOURCE_PACKS, f), join(dir, f));
  writeFileSync(join(dir, file), JSON.stringify(transform(JSON.parse(readFileSync(join(SOURCE_PACKS, file), 'utf8')))));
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
    app = await start(SOURCE_PACKS);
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
    await sql(`INSERT INTO param_publications (version_id, action, reason, at) VALUES ($1, 'recompute_pending', 'pas du json', now() - interval '1 second')`, [g.id]);
    await sql(`INSERT INTO param_publications (version_id, action, reason) VALUES ($1, 'recompute_pending', '["volaille_ponte_cm"]')`, [v.id]);
    expect(await params().runPendingRecomputes()).toBe(1);
    const rows = await sql(`SELECT v.content->>'pack' AS pack, pub.action FROM param_publications pub JOIN param_pack_versions v ON v.id = pub.version_id
      WHERE pub.action IN ('recompute_failed', 'recompute_done') ORDER BY pub.at DESC LIMIT 2`);
    expect(rows).toEqual([{ pack: 'pays.CM', action: 'recompute_done' }, { pack: 'global.core', action: 'recompute_failed' }]);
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
    app = await start(SOURCE_PACKS);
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
