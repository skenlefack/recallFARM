/**
 * BB-04 (a), contract x-account-notices.tests (fragment inscription-essai 0.5.0): a 5-day trial -> 2 `trial_notice` rows (J-2, J0) then 1
 * `read_only_notice`, on PostgreSQL, through the e-mail simulator; two concurrent passes send once (advisory lock of the account, ADR-013);
 * TRIAL_ENFORCEMENT=off -> nothing journaled, `would_send` counted (Q-V3-01).
 */
import { reloadConfig } from '../src/config';
import { addDays, dateIn, zoneStartUtc } from '../src/common/dates';
import { EntitlementsService } from '../src/billing/entitlements.service';
import { AccountNoticesService } from '../src/billing/notices/account-notices.service';
import { MetricsService } from '../src/metrics/metrics.service';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const TZ = 'Africa/Douala';
const HOUR = 3_600_000;
let s: SecStack;
let notices: AccountNoticesService;
let ent: EntitlementsService;
let n = 0;

beforeAll(async () => {
  s = await bootSecStack();
  notices = s.app.get(AccountNoticesService);
  ent = s.app.get(EntitlementsService);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_ENFORCEMENT;
  reloadConfig();
  await s?.close();
});
const enforce = (v: 'on' | 'off') => {
  process.env.TRIAL_ENFORCEMENT = v;
  reloadConfig();
  ent.invalidateAll();
};
afterEach(() => enforce('off'));

/** An account with a verified address (or not) and a 5-day trial whose last day is today + 2 (local days of the country). */
async function trialAccount(verified = true): Promise<{ w: Who; today: string }> {
  const w = await s.login(`+23769140${String(++n).padStart(4, '0')}`);
  await s.db.query(`UPDATE users SET email = $2, email_verified_at = ${verified ? "now() - interval '1 day'" : 'NULL'} WHERE id = $1`, [w.id, `essai${n}@exemple.cm`]);
  const today = dateIn(new Date(), TZ);
  await s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at) VALUES ('user', $1, 'pro', 'mensuel', 'essai', 'essai_standard', $2, $3)`,
    [w.id, zoneStartUtc(addDays(today, -2), TZ), zoneStartUtc(addDays(today, 3), TZ)],
  );
  return { w, today };
}
const at9 = (day: string) => new Date(zoneStartUtc(day, TZ).getTime() + 9 * HOUR);
const rows = async (w: Who) =>
  (await s.db.query(`SELECT template_code, plan_offset, status, channel FROM outbound_messages WHERE recipient_user_id = $1 ORDER BY queued_at, plan_offset DESC`, [w.id])).rows;
const metric = async (template: string, outcome: string) =>
  Number((await s.app.get(MetricsService).registry.getSingleMetricAsString('rf_account_notices_total')).split('\n').find((l) => l.includes(`template="${template}"`) && l.includes(`outcome="${outcome}"`))?.split(' ').pop());

describe('x-account-notices (BB-04 a)', () => {
  it('enforcement on: a 5-day trial gives 2 trial_notice e-mails (J-2, J0) then 1 read_only_notice; two concurrent passes send once', async () => {
    const { w, today } = await trialAccount();
    enforce('on');
    await Promise.all([notices.run(at9(today)), notices.run(at9(today))]);
    expect(await rows(w)).toEqual([{ template_code: 'trial_notice', plan_offset: 2, status: 'envoye', channel: 'email' }]);
    await notices.run(at9(addDays(today, 1))); // J-1: no offset 1 in the pack
    await notices.run(at9(addDays(today, 2)));
    expect((await rows(w)).map((r: { plan_offset: number }) => r.plan_offset)).toEqual([2, 0]);
    // the trial ends: read-only (the same state as GET /v1/me under enforcement), one read_only_notice, never twice
    await s.db.query(`UPDATE subscriptions SET expires_at = now() - interval '1 hour' WHERE account_id = $1`, [w.id]);
    ent.invalidateAll();
    expect((await s.http.get('/v1/me').set(as(w))).body.entitlements).toMatchObject({ read_only: true, read_only_reason: 'essai_termine' });
    await Promise.all([notices.run(new Date()), notices.run(new Date())]);
    await notices.run(new Date());
    const all = await rows(w);
    expect(all.map((r: { template_code: string }) => r.template_code)).toEqual(['trial_notice', 'trial_notice', 'read_only_notice']);
    expect(all[2]).toMatchObject({ plan_offset: null, channel: 'email' });
  });

  it('an address that is not verified: nothing journaled, even under enforcement', async () => {
    const { w, today } = await trialAccount(false);
    enforce('on');
    await notices.run(at9(today));
    expect(await rows(w)).toEqual([]);
  });

  it('enforcement off (Q-V3-01): nothing sent nor journaled, would_send counted once per notice', async () => {
    const { w, today } = await trialAccount();
    const before = await metric('trial_notice', 'would_send');
    const r = await notices.run(at9(today));
    await notices.run(at9(today));
    expect(r.enforcement).toBe('off');
    expect(await rows(w)).toEqual([]);
    expect((await metric('trial_notice', 'would_send')) - before).toBe(1);
  });
});
