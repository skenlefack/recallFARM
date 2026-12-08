import { Injectable, Logger } from '@nestjs/common';
import { EntityManager } from 'typeorm';
import { trialEmailKey, trialFingerprint } from '../common/security/signup-identity';
import { Subscription } from '../database/entities';
import { trialWindow } from '../params/engine/entitlements';
import { ParamsService } from '../params/params.service';
import { EntitlementsService, TrialState, trialStateOf } from './entitlements.service';
import { trialPeppers } from './trial-fingerprints';

/** Who gets a trial: what the account holds, never a secret. */
export interface TrialUser {
  id: string;
  /** E.164. */
  phone: string;
  /** Address of the account, null when the account has none (mobile sign-up). */
  email?: string | null;
  /** ISO 3166-1 alpha-2: the country pack gives the trial, its length and the time zone. */
  country: string;
}

/** The three triggers of a trial (contract x-trial-start): e-mail confirmation (web), code verification (app, old apps), `POST /v1/me/trial`. */
export type TrialSource = 'email_verify' | 'otp_verify' | 'me_trial';
const SOURCES: readonly TrialSource[] = ['email_verify', 'otp_verify', 'me_trial'];

/**
 * Outcome of `startTrial` (contract x-trial-start.outcomes):
 *  - `essai_demarre`: written (or already held by this very account: `already: true`), with its `last_day`;
 *  - `essai_deja_utilise`: a fingerprint is already in `trial_grants` (number or address), or the account holds a subscription that is not this trial
 *    (a paid one): read-only if nothing else pays, payment proposed;
 *  - `essai_indisponible`: no usable `trial` object for the country, no pepper configured, an impossible window or an unknown account (logged): read-only
 *    until payment. Never an exception: creating an account is never blocked by the trial.
 */
export type StartTrialResult =
  | { outcome: 'essai_demarre'; already: boolean; subscription_id: string; last_day: string; trial: TrialState }
  | { outcome: 'essai_deja_utilise' }
  | { outcome: 'essai_indisponible' };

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
   * checked, the current one writes). The trial is the account's `subscriptions` row: `status = 'essai'`, plan and quotas from the country pack,
   * end at midnight of the country at the end of the day "start date + duration_days" (annexe B). Only a proven number and/or a proven address is fingerprinted (the other
   * column is NULL; the column constraint is relaxed by migration 028). Idempotent for the account that already holds this trial.
   */
  async startTrial(user: TrialUser, source: TrialSource, m: EntityManager, now = new Date()): Promise<StartTrialResult> {
    if (!SOURCES.includes(source)) throw new Error(`startTrial : source inconnue "${String(source)}" (${SOURCES.join(', ')})`);
    const peppers = trialPeppers();
    if (!peppers) {
      this.logger.error('essai non accorde : TRIAL_HASH_PEPPER absent ou trop court (32 octets au moins en base64, voir README)');
      return { outcome: 'essai_indisponible' };
    }
    const trial = this.params.trial(await this.params.resolveBase(user.country));
    if (!trial) return { outcome: 'essai_indisponible' };
    const tz = await this.params.countryTimezone(user.country);
    const win = trialWindow({ started_at: now.toISOString(), duration_days: trial.duration_days, timezone: tz });
    if ('error' in win) {
      this.logger.error(`essai ${trial.code} : fenetre impossible (${win.error}, fuseau ${tz})`);
      return { outcome: 'essai_indisponible' };
    }
    // The account row is the lock of this account: two simultaneous calls for it run one after the other.
    const owner: Array<{ id: string; phone_proven: boolean; email_proven: boolean }> = await m.query(
      `SELECT id, (phone_verified_at IS NOT NULL) AS phone_proven, (email_verified_at IS NOT NULL) AS email_proven FROM users WHERE id = $1 FOR UPDATE`,
      [user.id],
    );
    if (!owner[0]) return { outcome: 'essai_indisponible' };
    // A fingerprint is written and checked only for a PROVEN identifier (number: phone_verified_at, address: email_verified_at); the other
    // column stays NULL (a NULL never equals anything). Neither proven: no trial, no error.
    const emailKey = owner[0].email_proven && user.email ? trialEmailKey(user.email) : null;
    const phoneProven = owner[0].phone_proven;
    if (!phoneProven && !emailKey) return { outcome: 'essai_indisponible' };
    const fingerprints = (pepper: Buffer) => ({
      phone: phoneProven ? trialFingerprint('phone', user.phone, pepper) : null,
      email: emailKey ? trialFingerprint('email', emailKey, pepper) : null,
    });
    const rows: unknown[] = await m.query(`SELECT * FROM subscriptions WHERE account_type = 'user' AND account_id = $1`, [user.id]);
    const own = rows[0] as Subscription | undefined;
    if (own) {
      const grant: Array<{ id: string }> = await m.query(`SELECT id FROM trial_grants WHERE user_id = $1 LIMIT 1`, [user.id]);
      if (own.status === 'essai' && own.trial_code && grant[0]) {
        const state = trialStateOf({ ...own, started_at: own.started_at && new Date(own.started_at), expires_at: own.expires_at && new Date(own.expires_at) } as Subscription, tz, now);
        return { outcome: 'essai_demarre', already: true, subscription_id: own.id, last_day: state.last_day, trial: state };
      }
      return { outcome: 'essai_deja_utilise' };
    }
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
    const sub: Record<string, unknown> = (
      await m.query(
        `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at, grace_until)
         VALUES ('user', $1, $2, 'mensuel', 'essai', $3, $4, $5, NULL) RETURNING id`,
        [user.id, trial.plan, trial.code, now, win.expires_at],
      )
    )[0];
    this.entitlements.invalidate('user', user.id);
    const state: TrialState = {
      code: trial.code, plan: trial.plan, duration_days: trial.duration_days, started_at: now.toISOString(), expires_at: win.expires_at, last_day: win.last_day, timezone: tz,
    };
    return { outcome: 'essai_demarre', already: false, subscription_id: sub.id as string, last_day: win.last_day, trial: state };
  }
}
