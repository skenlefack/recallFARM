/**
 * Fonctions pures de la console des parcours (WEB-PARC-01) : sur le document, jamais sur le reseau.
 * Aucune espece, aucun pays, aucune devise n'est ecrit ici : tout vient du document ou de la reponse de l'API.
 */
import type {
  BudgetLineDoc,
  Issue,
  ParamDoc,
  ParamLock,
  ParcoursAction,
  ParcoursDocument,
  ParcoursStatus,
  ParcoursVersionView,
  TaskDoc,
} from '../../api/parcours';
import type { Me } from '../../api/types';

export type SectionKey =
  | 'general'
  | 'phases'
  | 'taches'
  | 'sanitaire'
  | 'alimentation'
  | 'biosecurite'
  | 'normes'
  | 'seuils'
  | 'objectifs'
  | 'budget'
  | 'parametres'
  | 'sources';

type ListKey = 'phases' | 'tasks' | 'health_steps' | 'feeding' | 'biosecurity' | 'alerts' | 'kpis' | 'budget_lines' | 'params' | 'sources';

export const SECTION_LIST: Partial<Record<SectionKey, ListKey>> = {
  phases: 'phases',
  taches: 'tasks',
  sanitaire: 'health_steps',
  alimentation: 'feeding',
  biosecurite: 'biosecurity',
  seuils: 'alerts',
  objectifs: 'kpis',
  budget: 'budget_lines',
  parametres: 'params',
  sources: 'sources',
};
export const SECTIONS: SectionKey[] = ['general', 'phases', 'taches', 'sanitaire', 'alimentation', 'biosecurite', 'normes', 'seuils', 'objectifs', 'budget', 'parametres', 'sources'];

/** Un element « a valider » (marque posee par le serveur, jamais effacee par l'auteur : SEC-PARC-23). */
export const isToValidate = (x: { a_valider?: boolean } | undefined): boolean => x?.a_valider === true;

export function sectionCounts(doc: ParcoursDocument): Record<SectionKey, { n: number; toValidate: number }> {
  const out = {} as Record<SectionKey, { n: number; toValidate: number }>;
  for (const s of SECTIONS) {
    const k = SECTION_LIST[s];
    const list = (k ? (doc[k] as { a_valider?: boolean }[] | undefined) : undefined) ?? [];
    out[s] = { n: list.length, toValidate: list.filter(isToValidate).length };
  }
  out.general = { n: 0, toValidate: doc.a_valider ? 1 : 0 };
  out.normes = { n: 0, toValidate: 0 };
  return out;
}

/** Libelle d'une cle i18n du document (texte brut : jamais interprete comme du HTML, SEC-PARC-19). */
export function labelOf(doc: ParcoursDocument, key: string | undefined, lang = 'fr'): string {
  if (!key) return '';
  return doc.i18n?.[lang]?.[key] ?? doc.i18n?.fr?.[key] ?? key;
}

/** Ecrit un libelle dans la langue donnee sans toucher aux autres (cles interdites refusees : SEC-PARC-19). */
const FORBIDDEN = new Set(['__proto__', 'constructor', 'prototype']);
export function withLabel(doc: ParcoursDocument, lang: string, key: string, text: string): ParcoursDocument {
  if (FORBIDDEN.has(key) || FORBIDDEN.has(lang)) return doc;
  return { ...doc, i18n: { ...(doc.i18n ?? {}), [lang]: { ...(doc.i18n?.[lang] ?? {}), [key]: text } } };
}

/** Code unique `base_2`, `base_3`... (snake_case, 50 caracteres au plus). */
export function uniqueCode(existing: Iterable<string>, base: string): string {
  const used = new Set(existing);
  const stem = base.replace(/_\d+$/, '').slice(0, 46);
  for (let i = 2; ; i++) {
    const c = `${stem}_${i}`;
    if (!used.has(c)) return c;
  }
}

/** Code neuf : la base elle-meme si elle est libre, sinon `base_2`, `base_3`... */
export function freshCode(existing: Iterable<string>, base: string): string {
  const used = new Set(existing);
  return used.has(base) ? uniqueCode(used, base) : base;
}

export function moveItem<T>(list: readonly T[], index: number, dir: -1 | 1): T[] {
  const j = index + dir;
  if (index < 0 || index >= list.length || j < 0 || j >= list.length) return [...list];
  const out = [...list];
  [out[index], out[j]] = [out[j], out[index]];
  return out;
}

export function removeAt<T>(list: readonly T[], index: number): T[] {
  return list.filter((_, i) => i !== index);
}

export function duplicateTask(doc: ParcoursDocument, index: number): ParcoursDocument {
  const tasks = doc.tasks ?? [];
  const src = tasks[index];
  if (!src) return doc;
  const code = uniqueCode(tasks.map((t) => t.code), src.code);
  const labelKey = `${src.label_key}_${code.slice(src.code.length) || '2'}`;
  const copy: TaskDoc = { ...structuredClone(src), code, label_key: labelKey };
  const next = [...tasks.slice(0, index + 1), copy, ...tasks.slice(index + 1)];
  return withLabel({ ...doc, tasks: next }, 'fr', labelKey, labelOf(doc, src.label_key));
}

/**
 * Duplique une phase avec ses taches, rations et etapes de biosecurite (D-17 P-11.1) : nouveaux codes, sources et marques « a valider » recopiees.
 * Les libelles des deux langues sont recopies sous de nouvelles cles.
 */
export function duplicatePhase(doc: ParcoursDocument, phaseCode: string): ParcoursDocument {
  const phases = doc.phases ?? [];
  const idx = phases.findIndex((p) => p.code === phaseCode);
  if (idx < 0) return doc;
  const src = phases[idx];
  const code = uniqueCode(phases.map((p) => p.code), src.code);
  const suffix = code.slice(src.code.replace(/_\d+$/, '').length);
  let out: ParcoursDocument = { ...doc };
  const rekey = (key: string | undefined): string | undefined => (key ? `${key}${suffix}` : undefined);
  const copyLabels = (from: string | undefined, to: string | undefined) => {
    if (!from || !to) return;
    for (const lang of Object.keys(doc.i18n ?? {})) {
      const v = doc.i18n?.[lang]?.[from];
      if (v !== undefined) out = withLabel(out, lang, to, v);
    }
  };
  const phaseCopy = { ...structuredClone(src), code, label_key: rekey(src.label_key) as string, goal_key: rekey(src.goal_key) };
  if (!phaseCopy.goal_key) delete phaseCopy.goal_key;
  copyLabels(src.label_key, phaseCopy.label_key);
  copyLabels(src.goal_key, phaseCopy.goal_key);
  out.phases = [...phases.slice(0, idx + 1), phaseCopy, ...phases.slice(idx + 1)];

  const taskCodes = (doc.tasks ?? []).map((t) => t.code);
  const newTasks: TaskDoc[] = [];
  for (const t of doc.tasks ?? []) {
    if (t.phase !== phaseCode) continue;
    const tc = uniqueCode([...taskCodes, ...newTasks.map((n) => n.code)], t.code);
    const c: TaskDoc = { ...structuredClone(t), code: tc, phase: code, label_key: rekey(t.label_key) as string };
    copyLabels(t.label_key, c.label_key);
    newTasks.push(c);
  }
  out.tasks = [...(doc.tasks ?? []), ...newTasks];

  const feedCodes = (doc.feeding ?? []).map((f) => f.code);
  const newFeed = (doc.feeding ?? [])
    .filter((f) => f.phase === phaseCode)
    .map((f, i, all) => ({ ...structuredClone(f), code: uniqueCode([...feedCodes, ...all.slice(0, i).map((_, k) => `${f.code}_${k}`)], f.code), phase: code }));
  out.feeding = [...(doc.feeding ?? []), ...newFeed];
  return out;
}

/** Nombre de points « a valider » a tous les niveaux du document (version, listes, valeurs). */
export function countToValidate(doc: ParcoursDocument): number {
  let n = doc.a_valider ? 1 : 0;
  for (const k of Object.values(SECTION_LIST)) for (const it of (doc[k as ListKey] as { a_valider?: boolean }[] | undefined) ?? []) if (isToValidate(it)) n++;
  return n;
}

/** Montant en unite mineure affiche avec le CODE de la devise recue (jamais un libelle ni un symbole en dur). */
export function fmtMoney(amountMinor: number | null | undefined, currency: string | null | undefined): string {
  if (amountMinor === null || amountMinor === undefined || Number.isNaN(amountMinor)) return '—';
  let digits = 0;
  try {
    if (currency) digits = new Intl.NumberFormat('fr-FR', { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ?? 0;
  } catch {
    digits = 0; // code inconnu de l'environnement : on affiche le nombre tel quel
  }
  const n = new Intl.NumberFormat('fr-FR', { minimumFractionDigits: digits, maximumFractionDigits: digits }).format(amountMinor / 10 ** digits).replace(/\u00A0/g, '\u202F');
  return currency ? `${n}\u00A0${currency}` : n;
}

/* ---------------------------------------------------------------- budget */

export interface BudgetPreview {
  currency: string;
  costs: number;
  revenues: number;
  margin: number;
  perSubject: number | null;
  /** Lignes dont un prix ou une quantite manque dans cette devise. */
  missing: string[];
}

function paramValue(p: ParamDoc | undefined, currency: string): number | null {
  if (!p) return null;
  if (p.type === 'money') return p.by_currency?.[currency]?.default ?? null;
  return typeof p.default === 'number' ? p.default : null;
}

/**
 * Apercu du budget en entiers d'unite mineure (ENGINES.md §9.10) : jamais de flottant dans les montants.
 * Le nombre de sujets finaux applique la perte du parametre `budget_loss_param` (en %), arrondie a l'entier.
 */
export function budgetPreview(doc: ParcoursDocument, currency: string, count: number): BudgetPreview {
  const params = new Map((doc.params ?? []).map((p) => [p.code, p]));
  const lossPct = doc.budget_loss_param ? (paramValue(params.get(doc.budget_loss_param), currency) ?? 0) : 0;
  const final = Math.round((count * Math.round((100 - lossPct) * 100)) / 10000);
  let costs = 0;
  let revenues = 0;
  const missing: string[] = [];
  for (const l of doc.budget_lines ?? []) {
    const price = paramValue(params.get(l.price_param), currency);
    const qty = l.quantity ?? paramValue(l.quantity_param ? params.get(l.quantity_param) : undefined, currency);
    if (price === null || qty === null) {
      missing.push(l.code);
      continue;
    }
    const base = l.basis === 'sujet_initial' ? count : l.basis === 'sujet_final' ? final : 1;
    // quantites decimales (ex. 4,25 kg) : on arrondit le montant final, pas le prix
    const amount = Math.round(base * qty * price);
    if (l.kind === 'cout') costs += amount;
    else revenues += amount;
  }
  const margin = revenues - costs;
  return { currency, costs, revenues, margin, perSubject: final > 0 && missing.length === 0 ? Math.round(margin / final) : null, missing };
}

export function budgetCurrencies(doc: ParcoursDocument): string[] {
  const set = new Set<string>();
  for (const p of doc.params ?? []) for (const c of Object.keys(p.by_currency ?? {})) set.add(c);
  return [...set].sort();
}

export function lineFormula(l: BudgetLineDoc): string {
  const q = l.quantity !== undefined ? String(l.quantity) : (l.quantity_param ?? '');
  return `${q} × ${l.price_param}`;
}

/* ----------------------------------------------------------------- locks */

/**
 * Verrous d'une Structure : ils ne peuvent que resserrer (D-17 P-6). Retourne les paramametres dont le verrou
 * sort des bornes de la plateforme ou fait de l'ajustable ce qui ne l'est pas. Le serveur revalide toujours.
 */
export function lockViolations(base: readonly ParamDoc[], locks: readonly ParamLock[]): { code: string; reason: 'inconnu' | 'hors_bornes' | 'non_ajustable' }[] {
  const out: { code: string; reason: 'inconnu' | 'hors_bornes' | 'non_ajustable' }[] = [];
  for (const l of locks) {
    const p = base.find((b) => b.code === l.code);
    if (!p) {
      out.push({ code: l.code, reason: 'inconnu' });
      continue;
    }
    if (!p.adjustable && l.adjustable !== false && (l.min !== undefined || l.max !== undefined)) {
      out.push({ code: l.code, reason: 'non_ajustable' });
      continue;
    }
    const lo = p.type === 'money' ? firstBound(p, 'min') : p.min;
    const hi = p.type === 'money' ? firstBound(p, 'max') : p.max;
    const bad = (l.min !== undefined && lo !== undefined && l.min < lo) || (l.max !== undefined && hi !== undefined && l.max > hi) || (l.min !== undefined && l.max !== undefined && l.min > l.max);
    if (bad) out.push({ code: l.code, reason: 'hors_bornes' });
  }
  return out;
}
function firstBound(p: ParamDoc, k: 'min' | 'max'): number | undefined {
  const v = Object.values(p.by_currency ?? {}).map((b) => b[k]).filter((x): x is number => typeof x === 'number');
  if (v.length === 0) return undefined;
  return k === 'min' ? Math.min(...v) : Math.max(...v);
}

/* --------------------------------------------------------------- droits */

/** Roles de portee plateforme lus sur /me. Les droits reels sont rendus par `allowed_actions` : le serveur revalide toujours. */
export function parcoursRoles(me: Me | undefined): { author: boolean; publisher: boolean; expert: boolean; platformAdmin: boolean; orgAdmin: boolean } {
  const r: string[] = me?.platform_roles ?? [];
  return {
    author: r.includes('param_author') || r.includes('param_publisher'),
    publisher: r.includes('param_publisher'),
    expert: r.includes('param_reviewer') || r.includes('referent_sanitaire'),
    platformAdmin: r.includes('platform_admin'),
    orgAdmin: (me?.memberships ?? []).some((m) => m.role === 'admin'),
  };
}

/** Edition permise : brouillon et role d'ecriture (global : auteur ; Structure : administrateur de Structure). */
export function canEditVersion(v: Pick<ParcoursVersionView, 'status'> & { content: ParcoursDocument }, me: Me | undefined): boolean {
  if (v.status !== 'brouillon') return false;
  const r = parcoursRoles(me);
  return v.content.level === 'org' ? r.orgAdmin : r.author;
}

export function canDo(v: Pick<ParcoursVersionView, 'allowed_actions'>, a: ParcoursAction): boolean {
  return (v.allowed_actions ?? []).includes(a);
}

/** Auteur ou editeur : ne peut ni valider ni publier (quatre yeux, SEC-PARC-10/11). */
export function isEditor(v: Pick<ParcoursVersionView, 'editors' | 'author_id'>, meId: string | undefined): boolean {
  return !!meId && (v.author_id === meId || v.editors.includes(meId));
}

export const STATUS_ORDER: ParcoursStatus[] = ['brouillon', 'en_revision', 'valide', 'publie', 'archive'];

/* ---------------------------------------------------------------- erreurs */

/** Erreurs du moteur rattachees a un chemin `tasks[vente].day_param` ou `tasks[3].day` : retrouve celles d'une ligne. */
export function issuesFor(issues: readonly Issue[], list: string, code: string, index?: number): Issue[] {
  return issues.filter((i) => i.path.startsWith(`${list}[${code}]`) || (index !== undefined && i.path.startsWith(`${list}[${index}]`)));
}

/** Hote d'une URL de source : seul `https:` est accepte (SEC-PARC-19). */
export function safeSourceHost(url: string | undefined): string | null {
  if (!url) return null;
  try {
    const u = new URL(url);
    return u.protocol === 'https:' ? u.host : null;
  } catch {
    return null;
  }
}
