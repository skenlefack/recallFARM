/**
 * Studio rules of a `parcours_prices` pack object (average prices of a country for a path, D-17 P-13, contre-relecture v2
 * point 7). Shape: docs/contracts/schemas/pack-objet-prix-parcours.schema.json (mirrored by hand, the spec proves the parity).
 * Rules the schema cannot say: country pack only; `code` = code of a served global path; each key of `prices` = a `money`
 * parameter of that path; each amount within the path's `by_currency` bounds for the country's currency (minor units, never
 * a float); one object per path and per country. The currency is read from the country pack, never from the code.
 */
import type { ParcoursCheck } from './parcours-validation';

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string';
const SNAKE = /^[a-z0-9_]{1,50}$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MAX_MINOR = 1_000_000_000_000;
const KEYS = ['kind', 'code', 'prices', 'observed_on', 'sources', 'override'];

export interface PricesContext {
  /** Level of the pack that carries the object. */
  level: string;
  /** `currency` of the country pack (ISO 4217). */
  currency: unknown;
  /** Served global paths, by code. */
  parcours: ReadonlyMap<string, unknown>;
  /** Codes of the other `parcours_prices` objects of the same pack (one per path and per country). */
  siblings?: readonly string[];
}

export function parcoursPricesIssues(obj: unknown, ctx: PricesContext): ParcoursCheck[] {
  const out: ParcoursCheck[] = [];
  const bad = (path: string, message: string, code = 'prix_parcours_invalide'): void => {
    out.push({ path, code, message });
  };
  if (ctx.level !== 'pays') bad('', 'prix moyens d\'un parcours : pack pays seulement', 'niveau_interdit');
  if (!isObj(obj)) {
    bad('', 'objet attendu');
    return out;
  }
  for (const k of Object.keys(obj)) if (!KEYS.includes(k)) bad(k, `champ non prevu : ${k}`);
  if (obj.kind !== 'parcours_prices') bad('kind', 'doit valoir parcours_prices');
  if (!(isStr(obj.code) && SNAKE.test(obj.code))) bad('code', 'code snake_case attendu');
  if (Object.prototype.hasOwnProperty.call(obj, 'observed_on') && !(isStr(obj.observed_on) && DATE.test(obj.observed_on))) bad('observed_on', 'date AAAA-MM-JJ attendue');
  if (!(Array.isArray(obj.sources) && obj.sources.length >= 1 && obj.sources.length <= 10 && obj.sources.every((s) => isStr(s) && [...s].length >= 3 && [...s].length <= 300))) {
    bad('sources', '1 a 10 sources (3 a 300 caracteres) attendues');
  }
  if (Object.prototype.hasOwnProperty.call(obj, 'override') && !isObj(obj.override)) bad('override', 'objet attendu');
  if (isStr(obj.code) && ctx.siblings?.includes(obj.code)) bad('code', `un seul objet de prix par parcours et par pays : ${obj.code}`, 'doublon');
  const prices = isObj(obj.prices) ? obj.prices : null;
  const keys = prices ? Object.keys(prices) : [];
  if (!prices || keys.length < 1 || keys.length > 50) {
    bad('prices', '1 a 50 prix attendus');
    return out;
  }
  for (const k of keys) {
    const v = prices[k];
    if (!SNAKE.test(k)) bad(`prices.${k}`, 'cle snake_case attendue');
    if (!(Number.isInteger(v) && (v as number) >= 0 && (v as number) <= MAX_MINOR)) bad(`prices.${k}`, 'montant entier en unite mineure attendu (jamais de flottant)');
  }
  const doc = isStr(obj.code) ? ctx.parcours.get(obj.code) : undefined;
  if (!isObj(doc)) {
    bad('code', `aucun parcours global servi sous ce code : ${String(obj.code)}`, 'parcours_inconnu');
    return out;
  }
  if (!isStr(ctx.currency)) {
    bad('', 'devise du pack pays absente : les prix ne peuvent pas etre controles', 'devise_inconnue');
    return out;
  }
  const params = new Map((Array.isArray(doc.params) ? doc.params.filter(isObj) : []).map((p) => [p.code, p]));
  for (const k of keys) {
    const p = params.get(k);
    if (!p || p.type !== 'money') {
      bad(`prices.${k}`, `pas un parametre money du parcours ${String(obj.code)}`, 'parametre_inconnu');
      continue;
    }
    const b = isObj(p.by_currency) ? p.by_currency[ctx.currency] : undefined;
    const v = prices[k];
    if (!isObj(b)) bad(`prices.${k}`, `le parcours ne prevoit pas de prix en ${ctx.currency}`, 'devise_inconnue');
    else if (Number.isInteger(v) && ((Number.isInteger(b.min) && (v as number) < (b.min as number)) || (Number.isInteger(b.max) && (v as number) > (b.max as number)))) {
      bad(`prices.${k}`, `hors des bornes du parcours en ${ctx.currency} (${String(b.min)} a ${String(b.max)})`, 'hors_bornes');
    }
  }
  return out;
}
