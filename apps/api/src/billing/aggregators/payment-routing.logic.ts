import { createHmac } from 'crypto';

/**
 * Pure rules of the routing of a NEW payment (ADR-017 D4). No I/O, no clock, no state: the registry and the service feed it, the tests
 * exercise every branch. Priority 1 is the highest; equal priorities share the load by weight, decided from the payment id.
 */

export interface RouteRow {
  country: string | null;
  method: string;
  aggregator: string;
  priority: number;
  weight: number;
  enabled: boolean;
}

/** Limits of X12, in minor units of `currency`. */
export interface Limits {
  currency?: string;
  min_amount_minor?: number;
  max_amount_minor?: number;
  daily_payin_minor?: number;
  daily_payout_minor?: number;
  day_tz?: string;
}

/** What the registry says about one aggregator at decision time. */
export interface CandidateAggregator {
  code: string;
  /** Loaded and not suspended. */
  usable: boolean;
  /** The descriptor describes this method (`payment.methods.<code>`), or the file connector is routed for it. */
  describes: boolean;
  limits: Limits;
  version: number | null;
}

export type RefusalRule = 'PAY-SUSPENDED' | 'PAY-LIMIT';

export interface RouteChoice {
  aggregator: string;
  version: number | null;
  limits: Limits;
}

export type RouteOutcome =
  | { ok: true; choice: RouteChoice }
  | { ok: false; rule: RefusalRule; method: string; min?: number | null; max?: number | null; currency?: string };

/** Routes active for (country, method): those of the country first; when none, those without country ("any country"). */
export function routesFor(routes: readonly RouteRow[], country: string, method: string): RouteRow[] {
  const mine = routes.filter((r) => r.enabled && r.method === method);
  const exact = mine.filter((r) => r.country === country);
  return exact.length ? exact : mine.filter((r) => r.country === null);
}

/** Reason why an amount does not fit the limits of an aggregator, or null. A currency the limits are not written in is never "within". */
export function amountVerdict(l: Limits, amountMinor: number, currency: string): 'ok' | 'currency' | 'min' | 'max' {
  if (l.currency !== undefined && l.currency !== currency) return 'currency';
  if (l.min_amount_minor !== undefined && amountMinor < l.min_amount_minor) return 'min';
  if (l.max_amount_minor !== undefined && amountMinor > l.max_amount_minor) return 'max';
  return 'ok';
}

/**
 * Deterministic weighted pick among routes of equal priority: a number in [0, total) derived from HMAC(salt, payment_id). The client
 * picks `payment_id`, so the salt is a server secret: nobody can choose the aggregator. A retry of the same payment id lands on the same one.
 */
export function weightedPick<T extends { weight: number }>(items: readonly T[], paymentId: string, salt: string): T {
  const pool = items.filter((i) => i.weight > 0);
  const live = pool.length ? pool : items;
  if (live.length === 1) return live[0];
  const total = live.reduce((n, i) => n + Math.max(i.weight, 1), 0);
  const digest = createHmac('sha256', salt).update(paymentId.toLowerCase()).digest();
  // 48 bits are plenty for a total of at most a few hundreds, and a double holds them exactly.
  const n = digest.readUIntBE(0, 6) % total;
  let acc = 0;
  for (const i of live) {
    acc += Math.max(i.weight, 1);
    if (n < acc) return i;
  }
  return live[live.length - 1];
}

export interface RouteInput {
  routes: readonly RouteRow[];
  country: string;
  method: string;
  amountMinor: number;
  currency: string;
  paymentId: string;
  salt: string;
  aggregators: ReadonlyMap<string, CandidateAggregator>;
  /** Routing of the providers file (`routing.payment`), used only when the table has no active route at all (D1). */
  fileRoute?: string;
}

/**
 * Chooses the aggregator of a new payment. Removes what cannot take it (suspended, unavailable, method not described, amount outside the
 * limits), then keeps the highest priority and shares by weight. No candidate left: PAY-LIMIT when the amount alone excluded every
 * candidate, otherwise PAY-SUSPENDED. There is NO fallback to another aggregator once the choice is made (Q-PAY-18): the breaker and the
 * limits are checked by the caller on THIS choice.
 */
export function chooseRoute(i: RouteInput): RouteOutcome {
  const active = i.routes.some((r) => r.enabled);
  const rows: RouteRow[] = active
    ? routesFor(i.routes, i.country, i.method)
    : i.fileRoute
      ? [{ country: null, method: i.method, aggregator: i.fileRoute, priority: 1, weight: 100, enabled: true }]
      : [];
  const fit: Array<RouteRow & { agg: CandidateAggregator }> = [];
  let amountExcluded = 0;
  let min: number | null = null;
  let max: number | null = null;
  let limitCurrency: string | undefined;
  for (const r of rows) {
    const agg = i.aggregators.get(r.aggregator);
    if (!agg || !agg.usable || !agg.describes) continue;
    const v = amountVerdict(agg.limits, i.amountMinor, i.currency);
    if (v !== 'ok') {
      amountExcluded++;
      min = agg.limits.min_amount_minor ?? min;
      max = agg.limits.max_amount_minor ?? max;
      limitCurrency = agg.limits.currency ?? limitCurrency;
      continue;
    }
    fit.push({ ...r, agg });
  }
  if (!fit.length) {
    if (amountExcluded > 0) return { ok: false, rule: 'PAY-LIMIT', method: i.method, min, max, ...(limitCurrency ? { currency: limitCurrency } : {}) };
    return { ok: false, rule: 'PAY-SUSPENDED', method: i.method };
  }
  const best = Math.min(...fit.map((r) => r.priority));
  const top = fit.filter((r) => r.priority === best);
  const pick = weightedPick(top, i.paymentId, i.salt);
  return { ok: true, choice: { aggregator: pick.aggregator, version: pick.agg.version, limits: pick.agg.limits } };
}

/** Methods a country can pay by: a method with at least one active route, or (empty table) the methods of the file routing. */
export function coveredMethods(routes: readonly RouteRow[], country: string, fileMethods: readonly string[]): string[] {
  const active = routes.filter((r) => r.enabled);
  if (!active.length) return [...fileMethods];
  const out = new Set<string>();
  for (const r of active) if (r.country === null || r.country === country) out.add(r.method);
  return [...out].sort();
}
