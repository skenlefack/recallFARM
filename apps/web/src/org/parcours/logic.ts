import type { Me, Membership } from '../../api/types';
import type { ImpactIndicator, Money, OrgAdjustmentAggregate, OrgImpactCell, ParamBounds, ParamLock, ParcoursDocLite } from '../../api/parcoursConsole';
import { getLocale, t } from '../../lib/i18n';
import { money, num } from '../../lib/format';

/** Seuil de publication d'une valeur agregee (D-17 P-8, SEC-PARC-31) : jamais en dessous. */
export const K_MIN = 5;

/** Droits par section d'apres le contrat (x-roles de chaque route) ; le serveur revalide toujours. */
export function orgRights(me: Me | undefined, membership: Membership | null) {
  const role = membership?.role;
  const admin = role === 'admin';
  return {
    org: !!membership,
    impact: admin, // v4 : apport et execution reserves a l'administrateur de la Structure
    execution: admin,
    adjustments: admin || role === 'agent',
    locks: admin,
    detail: !!me,
  };
}

/** Texte d'une cle dynamique, ou `fallback` si la cle est inconnue. */
export const tOr = (key: string, fallback: string, vars?: Record<string, string>): string => {
  const v = t(key, vars);
  return v === key ? fallback : v;
};

/**
 * Une cellule d'apport n'est montree que si elle est publiee ET porte au moins k fermes. Defense en profondeur : meme si le
 * serveur envoyait des valeurs avec `masked: true` (ou moins de k fermes), rien n'en est rendu (SEC-PARC-31, 32).
 */
export function isPublished(c: OrgImpactCell): c is OrgImpactCell & { contributors: number; indicators: ImpactIndicator[] } {
  return c.masked === false && typeof c.contributors === 'number' && c.contributors >= K_MIN && Array.isArray(c.indicators);
}
/** Taux autorises : entier de 0 a 10 000 bp au pas de 500 (x-impact.org_rate) ; tout autre nombre n'est pas montre. */
export const isRate = (bp: number | null | undefined): bp is number => typeof bp === 'number' && Number.isInteger(bp) && bp >= 0 && bp <= 10_000 && bp % 500 === 0;
/** Comptes arrondis au multiple de 5 inferieur (x-impact.org_counts) ; defense si le serveur envoyait un compte exact. */
export const round5 = (n: number): number => Math.floor(n / 5) * 5;
export const OBSERVANCE = ['forte', 'moyenne', 'faible'] as const;
export function isAggregatePublished(a: OrgAdjustmentAggregate): a is OrgAdjustmentAggregate & { share_contributors: number } {
  return a.masked === false && typeof a.share_contributors === 'number' && a.share_contributors >= K_MIN;
}

export const isMoney = (v: unknown): v is Money => typeof v === 'object' && v !== null && 'amount_minor' in v && 'currency' in v;

/** Valeur d'un indicateur : Money -> montant formate (devise recue, jamais ecrite ici) ; nombre -> nombre ; null -> tiret. */
export function valueText(v: number | Money | null | undefined): string {
  if (v === null || v === undefined) return '—';
  if (isMoney(v)) return money(v.amount_minor, v.currency);
  return num(v, 1);
}

/** Points de base -> pourcentage entier (8 100 -> « 81 % »), sans l'ambiguite de pct() autour de 1. */
const NBSP = String.fromCharCode(160);
export const bpText = (bp: number): string => `${num(bp / 100, 0)}${NBSP}%`;

/** « densite_finale » -> « densite finale » quand le pack n'a pas de libelle (jamais un nom d'espece ecrit ici). */
export const humanize = (code: string): string => code.replace(/_/g, ' ');

/** Semestres proposes : le courant et les trois precedents, du plus recent au plus ancien. */
export function periods(today = new Date()): string[] {
  let y = today.getFullYear();
  let s = today.getMonth() < 6 ? 1 : 2;
  const out: string[] = [];
  for (let i = 0; i < 4; i++) {
    out.push(`${y}-S${s}`);
    if (s === 1) {
      s = 2;
      y -= 1;
    } else s = 1;
  }
  return out;
}
export function periodLabel(p: string): string {
  const m = /^(\d{4})-S([12])$/.exec(p);
  return m ? t(`porg.period.s${m[2]}`, { y: m[1] }) : p;
}

/* ---------------------------------------------------------------- verrous */

export type Lockable = ParamBounds & { type: 'integer' | 'decimal' | 'money' | 'choice' };

/** Parametres sur lesquels la Structure peut poser un verrou : ajustables par la ferme et non sanitaires. */
export function lockableParams(doc: ParcoursDocLite | undefined): ParamBounds[] {
  return (doc?.params ?? []).filter((p) => p.adjustable && !p.sanitary);
}

export function paramLabel(doc: ParcoursDocLite | undefined, p: ParamBounds): string {
  const dict = doc?.i18n?.[getLocale()] ?? doc?.i18n?.fr ?? {};
  return dict[p.label_key] ?? humanize(p.code);
}

export function boundsText(p: ParamBounds): string {
  if (p.type === 'money') {
    return Object.entries(p.by_currency ?? {})
      .map(([cur, b]) => `${money(b.min ?? null, cur)} – ${money(b.max ?? null, cur)}`)
      .join(' · ');
  }
  if (p.type === 'choice') return (p.values ?? []).map(humanize).join(', ');
  return `${num(p.min)} – ${num(p.max)}${p.unit ? ` ${p.unit}` : ''}`;
}

export interface LockRow {
  code: string;
  locked: boolean;
  min: string;
  max: string;
  value: string;
}

/** Nombre strict : « 2,5 » et « 2.5 » acceptes ; 0x10, 1e1, espaces internes, signes multiples refuses (C5). */
export function parseNum(raw: string): number | null {
  const v = raw.trim();
  if (!/^-?\d+([.,]\d+)?$/.test(v)) return null;
  return Number(v.replace(',', '.'));
}

/** La mediane ne se montre que si au moins K_MIN proprietaires distincts ont ajuste (`contributors`, absent ou null -> masquee). */
export const showsMedian = (contributors: number | null | undefined): boolean => typeof contributors === 'number' && contributors >= K_MIN;
/** Une valeur d'indicateur ou la part « a temps » se montre si assez de fermes distinctes l'ont fournie (F6). */
export const hasEnoughContributors = (n: number | null | undefined): boolean => typeof n === 'number' && n >= K_MIN;

/** Decimales de la devise (Intl, comme money()) : 0 ou 2 selon la devise */
export function minorDigits(currency: string): number {
  try {
    return new Intl.NumberFormat('fr', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 0;
  } catch {
    return 0;
  }
}
/** Saisie en unite de la devise -> entier mineur ; null si le nombre a plus de decimales que la devise n'en porte. */
export function toMinor(raw: string, currency: string): number | null {
  const v = parseNum(raw);
  if (v === null || v < 0) return null;
  const d = minorDigits(currency);
  const frac = raw.trim().split(/[.,]/)[1] ?? '';
  if (frac.length > d) return null;
  return Math.round(v * 10 ** d);
}
export const fromMinor = (minor: number, currency: string): string => String(minor / 10 ** minorDigits(currency)).replace('.', ',');

export function rowsFrom(params: ParamBounds[], locks: ParamLock[] | undefined): LockRow[] {
  return params.map((p) => {
    const l = locks?.find((x) => x.code === p.code);
    const numeric = p.type === 'integer' || p.type === 'decimal';
    return {
      code: p.code,
      locked: l?.adjustable === false,
      min: String(l?.min ?? p.min ?? ''),
      max: String(l?.max ?? p.max ?? ''),
      value: numeric ? String(l?.value ?? p.default ?? '') : '',
    };
  });
}

export type RowErrors = Record<string, { min?: string; max?: string; value?: string }>;

/** Controles « resserrer seulement » avant envoi (le serveur revalide : ENGINES.md 9.3, SEC-PARC-41). */
export function validateRows(params: ParamBounds[], rows: LockRow[]): RowErrors {
  const errs: RowErrors = {};
  for (const r of rows) {
    const p = params.find((x) => x.code === r.code);
    if (!p || (p.type !== 'integer' && p.type !== 'decimal')) continue;
    const e: RowErrors[string] = {};
    const parse = parseNum;
    const bound = (n: number | undefined) => String(n);
    if (r.locked) {
      const v = parse(r.value);
      if (v === null) e.value = t('porg.locks.err.number');
      else if (p.min !== undefined && v < p.min) e.value = t('porg.locks.err.tighten', { v: String(v), bound: bound(p.min) });
      else if (p.max !== undefined && v > p.max) e.value = t('porg.locks.err.tighten', { v: String(v), bound: bound(p.max) });
      else if (p.type === 'integer' && !Number.isInteger(v)) e.value = t('porg.locks.err.number');
    } else {
      const lo = parse(r.min);
      const hi = parse(r.max);
      if (lo === null) e.min = t('porg.locks.err.number');
      else if (p.min !== undefined && lo < p.min) e.min = t('porg.locks.err.tighten', { v: String(lo), bound: bound(p.min) });
      if (hi === null) e.max = t('porg.locks.err.number');
      else if (p.max !== undefined && hi > p.max) e.max = t('porg.locks.err.tighten', { v: String(hi), bound: bound(p.max) });
      if (!e.min && !e.max && lo !== null && hi !== null && lo > hi) e.min = t('porg.locks.err.order');
      if (p.type === 'integer') {
        if (!e.min && lo !== null && !Number.isInteger(lo)) e.min = t('porg.locks.err.number');
        if (!e.max && hi !== null && !Number.isInteger(hi)) e.max = t('porg.locks.err.number');
      }
    }
    if (e.min || e.max || e.value) errs[r.code] = e;
  }
  return errs;
}

/** Verrous a ecrire : seulement ce qui resserre ou fixe ; un parametre libre n'a aucune ligne. */
export function locksFrom(params: ParamBounds[], rows: LockRow[]): ParamLock[] {
  const out: ParamLock[] = [];
  for (const p of params) {
    const r = rows.find((x) => x.code === p.code);
    if (!r) continue;
    const numeric = p.type === 'integer' || p.type === 'decimal';
    if (r.locked) {
      out.push(numeric ? { code: p.code, adjustable: false, value: parseNum(r.value) ?? 0 } : { code: p.code, adjustable: false });
    } else if (numeric) {
      const lock: ParamLock = { code: p.code };
      const lo = parseNum(r.min);
      const hi = parseNum(r.max);
      if (lo !== null && lo > (p.min ?? -Infinity)) lock.min = lo;
      if (hi !== null && hi < (p.max ?? Infinity)) lock.max = hi;
      if (lock.min !== undefined || lock.max !== undefined) out.push(lock);
    }
  }
  return out;
}
