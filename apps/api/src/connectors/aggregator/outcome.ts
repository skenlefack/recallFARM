/**
 * X3 (ADR-017 D8, N3): classification of an aggregator answer, without regular expressions.
 * Order: our own failure (timeout, network, egress guard) -> always `inconnu`; then `http` (exact code, then "Nxx");
 * then `rules` in order on the business status (first match wins; a rule with `message` also needs the message to match);
 * else `default` (`inconnu` when absent: never an implicit success or refusal).
 * No class triggers a failover to another aggregator (Q-PAY-18): the descriptor validator refuses `failover: true` (R8).
 */
import { getPath } from '../template';
import type { Matcher, OutcomeClass, OutcomeSpec } from './descriptor.types';

/** Our side of a failed call (contract AggregatorTestView.steps[].error). */
export type CallError = 'delai' | 'reseau' | 'garde_sortie';

export type CallOutcomeInput = { http_status: number; body: unknown; success_ok?: boolean } | { error: CallError };

export interface Classified {
  class: OutcomeClass;
  /** Index of the rule that classified the answer (null: http map, default, fallback or our error). */
  rule_index: number | null;
  /** What decided: our error, the HTTP map, a rule, the default, or the fallback without `outcome`. */
  by: 'error' | 'http' | 'rule' | 'default' | 'fallback';
}

/** Scalar text of a value read in the body; objects, arrays, null and absent values have none. */
function scalarText(v: unknown): string | undefined {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return undefined;
}

export function matches(m: Matcher, value: string, caseInsensitive: boolean): boolean {
  const norm = (s: string) => (caseInsensitive ? s.toLowerCase() : s);
  const v = norm(value);
  if (m.equals !== undefined) return v === norm(m.equals);
  if (m.prefix !== undefined) return v.startsWith(norm(m.prefix));
  if (m.suffix !== undefined) return v.endsWith(norm(m.suffix));
  if (m.contains !== undefined) return v.includes(norm(m.contains));
  // A matcher has exactly one key (schema): an empty matcher never matches.
  return false;
}

/**
 * Classifies one call. Without `outcome` (status, probe, balance may omit it): a 2xx that passes `success` is `accepte`,
 * anything else is `inconnu` (never a refusal by default).
 */
export function classifyOutcome(spec: OutcomeSpec | undefined, input: CallOutcomeInput): Classified {
  if ('error' in input) return { class: 'inconnu', rule_index: null, by: 'error' };
  const { http_status: code, body } = input;
  if (!spec) {
    const ok = code >= 200 && code < 300 && input.success_ok !== false;
    return { class: ok ? 'accepte' : 'inconnu', rule_index: null, by: 'fallback' };
  }
  const http = spec.http ?? {};
  const exact = String(code);
  const family = `${exact[0]}xx`;
  if (Object.hasOwn(http, exact)) return { class: http[exact], rule_index: null, by: 'http' };
  if (Object.hasOwn(http, family)) return { class: http[family], rule_index: null, by: 'http' };
  const ci = spec.case_insensitive ?? true;
  const status = scalarText(getPath(body, spec.path));
  const message = scalarText(getPath(body, spec.message_path));
  if (status !== undefined) {
    for (let i = 0; i < spec.rules.length; i++) {
      const r = spec.rules[i];
      if (!matches(r.match, status, ci)) continue;
      if (r.message && (message === undefined || !matches(r.message, message, ci))) continue;
      return { class: r.class, rule_index: i, by: 'rule' };
    }
  }
  return { class: spec.default ?? 'inconnu', rule_index: null, by: 'default' };
}

/** True when nothing can have been debited: the payment may be closed as failed without asking the aggregator. */
export function isDefinitiveRefusal(c: OutcomeClass): boolean {
  return c === 'refus_sur' || c === 'indisponible';
}
