import * as dns from 'node:dns';
import * as https from 'node:https';
import { BlockList, isIP, LookupFunction } from 'node:net';

/**
 * Garde de sortie reseau des agregateurs de paiement (ADR-017 D3, Q-PAY-20 : sans dependance, `https.request` + `lookup`).
 *
 * Toute requete sortante d'un descripteur (initiate et surcharges, status, refund, probe, balance, `pre.request`, `token_url`)
 * passe par `egressRequest` ou `createEgressFetch` (branchement : I-09). Garanties :
 * - https seulement ; hote exactement dans PAYMENT_ALLOWED_HOSTS (port 443, ou `hote:port` declare) ; pas d'IP litterale,
 *   pas d'identifiants dans l'URL ;
 * - resolution DNS par le `lookup` de la requete : TOUTES les adresses sont verifiees, unicast global seulement ; la socket
 *   se connecte a une adresse ainsi verifiee, sans seconde resolution (l'option `lookup` remplace celle de net) ;
 * - TLS : SNI et verification du certificat sur le NOM d'hote (`servername`), `rejectUnauthorized: true` impose, TLS >= 1.2 ;
 * - aucune redirection suivie (3xx -> EGRESS_REDIRECT, `Location` jamais lue) ; agent dedie (`agent: false`), donc aucun
 *   proxy d'environnement : le proxy de sortie est hors pilote ;
 * - reponse bornee (1 Mo), delai borne (25 s), corps compresse refuse ;
 * - messages d'erreur sans URL, sans adresse resolue, sans hote hors liste, sans message brut du systeme.
 * Masquage des valeurs resolues dans les journaux : `createRedactor` ; URL a journaliser : `safeUrlForLog`.
 */

export const ALLOWED_HOSTS_ENV = 'PAYMENT_ALLOWED_HOSTS';
export const EGRESS_MAX_RESPONSE_BYTES = 1024 * 1024;
export const EGRESS_MAX_TIMEOUT_MS = 25_000;
export const REDACTED = '[masque]';

export type EgressErrorCode =
  | 'EGRESS_SCHEME'
  | 'EGRESS_HOST'
  | 'EGRESS_DNS'
  | 'EGRESS_ADDRESS'
  | 'EGRESS_REDIRECT'
  | 'EGRESS_TOO_LARGE'
  | 'EGRESS_TIMEOUT'
  | 'EGRESS_ABORTED'
  | 'EGRESS_TLS'
  | 'EGRESS_ENCODING'
  | 'EGRESS_NETWORK'
  | 'EGRESS_CONFIG';

export class EgressError extends Error {
  constructor(
    readonly code: EgressErrorCode,
    message: string,
    /** Hote de la liste autorisee vise par la requete ; null si l'hote n'a pas ete admis (jamais un hote choisi par l'appelant). */
    readonly host: string | null = null,
  ) {
    super(message);
    this.name = 'EgressError';
  }
}

// ---------------------------------------------------------------- classification des adresses

const V4_RULES: Array<[string, number, string]> = [
  ['255.255.255.255', 32, 'broadcast'],
  ['0.0.0.0', 8, 'this-network'],
  ['10.0.0.0', 8, 'private'],
  ['100.64.0.0', 10, 'cgnat'],
  ['127.0.0.0', 8, 'loopback'],
  ['169.254.0.0', 16, 'link-local'],
  ['172.16.0.0', 12, 'private'],
  ['192.0.0.0', 24, 'ietf-protocol'],
  ['192.0.2.0', 24, 'documentation'],
  ['192.88.99.0', 24, '6to4-relay'],
  ['192.168.0.0', 16, 'private'],
  ['198.18.0.0', 15, 'benchmark'],
  ['198.51.100.0', 24, 'documentation'],
  ['203.0.113.0', 24, 'documentation'],
  ['224.0.0.0', 4, 'multicast'],
  ['240.0.0.0', 4, 'reserved'],
];

/** Hors 2000::/3 : jamais global ; la classe sert au message. */
const V6_OUTSIDE: Array<[string, number, string]> = [
  ['::', 128, 'unspecified'],
  ['::1', 128, 'loopback'],
  ['::ffff:0:0', 96, 'ipv4-mapped'],
  ['64:ff9b::', 96, 'nat64'],
  ['64:ff9b:1::', 48, 'nat64'],
  ['fc00::', 7, 'unique-local'],
  ['fe80::', 10, 'link-local'],
  ['ff00::', 8, 'multicast'],
];

/** Dans 2000::/3 mais pas unicast global joignable. */
const V6_INSIDE: Array<[string, number, string]> = [
  ['2001:db8::', 32, 'documentation'],
  ['3fff::', 20, 'documentation'],
  ['2001::', 23, 'ietf-protocol'],
  ['2002::', 16, '6to4'],
];

type Rule = { list: BlockList; reason: string };
const compile = (rules: Array<[string, number, string]>, type: 'ipv4' | 'ipv6'): Rule[] =>
  rules.map(([net, prefix, reason]) => {
    const list = new BlockList();
    list.addSubnet(net, prefix, type);
    return { list, reason };
  });
const V4 = compile(V4_RULES, 'ipv4');
const V6_OUT = compile(V6_OUTSIDE, 'ipv6');
const V6_IN = compile(V6_INSIDE, 'ipv6');
const V6_GLOBAL = new BlockList();
V6_GLOBAL.addSubnet('2000::', 3, 'ipv6');

/**
 * 'global' pour une adresse unicast globale ; sinon la raison du refus (private, loopback, link-local, cgnat, nat64,
 * ipv4-mapped, multicast, broadcast, documentation, benchmark, reserved, unique-local, non-global, invalid...).
 */
export function classifyAddress(ip: string): string {
  if (ip.includes('%')) return 'invalid';
  const v = isIP(ip);
  if (v === 4) return V4.find((r) => r.list.check(ip, 'ipv4'))?.reason ?? 'global';
  if (v === 6) {
    const out = V6_OUT.find((r) => r.list.check(ip, 'ipv6'));
    if (out) return out.reason;
    if (!V6_GLOBAL.check(ip, 'ipv6')) return 'non-global';
    return V6_IN.find((r) => r.list.check(ip, 'ipv6'))?.reason ?? 'global';
  }
  return 'invalid';
}

// ---------------------------------------------------------------- lookup epingle

export type Resolver = (
  hostname: string,
  options: dns.LookupAllOptions,
  callback: (err: NodeJS.ErrnoException | null, addresses: dns.LookupAddress[]) => void,
) => void;

const errCode = (e: unknown): string => {
  const c = (e as { code?: unknown } | null)?.code;
  return typeof c === 'string' ? c : 'inconnue';
};

/**
 * `lookup` pour `https.request` : interroge le resolveur avec `all: true`, refuse si UNE adresse n'est pas admise, puis
 * repond selon `options.all` (Node 22 l'appelle avec `all: true` quand autoSelectFamily est actif).
 */
export function guardedLookup(
  resolve: Resolver = dns.lookup as unknown as Resolver,
  isAllowed: (ip: string) => boolean = (ip) => classifyAddress(ip) === 'global',
): LookupFunction {
  return (hostname, options, callback) => {
    const opts: dns.LookupAllOptions = { all: true };
    if (options.family !== undefined) opts.family = options.family;
    if (options.hints !== undefined) opts.hints = options.hints;
    resolve(hostname, opts, (err, addresses) => {
      if (err) return callback(new EgressError('EGRESS_DNS', `resolution DNS impossible (${errCode(err)})`), '', 0);
      if (addresses.length === 0) return callback(new EgressError('EGRESS_DNS', 'resolution DNS vide'), '', 0);
      const refused = addresses.find((a) => !isAllowed(a.address));
      if (refused) {
        return callback(new EgressError('EGRESS_ADDRESS', `adresse non publique refusee (${classifyAddress(refused.address)})`), '', 0);
      }
      if (options.all) return callback(null, addresses);
      callback(null, addresses[0].address, addresses[0].family);
    });
  };
}

// ---------------------------------------------------------------- liste d'hotes et demarrage

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const HOSTNAME = new RegExp(`^(?=.{1,253}$)${LABEL}(?:\\.${LABEL})+$`);

/** PAYMENT_ALLOWED_HOSTS : noms exacts separes par virgule ou espace, `hote` (443) ou `hote:port`. Pas de joker ni d'IP. */
export function parseAllowedHosts(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const entry of (raw ?? '').split(/[\s,]+/).filter(Boolean)) {
    const e = entry.toLowerCase();
    const m = /^([^:]+)(?::(\d{1,5}))?$/.exec(e);
    const port = m?.[2] === undefined ? null : Number(m[2]);
    const bad = !m || !HOSTNAME.test(m[1]) || /^\d+$/.test(m[1].split('.').pop()!) || (port !== null && (port < 1 || port > 65535));
    if (bad) throw new EgressError('EGRESS_CONFIG', `${ALLOWED_HOSTS_ENV} : entree invalide (nom d'hote exact attendu, sans joker ni IP)`);
    // `hote:443` est le port par defaut : normalise en `hote`, seule forme comparee par la garde.
    out.push(port === 443 ? m![1] : e);
  }
  return out;
}

/** A appeler au demarrage (B-02, I-09) : refuse NODE_TLS_REJECT_UNAUTHORIZED=0 et une liste d'hotes invalide. */
export function assertEgressStartupSafe(env: NodeJS.ProcessEnv = process.env): string[] {
  if (env.NODE_TLS_REJECT_UNAUTHORIZED === '0') {
    throw new EgressError('EGRESS_CONFIG', 'NODE_TLS_REJECT_UNAUTHORIZED=0 interdit : la verification des certificats est obligatoire');
  }
  return parseAllowedHosts(env[ALLOWED_HOSTS_ENV]);
}

/** Derniere barriere avant `https.request` : refuse toute option qui affaiblirait TLS ou partagerait un agent. */
export function assertSafeTlsOptions(o: https.RequestOptions, hostname: string): void {
  const unsafe =
    o.rejectUnauthorized !== true || o.checkServerIdentity !== undefined || o.servername !== hostname || o.agent !== false;
  if (unsafe) throw new EgressError('EGRESS_CONFIG', 'options TLS non sures (rejectUnauthorized, servername, agent)');
}

// ---------------------------------------------------------------- requete

export interface EgressPolicy {
  /** Par defaut : PAYMENT_ALLOWED_HOSTS. */
  allowedHosts?: readonly string[];
  /** 1 a 25 000 ms ; 25 000 par defaut. */
  timeoutMs?: number;
  /** 1 a 1 Mo ; 1 Mo par defaut. */
  maxResponseBytes?: number;
}

export interface EgressInit {
  method?: string;
  headers?: ConstructorParameters<typeof Headers>[0];
  body?: string | Uint8Array | null;
  signal?: AbortSignal | null;
  /** Abaisse le delai de la politique pour cet appel. */
  timeoutMs?: number;
}

export interface EgressResponse {
  status: number;
  /** Noms en minuscules ; valeurs multiples jointes par ", ". */
  headers: Record<string, string>;
  body: Buffer;
}

/**
 * Jeton Nest de l'objet `EgressDeps` passe a `createEgressFetch` pour les descripteurs en base (I-09). Le branchement fournit
 * `{}` (resolveur systeme, aucun crochet) ; les e2e de securite (S-03) le recuperent par `app.get(PAYMENT_EGRESS_DEPS)` et y
 * posent `resolve` et `test` : la VRAIE garde est ainsi eprouvee de bout en bout, au lieu d'un `fetch` remplace qui la
 * contournerait. Les crochets `test` restent refuses hors NODE_ENV=test (EGRESS_CONFIG).
 */
export const PAYMENT_EGRESS_DEPS = Symbol.for('rf.payment-egress-deps');

export interface EgressDeps {
  resolve?: Resolver;
  /**
   * Crochets de test (serveur TLS local sur 127.0.0.1, autorite de test). Refuses (EGRESS_CONFIG) si NODE_ENV n'est pas
   * 'test' : aucun contournement possible en production.
   */
  test?: { allowAddress?: (ip: string) => boolean; ca?: string };
}

const TLS_CODES = /^(ERR_TLS_|ERR_SSL_)|CERT|SELF_SIGNED|UNABLE_TO_|HOSTNAME_MISMATCH|EPROTO/;

function mapError(e: unknown, host: string): EgressError {
  if (e instanceof EgressError) return e;
  const c = errCode(e);
  if (TLS_CODES.test(c)) return new EgressError('EGRESS_TLS', `certificat refuse (${c})`, host);
  return new EgressError('EGRESS_NETWORK', `erreur reseau (${c})`, host);
}

function bounded(name: string, v: number | undefined, def: number, max: number): number {
  if (v === undefined) return def;
  if (!Number.isSafeInteger(v) || v < 1 || v > max) throw new EgressError('EGRESS_CONFIG', `${name} hors bornes (1 a ${max})`);
  return v;
}

interface Target {
  hostname: string;
  port: number;
  path: string;
}

function checkTarget(raw: string | URL, allowed: readonly string[]): Target {
  let url: URL;
  try {
    url = new URL(String(raw));
  } catch {
    // Le message de URL cite l'entree (qui peut contenir un secret) : seul le code est rendu.
    throw new EgressError('EGRESS_HOST', 'URL invalide');
  }
  if (url.protocol !== 'https:') throw new EgressError('EGRESS_SCHEME', 'https obligatoire');
  const hostname = url.hostname.toLowerCase();
  if (url.username || url.password) throw new EgressError('EGRESS_HOST', 'identifiants interdits dans l URL');
  if (isIP(hostname.replace(/^\[|\]$/g, '')) !== 0) throw new EgressError('EGRESS_HOST', 'adresse IP litterale interdite');
  const port = url.port === '' ? 443 : Number(url.port);
  const key = port === 443 ? hostname : `${hostname}:${port}`;
  if (!allowed.some((a) => a.toLowerCase().replace(/:443$/, '') === key)) throw new EgressError('EGRESS_HOST', `hote hors de ${ALLOWED_HOSTS_ENV}`);
  return { hostname, port, path: `${url.pathname}${url.search}` };
}

function testHooks(deps: EgressDeps): NonNullable<EgressDeps['test']> {
  if (!deps.test) return {};
  if (process.env.NODE_ENV !== 'test') throw new EgressError('EGRESS_CONFIG', 'crochets de test refuses hors NODE_ENV=test');
  return deps.test;
}

/**
 * Une requete https gardee. Rejette avec EgressError (jamais une erreur brute). Les statuts 2xx, 4xx et 5xx sont rendus ;
 * 3xx et statuts hors 200-599 sont refuses.
 */
export async function egressRequest(url: string | URL, init: EgressInit, policy: EgressPolicy, deps: EgressDeps = {}): Promise<EgressResponse> {
  const allowed = policy.allowedHosts ?? parseAllowedHosts(process.env[ALLOWED_HOSTS_ENV]);
  const timeout = Math.min(
    bounded('timeoutMs', policy.timeoutMs, EGRESS_MAX_TIMEOUT_MS, EGRESS_MAX_TIMEOUT_MS),
    bounded('timeoutMs (appel)', init.timeoutMs, EGRESS_MAX_TIMEOUT_MS, EGRESS_MAX_TIMEOUT_MS),
  );
  const max = bounded('maxResponseBytes', policy.maxResponseBytes, EGRESS_MAX_RESPONSE_BYTES, EGRESS_MAX_RESPONSE_BYTES);
  const hooks = testHooks(deps);
  const target = checkTarget(url, allowed);
  const host = target.hostname;

  const method = (init.method ?? 'GET').toUpperCase();
  if (!/^[A-Z]{1,16}$/.test(method)) throw new EgressError('EGRESS_CONFIG', 'methode HTTP invalide', host);
  const headers: Record<string, string> = {};
  try {
    new Headers(init.headers ?? undefined).forEach((v, k) => (headers[k] = v));
  } catch {
    // Nom ou valeur d'en-tete invalide (retour a la ligne...) : le message d'origine cite la valeur, il n'est pas repris.
    throw new EgressError('EGRESS_CONFIG', 'en-tete invalide', host);
  }
  if ('host' in headers) throw new EgressError('EGRESS_CONFIG', 'en-tete host interdit', host);
  // Headers admet des caracteres de controle que http refuse (ERR_INVALID_CHAR, leve de facon synchrone) : refus ici.
  if (Object.values(headers).some((v) => /[^\t\x20-\x7e\x80-\xff]/.test(v))) throw new EgressError('EGRESS_CONFIG', 'en-tete invalide', host);
  headers['accept-encoding'] = 'identity';
  headers.connection = 'close';
  let body: Buffer | null = null;
  if (init.body !== undefined && init.body !== null) {
    if (typeof init.body === 'string') body = Buffer.from(init.body, 'utf8');
    else if (init.body instanceof Uint8Array) body = Buffer.from(init.body);
    else throw new EgressError('EGRESS_CONFIG', 'corps de requete non pris en charge', host);
    headers['content-length'] = String(body.length);
  }
  if (init.signal?.aborted) throw new EgressError('EGRESS_ABORTED', 'requete annulee', host);

  const allowExtra = hooks.allowAddress;
  const lookup = guardedLookup(deps.resolve, (ip) => classifyAddress(ip) === 'global' || (allowExtra?.(ip) ?? false));
  const options: https.RequestOptions = {
    protocol: 'https:',
    host,
    port: target.port,
    path: target.path,
    method,
    headers,
    servername: host,
    lookup,
    rejectUnauthorized: true,
    minVersion: 'TLSv1.2',
    agent: false,
  };
  if (hooks.ca) options.ca = hooks.ca;
  assertSafeTlsOptions(options, host);

  return new Promise<EgressResponse>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      const reason = init.signal?.reason as { name?: unknown } | undefined;
      fail(reason?.name === 'TimeoutError' ? new EgressError('EGRESS_TIMEOUT', 'delai depasse', host) : new EgressError('EGRESS_ABORTED', 'requete annulee', host));
    };
    const cleanup = () => {
      clearTimeout(timer);
      init.signal?.removeEventListener('abort', onAbort);
    };
    let req: ReturnType<typeof https.request> | undefined;
    const fail = (e: EgressError) => {
      if (settled) return;
      settled = true;
      cleanup();
      req?.destroy();
      reject(e);
    };
    const succeed = (r: EgressResponse) => {
      settled = true;
      cleanup();
      resolve(r);
    };

    // Avant l'appel : fail() (meme synchrone) lit ce minuteur.
    const timer = setTimeout(() => fail(new EgressError('EGRESS_TIMEOUT', 'delai depasse', host)), timeout);
    try {
      req = https.request(options, (res) => {
      // Toujours renseigne sur une reponse cliente (http.ClientRequest).
      const status = res.statusCode as number;
      if (status >= 300 && status < 400) return fail(new EgressError('EGRESS_REDIRECT', `redirection refusee (HTTP ${status})`, host));
      if (status < 200 || status > 599) return fail(new EgressError('EGRESS_NETWORK', `statut HTTP invalide (${status})`, host));
      const enc = res.headers['content-encoding'];
      if (enc !== undefined && enc.toLowerCase() !== 'identity') return fail(new EgressError('EGRESS_ENCODING', 'reponse compressee refusee', host));
      const tooLarge = () => new EgressError('EGRESS_TOO_LARGE', `reponse de plus de ${max} octets`, host);
      if (Number(res.headers['content-length']) > max) return fail(tooLarge());
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (c: Buffer) => {
        size += c.length;
        if (size > max) return fail(tooLarge());
        chunks.push(c);
      });
      res.on('error', (e) => fail(mapError(e, host)));
      res.on('end', () => {
        const out: Record<string, string> = {};
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) out[k] = Array.isArray(v) ? v.join(', ') : v;
        succeed({ status, headers: out, body: Buffer.concat(chunks) });
      });
    });
    } catch (e) {
      // Derniere barriere : jamais une erreur brute (son message peut citer une valeur d'en-tete).
      return fail(new EgressError('EGRESS_CONFIG', `requete refusee (${errCode(e)})`, host));
    }
    req.on('error', (e) => fail(mapError(e, host)));
    init.signal?.addEventListener('abort', onAbort, { once: true });
    req.end(body ?? undefined);
  });
}

// ---------------------------------------------------------------- enveloppe fetch

export type EgressFetch = (input: string | URL, init?: RequestInit) => Promise<Response>;

const NULL_BODY = new Set([204, 205, 304]);

/**
 * Enveloppe `fetch` pour ConnectorHttp (I-09) : meme garde, `Response` standard, redirections jamais suivies quel que
 * soit `init.redirect`. Corps admis : texte, Uint8Array, URLSearchParams.
 */
export function createEgressFetch(policy: EgressPolicy, deps: EgressDeps = {}): EgressFetch {
  const resolved: EgressPolicy = { ...policy, allowedHosts: policy.allowedHosts ?? parseAllowedHosts(process.env[ALLOWED_HOSTS_ENV]) };
  return async (input, init = {}) => {
    if (typeof input !== 'string' && !(input instanceof URL)) throw new EgressError('EGRESS_CONFIG', 'entree Request non prise en charge');
    const headers = new Headers(init.headers ?? undefined);
    let body: string | Uint8Array | null = null;
    const b = init.body;
    if (typeof b === 'string' || b instanceof Uint8Array) body = b;
    else if (b instanceof URLSearchParams) {
      body = b.toString();
      if (!headers.has('content-type')) headers.set('content-type', 'application/x-www-form-urlencoded;charset=UTF-8');
    } else if (b !== undefined && b !== null) throw new EgressError('EGRESS_CONFIG', 'corps de requete non pris en charge');
    const r = await egressRequest(input, { method: init.method, headers, body, signal: init.signal }, resolved, deps);
    return new Response(NULL_BODY.has(r.status) ? null : r.body, { status: r.status, headers: r.headers });
  };
}

// ---------------------------------------------------------------- masquage

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function base64Cores(bytes: Buffer): string[] {
  const out: string[] = [];
  for (let k = 0; k < 3; k++) {
    const buf = Buffer.concat([Buffer.alloc(k), bytes]);
    const enc = buf.toString('base64');
    // Groupes de 4 caracteres entierement determines par la valeur : on saute le premier si des octets le precedent.
    const core = enc.slice(k === 0 ? 0 : 4, Math.floor(buf.length / 3) * 4);
    if (core.length >= 8) out.push(core, core.replace(/\+/g, '-').replace(/\//g, '_'));
  }
  return out;
}

function forms(v: string): string[] {
  const bytes = Buffer.from(v, 'utf8');
  const json = JSON.stringify(v).slice(1, -1);
  return [
    v,
    encodeURIComponent(v),
    encodeURI(v),
    new URLSearchParams({ v }).toString().slice(2),
    encodeURIComponent(encodeURIComponent(v)),
    json,
    json.replace(/[\u0080-￿]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`),
    bytes.toString('hex'),
    ...base64Cores(bytes),
  ];
}

/**
 * Masqueur des valeurs resolues (secrets, variables) pour erreurs, journaux et rapports : valeur brute et formes encodees
 * (URL, formulaire, double encodage, JSON, hex, base64 et base64url a tout alignement), sans tenir compte de la casse.
 * Les valeurs de moins de `minLength` caracteres (4 par defaut) sont ignorees.
 */
export function createRedactor(values: readonly string[], opts: { minLength?: number } = {}): (text: string) => string {
  const min = opts.minLength ?? 4;
  const all = new Set<string>();
  for (const v of values) if (v.length >= min) for (const f of forms(v)) all.add(f);
  if (all.size === 0) return (t) => t;
  const re = new RegExp([...all].sort((a, b) => b.length - a.length).map(escapeRe).join('|'), 'gi');
  return (t) => t.replace(re, REDACTED);
}

/** Forme journalisable d'une URL sortante : origine seulement (jamais chemin, requete, fragment ni identifiants). */
export function safeUrlForLog(url: string | URL): string {
  try {
    return new URL(String(url)).origin;
  } catch {
    // Entree non analysable : rien n'en est repris.
    return '[url invalide]';
  }
}
