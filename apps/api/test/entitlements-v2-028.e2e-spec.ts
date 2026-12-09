/**
 * BB-01 on migration 028 (`trial_grants.phone_hmac` / `email_hmac` nullable, CHECK num_nonnulls >= 1): a fingerprint is written and checked only for a
 * PROVEN identifier, one proven identifier is enough, and a late proof fills the missing fingerprint (`recordProof`). Scenario S-16 of the contract.
 */
import { DataSource } from 'typeorm';
import { reloadConfig } from '../src/config';
import { TrialService } from '../src/billing/trial.service';
import { bootSecStack, SecStack, Who } from './sec-paiement-boot';

let s: SecStack;
let trials: TrialService;
let ds: DataSource;
let n = 0;
beforeAll(async () => {
  process.env.TRIAL_HASH_PEPPER = Buffer.alloc(40, 9).toString('base64');
  // Accounts created by login start without a trial: these suites start it themselves through TrialService (see SecStackOptions).
  s = await bootSecStack({}, { loginWithoutTrial: true });
  trials = s.app.get(TrialService);
  ds = s.app.get(DataSource);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_HASH_PEPPER;
  reloadConfig();
  await s?.close();
});

const phone = () => `+23769128${String(++n).padStart(4, '0')}`;
const start = (w: Who, source: 'email_verify' | 'otp_verify' | 'me_trial' = 'otp_verify') => ds.transaction((m) => trials.startTrial({ id: w.id, country: 'CM' }, source, m));
const proof = (w: Who, kind: 'phone' | 'email') => ds.transaction((m) => trials.recordProof(w.id, kind, m));
const grant = async (w: Who) => (await s.db.query(`SELECT phone_hmac, email_hmac, hash_key_id FROM trial_grants WHERE user_id = $1`, [w.id])).rows[0];
const setUser = (w: Who, set: string, ...args: unknown[]) => s.db.query(`UPDATE users SET ${set} WHERE id = $1`, [w.id, ...args]);

describe('one proven identifier is enough', () => {
  it('number proven, no address: trial written, email_hmac NULL; the same number on another account is refused', async () => {
    const p = phone();
    const w = await s.login(p);
    expect((await start(w)).outcome).toBe('essai_demarre');
    const g = await grant(w);
    expect(g.phone_hmac).toMatch(/^[0-9a-f]{64}$/);
    expect(g.email_hmac).toBeNull();
    await setUser(w, 'phone = $2', phone()); // the first account leaves with another number
    const w2 = await s.login(phone());
    await setUser(w2, 'phone = $2', p);
    expect(await start(w2)).toEqual({ outcome: 'essai_deja_utilise' });
  });

  it('two accounts with no address and different numbers both get their trial (no shared sentinel)', async () => {
    const a = await s.login(phone());
    const b = await s.login(phone());
    expect((await start(a)).outcome).toBe('essai_demarre');
    expect((await start(b)).outcome).toBe('essai_demarre');
  });

  it('address proven, number not: phone_hmac NULL; the address is refused for another account (case and +tag folded)', async () => {
    const w = await s.login(phone());
    await setUser(w, `email = 'Adresse.Seule+x@Example.CM', email_verified_at = now(), phone_verified_at = NULL`);
    expect((await start(w, 'email_verify')).outcome).toBe('essai_demarre');
    const g = await grant(w);
    expect(g.phone_hmac).toBeNull();
    expect(g.email_hmac).toMatch(/^[0-9a-f]{64}$/);
    const w2 = await s.login(phone());
    await setUser(w2, `email = 'adresse.seule@example.cm', email_verified_at = now()`);
    expect(await start(w2, 'email_verify')).toEqual({ outcome: 'essai_deja_utilise' });
  });
});

describe('S-16: a third party registers with the number of a victim', () => {
  it('the third party confirms with his own address and the victim number P (unproven): essai_demarre with phone_hmac NULL; the victim then creates her account with P and gets her trial', async () => {
    const P = phone();
    const thief = await s.login(phone());
    await setUser(thief, `phone = $2, phone_verified_at = NULL, email = 'tiers@example.cm', email_verified_at = now()`, P);
    expect((await start(thief, 'email_verify')).outcome).toBe('essai_demarre');
    expect((await grant(thief)).phone_hmac).toBeNull();
    // the account of the third party is deleted by the support: its number is free again
    await setUser(thief, 'phone = $2', phone());
    const victim = await s.login(P);
    expect((await start(victim)).outcome).toBe('essai_demarre');
    expect((await grant(victim)).phone_hmac).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('recordProof (later proof)', () => {
  it('the number proven later fills phone_hmac once with the key of the row; a second call changes nothing; no trial: sans_essai', async () => {
    const w = await s.login(phone());
    await setUser(w, `email = 'tardive@example.cm', email_verified_at = now(), phone_verified_at = NULL`);
    expect(await proof(w, 'phone')).toBe('sans_essai');
    expect((await start(w, 'email_verify')).outcome).toBe('essai_demarre');
    const before = await grant(w);
    expect(before.phone_hmac).toBeNull();
    await setUser(w, 'phone_verified_at = now()');
    expect(await proof(w, 'phone')).toBe('ecrite');
    const after = await grant(w);
    expect(after.phone_hmac).toMatch(/^[0-9a-f]{64}$/);
    expect([after.email_hmac, after.hash_key_id]).toEqual([before.email_hmac, before.hash_key_id]);
    expect(await proof(w, 'phone')).toBe('deja_ecrite');
    expect(await proof(w, 'email')).toBe('deja_ecrite');
  });

  it('the fingerprint already exists on another trial (UNIQUE): nothing is written, the trial in progress is kept, the transaction goes on', async () => {
    const Q = phone();
    const owner = await s.login(Q);
    expect((await start(owner)).outcome).toBe('essai_demarre'); // fingerprint of Q
    await setUser(owner, 'phone = $2', phone());
    const late = await s.login(phone());
    await setUser(late, `phone = $2, phone_verified_at = NULL, email = 'conflit@example.cm', email_verified_at = now()`, Q);
    expect((await start(late, 'email_verify')).outcome).toBe('essai_demarre');
    await setUser(late, 'phone_verified_at = now()');
    const r = await ds.transaction(async (m) => {
      const out = await trials.recordProof(late.id, 'phone', m);
      await m.query('SELECT 1'); // the caller's transaction is still usable after the conflict
      return out;
    });
    expect(r).toBe('conflit');
    expect((await grant(late)).phone_hmac).toBeNull();
    expect((await s.db.query(`SELECT status FROM subscriptions WHERE account_id = $1`, [late.id])).rows[0].status).toBe('essai');
  });

  it('the CHECK of 028: a trial row with no fingerprint at all cannot exist', async () => {
    await expect(s.db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, trial_code, source) VALUES (NULL, NULL, 'k1', 'essai_standard', 'otp_verify')`)).rejects.toThrow(/trial_grants/);
  });
});
