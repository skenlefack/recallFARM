import { Injectable, Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { isProductionEnv } from '../common/env';
import { maskEmail } from '../common/text';
import { config } from '../config';
import { NamedSecret } from '../connectors/capture-redact';
import { ConnectorHttp } from '../connectors/connector-http';
import { EmailSpec, SmsSpec } from '../connectors/connector.types';
import { attemptMs, DEFAULT_RETRY_CAP_MS, retryDelay, SEND_BUDGET_MS } from '../connectors/send-policy';
import { providerCode, providerReason } from '../connectors/provider-reason';
import { emailStream } from '../connectors/email-stream';
import { envRefs, formatPhone, getPath, getString, smsSegments, TemplateError, Vars } from '../connectors/template';

export interface SendResult {
  /**
   * "inconnu": the provider answered a code declared in `unknown_http` (the message may have left). "rebondi" (e-mail only): a
   * definitive refusal listed in `email.bounce_codes` (dead or deactivated address).
   */
  status: 'envoye' | 'echoue' | 'inconnu' | 'rebondi';
  provider_ref?: string;
  error_code?: string;
  /**
   * Refusal or unknown outcome: the provider's reason read at `sms.send.result.error_message_paths`, masked (connector
   * secrets, numbers, message text), one line, at most 200 characters. Logged with the message id, never stored.
   */
  error_message?: string;
  /** On failure: true when the cause is temporary (rate limit, 5xx, network) and a later send may succeed. */
  retryable?: boolean;
  /** Sent but accepted "pending" (HTTP 202): the provider is still verifying it; a final failure is not reported to us. */
  pending?: boolean;
  /** SMS parts billed, as reported by the provider (`sms.send.result.segments`). */
  segments?: number;
  /** Cost in ISO 4217 minor units, when known. */
  cost_minor?: number;
  currency?: string;
}

/**
 * Per-message options: `message_id` is our journal id (outbound_messages.id), sent as the provider idempotency key (m6).
 * `deadline` (epoch ms): no retry nor new attempt that could end after it (the caller's lock expires).
 * `throttled`: connectors that answered 429/5xx earlier in the same run; they get no immediate retry (circuit breaker).
 */
export interface SendOptions {
  message_id?: string;
  deadline?: number;
  throttled?: Set<string>;
}

/** SMS adapter (simulator | generic HTTP | declarative connector). */
export interface SmsProvider {
  readonly name: string;
  /** Whether message bodies may be stored in outbound_messages (simulator only). */
  readonly storesBody: boolean;
  /** Longest first attempt in ms (request timeout); a caller with a deadline starts no send it cannot finish. */
  readonly attemptMs?: number;
  send(to: string, text: string, opts?: SendOptions): Promise<SendResult>;
}

export interface WhatsAppProvider {
  readonly name: string;
  readonly attemptMs?: number;
  send(to: string, text: string, opts?: SendOptions): Promise<SendResult>;
}

/** One e-mail to send: plain text only (codes, notices), never HTML built from user data. */
export interface EmailMessage {
  to: string;
  subject: string;
  text: string;
  /** Template code of the message (journal `template_code`): chooses the provider stream (`email.streams`, IN-EM-01). */
  template_code?: string;
}

/** E-mail adapter (simulator | declarative connector, ADR-002). The code knows "email", never a provider. */
export interface EmailProvider {
  readonly name: string;
  /** Whether message bodies may be stored in outbound_messages (simulator only). */
  readonly storesBody: boolean;
  readonly attemptMs?: number;
  send(message: EmailMessage, opts?: SendOptions): Promise<SendResult>;
}

/** Integer cost in minor units read from a response: a JSON integer or a string of digits, nothing else (m3). */
export function parseMinor(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === 'string' && /^\d{1,15}$/.test(v.trim())) return Number(v.trim());
  return undefined;
}

export const SMS_PROVIDER = 'SMS_PROVIDER';
export const WHATSAPP_PROVIDER = 'WHATSAPP_PROVIDER';
export const EMAIL_PROVIDER = 'EMAIL_PROVIDER';

/** Stores messages instead of sending them; readable through GET /v1/dev/outbox. */
@Injectable()
export class SimulatorSmsProvider implements SmsProvider {
  readonly name = 'simulator';
  /** Bodies kept for the dev outbox only: never in production (a code would sit in the database). */
  readonly storesBody = !isProductionEnv();
  private readonly logger = new Logger('SmsSimulator');

  async send(to: string, text: string): Promise<SendResult> {
    this.logger.debug(`SMS → ${to}: ${text}`);
    const cfg = config();
    const ref = `SIMSMS-${randomBytes(4).toString('hex')}`;
    // No currency in code (m4): without SMS_SIM_CURRENCY, the simulated cost is not recorded.
    if (!cfg.smsSimCurrency) return { status: 'envoye', provider_ref: ref };
    return { status: 'envoye', provider_ref: ref, cost_minor: cfg.smsSimCostMinor * smsSegments(text).segments, currency: cfg.smsSimCurrency };
  }
}

/** Generic HTTP aggregator: POST SMS_HTTP_URL {from, to, text} with a bearer token. */
@Injectable()
export class HttpSmsProvider implements SmsProvider {
  readonly name = 'http';
  readonly storesBody = false;
  readonly attemptMs = 10_000;
  private readonly logger = new Logger('SmsHttp');

  async send(to: string, text: string): Promise<SendResult> {
    const cfg = config();
    if (!cfg.smsHttpUrl) return { status: 'echoue', error_code: 'not_configured' };
    try {
      const res = await fetch(cfg.smsHttpUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...(cfg.smsHttpToken ? { authorization: `Bearer ${cfg.smsHttpToken}` } : {}) },
        body: JSON.stringify({ from: cfg.smsSenderId, to, text }),
        signal: AbortSignal.timeout(10_000),
      });
      if (!res.ok) return { status: 'echoue', error_code: `http_${res.status}` };
      const body = (await res.json().catch(() => ({}))) as { id?: string; message_id?: string };
      return { status: 'envoye', provider_ref: body.id ?? body.message_id };
    } catch (e) {
      this.logger.warn(`SMS send failed: ${(e as Error).message}`);
      return { status: 'echoue', error_code: 'network' };
    }
  }
}

@Injectable()
export class SimulatorWhatsAppProvider implements WhatsAppProvider {
  readonly name = 'simulator';
  async send(): Promise<SendResult> {
    return { status: 'envoye', provider_ref: `SIMWA-${randomBytes(4).toString('hex')}` };
  }
}

/** Logs e-mails instead of sending them (address masked; the body only at debug level, as the SMS simulator). */
@Injectable()
export class SimulatorEmailProvider implements EmailProvider {
  readonly name = 'simulator';
  /** Bodies kept for the dev outbox only: never in production (a code would sit in the database). */
  readonly storesBody = !isProductionEnv();
  private readonly logger = new Logger('EmailSimulator');

  async send(message: EmailMessage): Promise<SendResult> {
    this.logger.debug(`e-mail -> ${maskEmail(message.to)} : ${message.subject}`);
    return { status: 'envoye', provider_ref: `SIMMAIL-${randomBytes(4).toString('hex')}` };
  }
}

/**
 * Any SMS or WhatsApp aggregator described in the providers configuration (ADR-002).
 * The request, authentication and response mapping come from the connector file, not from code.
 */
export class ConnectorMessageProvider implements SmsProvider, WhatsAppProvider {
  readonly storesBody = false;
  private readonly logger: Logger;

  constructor(
    private readonly client: ConnectorHttp,
    private readonly spec: SmsSpec,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
    private readonly now: () => number = Date.now,
    logContext = 'SmsConnector',
  ) {
    this.logger = new Logger(logContext);
  }

  get name(): string {
    return this.client.name;
  }

  get attemptMs(): number {
    return attemptMs(this.spec.send, this.client.spec.auth);
  }

  /**
   * Sends once, or up to `send.retry.max_attempts` times while the failure is temporary, always with the
   * same `{{message_id}}` (provider idempotency key). Retries stop at the end of the send budget (30 s),
   * at `opts.deadline`, and for a connector already throttled in this run. A failure says whether a
   * later send makes sense.
   */
  async send(to: string, text: string, opts: SendOptions = {}): Promise<SendResult> {
    const seg = smsSegments(text);
    const c = this.client.spec;
    const vars = {
      to: formatPhone(to, c.phone_format, c.national_prefix),
      to_e164: to,
      text,
      sender: this.spec.sender_id ?? config().smsSenderId,
      segments: seg.segments,
      encoding: seg.encoding,
      message_id: opts.message_id ?? randomUUID(),
    };
    return this.sendVars(vars, seg.segments, opts);
  }

  /**
   * The send loop on already built template variables (`vars.message_id` and `vars.text` required): used by the SMS and
   * WhatsApp send above and by the e-mail channel (ConnectorEmailProvider), with the same retries, guards and reason reading.
   */
  async sendVars(vars: Vars & { message_id: string; text: string }, localSegments: number, opts: SendOptions = {}): Promise<SendResult> {
    const send = this.spec.send;
    const end = Math.min(this.now() + SEND_BUDGET_MS, opts.deadline ?? Infinity);
    // Guard: the caller should not start a send it cannot finish; nothing is sent then.
    if (this.now() + this.attemptMs > end) return { status: 'echoue', error_code: 'deadline', retryable: true };
    const attempts = opts.throttled?.has(this.name) ? 1 : (send.retry?.max_attempts ?? 1);
    let outcome = await this.attempt(vars, localSegments, end);
    let throttled = !!outcome.result.retryable;
    for (let n = 2; n <= attempts && outcome.result.retryable; n++) {
      // A timeout already took timeout_ms: no immediate retry.
      if (outcome.result.error_code === 'timeout') break;
      const asked = outcome.retryAfterMs !== undefined ? Math.min(outcome.retryAfterMs, send.retry?.cap_ms ?? DEFAULT_RETRY_CAP_MS) : 0;
      const pause = Math.max(retryDelay(send, n), asked);
      if (this.now() + pause + this.attemptMs > end) break;
      await this.sleep(pause);
      outcome = await this.attempt(vars, localSegments, end);
      throttled ||= !!outcome.result.retryable;
    }
    // Circuit breaker for the rest of the run: after a 429/5xx/network failure, no more immediate retries.
    if (throttled) opts.throttled?.add(this.name);
    const r = outcome.result;
    // Final answer of the provider that is not a success: one line with our message id, the code and the masked reason.
    if (r.status !== 'envoye' && r.error_code?.startsWith('http_'))
      this.logger.warn(`${this.name}: message ${vars.message_id} refuse (${r.error_code})${r.error_message ? ` motif=${JSON.stringify(r.error_message)}` : ''}`);
    return r;
  }

  /** Values of the `${env:}` references of the connector (key, token...), masked in any reason read from an answer. */
  private secrets(): NamedSecret[] {
    return [...envRefs(this.client.spec)].map((name) => ({ name: 'secret', value: process.env[name] ?? '' })).filter((s) => s.value.length >= 4);
  }

  private async attempt(vars: Vars, localSegments: number, end: number): Promise<{ result: SendResult; retryAfterMs?: number }> {
    const send = this.spec.send;
    const result = send.result;
    try {
      const res = await this.client.call(send, vars, end);
      if (!res.ok) {
        // The first declared path holding a short identifier completes the HTTP code (`http_200:FAILED` for a 2xx refusal).
        const code = providerCode(res.body, result?.error_code);
        const error_code = `http_${res.http_status}${code ? `:${code}` : ''}`;
        // Free-text reason only through declared paths, masked; returned and logged, never stored in the journal.
        const reason = providerReason(res.body, result?.error_message_paths, { text: String(vars.text ?? ''), secrets: this.secrets() });
        const why = reason ? { error_message: reason } : {};
        // e.g. 409 "idempotency key already used": the message may have left; never retried, never a refusal.
        if (send.unknown_http?.includes(res.http_status)) return { result: { status: 'inconnu', error_code, ...why, retryable: false } };
        const temporary = TEMPORARY_HTTP.has(res.http_status) || res.http_status >= 500;
        // A business refusal in a 2xx answer is definitive.
        return { result: { status: 'echoue', error_code, ...why, retryable: temporary }, retryAfterMs: res.retry_after_ms };
      }
      const billed = getPath(res.body, result?.segments);
      // A provider count far above ours is ignored (it would distort cost and metrics).
      const plausible = Number.isSafeInteger(billed) && (billed as number) > 0 && (billed as number) <= Math.max(10, 2 * localSegments);
      const segments = plausible ? (billed as number) : undefined;
      const read = parseMinor(getPath(res.body, result?.cost_minor));
      const readCurrency = getString(res.body, result?.currency);
      const currency = readCurrency && /^[A-Z]{3}$/.test(readCurrency) ? readCurrency : this.spec.cost?.currency;
      // The per-segment fallback uses the parts billed by the provider when it reports them.
      const cost = read ?? (this.spec.cost ? this.spec.cost.per_segment_minor * (segments ?? localSegments) : undefined);
      // A cost is recorded only with its currency (amount + currency rule, m3).
      return {
        result: {
          status: 'envoye',
          provider_ref: getString(res.body, result?.ref),
          // 202: accepted while the provider verifies it; its final outcome is not pushed to us.
          ...(res.http_status === 202 ? { pending: true } : {}),
          ...(segments !== undefined ? { segments } : {}),
          ...(cost !== undefined && currency ? { cost_minor: cost, currency } : {}),
        },
      };
    } catch (e) {
      // Descriptor problem (unknown variable, missing environment variable): nothing was sent, a retry cannot help.
      if (e instanceof TemplateError) {
        this.logger.error(`${this.name}: gabarit d'envoi invalide (${e.message})`);
        return { result: { status: 'echoue', error_code: 'template', retryable: false } };
      }
      this.logger.warn(`${this.name}: envoi impossible (${(e as Error).message})`);
      return { result: { status: 'echoue', error_code: (e as Error).name === 'TimeoutError' ? 'timeout' : 'network', retryable: true } };
    }
  }
}

/**
 * E-mail through the connector routed for "email" (ADR-002): {{to}} is the address, {{subject}}, {{text}}, {{from}}
 * (connector `email.from`, else EMAIL_FROM) and {{message_id}} (our journal id). Same send loop as the SMS.
 */
export class ConnectorEmailProvider implements EmailProvider {
  readonly storesBody = false;
  private readonly core: ConnectorMessageProvider;
  private readonly logger = new Logger('EmailConnector');

  constructor(
    client: ConnectorHttp,
    private readonly spec: EmailSpec,
    private readonly from: string,
    sleep?: (ms: number) => Promise<void>,
    now?: () => number,
  ) {
    this.core = new ConnectorMessageProvider(client, { send: spec.send }, sleep, now, 'EmailConnector');
  }

  get name(): string {
    return this.core.name;
  }

  get attemptMs(): number {
    return this.core.attemptMs;
  }

  /**
   * {{stream}}: the stream of the template code (`email.streams`, e.g. reminders apart from authentication e-mails). A stream variable
   * unset at send time sends nothing: failed "template", not retryable, as any other template error.
   */
  async send(message: EmailMessage, opts: SendOptions = {}): Promise<SendResult> {
    let stream: string | undefined;
    try {
      stream = emailStream(this.spec, message.template_code);
    } catch (e) {
      if (!(e instanceof TemplateError)) throw e;
      this.logger.error(`${this.name}: gabarit d'envoi invalide (${e.message})`);
      return { status: 'echoue', error_code: 'template', retryable: false };
    }
    const vars = { to: message.to, subject: message.subject, text: message.text, from: this.from, message_id: opts.message_id ?? randomUUID(), stream };
    const res = await this.core.sendVars(vars, 1, opts);
    // A definitive refusal saying the address is dead (Q-D14-IN-02): a bounce, never retried, never a temporary failure.
    if (res.status === 'echoue' && !res.retryable && res.error_code && this.spec.bounce_codes?.includes(res.error_code)) return { ...res, status: 'rebondi' };
    return res;
  }
}

/** HTTP codes of a temporary refusal (besides 5xx): timeout, too early, rate limit. */
const TEMPORARY_HTTP = new Set([408, 425, 429]);
