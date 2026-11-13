/**
 * Infrastructure failures (pool timeout, lost connection, restart, deadlock, serialization failure...) are never a verdict on a
 * change: the push is interrupted (503 + Retry-After) and the device resends what was not acknowledged. Business errors
 * (AppError, handled 23505) are the only ones turned into per-change rejections.
 */
const PG_CODES = new Set(['57P01', '57P02', '57P03', '40001', '40P01', '53300', '53400', '55P03', '25006']);
const NODE_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN']);
const MESSAGES = /timeout exceeded when trying to connect|connection terminated|client has encountered a connection error|connection timeout|pool after calling end|cannot use a pool|server closed the connection/i;

export function isInfrastructureError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  const x = e as { code?: unknown; message?: unknown; driverError?: { code?: unknown; message?: unknown } };
  for (const code of [x.code, x.driverError?.code]) {
    if (typeof code !== 'string') continue;
    if (code.startsWith('08') || PG_CODES.has(code) || NODE_CODES.has(code)) return true;
  }
  return [x.message, x.driverError?.message].some((m) => typeof m === 'string' && MESSAGES.test(m));
}
