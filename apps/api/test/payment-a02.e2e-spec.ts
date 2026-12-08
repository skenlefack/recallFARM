/**
 * EF-ABO-01, ADR-017 A-02 (contrat 0.6.2, BE-A02-1 a 14), de bout en bout sur l'API reelle :
 * routage (file_routing, countries, avertissements structures, couverture sans route masquee, journal), liste des connecteurs du fichier, masquage
 * a la creation (PAY-AGG-CODE), notifications des administrateurs (migration 022, metrique), remboursement manuel (PAY-REFUND-REF-USED, effet sur
 * l'abonnement), capacites du client (CORS). Les reponses reelles sont aussi ecrites dans RF_CONTRACT_CAPTURE (si defini) pour etre validees contre
 * les schemas du fragment par test/contract-fragment.check.mjs (BE-A02-10).
 */
import { randomUUID } from 'crypto';
import { ContractCapture } from './contract-capture';
import { API, as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const FILE_CONFIG = {
  connectors: {
    filecon: {
      base_url: 'http://127.0.0.1:9',
      inbound_auth: { type: 'header', name: 'x-callback-token', value: 'cb-secret' },
      payment: { initiate: { url: '/pay', body: { reference: '{{reference}}' }, result: { ref: 'ref' } }, webhook: { payment_id: 'reference', status: 'status', status_map: { OK: 'confirme' } } },
    },
  },
  routing: { payment: { orange_money: 'filecon' } },
};
const R = '/v1/admin/payment-routing';
const N = '/v1/admin/notifications';

let s: SecStack;
let A: Who;
let B: Who;
let OPS: Who;
let FARMER: Who;
const capture = new ContractCapture('payment-a02');
const keep = <T extends { status: number; body: unknown }>(method: string, path: string, r: T): T => capture.keep(method, path, r);
const get = async (path: string, who: Who) => keep('get', path, await s.http.get(path).set(as(who)));
const generation = async () => (await s.http.get(R).set(as(A)).expect(200)).body.generation as number;
const put = async (who: Who, routes: object[], extra: Record<string, unknown> = {}) =>
  keep('put', R, await s.http.put(R).set(as(who)).send({ expected_generation: await generation(), routes, reason: 'test de routage', ...extra }));
/** Every active user (neither suspended nor closed) with a platform role except the author (the seed brings its own administrator): the recipients of a change. */
const others = async (author: Who) =>
  (await s.db.query(
    `SELECT id FROM users WHERE deleted_at IS NULL AND account_status NOT IN ('suspendu', 'cloture') AND platform_roles && ARRAY['platform_admin', 'ops']::text[] AND id <> $1 ORDER BY id`,
    [author.id],
  )).rows.map((r: { id: string }) => r.id);
/** m-2: a suspended administrator and a closed ops account receive nothing. */
const inactive: string[] = [];
const metric = async (name: string, labels: string) => {
  const text = (await s.http.get('/v1/metrics')).text;
  const m = new RegExp(`^${name}\\{${labels}\\} (\\d+)`, 'm').exec(text);
  return m ? Number(m[1]) : null;
};

beforeAll(async () => {
  s = await bootSecStack({ PAYMENT_PROVIDER: 'connector', PROVIDERS_CONFIG: JSON.stringify(FILE_CONFIG), CORS_ORIGINS: 'https://admin.example', DEFAULT_COUNTRY: 'CM', PAYMENT_RECENT_GUARD_MIN: '0' });
  A = await s.login('+237690081001', ['platform_admin']);
  B = await s.login('+237690081002', ['platform_admin']);
  OPS = await s.login('+237690081003', ['ops']);
  FARMER = await s.login('+237690081004');
  for (const [phone, role, status] of [['+237690081005', 'platform_admin', 'suspendu'], ['+237690081006', 'ops', 'cloture']] as const) {
    const w = await s.login(phone, [role]);
    await s.db.query(`UPDATE users SET account_status = $2 WHERE id = $1`, [w.id, status]);
    inactive.push(w.id);
  }
}, 180_000);

afterAll(async () => {
  capture.flush();
  await s?.close();
});

describe('BE-A02-1: the routing view', () => {
  it('source fichier: file_routing (country null), the countries of the packs with their labels, structured warnings, always rendered', async () => {
    const r = await get(R, OPS);
    expect(r.status).toBe(200);
    expect(r.body).toMatchObject({ source: 'fichier', routes: [], halted: null, file_routing: [{ country: null, method: 'orange_money', connector: 'filecon', shadowed: false }] });
    const cm = r.body.countries.find((c: { country: string }) => c.country === 'CM');
    expect(cm.pack_version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(cm.methods).toEqual(expect.arrayContaining([{ code: 'orange_money', label: 'Orange Money' }, { code: 'carte', label: 'Carte bancaire' }]));
    const codes = r.body.warnings.map((w: { code: string; method: string }) => `${w.code}:${w.method}`);
    expect(codes).toEqual(expect.arrayContaining(['moyen_non_couvert:mtn_momo', 'moyen_non_couvert:carte']));
    expect(codes).not.toContain('aucune_route:null');
    expect(r.body.warnings.every((w: { message: string }) => typeof w.message === 'string' && w.message.length > 0)).toBe(true);
  });
});

describe('BE-A02-5, BE-A02-6: the list shows the file connectors; creating a code of the file asks to mask it', () => {
  it('a row source fichier for the connector that no database code masks (read-only: 404 on its sheet and journal)', async () => {
    const r = await get(API, OPS);
    const row = r.body.data.find((x: { code: string }) => x.code === 'filecon');
    expect(row).toMatchObject({ source: 'fichier', state: 'actif', mode: null, active_version: null, pending_version: null, methods: ['orange_money'], routed_for: ['*:orange_money'], is_default: true, unavailable: null });
    expect(row.masks_file_connector).toBeUndefined();
    await s.http.get(`${API}/filecon`).set(as(OPS)).expect(404);
    await s.http.get(`${API}/filecon/journal`).set(as(OPS)).expect(404);
    await s.http.post(`${API}/filecon/suspend`).set(as(A)).send({ reason: 'test' }).expect(404);
  });

  it('PAY-AGG-CODE: reason fichier without the flag; created with mask_file_connector the file connector is masked at once, the list and the routing say so; reason base for a taken code', async () => {
    const body = { id: randomUUID(), code: 'filecon', label: 'NOKASH', source: 'vide' };
    const refused = keep('post', API, await s.http.post(API).set(as(A)).send(body));
    expect(refused.status).toBe(409);
    expect(refused.body.error.details).toEqual({ rule: 'PAY-AGG-CODE', reason: 'fichier' });
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payment_aggregators WHERE code = 'filecon'`)).rows[0].n).toBe(0);
    const created = keep('post', API, await s.http.post(API).set(as(A)).send({ ...body, mask_file_connector: true }));
    expect(created.status).toBe(201);
    expect(created.body.masks_file_connector).toBe(true);
    const audit = (await s.db.query(`SELECT diff FROM audit_log WHERE entity = 'payment_aggregator' AND action = 'creation'`)).rows[0].diff;
    expect(audit).toMatchObject({ code: 'filecon', masks_file_connector: true });
    const list = (await get(API, OPS)).body.data;
    expect(list.filter((x: { code: string }) => x.code === 'filecon')).toEqual([expect.objectContaining({ source: 'admin', masks_file_connector: true })]);
    const taken = keep('post', API, await s.http.post(API).set(as(A)).send({ id: randomUUID(), code: 'filecon', label: 'Autre', source: 'vide', mask_file_connector: true }));
    expect(taken.status).toBe(409);
    expect(taken.body.error.details).toEqual({ rule: 'PAY-AGG-CODE', reason: 'base' });
    // the routing: the file route is masked (shadowed), nothing routes any more, the table is to be written
    const v = (await get(R, OPS)).body;
    expect(v.file_routing).toEqual([expect.objectContaining({ method: 'orange_money', connector: 'filecon', shadowed: true })]);
    expect(v.warnings.map((w: { code: string }) => w.code)).toEqual(expect.arrayContaining(['aucune_route', 'route_fichier_masquee']));
    expect(v.warnings.find((w: { code: string }) => w.code === 'route_fichier_masquee')).toMatchObject({ method: 'orange_money', aggregator: 'filecon' });
  });
});

describe('BE-A02-2, BE-A02-4: coverage without masked routes, accept_uncovered, journal', () => {
  it('accept_uncovered is validated (PAYS:moyen, no duplicate); a masked file route is no coverage to keep, so the first table is written; the journal lists it', async () => {
    const route = [{ method: 'orange_money', aggregator: 'filecon', priority: 1 }];
    for (const bad of [['*:orange_money'], ['CM:orange_money', 'CM:orange_money'], ['cm:x']]) {
      expect((await put(A, route, { accept_uncovered: bad })).status).toBe(422);
    }
    const ok = await put(A, route);
    expect(ok.status).toBe(200);
    expect(ok.body.source).toBe('base');
    expect(ok.body.routes).toEqual([expect.objectContaining({ method: 'orange_money', aggregator: 'filecon' })]);
    const stale = keep('put', R, await s.http.put(R).set(as(A)).send({ expected_generation: 0, routes: route, reason: 'perime' }));
    expect(stale.status).toBe(409);
    expect(stale.body.error.details).toMatchObject({ rule: 'PAY-ROUTE-STALE', generation: expect.any(Number) });
    // a route to an aggregator that serves nothing yet (a draft): warned, not refused
    expect(ok.body.warnings).toEqual(expect.arrayContaining([expect.objectContaining({ code: 'agregateur_inutilisable', country: null, method: 'orange_money', aggregator: 'filecon' })]));
    const j = await get(`${R}/journal`, OPS);
    expect(j.status).toBe(200);
    expect(j.body.data[0]).toMatchObject({ action: 'routage_remplace', actor_id: A.id, reason: 'test de routage' });
    expect(j.body.next_cursor).toBeNull();
    const page = await get(`${R}/journal?limit=1`, OPS);
    expect(page.body.data).toHaveLength(1);
    await s.http.get(`${R}/journal?cursor=n-importe-quoi`).set(as(OPS)).expect(422);
    await s.http.get(`${R}/journal`).set(as(FARMER)).expect(403);
    await s.http.get(`${R}/journal`).expect(401);
  });
});

describe('BE-A02-11: notifications of the administrators', () => {
  it('a routing change is told to the OTHER platform_admin and ops, not to its author; the counter moves after the commit', async () => {
    const rows = (await s.db.query(`SELECT recipient_id, action, entity, entity_id, actor_id, reason FROM admin_notifications ORDER BY recipient_id`)).rows;
    expect(rows.map((r: { recipient_id: string }) => r.recipient_id).sort()).toEqual(await others(A));
    expect(rows.map((r: { recipient_id: string }) => r.recipient_id)).toEqual(expect.arrayContaining([B.id, OPS.id]));
    expect(rows.map((r: { recipient_id: string }) => r.recipient_id)).not.toEqual(expect.arrayContaining([inactive[0]]));
    expect(rows.map((r: { recipient_id: string }) => r.recipient_id)).not.toEqual(expect.arrayContaining([inactive[1]]));
    expect(rows[0]).toMatchObject({ action: 'routage_remplace', entity: 'payment_routing', entity_id: null, actor_id: A.id, reason: 'test de routage' });
    expect(await metric('rf_payment_admin_changes_total', 'action="routage_remplace"')).toBe(1);
    // m-3: the same table again is a no-op: 200, the generation stays, nobody notified, nothing counted, nothing journaled
    const g = await generation();
    const same = await put(A, [{ method: 'orange_money', aggregator: 'filecon', priority: 1 }], { reason: 'meme table' });
    expect(same.status).toBe(200);
    expect(same.body.generation).toBe(g);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM admin_notifications`)).rows[0].n).toBe(rows.length);
    expect(await metric('rf_payment_admin_changes_total', 'action="routage_remplace"')).toBe(1);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'payment_routing' AND action = 'routage_remplace'`)).rows[0].n).toBe(1);
    // a setting sent as null keeps its value (COALESCE): still the same table, still a no-op
    const nulled = await put(A, [{ method: 'orange_money', aggregator: 'filecon', priority: 1 }], { reason: 'meme table', settings: { breaker_open_s: null } });
    expect(nulled.status).toBe(200);
    expect(nulled.body.generation).toBe(g);
    expect(await metric('rf_payment_admin_changes_total', 'action="routage_remplace"')).toBe(1);
  });

  it('GET lists the caller\'s own, newest first, with the unread count, never cached; ops reads too; a farmer 403', async () => {
    const mine = await get(N, B);
    expect(mine.status).toBe(200);
    expect(mine.headers['cache-control']).toBe('no-store');
    expect(mine.body.unread_count).toBe(1);
    expect(mine.body.data).toEqual([expect.objectContaining({ action: 'routage_remplace', entity: 'payment_routing', aggregator: null, version: null, actor_id: A.id, read_at: null })]);
    expect((await get(N, A)).body).toMatchObject({ data: [], unread_count: 0 });
    expect((await get(`${N}?limit=1&unread_only=true`, OPS)).body.data).toHaveLength(1);
    await s.http.get(N).set(as(FARMER)).expect(403);
    await s.http.get(N).expect(401);
    keep('get', N, await s.http.get(`${N}?cursor=zzz`).set(as(B)).expect(422));
  });

  it('halt notifies, a second halt (no-op) does not; resume notifies; suspension and activation are told with the aggregator and the version', async () => {
    await s.http.post(`${R}/halt`).set(as(A)).send({ reason: 'incident' }).expect(200);
    await s.http.post(`${R}/halt`).set(as(A)).send({ reason: 'encore' }).expect(200);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM admin_notifications WHERE action = 'arret_global'`)).rows[0].n).toBe((await others(A)).length);
    await s.http.post(`${R}/resume`).set(as(A)).send({ reason: 'fin' }).expect(200);
    await s.http.post(`${R}/resume`).set(as(A)).send({ reason: 'rien' }).expect(200);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM admin_notifications WHERE action = 'reprise_globale'`)).rows[0].n).toBe((await others(A)).length);
    expect(await metric('rf_payment_admin_changes_total', 'action="arret_global"')).toBe(1);
    // the aggregator cycle up to suspension: a quick route through the lifecycle of `filecon` (database)
    const d = {
      base_url: 'https://agg.example/api', auth: { type: 'none' },
      inbound_auth: { type: 'hmac_fields', algo: 'sha256', secret: '${secret:hook_key}', encoding: 'hex', header: 'x-sig', separator: ':', missing: 'null', variants: [{ name: 'tous', fields: ['id', 'amount', 'status'], methods: ['orange_money'] }] },
      payment: {
        methods: { orange_money: {} },
        initiate: { method: 'POST', url: '/pay', format: 'json', headers: { 'x-key': '${secret:api_key}' }, body: { amount: '{{amount}}', ref: '{{reference}}' }, result: { ref: 'data.id' }, outcome: { path: 'status', rules: [{ match: { equals: 'OK' }, class: 'accepte' }], default: 'inconnu' } },
        webhook: { ref: 'id', status: 'status', status_map: { SUCCESS: 'confirme', FAILED: 'echoue' }, amount_minor: 'amount', keep_fields: ['id', 'status', 'amount'] },
        probe: { method: 'GET', url: '/probe', headers: { 'x-key': '${secret:api_key}' }, outcome: { path: 'status', rules: [{ match: { equals: 'OK' }, class: 'accepte' }], default: 'inconnu' } },
      },
    };
    await s.http.post(API).set(as(A)).send({ id: randomUUID(), code: 'nok', label: 'Nok', source: 'modele', template_code: 'demo' }).expect(201);
    await s.http.put(`${API}/nok/versions/1`).set(as(A)).send({ descriptor: d, mode: 'integration' }).expect(200);
    for (const name of ['api_key', 'hook_key']) await s.http.put(`${API}/nok/secrets/${name}`).set(as(A)).send({ version: 1, value: `valeur-fictive-${name}-0123456789` }).expect(204);
    // the connexion test needs an aggregator to answer: the replaced fetch of the registry (nothing leaves the process)
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const registry = s.app.get(require('../src/billing/aggregators/aggregator.registry').PaymentRegistry) as { useFetch(f: unknown): void };
    registry.useFetch(async () => new Response(JSON.stringify({ status: 'OK' }), { status: 200 }));
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { AggregatorService } = require('../src/billing/aggregators/aggregator.service');
    const svc = s.app.get(AggregatorService) as { validator: { isComplete?: boolean; validate: (d: unknown, c: unknown) => unknown } };
    const bound = svc.validator;
    svc.validator = { isComplete: true, validate: (x, c) => bound.validate(x, c) };
    try {
      const test = keep('post', `${API}/nok/tests`, await s.http.post(`${API}/nok/tests`).set(as(A)).send({ id: randomUUID(), kind: 'connexion', version: 1 }));
      expect(test.status).toBe(200);
      await s.http.post(`${API}/nok/versions/1/submit`).set(as(A)).expect(200);
      await s.http.post(`${API}/nok/versions/1/approve`).set(as(B)).send({}).expect(200);
      await s.db.query(`DELETE FROM admin_notifications`);
      await s.http.post(`${API}/nok/versions/1/activate`).set(as(B)).send({ reason: 'mise en service' }).expect(200);
      const told = (await s.db.query(`SELECT recipient_id, action, entity, aggregator_code, version, reason FROM admin_notifications`)).rows;
      expect(told.map((r: { recipient_id: string }) => r.recipient_id).sort()).toEqual(await others(B));
      expect(told[0]).toMatchObject({ action: 'activation', entity: 'payment_aggregator', aggregator_code: 'nok', version: 1, reason: 'mise en service' });
      await s.http.post(`${API}/nok/suspend`).set(as(A)).send({ reason: 'arret d urgence' }).expect(200);
      await s.http.post(`${API}/nok/suspend`).set(as(A)).send({ reason: 'deja' }).expect(200);
      expect((await s.db.query(`SELECT count(*)::int AS n FROM admin_notifications WHERE action = 'suspension'`)).rows[0].n).toBe((await others(A)).length);
      expect(await metric('rf_payment_admin_changes_total', 'action="suspension"')).toBe(1); // m-3: the second suspension (no-op) is not counted
      await s.http.post(`${API}/nok/resume`).set(as(A)).send({ reason: 'reprise' }).expect(200);
      expect((await s.db.query(`SELECT count(*)::int AS n FROM admin_notifications WHERE action = 'reprise'`)).rows[0].n).toBe((await others(A)).length);
      const tests = await get(`${API}/nok/tests`, OPS);
      expect(tests.status).toBe(200);
      expect(tests.body.data).toEqual([expect.objectContaining({ kind: 'connexion', version: 1, passed: true })]);
      const journal = await get(`${API}/nok/journal`, OPS);
      expect(journal.body.data.map((e: { action: string }) => e.action)).toEqual(expect.arrayContaining(['test', 'activation', 'suspension', 'reprise']));
      expect(journal.body.data.find((e: { action: string }) => e.action === 'test')).toMatchObject({ diff: { kind: 'connexion', version: 1, passed: true } });
    } finally {
      svc.validator = bound;
    }
  });

  it('read: ids (the caller\'s own only, others ignored without a word) or all, idempotent, the count of unread left; ids and all together: 422', async () => {
    const mine = (await get(N, B)).body.data as Array<{ id: string }>;
    const others = (await get(N, OPS)).body.data as Array<{ id: string }>;
    expect(mine.length).toBeGreaterThan(0);
    const r = keep('post', `${N}/read`, await s.http.post(`${N}/read`).set(as(B)).send({ ids: [others[0].id, randomUUID()] }).expect(200));
    expect(r.body.unread_count).toBe(mine.length); // an id of another recipient, or unknown: ignored
    expect((await get(N, OPS)).body.data.find((x: { id: string }) => x.id === others[0].id).read_at).toBeNull();
    const one = await s.http.post(`${N}/read`).set(as(B)).send({ ids: [mine[0].id] }).expect(200);
    expect(one.body.unread_count).toBe(mine.length - 1);
    expect((await s.http.post(`${N}/read`).set(as(B)).send({ ids: [mine[0].id] }).expect(200)).body.unread_count).toBe(mine.length - 1);
    expect((await s.http.post(`${N}/read`).set(as(B)).send({ all: true }).expect(200)).body.unread_count).toBe(0);
    expect((await get(`${N}?unread_only=true`, B)).body.data).toEqual([]);
    keep('post', `${N}/read`, await s.http.post(`${N}/read`).set(as(B)).send({ ids: [mine[0].id], all: true }).expect(422));
    await s.http.post(`${N}/read`).set(as(B)).send({}).expect(422);
    await s.http.post(`${N}/read`).set(as(B)).send({ ids: [] }).expect(422);
    await s.http.post(`${N}/read`).set(as(FARMER)).send({ all: true }).expect(403);
  });

  it('the purge removes what is older than 90 days, read or not, and keeps the rest', async () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { AdminNotificationsService } = require('../src/billing/aggregators/admin-notifications.service');
    const svc = s.app.get(AdminNotificationsService) as { purge(): Promise<number> };
    await s.db.query(`DELETE FROM admin_notifications`);
    for (const [days, read] of [[91, false], [120, true], [89, false]] as const) {
      await s.db.query(
        `INSERT INTO admin_notifications (recipient_id, action, entity, created_at, read_at) VALUES ($1, 'arret_global', 'payment_routing', now() - make_interval(days => $2), $3)`,
        [B.id, days, read ? new Date() : null],
      );
    }
    expect(await svc.purge()).toBe(2);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM admin_notifications`)).rows[0].n).toBe(1);
  });
});

describe('BE-A02-7, BE-A02-12, BE-A02-14: manual refund', () => {
  const payer = async (n: number) => s.login(`+2376900820${String(n).padStart(2, '0')}`);
  // The business date is the day in the time zone of the country (Africa/Douala), not the UTC day: the two differ around midnight.
  const day = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Douala' }).format(new Date());
  async function confirmedPayment(p: Who, over: { plan?: string; subPlan?: string; expiresInDays?: number; period?: string } = {}) {
    const id = randomUUID();
    await s.db.query(
      `INSERT INTO payments (id, payer_type, payer_id, amount_minor, currency, method, status, paid_at, purpose, plan, period, country) VALUES ($1, 'user', $2, 2500, 'XAF', 'orange_money', 'confirme', now(), 'abonnement', $3, $4, 'CM')`,
      [id, p.id, over.plan ?? 'pro', over.period ?? 'mensuel'],
    );
    await s.db.query(
      `INSERT INTO subscriptions (account_type, account_id, plan, period, status, started_at, expires_at, grace_until) VALUES ('user', $1, $2, $3, 'actif', now(), now() + make_interval(days => $4), now() + make_interval(days => $4 + 7))
       ON CONFLICT (account_type, account_id) DO UPDATE SET plan = EXCLUDED.plan, period = EXCLUDED.period, expires_at = EXCLUDED.expires_at, grace_until = EXCLUDED.grace_until, status = 'actif'`,
      [p.id, over.subPlan ?? over.plan ?? 'pro', over.period ?? 'mensuel', over.expiresInDays ?? 40],
    );
    return id;
  }
  const refund = (id: string, body: Record<string, unknown>) => s.http.post(`/v1/admin/payments/${id}/manual-refund`).set(as(A)).send({ reason: 'Rembourse dans la console', external_ref: 'NK-A02-1', refunded_on: day(), ...body });

  it('rights remain: the month is subtracted (droits_retires_jusqu_au, rights_until), GET /subscriptions/current follows; journaled droits_retires in the same transaction', async () => {
    const p = await payer(1);
    const id = await confirmedPayment(p);
    const r = keep('post', `/v1/admin/payments/${id}/manual-refund`, await refund(id, { external_ref: 'NK-A02-1' }));
    expect(r.status).toBe(200);
    expect(r.body.subscription_effect).toMatchObject({ kind: 'droits_retires_jusqu_au', plan_after: 'pro' });
    expect(r.body.subscription_effect.rights_until).toBe(r.body.subscription_effect.expires_after);
    const left = (new Date(r.body.subscription_effect.expires_after).getTime() - Date.now()) / 86400_000;
    expect(left).toBeGreaterThan(5);
    expect(left).toBeLessThan(15);
    const cur = (await s.http.get('/v1/subscriptions/current').set(as(p)).expect(200)).body;
    expect(cur.plan).toBe('pro');
    const trail = (await s.db.query(`SELECT action, diff FROM audit_log WHERE entity = 'subscription' AND entity_id = $1`, [r.body.subscription_effect.subscription_id])).rows;
    expect(trail).toEqual([expect.objectContaining({ action: 'droits_retires', diff: expect.objectContaining({ payment_id: id, period: 'mensuel', plan_after: 'pro' }) })]);
    // idempotent: the same reference again is the same answer, nothing written twice
    const again = await refund(id, { external_ref: 'NK-A02-1' }).expect(200);
    expect(again.body.subscription_effect).toEqual(r.body.subscription_effect);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM audit_log WHERE entity = 'subscription' AND entity_id = $1`, [r.body.subscription_effect.subscription_id])).rows[0].n).toBe(1);
    expect((await get(`/v1/admin/payments/${id}`, A)).body.subscription_effect).toMatchObject({ kind: 'droits_retires_jusqu_au' });
  });

  it('nothing left: the subscription ends now without grace and the account is read-only, no plan after (retour_gratuit, plan_after null; the view stays the former free one while TRIAL_ENFORCEMENT is off); annual: the year', async () => {
    const p = await payer(2);
    const id = await confirmedPayment(p, { expiresInDays: 10 });
    const r = await refund(id, { external_ref: 'NK-A02-2' }).expect(200);
    expect(r.body.subscription_effect).toMatchObject({ kind: 'retour_gratuit', rights_until: null, plan_after: null });
    const cur = (await s.http.get('/v1/subscriptions/current').set(as(p)).expect(200)).body;
    expect(cur).toMatchObject({ plan: 'decouverte', status: 'gratuit' });
    const y = await payer(3);
    const yid = await confirmedPayment(y, { period: 'annuel', expiresInDays: 400 });
    const ry = await refund(yid, { external_ref: 'NK-A02-3' }).expect(200);
    expect(ry.body.subscription_effect.kind).toBe('droits_retires_jusqu_au');
    expect((new Date(ry.body.subscription_effect.expires_before).getTime() - new Date(ry.body.subscription_effect.expires_after).getTime()) / 86400_000).toBeGreaterThanOrEqual(365);
  });

  it('keep_subscription with a reason: rights kept (droits_gardes, journaled droits_gardes); a reason without the gesture, or the gesture without a reason: 422; plan changed since: a_verifier + needs_review', async () => {
    const p = await payer(4);
    const id = await confirmedPayment(p);
    const kept = await refund(id, { external_ref: 'NK-A02-4', keep_subscription: true, keep_reason: 'Geste commercial' }).expect(200);
    expect(kept.body.subscription_effect).toMatchObject({ kind: 'droits_gardes', reason: 'Geste commercial' });
    expect(kept.body.subscription_effect.rights_until).toBe(kept.body.subscription_effect.expires_before);
    expect((await s.db.query(`SELECT diff FROM audit_log WHERE entity = 'subscription' AND action = 'droits_gardes' AND entity_id = $1`, [kept.body.subscription_effect.subscription_id])).rows[0].diff).toEqual({ payment_id: id, reason: 'Geste commercial' });
    const q = await payer(5);
    const qid = await confirmedPayment(q);
    expect((await refund(qid, { external_ref: 'NK-A02-5', keep_reason: 'sans geste' })).status).toBe(422);
    expect((await refund(qid, { external_ref: 'NK-A02-5', keep_subscription: true })).status).toBe(422);
    const c = await payer(6);
    const cid = await confirmedPayment(c, { plan: 'pro', subPlan: 'structure' });
    const v = await refund(cid, { external_ref: 'NK-A02-6' }).expect(200);
    expect(v.body.subscription_effect).toMatchObject({ kind: 'a_verifier', plan_after: 'structure' });
    expect(v.body.needs_review).toBe(true);
  });

  it('PAY-REFUND-REF-USED (details.field external_ref) for a reference already recorded for ANOTHER payment; the index answers the same under a race; EXPLAIN uses it', async () => {
    const p = await payer(7);
    const id = await confirmedPayment(p);
    const r = keep('post', `/v1/admin/payments/${id}/manual-refund`, await refund(id, { external_ref: 'NK-A02-1' }));
    expect(r.status).toBe(409);
    expect(r.body.error.details).toEqual({ rule: 'PAY-REFUND-REF-USED', field: 'external_ref' });
    await s.db.query('BEGIN');
    await s.db.query('SET LOCAL enable_seqscan = off');
    const explain = (await s.db.query(`EXPLAIN SELECT id FROM payments WHERE raw->'refund'->>'external_ref' = 'NK-A02-1' AND raw->'refund'->>'manual' = 'true'`)).rows.map((x: Record<string, string>) => Object.values(x)[0]).join('\n');
    await s.db.query('ROLLBACK');
    expect(explain).toContain('payments_manual_refund_ref_uq');
    // the index itself refuses a second manual refund with the same reference, whatever the service says
    const other = await confirmedPayment(await payer(8));
    await expect(s.db.query(`UPDATE payments SET status = 'rembourse', raw = raw || '{"refund": {"manual": true, "external_ref": "NK-A02-1"}}'::jsonb WHERE id = $1`, [other])).rejects.toThrow(/payments_manual_refund_ref_uq/);
  });

  it('the order of the checks (BE-A02-14): 404, already refunded (409 MANUAL-CONFLICT), status 422, reference used 409, date before the payment 422', async () => {
    const dated = { refunded_on: '2000-01-01' };
    await s.http.post(`/v1/admin/payments/${randomUUID()}/manual-refund`).set(as(A)).send({ reason: 'x y z', external_ref: 'NK-A02-1', ...dated }).expect(404);
    const p = await payer(9);
    const id = await confirmedPayment(p);
    const early = await refund(id, { external_ref: 'NK-A02-9', ...dated });
    expect(early.status).toBe(422); // date before the payment, nothing else wrong
    expect(early.body.error.fields.refunded_on).toBeDefined();
    const used = await refund(id, { external_ref: 'NK-A02-1', ...dated });
    expect(used.body.error.details.rule).toBe('PAY-REFUND-REF-USED'); // before the date
    await refund(id, { external_ref: 'NK-A02-9' }).expect(200);
    const conflict = await refund(id, { external_ref: 'NK-A02-1', ...dated });
    expect([conflict.status, conflict.body.error.details.rule]).toEqual([409, 'PAY-REFUND-MANUAL-CONFLICT']); // before the reference and the date
    await refund(id, { external_ref: 'NK-A02-9', ...dated }).expect(200); // the same reference on the same payment: the replay, first of all
    const waiting = randomUUID();
    await s.db.query(`INSERT INTO payments (id, payer_type, payer_id, amount_minor, currency, method, status) VALUES ($1, 'user', $2, 1, 'XAF', 'orange_money', 'en_attente')`, [waiting, p.id]);
    const status = await refund(waiting, { external_ref: 'NK-A02-1', ...dated });
    expect([status.status, status.body.error.details.rule]).toEqual([422, 'PAY-REFUND-STATUS']); // before the reference
  });
});

describe('BE-A02-13: client capabilities and the CORS preflight', () => {
  it('the preflight of a browser client accepts X-RF-Client-Capabilities; GET /plans varies on it', async () => {
    const pre = await s.http.options('/v1/plans?country=CM').set('Origin', 'https://admin.example').set('Access-Control-Request-Method', 'GET').set('Access-Control-Request-Headers', 'x-rf-client-capabilities');
    expect(pre.status).toBeLessThan(300);
    expect(String(pre.headers['access-control-allow-headers']).toLowerCase()).toContain('x-rf-client-capabilities');
    const plans = capture.keep('get', '/v1/plans?country=CM', await s.http.get('/v1/plans?country=CM').set('X-RF-Client-Capabilities', 'payer_fields,redirect').expect(200), { 'x-rf-client-capabilities': 'payer_fields,redirect' });
    expect(String(plans.headers.vary).toLowerCase()).toContain('x-rf-client-capabilities');
  });
});
