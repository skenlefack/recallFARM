import { Injectable, Logger } from '@nestjs/common';
import { SignJWT } from 'jose';
import { DataSource } from 'typeorm';
import { AccessService } from '../common/access.service';
import { isTimeZone } from '../common/dates';
import { Errors } from '../common/errors';
import { KeysService } from '../common/keys.service';
import { dbOf } from '../common/tx-context';
import { config } from '../config';
import { Farm, Subscription } from '../database/entities';
import { EntitlementGrant, EntitlementState, EntitlementStatus, entitlementState, parseInstant, ReadOnlyReason, writeDecisions } from '../params/engine/entitlements';
import { EntitlementPolicyInfo, ParamsService, PlanInfo, TrialInfo } from '../params/params.service';

/** A right of the reserve of the token (contract GrantClaimView): the engine's grant plus the features and quotas resolved at signature. */
export interface GrantClaim extends EntitlementGrant {
  kind: 'essai' | 'paye';
  state: 'en_cours' | 'suspendu' | 'cloture';
  expires_at: string | null;
  grace_until: string | null;
  features: string[];
  quotas: Record<string, number>;
}

/** Trial of the account (contract TrialStateView). */
export interface TrialState {
  code: string;
  plan: string;
  duration_days: number;
  started_at: string;
  expires_at: string;
  last_day: string;
  timezone: string;
}

/** Entitlements of an account, an organisation or a farm (contract EntitlementsView, ADR-018). */
export interface Entitlements {
  /** Effective plan; null when the account holds no right at all (read-only, reason `aucun_droit`). */
  plan: string | null;
  /** `gratuit` is deprecated: emitted only while TRIAL_ENFORCEMENT is off, to an account with no live right (behaviour unchanged). */
  status: EntitlementStatus | 'gratuit';
  read_only: boolean;
  read_only_since: string | null;
  read_only_reason: ReadOnlyReason | null;
  ends_at: string | null;
  expires_at: string | null;
  grace_until: string | null;
  features: string[];
  quotas: Record<string, number>;
  trial: TrialState | null;
  /** Reserve of distinct rights (at most 50), referenced by index. */
  grants: GrantClaim[];
  source: { account_type: 'user' | 'organisation' | 'none'; account_id: string | null };
  server_time: string;
  /** TRIAL_ENFORCEMENT at emission (contract 0.4.0): with `off` a client never reads these rights as read-only. */
  enforcement: 'off' | 'on';
  /** Indices of the account's own rights (writes without a farm, farms created offline). */
  account: number[];
  /** Rights of each farm of the perimeter (500 at most). */
  farms: Array<{ farm_id: string; grants: number[] }>;
  farms_truncated: boolean;
  allowed_actions: string[];
  token?: string;
}

export type AccountRef = { type: 'user' | 'organisation'; id: string };

/** What the rights of a farm depend on. */
export type FarmRights = Pick<Farm, 'owner_id' | 'organisation_id' | 'country'>;

/** Decision for a write, from the shared engine (annexe C) on the rights that govern the target. */
export interface WriteVerdict {
  scope: 'ferme' | 'organisation' | 'compte';
  allowed: boolean;
  state: EntitlementState;
  /** Replay window of the policy (hours) and actions permitted in read-only mode (`entitlement_policy`). */
  sync_drain_hours: number;
  allowed_actions: string[];
}

/** What a write is aimed at: a farm, an organisation or (without either) the account of the user. */
export type WriteScopeTarget =
  | { farm: FarmRights & { id: string } }
  | { organisation: { id: string; country: string } }
  | { user_id: string; country: string };

/** Reserve and perimeter limits of the contract (maxItems). */
const MAX_GRANTS = 50;
const MAX_ACCOUNT = 20;
const MAX_FARMS = 500;
/** Cache of the rights (ADR-018): 60 s, invalidated at payment and at the start of a trial. */
const CACHE_TTL_MS = 60_000;
const CACHE_MAX = 20_000;
const DAY_MS = 86_400_000;

/** Catalog of a country: plans (retired included), trial, policy and time zone of its packs. */
interface Catalog {
  plans: PlanInfo[];
  offered: PlanInfo[];
  trial: TrialInfo | null;
  policy: EntitlementPolicyInfo | null;
  timezone: string;
}

/** A right with its origin (the subscription row). */
interface GrantEntry {
  claim: GrantClaim;
  ref: AccountRef;
  sub: Subscription;
}

const key = (r: AccountRef): string => `${r.type}:${r.id}`;
const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);

/** Local date YYYY-MM-DD of an instant in a time zone (business dates, ENGINES.md section 6). */
export function localDate(ms: number, tz: string): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return `${p.year}-${p.month}-${p.day}`;
}

const dayNumber = (date: string): number => Date.parse(`${date}T00:00:00Z`) / DAY_MS;

/** Quotas counted per month (messages sent...) fall to 0 in read-only mode ("quotas d'envoi a 0", contract EntitlementsView). */
export function readOnlyQuotas(quotas: Record<string, number>): Record<string, number> {
  return Object.fromEntries(Object.entries(quotas).map(([k, v]) => [k, k.endsWith('_per_month') ? 0 : v]));
}

/** Every feature of the plans on offer (what the wildcard `*` stands for). */
function allFeatures(offered: readonly PlanInfo[]): string[] {
  return [...new Set(offered.flatMap((p) => p.features.filter((f) => f !== '*')))].sort();
}

/**
 * The right a subscription row gives, or null when it gives none: unknown plan, or a plan retired from the packs once the trial is enforced
 * (a right on a retired plan is never emitted, revue m-4). Features and quotas are resolved here (the phone holds no list, ecart E5): the
 * trial's own (quotas counted over the whole trial) for a trial on the plan of the pack's trial, those of the plan otherwise.
 */
export function grantOf(s: Subscription, cat: Pick<Catalog, 'plans' | 'offered' | 'trial'>, enforced: boolean): GrantClaim | null {
  const plan = cat.plans.find((p) => p.code === s.plan);
  if (!plan || (enforced && plan.retired === true)) return null;
  const kind = s.status === 'essai' ? 'essai' : 'paye';
  const own = kind === 'essai' && cat.trial && cat.trial.plan === plan.code ? cat.trial : null;
  const features = own ? [...own.features] : plan.features.includes('*') ? allFeatures(cat.offered) : [...plan.features];
  return {
    kind,
    plan: plan.code,
    rank: plan.rank,
    state: s.status === 'suspendu' || s.status === 'cloture' ? s.status : 'en_cours',
    expires_at: iso(s.expires_at),
    grace_until: kind === 'essai' ? null : iso(s.grace_until),
    features: features.sort(),
    quotas: { ...(own ? own.quotas : plan.quotas) },
  };
}

/** Accounts whose rights govern a farm: its owner and its organisation. */
export function farmRefs(farm: Pick<Farm, 'owner_id' | 'organisation_id'>): AccountRef[] {
  return [{ type: 'user', id: farm.owner_id }, ...(farm.organisation_id ? [{ type: 'organisation', id: farm.organisation_id } as AccountRef] : [])];
}

/** Feature gating (EF-ABO, RG-ABO-01, D-11): rights of an account, a farm or an organisation, signed for offline use (token v2). */
@Injectable()
export class EntitlementsService {
  private readonly logger = new Logger('Entitlements');
  /** Rights (subscription row or none) per account, 60 s. Only the write path (guard, ReadOnlyPolicy) reads through it. */
  private readonly cache = new Map<string, { at: number; sub: Subscription | null }>();

  private get db() {
    return dbOf(this.ds);
  }

  constructor(
    private readonly ds: DataSource,
    private readonly params: ParamsService,
    private readonly keys: KeysService,
    private readonly access: AccessService,
  ) {}

  /** Whether read-only mode is enforced (TRIAL_ENFORCEMENT=on). Off: rights are computed, nothing is blocked, existing accounts see no change. */
  get enforced(): boolean {
    return config().trialEnforcement;
  }

  /** Plans of a country (features, quotas, ranks): the account's country, never a coded one. Retired plans are included (history). */
  async planCatalog(country: string): Promise<PlanInfo[]> {
    return this.params.plans(await this.params.resolveBase(country));
  }

  private async catalog(country: string): Promise<Catalog> {
    const r = await this.params.resolveBase(country);
    return { plans: this.params.plans(r), offered: this.params.offeredPlans(r), trial: this.params.trial(r), policy: this.params.entitlementPolicy(r), timezone: await this.params.countryTimezone(country) };
  }

  // ---- Cache (60 s) ------------------------------------------------------------------------------------------------------------------

  /** Forgets the cached rights of an account: called at payment (activation, refund) and at the start of a trial. */
  invalidate(type: 'user' | 'organisation', id: string): void {
    this.cache.delete(key({ type, id }));
  }

  /**
   * Forgets the cached rights of an account now AND once more shortly after: called inside a transaction that has not committed yet (start of a trial),
   * a request between the two could otherwise cache the old row for 60 s.
   */
  invalidateSoon(type: 'user' | 'organisation', id: string): void {
    this.invalidate(type, id);
    setTimeout(() => this.invalidate(type, id), 2000).unref();
  }

  /** Forgets every cached right (tests, administration). */
  invalidateAll(): void {
    this.cache.clear();
  }

  /** Subscription rows of the accounts, through the 60 s cache (one query for the accounts not cached). */
  private async rowsCached(refs: readonly AccountRef[]): Promise<Subscription[]> {
    const now = Date.now();
    const missing = refs.filter((r) => {
      const c = this.cache.get(key(r));
      return !c || now - c.at >= CACHE_TTL_MS;
    });
    if (missing.length) {
      const found = await this.rowsOf(missing);
      if (this.cache.size + missing.length > CACHE_MAX) this.cache.clear();
      for (const r of missing) this.cache.set(key(r), { at: now, sub: found.find((s) => s.account_type === r.type && s.account_id === r.id) ?? null });
    }
    return refs.flatMap((r) => this.cache.get(key(r))?.sub ?? []);
  }

  private async rowsOf(refs: readonly AccountRef[]): Promise<Subscription[]> {
    if (!refs.length) return [];
    const rows: unknown[] = await this.db.query(
      `SELECT s.* FROM subscriptions s WHERE (s.account_type, s.account_id) IN (SELECT x.t, x.i::uuid FROM unnest($1::text[], $2::text[]) AS x(t, i))`,
      [refs.map((r) => r.type), refs.map((r) => r.id)],
    );
    return rows.map(rowToSub);
  }

  // ---- Building the view ---------------------------------------------------------------------------------------------------------------

  private entriesOf(subs: Subscription[], cat: Catalog): GrantEntry[] {
    const out: GrantEntry[] = [];
    for (const sub of subs) {
      const claim = grantOf(sub, cat, this.enforced);
      if (claim) out.push({ claim, ref: { type: sub.account_type as 'user' | 'organisation', id: sub.account_id }, sub });
    }
    return out;
  }

  private trialOf(entries: GrantEntry[], accountIdx: readonly number[], cat: Catalog): TrialState | null {
    for (const i of accountIdx) {
      const { sub } = entries[i];
      if (sub.status === 'essai' && sub.trial_code && sub.started_at && sub.expires_at && isTimeZone(cat.timezone)) return trialStateOf(sub, cat.timezone, sub.started_at);
    }
    return null;
  }

  /**
   * The view of a set of rights. [accountIdx] designates the rights that decide the top-level fields (annexe A). While TRIAL_ENFORCEMENT is
   * off, an account without a live right keeps its former visible behaviour (status `gratuit`, plan and features of the lowest plan, never read-only).
   */
  private assemble(entries: GrantEntry[], accountIdx: number[], farms: Entitlements['farms'], truncated: boolean, cat: Catalog, now: Date): Entitlements {
    const claims = entries.map((e) => e.claim);
    const state = entitlementState({ now, grants: accountIdx.map((i) => claims[i]) });
    const decisive = state.grant === null ? null : entries[accountIdx[state.grant]];
    const base = {
      trial: this.trialOf(entries, accountIdx, cat),
      grants: claims,
      server_time: now.toISOString(),
      enforcement: (this.enforced ? 'on' : 'off') as 'off' | 'on',
      account: accountIdx,
      farms,
      farms_truncated: truncated,
      allowed_actions: cat.policy?.read_only_allowed_actions ?? [],
    };
    if (state.read_only && !this.enforced) {
      // Former behaviour: the free plan (lowest rank of the packs), no end, never read-only.
      const free = cat.plans[0];
      return {
        ...base,
        plan: free?.code ?? null, status: 'gratuit', read_only: false, read_only_since: null, read_only_reason: null, ends_at: null, expires_at: null, grace_until: null,
        features: free ? (free.features.includes('*') ? allFeatures(cat.offered) : [...free.features].sort()) : [],
        quotas: free?.quotas ?? {},
        source: { account_type: 'none', account_id: null },
      };
    }
    const claim = decisive?.claim ?? null;
    return {
      ...base,
      plan: state.plan,
      status: state.status,
      read_only: state.read_only,
      read_only_since: state.read_only_since,
      read_only_reason: state.read_only_reason,
      ends_at: state.ends_at,
      expires_at: claim?.expires_at ?? null,
      grace_until: claim?.grace_until ?? null,
      features: claim ? [...claim.features] : [],
      quotas: claim ? (state.read_only ? readOnlyQuotas(claim.quotas) : { ...claim.quotas }) : {},
      source: decisive ? { account_type: decisive.ref.type, account_id: decisive.ref.id } : { account_type: 'none', account_id: null },
    };
  }

  private async countryOf(table: 'users' | 'organisations', id: string): Promise<string> {
    const rows: Array<{ country: string | null }> = await this.db.query(`SELECT country FROM ${table} WHERE id = $1`, [id]);
    if (!rows[0]?.country) throw Errors.notFound(table === 'users' ? 'Compte' : 'Organisation');
    return rows[0].country;
  }

  /** Accounts whose rights are the user's own: the user, then the organisations they belong to (an organisation pays for its members). */
  private async accountRefsOfUser(userId: string): Promise<AccountRef[]> {
    const orgs: Array<{ organisation_id: string }> = await this.db.query(
      `SELECT DISTINCT organisation_id FROM memberships WHERE user_id = $1 AND status = 'actif' AND deleted_at IS NULL ORDER BY organisation_id`,
      [userId],
    );
    const refs: AccountRef[] = [{ type: 'user', id: userId }, ...orgs.map((o): AccountRef => ({ type: 'organisation', id: o.organisation_id }))];
    return refs.slice(0, MAX_ACCOUNT);
  }

  /** Effective entitlements of a user: own subscription or a subscription of an organisation they belong to, with the rights of each farm of their perimeter. */
  async forUser(userId: string, withToken = true, now = new Date()): Promise<Entitlements> {
    const cat = await this.catalog(await this.countryOf('users', userId));
    const entries = this.entriesOf(await this.rowsOf(await this.accountRefsOfUser(userId)), cat);
    // The reserve starts with the account's own rights; each farm adds the rights of its owner and organisation, within MAX_GRANTS.
    const accountIdx = entries.map((_, i) => i);
    let farms: Entitlements['farms'] = [];
    let truncated = false;
    if (withToken) ({ farms, truncated } = await this.perimeter(userId, entries, cat));
    const e = this.assemble(entries, accountIdx, farms, truncated, cat, now);
    if (withToken) e.token = await this.sign(userId, e);
    return e;
  }

  /** Rights of the farms of the user's perimeter (owner and organisation of each farm), appended to [entries] up to the reserve limit. */
  private async perimeter(userId: string, entries: GrantEntry[], cat: Catalog): Promise<{ farms: Entitlements['farms']; truncated: boolean }> {
    const ids = await this.access.farmIds({ id: userId, phone: '', platform_roles: [] }, { includeOrgManaged: true });
    if (!ids.length) return { farms: [], truncated: false };
    const farmRows: Array<{ id: string; owner_id: string; organisation_id: string | null }> = await this.db.query(
      `SELECT id, owner_id, organisation_id FROM farms WHERE id = ANY($1::uuid[]) ORDER BY created_at, id`,
      [ids.slice(0, MAX_FARMS)],
    );
    const index = new Map<string, number>(entries.map((e, i) => [key(e.ref), i]));
    const wanted = new Map<string, AccountRef>();
    for (const f of farmRows) for (const r of farmRefs(f)) if (!index.has(key(r))) wanted.set(key(r), r);
    const extra = new Map(this.entriesOf(await this.rowsOf([...wanted.values()]), cat).map((e) => [key(e.ref), e]));
    const farms: Entitlements['farms'] = [];
    let truncated = ids.length > MAX_FARMS;
    for (const f of farmRows.slice(0, MAX_FARMS)) {
      const mine = farmRefs(f);
      const fresh = mine.filter((r) => !index.has(key(r)) && extra.has(key(r)));
      if (entries.length + fresh.length > MAX_GRANTS) {
        // No room left in the reserve: this farm is left out, and the client treats an absent farm it does not own as "the server decides" (C2).
        truncated = true;
        continue;
      }
      for (const r of fresh) {
        index.set(key(r), entries.length);
        entries.push(extra.get(key(r))!);
      }
      farms.push({ farm_id: f.id, grants: mine.flatMap((r) => (index.has(key(r)) ? [index.get(key(r))!] : [])) });
    }
    return { farms, truncated };
  }

  /** Entitlements governing a farm: the owner's subscription or the farm organisation's subscription. */
  async forFarm(farm: FarmRights, now = new Date()): Promise<Entitlements> {
    const cat = await this.catalog(farm.country);
    const entries = this.entriesOf(await this.rowsOf(farmRefs(farm)), cat);
    return this.assemble(entries, entries.map((_, i) => i), [], false, cat, now);
  }

  async forOrganisation(orgId: string, now = new Date()): Promise<Entitlements> {
    const cat = await this.catalog(await this.countryOf('organisations', orgId));
    const entries = this.entriesOf(await this.rowsOf([{ type: 'organisation', id: orgId }]), cat);
    return this.assemble(entries, entries.map((_, i) => i), [], false, cat, now);
  }

  // ---- Write decisions (ReadOnlyGuard, ReadOnlyPolicy), through the 60 s cache ----------------------------------------------------------

  /**
   * Decision for a write on [target] (annexe C of ADR-018, shared engine): the rights of the farm (owner and organisation), else of the
   * organisation, else of the account (the user and their organisations). Reads through the 60 s cache; the state itself is computed at [now]
   * (an expiry is never late). Does not look at TRIAL_ENFORCEMENT: the caller (ReadOnlyPolicy) decides whether to apply it.
   */
  async writeVerdict(target: WriteScopeTarget, action: string, now = new Date()): Promise<WriteVerdict> {
    let refs: AccountRef[];
    let country: string;
    let scope: WriteVerdict['scope'];
    if ('farm' in target) {
      refs = farmRefs(target.farm);
      country = target.farm.country;
      scope = 'ferme';
    } else if ('organisation' in target) {
      refs = [{ type: 'organisation', id: target.organisation.id }];
      country = target.organisation.country;
      scope = 'organisation';
    } else {
      refs = await this.accountRefsOfUser(target.user_id);
      country = target.country;
      scope = 'compte';
    }
    const cat = await this.catalog(country);
    const entries = this.entriesOf(await this.rowsCached(refs), cat);
    const idx = entries.map((_, i) => i);
    const farmId = 'farm' in target ? target.farm.id : null;
    const allowed = cat.policy?.read_only_allowed_actions ?? [];
    const [d] = writeDecisions({
      now,
      grants: entries.map((e) => e.claim),
      account: idx,
      farms: farmId ? [{ farm_id: farmId, grants: idx }] : [],
      targets: [{ farm_id: farmId, owned: false, action }],
      allowed_actions: allowed,
    });
    return { scope, allowed: d.allowed, state: d.state as EntitlementState, sync_drain_hours: cat.policy?.sync_drain_hours ?? 0, allowed_actions: allowed };
  }

  async requiredPlanFor(feature: string, country: string): Promise<string> {
    const plans = this.params.offeredPlans(await this.params.resolveBase(country));
    return plans.find((p) => p.features.includes(feature) || p.features.includes('*'))?.code ?? 'pro';
  }

  /** Throws 403 PLAN_REQUIRED when the feature is not included. */
  async assertFeature(e: Entitlements, feature: string, country: string): Promise<void> {
    if (e.features.includes(feature)) return;
    throw Errors.planRequired(await this.requiredPlanFor(feature, country), feature);
  }

  // ---- Token v2 ------------------------------------------------------------------------------------------------------------------------

  /**
   * Token v2 (contract x-entitlement-token): EdDSA JWS carrying the reserve of rights, the account's indices, the farms, the allowed actions, the
   * trial and the server time. `exp` = the latest end among the rights (or now) + 30 days: an expired token still verifies, its rights are read
   * and the rule gives read-only (revue m-7). Claims `plan`, `features`, `expires_at`, `grace_until` stay for the clients of v1.
   */
  async sign(subject: string, e: Entitlements): Promise<string> {
    const now = Math.floor(Date.now() / 1000);
    const ends = e.grants.flatMap((g) => [g.grace_until, g.expires_at].map((x) => (x ? parseInstant(x) : null)).filter((t): t is number => t !== null));
    const exp = Math.max(now, ...ends.map((t) => Math.floor(t / 1000))) + 30 * 86400;
    return new SignJWT({
      v: '2',
      // TRIAL_ENFORCEMENT at emission: with `off` a client never reads the token as read-only (Q-ESSAI-MS-01, revue mobile M3).
      enforcement: e.enforcement,
      plan: e.plan, features: e.features, quotas: e.quotas, expires_at: e.expires_at, grace_until: e.grace_until,
      status: e.status, read_only: e.read_only, grants: e.grants, account: e.account, farms: e.farms, farms_truncated: e.farms_truncated,
      allowed_actions: e.allowed_actions, trial: e.trial ? { expires_at: e.trial.expires_at, last_day: e.trial.last_day, timezone: e.trial.timezone } : null, server_time: e.server_time,
    })
      .setProtectedHeader({ alg: 'EdDSA', kid: this.keys.kid, typ: 'JWT' })
      .setSubject(subject)
      .setIssuer('recallfarm')
      .setIssuedAt()
      .setExpirationTime(exp)
      .sign(this.keys.private);
  }
}

/** State of a trial row: the end is the stored one, `last_day` the local day before it, the length the days between start and last day. */
export function trialStateOf(sub: Subscription, tz: string, fallbackStart: Date): TrialState {
  const started = sub.started_at ?? fallbackStart;
  const last = localDate(sub.expires_at!.getTime() - 1, tz);
  return {
    code: sub.trial_code!, plan: sub.plan, duration_days: dayNumber(last) - dayNumber(localDate(started.getTime(), tz)),
    started_at: started.toISOString(), expires_at: sub.expires_at!.toISOString(), last_day: last, timezone: tz,
  };
}

function rowToSub(r: any): Subscription {
  return {
    ...r,
    expires_at: r.expires_at ? new Date(r.expires_at) : null,
    grace_until: r.grace_until ? new Date(r.grace_until) : null,
    started_at: r.started_at ? new Date(r.started_at) : null,
  } as Subscription;
}
