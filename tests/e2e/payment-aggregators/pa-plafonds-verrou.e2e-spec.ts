/**
 * PA-06 plafonds journaliers comptes sous verrou consultatif (ADR-017 D4, N9) : aucune course ne depasse le plafond.
 * Rend vert : B-04 (pg_advisory_xact_lock espace ADR-013, statuts initie/en_attente/a_verifier/confirme, echec dans
 * la meme transaction : error_code = limit). PRET A BRANCHER : voir harness.ts. Aucun test saute.
 *
 * Les paiements passent par le VRAI checkout, un payeur par demande : POST .../tests est limite a 5 tests/min/administrateur
 * (fragment, PaymentAggregatorTests_run) et ne peut pas servir a une charge concurrente. Le plafond est pose dans le
 * descripteur de la version de production (modes.production.limits) ; le fuseau du jour est le `day_tz` du modele
 * (aucun fuseau en dur : celui de NOKASH n'est pas celui du pays).
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import { Stack, Actor, NOKASH, TEST_DB, bootStack, closeStack, admin, payer, createNokash, goLive, routeAll, sql } from './harness';

let s: Stack;
let a: Actor;
let b: Actor;
let price: number;
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const DAY_TZ: string = (NOKASH.descriptor as any).modes.integration.limits.day_tz;
const CURRENCY = 'XAF';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const limitsOf = (daily?: number) => (d: any) => {
  if (daily === undefined) delete d.modes.production.limits;
  else d.modes.production.limits = { currency: CURRENCY, daily_payin_minor: daily, day_tz: DAY_TZ };
};

async function payers(n: number): Promise<Actor[]> {
  const out: Actor[] = [];
  for (let i = 0; i < n; i++) out.push(await payer(s));
  return out;
}
const pay = (p: Actor, i: number) =>
  s.https[i % s.https.length].post('/v1/subscriptions/checkout').set(p.h)
    .send({ id: randomUUID(), account_type: 'user', account_id: p.id, plan: 'pro', period: 'monthly', method: 'mtn_momo', phone: '+237690000002' });

/** Montant compte aujourd'hui (jour civil de DAY_TZ), statuts du plafond. */
const counted = async () =>
  Number((await sql(
    `SELECT COALESCE(sum(amount_minor),0)::int AS total FROM payments
      WHERE connector = 'nokash' AND status IN ('initie','en_attente','a_verifier','confirme')
        AND (created_at AT TIME ZONE $1)::date = (now() AT TIME ZONE $1)::date`, [DAY_TZ]))[0].total);

/** Echantillonne pg_locks (verrous consultatifs) pendant `work` : plus grand nombre observe. */
async function maxAdvisoryLocks(work: () => Promise<unknown>): Promise<number> {
  const c = new Client({ connectionString: TEST_DB });
  await c.connect();
  let stop = false;
  let max = 0;
  const poll = (async () => {
    while (!stop) {
      const n = Number((await c.query(`SELECT count(*)::int AS n FROM pg_locks WHERE locktype = 'advisory' AND pid <> pg_backend_pid()`)).rows[0].n);
      if (n > max) max = n;
    }
  })();
  try {
    await work();
  } finally {
    stop = true;
    await poll;
    await c.end();
  }
  return max;
}

beforeAll(async () => {
  s = await bootStack(2); // deux instances : le verrou doit tenir entre processus (base partagee)
  a = await admin(s);
  b = await admin(s);
  await createNokash(s, a);
  await goLive(s, a, b, 'production', limitsOf(undefined));
  await routeAll(s, a);
  // Prix reel de la formule Pro : lu sur un premier paiement, puis libere (echoue) pour ne pas compter.
  const p0 = await payer(s);
  const r0 = await pay(p0, 0);
  expect(r0.status).toBe(201);
  price = Number((await sql(`SELECT amount_minor::int AS a FROM payments WHERE id = $1`, [r0.body.payment_id]))[0].a);
  await sql(`UPDATE payments SET status = 'echoue' WHERE id = $1`, [r0.body.payment_id]);
}, 180000);
afterAll(() => closeStack(s));

describe('PA-06 : plafond journalier sous verrou consultatif (4 formules par jour)', () => {
  let refusedPayers: Actor[] = [];

  it('40 payeurs en parallele sur 2 instances, plafond = 4 x le prix : exactement 4 acceptes, 36 PAY-LIMIT, total <= plafond', async () => {
    await goLive(s, a, b, 'production', limitsOf(4 * price));
    const ps = await payers(40);
    const results = await Promise.all(ps.map((p, i) => pay(p, i)));
    const ok = results.filter((r) => r.status === 201);
    const limited = results.filter((r) => r.status === 422 && r.body.error?.details?.rule === 'PAY-LIMIT');
    expect(ok).toHaveLength(4);
    expect(limited).toHaveLength(36); // aucune autre issue (pas de 500, pas de PAY-RETRY)
    expect(await counted()).toBe(4 * price);
    refusedPayers = ps.filter((_, i) => results[i].status === 422);
  });

  it('un refus par le plafond ne laisse jamais un paiement initie : chaque paiement des payeurs refuses est `echoue` avec error_code = limit', async () => {
    expect(refusedPayers).toHaveLength(36);
    const rows = await sql(`SELECT payer_id, status, error_code FROM payments WHERE payer_id = ANY($1::uuid[])`, [refusedPayers.map((p) => p.id)]);
    expect(rows).toHaveLength(36);
    for (const r of rows) expect(r).toMatchObject({ status: 'echoue', error_code: 'limit' });
    expect(s.sim.calls.filter((c) => c.path.includes('payin'))).toHaveLength(5); // 1 (prix) + 4 acceptes : aucun appel pour un refus
  });

  it('un paiement echoue libere sa part du plafond, un paiement en cours la garde', async () => {
    expect(await counted()).toBe(4 * price);
    const row = (await sql(`SELECT id FROM payments WHERE connector = 'nokash' AND status = 'en_attente' ORDER BY created_at LIMIT 1`))[0];
    await sql(`UPDATE payments SET status = 'echoue' WHERE id = $1`, [row.id]);
    expect(await counted()).toBe(3 * price);
    const [p, q] = await payers(2);
    expect((await pay(p, 0)).status).toBe(201);
    expect((await pay(q, 1)).status).toBe(422);
  });

  it('frontiere du jour : au minuit du day_tz du modele, minuit moins 1 s ne compte pas, minuit pile compte', async () => {
    const off = (await sql(`SELECT utc_offset::text AS o FROM pg_timezone_names WHERE name = $1`, [DAY_TZ]))[0];
    expect(off).toBeDefined();
    expect(off.o).not.toBe('00:00:00'); // sinon la frontiere se confondrait avec minuit UTC et ne prouverait rien
    const ids = (await sql(`SELECT id FROM payments WHERE connector = 'nokash' AND status = 'en_attente' ORDER BY created_at`)).map((r) => r.id);
    expect(ids).toHaveLength(4);
    const midnight = `(date_trunc('day', now() AT TIME ZONE $2) AT TIME ZONE $2)`;
    await sql(`UPDATE payments SET created_at = ${midnight} - interval '1 second' WHERE id = $1`, [ids[0], DAY_TZ]);
    await sql(`UPDATE payments SET created_at = ${midnight} WHERE id = $1`, [ids[1], DAY_TZ]);
    expect(await counted()).toBe(3 * price); // la veille locale sort, minuit pile reste
    const [p, q] = await payers(2);
    expect((await pay(p, 0)).status).toBe(201);
    expect((await pay(q, 1)).status).toBe(422);
  });

  it('avec limite : des verrous consultatifs sont bien pris (controle de la sonde)', async () => {
    const ps = await payers(20);
    const max = await maxAdvisoryLocks(() => Promise.all(ps.map((p, i) => pay(p, i))));
    expect(max).toBeGreaterThan(0);
  });

  it('sans limite (version de production sans `limits`) : aucun verrou consultatif n\'est pris, aucun PAY-LIMIT, tous acceptes', async () => {
    await goLive(s, a, b, 'production', limitsOf(undefined));
    const ps = await payers(20);
    let results: Array<{ status: number }> = [];
    const max = await maxAdvisoryLocks(async () => { results = await Promise.all(ps.map((p, i) => pay(p, i))); });
    expect(max).toBe(0);
    expect(results.every((r) => r.status === 201)).toBe(true);
  });
});
