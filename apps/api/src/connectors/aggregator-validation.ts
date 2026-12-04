/**
 * Validation of an aggregator descriptor stored in the database (ADR-017 D8, I-06): shape only (no network,
 * no dependency on I-02..I-05). Refuses at least what docs/contracts/schemas/agregateur-descripteur.schema.json
 * refuses (contract test: aggregator-validation.contract.spec.ts), then applies the static part of R1-R9.
 *
 * Every issue carries the rule of the contract (details.rule of the 422): PAY-AGG-INVALID (shape, R2, R5, R7, R8),
 * PAY-AGG-HOST (R4), PAY-AGG-LITERAL-SECRET (R3), PAY-AGG-ENV-FORBIDDEN (R1, R6), PAY-AGG-SECRET-REF (R9).
 * Messages name a path and a rule, never a secret value.
 */
import { envAdmitted, matchesSecretPath } from './ref-resolver';

export type AggregatorRule = 'PAY-AGG-INVALID' | 'PAY-AGG-HOST' | 'PAY-AGG-LITERAL-SECRET' | 'PAY-AGG-ENV-FORBIDDEN' | 'PAY-AGG-SECRET-REF';

export interface AggregatorIssue {
  rule: AggregatorRule;
  /** Dot path in the descriptor ("" = the descriptor itself). */
  path: string;
  message: string;
}

/** The part of a template (agregateur-modele.schema.json) the validator needs. */
export interface AggregatorTemplateRef {
  fields: ReadonlyArray<{ name: string; kind: 'secret' | 'param'; env?: string; min_length?: number }>;
  secret_paths: readonly string[];
}

export interface AggregatorValidationOptions {
  template: AggregatorTemplateRef;
  /** Parsed PAYMENT_ENV_ALLOWLIST (R1). */
  envAllowlist?: readonly string[];
  /** PAYMENT_ALLOWED_HOSTS (R4). Absent: only https and the shape of the host are checked. */
  allowedHosts?: readonly string[];
  /** Known secret values by field name (R3); only values of at least 16 characters are used. */
  secretValues?: Readonly<Record<string, string>>;
  /** Fields whose secret has been imported into the encrypted store (R6): their ${env:} is refused. */
  importedSecrets?: readonly string[];
  /** Active version (R6, Q-PAY-19): no ${env:} at all. */
  forbidEnv?: boolean;
}

/* ------------------------------------------------------------------ shapes (mirror of the JSON Schema) */

type Shape =
  | { t: 'string'; pattern?: RegExp; min?: number; max?: number; enum?: readonly string[]; label?: string }
  | { t: 'int'; min?: number; max?: number }
  | { t: 'bool'; const?: boolean }
  | { t: 'any' }
  | { t: 'array'; items: Shape; min?: number; max?: number; unique?: boolean }
  | {
      t: 'object';
      props?: Record<string, Shape>;
      required?: readonly string[];
      /** Schema of other keys; absent = other keys refused (additionalProperties: false). */
      extra?: Shape;
      keys?: RegExp | readonly string[];
      minProps?: number;
      maxProps?: number;
    }
  | { t: 'union'; label: string; pick: (v: unknown) => Shape | null }
  | { t: 'lazy'; get: () => Shape };

const s = (pattern?: RegExp, extra: Partial<{ min: number; max: number; label: string }> = {}): Shape => ({ t: 'string', pattern, ...extra });
const str: Shape = { t: 'string' };
const en = (...values: string[]): Shape => ({ t: 'string', enum: values });
const int = (min?: number, max?: number): Shape => ({ t: 'int', min, max });
const bool: Shape = { t: 'bool' };
const any: Shape = { t: 'any' };
const arr = (items: Shape, o: { min?: number; max?: number; unique?: boolean } = {}): Shape => ({ t: 'array', items, ...o });
const obj = (props: Record<string, Shape>, required: readonly string[] = [], o: Partial<Extract<Shape, { t: 'object' }>> = {}): Shape => ({
  t: 'object',
  props,
  required,
  ...o,
});

const JSON_PATH = s(/^[A-Za-z0-9_-]+(\.[A-Za-z0-9_-]+)*$/, { min: 1, max: 200, label: 'chemin pointe' });
const SECRET_REF = s(/^\$\{(secret:[a-z0-9_]{1,40}|env:[A-Z0-9_]{1,64})\}$/, { label: 'reference ${secret:nom} ou ${env:NOM}' });
const HEADER_NAME = /^[A-Za-z0-9-]{1,64}$/;
const HEADERS: Shape = { t: 'object', keys: HEADER_NAME, extra: s(undefined, { max: 500 }) };
const STATUS_PAY = en('confirme', 'echoue', 'en_attente');
const STATUS_REFUND = en('rembourse', 'echoue', 'en_attente');
const OUTCOME_CLASS = en('accepte', 'refus_sur', 'indisponible', 'inconnu');
const SCALAR: Shape = { t: 'union', label: 'texte, nombre ou booleen', pick: (v) => (['string', 'number', 'boolean'].includes(typeof v) ? any : null) };

const AUTH: Shape = {
  t: 'union',
  label: 'auth.type : none, bearer, basic, header, query ou oauth2_client_credentials',
  pick: (v) => {
    switch (isObj(v) ? v.type : undefined) {
      case 'none':
        return obj({ type: any }, ['type']);
      case 'bearer':
        return obj({ type: any, token: SECRET_REF }, ['type', 'token']);
      case 'basic':
        return obj({ type: any, username: str, password: SECRET_REF }, ['type', 'username', 'password']);
      case 'header':
      case 'query':
        return obj({ type: any, name: str, value: SECRET_REF }, ['type', 'name', 'value']);
      case 'oauth2_client_credentials':
        return obj(
          {
            type: any,
            token_url: s(/^https:\/\//),
            client_id: str,
            client_secret: SECRET_REF,
            scope: str,
            client_auth: en('basic', 'body'),
            extra: { t: 'object', extra: str },
            token_path: JSON_PATH,
            expires_path: JSON_PATH,
          },
          ['type', 'token_url', 'client_id', 'client_secret'],
        );
      default:
        return null;
    }
  },
};

const SIGN = obj(
  {
    algo: en('hmac_sha256', 'hmac_sha512'),
    secret: SECRET_REF,
    fields: arr(
      { t: 'union', label: 'chemin pointe ou { value }', pick: (v) => (typeof v === 'string' ? JSON_PATH : isObj(v) ? obj({ value: str }, ['value']) : null) },
      { min: 1, max: 12 },
    ),
    separator: s(undefined, { max: 3 }),
    missing: str,
    encoding: en('hex', 'base64'),
    header: s(HEADER_NAME),
    header_format: str,
    timestamp: en('unix_s', 'unix_ms', 'iso'),
    empty: en('as_is', 'missing'),
  },
  ['algo', 'secret', 'fields', 'header'],
);

const MATCHER = obj({ equals: str, prefix: str, suffix: str, contains: str }, [], { minProps: 1, maxProps: 1 });

const OUTCOME = obj(
  {
    path: JSON_PATH,
    message_path: JSON_PATH,
    case_insensitive: bool,
    http: { t: 'object', keys: /^([1-5]xx|[1-5][0-9]{2})$/, extra: OUTCOME_CLASS },
    rules: arr(obj({ match: MATCHER, message: MATCHER, class: OUTCOME_CLASS, failover: { t: 'bool', const: false } }, ['match', 'class']), { min: 1, max: 30 }),
    default: OUTCOME_CLASS,
  },
  ['path', 'rules'],
);

const LIMITS = obj({
  currency: s(/^[A-Z]{3}$/),
  min_amount_minor: int(0),
  max_amount_minor: int(1),
  daily_payin_minor: int(1),
  daily_payout_minor: int(1),
  day_tz: str,
});

/** Properties of the `request` definition; each use adds its own and refuses the others (unevaluatedProperties). */
function requestProps(): Record<string, Shape> {
  return {
    method: en('GET', 'POST', 'PUT', 'PATCH'),
    url: s(/^(\/|https:\/\/)/, { min: 1, max: 500 }),
    format: en('json', 'form', 'none'),
    headers: HEADERS,
    body: any,
    auth: AUTH,
    success: obj({ http: arr({ t: 'int' }), path: JSON_PATH, equals: arr(SCALAR) }),
    timeout_ms: int(1000, 60000),
    sign: SIGN,
    pre: { t: 'lazy', get: () => PRE },
    outcome: OUTCOME,
    result: { t: 'object', extra: any },
  };
}
const request = (more: Record<string, Shape> = {}, required: readonly string[] = []): Shape => obj({ ...requestProps(), ...more }, required);

const PRE: Shape = obj({ as: s(/^[a-z][a-z0-9_]{1,30}$/), request: request({}, ['url']), value: JSON_PATH, ttl_s: int(0, 3600) }, ['as', 'request', 'value']);

const INBOUND_AUTH: Shape = {
  t: 'union',
  label: 'inbound_auth.type : header, hmac_sha256, hmac_sha512 ou hmac_fields',
  pick: (v) => {
    switch (isObj(v) ? v.type : undefined) {
      case 'header':
        return obj({ type: any, name: str, value: SECRET_REF }, ['type', 'name', 'value']);
      case 'hmac_sha256':
      case 'hmac_sha512':
        return obj(
          { type: any, header: str, secret: SECRET_REF, encoding: en('hex', 'base64'), prefix: str, timestamp_header: str, tolerance_s: int(10, 3600), signed_payload: str },
          ['type', 'header', 'secret'],
        );
      case 'hmac_fields':
        return obj(
          {
            type: any,
            algo: en('sha256', 'sha512'),
            secret: SECRET_REF,
            encoding: en('hex', 'base64'),
            header: s(HEADER_NAME),
            header_pairs: obj({ pair_separator: str, kv_separator: str, signature_key: str, timestamp_key: str, timestamp_signed: bool }, ['signature_key']),
            tolerance_s: int(10, 3600),
            separator: s(undefined, { max: 3 }),
            missing: str,
            variants: arr(
              obj({ name: s(/^[a-z0-9_]{2,30}$/), fields: arr(JSON_PATH, { min: 1, max: 12 }), methods: arr(s(/^[a-z0-9_]{2,30}$/)) }, ['name', 'fields']),
              { min: 1, max: 4 },
            ),
          },
          ['type', 'algo', 'secret', 'header', 'variants'],
        );
      default:
        return null;
    }
  },
};

const PAYER_FIELD = obj(
  { name: en('payer_name', 'payer_email'), normalize: en('none', 'ascii_alnum_space', 'lower_trim'), pattern: s(undefined, { max: 200 }), max_length: int(1, 254) },
  ['name'],
);

const METHOD_VARIANT = obj({
  vars: { t: 'object', keys: /^[a-z][a-z0-9_]{0,30}$/, extra: s(undefined, { max: 100 }) },
  initiate: request({ result: obj({ ref: JSON_PATH, redirect_url: JSON_PATH }, [], { extra: any }) }),
  ussd_push: bool,
  redirect: bool,
  payer_fields: arr(PAYER_FIELD, { unique: true }),
  limits: LIMITS,
});

const AMOUNT_UNIT = en('minor', 'major');
const DEDUPE = arr(JSON_PATH, { min: 1, max: 4 });
const KEEP = arr(JSON_PATH, { max: 20 });

const PAYMENT = obj(
  {
    methods: { t: 'object', keys: /^[a-z0-9_]{2,30}$/, extra: METHOD_VARIANT, minProps: 1 },
    initiate: request({ result: obj({ ref: JSON_PATH, redirect_url: JSON_PATH }, ['ref'], { extra: any }), ussd_push: bool }, ['url', 'result']),
    webhook: obj(
      {
        payment_id: JSON_PATH,
        ref: JSON_PATH,
        status: JSON_PATH,
        status_map: { t: 'object', extra: STATUS_PAY },
        fees_minor: JSON_PATH,
        amount_minor: JSON_PATH,
        currency: JSON_PATH,
        ack: any,
        inbound_auth: INBOUND_AUTH,
        dedupe: DEDUPE,
        amount_unit: AMOUNT_UNIT,
        keep_fields: KEEP,
      },
      ['status', 'status_map'],
    ),
    status: request({ min_interval_s: int(0, 3600), result: obj({}, ['status', 'status_map'], { extra: any }), amount_unit: AMOUNT_UNIT }, ['url']),
    refund: request({ safe_retry: bool }, ['url']),
    refund_status: request({}, ['url']),
    list: request({}, ['url']),
    probe: request({}, ['url']),
    balance: request({ result: obj({ amount_minor: JSON_PATH, currency: JSON_PATH }, [], { extra: any }) }, ['url']),
    refund_webhook: obj(
      {
        refund_id: JSON_PATH,
        ref: JSON_PATH,
        status: JSON_PATH,
        status_map: { t: 'object', extra: STATUS_REFUND },
        amount_minor: JSON_PATH,
        ack: any,
        inbound_auth: INBOUND_AUTH,
        dedupe: DEDUPE,
        keep_fields: KEEP,
        amount_unit: AMOUNT_UNIT,
      },
      ['status', 'status_map'],
    ),
  },
  ['initiate', 'webhook', 'methods'],
);

const MODE = obj({ headers: HEADERS, limits: LIMITS });

const DESCRIPTOR: Shape = obj(
  {
    label: s(undefined, { max: 80 }),
    base_url: s(/^https:\/\//),
    auth: AUTH,
    phone_format: en('e164', 'e164_no_plus', 'national'),
    national_prefix: s(/^[0-9]{1,4}$/),
    inbound_auth: INBOUND_AUTH,
    optional_headers: arr(s(/^[a-z0-9-]{1,64}$/), { unique: true }),
    modes: { t: 'object', keys: ['integration', 'production'], extra: MODE },
    payment: PAYMENT,
    redirect_hosts: arr(s(/^[a-z0-9.-]+$/)),
  },
  ['base_url', 'inbound_auth', 'payment'],
);

/* ------------------------------------------------------------------ shape checker */

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (isObj(v))
    return `{${Object.keys(v)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(v[k])}`)
      .join(',')}}`;
  return JSON.stringify(v);
}

const join = (path: string, key: string | number) => (path ? `${path}.${key}` : String(key));

function check(shape: Shape, v: unknown, path: string, out: AggregatorIssue[]): void {
  const bad = (message: string): void => void out.push({ rule: 'PAY-AGG-INVALID', path, message: `${path || 'descripteur'} : ${message}` });
  switch (shape.t) {
    case 'any':
      return;
    case 'lazy':
      return check(shape.get(), v, path, out);
    case 'string':
      if (typeof v !== 'string') return bad('texte attendu');
      if (shape.enum && !shape.enum.includes(v)) return bad(`valeur admise : ${shape.enum.join(', ')}`);
      if (shape.min !== undefined && [...v].length < shape.min) return bad(`au moins ${shape.min} caractere(s)`);
      if (shape.max !== undefined && [...v].length > shape.max) return bad(`au plus ${shape.max} caracteres`);
      if (shape.pattern && !shape.pattern.test(v)) return bad(`forme invalide${shape.label ? ` (${shape.label})` : ''}`);
      return;
    case 'int':
      if (typeof v !== 'number' || !Number.isInteger(v)) return bad('entier attendu');
      if (shape.min !== undefined && v < shape.min) return bad(`au moins ${shape.min}`);
      if (shape.max !== undefined && v > shape.max) return bad(`au plus ${shape.max}`);
      return;
    case 'bool':
      if (typeof v !== 'boolean') return bad('booleen attendu');
      if (shape.const !== undefined && v !== shape.const)
        return bad(path.endsWith('.failover') ? 'seul false est admis : pas de repli automatique (R8, Q-PAY-18)' : `seul ${shape.const} est admis`);
      return;
    case 'array': {
      if (!Array.isArray(v)) return bad('liste attendue');
      if (shape.min !== undefined && v.length < shape.min) return bad(`au moins ${shape.min} element(s)`);
      if (shape.max !== undefined && v.length > shape.max) return bad(`au plus ${shape.max} elements`);
      if (shape.unique && new Set(v.map(canonical)).size !== v.length) bad('elements en double');
      v.forEach((item, i) => check(shape.items, item, join(path, i), out));
      return;
    }
    case 'union': {
      const picked = shape.pick(v);
      if (!picked) return bad(shape.label);
      return check(picked, v, path, out);
    }
    case 'object': {
      if (!isObj(v)) return bad('objet attendu');
      const keys = Object.keys(v);
      if (shape.minProps !== undefined && keys.length < shape.minProps) bad(`au moins ${shape.minProps} cle(s)`);
      if (shape.maxProps !== undefined && keys.length > shape.maxProps) bad(`au plus ${shape.maxProps} cle(s)`);
      for (const r of shape.required ?? []) if (!Object.hasOwn(v, r)) out.push({ rule: 'PAY-AGG-INVALID', path: join(path, r), message: `${join(path, r)} : requis` });
      for (const k of keys) {
        const p = join(path, k);
        if (shape.keys) {
          const okKey = shape.keys instanceof RegExp ? shape.keys.test(k) : shape.keys.includes(k);
          if (!okKey) {
            out.push({ rule: 'PAY-AGG-INVALID', path: p, message: `${p} : nom de cle invalide` });
            continue;
          }
        }
        const known = shape.props && Object.hasOwn(shape.props, k) ? shape.props[k] : undefined;
        if (known) check(known, v[k], p, out);
        else if (shape.extra) check(shape.extra, v[k], p, out);
        else out.push({ rule: 'PAY-AGG-INVALID', path: p, message: `${p} : cle inconnue` });
      }
      return;
    }
  }
}

/* ------------------------------------------------------------------ R1-R9 */

const ANY_REF = /\$\{[^}]*\}?/g;
const REF = /^\$\{(secret|param|env):([A-Za-z0-9_]+)\}$/;
const SECRET_OR_ENV = /\$\{(?:secret:[a-z0-9_]{1,40}|env:[A-Z0-9_]{1,64})\}/;
const ONLY_VARS = /^(\s*\{\{\s*[a-z0-9_]+(?:\.[a-z0-9_]+)*\s*\}\}\s*)+$/i;

/** Every string of the descriptor with its path (object keys and array indexes as segments). */
function strings(v: unknown, path: string, out: Array<[string, string]> = []): Array<[string, string]> {
  if (typeof v === 'string') out.push([path, v]);
  else if (Array.isArray(v)) v.forEach((x, i) => strings(x, join(path, i), out));
  else if (isObj(v)) for (const [k, x] of Object.entries(v)) strings(x, join(path, k), out);
  return out;
}

function checkReferences(d: Record<string, unknown>, o: AggregatorValidationOptions, out: AggregatorIssue[]) {
  const fields = new Map(o.template.fields.map((f) => [f.name, f]));
  const templateEnv = o.template.fields.map((f) => f.env).filter((e): e is string => !!e);
  const importedEnv = new Set(
    (o.importedSecrets ?? [])
      .map((n) => fields.get(n)?.env)
      .filter((e): e is string => !!e),
  );
  for (const [path, value] of strings(d, '')) {
    for (const m of value.matchAll(ANY_REF)) {
      const ref = REF.exec(m[0]);
      const kind = ref?.[1];
      const name = ref?.[2] ?? '';
      const wellFormed =
        !!ref && (kind === 'env' ? /^[A-Z0-9_]{1,64}$/.test(name) : /^[a-z0-9_]{1,40}$/.test(name)) && (kind === 'env' || fields.has(name));
      if (!wellFormed) {
        out.push({ rule: 'PAY-AGG-INVALID', path, message: `${path} : reference invalide ou champ inconnu du modele (attendu \${secret:nom} ou \${param:nom} d'un champ du modele, ou \${env:NOM})` });
        continue;
      }
      if (kind === 'param') {
        if (fields.get(name)!.kind !== 'param') out.push({ rule: 'PAY-AGG-INVALID', path, message: `${path} : ${m[0]} designe un secret, utiliser \${secret:${name}}` });
        continue;
      }
      if (kind === 'secret' && fields.get(name)!.kind !== 'secret') {
        out.push({ rule: 'PAY-AGG-INVALID', path, message: `${path} : ${m[0]} designe un parametre, utiliser \${param:${name}}` });
        continue;
      }
      // R9: a secret or env reference only at the template's secret paths.
      if (!matchesSecretPath(path, o.template.secret_paths)) {
        out.push({ rule: 'PAY-AGG-SECRET-REF', path, message: `${path} : reference ${m[0]} interdite a ce chemin (R9, secret_paths du modele)` });
        continue;
      }
      if (kind === 'env') {
        // R1: declared by the template or covered by PAYMENT_ENV_ALLOWLIST.
        if (!envAdmitted(name, templateEnv, o.envAllowlist))
          out.push({ rule: 'PAY-AGG-ENV-FORBIDDEN', path, message: `${path} : ${m[0]} non autorisee (R1 : ni declaree par le modele ni dans PAYMENT_ENV_ALLOWLIST)` });
        // R6: after import, ${secret:} only; an active version never falls back on the environment.
        else if (o.forbidEnv)
          out.push({ rule: 'PAY-AGG-ENV-FORBIDDEN', path, message: `${path} : ${m[0]} interdite dans une version active (R6, Q-PAY-19 : \${secret:} seulement)` });
        else if (importedEnv.has(name))
          out.push({ rule: 'PAY-AGG-ENV-FORBIDDEN', path, message: `${path} : ${m[0]} interdite, le secret a ete importe (R6 : \${secret:} seulement)` });
      }
    }
  }
}

/**
 * Keys with a dot (or empty) make paths ambiguous for secret_paths (R2, R9): refused everywhere, even in body and ack.
 * `__proto__` is refused everywhere too: in a free object (body, ack) it would change the prototype of the rendered copy.
 */
function checkKeys(v: unknown, path: string, out: AggregatorIssue[]) {
  if (Array.isArray(v)) v.forEach((x, i) => checkKeys(x, join(path, i), out));
  else if (isObj(v))
    for (const [k, x] of Object.entries(v)) {
      if (!k || k.includes('.'))
        out.push({ rule: 'PAY-AGG-INVALID', path: path || 'descriptor', message: `${path || 'descripteur'} : cle vide ou contenant un point (chemins ambigus)` });
      else if (k === '__proto__') out.push({ rule: 'PAY-AGG-INVALID', path: path || 'descriptor', message: `${path || 'descripteur'} : cle __proto__ interdite` });
      else checkKeys(x, join(path, k), out);
    }
}

/** R2: every concrete path matching secret_paths carries a reference (a composed string is admitted). */
function checkSecretPathsCarryRefs(d: Record<string, unknown>, o: AggregatorValidationOptions, out: AggregatorIssue[]) {
  for (const [path, value] of strings(d, '')) {
    if (!matchesSecretPath(path, o.template.secret_paths)) continue;
    // A value made only of {{variables}} (e.g. a one-time code from `pre`) holds no literal: admitted.
    if (SECRET_OR_ENV.test(value) || ONLY_VARS.test(value)) continue;
    out.push({ rule: 'PAY-AGG-INVALID', path, message: `${path} : un chemin de secret doit porter une reference \${secret:} ou \${env:} (R2), jamais une valeur` });
  }
}

/** R3: no value and no token of the descriptor equals a known secret of at least 16 characters. No substring search. */
function checkLiteralSecrets(d: Record<string, unknown>, o: AggregatorValidationOptions, out: AggregatorIssue[]) {
  const secrets = Object.values(o.secretValues ?? {}).filter((v) => typeof v === 'string' && v.length >= 16);
  if (!secrets.length) return;
  const decode = (t: string) => {
    try {
      return decodeURIComponent(t);
    } catch {
      return t; // Not percent-encoded text: compared as is.
    }
  };
  const visit = (path: string, text: string) => {
    const candidates = new Set<string>([text, decode(text)]);
    for (const t of text.split(/[^A-Za-z0-9]+/)) candidates.add(t);
    for (const t of text.split(/[\s?&=#,;:"'()<>{}[\]|\\/]+/)) {
      candidates.add(t);
      candidates.add(decode(t));
    }
    if (secrets.some((sv) => candidates.has(sv)))
      out.push({ rule: 'PAY-AGG-LITERAL-SECRET', path, message: `${path} : valeur litterale d'un secret (R3) ; utiliser une reference \${secret:}` });
  };
  const walk = (v: unknown, path: string) => {
    if (typeof v === 'string') visit(path, v);
    else if (Array.isArray(v)) v.forEach((x, i) => walk(x, join(path, i)));
    else if (isObj(v))
      for (const [k, x] of Object.entries(v)) {
        visit(join(path, k), k);
        walk(x, join(path, k));
      }
  };
  walk(d, '');
}

/** Every URL of the descriptor (R4). */
function urls(d: Record<string, unknown>): Array<[string, string]> {
  return strings(d, '').filter(([p]) => /(^|\.)(base_url|url|token_url)$/.test(p));
}

/** R4: https, a literal host (no template), no user info, default port, host in PAYMENT_ALLOWED_HOSTS. */
function checkHosts(d: Record<string, unknown>, o: AggregatorValidationOptions, out: AggregatorIssue[]) {
  const allowed = o.allowedHosts?.map((h) => h.toLowerCase());
  for (const [path, url] of urls(d)) {
    if (url.startsWith('/')) {
      if (url.startsWith('//')) out.push({ rule: 'PAY-AGG-HOST', path, message: `${path} : chemin relatif « // » interdit (changerait d'hote)` });
      continue;
    }
    const m = /^https:\/\/([^/?#]*)/.exec(url);
    if (!m) {
      out.push({ rule: 'PAY-AGG-HOST', path, message: `${path} : https obligatoire (R4)` });
      continue;
    }
    const authority = m[1];
    if (/[{}$]/.test(authority) || authority.includes('@') || !/^[a-z0-9.-]+(:443)?$/i.test(authority)) {
      out.push({ rule: 'PAY-AGG-HOST', path, message: `${path} : hote ecrit en clair attendu (sans variable, identifiant ni port autre que 443) (R4)` });
      continue;
    }
    const host = authority.replace(/:443$/, '').toLowerCase();
    if (allowed && !allowed.includes(host)) out.push({ rule: 'PAY-AGG-HOST', path, message: `${path} : hote ${host} hors PAYMENT_ALLOWED_HOSTS (R4)` });
  }
}

/** Inbound auth that applies to a webhook: its own, else the connector's. */
function inboundFor(d: Record<string, unknown>, webhook: Record<string, unknown>): Record<string, unknown> | undefined {
  const own = webhook.inbound_auth;
  if (isObj(own)) return own;
  return isObj(d.inbound_auth) ? d.inbound_auth : undefined;
}

/** R5: with hmac_fields, every path the callback reads is signed in every variant. */
function checkSignedReads(d: Record<string, unknown>, out: AggregatorIssue[]) {
  const p = isObj(d.payment) ? d.payment : {};
  const hooks: Array<[string, unknown, string[]]> = [
    ['payment.webhook', p.webhook, ['payment_id', 'ref', 'status', 'amount_minor', 'currency', 'fees_minor']],
    ['payment.refund_webhook', p.refund_webhook, ['refund_id', 'ref', 'status', 'amount_minor']],
  ];
  for (const [where, hook, keys] of hooks) {
    if (!isObj(hook)) continue;
    const auth = inboundFor(d, hook);
    if (!auth || auth.type !== 'hmac_fields' || !Array.isArray(auth.variants)) continue;
    const reads = new Set<string>();
    for (const k of keys) if (typeof hook[k] === 'string') reads.add(hook[k] as string);
    if (Array.isArray(hook.dedupe)) for (const k of hook.dedupe) if (typeof k === 'string') reads.add(k);
    for (const v of auth.variants) {
      if (!isObj(v) || !Array.isArray(v.fields)) continue;
      for (const r of reads)
        if (!v.fields.includes(r))
          out.push({ rule: 'PAY-AGG-INVALID', path: `${where}`, message: `${where} : le champ lu ${r} n'est pas signe dans la variante ${String(v.name)} (R5)` });
    }
  }
}

/** R7 and the semantic checks the schema cannot express. */
function checkSemantics(d: Record<string, unknown>, out: AggregatorIssue[]) {
  const bad = (path: string, message: string): void => void out.push({ rule: 'PAY-AGG-INVALID', path, message: `${path} : ${message}` });
  const p = isObj(d.payment) ? d.payment : {};
  const init = isObj(p.initiate) ? p.initiate : {};
  const methods = isObj(p.methods) ? p.methods : {};
  const hasRedirectHosts = Array.isArray(d.redirect_hosts) && d.redirect_hosts.length > 0;
  const redirectPath = (r: unknown) => isObj(r) && typeof r.redirect_url === 'string';
  if (redirectPath(init.result) && !hasRedirectHosts) bad('payment.initiate.result.redirect_url', 'redirect_hosts requis (R7)');
  // N3: an initiation is classified by explicit classes; without them a 200 + business status would be guessed.
  if (isObj(p.initiate) && !isObj(init.outcome)) bad('payment.initiate.outcome', "requis : classes d'issue explicites (N3, X3)");
  for (const [code, mv] of Object.entries(methods)) {
    if (!isObj(mv)) continue;
    const mInit = isObj(mv.initiate) ? mv.initiate : {};
    const where = `payment.methods.${code}`;
    if (redirectPath(mInit.result) && !hasRedirectHosts) bad(`${where}.initiate.result.redirect_url`, 'redirect_hosts requis (R7)');
    if (mv.redirect === true && !redirectPath(mInit.result) && !redirectPath(init.result)) bad(`${where}.redirect`, 'result.redirect_url requis pour un moyen avec redirection');
    if (Array.isArray(mv.payer_fields))
      mv.payer_fields.forEach((f, i) => {
        if (isObj(f) && typeof f.pattern === 'string') {
          const issue = patternIssue(f.pattern);
          if (issue) bad(`${where}.payer_fields.${i}.pattern`, issue);
        }
      });
  }
  const signs: Array<[string, unknown]> = [['payment.initiate.sign', init.sign]];
  for (const [code, mv] of Object.entries(methods)) if (isObj(mv) && isObj(mv.initiate)) signs.push([`payment.methods.${code}.initiate.sign`, mv.initiate.sign]);
  for (const [where, sign] of signs)
    if (isObj(sign) && typeof sign.header_format === 'string' && sign.header_format.split('{{signature}}').length !== 2)
      bad(`${where}.header_format`, 'doit contenir {{signature}} une seule fois');
  if (isObj(p.webhook) && !p.webhook.payment_id && !p.webhook.ref) bad('payment.webhook', 'payment_id ou ref requis');
  // Money (revue M1): a confirmation is always checked against the amount of the payment, by callback and by status.
  if (isObj(p.webhook) && typeof p.webhook.amount_minor !== 'string') bad('payment.webhook.amount_minor', 'requis : une confirmation est toujours controlee sur le montant');
  if (isObj(p.status) && isObj(p.status.result) && typeof p.status.result.amount_minor !== 'string')
    bad('payment.status.result.amount_minor', 'requis : une confirmation est toujours controlee sur le montant');
  if (isObj(p.refund)) {
    const r = p.refund;
    const text = JSON.stringify([r.url, r.headers, r.body]);
    if (!/\{\{\s*refund_id\s*\}\}/i.test(text)) bad('payment.refund', "{{refund_id}} requis (url, headers ou body) comme cle d'idempotence");
  }
  if (isObj(p.status) && isObj(p.status.result) && isObj(p.status.result.status_map))
    for (const [k, v] of Object.entries(p.status.result.status_map))
      if (!['confirme', 'echoue', 'en_attente'].includes(v as string)) bad(`payment.status.result.status_map.${k}`, 'confirme, echoue ou en_attente');
  if (d.phone_format === 'national' && !d.national_prefix) bad('national_prefix', 'requis avec phone_format "national"');
}

/* ------------------------------------------------------------------ payer fields (X8) */

/**
 * Closed list of payer formats (no free regular expression: an admin-written regex is a ReDoS vector, revue I-06
 * bloquant 1). The schema still carries `pattern` (a format field is requested in requests.md); a pattern is
 * admitted only when it is, character for character, one of the four forms below, with its lengths. It is
 * recognised by a strict grammar and NEVER compiled: the value is checked by fixed code.
 */
export type PayerFormat =
  | { kind: 'ascii_alnum_space'; min: number; max: number }
  | { kind: 'digits'; min: number; max: number }
  | { kind: 'phone_e164'; min: number; max: number }
  | { kind: 'email'; localMin: number; localMax: number; domainMin: number; domainMax: number };

const RANGE = '\\{([0-9]{1,3}),([0-9]{1,3})\\}';
const FORMS: Array<[RegExp, (n: number[]) => PayerFormat]> = [
  [new RegExp(`^\\^\\[A-Za-z0-9 \\]${RANGE}\\$$`), ([min, max]) => ({ kind: 'ascii_alnum_space', min, max })],
  [new RegExp(`^\\^\\[0-9\\]${RANGE}\\$$`), ([min, max]) => ({ kind: 'digits', min, max })],
  [new RegExp(`^\\^\\\\\\+\\[0-9\\]${RANGE}\\$$`), ([min, max]) => ({ kind: 'phone_e164', min, max })],
  [
    new RegExp(`^\\^\\[\\^@\\\\s\\]${RANGE}@\\[\\^@\\\\s\\]${RANGE}\\$$`),
    ([localMin, localMax, domainMin, domainMax]) => ({ kind: 'email', localMin, localMax, domainMin, domainMax }),
  ],
];

/** Recognises one of the closed forms, or null (refused). */
export function parsePayerFormat(pattern: string): PayerFormat | null {
  if (typeof pattern !== 'string' || pattern.length > 60) return null;
  for (const [re, make] of FORMS) {
    const m = re.exec(pattern);
    if (!m) continue;
    const n = m.slice(1).map(Number);
    for (let i = 0; i < n.length; i += 2) if (n[i] > n[i + 1] || n[i + 1] > 254) return null;
    return make(n);
  }
  return null;
}

/** Why a pattern is refused, or null. */
export function patternIssue(pattern: string): string | null {
  return parsePayerFormat(pattern)
    ? null
    : 'format non admis : ^[A-Za-z0-9 ]{m,n}$, ^[0-9]{m,n}$, ^\\+[0-9]{m,n}$ ou ^[^@\\s]{m,n}@[^@\\s]{m,n}$ (aucune expression libre)';
}

const isAlnumSpace = (c: number) => c === 32 || (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
const isDigit = (c: number) => c >= 48 && c <= 57;
const isEmailChar = (ch: string) => ch !== '@' && !/\s/.test(ch);

/** Linear check of a value against a closed format (code points; no backtracking). */
export function matchesPayerFormat(f: PayerFormat, value: string): boolean {
  const chars = [...value];
  const within = (len: number, min: number, max: number) => len >= min && len <= max;
  switch (f.kind) {
    case 'ascii_alnum_space':
      return within(chars.length, f.min, f.max) && chars.every((ch) => isAlnumSpace(ch.charCodeAt(0)) && ch.length === 1);
    case 'digits':
      return within(chars.length, f.min, f.max) && chars.every((ch) => isDigit(ch.charCodeAt(0)));
    case 'phone_e164':
      return chars[0] === '+' && within(chars.length - 1, f.min, f.max) && chars.slice(1).every((ch) => isDigit(ch.charCodeAt(0)));
    case 'email': {
      const at = chars.indexOf('@');
      if (at < 0) return false;
      const local = chars.slice(0, at);
      const domain = chars.slice(at + 1);
      return within(local.length, f.localMin, f.localMax) && within(domain.length, f.domainMin, f.domainMax) && [...local, ...domain].every(isEmailChar);
    }
  }
}

export interface PayerFieldSpec {
  name: 'payer_name' | 'payer_email';
  normalize?: 'none' | 'ascii_alnum_space' | 'lower_trim';
  pattern?: string;
  max_length?: number;
}

/** Normalises a payer value as the checkout does, before it is sent and signed (« Hélène N'Guessan » -> « Helene N Guessan »). */
export function normalizePayerValue(value: string, normalize: PayerFieldSpec['normalize'] = 'none'): string {
  if (normalize === 'ascii_alnum_space')
    return value
      .normalize('NFD')
      .replace(/\p{M}+/gu, '')
      .replace(/[^A-Za-z0-9]+/g, ' ')
      .trim();
  if (normalize === 'lower_trim') return value.trim().toLowerCase();
  return value;
}

/** Normalises then checks a payer value: `{ value }` or `{ error }` (422 VALIDATION_ERROR at the checkout). */
export function checkPayerValue(spec: PayerFieldSpec, raw: string): { value: string } | { error: string } {
  const max = spec.max_length ?? 254;
  if (typeof raw !== 'string' || raw.length > max * 4) return { error: `${spec.name} : trop long` };
  const value = normalizePayerValue(raw, spec.normalize);
  if (!value) return { error: `${spec.name} : requis` };
  if ([...value].length > max) return { error: `${spec.name} : au plus ${max} caracteres` };
  if (spec.pattern !== undefined) {
    const format = parsePayerFormat(spec.pattern);
    if (!format) return { error: `${spec.name} : controle du modele invalide` };
    if (!matchesPayerFormat(format, value)) return { error: `${spec.name} : forme invalide` };
  }
  return { value };
}

/* ------------------------------------------------------------------ entry point */

/**
 * Validates an aggregator descriptor (shape of the JSON Schema, then R1-R9 static checks).
 * Returns an empty list when the descriptor is acceptable.
 */
export function validateAggregatorDescriptor(descriptor: unknown, options: AggregatorValidationOptions): AggregatorIssue[] {
  const out: AggregatorIssue[] = [];
  check(DESCRIPTOR, descriptor, '', out);
  if (!isObj(descriptor)) return out;
  checkKeys(descriptor, '', out);
  checkReferences(descriptor, options, out);
  checkSecretPathsCarryRefs(descriptor, options, out);
  checkLiteralSecrets(descriptor, options, out);
  checkHosts(descriptor, options, out);
  checkSignedReads(descriptor, out);
  checkSemantics(descriptor, out);
  return maskSecrets(out, options.secretValues);
}

/** A secret written as a key would otherwise appear in a path or a message: every known value is hidden. */
function maskSecrets(issues: AggregatorIssue[], secretValues: AggregatorValidationOptions['secretValues']): AggregatorIssue[] {
  const values = Object.values(secretValues ?? {})
    .filter((v) => typeof v === 'string' && v.length > 0)
    .flatMap((v) => [v, encodeURIComponent(v)])
    .sort((a, b) => b.length - a.length);
  if (!values.length) return issues;
  const hide = (t: string) => values.reduce((acc, v) => acc.split(v).join('<secret>'), t);
  return issues.map((i) => ({ ...i, path: hide(i.path), message: hide(i.message) }));
}

/** Issues as the `fields` of a 422 (path -> first message) and its `details.rule` (first issue). */
export function aggregatorIssuesAsError(issues: AggregatorIssue[]): { fields: Record<string, string>; rule: AggregatorRule } | null {
  if (!issues.length) return null;
  const fields: Record<string, string> = {};
  for (const i of issues) fields[i.path || 'descriptor'] ??= i.message;
  return { fields, rule: issues[0].rule };
}
