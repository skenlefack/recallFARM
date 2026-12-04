import { RequestSpec, SmsSendSpec } from './connector.types';
import { usesVar } from './template';

/**
 * Longest time one message send may take, retries and pauses included. Schedulers hold their lock for
 * 55 s: a send must end well before, or the next run could send the same reminder again (revue P1.3 B1).
 */
export const SEND_BUDGET_MS = 30_000;
/** Request timeout when the descriptor gives none (same default as ConnectorHttp). */
export const DEFAULT_TIMEOUT_MS = 15_000;
export const DEFAULT_RETRY_BASE_MS = 1000;
export const DEFAULT_RETRY_CAP_MS = 4000;

/** Pause before attempt n (n >= 2): min(cap, base * 2^(n-2)). */
export function retryDelay(send: SmsSendSpec, n: number): number {
  const r = send.retry;
  return Math.min(r?.cap_ms ?? DEFAULT_RETRY_CAP_MS, (r?.base_ms ?? DEFAULT_RETRY_BASE_MS) * 2 ** (n - 2));
}

/** Worst case of one send: every attempt reaches its timeout, plus the pauses between attempts. */
export function sendBudgetMs(send: SmsSendSpec): number {
  const attempts = send.retry?.max_attempts ?? 1;
  let total = attempts * (send.timeout_ms ?? DEFAULT_TIMEOUT_MS);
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
