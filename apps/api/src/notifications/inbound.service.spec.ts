import { DataSource } from 'typeorm';
import { AccessService } from '../common/access.service';
import { HealthEventsService } from '../health/health-events.service';
import { JournalService } from '../journal/journal.service';
import { ParamsService } from '../params/params.service';
import { ReadOnlyDecision, ReadOnlyPolicy } from '../billing/read-only/read-only.policy';
import { InboundService, READ_ONLY_INBOUND_DEFAULT, READ_ONLY_INBOUND_KEY } from './inbound.service';
import { MessagingService } from './messaging.service';

/**
 * BE-05 (ADR-018 M-2, D-11 point 6): the inbound channels (incoming SMS, USSD; generic routes and connectors) have no HTTP user, so the read-only rule is
 * applied here, on the rights of the FARM written to: confirming a reminder ("OK code") is the action `rappel_fait`, the USSD mortality an ordinary write.
 */
const FARM = { id: 'f1', owner_id: 'u-owner', organisation_id: null, country: 'CM' };
/** Farm columns returned with a reminder or a batch. */
const farmCols = { farm_id: FARM.id, owner_id: FARM.owner_id, organisation_id: FARM.organisation_id, country: FARM.country };
const USER = { id: 'u1', phone: '+237690000001', platform_roles: [], country: 'CM' };

const decision = (allowed: boolean): ReadOnlyDecision => ({
  allowed,
  via: allowed ? 'droits' : 'refuse',
  scope: 'ferme',
  reason: allowed ? null : 'essai_termine',
  read_only_since: null,
  required_plan: null,
});

function build(opts: { allow: (action: string) => boolean; i18n?: Record<string, string> }) {
  const query = jest.fn(async (sql: string) => {
    if (sql.includes('FROM reminders r')) return [{ id: 'r1', disease: 'rage', subject_ref: 'Rex', ...farmCols }];
    if (sql.includes('FROM batches b')) return [{ id: 'b1', name: 'Lot A', ...farmCols }];
    return [];
  });
  const ds = { query, getRepository: () => ({ findOne: async () => ({ ...USER, country: 'CM' }) }) } as unknown as DataSource;
  const health = { confirmReminder: jest.fn(async () => ({})) };
  const journal = { findBySubjectDate: jest.fn(async () => null), save: jest.fn(async () => ({ alerts: [] })) };
  const resolved = { objects: {}, i18n: { fr: opts.i18n ?? {} } };
  const params = {
    resolveBase: async () => resolved,
    contextCountry: async () => 'CM',
    label: (r: typeof resolved, code: string) => r.i18n.fr[code] ?? code,
  };
  const messaging = { send: jest.fn(async () => ({})) };
  const access = { farmIds: async () => ['f1'] };
  const policy = { decide: jest.fn(async (_t: unknown, action: string) => decision(opts.allow(action))) };
  const svc = new InboundService(
    ds,
    health as unknown as HealthEventsService,
    journal as unknown as JournalService,
    params as unknown as ParamsService,
    messaging as unknown as MessagingService,
    access as unknown as AccessService,
    policy as unknown as ReadOnlyPolicy,
  );
  return { svc, health, journal, policy, messaging };
}

const readOnly = (action: string) => action === 'rappel_fait';

describe('InboundService and ReadOnlyPolicy (BE-05)', () => {
  it('SMS "OK code" in read-only: decided as rappel_fait on the farm of the reminder, and confirmed', async () => {
    const { svc, health, policy } = build({ allow: readOnly });
    const r = await svc.handleSms('+237690000001', 'OK R123');
    expect(policy.decide).toHaveBeenCalledWith({ farm: FARM }, 'rappel_fait');
    expect(health.confirmReminder).toHaveBeenCalledTimes(1);
    expect(r).toMatchObject({ handled: true, reminder_id: 'r1' });
  });

  it('SMS "OK code" refused when the policy does not permit rappel_fait: nothing confirmed, short read-only reply', async () => {
    const { svc, health, messaging } = build({ allow: () => false });
    const r = await svc.handleSms('+237690000001', 'OK R123');
    expect(health.confirmReminder).not.toHaveBeenCalled();
    expect(r).toEqual({ handled: false, reminder_id: null, reply: `RecallFarm: ${READ_ONLY_INBOUND_DEFAULT}` });
    expect(messaging.send).toHaveBeenCalledWith(expect.objectContaining({ text: `RecallFarm: ${READ_ONLY_INBOUND_DEFAULT}`, reminder_id: null }));
  });

  it('USSD confirmation in read-only: passes as rappel_fait', async () => {
    const { svc, health, policy } = build({ allow: readOnly });
    const s = await svc.ussdScreen('s1', '+237690000001', ['2', 'r123']);
    expect(policy.decide).toHaveBeenCalledWith({ farm: FARM }, 'rappel_fait');
    expect(health.confirmReminder).toHaveBeenCalledWith(expect.objectContaining({ id: 'u1' }), 'r1', {}, 'ussd');
    expect(s).toEqual({ text: 'Merci, rappel rage confirmé.', end: true });
  });

  it('USSD confirmation refused: END with the short text, nothing confirmed', async () => {
    const { svc, health } = build({ allow: () => false });
    expect(await svc.ussdScreen('s1', '+237690000001', ['2', 'R123'])).toEqual({ text: READ_ONLY_INBOUND_DEFAULT, end: true });
    expect(health.confirmReminder).not.toHaveBeenCalled();
  });

  it('USSD mortality in read-only: refused as soon as the batch is chosen (ordinary write on its farm), the number is never asked, nothing written', async () => {
    const { svc, journal, policy } = build({ allow: readOnly });
    expect(await svc.ussdScreen('s1', '+237690000001', ['3'])).toEqual({ text: 'Quel lot ?\n1. Lot A', end: false });
    expect(policy.decide).not.toHaveBeenCalled();
    expect(await svc.ussdScreen('s1', '+237690000001', ['3', '1'])).toEqual({ text: READ_ONLY_INBOUND_DEFAULT, end: true });
    expect(await svc.ussdScreen('s1', '+237690000001', ['3', '1', '4'])).toEqual({ text: READ_ONLY_INBOUND_DEFAULT, end: true });
    expect(policy.decide).toHaveBeenCalledWith({ farm: FARM }, 'ecriture');
    expect(journal.save).not.toHaveBeenCalled();
  });

  it('USSD mortality with live rights: asked and written as before', async () => {
    const { svc, journal } = build({ allow: () => true });
    expect(await svc.ussdScreen('s1', '+237690000001', ['3', '1'])).toEqual({ text: 'Nombre de morts aujourd’hui (Lot A) :', end: false });
    expect(await svc.ussdScreen('s1', '+237690000001', ['3', '1', '4'])).toEqual({ text: '4 mort(s) enregistré(s) pour Lot A.', end: true });
    expect(journal.save).toHaveBeenCalledTimes(1);
  });

  it('the refusal text comes from the pack i18n key when the pack carries it', async () => {
    const { svc } = build({ allow: () => false, i18n: { [READ_ONLY_INBOUND_KEY]: 'Texte du pack.' } });
    expect(await svc.ussdScreen('s1', '+237690000001', ['3', '1'])).toEqual({ text: 'Texte du pack.', end: true });
  });

  it('reading screens never ask the policy (today reminders, menu)', async () => {
    const { svc, policy } = build({ allow: () => false });
    await svc.ussdScreen('s1', '+237690000001', []);
    await svc.ussdScreen('s1', '+237690000001', ['1']);
    expect(policy.decide).not.toHaveBeenCalled();
  });
});
