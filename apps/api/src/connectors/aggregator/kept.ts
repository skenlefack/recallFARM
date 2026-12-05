/**
 * Marks the callback bodies produced by `keepFields` (the only function that reduces a callback to `webhook.keep_fields`, N13). Billing stores a
 * marked body as it is and filters any other one itself. The mark is a private WeakSet: a caller cannot forge it by adding a property.
 */
const KEPT = new WeakSet<object>();

export function markKept<T extends object>(body: T): T {
  KEPT.add(body);
  return body;
}

export function isKept(body: unknown): body is Record<string, unknown> {
  return body !== null && typeof body === 'object' && KEPT.has(body);
}

/** Path segments that would write on the prototype chain: refused in a `keep_fields` path (validator and functions). */
export const FORBIDDEN_PATH_SEGMENTS: ReadonlySet<string> = new Set(['__proto__', 'constructor', 'prototype']);

export function hasForbiddenSegment(path: string): boolean {
  return path.split('.').some((s) => FORBIDDEN_PATH_SEGMENTS.has(s));
}
