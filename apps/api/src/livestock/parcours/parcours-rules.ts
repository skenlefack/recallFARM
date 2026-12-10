/**
 * Pure rules of the farm side of the breeding paths ("parcours", BE-PARC-01, D-17, ADR-023, contract
 * docs/contracts/parcours.openapi.json 0.2.x). No I/O, no clock (the caller gives "now" and "today"), no species, no country:
 * everything specific comes from the published documents and the packs. The engine itself (ENGINES.md §9) lives in
 * params/engine/parcours.ts and is called, never duplicated.
 */
import { canonicalJson } from '../../common/keys.service';
import {
  businessDate,
  canonicalJournal,
  executionReport,
  Occurrence,
  ParcoursDoc,
  parcoursDate,
  parcoursDay,
  parcoursErrors,
  PARCOURS_STATUSES,
  resolveParcours,
  budget,
  applyFarmAdjustments,
} from '../../params/engine/parcours';

export type SubjectType = 'batch' | 'dog' | 'animal';

/** A version of a path as read from parcours_versions joined with parcours (server-only tables). */
export interface VersionRow {
  id: string;
  parcours_id: string;
  code: string;
  level: 'global' | 'org';
  organisation_id: string | null;
  speculation: string | null;
  subject_type: SubjectType;
  mode: string;
  title: string;
  derived_from: Record<string, unknown> | null;
  version: string;
  status: string;
  suspended: boolean;
  content: Record<string, unknown>;
  content_hash: string | null;
  signature: string | null;
  attestation: Record<string, unknown> | null;
  upgrade: string;
  /** Signed envelope written once at publication (migration 034, MP-PARC-04): the ONLY form served to farms, never recomputed. */
  envelope?: Record<string, unknown> | null;
  /** Stamp of the global version an org surcharge was resolved against at publication. */
  base_stamp?: string | null;
}

/** What a farm may follow: a global version, optionally with the overlay of its Structure, or a Structure's own path. */
export interface CatalogueItem {
  code: string;
  version_id: string;
  org_version_id: string | null;
  /** Version that was validated last for this item (overlay when present): its attestation and hash are shown. */
  top: VersionRow;
  global: VersionRow | null;
  doc: ParcoursDoc;
  stamp: string;
  level: 'global' | 'org';
}

/** Default tracking policy when no `task_tracking_policy` object is in the resolved stack (Q-PARC-BE01-01). */
export interface FarmTrackingPolicy {
  optional_statuses: string[];
  grave_delay_days: number;
  max_personal_tasks: number;
}
export const DEFAULT_TRACKING_POLICY: FarmTrackingPolicy = { optional_statuses: [], grave_delay_days: 7, max_personal_tasks: 20 };
/** Contract Tasks_record x-rules: a realisation may be dated at most 7 days before the business date of its entry (point 11). */
export const MAX_BACKDATE_DAYS = 7;
/** SEC-PARC-40: at most 200 personal tasks per batch, whatever the policy says. */
export const MAX_PERSONAL_TASKS_CAP = 200;

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

// ---- Time ----------------------------------------------------------------------------------------------------------------

/**
 * Offset in minutes of the zone [tz] at the instant [at] (Africa/Douala: 60). Read from Intl (the server has the IANA database;
 * the phone receives this value with the manifest, Q-PARC-19).
 */
export function utcOffsetMinutes(tz: string, at: Date): number {
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(at);
  const n = (t: string): number => Number(parts.find((p) => p.type === t)!.value);
  const local = Date.UTC(n('year'), n('month') - 1, n('day'), n('hour'), n('minute'));
  const utc = Date.UTC(at.getUTCFullYear(), at.getUTCMonth(), at.getUTCDate(), at.getUTCHours(), at.getUTCMinutes());
  return Math.round((local - utc) / 60000);
}

/** `log_date` of an entry (contract x-task-log): its `done_date` for `fait`, else the business date of `at`. Null if unreadable. */
export function logDateOf(entry: { state?: unknown; done_date?: unknown; at?: unknown }, offsetMinutes: number): string | null {
  if (entry.state === 'fait') return parcoursDay(entry.done_date) === null ? null : (entry.done_date as string);
  const d = businessDate(entry.at, offsetMinutes);
  return d === null ? null : parcoursDate(d);
}

/** ISO instant of a Date or a string, normalised to the millisecond (`...Z`). */
export function iso(v: Date | string | null | undefined): string | null {
  if (v === null || v === undefined) return null;
  const d = v instanceof Date ? v : new Date(v);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

// ---- Documents -----------------------------------------------------------------------------------------------------------

/** True when a value carries an `a_valider: true` mark anywhere (SEC-PARC-24: such content never reaches a farm). */
export function hasPendingMark(v: unknown, depth = 0): boolean {
  if (depth > 16) return true;
  if (Array.isArray(v)) return v.some((x) => hasPendingMark(x, depth + 1));
  if (!isObj(v)) return false;
  if (v.a_valider === true) return true;
  return Object.values(v).some((x) => hasPendingMark(x, depth + 1));
}

/**
 * Overlay used to JUDGE an enrollment at reception (SEC-PARC-41, Q-PARC-SEC-13): the pinned overlay, whose Structure locks are
 * replaced by those of the overlay currently published by the farm's active Structure; leaving the Structure lifts the locks,
 * joining it applies them (a lock-only overlay on a global version).
 */
export function judgingOverlay(
  pinned: Record<string, unknown> | null,
  current: Record<string, unknown> | null,
  member: boolean,
): Record<string, unknown> | null {
  if (!member) {
    if (!pinned) return null;
    const { param_locks: _l, ...rest } = pinned;
    return rest;
  }
  if (!current) return pinned;
  if (pinned) return { ...pinned, param_locks: current.param_locks ?? [] };
  if (!Array.isArray(current.param_locks) || current.param_locks.length === 0) return null;
  return { kind: 'parcours', code: current.code, version: current.version, level: 'org', base: current.base, param_locks: current.param_locks };
}

/** Resolved document of a global (or own org) version and an optional overlay; null when the result is not a valid document. */
export function resolvedDoc(base: Record<string, unknown>, overlay: Record<string, unknown> | null): { doc: ParcoursDoc; stamp: string; base_incompatible: boolean } | null {
  if (parcoursErrors(base).length) return null;
  const r = resolveParcours(base as unknown as ParcoursDoc, overlay);
  if (parcoursErrors(r.doc).length) return null;
  return { doc: r.doc, stamp: r.stamp, base_incompatible: r.base_incompatible };
}

/**
 * Catalogue of a farm (SEC-PARC-06): published, not suspended, valid and unmarked versions of the global level and of the farm's
 * active Structure, for its speculations. A Structure's overlay (same code) replaces the global entry while its base is compatible.
 */
export function selectCatalogue(
  published: VersionRow[],
  farm: { speculations: string[]; activeOrg: string | null },
  filter: { speculation?: string; subject_type?: SubjectType } = {},
): CatalogueItem[] {
  const usable = published.filter((v) => v.status === 'publie' && !v.suspended && !hasPendingMark(v.content));
  const globals = usable.filter((v) => v.level === 'global');
  const own = usable.filter((v) => v.level === 'org' && farm.activeOrg !== null && v.organisation_id === farm.activeOrg);
  const out: CatalogueItem[] = [];
  const overlaid = new Set<string>();
  for (const o of own) {
    if (o.mode === 'surcharge') {
      const g = globals.find((x) => x.code === o.code);
      // The signed envelope of a surcharge carries the base resolved at its publication (base_stamp): served only with that base.
      if (!g || (o.base_stamp && o.base_stamp !== `${g.level}:${g.code}@${g.version}`)) continue;
      const r = resolvedDoc(g.content, o.content);
      if (!r || r.base_incompatible) continue;
      overlaid.add(g.code);
      out.push({ code: o.code, version_id: g.id, org_version_id: o.id, top: o, global: g, doc: r.doc, stamp: r.stamp, level: 'org' });
    } else {
      const r = resolvedDoc(o.content, null);
      if (r) out.push({ code: o.code, version_id: o.id, org_version_id: null, top: o, global: null, doc: r.doc, stamp: r.stamp, level: 'org' });
    }
  }
  for (const g of globals) {
    if (overlaid.has(g.code)) continue;
    const r = resolvedDoc(g.content, null);
    if (r) out.push({ code: g.code, version_id: g.id, org_version_id: null, top: g, global: g, doc: r.doc, stamp: r.stamp, level: 'global' });
  }
  const specs = new Set(farm.speculations);
  return out
    .filter((c) => typeof c.doc.speculation === 'string' && specs.has(c.doc.speculation as string))
    .filter((c) => !filter.speculation || c.doc.speculation === filter.speculation)
    .filter((c) => !filter.subject_type || subjectTypeOf(c.doc) === filter.subject_type)
    .sort((a, b) => (a.code < b.code ? -1 : a.code > b.code ? 1 : a.level < b.level ? -1 : a.level > b.level ? 1 : 0));
}

export function subjectTypeOf(doc: ParcoursDoc): SubjectType | null {
  const t = isObj(doc.subject) ? doc.subject.type : undefined;
  return t === 'batch' || t === 'dog' || t === 'animal' ? t : null;
}

/** Attestation block served to farms: never the proof number, the name only with the expert's consent (D-17 P-12, P-13). */
export function publicAttestation(a: Record<string, unknown> | null): Record<string, unknown> | null {
  if (!a) return null;
  return {
    validator_display: typeof a.validator_display === 'string' ? a.validator_display : null,
    quality: a.quality,
    validated_at: iso(a.validated_at as string),
    content_hash: a.content_hash,
  };
}

/** Signed envelope (SignedParcoursEnvelope, SEC-PARC-18): what the phone checks field by field. */
export function envelopeOf(v: VersionRow, base: VersionRow | null): Record<string, unknown> {
  const stamp = base ? (resolvedDoc(base.content, v.content)?.stamp ?? `${v.level}:${v.code}@${v.version}`) : `${v.level}:${v.code}@${v.version}`;
  return {
    kind: 'parcours_signe',
    code: v.code,
    version: v.version,
    level: v.level,
    scope_ref: v.level === 'org' ? v.organisation_id : null,
    stamp,
    derived_from: v.derived_from ?? null,
    attestation: publicAttestation(v.attestation),
    base: base ? base.content : null,
    document: v.content,
  };
}

/** Canonical text that is signed (Ed25519 of KeysService, like the packs). */
export const envelopeText = (envelope: Record<string, unknown>): string => canonicalJson(envelope);

// ---- Catalogue entry -----------------------------------------------------------------------------------------------------

export interface CountryPrices {
  code: string;
  prices: Record<string, number>;
}

/**
 * Indicative margin per subject (CatalogueEntry.budget_preview, ENGINES.md §9.10, D-17 P-13): average prices of the farm's
 * country (`parcours_prices` of the country pack, in the country's currency) when present, else the path defaults; null when a
 * price is missing in the farm's currency. [count] only weighs the rounding of the losses.
 */
export function budgetPreview(
  doc: ParcoursDoc,
  currency: string,
  countryPrices: CountryPrices | null,
  countryCurrency: string | null,
  count = 1000,
): { margin_per_subject: { amount_minor: number; currency: string }; price_basis: 'prix_moyens_pays' | 'prix_par_defaut' } | null {
  if (!(doc.budget_lines ?? []).length) return null;
  const adj = applyFarmAdjustments(doc, { currency, start_date: '2000-01-01' }, []);
  if (!adj.ok) return null;
  const values: Record<string, unknown> = { ...adj.values };
  const useCountry = !!countryPrices && countryCurrency === currency;
  if (useCountry) {
    for (const [code, amount] of Object.entries(countryPrices!.prices)) {
      const p = (doc.params ?? []).find((x) => x.code === code && x.type === 'money');
      if (p && Number.isInteger(amount)) values[code] = { amount_minor: amount, currency };
    }
  }
  const b = budget(doc, values, count, currency);
  if (!b.ok || b.margin_per_subject_minor === null) return null;
  return { margin_per_subject: { amount_minor: b.margin_per_subject_minor, currency }, price_basis: useCountry ? 'prix_moyens_pays' : 'prix_par_defaut' };
}

/** Text of key [key] in the document's i18n for [lang], French as the fallback (contract x-labels); null when absent. */
export function docLabel(doc: ParcoursDoc, key: unknown, lang = 'fr'): string | null {
  if (typeof key !== 'string' || !isObj(doc.i18n)) return null;
  const i18n = doc.i18n as Record<string, unknown>;
  for (const l of [lang, 'fr']) {
    const t = isObj(i18n[l]) ? (i18n[l] as Record<string, unknown>)[key] : undefined;
    if (typeof t === 'string') return t;
  }
  return null;
}

/** Language of an Accept-Language header (first tag, 2 or 3 letters), French by default. */
export function langOf(header: unknown): string {
  const m = typeof header === 'string' ? /^\s*([a-zA-Z]{2,3})\b/.exec(header) : null;
  return m ? m[1].toLowerCase() : 'fr';
}

export function catalogueEntry(
  item: CatalogueItem,
  opts: { currency: string; countryPrices: CountryPrices | null; countryCurrency: string | null; lang?: string },
): Record<string, unknown> {
  const d = item.doc;
  const lang = opts.lang ?? 'fr';
  const summary = docLabel(d, d.summary_key, lang);
  const diff = d.difficulte === 'facile' || d.difficulte === 'moyen' || d.difficulte === 'exigeant' ? d.difficulte : null;
  return {
    ref: { code: item.code, version_id: item.version_id, org_version_id: item.org_version_id },
    stamp: item.stamp,
    title: docLabel(d, d.title_key, lang) ?? item.top.title,
    summary,
    difficulte: diff,
    speculation: d.speculation,
    production_type: typeof d.production_type === 'string' ? d.production_type : null,
    subject_type: subjectTypeOf(d),
    duration_days: d.duration_days,
    level: item.level,
    anchor: isObj(d.anchor) && d.anchor.type === 'cible' ? 'cible' : 'debut',
    attestation: publicAttestation(item.top.attestation),
    content_hash: item.top.content_hash,
    budget_preview: budgetPreview(d, opts.currency, opts.countryPrices, opts.countryCurrency),
  };
}

// ---- Task entries --------------------------------------------------------------------------------------------------------

/** Fields of an entry the client owns (the server recomputes `window_snapshot`): equality of a replayed entry (409 otherwise). */
export function sameEntry(a: Record<string, unknown>, b: Record<string, unknown>): boolean {
  const strip = (e: Record<string, unknown>) => {
    const { window_snapshot: _w, ...rest } = e;
    return canonicalJson(rest);
  };
  return strip(a) === strip(b);
}

/** All the entries of a batch, flat, in a deterministic order (log_date, then entry id): the engine does not depend on it (B4). */
export function flattenEntries(rows: Array<{ log_date: string; entries: Record<string, unknown> }>): Array<Record<string, unknown>> {
  const out: Array<{ d: string; id: string; e: Record<string, unknown> }> = [];
  for (const r of rows) for (const [id, e] of Object.entries(r.entries ?? {})) if (isObj(e)) out.push({ d: r.log_date, id, e });
  out.sort((x, y) => (x.d < y.d ? -1 : x.d > y.d ? 1 : x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return out.map((x) => x.e);
}

const CLOSED: ReadonlySet<string> = new Set(['realisee_dans_les_delais', 'realisee_hors_delais', 'annulee', 'sans_objet']);

/**
 * "Never requalify a closed task" (SEC-PARC-39): a done, cancelled or void occurrence only takes a withdrawal (`retire`); a missed
 * occurrence may still be done late (status `realisee_hors_delais`, or `non_realisee` too late), never cancelled nor postponed.
 */
export function requalification(status: string, state: unknown): 'tache_close' | null {
  if (state === 'retire') return null;
  if (CLOSED.has(status)) return 'tache_close';
  if (status === 'non_realisee' && state !== 'fait') return 'tache_close';
  return null;
}

/** Window in force at the entry (window_snapshot recomputed by the server, review v2 point 11). */
export function snapshotOf(o: Pick<Occurrence, 'window_start' | 'window_end' | 'due_date'>): { start: string; end: string; due: string } {
  return { start: o.window_start, end: o.window_end, due: o.due_date };
}

/** Occurrence of the contract (TaskOccurrence): `category` absent rather than undefined. */
export function occurrenceView(o: Occurrence): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = v;
  return out;
}

// ---- Reports -------------------------------------------------------------------------------------------------------------

/** Monday (YYYY-MM-DD) of the week of a business date. */
export function weekOf(date: string): string {
  const d = parcoursDay(date)!;
  // 1970-01-01 was a Thursday: day number 0 -> weekday 3 (Monday = 0).
  const wd = (((d + 3) % 7) + 7) % 7;
  return parcoursDate(d - wd);
}

/** ExecutionReport of the contract: the engine's report, without `ok`, with a weekly trend of the on-time rate (by due date). */
export function reportView(occurrences: Occurrence[], graveDelayDays: number): Record<string, unknown> {
  const { ok: _ok, ...r } = executionReport(occurrences, { grave_delay_days: graveDelayDays });
  const weeks = new Map<string, Occurrence[]>();
  for (const o of occurrences) {
    const w = weekOf(o.due_date);
    const l = weeks.get(w);
    if (l) l.push(o);
    else weeks.set(w, [o]);
  }
  const trend = [...weeks.keys()].sort().map((week) => ({ week, on_time_bp: executionReport(weeks.get(week)!, { grave_delay_days: graveDelayDays }).on_time_bp }));
  return { ...r, trend };
}

export const emptyByStatus = (): Record<string, number> => Object.fromEntries(PARCOURS_STATUSES.map((s) => [s, 0]));

// ---- Adjustments ---------------------------------------------------------------------------------------------------------

export const ADJUSTMENT_FIELDS = ['code', 'value', 'date', 'task', 'before_days', 'after_days', 'target'] as const;

/** Payload stored with a journal entry: the fields of its type, never `id`, `type`, `at` nor `device_id` (columns). */
export function adjustmentPayload(dto: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of ADJUSTMENT_FIELDS) if (dto[k] !== undefined) out[k] = dto[k];
  return out;
}

/** Journal entry for the engine: payload + id, type, at (ISO). */
export function journalEntry(row: { id: string; type: string; at: Date | string; received_at?: Date | string | null; payload: Record<string, unknown> }): Record<string, unknown> {
  // received_at is replayed with the entry: effect instant = max(at, received_at) (ENGINES.md §9.4, engine review A6).
  return { ...row.payload, id: row.id, type: row.type, at: iso(row.at), ...(row.received_at ? { received_at: iso(row.received_at) } : {}) };
}

/**
 * Replay order of the journal: the engine's `canonicalJournal` (instant normalised to the millisecond, then id; unreadable
 * instants last), applied before every call to the engine so that the server and the phone replay the same order.
 */
export function orderJournal<T extends { at: string | null; id: string }>(entries: T[]): T[] {
  return canonicalJournal<T>(entries);
}

/** Value in force for the farm before a refused entry (`details.current_value`, contract Adjustments_create). */
export function currentValue(
  state: { values: Record<string, unknown>; start_date: string; windows: Record<string, unknown>; reminders_off: string[] } | null,
  dto: Record<string, unknown>,
  doc: ParcoursDoc,
): unknown {
  if (!state) return null;
  switch (dto.type) {
    case 'param':
      return typeof dto.code === 'string' ? (state.values[dto.code] ?? null) : null;
    case 'start_date':
      return state.start_date;
    case 'task_window': {
      if (typeof dto.task !== 'string') return null;
      const t = (doc.tasks ?? []).find((x) => x.code === dto.task);
      return state.windows[dto.task] ?? t?.window ?? null;
    }
    case 'reminder_off':
    case 'reminder_on':
      return typeof dto.task === 'string' ? !state.reminders_off.includes(dto.task) : null;
    default:
      return null;
  }
}

// ---- Upgrade -------------------------------------------------------------------------------------------------------------

/** Version proposed to an open batch (EnrollmentView.upgrade_offer, ADR-023 point 11): a later published version of the same code. */
export function upgradeOffer(
  current: VersionRow,
  published: VersionRow[],
  compare: (a: string, b: string) => number,
): { version_id: string; stamp: string; mode: 'proposee' | 'imposee_sanitaire' } | null {
  const next = published
    .filter((v) => v.parcours_id === current.parcours_id && v.status === 'publie' && v.id !== current.id && compare(v.version, current.version) > 0)
    .filter((v) => v.upgrade === 'proposee' || v.upgrade === 'imposee_sanitaire')
    .sort((a, b) => compare(b.version, a.version))[0];
  if (!next) return null;
  return { version_id: next.id, stamp: `${next.level}:${next.code}@${next.version}`, mode: next.upgrade as 'proposee' | 'imposee_sanitaire' };
}

// ---- Baseline ------------------------------------------------------------------------------------------------------------

export interface BaselineField {
  code: string;
  type: string;
  min?: number;
  max?: number;
  kpi?: string;
}

/**
 * Errors of a baseline (SEC-PARC-30, x-baseline): only the fields of the `farm_baseline` form, numbers or Money in the farm's
 * currency, within the form's bounds; a missing field is « Je ne sais pas », never 0. Path -> message.
 */
export function baselineErrors(fields: BaselineField[], attributes: Record<string, unknown>, currency: string): Record<string, string> {
  const errors: Record<string, string> = {};
  const byCode = new Map(fields.map((f) => [f.code, f]));
  for (const [k, v] of Object.entries(attributes)) {
    const f = byCode.get(k);
    const path = `attributes.${k}`;
    if (!f) {
      errors[path] = 'champ non prevu par le formulaire';
      continue;
    }
    if (f.type === 'money') {
      if (!isObj(v) || !Number.isSafeInteger(v.amount_minor) || typeof v.currency !== 'string') errors[path] = 'montant attendu';
      else if (v.currency !== currency) errors[path] = `devise attendue : ${currency}`;
      continue;
    }
    if (f.type !== 'integer' && f.type !== 'decimal') {
      errors[path] = 'champ non numerique refuse';
      continue;
    }
    if (typeof v !== 'number' || !Number.isFinite(v)) errors[path] = 'nombre attendu';
    else if (f.type === 'integer' && !Number.isInteger(v)) errors[path] = 'entier attendu';
    else if (typeof f.min === 'number' && v < f.min) errors[path] = `minimum ${f.min}`;
    else if (typeof f.max === 'number' && v > f.max) errors[path] = `maximum ${f.max}`;
  }
  return errors;
}

/** Diseases of the `mandatory` protocols applicable to the subject: their path steps are critical (ENGINES.md §9.6, P-12). */
export function mandatoryDiseases(protocols: Array<Record<string, unknown>>): string[] {
  const out = new Set<string>();
  for (const p of protocols) {
    if (p.mandatory !== true) continue;
    for (const s of Array.isArray(p.steps) ? p.steps : []) if (isObj(s) && typeof s.disease === 'string') out.add(s.disease);
    if (isObj(p.recurring) && typeof p.recurring.disease === 'string') out.add(p.recurring.disease);
  }
  return [...out].sort();
}
