/**
 * EF-ABO-01, ADR-017 D4, D6, D8 (B-04, B-06, B-08): callback body reduced to keep_fields, outcome class of a failed initiation, the state
 * machine of a payment run by the engine, the manual refund and the status interval (X4) on a fake database, the payer fields of the card.
 */
import { DataSource } from 'typeorm';
import { Payment } from '../database/entities';
import { workflowErrors } from '../params/engine/workflows';
import { isKept } from '../connectors/aggregator/kept';
import { keepFields, parseStrictJson } from '../connectors/aggregator/strict-json';
import { BillingService, keepCallbackFields, outcomeOfFailure, paymentEvents } from './billing.service';
import { PaymentOpsService } from './payment-ops.service';
import { ConnectorPaymentProvider, PaymentProviderError } from './payment.providers';
import { PAYMENT_WORKFLOW, paymentTransition } from './payment.workflows';

describe('m-9: the admin journal keeps what a refused event carried', () => {
  it('received {amount_minor, currency} is shown to the administration only, sanitised', () => {
    const raw = { events: [{ at: '2026-12-04T10:00:00Z', status: 'confirme', source: 'webhook', ignored: true, reason: 'montant', received: { amount_minor: 100, currency: 'XAFXXXXXXXXXXXXX' } }, { at: '2026-12-04T10:01:00Z', status: 'confirme', source: 'webhook', ignored: true, reason: 'montant', received: { amount_minor: 'x', currency: 5 } }] };
    expect(paymentEvents(raw, 'payeur')).toEqual([]);
    expect(paymentEvents(raw, 'admin').map((e) => e.received)).toEqual([{ amount_minor: 100, currency: 'XAFXXXXX' }, { amount_minor: null, currency: null }]);
  });
});

describe('callback bodies marked by keepFields (m-4) and forbidden path segments (m-5)', () => {
  it('a body produced by keepFields is marked; a hand-made one (even with the same shape) is not', () => {
    const marked = keepFields(parseStrictJson('{"id":"a","name":"Helene"}'), ['id']);
    expect(isKept(marked)).toBe(true);
    expect(marked).toEqual({ id: 'a' });
    expect(isKept({ id: 'a' })).toBe(false);
    expect(isKept({ ...marked })).toBe(false);
    expect(isKept(null)).toBe(false);
  });

  it('a path through __proto__, constructor or prototype keeps nothing, in both functions, and does not pollute', () => {
    const body = JSON.parse('{"a":{"b":"x"},"__proto__":{"polluted":"yes"},"constructor":{"prototype":{"p":"y"}}}');
    for (const path of ['__proto__.polluted', 'constructor.prototype.p', 'a.__proto__.x', 'prototype']) {
      expect(keepCallbackFields(body, [path])).toBeNull();
      expect(Object.keys(keepFields(parseStrictJson('{"a":1}'), [path]))).toEqual([]);
    }
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(keepCallbackFields(body, ['a.b', '__proto__.polluted'])).toEqual({ a: { b: 'x' } });
  });
});

describe('keepCallbackFields (N13: names, emails and phones never reach payments.raw)', () => {
  const body = { reference: 'r-1', status: 'OK', amount: 2500, ok: true, customer: { name: 'Helene', email: 'h@x.y' }, data: { id: 'T-1', long: 'x'.repeat(300) }, list: [1, 2] };

  it('keeps only the listed scalar fields, nested paths rebuilt as in the callback', () => {
    expect(keepCallbackFields(body, ['reference', 'status', 'amount', 'ok', 'data.id'])).toEqual({ reference: 'r-1', status: 'OK', amount: 2500, ok: true, data: { id: 'T-1' } });
  });

  it('drops objects, arrays, long texts and absent fields; nothing kept without a list or a body', () => {
    expect(keepCallbackFields(body, ['customer', 'list', 'data.long', 'missing', 'customer.name'])).toEqual({ customer: { name: 'Helene' } });
    expect(keepCallbackFields(body, ['customer', 'list', 'data.long', 'missing'])).toBeNull();
    expect(keepCallbackFields(body, [])).toBeNull();
    expect(keepCallbackFields(null, ['a'])).toBeNull();
    expect(keepCallbackFields('text', ['a'])).toBeNull();
  });
});

describe('outcomeOfFailure (what the breaker counts): the class the provider exposes (X3, Q-PAY-24)', () => {
  it('a sure refusal is refus_sur; an unknown answer is inconnu; DNS, TLS or guard refusal BEFORE any byte (definitive, nothing sent) is indisponible; a timeout after the send is inconnu', () => {
    expect(outcomeOfFailure(new PaymentProviderError('http_400', 'x', true))).toBe('refus_sur');
    expect(outcomeOfFailure(new PaymentProviderError('http_503', 'x', false))).toBe('inconnu');
    expect(outcomeOfFailure(new PaymentProviderError('garde_sortie', 'x', true))).toBe('indisponible');
    expect(outcomeOfFailure(new PaymentProviderError('reseau', 'x', true))).toBe('indisponible');
    expect(outcomeOfFailure(new PaymentProviderError('delai', 'x', false))).toBe('inconnu');
    expect(outcomeOfFailure(Object.assign(new Error('t'), { name: 'TimeoutError' }))).toBe('inconnu');
    expect(outcomeOfFailure(new PaymentProviderError('refus_sur', 'x', true))).toBe('refus_sur');
  });
});

describe('state machine of a payment (engine, dossier 01 section 5)', () => {
  it('the definition runs on the engine', () => {
    expect(workflowErrors(PAYMENT_WORKFLOW)).toEqual([]);
  });

  it('manual_refund: only a confirmed payment becomes rembourse', () => {
    expect(paymentTransition('confirme', 'manual_refund')).toEqual({ ok: true, to: 'rembourse' });
    for (const from of ['initie', 'en_attente', 'a_verifier', 'echoue', 'remboursement_en_cours', 'rembourse']) {
      expect(paymentTransition(from, 'manual_refund')).toEqual({ ok: false, error: 'state' });
    }
  });

  it('the transitions the module performs exist: acceptance, refusal, late confirmation, flag, refund cycle', () => {
    expect(paymentTransition('initie', 'accept')).toEqual({ ok: true, to: 'en_attente' });
    expect(paymentTransition('en_attente', 'refuse')).toEqual({ ok: true, to: 'echoue' });
    expect(paymentTransition('echoue', 'confirm')).toEqual({ ok: true, to: 'confirme' });
    expect(paymentTransition('en_attente', 'flag')).toEqual({ ok: true, to: 'a_verifier' });
    expect(paymentTransition('confirme', 'refund_start')).toEqual({ ok: true, to: 'remboursement_en_cours' });
    expect(paymentTransition('remboursement_en_cours', 'refund_done')).toEqual({ ok: true, to: 'rembourse' });
    expect(paymentTransition('remboursement_en_cours', 'refund_refused')).toEqual({ ok: true, to: 'confirme' });
    expect(paymentTransition('rembourse', 'confirm')).toEqual({ ok: false, error: 'state' });
  });
});

/* ------------------------------------------------------------------------------------------ manual refund on a fake database */

const user = { id: 'u-admin', platform_roles: ['platform_admin'] } as never;
const payment = (over: Partial<Payment> = {}) =>
  Object.assign(new Payment(), { id: '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', status: 'confirme', amount_minor: 2500, currency: 'XAF', country: 'CM', raw: {}, ...over });

const effect = { kind: 'sans_objet', subscription_id: null, expires_before: null, expires_after: null, rights_until: null, plan_after: null, reason: null };
function ops(p: Payment | null, today = '2026-12-04') {
  const repo = { findOne: jest.fn(async () => p), save: jest.fn(async (x: Payment) => x) };
  const m = { getRepository: () => repo, query: jest.fn().mockResolvedValue([]) };
  const ds = {
    transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn(m)),
    query: jest.fn(async (sql: string) => (/SELECT country/.test(sql) ? (p ? [{ country: p.country }] : []) : [])),
  };
  const billing = {
    serialize: (x: Payment) => ({ id: x.id, status: x.status }),
    countryTimezone: jest.fn().mockResolvedValue('Africa/Douala'),
    refundEffectOnSubscription: jest.fn(async () => effect),
    invalidateRights: jest.fn(),
  };
  const svc = new PaymentOpsService(ds as unknown as DataSource, billing as never, { name: 'x', initiate: jest.fn() });
  jest.useFakeTimers({ now: new Date(`${today}T12:00:00Z`), doNotFake: ['nextTick', 'setImmediate', 'setTimeout', 'setInterval'] });
  return { svc, repo, m, ds, billing };
}
afterEach(() => jest.useRealTimers());

describe('PaymentOpsService.manualRefund', () => {
  const dto = { reason: 'Rembourse dans la console', external_ref: 'NK-1', refunded_on: '2026-12-04' };

  it('confirme -> rembourse by the engine, the refund recorded with its reference, journaled in the same transaction', async () => {
    const p = payment({ raw: { needs_review: true } });
    const t = ops(p);
    const out = await t.svc.manualRefund(user, p.id, dto);
    expect(p.status).toBe('rembourse');
    expect(p.raw).toMatchObject({ needs_review: false, refund: { status: 'rembourse', manual: true, external_ref: 'NK-1', refunded_on: '2026-12-04', reason: 'Rembourse dans la console', requested_by: 'u-admin' } });
    expect(t.repo.save).toHaveBeenCalledTimes(1);
    const audit = t.m.query.mock.calls.find((c) => /audit_log/.test(c[0]));
    expect(audit![1].slice(1, 3)).toEqual(['manual_refund', 'u-admin']);
    expect(JSON.parse(audit![1][4])).toMatchObject({ external_ref: 'NK-1', amount_minor: 2500, currency: 'XAF' });
    expect(out).toMatchObject({ id: p.id, status: 'rembourse' });
  });

  it('R-01 minor 3: the reference is serialised by an advisory lock taken BEFORE the check of its other uses', async () => {
    const p = payment();
    const t = ops(p);
    await t.svc.manualRefund(user, p.id, dto);
    const sqls = t.m.query.mock.calls.map((c) => String(c[0]));
    const lock = sqls.findIndex((q) => /pg_advisory_xact_lock\(hashtext\('refund-ref:' \|\| \$1\)\)/.test(q));
    const used = sqls.findIndex((q) => /raw->'refund'->>'external_ref'/.test(q));
    expect(lock).toBeGreaterThanOrEqual(0);
    expect(lock).toBeLessThan(used);
    expect(t.m.query.mock.calls[lock][1]).toEqual(['NK-1']);
  });

  it('the same reference again answers the same payment and writes nothing; another reference is a conflict; an automatic refund is not a manual one', async () => {
    const done = payment({ status: 'rembourse', raw: { refund: { manual: true, external_ref: 'NK-1' } } });
    let t = ops(done);
    await expect(t.svc.manualRefund(user, done.id, dto)).resolves.toMatchObject({ status: 'rembourse' });
    expect(t.repo.save).not.toHaveBeenCalled();
    await expect(t.svc.manualRefund(user, done.id, { ...dto, external_ref: 'NK-2' })).rejects.toMatchObject({ extra: { details: { rule: 'PAY-REFUND-MANUAL-CONFLICT' } } });
    const auto = payment({ status: 'rembourse', raw: { refund: { id: 'x', status: 'rembourse' } } });
    t = ops(auto);
    await expect(t.svc.manualRefund(user, auto.id, dto)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-REFUND-MANUAL-CONFLICT' } } });
  });

  it('refuses any payment that is not confirmed (PAY-REFUND-STATUS, with the status) and an unknown payment (404)', async () => {
    for (const status of ['initie', 'en_attente', 'a_verifier', 'echoue', 'remboursement_en_cours']) {
      const t = ops(payment({ status }));
      await expect(t.svc.manualRefund(user, '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', dto)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-REFUND-STATUS', status } } });
    }
    const none = ops(null);
    await expect(none.svc.manualRefund(user, 'x', dto)).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('a reference already used by ANOTHER payment is a conflict; a refund cannot be dated before the payment; an earlier refund attempt stays in the history', async () => {
    const p = payment();
    let t = ops(p);
    t.m.query.mockImplementation(async (sql: string) => (/raw->'refund'->>'external_ref'/.test(sql) ? [{ id: 'other' }] : []));
    await expect(t.svc.manualRefund(user, p.id, dto)).rejects.toMatchObject({ code: 'CONFLICT', extra: { details: { rule: 'PAY-REFUND-REF-USED', field: 'external_ref' } } });
    expect(p.status).toBe('confirme');
    const paid = payment({ paid_at: new Date('2026-12-04T10:00:00Z') });
    t = ops(paid);
    await expect(t.svc.manualRefund(user, paid.id, { ...dto, refunded_on: '2026-12-03' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    const retried = payment({ raw: { refund: { id: 'old', status: 'refuse' }, refund_history: [{ id: 'older' }] } });
    t = ops(retried);
    await t.svc.manualRefund(user, retried.id, dto);
    expect((retried.raw as { refund_history: unknown[] }).refund_history).toEqual([{ id: 'older' }, { id: 'old', status: 'refuse' }]);
    expect((retried.raw as { refund: { manual: boolean } }).refund.manual).toBe(true);
  });

  it('BE-A02-14: the order of the checks is pinned: 404, MANUAL-CONFLICT (a replay of the same reference is a 200 before all), STATUS, REF-USED, date before the payment', async () => {
    const used = (t: ReturnType<typeof ops>) => t.m.query.mockImplementation(async (sql: string) => (/raw->'refund'->>'external_ref'/.test(sql) ? [{ id: 'other' }] : []));
    const early = { ...dto, refunded_on: '2026-12-03' };
    const rule = (e: unknown) => (e as { extra: { details: { rule: string } } }).extra.details.rule;
    // 404 first, whatever the rest says
    const none = ops(null);
    used(none);
    await expect(none.svc.manualRefund(user, 'x', early)).rejects.toMatchObject({ code: 'NOT_FOUND' });
    // already refunded (another reference): MANUAL-CONFLICT even though the reference is used elsewhere and the date is early
    const done = payment({ status: 'rembourse', paid_at: new Date('2026-12-04T10:00:00Z'), raw: { refund: { manual: true, external_ref: 'OTHER' } } });
    const a = ops(done);
    used(a);
    expect(rule(await a.svc.manualRefund(user, done.id, early).catch((e) => e))).toBe('PAY-REFUND-MANUAL-CONFLICT');
    // the SAME reference on the same payment: the replay, 200, before everything
    const replay = payment({ status: 'rembourse', paid_at: new Date('2026-12-04T10:00:00Z'), raw: { refund: { manual: true, external_ref: 'NK-1' } } });
    const r = ops(replay);
    used(r);
    await expect(r.svc.manualRefund(user, replay.id, early)).resolves.toMatchObject({ status: 'rembourse' });
    // not refundable (status) before the reference and the date
    const open = payment({ status: 'en_attente', paid_at: new Date('2026-12-04T10:00:00Z') });
    const s2 = ops(open);
    used(s2);
    expect(rule(await s2.svc.manualRefund(user, open.id, early).catch((e) => e))).toBe('PAY-REFUND-STATUS');
    // confirmed: the reference used elsewhere comes before the date
    const ok = payment({ paid_at: new Date('2026-12-04T10:00:00Z') });
    const s3 = ops(ok);
    used(s3);
    expect(rule(await s3.svc.manualRefund(user, ok.id, early).catch((e) => e))).toBe('PAY-REFUND-REF-USED');
    // last: the date before the payment
    const s4 = ops(payment({ paid_at: new Date('2026-12-04T10:00:00Z') }));
    await expect(s4.svc.manualRefund(user, '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', early)).rejects.toMatchObject({ code: 'VALIDATION_ERROR', extra: { fields: { refunded_on: expect.any(String) } } });
  });

  it('BE-A02-7: a violation of the unique index (two administrators at once) is the same 409 PAY-REFUND-REF-USED', async () => {
    const t = ops(payment());
    t.ds.transaction.mockRejectedValueOnce(Object.assign(new Error('dup'), { code: '23505', constraint: 'payments_manual_refund_ref_uq' }));
    await expect(t.svc.manualRefund(user, '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', dto)).rejects.toMatchObject({ extra: { details: { rule: 'PAY-REFUND-REF-USED', field: 'external_ref' } } });
    const other = ops(payment());
    other.ds.transaction.mockRejectedValueOnce(new Error('autre'));
    await expect(other.svc.manualRefund(user, '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', dto)).rejects.toThrow('autre');
  });

  it('BE-A02-12: the subscription effect is part of the refund (kept in raw.refund, kept choice and reason passed on, a_verifier flags the payment for review)', async () => {
    const p = payment();
    const t = ops(p);
    await t.svc.manualRefund(user, p.id, { ...dto, keep_subscription: true, keep_reason: 'Geste commercial' });
    expect(t.billing.refundEffectOnSubscription).toHaveBeenCalledWith(expect.anything(), p, { keep: true, reason: 'Geste commercial' }, user);
    expect((p.raw as { refund: { keep_subscription: boolean; keep_reason: string } }).refund).toMatchObject({ keep_subscription: true, keep_reason: 'Geste commercial', subscription_effect: { kind: 'sans_objet' } });
    const q = payment();
    const u = ops(q);
    u.billing.refundEffectOnSubscription.mockResolvedValueOnce({ ...effect, kind: 'a_verifier' });
    await u.svc.manualRefund(user, q.id, dto);
    expect(q.raw).toMatchObject({ needs_review: true });
  });

  it('the business date must be a real calendar date and not in the future in the country of the payment', async () => {
    const p = payment();
    for (const bad of ['2026-02-30', '2026-13-01', '04/12/2026', '2026-12-05', '2999-01-01']) {
      const t = ops(p);
      await expect(t.svc.manualRefund(user, p.id, { ...dto, refunded_on: bad })).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
    }
    // 23:30 UTC on the 4th is already the 5th in a country at UTC+1 (Africa/Douala): a refund dated the 5th there is today, not the future.
    const t = ops(payment(), '2026-12-04');
    jest.setSystemTime(new Date('2026-12-04T23:30:00Z'));
    await expect(t.svc.manualRefund(user, p.id, { ...dto, refunded_on: '2026-12-05' })).resolves.toMatchObject({ status: 'rembourse' });
  });

  it('a country without a known time zone: the UTC day, with a trace, never a crash', async () => {
    const t = ops(payment());
    t.billing.countryTimezone.mockResolvedValue('Not/AZone');
    await expect(t.svc.manualRefund(user, '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', dto)).resolves.toMatchObject({ status: 'rembourse' });
    const noCountry = ops(payment({ country: null }));
    await expect(noCountry.svc.manualRefund(user, '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', dto)).resolves.toMatchObject({ status: 'rembourse' });
  });
});

describe('X4: statusWaitS', () => {
  const connectorWith = (minIntervalS: number) => ({ connectorFor: jest.fn().mockResolvedValue({ minIntervalS }) });
  function svcWith(registry: unknown, rows: { claim: Array<{ id: string }>; left?: string }) {
    const ds = { query: jest.fn(async (sql: string) => (/UPDATE payments/.test(sql) ? [rows.claim, rows.claim.length] : [{ left: rows.left }])) };
    return { svc: new PaymentOpsService(ds as unknown as DataSource, {} as never, { name: 'x', initiate: jest.fn() }, registry as never), ds };
  }
  const wait = (s: PaymentOpsService, p: Payment) => (s as unknown as { statusWaitS: (p: Payment) => Promise<number> }).statusWaitS(p);

  it('no interval (file connector, no registry, no connector): never waits, no query', async () => {
    const a = svcWith(connectorWith(0), { claim: [] });
    expect(await wait(a.svc, payment({ connector: 'c' }))).toBe(0);
    expect(a.ds.query).not.toHaveBeenCalled();
    const b = svcWith(undefined, { claim: [] });
    expect(await wait(b.svc, payment({ connector: 'c' }))).toBe(0);
    const c = svcWith(connectorWith(30), { claim: [] });
    expect(await wait(c.svc, payment({ connector: null }))).toBe(0);
  });

  it('the claim is atomic: claimed -> 0; refused -> the seconds left (at least 1)', async () => {
    const free = svcWith(connectorWith(30), { claim: [{ id: 'x' }] });
    expect(await wait(free.svc, payment({ connector: 'c' }))).toBe(0);
    const busy = svcWith(connectorWith(30), { claim: [], left: '12' });
    expect(await wait(busy.svc, payment({ connector: 'c' }))).toBe(12);
    const odd = svcWith(connectorWith(30), { claim: [], left: undefined });
    expect(await wait(odd.svc, payment({ connector: 'c' }))).toBe(30);
    const zero = svcWith(connectorWith(30), { claim: [], left: '0' });
    expect(await wait(zero.svc, payment({ connector: 'c' }))).toBe(1);
  });
});

/* ------------------------------------------------------------------------------------------ payer fields of the card flow */

describe('BillingService payer fields (X7, X8): normalised, checked, returned in memory only', () => {
  const variant = (fields: object[]) => ({ redirect: true, payer_fields: fields }) as never;
  const svc = new BillingService({} as never, {} as never, { invalidate: jest.fn() } as never, {} as never, { name: 'x', initiate: jest.fn() });
  const payerFor = (v: unknown, input: object) => (svc as unknown as { payerFor: (v: unknown, i: object) => unknown }).payerFor(v, input);

  it('asks nothing when the method asks nothing (given fields are dropped: minimisation)', () => {
    expect(payerFor(variant([]), { payer_name: 'Serge', payer_email: 'a@b.c' })).toEqual({});
  });

  it('normalises the name (accents, apostrophe) and the email as the descriptor says, and returns only what was asked', () => {
    const v = variant([{ name: 'payer_name', normalize: 'ascii_alnum_space', format: 'ascii_alnum_space', min_length: 2, max_length: 60 }, { name: 'payer_email', normalize: 'lower_trim', format: 'email' }]);
    expect(payerFor(v, { payer_name: 'Hélène N\'Guessan', payer_email: 'Serge@Exemple.COM', phone: '+237690000001' })).toEqual({ payer_name: 'Helene N Guessan', payer_email: 'serge@exemple.com' });
    expect(payerFor(variant([{ name: 'payer_email', format: 'email' }]), { payer_name: 'ignored', payer_email: 'a@b.c' })).toEqual({ payer_email: 'a@b.c' });
  });

  it('a missing or invalid field is a 422 VALIDATION_ERROR naming the field, never its value', () => {
    const v = variant([{ name: 'payer_name', normalize: 'ascii_alnum_space', format: 'ascii_alnum_space', min_length: 2, max_length: 60 }, { name: 'payer_email', format: 'email' }]);
    for (const input of [{}, { payer_name: '', payer_email: 'a@b.c' }, { payer_name: '!!', payer_email: 'a@b.c' }, { payer_name: 'Serge' }]) {
      try {
        payerFor(v, input);
        throw new Error('should have refused');
      } catch (e) {
        expect(e).toMatchObject({ code: 'VALIDATION_ERROR' });
        expect(JSON.stringify((e as { extra?: unknown }).extra ?? {})).not.toContain('Serge');
      }
    }
  });
});

/* ------------------------------------------------------------------------------------------ amount check on a status answer */

describe('status answer: the amount check never depends on where the connector is recorded', () => {
  const unreadable = { status: 'confirme' as const, raw_status: 'SUCCESS', amount_minor: Number.NaN };

  it.each([
    ['the column only', { connector: 'agg', raw: {} }, 'agg'],
    ['raw only (row older than migration 021)', { connector: null, raw: { connector: 'agg' } }, 'agg'],
    ['both', { connector: 'agg', raw: { connector: 'agg' } }, 'agg'],
    ['neither', { connector: null, raw: {} }, undefined],
  ])('checkOne passes the amount of the status answer as a provider event (%s)', async (_name, over, connector) => {
    const p = payment({ status: 'en_attente', ...over } as Partial<Payment>);
    const applyResult = jest.fn().mockResolvedValue({ status: 'en_attente' });
    const ds = { query: jest.fn().mockResolvedValue([]) };
    const provider = { name: 'x', initiate: jest.fn(), status: jest.fn().mockResolvedValue(unreadable) };
    const svc = new PaymentOpsService(ds as unknown as DataSource, { applyResult, serialize: jest.fn() } as never, provider as never);
    await svc.checkOne(p);
    expect(applyResult).toHaveBeenCalledTimes(1);
    const from = applyResult.mock.calls[0][1];
    expect(from).toMatchObject({ source: 'statut' });
    expect(Number.isNaN(from.amount_minor)).toBe(true);
    expect(from.connector).toBe(connector);
  });

  it('SUCCESS with an unreadable amount on a payment without raw.connector does NOT confirm: journaled as ignored (montant), nothing activated', async () => {
    for (const over of [{ connector: null, raw: {} }, { connector: 'agg', raw: {} }, { connector: null, raw: { connector: 'agg' } }]) {
      const p = payment({ status: 'en_attente', ...over } as Partial<Payment>);
      const q: Record<string, jest.Mock> = {};
      for (const k of ['setLock', 'where', 'andWhere']) q[k] = jest.fn(() => q);
      q.getOne = jest.fn().mockResolvedValue(p);
      const repo = { createQueryBuilder: jest.fn(() => q), save: jest.fn(async (x: Payment) => x) };
      const subs = { findOne: jest.fn(), create: jest.fn(), save: jest.fn() };
      const m = { getRepository: (e: unknown) => (e === Payment ? repo : subs), query: jest.fn().mockResolvedValue([]) };
      const ds = { transaction: jest.fn(async (fn: (m: unknown) => unknown) => fn(m)), query: jest.fn().mockResolvedValue([]) };
      const billing = new BillingService(ds as unknown as DataSource, {} as never, { invalidate: jest.fn() } as never, {} as never, { name: 'x', initiate: jest.fn() });
      const provider = { name: 'x', initiate: jest.fn(), status: jest.fn().mockResolvedValue(unreadable) };
      const ops = new PaymentOpsService(ds as unknown as DataSource, billing, provider as never);
      expect(await ops.checkOne(p)).not.toBe('confirmed');
      expect(p.status).toBe('en_attente');
      expect(subs.save).not.toHaveBeenCalled();
      expect((p.raw as { events: Array<Record<string, unknown>> }).events[0]).toMatchObject({ source: 'statut', ignored: true, reason: 'montant', received: { amount_minor: null, currency: null } }); // m-9: what arrived stays in the audit
    }
  });
});

/* ------------------------------------------------------------------------------------------ B2: start-up without a route */

import * as configModule from '../config';
import { ConnectorRegistry } from '../connectors/connector-registry';
import { RegistryAggregatorSource } from './aggregators/aggregator.source';
import { PaymentRegistry } from './aggregators/aggregator.registry';

describe('B2: connector mode without any route does not stop the API (first deployment, RB-13); a real inconsistency does', () => {
  const snap = (over: object) => ({ fileRouting: {}, routes: [], current: new Map(), knownCodes: new Set(), ...over });
  function billingWith(snapshot: object, noRoute: boolean) {
    jest.spyOn(configModule, 'config').mockReturnValue({ paymentProvider: 'connector', openapiExport: false } as never);
    const registry = { current: jest.fn().mockResolvedValue(snapshot), noRoute: jest.fn().mockReturnValue(noRoute) };
    const svc = new BillingService({} as never, { publishedPacks: jest.fn().mockResolvedValue([]) } as never, {} as never, {} as never, { name: 'x', initiate: jest.fn(), methods: () => [] }, undefined, registry as unknown as PaymentRegistry);
    const logger = (svc as unknown as { logger: { error: jest.Mock; warn: jest.Mock } }).logger;
    logger.error = jest.fn();
    logger.warn = jest.fn();
    return { svc, logger };
  }
  afterEach(() => jest.restoreAllMocks());

  it('no file routing and an empty table: the API starts, an error log says so, the checkout stays closed (PAY-SUSPENDED, tested in the e2e)', async () => {
    const t = billingWith(snap({}), true);
    await expect(t.svc.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(t.logger.error).toHaveBeenCalledWith(expect.stringContaining('paiement sans route'));
  });

  it('with a route nothing is logged as an error', async () => {
    const t = billingWith(snap({ routes: [{ method: 'mtn_momo' }] }), false);
    await expect(t.svc.onApplicationBootstrap()).resolves.toBeUndefined();
    expect(t.logger.error).not.toHaveBeenCalled();
  });

  it('the file routes a method to a connector that neither the file nor the database has: refuses to start', async () => {
    const t = billingWith(snap({ fileRouting: { orange_money: 'ghost' } }), false);
    await expect(t.svc.onApplicationBootstrap()).rejects.toThrow(/routing\.payment\.orange_money.*ghost/);
    const known = billingWith(snap({ fileRouting: { orange_money: 'nokash' }, knownCodes: new Set(['nokash']) }), false);
    await expect(known.svc.onApplicationBootstrap()).resolves.toBeUndefined();
  });
});

describe('m-4: nothing is said about consistency when the registry never loaded', () => {
  it('generation -1 (database unreachable at start-up): a file route to an unknown connector does not stop the start', async () => {
    jest.spyOn(configModule, 'config').mockReturnValue({ paymentProvider: 'connector', openapiExport: false } as never);
    const snapshot = { generation: -1, fileRouting: { orange_money: 'ghost' }, routes: [], current: new Map(), knownCodes: new Set() };
    const registry = { current: jest.fn().mockResolvedValue(snapshot), noRoute: jest.fn().mockReturnValue(false) };
    const svc = new BillingService({} as never, { publishedPacks: jest.fn().mockResolvedValue([]) } as never, {} as never, {} as never, { name: 'x', initiate: jest.fn(), methods: () => [] }, undefined, registry as unknown as PaymentRegistry);
    (svc as unknown as { logger: { warn: jest.Mock; error: jest.Mock } }).logger = { warn: jest.fn(), error: jest.fn() };
    await expect(svc.onApplicationBootstrap()).resolves.toBeUndefined();
    jest.restoreAllMocks();
  });
});

describe('m-1, m-2: the sealed payment page leaves with the open statuses and is written only while open', () => {
  it('the status poll that flags a_verifier removes redirect_enc in the same statement', async () => {
    const p = payment({ status: 'en_attente', connector: 'nokash', connector_version: null, raw: {} } as Partial<Payment>);
    const ds = { query: jest.fn().mockResolvedValue([]) };
    const provider = { name: 'x', initiate: jest.fn(), status: jest.fn().mockRejectedValue(new PaymentProviderError('suspended', 'x', true, 'nokash')) };
    const svc = new PaymentOpsService(ds as unknown as DataSource, { applyResult: jest.fn() } as never, provider as never, { knows: () => true, connectorFor: jest.fn() } as never);
    await svc.checkOne(p);
    const update = ds.query.mock.calls.find((c) => /UPDATE payments SET raw/.test(c[0]))!;
    expect(update[0]).toContain("- 'redirect_enc'");
    expect(update[1][2]).toBe(true);
  });

  it('settle writes redirect_enc only under a conditional merge on the row status (a callback that closed the payment meanwhile wins)', async () => {
    const ds = { query: jest.fn().mockResolvedValue([]) };
    const svc = new BillingService(ds as unknown as DataSource, {} as never, { invalidate: jest.fn() } as never, {} as never, { name: 'x', initiate: jest.fn() });
    const settle = (svc as unknown as { settle: (id: string, set: object, raw: object, c?: string) => Promise<void> }).settle.bind(svc);
    await settle('id', { status: 'en_attente' }, { outcome: 'accepte', redirect_enc: { kid: 'k1', envelope: 'rfsb1.x' } });
    const [sql, params] = ds.query.mock.calls[0];
    expect(sql).toMatch(/CASE WHEN status IN \('initie', 'en_attente'\) THEN \$6::jsonb ELSE '\{\}'::jsonb END/);
    expect(JSON.parse(params[3])).toEqual({ outcome: 'accepte' }); // never in the unconditional part
    expect(JSON.parse(params[5])).toEqual({ redirect_enc: { kid: 'k1', envelope: 'rfsb1.x' } });
    await settle('id', { status: 'echoue' }, { error_code: 'x' });
    expect(JSON.parse(ds.query.mock.calls[1][1][5])).toEqual({});
  });
});

describe('m-3: a payment without a recorded version, for a code the database holds, is served by no client', () => {
  it('the source gives no client without a version (never the current one)', () => {
    const agg = { code: 'nokash' };
    const registry = { peek: jest.fn((_c: string, v: number | null) => (v === 2 ? { agg } : { agg: { code: 'current' } })), knows: jest.fn(), verifiersSync: jest.fn(), codes: jest.fn() };
    const source = new RegistryAggregatorSource(registry as unknown as PaymentRegistry);
    expect(source.client('nokash')).toBeNull();
    expect(source.client('nokash', null)).toBeNull();
    expect(source.client('nokash', 2)).toBe(agg);
    expect(registry.peek).toHaveBeenCalledTimes(1);
  });

  it('the status poll flags it a_verifier at once (no point asking again)', async () => {
    const p = payment({ status: 'en_attente', connector: 'nokash', connector_version: null, raw: {} } as Partial<Payment>);
    const ds = { query: jest.fn().mockResolvedValue([]) };
    const provider = { name: 'x', initiate: jest.fn(), status: jest.fn().mockRejectedValue(new PaymentProviderError('suspended', 'x', true, 'nokash')) };
    const registry = { knows: jest.fn().mockReturnValue(true), connectorFor: jest.fn().mockResolvedValue(null) };
    const svc = new PaymentOpsService(ds as unknown as DataSource, { applyResult: jest.fn() } as never, provider as never, registry as never);
    expect(await svc.checkOne(p)).toBe('flagged');
    const update = ds.query.mock.calls.find((c) => /UPDATE payments SET raw/.test(c[0]));
    expect(update![1][2]).toBe(true); // exhausted -> a_verifier
    // A payment WITH a version is not flagged by one refusal.
    const withVersion = payment({ status: 'en_attente', connector: 'nokash', connector_version: 1, raw: {} } as Partial<Payment>);
    expect(await svc.checkOne(withVersion)).not.toBe('flagged');
  });
});

describe('M1: a recorded version never reaches the providers file, whatever the source knows', () => {
  const files = new ConnectorRegistry({
    connectors: { filecon: { base_url: 'http://127.0.0.1:1', inbound_auth: { type: 'header', name: 'x', value: 'v' }, payment: { initiate: { url: '/p', result: { ref: 'r' } }, webhook: { status: 's', status_map: {} }, status: { method: 'GET', url: '/s/{{reference}}', result: { status: 's', status_map: {} } }, refund: { url: '/r', body: { k: '{{refund_id}}' } }, refund_status: { method: 'GET', url: '/rs/{{refund_id}}', result: { status: 's', status_map: {} } } } } },
    routing: { payment: { mtn_momo: 'filecon' } },
  });
  // The source does NOT know the code (the first load failed and the fallback knew nothing): the version alone must close the door.
  const blind = { knows: () => false, client: () => null, inboundCandidates: () => [], codes: () => [] };
  const provider = new ConnectorPaymentProvider(files, blind);
  const versioned = () => payment({ connector: 'filecon', connector_version: 3, raw: {}, provider_ref: 'T1' } as Partial<Payment>);

  it('status, refund, refund status and its availability refuse or answer nothing for a payment that records a version', async () => {
    await expect(provider.status(versioned())).rejects.toMatchObject({ code: 'not_configured', definitive: true });
    await expect(provider.refund(versioned(), 'rid', 'why')).rejects.toMatchObject({ code: 'not_configured', definitive: true });
    expect(await provider.refundStatus(versioned(), 'rid')).toBeNull();
    expect(provider.refundStatusAvailable(versioned())).toBe(false);
    await expect(provider.initiate(versioned(), { connector: 'filecon', version: 3 })).rejects.toMatchObject({ code: 'not_configured' });
  });

  it('the same payment without a version IS served by the file connector (a file payment): availability true', () => {
    expect(provider.refundStatusAvailable(payment({ connector: 'filecon', connector_version: null, raw: {} } as Partial<Payment>))).toBe(true);
  });
});
