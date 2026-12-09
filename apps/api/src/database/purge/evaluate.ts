import { trialEmailKey, trialFingerprint } from '../../common/security/signup-identity';
import { isEmailAddress } from '../../common/text';
import { trialPeppers } from '../../billing/trial-fingerprints';
import { Db, rowsOf, Transactor } from './db';
import { ExclusionId, ExclusionReason, flagColumn, PURGE_CRITERIA } from './criteria';

/** Window of a recent bounce (`contact.recent_bounce` of rappels-email.spec.json) and of "synchronised / connected" in the report. */
export const RECENT_BOUNCE_DAYS = 30;
export const ACTIVITY_DAYS = 30;
/** Statuses of a run whose notice has been (or is being) sent: only those give an account its `notice_sent_at`. */
export const NOTICE_RUN_STATUSES: readonly string[] = ['preavis', 'attente', 'execution'];

/** Refusal because a configuration the criteria need is missing (never a silent weaker check). */
export class PurgeConfigError extends Error {}

/** What the criteria are evaluated against. */
export interface PurgeContext {
  /** TRIAL_GO_LIVE_AT: accounts created at or after it are never touched. */
  goLiveAt: Date;
  /** SIGNUP_CUTOVER_AT (e-mail rule of the notice), null when absent. */
  cutoverAt: Date | null;
  /** Plan codes retired from every pack that declares them (see `retiredPlanCodes`). */
  retiredPlans: readonly string[];
  now: Date;
}

/**
 * ACTIVITY DURING THE NOTICE (X-ACTIVE-DURING-NOTICE), the ONLY implementation (BE-14 reads it, never copies it). After [sinceExpr]: a trial started
 * (grant or trial subscription), a payment initiated, an export requested, or the number proven by a code for the first time (an invited or
 * imported account). A simple login does not count. `u` is the users alias.
 */
export function activeDuringNoticeSql(u: string, sinceExpr: string): string {
  return `(${sinceExpr} IS NOT NULL AND (
    EXISTS (SELECT 1 FROM trial_grants g WHERE g.user_id = ${u}.id AND g.granted_at > ${sinceExpr})
    OR EXISTS (SELECT 1 FROM subscriptions s WHERE s.account_type = 'user' AND s.account_id = ${u}.id AND s.trial_code IS NOT NULL AND s.created_at > ${sinceExpr})
    OR EXISTS (SELECT 1 FROM payments p WHERE p.payer_type = 'user' AND p.payer_id = ${u}.id AND p.created_at > ${sinceExpr})
    OR EXISTS (SELECT 1 FROM account_requests r WHERE r.user_id = ${u}.id AND r.type = 'export' AND r.requested_at > ${sinceExpr})
    OR EXISTS (SELECT 1 FROM export_jobs e WHERE e.requested_by = ${u}.id AND e.created_at > ${sinceExpr})
    OR (${u}.phone_verified_at IS NOT NULL AND ${u}.phone_verified_at > ${sinceExpr})))`;
}

/**
 * Has the account been active since [since] (the `notice_sent_at` of its purge item)? `false` when [since] is null (no notice sent: nothing to be
 * active during). Reads only; any `Db` (pg client, DataSource, EntityManager, transaction).
 */
export async function activeDuringNotice(db: Db, userId: string, since: Date | null): Promise<boolean> {
  if (!since) return false;
  const rows = rowsOf<{ active: boolean }>(
    await db.query(`SELECT ${activeDuringNoticeSql('u', '$2::timestamptz')} AS active FROM users u WHERE u.id = $1`, [userId, since]),
  );
  return rows[0]?.active === true;
}

const USER_PAYMENTS = `SELECT id FROM payments WHERE payer_type = 'user' AND payer_id = u.id`;
const USER_SUBS = `SELECT id FROM subscriptions WHERE account_type = 'user' AND account_id = u.id`;
const USER_FARMS = `SELECT id FROM farms WHERE owner_id = u.id`;

/** SQL of each exclusion on the alias `u` (and `n.since`); X-TRIAL adds the fingerprints in TypeScript (the pepper is not in the database). */
const FLAG_SQL: Record<ExclusionId, string> = {
  'X-PAY-ANY': `EXISTS (SELECT 1 FROM payments p WHERE ((p.payer_type = 'user' AND p.payer_id = u.id) OR p.phone = u.phone)
      AND NOT (p.status = 'echoue' AND p.updated_at < $5::timestamptz - make_interval(days => ${PURGE_CRITERIA.definitiveFailureDays})
               AND NOT EXISTS (SELECT 1 FROM payment_reconciliations r WHERE position(p.id::text in r.report::text) > 0)))`,
  'X-PAY-ORG': `EXISTS (SELECT 1 FROM payments p WHERE p.payer_type = 'organisation'
      AND (p.phone = u.phone OR p.created_by = u.id
           OR EXISTS (SELECT 1 FROM audit_log a WHERE a.entity = 'payment' AND a.entity_id = p.id AND a.actor_id = u.id)))`,
  'X-SUB-PRICE': `EXISTS (SELECT 1 FROM subscriptions s WHERE s.account_type = 'user' AND s.account_id = u.id AND s.price_minor IS NOT NULL)`,
  'X-SUB-PLAN': `EXISTS (SELECT 1 FROM subscriptions s WHERE s.account_type = 'user' AND s.account_id = u.id AND NOT (s.plan = ANY($3::text[])))`,
  'X-AUDIT-BILLING': `(EXISTS (SELECT 1 FROM audit_log a WHERE a.entity IN ('subscription', 'payment') AND a.actor_id = u.id)
      OR EXISTS (SELECT 1 FROM audit_log a WHERE a.entity = 'subscription' AND a.entity_id IN (${USER_SUBS}))
      OR EXISTS (SELECT 1 FROM audit_log a WHERE a.entity = 'payment' AND a.entity_id IN (${USER_PAYMENTS}))
      OR EXISTS (SELECT 1 FROM audit_log a WHERE a.entity IN ('subscription', 'payment')
                   AND (a.diff->>'payment_id' IN (SELECT id::text FROM (${USER_PAYMENTS}) q) OR a.diff->>'subscription_id' IN (SELECT id::text FROM (${USER_SUBS}) q))))`,
  'X-TRIAL': `EXISTS (SELECT 1 FROM trial_grants g WHERE g.user_id = u.id)`,
  'X-MEMBERSHIP': `EXISTS (SELECT 1 FROM memberships m WHERE m.user_id = u.id)`,
  'X-PLATFORM': `cardinality(u.platform_roles) > 0`,
  'X-FARM-ORG': `EXISTS (SELECT 1 FROM farms f WHERE f.owner_id = u.id AND f.organisation_id IS NOT NULL)`,
  'X-FARM-SHARED': `(EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (c.scope, c.organisation_id, c.farm_id) c.granted, c.revoked_at FROM consents c
                       WHERE c.user_id = u.id AND c.scope IN ('partage_organisation', 'partage_veterinaire', 'partage_prestataire')
                       ORDER BY c.scope, c.organisation_id, c.farm_id, c.created_at DESC, c.granted ASC, c.id DESC) l
                      WHERE l.granted AND l.revoked_at IS NULL)
      OR EXISTS (SELECT 1 FROM farms f JOIN memberships m ON jsonb_exists(m.farmer_scope, f.id::text) WHERE f.owner_id = u.id)
      OR EXISTS (SELECT 1 FROM import_jobs ij WHERE ij.created_by = u.id OR ij.farm_id IN (${USER_FARMS})
                   OR (ij.organisation_id IS NOT NULL AND (ij.rows @> jsonb_build_array(jsonb_build_object('phone', u.phone))
                                                           OR ij.rows @> jsonb_build_array(jsonb_build_object('user_id', u.id::text))))))`,
  'X-DELETION-PENDING': `EXISTS (SELECT 1 FROM account_requests r WHERE r.user_id = u.id AND r.type = 'suppression' AND r.status IN ('recue', 'en_cours'))`,
  'X-CREATED-AFTER-GO-LIVE': `u.created_at >= $2::timestamptz`,
  'X-ACTIVE-DURING-NOTICE': activeDuringNoticeSql('u', 'n.since'),
  'X-RESTORED': `EXISTS (SELECT 1 FROM account_purge_items i WHERE i.user_id = u.id AND i.status = 'exclu' AND i.reason = 'restaure')`,
};

/** The query of one batch: $1 ids, $2 go-live, $3 retired plans, $4 `since` per id (aligned), $5 now, $6 cutover. */
export const EVALUATION_SQL = `SELECT u.id, u.phone, u.email, u.created_at, (u.email_verified_at IS NOT NULL) AS email_proven, (u.phone_verified_at IS NOT NULL) AS phone_proven,
    (u.created_at < $2::timestamptz) AS i_created,
    (u.deleted_at IS NULL AND u.account_status <> 'cloture') AS i_alive,
    NOT EXISTS (SELECT 1 FROM subscriptions s WHERE s.account_type = 'user' AND s.account_id = u.id AND NOT (s.plan = ANY($3::text[]) AND s.price_minor IS NULL)) AS i_free,
    COALESCE(u.last_active_at >= $5::timestamptz - make_interval(days => ${ACTIVITY_DAYS}), false) AS connected,
    EXISTS (SELECT 1 FROM farms f WHERE f.owner_id = u.id AND f.deleted_at IS NULL) AS has_farms,
    EXISTS (SELECT 1 FROM reminders r JOIN farms f ON f.id = r.farm_id WHERE f.owner_id = u.id AND r.status IN ('a_venir', 'envoye') AND r.deleted_at IS NULL) AS has_open_reminders,
    ($6::timestamptz IS NOT NULL AND u.created_at < $6::timestamptz) AS before_cutover,
    EXISTS (SELECT 1 FROM outbound_messages o WHERE o.recipient_user_id = u.id AND o.channel = 'email' AND o.status = 'rebondi'
              AND o.queued_at > GREATEST($5::timestamptz - make_interval(days => ${RECENT_BOUNCE_DAYS}), u.email_verified_at)) AS bounced,
    ${PURGE_CRITERIA.exclusions.map((x) => `(${FLAG_SQL[x.id]}) AS ${flagColumn(x.id)}`).join(',\n    ')}
  FROM users u LEFT JOIN unnest($1::uuid[], $4::timestamptz[]) AS n(id, since) ON n.id = u.id
  WHERE u.id = ANY($1::uuid[])`;

export interface EvaluatedAccount {
  id: string;
  inScopeBase: boolean;
  /** Every exclusion that applies (the report counts them all; the reason of the item is the first, in the order of the specification). */
  flags: ExclusionId[];
  reason: ExclusionReason | null;
  connected: boolean;
  hasFarms: boolean;
  hasOpenReminders: boolean;
  smsEligible: boolean;
  emailEligible: boolean;
  /** The e-mail may date the notice (verified address); false for an unverified address that is still written to. */
  emailDatesNotice: boolean;
}

interface Row extends Record<string, unknown> {
  id: string;
  phone: string;
  email: string | null;
  i_created: boolean;
  i_alive: boolean;
  i_free: boolean;
  connected: boolean;
  has_farms: boolean;
  has_open_reminders: boolean;
  email_proven: boolean;
  phone_proven: boolean;
  before_cutover: boolean;
  bounced: boolean;
}

/** Plan codes retired from the packs: `retired: true` in every published pack version that declares the plan (a plan declared nowhere is NOT retired: it keeps its account out). */
export async function retiredPlanCodes(db: Db): Promise<string[]> {
  const rows = rowsOf<{ code: string; retired: boolean }>(
    await db.query(
      `SELECT o->>'code' AS code, COALESCE((o->>'retired')::boolean, false) AS retired
         FROM param_pack_versions v, jsonb_array_elements(v.content->'objects') o
        WHERE v.status = 'publie' AND o->>'kind' = 'plan'`,
    ),
  );
  const state = new Map<string, boolean>();
  for (const r of rows) state.set(r.code, (state.get(r.code) ?? true) && r.retired);
  return [...state].filter(([, retired]) => retired).map(([code]) => code).sort();
}

/** Accounts that synced in the last 30 days: ONE read of `sync_receipts` per pass (no index on it, so never one scan per batch). */
export async function syncedUserIds(db: Db, now: Date): Promise<Set<string>> {
  const rows = rowsOf<{ user_id: string }>(
    await db.query(`SELECT DISTINCT user_id FROM sync_receipts WHERE user_id IS NOT NULL AND created_at >= $1::timestamptz - make_interval(days => ${ACTIVITY_DAYS})`, [now]),
  );
  return new Set(rows.map((r) => r.user_id));
}

/** Items of a notice run that still wait for their first delivered notice (read only, by account): the `preavis_non_remis` category of the report. */
export async function noticeNotDelivered(db: Db, ids: string[]): Promise<Set<string>> {
  if (!ids.length) return new Set();
  const rows = rowsOf<{ user_id: string }>(
    await db.query(
      `SELECT DISTINCT i.user_id FROM account_purge_items i JOIN account_purge_runs r ON r.id = i.run_id
        WHERE i.user_id = ANY($1::uuid[]) AND r.status = ANY($2::text[]) AND i.status IN ('a_traiter', 'reporte') AND i.notice_sent_at IS NULL`,
      [ids, NOTICE_RUN_STATUSES],
    ),
  );
  return new Set(rows.map((r) => r.user_id));
}

/**
 * Evaluates the criteria for [ids] (reads only): inclusion, every exclusion, and the channels a notice could use. Used by the dry run (batches)
 * and by the per-account re-read (one id, under locks) so that the two can never disagree.
 */
export async function evaluateAccounts(db: Db, ids: string[], ctx: PurgeContext): Promise<EvaluatedAccount[]> {
  if (!ids.length) return [];
  const peppers = trialPeppers();
  if (!peppers) {
    throw new PurgeConfigError("TRIAL_HASH_PEPPER absent ou invalide : l'empreinte d'essai (X-TRIAL) ne peut pas etre verifiee, la purge ne tourne pas sans elle");
  }
  const sinceRows = rowsOf<{ user_id: string; notice_sent_at: Date }>(
    await db.query(
      `SELECT DISTINCT ON (i.user_id) i.user_id, i.notice_sent_at FROM account_purge_items i JOIN account_purge_runs r ON r.id = i.run_id
        WHERE i.user_id = ANY($1::uuid[]) AND i.notice_sent_at IS NOT NULL AND r.status = ANY($2::text[])
        ORDER BY i.user_id, i.notice_sent_at DESC`,
      [ids, NOTICE_RUN_STATUSES],
    ),
  );
  const sinceOf = new Map(sinceRows.map((r) => [r.user_id, new Date(r.notice_sent_at)]));
  const rows = rowsOf<Row>(await db.query(EVALUATION_SQL, [ids, ctx.goLiveAt, [...ctx.retiredPlans], ids.map((id) => sinceOf.get(id) ?? null), ctx.now, ctx.cutoverAt]));

  // X-TRIAL, fingerprints: the number or the address of the account (proven or not) is already in trial_grants, under any configured key.
  const trialHit = new Set<string>();
  for (const p of peppers) {
    const phones = new Map<string, string>();
    const mails = new Map<string, string>();
    for (const r of rows) {
      phones.set(trialFingerprint('phone', r.phone, p.pepper), r.id);
      const key = r.email ? trialEmailKey(r.email) : null;
      if (key) mails.set(trialFingerprint('email', key, p.pepper), r.id);
    }
    const hits = rowsOf<{ phone_hmac: string | null; email_hmac: string | null }>(
      await db.query(`SELECT phone_hmac, email_hmac FROM trial_grants WHERE hash_key_id = $1 AND (phone_hmac = ANY($2::text[]) OR email_hmac = ANY($3::text[]))`, [p.id, [...phones.keys()], [...mails.keys()]]),
    );
    for (const h of hits) {
      const a = h.phone_hmac ? phones.get(h.phone_hmac) : undefined;
      const b = h.email_hmac ? mails.get(h.email_hmac) : undefined;
      if (a) trialHit.add(a);
      if (b) trialHit.add(b);
    }
  }

  return rows.map((r): EvaluatedAccount => {
    const flags = PURGE_CRITERIA.exclusions.filter((x) => (x.id === 'X-TRIAL' && trialHit.has(r.id)) || r[flagColumn(x.id)] === true).map((x) => x.id);
    const first = PURGE_CRITERIA.exclusions.find((x) => flags.includes(x.id));
    return {
      id: r.id,
      inScopeBase: r.i_created && r.i_alive && r.i_free,
      flags,
      reason: first ? first.reason : null,
      connected: r.connected,
      hasFarms: r.has_farms,
      hasOpenReminders: r.has_open_reminders,
      smsEligible: r.phone_proven,
      // channels_rule 1.4.0: usable address (isEmailAddress, no recent bounce) that is proven, or unproven but of an account older than SIGNUP_CUTOVER_AT whose number is PROVEN (same rule as forgot, ADR-022).
      emailEligible: isEmailAddress(r.email) && !r.bounced && (r.email_proven || (r.before_cutover && r.phone_proven)),
      // 1.4.0 (delivery.rule): an e-mail to an unverified address leaves but never dates the notice (verified address only).
      emailDatesNotice: isEmailAddress(r.email) && !r.bounced && r.email_proven,
    };
  });
}

export type RecheckStatus = 'perimetre' | 'exclu' | 'reporte' | 'hors_perimetre';
export interface Recheck {
  status: RecheckStatus;
  reason: ExclusionReason | null;
  account: EvaluatedAccount | null;
}

/** Why an account is out of the perimeter without a reason of the closed list (deleted, closed, or unknown): the item would be `exclu` by the caller. */
function verdictOf(a: EvaluatedAccount, alive: boolean): Recheck {
  if (!alive) return { status: 'hors_perimetre', reason: null, account: a };
  if (a.reason) return { status: 'exclu', reason: a.reason, account: a };
  // I-FREE failing always shows as X-SUB-PRICE or X-SUB-PLAN; reaching here means the two disagree: never touch such an account.
  return a.inScopeBase ? { status: 'perimetre', reason: null, account: a } : { status: 'hors_perimetre', reason: null, account: a };
}

export const checkoutLockKey = (userId: string): string => `checkout:user:${userId}`;

/**
 * Re-reads ALL the criteria for ONE account under `users ... FOR UPDATE` and the billing advisory lock `checkout:<account>` (ADR-013), in one
 * transaction, as the erasure will (per_account_transaction). Lock busy (a checkout is running, or the row is locked): `reporte`, picked up by the
 * next pass. Writes nothing (the locks are released at the end of the transaction).
 */
export async function recheckAccount(db: Transactor, userId: string, ctx: PurgeContext): Promise<Recheck> {
  try {
    return await db.transaction(async (tx) => {
      await tx.query(`SET LOCAL lock_timeout = '2s'`);
      const row = rowsOf<{ id: string }>(await tx.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [userId]));
      if (!row.length) return { status: 'hors_perimetre' as const, reason: null, account: null };
      const lock = rowsOf<{ ok: boolean }>(await tx.query(`SELECT pg_try_advisory_xact_lock(hashtextextended($1, 0)) AS ok`, [checkoutLockKey(userId)]));
      if (!lock[0]?.ok) return { status: 'reporte' as const, reason: null, account: null };
      const [a] = await evaluateAccounts(tx, [userId], ctx);
      if (!a) return { status: 'hors_perimetre' as const, reason: null, account: null };
      const alive = rowsOf<{ alive: boolean }>(await tx.query(`SELECT (deleted_at IS NULL AND account_status <> 'cloture') AS alive FROM users WHERE id = $1`, [userId]))[0]?.alive === true;
      return verdictOf(a, alive);
    });
  } catch (e) {
    // 55P03 = lock_not_available (the row is held by a transaction that writes it): deferred like a busy checkout lock, never an error of the pass.
    if ((e as { code?: string }).code === '55P03') return { status: 'reporte', reason: null, account: null };
    throw e;
  }
}
