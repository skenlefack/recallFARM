/**
 * X2 (ADR-017 D8): the ONE JSON analyzer of a signed callback. It gives, for every path, the value AND its literal as
 * received, and refuses (401 at the caller) a body with a key present twice in one object at any depth, keys compared
 * AFTER decoding escapes ("status" = "status"). Every read of the callback (signature fields, status, reference,
 * amount, dedupe, keep_fields) goes through its output, never through another JSON.parse: two parsers that disagree on a
 * duplicate key would let a signed "FAILED" be read as "SUCCESS".
 * Strict RFC 8259 grammar, bounded depth, no prototype: objects are Maps.
 */

import { hasForbiddenSegment, markKept } from './kept';
export type JNode =
  | { t: 'obj'; entries: Map<string, JNode>; raw: string }
  | { t: 'arr'; items: JNode[]; raw: string }
  | { t: 'str'; value: string; raw: string }
  | { t: 'num'; raw: string }
  | { t: 'bool'; value: boolean; raw: string }
  | { t: 'null'; raw: string };

export type StrictJsonErrorCode = 'syntax' | 'duplicate_key' | 'depth' | 'encoding';

export class StrictJsonError extends Error {
  constructor(readonly code: StrictJsonErrorCode) {
    // Never the content of the body (it may carry personal data).
    super(`corps JSON refuse (${code})`);
    this.name = 'StrictJsonError';
  }
}

export const STRICT_JSON_MAX_DEPTH = 32;

class Parser {
  private i = 0;
  constructor(private readonly s: string) {}

  parse(): JNode {
    this.ws();
    const v = this.value(0);
    this.ws();
    if (this.i !== this.s.length) throw new StrictJsonError('syntax');
    return v;
  }

  private ws(): void {
    while (this.i < this.s.length) {
      const c = this.s.charCodeAt(this.i);
      if (c === 0x20 || c === 0x09 || c === 0x0a || c === 0x0d) this.i++;
      else break;
    }
  }

  private value(depth: number): JNode {
    if (depth > STRICT_JSON_MAX_DEPTH) throw new StrictJsonError('depth');
    const c = this.s[this.i];
    if (c === '{') return this.object(depth);
    if (c === '[') return this.array(depth);
    if (c === '"') {
      const start = this.i;
      const value = this.string();
      return { t: 'str', value, raw: this.s.slice(start, this.i) };
    }
    if (c === '-' || (c >= '0' && c <= '9')) return this.number();
    for (const [word, node] of [
      ['true', { t: 'bool', value: true, raw: 'true' }],
      ['false', { t: 'bool', value: false, raw: 'false' }],
      ['null', { t: 'null', raw: 'null' }],
    ] as const) {
      if (this.s.startsWith(word, this.i)) {
        this.i += word.length;
        return node;
      }
    }
    throw new StrictJsonError('syntax');
  }

  private object(depth: number): JNode {
    const start = this.i;
    this.i++;
    const entries = new Map<string, JNode>();
    this.ws();
    if (this.s[this.i] === '}') {
      this.i++;
      return { t: 'obj', entries, raw: this.s.slice(start, this.i) };
    }
    for (;;) {
      this.ws();
      if (this.s[this.i] !== '"') throw new StrictJsonError('syntax');
      const key = this.string();
      if (entries.has(key)) throw new StrictJsonError('duplicate_key');
      this.ws();
      if (this.s[this.i] !== ':') throw new StrictJsonError('syntax');
      this.i++;
      this.ws();
      entries.set(key, this.value(depth + 1));
      this.ws();
      const c = this.s[this.i++];
      if (c === '}') return { t: 'obj', entries, raw: this.s.slice(start, this.i) };
      if (c !== ',') throw new StrictJsonError('syntax');
    }
  }

  private array(depth: number): JNode {
    const start = this.i;
    this.i++;
    const items: JNode[] = [];
    this.ws();
    if (this.s[this.i] === ']') {
      this.i++;
      return { t: 'arr', items, raw: this.s.slice(start, this.i) };
    }
    for (;;) {
      this.ws();
      items.push(this.value(depth + 1));
      this.ws();
      const c = this.s[this.i++];
      if (c === ']') return { t: 'arr', items, raw: this.s.slice(start, this.i) };
      if (c !== ',') throw new StrictJsonError('syntax');
    }
  }

  private number(): JNode {
    const m = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?/.exec(this.s.slice(this.i, this.i + 400));
    if (!m) throw new StrictJsonError('syntax');
    this.i += m[0].length;
    return { t: 'num', raw: m[0] };
  }

  private string(): string {
    this.i++;
    let out = '';
    for (;;) {
      if (this.i >= this.s.length) throw new StrictJsonError('syntax');
      const c = this.s[this.i++];
      if (c === '"') return out;
      if (c === '\\') {
        const e = this.s[this.i++];
        switch (e) {
          case '"':
          case '\\':
          case '/':
            out += e;
            break;
          case 'b':
            out += '\b';
            break;
          case 'f':
            out += '\f';
            break;
          case 'n':
            out += '\n';
            break;
          case 'r':
            out += '\r';
            break;
          case 't':
            out += '\t';
            break;
          case 'u': {
            const hex = this.s.slice(this.i, this.i + 4);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new StrictJsonError('syntax');
            out += String.fromCharCode(parseInt(hex, 16));
            this.i += 4;
            break;
          }
          default:
            throw new StrictJsonError('syntax');
        }
        continue;
      }
      if (c.charCodeAt(0) < 0x20) throw new StrictJsonError('syntax');
      out += c;
    }
  }
}

/** Parses a raw body (UTF-8, invalid sequences refused). */
export function parseStrictJson(raw: Buffer | string): JNode {
  let text: string;
  if (typeof raw === 'string') text = raw;
  else {
    try {
      text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: false }).decode(raw);
    } catch {
      throw new StrictJsonError('encoding');
    }
  }
  return new Parser(text).parse();
}

/** Node at a dot path ("data.items.0.id"); array indexes are decimal segments. */
export function nodeAt(root: JNode, path: string | undefined): JNode | undefined {
  if (!path) return undefined;
  let cur: JNode | undefined = root;
  for (const key of path.split('.')) {
    if (!cur) return undefined;
    if (cur.t === 'obj') cur = cur.entries.get(key);
    else if (cur.t === 'arr') cur = /^(0|[1-9][0-9]*)$/.test(key) ? cur.items[Number(key)] : undefined;
    else return undefined;
  }
  return cur;
}

/**
 * Text of a node as received: a string is its decoded text, a number its literal (5000 stays "5000", 5000.0 stays
 * "5000.0"), a boolean "true"/"false", an object or array its exact source. Null and absent: undefined.
 */
export function nodeText(n: JNode | undefined): string | undefined {
  if (!n || n.t === 'null') return undefined;
  if (n.t === 'str') return n.value;
  return n.raw;
}

/** Plain value of a node (objects without prototype, numbers as JavaScript numbers): for storage only. */
export function nodeValue(n: JNode | undefined): unknown {
  if (!n) return undefined;
  switch (n.t) {
    case 'obj': {
      const o: Record<string, unknown> = Object.create(null);
      for (const [k, v] of n.entries) o[k] = nodeValue(v);
      return o;
    }
    case 'arr':
      return n.items.map(nodeValue);
    case 'str':
      return n.value;
    case 'num':
      return Number(n.raw);
    case 'bool':
      return n.value;
    case 'null':
      return null;
  }
}

/**
 * Only the listed paths of the callback, rebuilt as a plain object (keep_fields, N13): name, email, phone... are dropped
 * before storage and logs. Absent list: nothing is kept.
 */
export function keepFields(root: JNode, paths: readonly string[] | undefined): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const p of paths ?? []) {
    // A path through __proto__, constructor or prototype keeps nothing (refused by the validator too; defence in depth).
    if (hasForbiddenSegment(p)) continue;
    const n = nodeAt(root, p);
    if (n === undefined) continue;
    const segs = p.split('.');
    let cur = out;
    for (let i = 0; i < segs.length - 1; i++) {
      const next = Object.hasOwn(cur, segs[i]) ? cur[segs[i]] : undefined;
      if (next === null || typeof next !== 'object') {
        const fresh: Record<string, unknown> = {};
        Object.defineProperty(cur, segs[i], { value: fresh, enumerable: true, writable: true, configurable: true });
        cur = fresh;
      } else cur = next as Record<string, unknown>;
    }
    Object.defineProperty(cur, segs[segs.length - 1], { value: nodeValue(n), enumerable: true, writable: true, configurable: true });
  }
  return markKept(out);
}
