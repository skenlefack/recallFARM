/**
 * X1 (ADR-017 D8, N1): outbound signature computed on fields of the RENDERED body, i.e. on what is really sent.
 * A field is a dot path in the rendered body, or `{ value }` (a template rendered by the caller). Absent or null value:
 * `missing`. Present but empty (""): `empty: as_is` signs "" ; `empty: missing` signs `missing` (explicit in each template).
 * The chain (values joined by `separator`) is signed with HMAC; the header is `header_format` with {{signature}} and
 * {{timestamp}} replaced (the timestamp is NOT part of the chain unless the aggregator signs it through a field).
 */
import { createHmac } from 'crypto';
import { getPath } from '../template';
import type { SignSpec } from './descriptor.types';

/** Text of a rendered value as it goes on the wire (JSON scalar or form field). */
function wireText(v: unknown): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/**
 * The signed chain. `renderValue` renders a `{ value }` field (index given for its descriptor path).
 */
export function signChain(sign: SignSpec, body: unknown, renderValue: (template: string, index: number) => string): string {
  const missing = sign.missing ?? 'null';
  const empty = sign.empty ?? 'as_is';
  const parts = sign.fields.map((f, i) => {
    const text = typeof f === 'string' ? wireText(getPath(body, f)) : renderValue(f.value, i);
    if (text === undefined) return missing;
    if (text === '' && empty === 'missing') return missing;
    return text;
  });
  return parts.join(sign.separator ?? ':');
}

export function signingTime(kind: SignSpec['timestamp'], nowMs: number): string {
  if (kind === 'unix_ms') return String(nowMs);
  if (kind === 'iso') return new Date(nowMs).toISOString();
  return String(Math.floor(nowMs / 1000));
}

/** Header name (lower case) and value of the signature. */
export function signatureHeader(sign: SignSpec, chain: string, secret: string, nowMs: number): [string, string] {
  const algo = sign.algo === 'hmac_sha512' ? 'sha512' : 'sha256';
  const signature = createHmac(algo, secret).update(chain, 'utf8').digest(sign.encoding ?? 'hex');
  const format = sign.header_format ?? '{{signature}}';
  // One pass on each placeholder: a value is never rescanned.
  const value = format.split('{{signature}}').map((part) => part.split('{{timestamp}}').join(signingTime(sign.timestamp, nowMs))).join(signature);
  return [sign.header.toLowerCase(), value];
}
