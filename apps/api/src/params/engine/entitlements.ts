/**
 * Entitlement engine (ADR-018 annexes A, B and C; D-11, EF-ABO-02, RG-ABO-01). Contract: packages/params/ENGINES.md §8.
 * - entitlementState (annexe A) and writeDecisions (annexe C): twin of apps/mobile/lib/core/params/entitlement_engine.dart,
 *   both pass packages/params/vectors/entitlements.json groups `state` and `per_farm` (RG-PAR-02).
 * - trialWindow (annexe B): server only (the phone has no IANA database, Q-PAR-SPEC-04), group `trial_window`.
 * Pure functions: no I/O, no clock (the caller gives `now`), no plan, country or species written here; the plan codes,
 * the trial length and the actions allowed in read-only mode come from the packs (objects `plan`, `trial`,
 * `entitlement_policy`) through the caller.
 */
import { isTimeZone } from '../../common/dates';

/** A right held by an account or a farm (reserve `grants[]` of the v2 token). Extra fields (features, quotas) are kept by the caller. */
export interface EntitlementGrant {
  /** `essai` (trial, never a grace) or `paye` (paid subscription, licence, organisation). */
  kind: string;
  /** Code of a `plan` object of the packs. */
  plan: string;
  /** Rank of the plan (higher wins). */
  rank: number;
  /** `en_cours` for a live right; anything else (suspendu, cloture...) ends it. */
  state: string;
  /** End of the trial or of the paid period: ISO 8601 instant with offset; null = no end (paid only). */
  expires_at?: string | null;
  /** End of the grace of a paid right (ISO 8601 with offset), ignored for a trial. */
  grace_until?: string | null;
}

export type EntitlementStatus = 'essai' | 'actif' | 'grace' | 'lecture_seule';
export type ReadOnlyReason = 'essai_termine' | 'abonnement_termine' | 'aucun_droit';

export interface EntitlementState {
  status: EntitlementStatus;
  plan: string | null;
  read_only: boolean;
  read_only_reason: ReadOnlyReason | null;
  /** End of the current phase (trial, paid period or grace), UTC with milliseconds; null = no end, or read-only. */
  ends_at: string | null;
  /** Instant the read-only mode started when known and past, UTC with milliseconds. */
  read_only_since: string | null;
  /** Index in the given grants of the right that decides the state; null without any right. */
  grant: number | null;
}

/** Highest year accepted in an instant (four digits) and the bounds of an instant once the offset is applied. */
const MIN_MS = daysFromCivil(1, 1, 1) * 86_400_000;
const MAX_MS = daysFromCivil(10_000, 1, 1) * 86_400_000 - 1;
const INSTANT = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|([+-])(\d{2}):(\d{2}))$/;

/** Days since 1970-01-01 of a proleptic Gregorian date (year >= 1). */
function daysFromCivil(y: number, m: number, d: number): number {
  const yy = m <= 2 ? y - 1 : y;
  const era = Math.floor(yy / 400);
  const yoe = yy - era * 400;
  const doy = Math.floor((153 * (m > 2 ? m - 3 : m + 9) + 2) / 5) + d - 1;
  return era * 146_097 + yoe * 365 + Math.floor(yoe / 4) - Math.floor(yoe / 100) + doy - 719_468;
}

/** Date YYYY-MM-DD of a day number (days since 1970-01-01). */
function civilFromDays(z: number): string {
  return new Date(z * 86_400_000).toISOString().slice(0, 10);
}

function daysInMonth(y: number, m: number): number {
  if (m === 2) return y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0) ? 29 : 28;
  return [4, 6, 9, 11].includes(m) ? 30 : 31;
}

/**
 * Milliseconds since the epoch of a strict ISO 8601 instant WITH offset (`Z` or `±HH:MM`), seconds and fraction optional,
 * fraction truncated to the millisecond; null when unreadable (not a string, no offset, impossible date or time, outside
 * years 0001-9999). Same grammar as the Dart twin: never the lenient Date.parse / DateTime.parse.
 */
export function parseInstant(v: unknown): number | null {
  const m = typeof v === 'string' ? INSTANT.exec(v) : null;
  if (!m) return null;
  const [y, mo, d, h, mi] = [m[1], m[2], m[3], m[4], m[5]].map(Number);
  const s = m[6] === undefined ? 0 : Number(m[6]);
  const frac = m[7] === undefined ? 0 : Number(m[7].padEnd(3, '0').slice(0, 3));
  const off = m[8] === undefined ? 0 : (m[8] === '-' ? -1 : 1) * (Number(m[9]) * 60 + Number(m[10]));
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > daysInMonth(y, mo) || h > 23 || mi > 59 || s > 59) return null;
  if (m[8] !== undefined && (Number(m[9]) > 23 || Number(m[10]) > 59)) return null;
  const ms = (((daysFromCivil(y, mo, d) * 24 + h) * 60 + mi) * 60 + s) * 1000 + frac - off * 60_000;
  return ms < MIN_MS || ms > MAX_MS ? null : ms;
}

const iso = (ms: number | null): string | null => (ms === null ? null : new Date(ms).toISOString());

/** null = absent; NaN = present but unreadable; else milliseconds. */
function instantField(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  return parseInstant(v) ?? NaN;
}

/** A grant the engine can read: known kind, integer rank, plan code. Any other entry is ignored (never a right). */
function wellFormed(g: unknown): g is EntitlementGrant {
  if (g === null || typeof g !== 'object') return false;
  const o = g as Record<string, unknown>;
  return (o.kind === 'essai' || o.kind === 'paye') && Number.isInteger(o.rank) && typeof o.plan === 'string';
}

interface Evaluated {
  g: EntitlementGrant;
  i: number;
  alive: boolean;
  phase: 'essai' | 'actif' | 'grace' | null;
  /** End of the current phase (alive only); null = no end. */
  end: number | null;
  /** End of the rights (not alive); null = unknown. */
  boundary: number | null;
}

function evaluate(g: EntitlementGrant, i: number, now: number): Evaluated {
  const exp = instantField(g.expires_at);
  const dead = (boundary: number | null): Evaluated => ({ g, i, alive: false, phase: null, end: null, boundary });
  if (g.kind === 'essai') {
    // A1: a trial never has a grace; without a readable end it is over (end unknown).
    const boundary = exp === null || Number.isNaN(exp) ? null : exp;
    if (g.state !== 'en_cours' || boundary === null || now >= boundary) return dead(boundary);
    return { g, i, alive: true, phase: 'essai', end: boundary, boundary };
  }
  // A2: paid right. One unreadable instant: over, end unknown (never "without end").
  const grace = instantField(g.grace_until);
  if (Number.isNaN(exp) || Number.isNaN(grace)) return dead(null);
  const boundary = grace ?? exp;
  if (g.state !== 'en_cours') return dead(boundary);
  if (exp === null || now < exp) return { g, i, alive: true, phase: 'actif', end: exp, boundary };
  if (grace !== null && now < grace) return { g, i, alive: true, phase: 'grace', end: grace, boundary };
  return dead(boundary);
}

/** Order of two ends where null means "no end" (latest): negative when [a] ends later. */
function laterFirst(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return b - a;
}

/** Order of two boundaries where null means "unknown" (after any known one): negative when [a] comes first. */
function knownLatestFirst(a: number | null, b: number | null): number {
  if (a === b) return 0;
  if (a === null) return 1;
  if (b === null) return -1;
  return b - a;
}

function nowMs(now: string | Date): number {
  const t = now instanceof Date ? now.getTime() : parseInstant(now);
  if (t === null || Number.isNaN(t)) throw new RangeError('entitlementState: now is not a readable instant');
  return t;
}

/** Annexe A on evaluated grants ([Evaluated.i] = position in the list given by the caller). */
function decide(ev: Evaluated[], t: number): EntitlementState {
  const alive = ev.filter((e) => e.alive);
  if (alive.length) {
    alive.sort(
      (a, b) =>
        b.g.rank - a.g.rank ||
        (a.g.kind === 'paye' ? 0 : 1) - (b.g.kind === 'paye' ? 0 : 1) ||
        (a.phase === 'grace' ? 1 : 0) - (b.phase === 'grace' ? 1 : 0) ||
        laterFirst(a.end, b.end) ||
        a.i - b.i,
    );
    const best = alive[0];
    return { status: best.phase as EntitlementStatus, plan: best.g.plan, read_only: false, read_only_reason: null, ends_at: iso(best.end), read_only_since: null, grant: best.i };
  }
  if (!ev.length) return { status: 'lecture_seule', plan: null, read_only: true, read_only_reason: 'aucun_droit', ends_at: null, read_only_since: null, grant: null };
  const last = [...ev].sort((a, b) => knownLatestFirst(a.boundary, b.boundary) || b.g.rank - a.g.rank || a.i - b.i)[0];
  const since = last.boundary !== null && last.boundary <= t ? last.boundary : null;
  return {
    status: 'lecture_seule',
    plan: last.g.plan,
    read_only: true,
    read_only_reason: last.g.kind === 'essai' ? 'essai_termine' : 'abonnement_termine',
    ends_at: null,
    read_only_since: iso(since),
    grant: last.i,
  };
}

/**
 * Annexe A: state of the rights at [now] from [grants] (half-open intervals [start, end)).
 * A3 among the live rights: highest rank, then paid before trial, then active before grace, then latest end (null = no
 * end), then first index. A4 none alive: read-only, plan of the right with the latest known end (unknown after, then
 * rank, then index), read_only_since = that end when past. A5 no right: read-only, reason `aucun_droit`.
 * Throws RangeError when [now] is not a readable instant (a caller error, never a data error).
 */
export function entitlementState(input: { now: string | Date; grants: readonly unknown[] }): EntitlementState {
  const t = nowMs(input.now);
  const ev: Evaluated[] = [];
  input.grants.forEach((g, i) => {
    if (wellFormed(g)) ev.push(evaluate(g, i, t));
  });
  return decide(ev, t);
}

/**
 * Closed list of the business actions the engine knows as permitted in read-only mode when the pack lists them
 * (`entitlement_policy.read_only_allowed_actions`, schema pack-objet-politique-droits; D-11 point 6). The studio
 * refuses any other value.
 */
export const READ_ONLY_ACTIONS: readonly string[] = ['rappel_fait'];

/** A write the caller wants to make: on a farm (or none), owned by the account or not, and its business action. */
export interface WriteTarget {
  farm_id: string | null;
  /** The account owns the farm (created offline included). */
  owned: boolean;
  /** `ecriture` (any write) or an action of `entitlement_policy.read_only_allowed_actions` (e.g. rappel_fait). */
  action: string;
}

export interface WriteDecision {
  /** Whose rights decide: the farm's (token), the account's, or the server's (farm absent from the token, not owned). */
  scope: 'ferme' | 'compte' | 'serveur';
  status: EntitlementStatus | null;
  plan: string | null;
  read_only: boolean;
  allowed: boolean;
  /** Full state of the scope (grant = index in the reserve); null for scope `serveur`. */
  state: EntitlementState | null;
}

export interface WriteDecisionsInput {
  now: string | Date;
  /** Reserve of rights of the token. */
  grants: readonly unknown[];
  /** Indices (in grants) of the account's own rights. */
  account: readonly number[];
  /** Farms of the token with the indices of their rights (owner and organisation of the farm). */
  farms: ReadonlyArray<{ farm_id: string; grants: readonly number[] }>;
  targets: readonly WriteTarget[];
  /** `entitlement_policy.read_only_allowed_actions` of the resolved packs (or of the token). */
  allowed_actions: readonly string[];
}

/**
 * Annexe C: decision per target. C1 farm in the token: annexe A on its rights. C2 farm absent: owned by the account
 * (created offline) -> the account's rights; otherwise the server decides (allowed locally; held or 403 possible).
 * C3 no farm: the account's rights. C4 allowed when not read-only, or when the action is in allowed_actions.
 * An index outside the reserve is ignored (it never gives a right). Each farm and the account are evaluated once.
 */
export function writeDecisions(input: WriteDecisionsInput): WriteDecision[] {
  // Each grant of the reserve is read and evaluated once (it depends on the grant and [now] only); a farm only sorts.
  const t = nowMs(input.now);
  const evaluated = input.grants.map((g, i) => (wellFormed(g) ? evaluate(g, i, t) : null));
  const evalOf = (idx: readonly number[]): EntitlementState => {
    const valid = idx.filter((i) => Number.isInteger(i) && i >= 0 && i < input.grants.length);
    const subset: Evaluated[] = [];
    valid.forEach((ri, pos) => {
      const e = evaluated[ri];
      if (e) subset.push({ ...e, i: pos });
    });
    const st = decide(subset, t);
    return { ...st, grant: st.grant === null ? null : valid[st.grant] };
  };
  // Inputs come from JSON (token, queue): read them as the Dart twin does (WriteTarget.fromJson, FarmGrants.fromJson).
  // A farm whose farm_id is not a string is ignored; grants not an array are none.
  const farmGrants = new Map<string, readonly number[]>();
  for (const f of input.farms as ReadonlyArray<Record<string, unknown> | null>) {
    const id = f?.farm_id;
    if (typeof id !== 'string' || farmGrants.has(id)) continue;
    farmGrants.set(id, Array.isArray(f?.grants) ? (f?.grants as readonly number[]) : []);
  }
  const cache = new Map<string, EntitlementState>();
  let accountState: EntitlementState | null = null;
  const account = (): EntitlementState => (accountState ??= evalOf(input.account));
  return input.targets.map((raw): WriteDecision => {
    // farm_id not a string -> null; owned only when exactly true; action not a string -> '' (never converted).
    const id = typeof raw.farm_id === 'string' ? raw.farm_id : null;
    const owned = raw.owned === true;
    const action = typeof raw.action === 'string' ? raw.action : '';
    let scope: 'ferme' | 'compte';
    let st: EntitlementState;
    const fg = id === null ? undefined : farmGrants.get(id);
    if (id !== null && fg !== undefined) {
      scope = 'ferme';
      st = cache.get(id) ?? evalOf(fg);
      cache.set(id, st);
    } else if (id === null || owned) {
      scope = 'compte';
      st = account();
    } else {
      return { scope: 'serveur', status: null, plan: null, read_only: false, allowed: true, state: null };
    }
    const allowed = !st.read_only || input.allowed_actions.includes(action);
    return { scope, status: st.status, plan: st.plan, read_only: st.read_only, allowed, state: st };
  });
}

export type TrialWindow = { last_day: string; expires_at: string } | { error: 'invalid_duration' | 'invalid_timezone' | 'invalid_start' };

const dayFormatters = new Map<string, Intl.DateTimeFormat>();

/** Local day number (days since 1970-01-01) of the instant [ms] in [tz]. */
function localDay(ms: number, tz: string): number {
  let f = dayFormatters.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit' });
    dayFormatters.set(tz, f);
  }
  const p = Object.fromEntries(f.formatToParts(new Date(ms)).map((x) => [x.type, x.value]));
  return daysFromCivil(Number(p.year), Number(p.month), Number(p.day));
}

/**
 * Annexe B (server only): B1 last_day = local date of the start + duration_days; expires_at = 00:00 local of the next
 * day. B2 a change of offset moves the target day. B3 a missing local midnight: first local instant after it (the
 * first second whose local date is the next day, found by bisection; every offset lies within ±16 h). B4 duration
 * outside 1-30 or not an integer: invalid_duration; unknown zone: invalid_timezone. An unreadable start, or a start
 * whose end (expires_at) would fall after 9999-12-31 UTC: invalid_start (outside the vectors, see docs/plan/questions.md
 * Q-ESSAI-MP-01).
 */
export function trialWindow(input: { started_at: string; duration_days: number; timezone: string }): TrialWindow {
  const { duration_days: n, timezone: tz } = input;
  if (!Number.isInteger(n) || n < 1 || n > 30) return { error: 'invalid_duration' };
  if (!isTimeZone(tz)) return { error: 'invalid_timezone' };
  const start = parseInstant(input.started_at);
  if (start === null) return { error: 'invalid_start' };
  const last = localDay(start, tz) + n;
  const target = last + 1;
  let lo = target * 86_400 - 16 * 3600; // local date < target for any offset
  let hi = target * 86_400 + 16 * 3600; // local date >= target for any offset
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    if (localDay(mid * 1000, tz) >= target) hi = mid;
    else lo = mid;
  }
  // The end must stay a readable instant for both engines (years 0001-9999, parseInstant): beyond, the start is refused.
  if (hi * 1000 > MAX_MS) return { error: 'invalid_start' };
  return { last_day: civilFromDays(last), expires_at: new Date(hi * 1000).toISOString() };
}
