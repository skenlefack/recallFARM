/**
 * BB-01, DEPENDS ON MIGRATION 028 (donnees-interop, to come): `trial_grants.phone_hmac` and `email_hmac` become nullable (CHECK num_nonnulls >= 1).
 * Until then these tests FAIL (NOT NULL violation, 23502): that is intended, not a skip. Rule (orchestrator): a fingerprint is written and checked
 * only for a PROVEN identifier; one proven identifier is enough for a trial.
 */
import { DataSource } from 'typeorm';
import { reloadConfig } from '../src/config';
import { TrialService } from '../src/billing/trial.service';
import { bootSecStack, SecStack } from './sec-paiement-boot';

let s: SecStack;
let trials: TrialService;
let ds: DataSource;
beforeAll(async () => {
  process.env.TRIAL_HASH_PEPPER = Buffer.alloc(40, 9).toString('base64');
  s = await bootSecStack();
  trials = s.app.get(TrialService);
  ds = s.app.get(DataSource);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_HASH_PEPPER;
  reloadConfig();
  await s?.close();
});

describe('one proven identifier is enough (needs migration 028)', () => {
  it('number proven, no address: trial written, email_hmac NULL; the same number on another account is refused', async () => {
    const w = await s.login('+237691280001');
    const r = await ds.transaction((m) => trials.startTrial({ id: w.id, phone: '+237691280001', email: null, country: 'CM' }, 'otp_verify', m));
    expect(r.outcome).toBe('essai_demarre');
    const g = (await s.db.query(`SELECT phone_hmac, email_hmac FROM trial_grants WHERE user_id = $1`, [w.id])).rows[0];
    expect(g.phone_hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(g.email_hmac).toBeNull();
    const w2 = await s.login('+237691280002');
    expect(await ds.transaction((m) => trials.startTrial({ id: w2.id, phone: '+237691280001', email: null, country: 'CM' }, 'otp_verify', m))).toEqual({ outcome: 'essai_deja_utilise' });
  });

  it('two accounts with no address and different numbers both get their trial', async () => {
    const a = await s.login('+237691280003');
    const b = await s.login('+237691280004');
    expect((await ds.transaction((m) => trials.startTrial({ id: a.id, phone: '+237691280003', country: 'CM' }, 'otp_verify', m))).outcome).toBe('essai_demarre');
    expect((await ds.transaction((m) => trials.startTrial({ id: b.id, phone: '+237691280004', country: 'CM' }, 'otp_verify', m))).outcome).toBe('essai_demarre');
  });
});
