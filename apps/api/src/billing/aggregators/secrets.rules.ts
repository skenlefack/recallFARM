import { readFileSync } from 'fs';
import { join } from 'path';
import { validateAggregatorDescriptor } from '../../connectors/aggregator-validation';

/**
 * Pure rules of the secret routes (ADR-017 D2, task S-04). No value ever leaves these functions except through the sealed box:
 * every result is a code, a path, a name or a boolean. Unit-tested to 100 % of branches (secrets.spec.ts).
 */

/** Secret field of a template (agregateur-modele.schema.json `fields[]`, kind `secret`). */
export interface SecretField {
  name: string;
  env?: string;
  min_length?: number;
  required?: boolean;
  required_in_modes?: string[];
}

/** What the secret routes read from a template: secret fields and `secret_paths` (R9, used by the R3 check). */
export interface SecretTemplate {
  code: string;
  fields: SecretField[];
  params: string[];
  secret_paths: string[];
}

const TEMPLATE_CODE = /^[a-z0-9_]{2,30}$/;
const FIELD_NAME = /^[a-z0-9_]{1,40}$/;
/** Name of a secret (path parameter, DTO, column CHECK of B-01): single definition. */
export const SECRET_NAME = FIELD_NAME;
const ENV_NAME = /^[A-Z0-9_]{1,64}$/;

/** Floor of every secret field (ADR-017 D2 : `min_length` >= 12). */
export const SECRET_MIN_LENGTH_FLOOR = 12;
/** Same bound as the sealed box (MAX_SECRET_BYTES of secret-box.ts). */
export const SECRET_MAX_BYTES = 4096;
/** A hint (last 4 characters) is shown only for values of at least 16 characters (Q-PAY-08). */
export const HINT_MIN_LENGTH = 16;

/**
 * Parses a template file, keeping only what the secret routes need. Anything malformed gives `null` (the caller treats the
 * aggregator as "no template": names are then those the descriptors refer to).
 */
export function parseSecretTemplate(raw: string, code: string): SecretTemplate | null {
  let j: unknown;
  try {
    j = JSON.parse(raw);
  } catch {
    return null; // not JSON: no template (the lifecycle's own reader logs it)
  }
  const o = j as { template?: { code?: unknown }; fields?: unknown; secret_paths?: unknown };
  if (!o || typeof o !== 'object' || o.template?.code !== code) return null;
  const fields: SecretField[] = [];
  const params: string[] = [];
  for (const f of Array.isArray(o.fields) ? (o.fields as Array<Record<string, unknown>>) : []) {
    if (!f || typeof f !== 'object' || typeof f.name !== 'string' || !FIELD_NAME.test(f.name)) continue;
    if (f.kind === 'param') {
      params.push(f.name);
      continue;
    }
    if (f.kind !== 'secret') continue;
    fields.push({
      name: f.name,
      ...(typeof f.env === 'string' && ENV_NAME.test(f.env) ? { env: f.env } : {}),
      ...(Number.isSafeInteger(f.min_length) ? { min_length: f.min_length as number } : {}),
      required: f.required !== false,
      ...(Array.isArray(f.required_in_modes) ? { required_in_modes: (f.required_in_modes as unknown[]).filter((m): m is string => typeof m === 'string') } : {}),
    });
  }
  const secret_paths = Array.isArray(o.secret_paths) ? (o.secret_paths as unknown[]).filter((p): p is string => typeof p === 'string') : [];
  return { code, fields, params, secret_paths };
}

/** A template that the aggregator names but that cannot be read: the secret routes refuse (fail-closed), never "no template". */
export class TemplateUnavailableError extends Error {
  constructor(readonly code: 'DIR_MISSING' | 'CODE_INVALID' | 'FILE_UNREADABLE' | 'TEMPLATE_INVALID') {
    super(`modele illisible (${code})`);
    this.name = 'TemplateUnavailableError';
  }
}

/**
 * Template of an aggregator: `null` only when it has none (`template_code` NULL, source « vide »). A named template that cannot be
 * read (no PAYMENT_TEMPLATES_DIR, bad code, missing or unreadable file, invalid content) throws TemplateUnavailableError: the
 * routes answer 422 PAY-AGG-TEMPLATE instead of falling back on « any name referenced by the draft » (revue S-04, mineur 1).
 */
export function readSecretTemplate(code: string | null, dir: string | undefined = process.env.PAYMENT_TEMPLATES_DIR): SecretTemplate | null {
  if (code === null) return null;
  if (!dir) throw new TemplateUnavailableError('DIR_MISSING');
  if (!TEMPLATE_CODE.test(code)) throw new TemplateUnavailableError('CODE_INVALID');
  let raw: string;
  try {
    raw = readFileSync(join(dir, `${code}.json`), 'utf8');
  } catch (e) {
    throw Object.assign(new TemplateUnavailableError('FILE_UNREADABLE'), { cause: (e as NodeJS.ErrnoException).code });
  }
  const t = parseSecretTemplate(raw, code);
  if (!t) throw new TemplateUnavailableError('TEMPLATE_INVALID');
  return t;
}

/**
 * Variables an import may read (revue S-04, mineur 4 ; PAY-SEC-11), in depth with R1: declared by the template (checked by the
 * caller) AND covered by PAYMENT_ENV_ALLOWLIST (`NOM` or `PREFIXE*`, empty = nothing) AND never a variable of the application itself.
 */
export const ENV_DENYLIST: readonly RegExp[] = [
  /^JWT_/, /^DATABASE_URL$/, /^MIGRATION_DATABASE_URL$/, /^PAYMENT_WEBHOOK_SECRET$/, /^PAYMENT_SECRETS_KEYRING_FILE$/, /^REDIS_URL$/, /_PASSWORD$/,
];

export function envImportAllowed(name: string, allowlistRaw: string | undefined): boolean {
  if (ENV_DENYLIST.some((r) => r.test(name))) return false;
  const items = (allowlistRaw ?? '').split(',').map((x) => x.trim()).filter(Boolean);
  return items.some((a) => (/^[A-Z][A-Z0-9_]{2,63}\*$/.test(a) ? name.startsWith(a.slice(0, -1)) : a === name));
}

/** Minimum length of a secret field: the template's `min_length`, never below 12. */
export function minLengthOf(field: SecretField | undefined): number {
  return Math.max(SECRET_MIN_LENGTH_FLOOR, field?.min_length ?? SECRET_MIN_LENGTH_FLOOR);
}

/** Why a value is refused, as a code (never the value): `trop_court`, `trop_long`, `controle`, `espaces`. */
export type SecretFormatIssue = 'trop_court' | 'trop_long' | 'controle' | 'espaces';

// C0, DEL, C1, line and paragraph separators (built from code points: no invisible character in the source).
const CONTROL = new RegExp(`[${String.fromCharCode(0)}-${String.fromCharCode(0x1f)}${String.fromCharCode(0x7f)}-${String.fromCharCode(0x9f)}${String.fromCharCode(0x2028)}${String.fromCharCode(0x2029)}]`);

export function secretFormatIssue(value: string, minLength: number): SecretFormatIssue | null {
  if (Buffer.byteLength(value, 'utf8') > SECRET_MAX_BYTES) return 'trop_long';
  if ([...value].length < minLength) return 'trop_court';
  if (CONTROL.test(value)) return 'controle';
  if (value.trim() !== value) return 'espaces';
  return null;
}

export const FORMAT_MESSAGES: Record<SecretFormatIssue, string> = {
  trop_court: 'Valeur trop courte',
  trop_long: `Valeur de plus de ${SECRET_MAX_BYTES} octets`,
  controle: 'Caractere de controle interdit',
  espaces: 'Espace au debut ou a la fin',
};

/** Last 4 characters (code points) of a value of at least 16 characters, else `null` (Q-PAY-08). */
export function secretHint(value: string): string | null {
  const chars = [...value];
  return chars.length >= HINT_MIN_LENGTH ? chars.slice(-4).join('') : null;
}

/**
 * R6 (Q-PAY-19): after import, `${env:X}` becomes `${secret:name}` everywhere in the descriptor (composed strings included).
 * `envToName` maps an environment variable to the secret field it feeds. Returns a new document; `changed` says if anything moved.
 */
export function replaceEnvRefs(descriptor: unknown, envToName: Readonly<Record<string, string>>): { descriptor: unknown; changed: boolean } {
  let changed = false;
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      const out = v.replace(/\$\{env:([A-Z0-9_]{1,64})\}/g, (m, env: string) => (Object.hasOwn(envToName, env) ? `\${secret:${envToName[env]}}` : m));
      if (out !== v) changed = true;
      return out;
    }
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') return Object.fromEntries(Object.entries(v as Record<string, unknown>).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  const out = walk(descriptor);
  return { descriptor: out, changed };
}

/** Environment variables a descriptor refers to (`${env:X}`), at any depth. */
export function envRefsOf(descriptor: unknown): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') for (const m of v.matchAll(/\$\{env:([A-Z0-9_]{1,64})\}/g)) out.add(m[1]);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(walk);
  };
  walk(descriptor);
  return out;
}

/**
 * R3 at the moment a secret is defined: paths of the draft where the value appears as a literal (whole string or token, decoded
 * or not). Same rule as the descriptor validator (I-06, `validateAggregatorDescriptor`), applied to this one value; values under
 * 16 characters are not compared (the validator's own bound). The paths are masked by the validator if they contained the value.
 */
export function literalSecretPaths(descriptor: unknown, template: SecretTemplate | null, name: string, value: string): string[] {
  const issues = validateAggregatorDescriptor(descriptor, {
    template: {
      fields: (template?.fields ?? []).map((f) => ({ name: f.name, kind: 'secret' as const, ...(f.env ? { env: f.env } : {}) })),
      secret_paths: template?.secret_paths ?? [],
    },
    secretValues: { [name]: value },
  });
  return issues.filter((i) => i.rule === 'PAY-AGG-LITERAL-SECRET').map((i) => i.path);
}

/* ------------------------------ status view ------------------------------ */

/** One stored generation, metadata only (never `envelope`). */
export interface SecretRowMeta {
  name: string;
  generation: number;
  version_id: string | null;
  source: 'magasin' | 'env';
  kid: string;
  hint: string | null;
  set_by: string | null;
  set_at: Date;
}

export interface VersionMeta {
  id: string;
  state: string;
  mode: string | null;
  descriptor: Record<string, unknown>;
  secret_generations: Record<string, number>;
}

/** SecretStatusView of the contract (docs/contracts/paiement-agregateurs.openapi.json). */
export interface SecretStatusView {
  name: string;
  defined: boolean;
  source: 'magasin' | 'env' | 'absent';
  required: boolean;
  generation: number | null;
  pending_generation: number | null;
  kid: string | null;
  set_at: string | null;
  set_by: string | null;
  hint: string | null;
}

const OPEN_STATES = new Set(['brouillon', 'soumise', 'approuvee']);
const SECRET_REF = /\$\{secret:([a-z0-9_]{1,40})\}/g;

function secretRefsOf(descriptor: unknown): Set<string> {
  const out = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') for (const m of v.matchAll(SECRET_REF)) out.add(m[1]);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(walk);
  };
  walk(descriptor);
  return out;
}

/**
 * State of each secret, without any value:
 * - names: secret fields of the template, plus every `${secret:}` of the active and open versions;
 * - `generation` = the one the ACTIVE version froze (what runs); `pending_generation` = newest generation attached to the open version;
 * - no stored generation but the descriptor reads the field's declared variable (`${env:X}`, before import): `source: env`,
 *   `defined` = the variable is set (a boolean, the value is never read here).
 */
export function secretStatuses(input: {
  template: SecretTemplate | null;
  rows: readonly SecretRowMeta[];
  active: VersionMeta | null;
  open: VersionMeta | null;
  envDefined: (name: string) => boolean;
}): SecretStatusView[] {
  const { template, rows, active, open } = input;
  const fields = new Map((template?.fields ?? []).map((f) => [f.name, f]));
  const names = new Set<string>(fields.keys());
  for (const v of [active, open]) if (v) for (const n of secretRefsOf(v.descriptor)) names.add(n);
  const shownMode = open?.mode ?? active?.mode ?? null;
  const envRefs = new Set<string>([...(active ? envRefsOf(active.descriptor) : []), ...(open ? envRefsOf(open.descriptor) : [])]);
  return [...names].sort().map((name) => {
    const f = fields.get(name);
    const required = !f ? true : f.required !== false || (!!shownMode && (f.required_in_modes ?? []).includes(shownMode));
    const mine = rows.filter((r) => r.name === name);
    const frozen = active?.secret_generations[name];
    const current = frozen === undefined ? undefined : mine.find((r) => r.generation === frozen);
    const pending = open
      ? mine.filter((r) => r.version_id === open.id).sort((a, b) => b.generation - a.generation)[0]
      : undefined;
    const shown = current ?? pending;
    if (shown) {
      return {
        name, defined: true, source: shown.source, required,
        generation: current?.generation ?? null, pending_generation: pending?.generation ?? null,
        kid: shown.kid, set_at: shown.set_at.toISOString(), set_by: shown.set_by, hint: shown.hint,
      };
    }
    const viaEnv = !!f?.env && envRefs.has(f.env);
    return {
      name, defined: viaEnv && input.envDefined(f!.env!), source: viaEnv ? 'env' : 'absent', required,
      generation: null, pending_generation: null, kid: null, set_at: null, set_by: null, hint: null,
    };
  });
}

/** The open version among a list (one at most per aggregator), else `null`. */
export function openVersionOf<T extends { state: string }>(versions: readonly T[]): T | null {
  return versions.find((v) => OPEN_STATES.has(v.state)) ?? null;
}
