import { Injectable, Logger } from '@nestjs/common';
import { randomBytes, randomUUID } from 'crypto';
import { config } from '../config';
import { ConnectorHttp } from '../connectors/connector-http';
import { SmsSpec } from '../connectors/connector.types';
import { formatPhone, getPath, getString, smsSegments, Vars } from '../connectors/template';

export interface SendResult {
  status: 'envoye' | 'echoue';
  provider_ref?: string;
  error_code?: string;
  /** On failure: true when the cause is temporary (rate limit, 5xx, network) and a later send may succeed. */
  retryable?: boolean;
  /** SMS parts billed, as reported by the provider (`sms.send.result.segments`). */
  segments?: number;
  /** Cost in ISO 4217 minor units, when known. */
  cost_minor?: number;
  currency?: string;
}

/** Per-message options: `message_id` is our journal id (outbound_messages.id), sent as the provider idempotency key (m6). */
export interface SendOptions {
  message_id?: string;
}

/** SMS adapter (simulator | generic HTTP | declarative connector). */
export interface SmsProvider {
  readonly name: string;
  /** Whether message bodies may be stored in outbound_messages (simulator only). */
  readonly storesBody: boolean;
  send(to: string, text: string, opts?: SendOptions): Promise<SendResult>;
}

export interface WhatsAppProvider {
  readonly name: string;
  send(to: string, text: string, opts?: SendOptions): Promise<SendResult>;
}

/** Integer cost in minor units read from a response: a JSON integer or a string of digits, nothing else (m3). */
export function parseMinor(v: unknown): number | undefined {
  if (typeof v === 'number' && Number.isSafeInteger(v) && v >= 0) return v;
  if (typeof v === 'string' && /^\d{1,15}$/.test(v.trim())) return Number(v.trim());
  return undefined;
}

export const SMS_PROVIDER = 'SMS_PROVIDER';
export const WHATSAPP_PROVIDER = 'WHATSAPP_PROVIDER';

/** Stores messages instead of sending them; readable through GET /v1/dev/outbox. */
@Injectable()
export class SimulatorSmsProvider implements SmsProvider {
  readonly name = 'simulator';
  readonly storesBody = true;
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

/**
 * Any SMS or WhatsApp aggregator described in the providers configuration (ADR-002).
 * The request, authentication and response mapping come from the connector file, not from code.
 */
export class ConnectorMessageProvider implements SmsProvider, WhatsAppProvider {
  readonly storesBody = false;
  private readonly logger = new Logger('SmsConnector');

  constructor(
    private readonly client: ConnectorHttp,
    private readonly spec: SmsSpec,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  get name(): string {
    return this.client.name;
  }

  /**
   * Sends once, or up to `send.retry.max_attempts` times while the failure is temporary, always with the
   * same `{{message_id}}` (provider idempotency key). A failure says whether a later retry makes sense.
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
    const retry = this.spec.send.retry;
    const attempts = retry?.max_attempts ?? 1;
    let outcome = await this.attempt(vars, seg.segments);
    // A timeout is not retried at once: it already took timeout_ms, and the caller's run is time-bound.
    for (let n = 2; n <= attempts && outcome.retryable && outcome.error_code !== 'timeout'; n++) {
      await this.sleep(Math.min(retry?.cap_ms ?? 4000, (retry?.base_ms ?? 1000) * 2 ** (n - 2)));
      outcome = await this.attempt(vars, seg.segments);
    }
    return outcome;
  }

  private async attempt(vars: Vars, localSegments: number): Promise<SendResult> {
    const result = this.spec.send.result;
    try {
      const res = await this.client.call(this.spec.send, vars);
      if (!res.ok) {
        const code = getString(res.body, result?.error_code);
        const temporary = TEMPORARY_HTTP.has(res.http_status) || res.http_status >= 500;
        return {
          status: 'echoue',
          error_code: `http_${res.http_status}${code && PROVIDER_CODE.test(code) ? `:${code}` : ''}`,
          // A business refusal in a 2xx answer is definitive.
          retryable: temporary,
        };
      }
      const billed = getPath(res.body, result?.segments);
      const segments = Number.isSafeInteger(billed) && (billed as number) > 0 ? (billed as number) : undefined;
      const read = parseMinor(getPath(res.body, result?.cost_minor));
      const readCurrency = getString(res.body, result?.currency);
      const currency = readCurrency && /^[A-Z]{3}$/.test(readCurrency) ? readCurrency : this.spec.cost?.currency;
      // The per-segment fallback uses the parts billed by the provider when it reports them.
      const cost = read ?? (this.spec.cost ? this.spec.cost.per_segment_minor * (segments ?? localSegments) : undefined);
      // A cost is recorded only with its currency (amount + currency rule, m3).
      return {
        status: 'envoye',
        provider_ref: getString(res.body, result?.ref),
        ...(segments !== undefined ? { segments } : {}),
        ...(cost !== undefined && currency ? { cost_minor: cost, currency } : {}),
      };
    } catch (e) {
      this.logger.warn(`${this.name}: envoi impossible (${(e as Error).message})`);
      return { status: 'echoue', error_code: (e as Error).name === 'TimeoutError' ? 'timeout' : 'network', retryable: true };
    }
  }
}

/** HTTP codes of a temporary refusal (besides 5xx): timeout, too early, rate limit. */
const TEMPORARY_HTTP = new Set([408, 425, 429]);
/** A provider error code is kept only when it is a short identifier (no free text from the network in the journal). */
const PROVIDER_CODE = /^[A-Za-z0-9_.-]{1,64}$/;
