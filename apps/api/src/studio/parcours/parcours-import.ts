/**
 * Import at start-up of the draft paths of the repository (packages/params/parcours/*.json, MP-PARC-07, D-17 P-5, P-9).
 *
 *  - Every path is imported as a DRAFT (`brouillon`) of a GLOBAL path, never validated, never published: the only way out of
 *    `brouillon` is the studio's review by an attested expert (ADR-023 point 3, SEC-PARC-12, 24).
 *  - The SERVER stamps the provenance on every element (`origin: source`, file of the repository, date of the import), and the
 *    `a_valider` mark on the document AND on every element (never validated content); a file that declares a provenance itself is rejected (SEC-PARC-23: never accepted from a
 *    client, a file of the repository is no exception).
 *  - A file that fails the studio validation (draft purpose: `a_valider` marks allowed; at least one resolution stack) is
 *    rejected, never imported; a child path must be present or imported by an ACCEPTED file of the same run.
 *  - Idempotent: a version already present is skipped; a newer version becomes a new draft; an older one is skipped.
 *
 * `planParcoursImport` is pure (decisions only); `runParcoursImport` applies them through a port. The database adapter of
 * the port belongs to the studio API of the paths (MP-PARC-04, tables of DI-PARC-01).
 */
import { readdirSync, readFileSync } from 'fs';
import { join, resolve } from 'path';
import { defaultPacksDir } from '../../params/engine/packs-loader';
import { compareSemver, isPackVersion } from '../../params/engine/semver';
import { ParcoursCheck, ParcoursStack, validateParcours } from './parcours-validation';

/** Lists whose elements receive the provenance stamp (schema: `provenance` on each element). */
const STAMPED_LISTS = ['phases', 'tasks', 'health_steps', 'feeding', 'biosecurity', 'kpis', 'alerts', 'params', 'budget_lines', 'milestones'] as const;
const TOOL_PREFIX = 'depot:packages/params/parcours/';
const TOOL_MAX = 100;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

export function defaultParcoursDir(): string {
  return process.env.PARCOURS_DIR || resolve(defaultPacksDir(), '../parcours');
}

export interface RepoParcoursFile {
  file: string;
  /** Parsed JSON, or null when the file is not valid JSON. */
  doc: unknown;
}

/** Files of [dir] (`*.json`, sorted); a file that does not parse is kept with `doc: null` (rejected by the plan). */
export function loadRepoParcours(dir = defaultParcoursDir()): RepoParcoursFile[] {
  return readdirSync(dir)
    .filter((f) => f.endsWith('.json'))
    .sort()
    .map((file) => {
      try {
        return { file, doc: JSON.parse(readFileSync(join(dir, file), 'utf8')) as unknown };
      } catch (e) {
        if (e instanceof SyntaxError) return { file, doc: null };
        throw e;
      }
    });
}

/** Global paths already in the database: code and every version present (any status). */
export interface ExistingParcours {
  code: string;
  versions: string[];
}

export interface DraftToCreate {
  file: string;
  code: string;
  version: string;
  /** Always `brouillon`: an import never validates nor publishes. */
  status: 'brouillon';
  level: 'global';
  speculation: string;
  subject_type: string;
  title_key: string;
  /** Content with the server's provenance stamps and the document-level `a_valider` mark. */
  content: Obj;
  warnings: ParcoursCheck[];
}

export type ImportDecision =
  | { action: 'creer_brouillon'; draft: DraftToCreate }
  | { action: 'ignorer'; file: string; code: string; version: string; reason: 'version_presente' | 'version_anterieure' }
  | { action: 'rejeter'; file: string; code: string | null; errors: ParcoursCheck[] };

export interface ImportContext {
  /** Resolution stacks in which the path would be served. */
  stacks: (doc: Obj) => ParcoursStack[];
  /** Business date of the import (`YYYY-MM-DD`), written in the provenance. */
  today: string;
}

/** The content as the server stores it: provenance stamped on every element, document marked `a_valider`. */
export function stampProvenance(doc: Obj, file: string, today: string): Obj {
  const out = JSON.parse(JSON.stringify(doc)) as Obj;
  out.a_valider = true;
  const tool = `${TOOL_PREFIX}${file}`.slice(0, TOOL_MAX);
  for (const name of STAMPED_LISTS) {
    const items = out[name];
    if (!Array.isArray(items)) continue;
    for (const el of items) {
      if (!isObj(el)) continue;
      el.provenance = { origin: 'source', tool, date: today };
      el.a_valider = true;
    }
  }
  return out;
}

function declaresProvenance(doc: Obj): boolean {
  return STAMPED_LISTS.some((name) => Array.isArray(doc[name]) && (doc[name] as unknown[]).some((el) => isObj(el) && Object.prototype.hasOwnProperty.call(el, 'provenance')));
}

/** Decisions for the repository files against the paths already present (pure, deterministic, in file order). */
export function planParcoursImport(files: RepoParcoursFile[], existing: ExistingParcours[], ctx: ImportContext): ImportDecision[] {
  const present = new Map(existing.map((e) => [e.code, e.versions]));
  const seen = new Set<string>();
  // Shape checks first (no dependency between files).
  type Pending = { f: RepoParcoursFile; code: string; doc: Obj; content: Obj };
  const early = new Map<number, ImportDecision>();
  const pending = new Map<number, Pending>();
  files.forEach((f, i) => {
    const doc = f.doc;
    const code = isObj(doc) && typeof doc.code === 'string' ? doc.code : null;
    const reject = (path: string, c: string, message: string): void => {
      early.set(i, { action: 'rejeter', file: f.file, code, errors: [{ path, code: c, message }] });
    };
    if (!isObj(doc)) return reject('', 'json_invalide', 'fichier JSON illisible ou non objet');
    if (doc.level !== 'global' || Object.prototype.hasOwnProperty.call(doc, 'base') || Object.prototype.hasOwnProperty.call(doc, 'derived_from')) {
      return reject('level', 'import_global_seulement', 'seul un parcours global complet est importe depuis le depot');
    }
    if (declaresProvenance(doc)) return reject('', 'provenance_declaree', 'la provenance est posee par le serveur a l import, jamais par le fichier (SEC-PARC-23)');
    if (!isPackVersion(doc.version) || code === null) return reject('version', 'version_invalide', 'code et version MAJOR.MINOR.PATCH attendus');
    if (seen.has(code)) return reject('code', 'doublon', `deux fichiers du depot pour le parcours ${code}`);
    seen.add(code);
    pending.set(i, { f, code, doc, content: stampProvenance(doc, f.file, ctx.today) });
  });
  // Studio validation until stable: a child path must be ALREADY present or imported by an accepted file of this run (a
  // rejected file never vouches for a reference).
  const checks = new Map<number, ReturnType<typeof validateParcours>>();
  let accepted = new Set(pending.keys());
  for (let round = 0; round <= pending.size; round++) {
    const known = new Set<string>([...existing.map((e) => e.code), ...[...accepted].map((i) => pending.get(i)!.code)]);
    for (const [i, p] of pending) checks.set(i, validateParcours({ doc: p.content, purpose: 'brouillon', stacks: ctx.stacks(p.content), knownParcours: known }));
    const next = new Set([...pending.keys()].filter((i) => checks.get(i)!.errors.length === 0));
    if (next.size === accepted.size) break;
    accepted = next;
  }
  return files.map((f, i): ImportDecision => {
    const e = early.get(i);
    if (e) return e;
    const { code, doc, content } = pending.get(i)!;
    const checked = checks.get(i)!;
    if (checked.errors.length) return { action: 'rejeter', file: f.file, code, errors: checked.errors };
    const versions = present.get(code) ?? [];
    const version = doc.version as string;
    if (versions.includes(version)) return { action: 'ignorer', file: f.file, code, version, reason: 'version_presente' };
    if (versions.some((v) => isPackVersion(v) && compareSemver(v, version) > 0)) return { action: 'ignorer', file: f.file, code, version, reason: 'version_anterieure' };
    const subject = isObj(content.subject) ? content.subject : {};
    return {
      action: 'creer_brouillon',
      draft: {
        file: f.file,
        code,
        version,
        status: 'brouillon',
        level: 'global',
        speculation: String(content.speculation),
        subject_type: String(subject.type),
        title_key: String(content.title_key),
        content,
        warnings: checked.warnings,
      },
    };
  });
}

/** Persistence of the import (adapter: studio API of the paths, MP-PARC-04). */
export interface ParcoursImportPort {
  existing(): Promise<ExistingParcours[]>;
  /** Creates the path if needed and its version in `brouillon`, with an `importer` transition in the journal. */
  createDraft(draft: DraftToCreate): Promise<void>;
  /** Operator journal (a rejected file is reported, never silently dropped). */
  report(decision: Exclude<ImportDecision, { action: 'creer_brouillon' }>): Promise<void>;
}

export interface ImportSummary {
  created: string[];
  skipped: string[];
  rejected: string[];
}

/** Applies the plan through [port]; returns `code@version` lists. Never publishes. */
export async function runParcoursImport(port: ParcoursImportPort, files: RepoParcoursFile[], ctx: ImportContext): Promise<ImportSummary> {
  const plan = planParcoursImport(files, await port.existing(), ctx);
  const summary: ImportSummary = { created: [], skipped: [], rejected: [] };
  for (const d of plan) {
    if (d.action === 'creer_brouillon') {
      await port.createDraft(d.draft);
      summary.created.push(`${d.draft.code}@${d.draft.version}`);
    } else {
      await port.report(d);
      if (d.action === 'ignorer') summary.skipped.push(`${d.code}@${d.version}`);
      else summary.rejected.push(d.file);
    }
  }
  return summary;
}
