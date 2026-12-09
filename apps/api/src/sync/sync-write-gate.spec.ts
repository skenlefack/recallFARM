/**
 * BE-03 (D-11 points 4 and 6, contract inscription-essai 0.5.0 x-read-only-policy, SyncHeldEntryView): the read-only gate of POST /v1/sync/push.
 * Pure parts (targets of a change, open step of the reminder engine, held view) and the gate itself with fakes: one rights decision per
 * distinct target and action of the push, replay window always asked (the push is a replay), rappel_fait for an act that closes a due step.
 */
import { Errors } from '../common/errors';
import type { ReadOnlyDecision } from '../billing/read-only';
import { actUnchanged, changeRefs, GateDeps, heldEntry, openStep, syncActExcess, SyncWriteGate } from './sync-write-gate';

const U = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const F1 = '11111111-1111-4111-8111-111111111111';
const F2 = '22222222-2222-4222-8222-222222222222';
const ORG = '33333333-3333-4333-8333-333333333333';
const B1 = '44444444-4444-4444-8444-444444444444';
const E1 = '55555555-5555-4555-8555-555555555555';
const T0 = '2026-12-10T00:00:00.000Z';
const NOW = new Date('2026-12-11T00:00:00.000Z');
const user = { id: U, phone: '+237690000000', platform_roles: [] } as never;

const ok: ReadOnlyDecision = { allowed: true, via: 'droits', scope: 'ferme', reason: null, read_only_since: null, required_plan: null };
const refused: ReadOnlyDecision = { allowed: false, via: 'refuse', scope: 'ferme', reason: 'essai_termine', read_only_since: T0, required_plan: 'pro' };
const action: ReadOnlyDecision = { allowed: true, via: 'action', scope: 'ferme', reason: 'essai_termine', read_only_since: T0, required_plan: 'pro' };

describe('changeRefs: what a change is aimed at (never a farm the row is not written to)', () => {
  it('delete: the farm of the existing row (the farm itself for farms); nothing when the row does not exist', () => {
    expect(changeRefs('batches', 'delete', { id: B1, farm_id: F1 }, undefined)).toEqual({ farmIds: [F1], subject: null, organisationId: null, account: false });
    expect(changeRefs('farms', 'delete', { id: F1 }, undefined)).toEqual({ farmIds: [F1], subject: null, organisationId: null, account: false });
    expect(changeRefs('batches', 'delete', null, undefined)).toEqual({ farmIds: [], subject: null, organisationId: null, account: false });
  });

  it('farms: an existing farm is its own target; a new one is aimed at its organisation, else at the account', () => {
    expect(changeRefs('farms', 'upsert', { id: F1 }, { organisation_id: ORG })).toMatchObject({ farmIds: [F1], organisationId: null, account: false });
    expect(changeRefs('farms', 'upsert', null, { organisation_id: ORG })).toMatchObject({ farmIds: [], organisationId: ORG, account: false });
    expect(changeRefs('farms', 'upsert', null, { organisation_id: 'pas-un-uuid' })).toMatchObject({ organisationId: null, account: true });
    expect(changeRefs('farms', 'upsert', null, {})).toMatchObject({ organisationId: null, account: true });
  });

  it('health events and daily logs: the farm of their subject, and the farm of the existing row', () => {
    expect(changeRefs('health_events', 'upsert', null, { subject_type: 'batch', subject_id: B1, farm_id: F2 })).toEqual({
      farmIds: [], subject: { type: 'batch', id: B1 }, organisationId: null, account: false,
    });
    expect(changeRefs('daily_logs', 'upsert', { id: E1, farm_id: F1 }, { subject_type: 'batch', subject_id: B1 })).toMatchObject({ farmIds: [F1], subject: { type: 'batch', id: B1 } });
    // without a subject in the change: the existing row alone
    expect(changeRefs('health_events', 'upsert', { id: E1, farm_id: F1 }, {})).toMatchObject({ farmIds: [F1], subject: null });
    expect(changeRefs('health_events', 'upsert', null, { subject_type: 'batch', subject_id: 'x' })).toMatchObject({ farmIds: [], subject: null });
  });

  it('other rows: the existing farm and the farm_id of the change (both when they differ), never anything else', () => {
    expect(changeRefs('batches', 'upsert', null, { farm_id: F1 })).toMatchObject({ farmIds: [F1], account: false });
    expect(changeRefs('batches', 'upsert', { id: B1, farm_id: F1 }, { farm_id: F2 })).toMatchObject({ farmIds: [F1, F2] });
    expect(changeRefs('batches', 'upsert', { id: B1, farm_id: F1 }, { farm_id: F1 })).toMatchObject({ farmIds: [F1] });
    expect(changeRefs('batches', 'upsert', { id: B1, farm_id: null }, { farm_id: 7 })).toMatchObject({ farmIds: [], account: false });
    expect(changeRefs('expenses', 'upsert', null, undefined)).toMatchObject({ farmIds: [], account: false });
  });
});

describe('openStep: a step not done and not cancelled of the reminder engine, whatever its date (contract open_reminder 0.5.4, D-15)', () => {
  const computed = [
    { step: 'marek_j1', disease: 'marek', due_date: '2026-12-01', protocol: 'p1' },
    { step: 'newcastle_bi_j7', disease: 'newcastle', due_date: '2026-12-11', protocol: 'p1' },
    { step: 'gumboro_j12', disease: 'gumboro', due_date: '2026-12-16', protocol: 'p1' },
  ];
  it('late, due today or upcoming: open (an act done early closes its reminder, as /confirm)', () => {
    expect(openStep(computed, { protocol_step: 'marek_j1' })?.step).toBe('marek_j1');
    expect(openStep(computed, { protocol_step: 'newcastle_bi_j7' })?.step).toBe('newcastle_bi_j7');
    expect(openStep(computed, { protocol_step: 'gumboro_j12' })?.step).toBe('gumboro_j12');
  });
  it('a step done (absent from the engine output) or cancelled (same step and due date): not open; another occurrence of a cancelled step: open', () => {
    expect(openStep(computed.slice(1), { protocol_step: 'marek_j1' })).toBeNull();
    expect(openStep(computed, { protocol_step: 'gumboro_j12' }, [{ step: 'gumboro_j12', due_date: '2026-12-16' }])).toBeNull();
    expect(openStep(computed, { protocol_step: 'gumboro_j12' }, [{ step: 'gumboro_j12', due_date: '2026-09-16' }])?.step).toBe('gumboro_j12');
  });
  it('same disease and protocol when the act names them; no step, an unknown step: not open', () => {
    expect(openStep(computed, { protocol_step: 'marek_j1', disease: 'marek', protocol_id: 'p1' })?.step).toBe('marek_j1');
    expect(openStep(computed, { protocol_step: 'marek_j1', disease: 'gumboro' })).toBeNull();
    expect(openStep(computed, { protocol_step: 'marek_j1', protocol_id: 'p2' })).toBeNull();
    expect(openStep(computed, { protocol_step: null })).toBeNull();
    expect(openStep(computed, { protocol_step: '' })).toBeNull();
    expect(openStep(computed, { protocol_step: 'inconnue' })).toBeNull();
  });
});

describe('syncActExcess: sync_act_restrictions (0.5.4), a stock or cost entry is an ordinary write', () => {
  it('nothing beyond the act: null (a zero or empty cost is no cost)', () => {
    expect(syncActExcess({ protocol_step: 'marek_j1', notes: 'fait' })).toBeNull();
    expect(syncActExcess({ cost_minor: 0, cost: null, stock_movement_id: null, currency: null, consume_stock: null })).toBeNull();
    expect(syncActExcess({ cost: { amount_minor: 0 } })).toBeNull();
    expect(syncActExcess({ cost: {} })).toBeNull();
  });
  it('a stock consumption, a stock movement, a cost, a currency: named', () => {
    expect(syncActExcess({ consume_stock: { item_id: 'i', quantity: 1 } })).toBe('consume_stock');
    expect(syncActExcess({ stock_movement_id: 'm' })).toBe('stock_movement_id');
    expect(syncActExcess({ cost_minor: 500 })).toBe('cost_minor');
    expect(syncActExcess({ cost: { amount_minor: 500, currency: 'XAF' } })).toBe('cost');
    expect(syncActExcess({ cost: 500 })).toBe('cost');
    expect(syncActExcess({ currency: 'XAF' })).toBe('currency');
  });
});

describe('actUnchanged: would writing the act change the stored row?', () => {
  const row = {
    subject_type: 'batch', subject_id: B1, event_type: 'vaccination', event_date: '2026-12-10', protocol_step: 'marek_j1', disease: 'marek', protocol_id: 'p1',
    notes: null, quantity_value: 1.5, cost_minor: 500, currency: 'XAF', attributes: { lot: 'A' },
  };
  it('same fields (numbers as text, derived fields left empty, absent fields, unknown keys): unchanged', () => {
    expect(actUnchanged({ subject_type: 'batch', subject_id: B1, event_type: 'vaccination', event_date: '2026-12-10', protocol_step: 'marek_j1' }, row)).toBe(true);
    expect(actUnchanged({ disease: null, protocol_id: undefined, quantity_value: '1.5', notes: undefined, _local: 1, farm_id: F2 }, row)).toBe(true);
    expect(actUnchanged({ cost: { amount_minor: 500, currency: 'XAF' }, attributes: { lot: 'A' } }, row)).toBe(true);
    expect(actUnchanged({ cost_minor: 500, currency: 'XAF' }, row)).toBe(true);
    expect(actUnchanged({ cost_minor: 500 }, row)).toBe(true);
    expect(actUnchanged({ cost: null }, { ...row, cost_minor: null })).toBe(true);
    expect(actUnchanged({ attributes: null }, row)).toBe(true);
    expect(actUnchanged({ attributes: {} }, { ...row, attributes: null })).toBe(true);
  });
  it('any business field that differs, a cost, attributes or a stock consumption: changed', () => {
    expect(actUnchanged({ notes: 'corrige' }, row)).toBe(false);
    expect(actUnchanged({ disease: 'gumboro' }, row)).toBe(false);
    expect(actUnchanged({ event_date: '2026-12-09' }, row)).toBe(false);
    expect(actUnchanged({ quantity_value: 2 }, row)).toBe(false);
    expect(actUnchanged({ cost: { amount_minor: 900, currency: 'XAF' } }, row)).toBe(false);
    expect(actUnchanged({ cost: { amount_minor: 500, currency: 'EUR' } }, row)).toBe(false);
    expect(actUnchanged({ cost: null }, row)).toBe(false);
    expect(actUnchanged({ cost_minor: 900 }, row)).toBe(false);
    expect(actUnchanged({ cost_minor: 500, currency: 'EUR' }, row)).toBe(false);
    expect(actUnchanged({ attributes: { lot: 'B' } }, row)).toBe(false);
    expect(actUnchanged({ attributes: 'x' }, row)).toBe(false);
    expect(actUnchanged({ consume_stock: { item_id: B1, quantity: 1 } }, row)).toBe(false);
    expect(actUnchanged({ notes: 'x' }, { ...row, notes: undefined })).toBe(false);
  });
});

describe('heldEntry: SyncHeldEntryView', () => {
  it('id, entity and the read-only error object (code PLAN_REQUIRED, details.rule SUB-READ-ONLY)', () => {
    expect(heldEntry({ id: E1, entity: 'daily_logs' }, refused)).toEqual({
      id: E1,
      entity: 'daily_logs',
      error: {
        code: 'PLAN_REQUIRED',
        message: expect.any(String),
        details: { rule: 'SUB-READ-ONLY', reason: 'essai_termine', read_only_since: T0, scope: 'ferme', required_plan: 'pro' },
      },
    });
  });
});

/** Fakes: two farms of the user, an organisation he belongs to, a batch on F1 with one late step. */
function fakes(over: Partial<{ decide: (key: string, action: string) => ReadOnlyDecision; rows: Record<string, Record<string, unknown> | null>; confirmed: boolean; country: string | null; orgCountry: string | null; member: boolean; cancelled: Array<{ step: string; due_date: string }> }> = {}) {
  const farms: Record<string, Record<string, unknown>> = {
    [F1]: { id: F1, owner_id: U, organisation_id: null, country: 'CM' },
    [F2]: { id: F2, owner_id: U, organisation_id: ORG, country: 'CM' },
  };
  const decide = jest.fn(async (target: Record<string, any>, act: string, opts: { replay?: boolean; now?: Date }) => {
    expect(opts).toEqual({ replay: true, now: NOW });
    const key = target.farm ? `farm:${target.farm.id}` : target.organisation ? `org:${target.organisation.id}` : `user:${target.user_id}`;
    return (over.decide ?? (() => ok))(key, act);
  });
  const deps: GateDeps = {
    policy: { decide } as never,
    access: {
      farm: jest.fn(async (_u: unknown, id: string) => {
        if (!farms[id]) throw Errors.notFound('Exploitation');
        return farms[id];
      }),
      membership: jest.fn(async () => (over.member === false ? null : ({ id: 'm' } as never))),
    } as never,
    subjects: {
      load: jest.fn(async (type: string, id: string) => {
        if (id !== B1) throw Errors.notFound('Lot');
        return { type, id, farm_id: F1 } as never;
      }),
    } as never,
    reminders: {
      compute: jest.fn(async () => [{ step: 'marek_j1', disease: 'marek', due_date: '2026-12-01', protocol: 'p1', status: 'en_retard', priority: 'haute', kind: 'protocole' }]),
    } as never,
    params: { countryTimezone: jest.fn(async () => 'Africa/Douala') } as never,
    row: jest.fn(async (_entity: string, id: string) => (over.rows ?? {})[id] ?? null),
    rows: jest.fn(async (_entity: string, ids: string[]) => ids.flatMap((id) => ((over.rows ?? {})[id] ? [(over.rows ?? {})[id]!] : []))),
    query: jest.fn(async (sql: string) => {
      if (sql.includes("status = 'annule'")) return over.cancelled ?? [];
      if (sql.includes('FROM reminders')) return over.confirmed ? [{ one: 1 }] : [];
      if (sql.includes('FROM organisations')) return over.orgCountry === null ? [] : [{ country: over.orgCountry ?? 'CM' }];
      if (sql.includes('FROM users')) return [{ country: over.country === undefined ? 'CM' : over.country }];
      throw new Error(`unexpected ${sql}`);
    }),
  };
  return { deps, decide, gate: new SyncWriteGate(deps, user, NOW) };
}
const act = (id = E1, data: Record<string, unknown> = {}) => ({
  entity: 'health_events', op: 'upsert' as const, id, client_rev: 1,
  data: { subject_type: 'batch', subject_id: B1, event_type: 'vaccination', event_date: '2026-12-10', protocol_step: 'marek_j1', ...data },
});

describe('SyncWriteGate', () => {
  it('live rights: pass; one decision per distinct target and action for the whole push (one read of the rights per farm)', async () => {
    const { gate, decide } = fakes();
    for (const id of [B1, E1]) expect(await gate.check({ entity: 'batches', op: 'upsert', id, client_rev: 1, data: { farm_id: F1 } })).toEqual({ kind: 'pass' });
    expect(await gate.check({ entity: 'batches', op: 'upsert', id: B1, client_rev: 1, data: { farm_id: F2 } })).toEqual({ kind: 'pass' });
    expect(decide).toHaveBeenCalledTimes(2);
  });

  it('read-only farm: held with the error of the refusal; a target the actor cannot reach is left to the service (pass, never held)', async () => {
    const { gate } = fakes({ decide: (k) => (k === `farm:${F1}` ? refused : ok) });
    const ch = { entity: 'daily_logs', op: 'upsert' as const, id: E1, client_rev: 1, data: { subject_type: 'batch', subject_id: B1, log_date: '2026-12-10' } };
    expect(await gate.check(ch)).toEqual({ kind: 'held', entry: heldEntry(ch, refused) });
    expect(await gate.check({ entity: 'batches', op: 'upsert', id: B1, client_rev: 1, data: { farm_id: '99999999-9999-4999-8999-999999999999' } })).toEqual({ kind: 'pass' });
    expect(await gate.check({ ...ch, data: { subject_type: 'batch', subject_id: E1 } })).toEqual({ kind: 'pass' }); // unknown subject
    expect(await gate.check({ entity: 'batches', op: 'delete', id: B1, client_rev: 1 })).toEqual({ kind: 'pass' }); // nothing to delete
  });

  it('a row moved between two farms: held when either farm is read-only', async () => {
    const { gate } = fakes({ decide: (k) => (k === `farm:${F2}` ? refused : ok), rows: { [B1]: { id: B1, farm_id: F1 } } });
    expect((await gate.check({ entity: 'batches', op: 'upsert', id: B1, client_rev: 2, data: { farm_id: F2 } })).kind).toBe('held');
  });

  it('a new farm: rights of its organisation (member only), else of the account; no country: left to the service', async () => {
    const orgRefused = fakes({ decide: (k) => (k === `org:${ORG}` ? { ...refused, scope: 'organisation' } : ok) });
    expect((await orgRefused.gate.check({ entity: 'farms', op: 'upsert', id: F1 + 'x', client_rev: 1, data: { organisation_id: ORG } })).kind).toBe('held');
    const notMember = fakes({ member: false, decide: () => refused });
    expect(await notMember.gate.check({ entity: 'farms', op: 'upsert', id: E1, client_rev: 1, data: { organisation_id: ORG } })).toEqual({ kind: 'pass' });
    const orgGone = fakes({ orgCountry: null, decide: () => refused });
    expect(await orgGone.gate.check({ entity: 'farms', op: 'upsert', id: E1, client_rev: 1, data: { organisation_id: ORG } })).toEqual({ kind: 'pass' });
    const account = fakes({ decide: (k) => (k === `user:${U}` ? { ...refused, scope: 'compte', reason: 'aucun_droit', read_only_since: null } : ok) });
    expect((await account.gate.check({ entity: 'farms', op: 'upsert', id: E1, client_rev: 1, data: {} })).kind).toBe('held');
    const noCountry = fakes({ country: null, decide: () => refused });
    expect(await noCountry.gate.check({ entity: 'farms', op: 'upsert', id: E1, client_rev: 1, data: {} })).toEqual({ kind: 'pass' });
  });

  it('rappel_fait: a new act whose protocol_step closes a late step passes as rappel_fait; the action is asked once per farm', async () => {
    const { gate, decide, deps } = fakes({ decide: (_k, a) => (a === 'rappel_fait' ? action : refused) });
    expect(await gate.check(act())).toEqual({ kind: 'rappel_fait', step: 'marek_j1', disease: 'marek', protocol: 'p1' });
    expect(await gate.check(act(B1))).toEqual({ kind: 'rappel_fait', step: 'marek_j1', disease: 'marek', protocol: 'p1' });
    expect(decide.mock.calls.map((c) => c[1])).toEqual(['ecriture', 'rappel_fait']);
    // a step without protocol (manual reminder): protocol null, the reminder row is matched by step and disease only
    (deps.reminders.compute as jest.Mock).mockResolvedValueOnce([{ step: 'manuel_rage', disease: 'rage', due_date: '2026-12-01', kind: 'manuel' }]);
    expect(await gate.check(act(F2, { protocol_step: 'manuel_rage' }))).toEqual({ kind: 'rappel_fait', step: 'manuel_rage', disease: 'rage', protocol: null });
  });

  it('rappel_fait refused by the policy (action not in the pack), no step, a step not due, a stock consumption: held; the engine runs only for an act with a step', async () => {
    const noAction = fakes({ decide: () => refused });
    expect((await noAction.gate.check(act())).kind).toBe('held');
    const { gate, deps } = fakes({ decide: (_k, a) => (a === 'rappel_fait' ? action : refused) });
    expect((await gate.check(act(E1, { protocol_step: undefined, consume_stock: { item_id: B1, quantity: 1 } }))).kind).toBe('held');
    expect(deps.reminders.compute).not.toHaveBeenCalled();
    expect((await gate.check(act(E1, { protocol_step: null }))).kind).toBe('held');
    expect((await gate.check(act(E1, { protocol_step: '' }))).kind).toBe('held');
    expect((await gate.check(act(E1, { protocol_step: 'gumboro_j12' }))).kind).toBe('held'); // not in the engine output (done)
    expect((await gate.check(act(E1, { cost_minor: 500 }))).kind).toBe('held');
    expect((await gate.check(act(E1, { stock_movement_id: B1 }))).kind).toBe('held');
    const cancelled = fakes({ decide: (_k, a) => (a === 'rappel_fait' ? action : refused), cancelled: [{ step: 'marek_j1', due_date: '2026-12-01' }] });
    expect((await cancelled.gate.check(act())).kind).toBe('held');
    expect((await gate.check(act(E1, { consume_stock: { item_id: B1, quantity: 1 } }))).kind).toBe('held');
    expect((await gate.check({ ...act(), op: 'delete' as const, data: undefined })).kind).toBe('pass'); // no row: nothing to delete
  });

  it('same id already recorded by POST /reminders/{id}/confirm: no effect only when the act is unchanged; a correction, any other change: held', async () => {
    const existing = {
      id: E1, farm_id: F1, subject_type: 'batch', subject_id: B1, event_type: 'vaccination', event_date: '2026-12-10', protocol_step: 'marek_j1', disease: 'marek',
      protocol_id: 'p1', notes: null, cost_minor: null, currency: null, attributes: {}, deleted_at: null,
    };
    const confirmed = fakes({ decide: (_k, a) => (a === 'rappel_fait' ? action : refused), rows: { [E1]: existing }, confirmed: true });
    expect(await confirmed.gate.check(act())).toEqual({ kind: 'no_effect', existing });
    const corrected = fakes({ decide: (_k, a) => (a === 'rappel_fait' ? action : refused), rows: { [E1]: existing }, confirmed: true });
    expect((await corrected.gate.check(act(E1, { notes: 'corrige hors ligne' }))).kind).toBe('held');
    const plain = fakes({ decide: (_k, a) => (a === 'rappel_fait' ? action : refused), rows: { [E1]: existing }, confirmed: false });
    expect((await plain.gate.check(act())).kind).toBe('held');
    const deleted = fakes({ decide: (_k, a) => (a === 'rappel_fait' ? action : refused), rows: { [E1]: { ...existing, deleted_at: new Date() } }, confirmed: true });
    expect((await deleted.gate.check(act())).kind).toBe('held');
    const other = fakes({ decide: (_k, a) => (a === 'rappel_fait' ? action : refused), rows: { [E1]: { ...existing, subject_id: E1 } }, confirmed: true });
    expect((await other.gate.check(act())).kind).toBe('held');
  });

  it('prefetch: one read per entity for a segment, each row used once (a later change of the same id reads it again); subjects read once per push', async () => {
    const existing = { id: B1, farm_id: F1 };
    const { gate, deps } = fakes({ decide: () => refused, rows: { [B1]: existing } });
    const changes = [
      { entity: 'daily_logs', op: 'upsert' as const, id: F1, client_rev: 1, data: { subject_type: 'batch', subject_id: B1 } },
      { entity: 'daily_logs', op: 'upsert' as const, id: F2, client_rev: 1, data: { subject_type: 'batch', subject_id: B1 } },
      { entity: 'batches', op: 'upsert' as const, id: B1, client_rev: 2, data: { name: 'x' } },
      { entity: 'expenses', op: 'upsert' as const, id: E1, client_rev: 1, data: { farm_id: F2 } },
    ];
    await gate.prefetch(changes);
    expect((deps.rows as jest.Mock).mock.calls).toEqual([['daily_logs', [F1, F2]], ['batches', [B1]], ['expenses', [E1]]]);
    for (const c of changes) expect((await gate.check(c)).kind).toBe('held');
    expect(deps.row).not.toHaveBeenCalled();
    expect(deps.subjects.load).toHaveBeenCalledTimes(1);
    expect((await gate.check(changes[2])).kind).toBe('held'); // the same id again: read again
    expect(deps.row).toHaveBeenCalledTimes(1);
  });

  it('a change that names a farm or a subject held earlier in the push is held with the same error (never left to a 404 of the service)', async () => {
    const NEWF = '66666666-6666-4666-8666-666666666666';
    const NEWB = '77777777-7777-4777-8777-777777777777';
    const accountRefused = { ...refused, scope: 'compte' as const, reason: 'aucun_droit' as const, read_only_since: null };
    const { gate, deps } = fakes({ decide: (k) => (k === `user:${U}` || k === `farm:${F1}` ? accountRefused : ok) });
    const farm = await gate.check({ entity: 'farms', op: 'upsert', id: NEWF, client_rev: 1, data: { name: 'F' } });
    expect(farm.kind).toBe('held');
    const batch = await gate.check({ entity: 'batches', op: 'upsert', id: NEWB, client_rev: 1, data: { farm_id: NEWF } });
    const log = await gate.check({ entity: 'daily_logs', op: 'upsert', id: E1, client_rev: 1, data: { subject_type: 'batch', subject_id: NEWB } });
    const expense = await gate.check({ entity: 'expenses', op: 'upsert', id: B1, client_rev: 1, data: { farm_id: NEWF } });
    const error = farm.kind === 'held' ? farm.entry.error : null;
    expect([batch, log, expense]).toEqual([
      { kind: 'held', entry: { id: NEWB, entity: 'batches', error } },
      { kind: 'held', entry: { id: E1, entity: 'daily_logs', error } },
      { kind: 'held', entry: { id: B1, entity: 'expenses', error } },
    ]);
    expect(deps.access.farm).not.toHaveBeenCalledWith(user, NEWF, 'read');
    // a held child (daily log) is not a parent; a farm that passes is not remembered
    const other = fakes({ decide: () => ok });
    expect((await other.gate.check({ entity: 'farms', op: 'upsert', id: NEWF, client_rev: 1, data: {} })).kind).toBe('pass');
    expect((await other.gate.check({ entity: 'batches', op: 'upsert', id: NEWB, client_rev: 1, data: { farm_id: NEWF } })).kind).toBe('pass');
  });

  it('an EXISTING batch held (renamed in read-only) is not remembered: an act closing one of its steps is still rappel_fait; same for an existing farm', async () => {
    const { gate } = fakes({ decide: (_k, a) => (a === 'rappel_fait' ? action : refused), rows: { [B1]: { id: B1, farm_id: F1 }, [F1]: { id: F1 } } });
    expect((await gate.check({ entity: 'batches', op: 'upsert', id: B1, client_rev: 2, data: { name: 'Renomme' } })).kind).toBe('held');
    expect((await gate.check({ entity: 'farms', op: 'upsert', id: F1, client_rev: 2, data: { name: 'Renommee' } })).kind).toBe('held');
    expect(await gate.check(act())).toEqual({ kind: 'rappel_fait', step: 'marek_j1', disease: 'marek', protocol: 'p1' });
  });

  it('an unexpected error is not swallowed (infrastructure: 503 by the push)', async () => {
    const { gate, deps } = fakes();
    (deps.access.farm as jest.Mock).mockRejectedValueOnce(new Error('connection terminated'));
    await expect(gate.check({ entity: 'batches', op: 'upsert', id: B1, client_rev: 1, data: { farm_id: F1 } })).rejects.toThrow('connection terminated');
  });
});
