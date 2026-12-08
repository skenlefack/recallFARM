import { AuthSpec, ConnectorSpec, InboundAuthSpec, ProvidersConfig, RequestSpec, SmsSendSpec } from './connector.types';
import { DEFAULT_RETRY_BASE_MS, DEFAULT_TIMEOUT_MS, DEFAULT_TOKEN_TIMEOUT_MS, emitsVar, SEND_BUDGET_MS, sendBudgetMs } from './send-policy';
import { isEmailAddress } from '../common/text';
import { envRefs, resolveEnv, usesVar } from './template';

const NAME = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const CODE = /^[a-z0-9_]{2,30}$/;
const ISO4217 = /^[A-Z]{3}$/;

function isObj(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

function checkAuth(a: AuthSpec | undefined, where: string, errs: string[]) {
  if (a === undefined) return;
  if (!isObj(a)) return void errs.push(`${where}: objet attendu`);
  const need = (...keys: string[]) => keys.forEach((k) => typeof (a as Record<string, unknown>)[k] !== 'string' && errs.push(`${where}.${k}: texte requis`));
  switch (a.type) {
    case 'none':
      break;
    case 'bearer':
      need('token');
      break;
    case 'basic':
      need('username', 'password');
      break;
    case 'header':
    case 'query':
      need('name', 'value');
      break;
    case 'oauth2_client_credentials':
      need('token_url', 'client_id', 'client_secret');
      if (a.client_auth && !['basic', 'body'].includes(a.client_auth)) errs.push(`${where}.client_auth: "basic" ou "body"`);
      if (a.token_timeout_ms !== undefined && !intIn(a.token_timeout_ms, 1000, 30_000)) errs.push(`${where}.token_timeout_ms: entier entre 1000 et 30000`);
      break;
    default:
      errs.push(`${where}.type: inconnu (${String((a as { type?: unknown }).type)})`);
  }
}

function checkInboundAuth(a: InboundAuthSpec | undefined, where: string, errs: string[]) {
  if (a === undefined) return;
  if (!isObj(a)) return void errs.push(`${where}: objet attendu`);
  if (a.type === 'none') return;
  const prev = (a as { previous_value?: unknown }).previous_value;
  if (a.type === 'header' || a.type === 'query') {
    if (typeof a.name !== 'string' || typeof a.value !== 'string') errs.push(`${where}: name et value requis`);
    if (prev !== undefined && typeof prev !== 'string') errs.push(`${where}.previous_value: texte attendu`);
    return;
  }
  if (prev !== undefined) errs.push(`${where}.previous_value: seulement pour header ou query`);
  if (a.type === 'hmac_sha256' || a.type === 'hmac_sha512') {
    if (typeof a.header !== 'string' || typeof a.secret !== 'string') errs.push(`${where}: header et secret requis`);
    if (a.encoding && !['hex', 'base64'].includes(a.encoding)) errs.push(`${where}.encoding: "hex" ou "base64"`);
    if (a.timestamp_header !== undefined && (typeof a.timestamp_header !== 'string' || !a.timestamp_header)) errs.push(`${where}.timestamp_header: texte requis`);
    if (a.tolerance_s !== undefined && (!Number.isInteger(a.tolerance_s) || a.tolerance_s < 10 || a.tolerance_s > 3600)) errs.push(`${where}.tolerance_s: entre 10 et 3600`);
    if (a.signed_payload !== undefined) {
      if (typeof a.signed_payload !== 'string' || a.signed_payload.split('{{body}}').length !== 2) errs.push(`${where}.signed_payload: doit contenir {{body}} une seule fois`);
      else if (a.signed_payload.includes('{{timestamp}}') && !a.timestamp_header) errs.push(`${where}.signed_payload: {{timestamp}} demande timestamp_header`);
    }
    return;
  }
  errs.push(`${where}.type: inconnu`);
}

function checkRequest(r: RequestSpec | undefined, where: string, c: ConnectorSpec, errs: string[]) {
  if (!isObj(r)) return void errs.push(`${where}: requete requise`);
  if (typeof r.url !== 'string' || !r.url) errs.push(`${where}.url: requis`);
  else if (!/^https?:\/\//.test(r.url) && !c.base_url) errs.push(`${where}.url: chemin relatif sans base_url`);
  if (r.method && !['GET', 'POST', 'PUT', 'PATCH'].includes(r.method)) errs.push(`${where}.method: invalide`);
  if (r.format && !['json', 'form', 'none'].includes(r.format)) errs.push(`${where}.format: "json", "form" ou "none"`);
  if (r.headers && !isObj(r.headers)) errs.push(`${where}.headers: objet attendu`);
  if (r.timeout_ms !== undefined && (!Number.isInteger(r.timeout_ms) || r.timeout_ms < 1000 || r.timeout_ms > 60000))
    errs.push(`${where}.timeout_ms: entre 1000 et 60000`);
  checkAuth(r.auth, `${where}.auth`, errs);
}

/** 1 to 10 non-empty text paths. */
const isPathList = (v: unknown): boolean => Array.isArray(v) && v.length >= 1 && v.length <= 10 && v.every((p) => typeof p === 'string' && p.length > 0);

const intIn = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

/** Response paths and retry policy of a message send. */
function checkSendExtras(send: SmsSendSpec, where: string, errs: string[], connectorAuth?: AuthSpec) {
  if (isObj(send.result))
    for (const k of ['ref', 'cost_minor', 'currency', 'segments', 'error_code', 'error_message_paths'] as const) {
      const v: unknown = send.result[k];
      if (v === undefined) continue;
      if (k === 'error_message_paths') {
        if (!isPathList(v)) errs.push(`${where}.result.${k}: liste de 1 a 10 chemins texte attendue`);
      } else if (k === 'error_code' && Array.isArray(v)) {
        if (!isPathList(v)) errs.push(`${where}.result.${k}: chemin texte ou liste de 1 a 10 chemins texte attendu`);
      } else if (typeof v !== 'string') errs.push(`${where}.result.${k}: chemin texte attendu`);
    }
  if (send.unknown_http !== undefined) {
    if (!Array.isArray(send.unknown_http) || send.unknown_http.some((c) => !intIn(c, 400, 599)))
      errs.push(`${where}.unknown_http: liste de codes HTTP 4xx ou 5xx`);
    else if (send.unknown_http.some((c) => send.success?.http?.includes(c))) errs.push(`${where}.unknown_http: code deja dans success.http`);
  }
  const before = errs.length;
  const r = send.retry;
  if (r !== undefined) {
    if (!isObj(r)) return void errs.push(`${where}.retry: objet attendu`);
    if (!intIn(r.max_attempts, 1, 5)) errs.push(`${where}.retry.max_attempts: entier entre 1 et 5`);
    if (r.base_ms !== undefined && !intIn(r.base_ms, 100, 10_000)) errs.push(`${where}.retry.base_ms: entier entre 100 et 10000`);
    const base = intIn(r.base_ms, 100, 10_000) ? (r.base_ms as number) : DEFAULT_RETRY_BASE_MS;
    if (r.cap_ms !== undefined && !intIn(r.cap_ms, base, 30_000)) errs.push(`${where}.retry.cap_ms: entier entre base_ms et 30000`);
    // Each attempt must carry the same idempotency key in what is really sent (not a GET body).
    if (!emitsVar(send, 'message_id'))
      errs.push(`${where}.retry: {{message_id}} requis (url, en-tetes ou corps envoye) comme cle d'idempotence`);
  }
  // Worst case of one send (attempts x (OAuth2 token + request, twice on a 401) + pauses), checked once the values are valid.
  const auth = send.auth ?? connectorAuth;
  const tokenOk = auth?.type !== 'oauth2_client_credentials' || intIn(auth.token_timeout_ms ?? DEFAULT_TOKEN_TIMEOUT_MS, 1000, 30_000);
  if (errs.length === before && tokenOk && intIn(send.timeout_ms ?? DEFAULT_TIMEOUT_MS, 1000, 60_000)) {
    const budget = sendBudgetMs(send, connectorAuth);
    const oauth = auth?.type === 'oauth2_client_credentials';
    if (budget > SEND_BUDGET_MS)
      errs.push(
        `${where}: duree maximale d'un envoi ${budget} ms (essais x ${oauth ? '2 x (token_timeout_ms + timeout_ms)' : 'timeout_ms'} + pauses), ${SEND_BUDGET_MS} ms au plus : reduire ${oauth ? 'token_timeout_ms, ' : ''}timeout_ms ou retry.max_attempts`,
      );
  }
}

function checkMessaging(s: ConnectorSpec['sms'], where: string, c: ConnectorSpec, errs: string[]) {
  if (s === undefined) return;
  if (!isObj(s)) return void errs.push(`${where}: objet attendu`);
  checkRequest(s.send, `${where}.send`, c, errs);
  if (isObj(s.send)) checkSendExtras(s.send, `${where}.send`, errs, c.auth);
  if (s.cost) {
    if (!Number.isInteger(s.cost.per_segment_minor) || s.cost.per_segment_minor < 0) errs.push(`${where}.cost.per_segment_minor: entier >= 0`);
    if (!ISO4217.test(s.cost.currency ?? '')) errs.push(`${where}.cost.currency: code ISO 4217`);
  }
  if (s.inbound && (typeof s.inbound.from !== 'string' || typeof s.inbound.text !== 'string')) errs.push(`${where}.inbound: from et text requis`);
  if (s.dlr !== undefined) checkDlr(s.dlr, PHONE_DLR_STATUSES, `${where}.dlr`, errs);
}

/** Statuses a delivery report may write: SMS and WhatsApp, and the e-mail (plus `rebondi`, a definitive bounce). */
const PHONE_DLR_STATUSES = ['delivre', 'echoue', 'envoye'];
const EMAIL_DLR_STATUSES = [...PHONE_DLR_STATUSES, 'rebondi'];

/** Delivery report mapping: reference path, status path or list of paths (first non-empty wins), status table, error path. */
function checkDlr(d: unknown, allowed: string[], where: string, errs: string[]) {
  if (!isObj(d)) return void errs.push(`${where}: objet attendu`);
  const statusOk = (typeof d.status === 'string' && d.status.length > 0) || isPathList(d.status);
  if (typeof d.ref !== 'string' || !d.ref || !statusOk) errs.push(`${where}: ref et status requis (status : chemin texte ou liste de 1 a 10 chemins texte)`);
  if (d.error !== undefined && typeof d.error !== 'string') errs.push(`${where}.error: chemin texte attendu`);
  checkStatusMap(d.status_map, allowed, `${where}.status_map`, errs);
}

const TEMPLATE_CODE = /^[a-z0-9_]{2,40}$/;
/** A journaled refusal code: http_<3 digits>, optionally :<short provider code>. */
const BOUNCE_CODE = /^http_[1-5]\d\d(:[A-Za-z0-9_.-]{1,40})?$/;
const isStreamValue = (v: unknown) => typeof v === 'string' && v.length >= 1 && v.length <= 100;

/** Streams by template code ({{stream}}): a default, codes of templates, values of 1 to 100 characters (literal or ${env:}). */
function checkStreams(e: NonNullable<ConnectorSpec['email']>, where: string, errs: string[]) {
  const sends = isObj(e.send) && emitsVar(e.send, 'stream');
  if (e.streams === undefined) {
    if (sends) errs.push(`${where}.send: {{stream}} demande email.streams.default`);
    return;
  }
  if (!isObj(e.streams)) return void errs.push(`${where}.streams: objet { default, by_template } attendu`);
  if (!sends) errs.push(`${where}.streams: {{stream}} absent de ce qui est envoye`);
  if (!isStreamValue(e.streams.default)) errs.push(`${where}.streams.default: texte de 1 a 100 caracteres`);
  const by = e.streams.by_template;
  if (by === undefined) return;
  if (!isObj(by)) return void errs.push(`${where}.streams.by_template: objet { code: flux } attendu`);
  for (const [code, stream] of Object.entries(by)) {
    if (!TEMPLATE_CODE.test(code)) errs.push(`${where}.streams.by_template.${code}: code de gabarit invalide`);
    else if (!isStreamValue(stream)) errs.push(`${where}.streams.by_template.${code}: texte de 1 a 100 caracteres`);
  }
}

function checkEmail(e: ConnectorSpec['email'], where: string, c: ConnectorSpec, errs: string[]) {
  if (e === undefined) return;
  if (!isObj(e)) return void errs.push(`${where}: objet attendu`);
  checkRequest(e.send, `${where}.send`, c, errs);
  if (isObj(e.send)) {
    checkSendExtras(e.send, `${where}.send`, errs, c.auth);
    if (isObj(e.send.result))
      for (const k of ['segments', 'cost_minor', 'currency'] as const) if (e.send.result[k] !== undefined) errs.push(`${where}.send.result.${k}: sans objet pour un e-mail`);
    // Without these three variables in what is really sent, the e-mail would leave without recipient, subject or code.
    for (const v of ['to', 'subject', 'text']) if (!emitsVar(e.send, v)) errs.push(`${where}.send: {{${v}}} requis (url, en-tetes ou corps envoye)`);
    // A retried e-mail is sent twice unless the provider de-duplicates on {{message_id}}: only when declared explicitly.
    if (e.send.retry !== undefined && e.idempotent !== true)
      errs.push(`${where}.send.retry: refuse sans "idempotent": true (le fournisseur doit dedoublonner sur {{message_id}}, a verifier dans sa documentation)`);
  }
  if (e.idempotent !== undefined && typeof e.idempotent !== 'boolean') errs.push(`${where}.idempotent: booleen attendu`);
  checkStreams(e, where, errs);
  const bc: unknown = e.bounce_codes;
  if (bc !== undefined && (!Array.isArray(bc) || bc.length < 1 || bc.length > 20 || bc.some((c) => typeof c !== 'string' || !BOUNCE_CODE.test(c))))
    errs.push(`${where}.bounce_codes: liste de 1 a 20 codes http_<statut>[:<code>]`);
  if (e.dlr !== undefined) checkDlr(e.dlr, EMAIL_DLR_STATUSES, `${where}.dlr`, errs);
  if (e.from !== undefined && !isEmailAddress(e.from)) errs.push(`${where}.from: adresse e-mail simple attendue (ex. no-reply@domaine.tld)`);
}

function isFlag(v: unknown): boolean {
  return ['string', 'number', 'boolean'].includes(typeof v);
}

function checkStatusMap(m: unknown, allowed: string[], where: string, errs: string[]) {
  if (!isObj(m)) return void errs.push(`${where}: objet requis`);
  const list = `${allowed.slice(0, -1).join(', ')} ou ${allowed[allowed.length - 1]}`;
  for (const [k, v] of Object.entries(m)) if (!allowed.includes(v as string)) errs.push(`${where}.${k}: ${list}`);
}

function checkUssd(u: ConnectorSpec['ussd'], w: string, errs: string[]) {
  if (!isObj(u)) return void errs.push(`${w}.ussd: objet attendu`);
  if (!isObj(u.inbound) || ['session_id', 'phone', 'text'].some((k) => typeof (u.inbound as unknown as Record<string, unknown>)[k] !== 'string'))
    errs.push(`${w}.ussd.inbound: session_id, phone et text requis`);
  else {
    if (u.inbound.text_mode !== undefined && !['cumulative', 'last'].includes(u.inbound.text_mode)) errs.push(`${w}.ussd.inbound.text_mode: "cumulative" ou "last"`);
    if (u.inbound.separator !== undefined && (typeof u.inbound.separator !== 'string' || u.inbound.separator.length !== 1)) errs.push(`${w}.ussd.inbound.separator: un caractere`);
  }
  if (u.max_chars !== undefined && (!Number.isInteger(u.max_chars) || u.max_chars < 60 || u.max_chars > 1000)) errs.push(`${w}.ussd.max_chars: entier entre 60 et 1000`);
  if (u.session_ttl_s !== undefined && (!Number.isInteger(u.session_ttl_s) || u.session_ttl_s < 30 || u.session_ttl_s > 900)) errs.push(`${w}.ussd.session_ttl_s: entre 30 et 900`);
  if (u.more !== undefined) {
    if (!isObj(u.more)) errs.push(`${w}.ussd.more: objet attendu`);
    else {
      if (u.more.key !== undefined && (typeof u.more.key !== 'string' || !/^[0-9#*]{1,2}$/.test(u.more.key))) errs.push(`${w}.ussd.more.key: 1 ou 2 touches (chiffres, * ou #)`);
      if (u.more.label !== undefined && (typeof u.more.label !== 'string' || !u.more.label || u.more.label.length > 20)) errs.push(`${w}.ussd.more.label: 1 a 20 caracteres`);
    }
  }
  if (!isObj(u.response) || !['text', 'json'].includes(u.response.type)) return void errs.push(`${w}.ussd.response.type: "text" ou "json"`);
  const r = u.response;
  if (r.type === 'json' && r.body === undefined) errs.push(`${w}.ussd.response.body: requis pour "json"`);
  if (r.type === 'text') {
    for (const k of ['continue_prefix', 'end_prefix'] as const)
      if (r[k] !== undefined && typeof r[k] !== 'string') errs.push(`${w}.ussd.response.${k}: texte attendu`);
  }
  if (r.headers !== undefined && (!isObj(r.headers) || Object.values(r.headers).some((v) => typeof v !== 'string'))) errs.push(`${w}.ussd.response.headers: objet de textes`);
  if (r.continue_values !== undefined && (!isObj(r.continue_values) || !isFlag(r.continue_values.continue) || !isFlag(r.continue_values.end)))
    errs.push(`${w}.ussd.response.continue_values: continue et end requis (texte, nombre ou booleen)`);
}

function checkPayment(p: NonNullable<ConnectorSpec['payment']>, w: string, c: ConnectorSpec, errs: string[]) {
  const PAY = ['confirme', 'echoue', 'en_attente'];
  checkRequest(p.initiate, `${w}.payment.initiate`, c, errs);
  if (!isObj(p.initiate?.result) || typeof p.initiate.result.ref !== 'string') errs.push(`${w}.payment.initiate.result.ref: requis`);
  if (!isObj(p.webhook)) errs.push(`${w}.payment.webhook: requis`);
  else {
    if (!p.webhook.payment_id && !p.webhook.ref) errs.push(`${w}.payment.webhook: payment_id ou ref requis`);
    if (typeof p.webhook.status !== 'string') errs.push(`${w}.payment.webhook.status: requis`);
    checkStatusMap(p.webhook.status_map, PAY, `${w}.payment.webhook.status_map`, errs);
  }
  if (p.status !== undefined) {
    checkRequest(p.status, `${w}.payment.status`, c, errs);
    if (!isObj(p.status.result) || typeof p.status.result.status !== 'string') errs.push(`${w}.payment.status.result.status: requis`);
    else checkStatusMap(p.status.result.status_map, PAY, `${w}.payment.status.result.status_map`, errs);
  }
  const REFUND = ['rembourse', 'echoue', 'en_attente'];
  if (p.refund !== undefined) {
    checkRequest(p.refund, `${w}.payment.refund`, c, errs);
    // The refund key must reach the aggregator, or a retry could refund twice (M3).
    if (isObj(p.refund) && !usesVar([p.refund.url, p.refund.headers, p.refund.body], 'refund_id'))
      errs.push(`${w}.payment.refund: {{refund_id}} requis (url, headers ou body) comme cle d'idempotence`);
    const r = p.refund.result;
    if (r !== undefined && !isObj(r)) errs.push(`${w}.payment.refund.result: objet attendu`);
    else {
      if (r?.status !== undefined || r?.status_map !== undefined) {
        if (typeof r.status !== 'string') errs.push(`${w}.payment.refund.result.status: requis avec status_map`);
        checkStatusMap(r.status_map, REFUND, `${w}.payment.refund.result.status_map`, errs);
      }
      if (r?.http_map !== undefined) {
        checkStatusMap(r.http_map, REFUND, `${w}.payment.refund.result.http_map`, errs);
        if (isObj(r.http_map)) for (const k of Object.keys(r.http_map)) if (!/^[1-5]\d\d$/.test(k)) errs.push(`${w}.payment.refund.result.http_map.${k}: code HTTP attendu`);
      }
    }
  }
  if (p.refund_status !== undefined) {
    checkRequest(p.refund_status, `${w}.payment.refund_status`, c, errs);
    if (!p.refund) errs.push(`${w}.payment.refund_status: demande payment.refund`);
    if (!isObj(p.refund_status.result) || typeof p.refund_status.result.status !== 'string') errs.push(`${w}.payment.refund_status.result.status: requis`);
    else checkStatusMap(p.refund_status.result.status_map, REFUND, `${w}.payment.refund_status.result.status_map`, errs);
  }
  if (p.list !== undefined) {
    checkRequest(p.list, `${w}.payment.list`, c, errs);
    const r = p.list.result;
    if (!isObj(r) || typeof r.items !== 'string' || typeof r.status !== 'string') errs.push(`${w}.payment.list.result: items et status requis`);
    else {
      if (!r.payment_id && !r.ref) errs.push(`${w}.payment.list.result: payment_id ou ref requis`);
      checkStatusMap(r.status_map, PAY, `${w}.payment.list.result.status_map`, errs);
    }
  }
}

/** Structural validation of a providers configuration. Returns readable French errors. */
export function validateProvidersConfig(cfg: unknown): string[] {
  const errs: string[] = [];
  if (!isObj(cfg)) return ['la configuration doit etre un objet JSON'];
  const conf = cfg as unknown as ProvidersConfig;
  if (!isObj(conf.connectors)) return ['"connectors" requis'];
  for (const [name, entry] of Object.entries(conf.connectors as Record<string, unknown>)) {
    const w = `connectors.${name}`;
    if (!NAME.test(name)) errs.push(`${w}: nom invalide (minuscules, chiffres, _ ou -)`);
    if (!isObj(entry)) {
      errs.push(`${w}: objet attendu`);
      continue;
    }
    const c = entry as unknown as ConnectorSpec;
    if (c.base_url !== undefined && (typeof c.base_url !== 'string' || !/^https?:\/\//.test(c.base_url))) errs.push(`${w}.base_url: URL http(s)`);
    if (c.phone_format && !['e164', 'e164_no_plus', 'national'].includes(c.phone_format)) errs.push(`${w}.phone_format: invalide`);
    if (c.phone_format === 'national' && !c.national_prefix) errs.push(`${w}.national_prefix: requis avec phone_format "national"`);
    checkAuth(c.auth, `${w}.auth`, errs);
    checkInboundAuth(c.inbound_auth, `${w}.inbound_auth`, errs);
    checkMessaging(c.sms, `${w}.sms`, c, errs);
    checkMessaging(c.whatsapp, `${w}.whatsapp`, c, errs);
    checkEmail(c.email, `${w}.email`, c, errs);
    if (c.ussd !== undefined) checkUssd(c.ussd, w, errs);
    if (c.payment !== undefined) checkPayment(c.payment, w, c, errs);
    const receives = !!(c.payment || c.ussd || c.sms?.inbound || c.sms?.dlr || c.whatsapp?.inbound || c.whatsapp?.dlr || (isObj(c.email) && c.email.dlr));
    if (receives && (!c.inbound_auth || c.inbound_auth.type === 'none'))
      errs.push(`${w}.inbound_auth: obligatoire des que le connecteur recoit des appels (sms, dlr, ussd, paiement)`);
  }
  const r = conf.routing ?? {};
  const route = (channel: 'sms' | 'whatsapp' | 'email' | 'ussd', name: string | undefined) => {
    if (name === undefined) return;
    const c = conf.connectors[name];
    if (!c) errs.push(`routing.${channel}: connecteur "${name}" inconnu`);
    else if (!c[channel]) errs.push(`routing.${channel}: le connecteur "${name}" ne declare pas "${channel}"`);
  };
  route('sms', r.sms);
  route('whatsapp', r.whatsapp);
  route('email', r.email);
  route('ussd', r.ussd);
  if (r.payment !== undefined) {
    if (!isObj(r.payment)) errs.push('routing.payment: objet { moyen: connecteur } attendu');
    else
      for (const [method, name] of Object.entries(r.payment)) {
        if (!CODE.test(method)) errs.push(`routing.payment.${method}: code de moyen invalide`);
        const c = conf.connectors[name as string];
        if (!c) errs.push(`routing.payment.${method}: connecteur "${String(name)}" inconnu`);
        else if (!c.payment) errs.push(`routing.payment.${method}: le connecteur "${String(name)}" ne declare pas "payment"`);
      }
  }
  return errs;
}

/**
 * Shortest inbound token accepted in production for OUR shared tokens (header and query `value`, `previous_value`): we choose them,
 * 32 characters cost nothing. An HMAC key is often imposed by the provider: a shorter one only warns (refusing it would stop the API
 * after an update for a value the operator cannot change).
 */
export const MIN_INBOUND_SECRET = 32;

/**
 * Places (`connectors.<nom>.inbound_auth.<champ>`) whose secret, once resolved, is shorter than MIN_INBOUND_SECRET: our tokens and the
 * HMAC keys apart. Never returns a value. A value whose `${env:}` variable is missing or empty is skipped explicitly: missingEnv reports it.
 */
export function weakInboundSecrets(cfg: ProvidersConfig, env: NodeJS.ProcessEnv = process.env): { tokens: string[]; hmac_keys: string[] } {
  const out = { tokens: [] as string[], hmac_keys: [] as string[] };
  for (const [name, c] of Object.entries(cfg.connectors)) {
    const a = c.inbound_auth;
    if (!a || a.type === 'none') continue;
    const shared = a.type === 'header' || a.type === 'query';
    const fields: Array<[string, string | undefined]> = shared ? [['value', a.value], ['previous_value', a.previous_value]] : [['secret', a.secret]];
    for (const [field, v] of fields) {
      if (v === undefined || [...envRefs(v)].some((n) => env[n] === undefined || env[n] === '')) continue;
      if (resolveEnv(v, env).length < MIN_INBOUND_SECRET) (shared ? out.tokens : out.hmac_keys).push(`connectors.${name}.inbound_auth.${field}`);
    }
  }
  return out;
}

/** Environment variables referenced by the configuration that are not set. */
export function missingEnv(cfg: ProvidersConfig, env: NodeJS.ProcessEnv = process.env): string[] {
  return [...envRefs(cfg)].filter((n) => env[n] === undefined || env[n] === '').sort();
}

/* Aggregator descriptors stored in the database (ADR-017 D8, I-06): shape of the JSON Schema + R1-R9. */
export { aggregatorIssuesAsError, checkPayerValue, normalizePayerValue, validateAggregatorDescriptor } from './aggregator-validation';
export type { AggregatorIssue, AggregatorRule, AggregatorTemplateRef, AggregatorValidationOptions } from './aggregator-validation';
