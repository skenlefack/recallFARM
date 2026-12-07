/**
 * Reading the cause of a refused send in a provider answer, through paths declared by the connector
 * (`sms.send.result.error_code`, `sms.send.result.error_message_paths`): the code knows no provider.
 * The free-text reason goes to the logs only after masking (secrets of the connector, message text, e-mail addresses,
 * recipient number and any other run of 6 digits or more), on one line, at most REASON_MAX characters.
 */
import { maskEmail } from '../common/text';
import { NamedSecret, redactor } from './capture-redact';
import type { JsonPath } from './connector.types';
import { getPath } from './template';

/** Longest reason kept, in characters (code points). */
export const REASON_MAX = 200;
/** A provider error code is kept only when it is a short identifier (no free text from the network in the journal). */
export const PROVIDER_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
/** Texts shorter than this are not masked: they would erase ordinary words of the reason. */
const TEXT_MASK_MIN = 8;
/** A phone number in any common writing ("+237 6 90 00 00 01", "00237-690...", "690000001"): 6 digits or more. */
const DIGIT_RUN = /\+?\d(?:[\s.-]?\d){5,}/g;
/** An e-mail address in a reason ("Found inactive addresses: x@y.com", even without a dot: "x@y"): masked like the logs (s***@g***.com). */
const EMAIL_IN_TEXT = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*/g;
/** Control characters (C0, DEL, C1) and the Unicode line/paragraph separators: removed (log injection). */
const isControl = (cp: number): boolean => cp <= 0x1f || (cp >= 0x7f && cp <= 0x9f) || cp === 0x2028 || cp === 0x2029;
const stripControl = (s: string): string => [...s].map((ch) => (isControl(ch.codePointAt(0) as number) ? ' ' : ch)).join('');

const asList = (paths: JsonPath | JsonPath[] | undefined): JsonPath[] => (paths === undefined ? [] : Array.isArray(paths) ? paths : [paths]);

/** First declared path whose value is a short identifier (string or number), or undefined. */
export function providerCode(body: unknown, paths: JsonPath | JsonPath[] | undefined): string | undefined {
  for (const path of asList(paths)) {
    const v = getPath(body, path);
    if (typeof v !== 'string' && typeof v !== 'number') continue;
    const s = String(v);
    if (PROVIDER_CODE.test(s)) return s;
  }
  return undefined;
}

export interface ReasonContext {
  /** Message text; masked when it is long enough to be recognised. */
  text?: string;
  /** Values never to be shown (resolved `${env:}` references of the connector). */
  secrets?: NamedSecret[];
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** First non-empty text value of the declared paths, masked, on one line, at most REASON_MAX characters. */
export function providerReason(body: unknown, paths: JsonPath[] | undefined, ctx: ReasonContext = {}): string | undefined {
  let raw: string | undefined;
  for (const path of paths ?? []) {
    const v = getPath(body, path);
    if (typeof v === 'string' && v.trim()) {
      raw = v;
      break;
    }
  }
  if (raw === undefined) return undefined;
  // Masking happens on the whole value, before the cut: no partial secret can remain at the end.
  let s = redactor(ctx.secrets ?? [])(raw);
  const text = ctx.text?.trim();
  if (text && text.length >= TEXT_MASK_MIN) s = s.replace(new RegExp(escapeRegExp(text), 'gi'), '<texte>');
  s = s.replace(EMAIL_IN_TEXT, (m) => maskEmail(m)).replace(DIGIT_RUN, '<numero>');
  s = stripControl(s).replace(/\s+/g, ' ').trim();
  if (!s) return undefined;
  const chars = [...s];
  return chars.length <= REASON_MAX ? s : `${chars.slice(0, REASON_MAX - 1).join('')}…`;
}
