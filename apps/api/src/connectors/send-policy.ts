import { AuthSpec, RequestSpec, SmsSendSpec } from './connector.types';
import { usesVar } from './template';

/**
 * Longest time one message send may take, retries and pauses included. Schedulers hold their lock for
 * 55 s: a send must end well before, or the next run could send the same reminder again (revue P1.3 B1).
 */
export const SEND_BUDGET_MS = 30_000;
/** Request timeout when the descriptor gives none (same default as ConnectorHttp). */
export const DEFAULT_TIMEOUT_MS = 15_000;
/** OAuth2 token request timeout when `auth.token_timeout_ms` is absent. */
export const DEFAULT_TOKEN_TIMEOUT_MS = 15_000;
export const DEFAULT_RETRY_BASE_MS = 1000;
export const DEFAULT_RETRY_CAP_MS = 4000;

/** Pause before attempt n (n >= 2): min(cap, base * 2^(n-2)). */
export function retryDelay(send: SmsSendSpec, n: number): number {
  const r = send.retry;
  return Math.min(r?.cap_ms ?? DEFAULT_RETRY_CAP_MS, (r?.base_ms ?? DEFAULT_RETRY_BASE_MS) * 2 ** (n - 2));
}

/**
 * Worst case of ONE attempt. Plain auth: the request timeout. OAuth2: token request + request, then on a 401
 * a new token and a second request (ConnectorHttp.call), so 2 x (token_timeout_ms + timeout_ms).
 * `auth` is the connector auth; the request's own `auth` wins.
 */
export function attemptMs(req: RequestSpec, auth?: AuthSpec): number {
  const t = req.timeout_ms ?? DEFAULT_TIMEOUT_MS;
  const a = req.auth ?? auth;
  if (a?.type !== 'oauth2_client_credentials') return t;
  return 2 * ((a.token_timeout_ms ?? DEFAULT_TOKEN_TIMEOUT_MS) + t);
}

/** Worst case of one send: every attempt reaches its worst case, plus the pauses between attempts. */
export function sendBudgetMs(send: SmsSendSpec, auth?: AuthSpec): number {
  const attempts = send.retry?.max_attempts ?? 1;
  let total = attempts * attemptMs(send, auth);
  for (let n = 2; n <= attempts; n++) total += retryDelay(send, n);
  return total;
}

/** True when the request really emits `{{name}}`: in the URL, a header, or a body that is sent (not GET / format "none"). */
export function emitsVar(req: RequestSpec, name: string): boolean {
  const method = req.method ?? 'POST';
  const format = req.format ?? (method === 'GET' ? 'none' : 'json');
  // fetch refuses a body on GET: such a body never reaches the provider.
  const bodySent = format !== 'none' && method !== 'GET';
  return usesVar([req.url, req.headers, bodySent ? req.body : undefined], name);
}
