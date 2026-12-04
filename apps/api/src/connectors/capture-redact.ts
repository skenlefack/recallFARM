/**
 * Masking helpers for the capture of real aggregator answers (I-08a, ADR-017 D2).
 * A secret value is hidden in every form it can take in a request or an answer: as is, upper or lower case,
 * percent-encoded, JSON-escaped, base64 and hex. Nothing here prints or stores a value.
 */

export interface NamedSecret {
  /** Name written in place of the value, e.g. "i_space_key". */
  name: string;
  value: string;
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * base64 of a value embedded in a longer buffer depends on its offset modulo 3: for each of the 3 alignments, the
 * characters that depend ONLY on the value's bytes (complete groups, edges dropped) are returned, std and url alphabet.
 */
export function base64Cores(value: string): string[] {
  const v = Buffer.from(value, 'utf8');
  const out: string[] = [];
  for (let k = 0; k < 3; k++) {
    // k filler bytes before the value: the first group made only of value bytes starts at byte ceil(k/3)*3.
    const firstGroup = Math.ceil(k / 3) * 3;
    const lastGroupEnd = Math.floor((k + v.length) / 3) * 3;
    if (lastGroupEnd - firstGroup < 6) continue;
    const b64 = Buffer.concat([Buffer.alloc(k), v]).toString('base64');
    const core = b64.slice((firstGroup / 3) * 4, (lastGroupEnd / 3) * 4);
    out.push(core, core.replace(/\+/g, '-').replace(/\//g, '_'));
  }
  return out;
}

/** Every encoded form of a value that could appear in a URL, a header, a JSON body or a log. */
export function encodedForms(value: string): string[] {
  const forms = new Set<string>([
    value,
    encodeURIComponent(value),
    encodeURIComponent(encodeURIComponent(value)),
    encodeURI(value),
    ...base64Cores(value),
    JSON.stringify(value).slice(1, -1),
    Buffer.from(value, 'utf8').toString('base64'),
    Buffer.from(value, 'utf8').toString('base64url'),
    Buffer.from(value, 'utf8').toString('hex'),
    new URLSearchParams({ v: value }).toString().slice(2),
  ]);
  return [...forms].filter((f) => f.length > 0).sort((a, b) => b.length - a.length);
}

/** Builds a function that replaces every form of every secret by `<name>`, case-insensitively. */
export function redactor(secrets: NamedSecret[]): (text: string) => string {
  const rules = secrets
    .filter((s) => s.value.length > 0)
    .flatMap((s) => encodedForms(s.value).map((form) => ({ re: new RegExp(escapeRegExp(form), 'gi'), name: s.name, len: form.length })))
    .sort((a, b) => b.len - a.len);
  return (text: string) => rules.reduce((acc, r) => acc.replace(r.re, `<${r.name}>`), text);
}

/** True when a text still holds a secret in any form (checked before anything is written). */
export function leaksSecret(text: string, secrets: NamedSecret[]): boolean {
  const lower = text.toLowerCase();
  return secrets.some((s) => s.value.length > 0 && encodedForms(s.value).some((f) => lower.includes(f.toLowerCase())));
}

/** Codes kept as is in an anonymised body: ISO codes, payment methods, statuses (upper case and underscores). */
const CODE = /^[A-Z][A-Z0-9_]{1,30}$/;
const NUMERIC = /^-?\d+(\.\d+)?$/;

/**
 * Replaces every amount of a balance answer by a fictitious value and every free text (application names,
 * identifiers) by a placeholder. Keys, codes, booleans and null are kept, so the shape stays exact.
 */
export function anonymiseAmounts(value: unknown, fictitious = 4200): unknown {
  if (typeof value === 'number') return fictitious;
  if (typeof value === 'string') {
    if (NUMERIC.test(value)) return String(fictitious);
    return CODE.test(value) ? value : '<anonymise>';
  }
  if (Array.isArray(value)) return value.map((v) => anonymiseAmounts(v, fictitious));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = anonymiseAmounts(v, fictitious);
    return out;
  }
  return value;
}

/** An opaque token mixes letters and digits ("Zq81kLmN0pQr"); a plain word ("Unauthorized") is not one. */
function isOpaque(t: string): boolean {
  return /[0-9]/.test(t) && /[A-Za-z]/.test(t);
}

/**
 * Hides long opaque tokens (transaction ids, authorization codes) inside string VALUES of a JSON document,
 * keeping their length; keys, plain words, codes and the values listed in `keep` (ours) are left untouched.
 */
export function maskOpaqueValues(value: unknown, keep: string[] = []): unknown {
  if (typeof value === 'string')
    return value.replace(/[A-Za-z0-9]{12,}/g, (t) => (keep.includes(t) || CODE.test(t) || !isOpaque(t) ? t : `<jeton:${t.length}>`));
  if (Array.isArray(value)) return value.map((v) => maskOpaqueValues(v, keep));
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) out[k] = maskOpaqueValues(v, keep);
    return out;
  }
  return value;
}

/** One line of test/fixtures/nokash/index.json, derived from a fixture written by scripts/nokash-capture.ts. */
export interface FixtureIndexEntry {
  id: string;
  captured_at: string | null;
  http_status: number | null;
  content_type: string | null;
  status: string | null;
  /** Kind of the envelope's `data`: objet, tableau, null, absent, string, number, boolean, or "pas une enveloppe". */
  data: string;
}

export interface FixtureIndex {
  updated_at: string;
  /** Real calls made by the run that wrote this index (0 with --index-only). */
  calls_last_run: number;
  results: FixtureIndexEntry[];
}

function record(v: unknown): Record<string, unknown> | null {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}

/** Kind of the `data` field of an answer envelope (same words as the capture log). */
export function envelopeDataKind(body: unknown): string {
  const o = record(body);
  if (!o) return 'pas une enveloppe';
  const d = o.data;
  if (d === null) return 'null';
  if (d === undefined) return 'absent';
  if (Array.isArray(d)) return 'tableau';
  return typeof d === 'object' ? 'objet' : typeof d;
}

/** Index line of one fixture; unknown shapes give nulls, never an exception. */
export function fixtureIndexEntry(id: string, fixture: unknown): FixtureIndexEntry {
  const f = record(fixture);
  const response = record(f?.response);
  const body = response?.body;
  const status = record(body)?.status;
  return {
    id,
    captured_at: typeof f?.captured_at === 'string' ? f.captured_at : null,
    http_status: typeof response?.http_status === 'number' ? response.http_status : null,
    content_type: typeof response?.content_type === 'string' ? response.content_type : null,
    status: typeof status === 'string' ? status : null,
    data: envelopeDataKind(body),
  };
}

/** The whole index, sorted by fixture id: the single format written by the capture script. */
export function buildFixtureIndex(fixtures: Array<{ id: string; fixture: unknown }>, callsLastRun: number, now: Date = new Date()): FixtureIndex {
  return {
    updated_at: now.toISOString(),
    calls_last_run: callsLastRun,
    results: fixtures.map((x) => fixtureIndexEntry(x.id, x.fixture)).sort((a, b) => a.id.localeCompare(b.id)),
  };
}
