/**
 * BE-14 (inscription-essai 0.5.0 : PurgeNoticeView, x-purge-notice-source) sur une pile reelle : GET /v1/me rend `purge_notice`.
 *  - item ouvert d'une passe en preavis -> champ rendu (run_id, delete_not_before au fuseau du pays), valide contre le fragment ;
 *  - essai demarre pendant le preavis (POST /v1/me/trial, critere X-ACTIVE-DURING-NOTICE de DI-02) -> null ;
 *  - passe close (termine) ou item exclu -> null ; aucun item -> null ; plusieurs passes -> la plus recente ;
 *  - cout de la lecture : plan sur account_purge_items_user_idx (aucun index nouveau), p95 de la requete seule, et ecart de p95 de GET /v1/me
 *    avec et sans preavis (machine partagee par une douzaine d'agents : l'absolu n'est pas l'objectif de production, l'ecart l'est).
 * Les comptes sont connectes par code (numero prouve) : leur preuve est datee AVANT l'avis, sinon le critere X-ACTIVE-DURING-NOTICE (numero prouve
 * pour la premiere fois pendant le preavis) les rendrait actifs, a raison.
 */
import { randomUUID } from 'crypto';
import { reloadConfig } from '../src/config';
import { PURGE_CRITERIA } from '../src/database/purge';
import { OPEN_PURGE_ITEM_SQL } from '../src/users/users.service';
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const fragment = makeChecker(loadFragment('inscription-essai.openapi.json'));
const PEPPER = Buffer.alloc(40, 17).toString('base64');
let s: SecStack;
let n = 0;
const phone = () => `+23769195${String(++n).padStart(4, '0')}`;

beforeAll(async () => {
  process.env.TRIAL_HASH_PEPPER = PEPPER;
  s = await bootSecStack({}, { loginWithoutTrial: true });
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_HASH_PEPPER;
  reloadConfig();
  await s?.close();
});

const run = async (status: string, createdAgo = '1 day'): Promise<string> => {
  const id = randomUUID();
  await s.db.query(`INSERT INTO account_purge_runs (id, status, criteria_version, created_at) VALUES ($1, $2, '1.3.0', now() - $3::interval)`, [id, status, createdAgo]);
  return id;
};
const item = (runId: string, w: Who, o: { status?: string; reason?: string | null; sentAgo?: string | null } = {}) =>
  s.db.query(
    `INSERT INTO account_purge_items (run_id, user_id, status, reason, notice_sent_at) VALUES ($1, $2, $3, $4, CASE WHEN $5::interval IS NULL THEN NULL ELSE now() - $5::interval END)`,
    [runId, w.id, o.status ?? 'a_traiter', o.reason ?? null, o.sentAgo === undefined ? '2 days' : o.sentAgo],
  );
/** A Decouverte account whose number was proven long before any notice (the first proof is not an activity of the notice). */
const account = async (): Promise<Who> => {
  const w = await s.login(phone());
  await s.db.query(`UPDATE users SET phone_verified_at = now() - interval '90 days', created_at = now() - interval '120 days' WHERE id = $1`, [w.id]);
  return w;
};
const me = async (w: Who) => {
  const r = await s.http.get('/v1/me').set(as(w)).expect(200);
  return r.body as { purge_notice: unknown };
};
/** Local day in Africa/Douala (CM accounts) of now + d days. */
const localDay = (offsetMs: number, d: number) =>
  new Date(new Date(Date.now() - offsetMs).toLocaleString('en-US', { timeZone: 'Africa/Douala' }).replace(/,.*/, '') + ' 12:00 UTC').getTime() + d * 86_400_000;
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);

describe('GET /v1/me : purge_notice', () => {
  it('aucun item : null (champ present)', async () => {
    const w = await account();
    const body = await me(w);
    expect(body).toHaveProperty('purge_notice', null);
  });

  it('item ouvert d une passe en preavis : run_id et delete_not_before = jour local de l envoi + notice.days_before ; conforme au fragment', async () => {
    const w = await account();
    const r = await run('preavis');
    await item(r, w, { sentAgo: '2 days' });
    const body = await me(w);
    expect(body.purge_notice).toEqual({ run_id: r, delete_not_before: ymd(localDay(2 * 86_400_000, PURGE_CRITERIA.noticeDaysBefore)) });
    expect(fragment.errors(body.purge_notice, 'PurgeNoticeView')).toEqual([]);
  });

  it('avis pas encore envoye (notice_sent_at nul) : maintenant + notice.days_before', async () => {
    const w = await account();
    const r = await run('attente');
    await item(r, w, { sentAgo: null, status: 'reporte' });
    expect((await me(w)).purge_notice).toEqual({ run_id: r, delete_not_before: ymd(localDay(0, PURGE_CRITERIA.noticeDaysBefore)) });
  });

  it('essai demarre pendant le preavis (POST /v1/me/trial) : null a la lecture suivante', async () => {
    const w = await account();
    const r = await run('preavis');
    await item(r, w, { sentAgo: '1 hour' });
    expect((await me(w)).purge_notice).toMatchObject({ run_id: r });
    await s.http.post('/v1/me/trial').set(as(w)).expect(201);
    expect((await me(w)).purge_notice).toBeNull();
  });

  it.each([
    ['passe close (termine)', 'termine', 'a_traiter', null],
    ['passe interrompue', 'interrompu', 'a_traiter', null],
    ['passe dry_run', 'dry_run', 'a_traiter', null],
    ['item exclu (actif pendant le preavis)', 'preavis', 'exclu', 'actif_pendant_preavis'],
    ['item efface', 'execution', 'efface', null],
  ])('%s : null', async (_label, runStatus, itemStatus, reason) => {
    const w = await account();
    await item(await run(runStatus), w, { status: itemStatus, reason });
    expect((await me(w)).purge_notice).toBeNull();
  });

  it('plusieurs passes ouvertes : celle de la passe la plus recente', async () => {
    const w = await account();
    const old = await run('attente', '40 days');
    const recent = await run('preavis', '1 day');
    await item(old, w);
    await item(recent, w);
    expect((await me(w)).purge_notice).toMatchObject({ run_id: recent });
  });

  it('autorisation : sans jeton -> 401', async () => {
    await s.http.get('/v1/me').expect(401);
  });

  it('cout : la requete lit account_purge_items_user_idx, s execute en moins de 5 ms, coute autant qu une lecture par cle ; GET /v1/me avec preavis au plus 25 % + 25 ms au-dessus de sans', async () => {
    const without = await account();
    const withNotice = await account();
    await item(await run('preavis'), withNotice);

    await s.db.query('BEGIN');
    let plan: string;
    try {
      await s.db.query('SET LOCAL enable_seqscan = off');
      plan = (await s.db.query(`EXPLAIN ${OPEN_PURGE_ITEM_SQL}`, [withNotice.id])).rows.map((x: { 'QUERY PLAN': string }) => x['QUERY PLAN']).join('\n');
    } finally {
      await s.db.query('ROLLBACK');
    }
    expect(plan).toMatch(/account_purge_items_user_idx/);

    const p95 = async (fn: () => Promise<unknown>) => {
      const times: number[] = [];
      for (let i = 0; i < 50; i++) {
        const t0 = process.hrtime.bigint();
        await fn();
        times.push(Number(process.hrtime.bigint() - t0) / 1e6);
      }
      return times.sort((a, b) => a - b)[Math.ceil(times.length * 0.95) - 1];
    };
    // Server-side execution time of the read (the client round trip of ANY parameterised query carries ~40 ms on a Windows test host: delayed ACK
    // of the extended protocol; it is measured against a primary-key read below, not against an absolute).
    const analyze = (await s.db.query(`EXPLAIN (ANALYZE) ${OPEN_PURGE_ITEM_SQL}`, [withNotice.id])).rows.map((x: { 'QUERY PLAN': string }) => x['QUERY PLAN']).join('\n');
    const executionMs = Number(/Execution Time: ([\d.]+) ms/.exec(analyze)?.[1]);
    const query = await p95(() => s.db.query(OPEN_PURGE_ITEM_SQL, [withNotice.id]));
    const pkRead = await p95(() => s.db.query(`SELECT id, phone, country FROM users WHERE id = $1`, [withNotice.id]));
    const a = await p95(() => s.http.get('/v1/me').set(as(without)).expect(200));
    const b = await p95(() => s.http.get('/v1/me').set(as(withNotice)).expect(200));
    // eslint-disable-next-line no-console
    console.log(
      `purge_notice : execution serveur ${executionMs} ms, p95 client ${query.toFixed(1)} ms (lecture par cle primaire ${pkRead.toFixed(1)} ms) ; ` +
        `p95 GET /v1/me sans preavis ${a.toFixed(1)} ms, avec preavis ${b.toFixed(1)} ms`,
    );
    expect(executionMs).toBeLessThan(5);
    expect(query).toBeLessThan(pkRead + 10);
    expect(b).toBeLessThan(a * 1.25 + 25);
  });
});
