/**
 * X2 (ADR-017 D8): HMAC over a chain of fields of the received body (NOKASH: "id:amount:orderId:status:phone", signature in
 * the header "hmac-signature: t=...,s=..."). Values come from the single analyzer (strict-json.ts) as received: text as is,
 * a number as its literal; absent or null = `missing`. Every variant is computed and compared, in constant time, without
 * stopping at the first match; the caller then requires a matching variant that covers the method of the payment.
 * R5 (every path the callback reads is signed in every variant) is enforced by the validator.
 */
import { createHash, createHmac, timingSafeEqual } from 'crypto';
import { parseTimestamp } from '../connector-http';
import type { HmacFieldsAuth, HmacFieldsVariant } from './descriptor.types';
import { JNode, nodeAt, nodeText } from './strict-json';

export interface HmacFieldsResult {
  ok: boolean;
  /** Why the call is refused (never the expected value). */
  reason?: 'header' | 'signature' | 'timestamp';
  /** Variants whose signature matched (several when their chains coincide). */
  variants: HmacFieldsVariant[];
}

type Headers = Record<string, string | string[] | undefined>;

/** Signature (and signing time) read from the header: bare value or pairs ("t=...,s=..."). Null when ambiguous. */
export function readSignatureHeader(auth: HmacFieldsAuth, headers: Headers): { signature: string; timestamp?: string } | null {
  const raw = headers[auth.header.toLowerCase()];
  // A repeated header is ambiguous: refused, never "the first one".
  if (typeof raw !== 'string' || !raw) return null;
  const hp = auth.header_pairs;
  if (!hp) return { signature: raw.trim() };
  const pairSep = hp.pair_separator ?? ',';
  const kvSep = hp.kv_separator ?? '=';
  const pairs = new Map<string, string>();
  for (const part of raw.split(pairSep)) {
    const at = part.indexOf(kvSep);
    if (at <= 0) continue;
    const k = part.slice(0, at).trim();
    if (pairs.has(k)) return null;
    pairs.set(k, part.slice(at + kvSep.length).trim());
  }
  const signature = pairs.get(hp.signature_key);
  if (!signature) return null;
  if (!hp.timestamp_signed) return { signature };
  const timestamp = hp.timestamp_key ? pairs.get(hp.timestamp_key) : undefined;
  if (!timestamp) return null;
  return { signature, timestamp };
}

/** The signed chain of one variant. */
export function signedChain(auth: HmacFieldsAuth, variant: HmacFieldsVariant, root: JNode, timestamp?: string): string {
  const missing = auth.missing ?? 'null';
  const parts = variant.fields.map((f) => nodeText(nodeAt(root, f)) ?? missing);
  return (timestamp !== undefined ? [timestamp, ...parts] : parts).join(auth.separator ?? ':');
}

/** Decoded signature bytes, or null when the text is not valid in the encoding. Hex is case-insensitive. */
function decodeSignature(text: string, encoding: 'hex' | 'base64'): Buffer | null {
  if (encoding === 'hex') return /^(?:[0-9a-fA-F]{2})+$/.test(text) ? Buffer.from(text, 'hex') : null;
  if (!/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) return null;
  return Buffer.from(text.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
}

/**
 * Verifies the signature. `secret` is the resolved value of `auth.secret`. With `timestamp_signed`, the signing time is
 * prefixed to the chain and must be within `tolerance_s` (default 300 s) of `now`.
 */
export function verifyHmacFields(auth: HmacFieldsAuth, secret: string, headers: Headers, root: JNode, now: number = Date.now()): HmacFieldsResult {
  const read = readSignatureHeader(auth, headers);
  if (!read) return { ok: false, reason: 'header', variants: [] };
  if (read.timestamp !== undefined) {
    const at = parseTimestamp(read.timestamp);
    if (at === null || Math.abs(now - at) > (auth.tolerance_s ?? 300) * 1000) return { ok: false, reason: 'timestamp', variants: [] };
  }
  const encoding = auth.encoding ?? 'hex';
  const size = auth.algo === 'sha512' ? 64 : 32;
  const decoded = decodeSignature(read.signature, encoding);
  const valid = decoded !== null && decoded.length === size;
  // Same work whatever the input: an invalid signature is compared as zeros, and every variant is computed.
  const given = valid ? decoded : Buffer.alloc(size);
  const matched: HmacFieldsVariant[] = [];
  for (const v of auth.variants) {
    const expected = createHmac(auth.algo, secret).update(signedChain(auth, v, root, read.timestamp), 'utf8').digest();
    if (timingSafeEqual(expected, given) && valid) matched.push(v);
  }
  return matched.length ? { ok: true, variants: matched } : { ok: false, reason: 'signature', variants: [] };
}

/** True when one of the matched variants covers the method of the payment (absent `methods` = every method). */
export function coversMethod(variants: readonly HmacFieldsVariant[], method: string): boolean {
  return variants.some((v) => !v.methods || v.methods.includes(method));
}

/** Event key of `dedupe` (SHA-256 of the values as received), or null without `dedupe`. */
export function dedupeKey(paths: readonly string[] | undefined, root: JNode): string | null {
  if (!paths?.length) return null;
  const h = createHash('sha256');
  for (const p of paths) h.update(`${p}\u0000${nodeText(nodeAt(root, p)) ?? '\u0001'}\u0000`, 'utf8');
  return h.digest('hex');
}
