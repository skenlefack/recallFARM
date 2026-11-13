/**
 * Infrastructure failures (pool timeout, lost connection, restart, deadlock, serialization failure, resources exhausted...)
 * are never a verdict on a change: the push is interrupted (503 + Retry-After) and the device resends what was not
 * acknowledged. Business errors (AppError, handled 23505) are the only ones turned into per-change rejections.
 */
const PG_CODES = new Set(['57014', '57P01', '57P02', '57P03', '40001', '40P01', '55P03', '25006']);
/** SQLSTATE classes: 08 connection exception, 53 insufficient resources, 58 system error (I/O, disk). */
const PG_CLASSES = ['08', '53', '58'];
const NODE_CODES = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EPIPE', 'ENOTFOUND', 'EAI_AGAIN']);
const MESSAGES =
  /timeout exceeded when trying to connect|connection terminated|client has encountered a connection error|client was closed and is not queryable|query read timeout|connection timeout|pool after calling end|cannot use a pool|server closed the connection/i;

function codesOf(e: unknown): string[] {
  if (!e || typeof e !== 'object') return [];
  const x = e as { code?: unknown; driverError?: { code?: unknown } };
  return [x.code, x.driverError?.code].filter((c): c is string => typeof c === 'string');
}

export function isInfrastructureError(e: unknown): boolean {
  if (!e || typeof e !== 'object') return false;
  if (codesOf(e).some((code) => PG_CLASSES.some((c) => code.startsWith(c)) || PG_CODES.has(code) || NODE_CODES.has(code))) return true;
  const x = e as { message?: unknown; driverError?: { message?: unknown } };
  return [x.message, x.driverError?.message].some((m) => typeof m === 'string' && MESSAGES.test(m));
}

/** Deadlock or serialization failure: the same change can simply be tried again (a short, bounded number of times). */
export function isRetryableTransactionError(e: unknown): boolean {
  return codesOf(e).some((c) => c === '40001' || c === '40P01');
}
