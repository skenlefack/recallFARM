import { isDateString } from '../../common/dates';
import { isIntegral, ValidityRule } from './entities';
import { MAX_ENGINE_DAYS } from './reminders';

/**
 * Regulatory validity of an entity (ENGINES.md §5, ADR-011): carried by the API fields `rabies_status` /
 * `rabies_valid_until` whatever the declared disease. Twin of `entityValidity` in
 * apps/mobile/lib/core/params/resolution.dart (RG-PAR-02, vectors `validity` of speculations.json).
 */
export interface Validity {
  status: 'a_jour' | 'expire' | 'inconnu';
  valid_until: string | null;
  last_date: string | null;
  every_days: number;
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/** `YYYY-MM-DD` + [days] calendar days. */
export function addDays(date: string, days: number): string {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/**
 * [entity] = `{ species, validity_rule? }`; [protocols] = resolved vaccination protocols in resolution order;
 * [events] = acts of the subject (deleted ones excluded by the caller); [today] = `YYYY-MM-DD` (country zone).
 */
export function entityValidity(
  entity: { species: string; validity_rule?: ValidityRule } | null | undefined,
  protocols: Array<{ species?: unknown; recurring?: unknown }>,
  events: Array<{ disease?: unknown; event_date?: unknown }>,
  today: string,
): Validity | null {
  const rule = entity?.validity_rule;
  if (!entity || !rule) return null;
  let every = rule.default_every_days;
  for (const p of protocols) {
    const r = p.recurring;
    if (p.species === entity.species && isPlainObject(r) && r.disease === rule.disease && isIntegral(r.every_days) && r.every_days > 0 && r.every_days <= MAX_ENGINE_DAYS) {
      every = r.every_days;
      break;
    }
  }
  let last: string | null = null;
  for (const e of events) {
    // Rule 8 (ENGINES.md §2): an event_date that is not a valid `YYYY-MM-DD` is ignored.
    if (e.disease !== rule.disease || !isDateString(e.event_date) || e.event_date > today) continue;
    if (last === null || e.event_date > last) last = e.event_date;
  }
  if (last === null) return { status: 'inconnu', valid_until: null, last_date: null, every_days: every };
  const until = addDays(last, every);
  return { status: until >= today ? 'a_jour' : 'expire', valid_until: until, last_date: last, every_days: every };
}
