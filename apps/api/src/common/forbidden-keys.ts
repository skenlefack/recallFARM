/** Keys that can reach the prototype chain when an object is merged or copied: refused at any depth in a payload. */
export const FORBIDDEN_KEYS: readonly string[] = ['__proto__', 'constructor', 'prototype'];

/**
 * Paths (dot separated, list elements by index) of the forbidden keys found at any depth in [value]
 * (contre-revue resolution-f n2, Q-PAR-WF-06 point 3). Own keys only: JSON.parse creates `__proto__` as an own key.
 * Iterative (explicit stack): a body of 2 MiB can nest deeper than the call stack allows. A forbidden key is not entered.
 */
export function forbiddenKeyPaths(value: unknown): string[] {
  const out: string[] = [];
  const stack: Array<{ v: unknown; prefix: string }> = [{ v: value, prefix: '' }];
  while (stack.length) {
    const { v, prefix } = stack.pop()!;
    if (Array.isArray(v)) {
      for (let i = v.length - 1; i >= 0; i--) stack.push({ v: v[i], prefix: `${prefix}${i}.` });
    } else if (typeof v === 'object' && v !== null) {
      const keys = Object.keys(v);
      for (let i = keys.length - 1; i >= 0; i--) {
        const k = keys[i];
        if (FORBIDDEN_KEYS.includes(k)) out.push(`${prefix}${k}`);
        else stack.push({ v: (v as Record<string, unknown>)[k], prefix: `${prefix}${k}.` });
      }
    }
  }
  return out;
}
