/** ReadOnlyPolicy (BB-02, ADR-018, D-11): decision, replay window by SERVER time, error shape, assertWritable for the services. */
import { uncoveredChannels } from './read-only.coverage';
import { ReadOnlyPolicy } from './read-only.policy';

const T0 = '2026-12-10T00:00:00.000Z';
const state = (over: Record<string, unknown> = {}) => ({ status: 'lecture_seule', plan: 'pro', read_only: true, read_only_reason: 'essai_termine', ends_at: null, read_only_since: T0, grant: 0, ...over });
const make = (verdict: Record<string, unknown>, enforced = true) => {
  const writeVerdict = jest.fn(async () => ({ scope: 'ferme', allowed: false, sync_drain_hours: 72, allowed_actions: ['rappel_fait'], state: state(), ...verdict }));
  return { policy: new ReadOnlyPolicy({ enforced, writeVerdict } as never), writeVerdict };
};
const farm = { id: 'f1', owner_id: 'u1', organisation_id: null, country: 'CM' };
const at = (iso: string) => ({ now: new Date(iso) });

describe('ReadOnlyPolicy.decide', () => {
  it('enforcement off: allowed, via non_appliquee, the rights are never read', async () => {
    const { policy, writeVerdict } = make({}, false);
    expect(await policy.decide({ farm })).toMatchObject({ allowed: true, via: 'non_appliquee' });
    expect(writeVerdict).not.toHaveBeenCalled();
  });

  it('live rights: allowed via droits; read-only but a permitted action: via action; otherwise refused', async () => {
    expect(await make({ allowed: true, state: state({ read_only: false, status: 'actif', read_only_reason: null, read_only_since: null }) }).policy.decide({ farm })).toMatchObject({ allowed: true, via: 'droits' });
    expect(await make({ allowed: true }).policy.decide({ farm }, 'rappel_fait')).toMatchObject({ allowed: true, via: 'action' });
    expect(await make({}).policy.decide({ farm })).toMatchObject({ allowed: false, via: 'refuse', scope: 'ferme', reason: 'essai_termine', read_only_since: T0, required_plan: 'pro' });
  });

  it('replay: allowed before read_only_since + sync_drain_hours (server time), refused at the boundary and after, never without a replay flag', async () => {
    const { policy } = make({});
    expect((await policy.decide({ farm }, 'ecriture', { replay: true, ...at('2026-12-12T23:59:59.999Z') })).via).toBe('fenetre_rejeu');
    expect((await policy.decide({ farm }, 'ecriture', { replay: true, ...at('2026-12-13T00:00:00.000Z') })).allowed).toBe(false);
    expect((await policy.decide({ farm }, 'ecriture', { replay: false, ...at('2026-12-10T01:00:00Z') })).allowed).toBe(false);
  });

  it('replay: a null read_only_since (end unknown, no right) or a zero window gives no window', async () => {
    const none = make({ state: state({ read_only_since: null, read_only_reason: 'aucun_droit', plan: null }) }).policy;
    expect((await none.decide({ farm }, 'ecriture', { replay: true, ...at(T0) })).allowed).toBe(false);
    const zero = make({ sync_drain_hours: 0 }).policy;
    expect((await zero.decide({ farm }, 'ecriture', { replay: true, ...at('2026-12-10T00:00:01Z') })).allowed).toBe(false);
  });

  it('assertWritable throws 403 PLAN_REQUIRED SUB-READ-ONLY with reason, read_only_since, scope and required_plan; passes when allowed', async () => {
    await expect(make({}).policy.assertWritable(farm)).rejects.toMatchObject({
      status: 403,
      response: { error: { code: 'PLAN_REQUIRED', message: expect.stringContaining('essai est terminé'), details: { rule: 'SUB-READ-ONLY', reason: 'essai_termine', read_only_since: T0, scope: 'ferme', required_plan: 'pro' } } },
    });
    await expect(make({ state: state({ plan: null, read_only_reason: 'aucun_droit', read_only_since: null }), scope: 'compte' }).policy.assertWritable(farm)).rejects.toMatchObject({
      response: { error: { details: { reason: 'aucun_droit', read_only_since: null, scope: 'compte' } } },
    });
    await expect(make({ state: state({ read_only_reason: 'abonnement_termine' }) }).policy.assertWritable(farm)).rejects.toMatchObject({ response: { error: { message: expect.stringContaining('abonnement est terminé') } } });
    await expect(make({ allowed: true }).policy.assertWritable(farm, 'rappel_fait')).resolves.toMatchObject({ allowed: true });
  });

  it('the reason falls back to aucun_droit when the state carries none', () => {
    expect(ReadOnlyPolicy.error({ allowed: false, via: 'refuse', scope: null, reason: null, read_only_since: null, required_plan: null }).getResponse()).toMatchObject({ error: { details: { reason: 'aucun_droit' } } });
  });
});

describe('ReadOnlyPolicy.assertCovered: TRIAL_ENFORCEMENT=on is refused while a channel writes without the policy (M-E3)', () => {
  it('on with an unwired channel: start-up refused, naming the channels; all wired, or off: accepted', () => {
    expect(() => ReadOnlyPolicy.assertCovered(true, { sync_push: false, inbound: true, connectors: false, ingest: true })).toThrow(/sync_push, connectors ecrivent sans passer par ReadOnlyPolicy/);
    expect(() => ReadOnlyPolicy.assertCovered(true, { sync_push: true, inbound: true, connectors: true, ingest: true })).not.toThrow();
    expect(() => ReadOnlyPolicy.assertCovered(false, { sync_push: false })).not.toThrow();
  });

  it('the capability flags of the code are all false until BE-03 and BE-05 wire their channels: the real start-up check refuses `on` today', () => {
    expect(() => ReadOnlyPolicy.assertCovered(true)).toThrow(/TRIAL_ENFORCEMENT=on refuse/);
    expect(() => make({}, true).policy.onModuleInit()).toThrow(/TRIAL_ENFORCEMENT=on refuse/);
    expect(() => make({}, false).policy.onModuleInit()).not.toThrow();
  });

  it('f-a: the multipart import is a channel of its own, not covered by the guard: named in the refusal while false; wired since DI-05', () => {
    expect(() => ReadOnlyPolicy.assertCovered(true, { sync_push: true, inbound: true, connectors: true, ingest: true, imports: false })).toThrow(/imports ecrivent sans passer par ReadOnlyPolicy/);
    expect(uncoveredChannels()).not.toContain('imports');
  });

  it('a replay accepted inside the window is journaled (scope and window, no personal data)', async () => {
    const { policy } = make({});
    const log = jest.spyOn((policy as unknown as { logger: { log: (m: string) => void } }).logger, 'log').mockImplementation(() => undefined);
    await policy.decide({ farm }, 'ecriture', { replay: true, ...at('2026-12-10T01:00:00Z') });
    expect(log).toHaveBeenCalledWith(expect.stringMatching(/rejeu accepte.*ferme.*72 h/));
  });
});
