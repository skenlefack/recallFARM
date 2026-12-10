/**
 * Labels of the Structure views resolved in the language of Accept-Language, French fallback (contract `x-labels`, R-WEB02-04): the client
 * never resolves a key. parcours = i18n[title_key] of its document; indicator = i18n of the parcours for its kpi entry, else the i18n of the
 * pack that defines the kpi object; parameter = i18n[label_key] of the parcours; otherwise the code. A label is display text of a document
 * or pack (published content), never a text typed by a farm (SEC-PARC-43).
 */
export type I18n = Record<string, Record<string, string>> | null | undefined;

export interface LabelDoc {
  code?: unknown;
  title_key?: unknown;
  i18n?: unknown;
  kpis?: unknown;
  params?: unknown;
}

const MAX = 200;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

/** First language of Accept-Language (two letters), `fr` by default. */
export function preferredLang(header: string | string[] | undefined): string {
  const h = Array.isArray(header) ? header[0] : header;
  const first = (h ?? '').split(',')[0]?.trim().toLowerCase().slice(0, 2) ?? '';
  return /^[a-z]{2}$/.test(first) ? first : 'fr';
}

/** i18n[lang][key], else i18n.fr[key]; null when absent, empty or not a string. Cut to the 200 characters of the contract. */
export function lookup(i18n: unknown, lang: string, key: unknown): string | null {
  if (!isObj(i18n) || typeof key !== 'string') return null;
  for (const l of [lang, 'fr']) {
    const table = i18n[l];
    if (!isObj(table) || !Object.hasOwn(table, key)) continue;
    const v = table[key];
    if (typeof v === 'string' && v.trim() !== '') return v.trim().slice(0, MAX);
  }
  return null;
}

export function parcoursLabel(doc: LabelDoc | null, code: string, lang: string): string {
  return (doc && lookup(doc.i18n, lang, doc.title_key)) ?? code;
}

export function kpiLabel(doc: LabelDoc | null, packI18n: I18n, kpi: string, lang: string): string {
  const entries = doc && Array.isArray(doc.kpis) ? doc.kpis.filter(isObj) : [];
  const entry = entries.find((e) => e.kpi === kpi) ?? entries.find((e) => e.code === kpi);
  if (entry && doc) {
    const own = lookup(doc.i18n, lang, entry.label_key) ?? lookup(doc.i18n, lang, entry.code);
    if (own) return own;
  }
  return lookup(packI18n, lang, kpi) ?? kpi;
}

export function paramLabel(docs: readonly LabelDoc[], param: string, lang: string): string {
  for (const d of docs) {
    const p = Array.isArray(d.params) ? d.params.filter(isObj).find((x) => x.code === param) : undefined;
    const l = p ? lookup(d.i18n, lang, p.label_key) : null;
    if (l) return l;
  }
  return param;
}
