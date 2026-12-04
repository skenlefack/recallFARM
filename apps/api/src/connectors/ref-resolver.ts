/**
 * Restricted resolver of references for aggregator descriptors stored in the database (ADR-017 D2, N14).
 * - R1: ${env:X} only when X is declared by the template (fields[].env) or covered by PAYMENT_ENV_ALLOWLIST;
 *   the resolver copies the admitted variables at construction and never holds process.env.
 * - R9: ${secret:} and ${env:} only at the descriptor paths listed in the template's secret_paths.
 * File connectors (ADR-002) keep the unrestricted resolveEnv of template.ts.
 */
import { TemplateError } from './template';

export type RefKind = 'secret' | 'param' | 'env';

/** Resolves one reference found at a descriptor path (dot notation, array indexes as segments). */
export interface RefResolver {
  resolve(kind: RefKind, name: string, path: string): string;
}

export type RefPolicyCode = 'PAY-AGG-ENV-FORBIDDEN' | 'PAY-AGG-SECRET-REF';

/** A reference that is admitted but has no value (secret, env or param absent): X9 omits an optional header on it. */
export class MissingRefError extends TemplateError {}

/** A reference refused by R1 or R9: maps to a 422 with `code`. Carries the reference name, never a value. */
export class RefPolicyError extends TemplateError {
  constructor(
    readonly code: RefPolicyCode,
    readonly path: string,
    readonly ref: string,
  ) {
    super(
      code === 'PAY-AGG-SECRET-REF'
        ? `${path} : reference ${ref} interdite a ce chemin (secret_paths du modele)`
        : `${path} : variable d'environnement de ${ref} non autorisee (ni declaree par le modele ni dans PAYMENT_ENV_ALLOWLIST)`,
    );
  }
}

/** True when `path` matches one of the patterns; `*` stands for exactly one segment. */
export function matchesSecretPath(path: string, patterns: readonly string[]): boolean {
  const segs = path.split('.');
  return patterns.some((p) => {
    const ps = p.split('.');
    return ps.length === segs.length && ps.every((s, i) => s === '*' || s === segs[i]);
  });
}

const ENV_NAME = /^[A-Z0-9_]{1,64}$/;
const ENV_PREFIX = /^[A-Z][A-Z0-9_]{2,63}\*$/;

/**
 * Parses PAYMENT_ENV_ALLOWLIST ("NOKASH_*,CAMPAY_KEY"). A bare "*" or a prefix shorter than 3 characters would
 * expose the whole environment: refused (configuration error at start-up).
 */
export function parseEnvAllowlist(raw: string | undefined): string[] {
  const items = (raw ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const it of items)
    if (!ENV_NAME.test(it) && !ENV_PREFIX.test(it))
      throw new TemplateError(`PAYMENT_ENV_ALLOWLIST : "${it}" invalide (nom en majuscules ou prefixe d'au moins 3 caracteres suivi de *)`);
  return items;
}

/** R1: declared by the template or covered by the allowlist. */
export function envAdmitted(name: string, templateEnv: readonly string[], allowlist: readonly string[] = []): boolean {
  if (!ENV_NAME.test(name)) return false;
  if (templateEnv.includes(name)) return true;
  return allowlist.some((a) => (a.endsWith('*') ? name.startsWith(a.slice(0, -1)) : a === name));
}

export interface RestrictedResolverOptions {
  /** secret_paths of the template (R9). */
  secretPaths: readonly string[];
  /** Variables declared by the template fields (fields[].env), R1. */
  templateEnv: readonly string[];
  /** Parsed PAYMENT_ENV_ALLOWLIST (see parseEnvAllowlist). */
  envAllowlist?: readonly string[];
  /** Where admitted variables are read ONCE, at construction (e.g. process.env); nothing else is kept. */
  envSource?: Readonly<Record<string, string | undefined>>;
  /** Decrypted secrets of the version, by field name. */
  secrets?: (name: string) => string | undefined;
  /** Plain parameters of the version, by field name. */
  params?: Readonly<Record<string, string>>;
  /** Called with every resolved value (masking in errors and logs, S-02). */
  onResolved?: (value: string) => void;
}

export class RestrictedResolver implements RefResolver {
  private readonly env = new Map<string, string>();

  constructor(private readonly opts: RestrictedResolverOptions) {
    const source = opts.envSource ?? {};
    // Only names are enumerated; a value is read for admitted names only.
    for (const name of Object.keys(source)) {
      if (!envAdmitted(name, opts.templateEnv, opts.envAllowlist)) continue;
      const v = source[name];
      if (typeof v === 'string' && v !== '') this.env.set(name, v);
    }
  }

  resolve(kind: RefKind, name: string, path: string): string {
    const ref = `\${${kind}:${name}}`;
    let value: string | undefined;
    if (kind === 'param') {
      value = this.opts.params && Object.hasOwn(this.opts.params, name) ? this.opts.params[name] : undefined;
      if (value === undefined) throw new MissingRefError(`${path} : parametre ${name} absent`);
    } else {
      if (!matchesSecretPath(path, this.opts.secretPaths)) throw new RefPolicyError('PAY-AGG-SECRET-REF', path, ref);
      if (kind === 'env') {
        if (!envAdmitted(name, this.opts.templateEnv, this.opts.envAllowlist)) throw new RefPolicyError('PAY-AGG-ENV-FORBIDDEN', path, ref);
        value = this.env.get(name);
        if (value === undefined) throw new MissingRefError(`${path} : variable d'environnement ${name} absente`);
      } else {
        value = this.opts.secrets?.(name);
        if (value === undefined || value === '') throw new MissingRefError(`${path} : secret ${name} absent`);
      }
    }
    this.opts.onResolved?.(value);
    return value;
  }
}
