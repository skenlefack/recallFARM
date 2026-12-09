import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { trialEmailKey, trialFingerprint } from '../common/security/signup-identity';
import { Subscription } from '../database/entities';
import { trialWindow } from '../params/engine/entitlements';
import { ParamsService } from '../params/params.service';
import { EntitlementsService, TrialState, trialStateOf } from './entitlements.service';
import { trialPeppers } from './trial-fingerprints';

/**
 * Who gets a trial. Only `id` and `country` are read: the number, the address and what is proven of them come from the account row read under lock
 * (`phone` and `email` are accepted for the callers' convenience and IGNORED: a value chosen by the caller must never decide an eligibility).
 */
export interface TrialUser {
  id: string;
  /** ISO 3166-1 alpha-2: the country pack gives the trial, its length and the time zone. */
  country: string;
  /** Ignored (read from the account row). */
  phone?: string;
  /** Ignored (read from the account row). */
  email?: string | null;
}

/** The three triggers of a trial (contract x-trial-start): e-mail confirmation, code verification, `POST /v1/me/trial`. */
export type TrialSource = 'email_verify' | 'otp_verify' | 'me_trial';
const SOURCES: readonly TrialSource[] = ['email_verify', 'otp_verify', 'me_trial'];

/**
 * Outcome of `startTrial` (contract x-trial-start.outcomes):
 *  - `essai_demarre`: written (or still running for this very account: `already: true`), with its `last_day`;
 *  - `essai_deja_utilise`: a fingerprint is already in `trial_grants` (number or address), this account's trial is over, or it holds a paid subscription
 *    that is still running: read-only if nothing else pays, payment proposed;
 *  - `essai_indisponible` + `reason`: no usable `trial` object for the country, no PROVEN identifier, an unknown account or an impossible window (logged):
 *    read-only until payment. A refusal is an outcome, never an exception. A missing or invalid pepper is NOT an outcome: it THROWS (operating error).
 */
export type StartTrialResult =
  | { outcome: 'essai_demarre'; already: boolean; subscription_id: string; last_day: string; trial: TrialState }
  | { outcome: 'essai_deja_utilise' }
  | { outcome: 'essai_indisponible'; reason: TrialUnavailableReason };

/** Why no trial is available (contract TrialUnavailableErrorView): no `trial` object for the country, no PROVEN identifier, an unknown account, an impossible window. */
export type TrialUnavailableReason = 'pays_sans_essai' | 'aucun_identifiant_prouve' | 'compte_inconnu' | 'fenetre_impossible';

/** What `recordProof` did (identifiers only in the journal, never a number or an address). */
export type RecordProofResult = 'ecrite' | 'deja_ecrite' | 'sans_essai' | 'conflit' | 'indisponible';

/** A paid subscription row is running while it is neither suspended nor closed and its period, or its grace, has not ended (annexe A, A2). */
function paidRunning(s: { status: string; expires_at: Date | null; grace_until: Date | null }, now: Date): boolean {
  if (s.status === 'suspendu' || s.status === 'cloture') return false;
  return s.expires_at === null || now < s.expires_at || (s.grace_until !== null && now < s.grace_until);
}
const asDate = (v: unknown): Date | null => (v ? new Date(v as string | Date) : null);

/** The trial (D-11 point 3, ADR-018): the only path that writes one. */
@Injectable()
export class TrialService {
  private readonly logger = new Logger('Trial');

  constructor(
    private readonly params: ParamsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /**
   * Starts the trial of [user] INSIDE the caller's transaction [m] (the one that creates the account or confirms the address): it becomes visible
   * with the caller's COMMIT. Race-safe: the account row is locked, and `trial_grants` is written with ON CONFLICT DO NOTHING on the fingerprint
   * uniques, so two simultaneous confirmations never give two trials. ONE `trial_grants` row per fingerprint (HMAC-SHA256 with a pepper outside the
   * repository, `hash_key_id`; no number and no address in clear); refused when the number OR the address already had one (every active key is
   * checked, the current one writes). The number and the address are those of the locked account row, and a fingerprint is written and checked only
   * for a PROVEN one (`phone_verified_at`, `email_verified_at`); the other column stays NULL (migration 028) and `recordProof` fills it when it is
   * proven later. The trial is the account's `subscriptions` row (an ended paid one is converted): `status = 'essai'`, plan and quotas from the country
   * pack, end at midnight of the country at the end of the day "start date + duration_days" (annexe B). Idempotent for the account whose trial still runs.
   * Eligibility, in the words of the contract (x-trial-start.eligibility 0.5.0), ALL of: (1) a `trial` object resolved for the account's country;
   * (2) no `trial_grants` row of THIS account (user_id), whatever its identifiers became; (3) no `trial_grants` row for the fingerprint of a PROVEN
   * identifier of the account (number if phone_verified_at, address if email_verified_at; every active key of hash_key_id); (4) no trial on the
   * account's `subscriptions` row (status essai: still running for this account = idempotent essai_demarre `already`; over, or without its
   * trial_grants row = essai_deja_utilise); (5) no paid subscription running (an ended one, period and grace over, does not forbid the trial).
   */
  async startTrial(user: TrialUser, source: TrialSource, m: EntityManager, now = new Date()): Promise<StartTrialResult> {
    if (!SOURCES.includes(source)) throw new Error(`startTrial : source inconnue "${String(source)}" (${SOURCES.join(', ')})`);
    const peppers = trialPeppers();
    // A missing or invalid pepper is an operating error, never an outcome, so the account is not left without a trial by mistake: POST /v1/me/trial
    // answers 500 (logged); POST /v1/auth/otp/verify and /v1/auth/email/verify absorb it in guardedTrial (savepoint rolled back, logged and counted in
    // rf_trial_failures_total, the account is created without a trial and the route answers its usual success).
    if (!peppers) throw new Error('startTrial : TRIAL_HASH_PEPPER absent ou invalide (base64 strict de 32 octets au moins, voir README)');
    const trial = this.params.trial(await this.params.resolveBase(user.country));
    if (!trial) return { outcome: 'essai_indisponible', reason: 'pays_sans_essai' };
    const tz = await this.params.countryTimezone(user.country);
    const win = trialWindow({ started_at: now.toISOString(), duration_days: trial.duration_days, timezone: tz });
    if ('error' in win) {
      this.logger.error(`essai ${trial.code} : fenetre impossible (${win.error}, fuseau ${tz})`);
      return { outcome: 'essai_indisponible', reason: 'fenetre_impossible' };
    }
    // The account row is the lock of this account (two simultaneous calls run one after the other) AND the only source of its identifiers.
    const owner: Array<{ phone: string; email: string | null; phone_proven: boolean; email_proven: boolean }> = await m.query(
      `SELECT phone, email, (phone_verified_at IS NOT NULL) AS phone_proven, (email_verified_at IS NOT NULL) AS email_proven FROM users WHERE id = $1 FOR UPDATE`,
      [user.id],
    );
    if (!owner[0]) return { outcome: 'essai_indisponible', reason: 'compte_inconnu' };
    // A fingerprint is written and checked only for a PROVEN identifier; neither proven: no trial, no error.
    const phone = owner[0].phone_proven && owner[0].phone ? owner[0].phone : null;
    const emailKey = owner[0].email_proven && owner[0].email ? trialEmailKey(owner[0].email) : null;
    if (!phone && !emailKey) return { outcome: 'essai_indisponible', reason: 'aucun_identifiant_prouve' };
    const fingerprints = (pepper: Buffer) => ({
      phone: phone ? trialFingerprint('phone', phone, pepper) : null,
      email: emailKey ? trialFingerprint('email', emailKey, pepper) : null,
    });

    const rows: Array<Record<string, unknown>> = await m.query(`SELECT * FROM subscriptions WHERE account_type = 'user' AND account_id = $1`, [user.id]);
    const own = rows[0];
    if (own) {
      const expires = asDate(own.expires_at);
      if (own.status === 'essai') {
        const grant: Array<{ id: string }> = await m.query(`SELECT id FROM trial_grants WHERE user_id = $1 LIMIT 1`, [user.id]);
        // Eligibility (4): this very trial, still running (with its grant row): idempotent essai_demarre. Over, or without its grant row: essai_deja_utilise.
        if (grant[0] && own.trial_code && expires && now < expires) {
          const state = trialStateOf({ ...own, started_at: asDate(own.started_at), expires_at: expires } as unknown as Subscription, tz, now);
          return { outcome: 'essai_demarre', already: true, subscription_id: own.id as string, last_day: state.last_day, trial: state };
        }
        return { outcome: 'essai_deja_utilise' };
      }
      // Eligibility (5) of x-trial-start.eligibility 0.5.0: no paid subscription running. An ended one (period and grace over) does not forbid the
      // trial; a suspended or closed row is not running either (paidRunning, annexe A, A2). Conditions (2) and (3) are checked below, for every row.
      if (paidRunning({ status: own.status as string, expires_at: expires, grace_until: asDate(own.grace_until) }, now)) return { outcome: 'essai_deja_utilise' };
    }
    // Eligibility (2): the account already had a trial (its own grant row), whatever its identifiers became since (a number or address changed is no new trial).
    const mine: unknown[] = await m.query(`SELECT 1 FROM trial_grants WHERE user_id = $1 LIMIT 1`, [user.id]);
    if (mine.length) return { outcome: 'essai_deja_utilise' };
    // Eligibility (3): no grant row for the fingerprint of a PROVEN identifier, under every active key.
    for (const p of peppers) {
      const f = fingerprints(p.pepper);
      const hit: Array<{ id: string }> = await m.query(`SELECT id FROM trial_grants WHERE hash_key_id = $1 AND (phone_hmac = $2 OR email_hmac = $3) LIMIT 1`, [p.id, f.phone, f.email]);
      if (hit[0]) return { outcome: 'essai_deja_utilise' };
    }
    const f = fingerprints(peppers[0].pepper);
    const inserted: Array<{ id: string }> = await m.query(
      `INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, user_id, trial_code, source, granted_at) VALUES ($1, $2, $3, $4, $5, $6, $7)
       ON CONFLICT DO NOTHING RETURNING id`,
      [f.phone, f.email, peppers[0].id, user.id, trial.code, source, now],
    );
    // Another account won the race on the same number or address (the unique fingerprint): nothing written, the caller's transaction goes on.
    if (!inserted[0]) return { outcome: 'essai_deja_utilise' };
    const written: Array<{ id: string }> = own
      ? await m.query(
          `UPDATE subscriptions SET plan = $2, period = 'mensuel', status = 'essai', trial_code = $3, started_at = $4, expires_at = $5, grace_until = NULL,
                  price_minor = NULL, currency = NULL, payment_provider = NULL, updated_at = now() WHERE id = $1 RETURNING id`,
          [own.id, trial.plan, trial.code, now, win.expires_at],
        )
      : await m.query(
          `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at, grace_until)
           VALUES ('user', $1, $2, 'mensuel', 'essai', $3, $4, $5, NULL) RETURNING id`,
          [user.id, trial.plan, trial.code, now, win.expires_at],
        );
    // Inside the caller's transaction: the cache is forgotten now and once more shortly after (the COMMIT is the caller's).
    this.entitlements.invalidateSoon('user', user.id);
    const state: TrialState = {
      code: trial.code, plan: trial.plan, duration_days: trial.duration_days, started_at: now.toISOString(), expires_at: win.expires_at, last_day: win.last_day, timezone: tz,
    };
    return { outcome: 'essai_demarre', already: false, subscription_id: written[0].id, last_day: win.last_day, trial: state };
  }

  /**
   * Late proof (contract x-trial-start.fingerprints.later_proof): the number (or the address) of [userId] has just been proven (code, `me/email` link,
   * reset by e-mail), in the transaction [m] of that proof, AFTER `phone_verified_at` / `email_verified_at` is set. Writes the missing fingerprint of
   * the account's `trial_grants` row (`UPDATE ... WHERE <col> IS NULL`), with the key of that row. If the fingerprint already exists on another row
   * (UNIQUE), nothing is written, the trial in progress is kept, and the journal says so (identifiers only). Never throws for a refusal.
   */
  async recordProof(userId: string, kind: 'phone' | 'email', m: EntityManager): Promise<RecordProofResult> {
    const peppers = trialPeppers();
    if (!peppers) throw new Error('recordProof : TRIAL_HASH_PEPPER absent ou invalide (erreur d exploitation)');
    const col = kind === 'phone' ? 'phone_hmac' : 'email_hmac';
    const grant: Array<{ id: string; hash_key_id: string; phone_hmac: string | null; email_hmac: string | null }> = await m.query(
      `SELECT id, hash_key_id, phone_hmac, email_hmac FROM trial_grants WHERE user_id = $1 ORDER BY granted_at LIMIT 1 FOR UPDATE`,
      [userId],
    );
    if (!grant[0]) return 'sans_essai';
    if (grant[0][col] !== null) return 'deja_ecrite';
    // The row keeps ONE key for both columns: the fingerprint is computed with the key of the row, which must still be configured.
    const pepper = peppers.find((p) => p.id === grant[0].hash_key_id);
    if (!pepper) {
      this.logger.error(`preuve tardive non enregistree : la cle ${grant[0].hash_key_id} de l'essai de ${userId} n'est plus configuree`);
      return 'indisponible';
    }
    const u: Array<{ value: string | null }> = await m.query(`SELECT ${kind === 'phone' ? 'phone' : 'email'} AS value FROM users WHERE id = $1`, [userId]);
    const value = kind === 'phone' ? u[0]?.value : u[0]?.value ? trialEmailKey(u[0].value) : null;
    if (!value) return 'indisponible';
    const fp = trialFingerprint(kind, value, pepper.pepper);
    // The duplicate is looked for under EVERY active key, like at the start: the same number may have been fingerprinted under another key.
    for (const p of peppers) {
      const dup: Array<{ id: string }> = await m.query(`SELECT id FROM trial_grants WHERE id <> $1 AND hash_key_id = $2 AND ${col} = $3 LIMIT 1`, [grant[0].id, p.id, trialFingerprint(kind, value, p.pepper)]);
      if (dup[0]) {
        this.logger.warn(`preuve tardive (${kind}) du compte ${userId} : empreinte deja presente sur un autre essai (cle ${p.id}), rien n'est ecrit ; l'essai en cours est garde`);
        return 'conflit';
      }
    }
    await m.query('SAVEPOINT rf_trial_proof');
    try {
      await m.query(`UPDATE trial_grants SET ${col} = $2, updated_at = now() WHERE id = $1 AND ${col} IS NULL`, [grant[0].id, fp]);
    } catch (e) {
      if ((e as { code?: string }).code !== '23505') throw e;
      await m.query('ROLLBACK TO SAVEPOINT rf_trial_proof');
      this.logger.warn(`preuve tardive (${kind}) du compte ${userId} : empreinte deja presente sur un autre essai, rien n'est ecrit ; l'essai en cours est garde`);
      return 'conflit';
    }
    await m.query('RELEASE SAVEPOINT rf_trial_proof');
    return 'ecrite';
  }
}
