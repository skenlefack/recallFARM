/**
 * Declarative description of an external aggregator (SMS, WhatsApp, USSD, mobile money).
 * A connector file holds no secret: secrets are referenced as `${env:NAME}` and read at run time.
 * See docs/adr/ADR-002-connecteurs-parametrables.md and infra/providers/README.md.
 */

import type { OutcomeSpec } from './aggregator/descriptor.types';

/** Dot path into a JSON document, e.g. "data.messages.0.id". */
export type JsonPath = string;

export type AuthSpec =
  | { type: 'none' }
  | { type: 'bearer'; token: string }
  | { type: 'basic'; username: string; password: string }
  | { type: 'header'; name: string; value: string }
  | { type: 'query'; name: string; value: string }
  | {
      type: 'oauth2_client_credentials';
      token_url: string;
      client_id: string;
      client_secret: string;
      scope?: string;
      /** "basic" (client id/secret in Authorization) or "body" (in the form). Default "basic". */
      client_auth?: 'basic' | 'body';
      /** Extra form fields for the token request. */
      extra?: Record<string, string>;
      /** Path of the token in the response (default "access_token"). */
      token_path?: JsonPath;
      /** Path of the lifetime in seconds (default "expires_in"). */
      expires_path?: JsonPath;
      /** Timeout of the token request in ms (1000 to 30000, default 15000); counted in the send budget. */
      token_timeout_ms?: number;
    };

export interface SuccessSpec {
  /** Accepted HTTP status codes (default: any 2xx). */
  http?: number[];
  /** Optional business check: value at `path` must be one of `equals`. */
  path?: JsonPath;
  equals?: Array<string | number | boolean>;
}

export interface RequestSpec {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  /** Absolute URL or path appended to the connector base_url. Templated. */
  url: string;
  /** "json" (default), "form" (application/x-www-form-urlencoded) or "none". */
  format?: 'json' | 'form' | 'none';
  headers?: Record<string, string>;
  /** Templated body. A string equal to a single "{{var}}" keeps the variable's type. */
  body?: unknown;
  /** Overrides the connector-level auth for this call. */
  auth?: AuthSpec;
  success?: SuccessSpec;
  timeout_ms?: number;
}

/**
 * Immediate retry of a send that failed for a temporary reason (HTTP 408, 425, 429, 5xx, network error).
 * Every attempt carries the same `{{message_id}}`, which the request must really send (URL, header or
 * emitted body, checked at start-up). A retry does not send the message twice **provided the provider
 * de-duplicates on that field: the operator must check it in the provider documentation**. Definitive
 * refusals (other 4xx, business check failed) and timeouts are not retried at once. Delay before attempt
 * n+1: min(cap_ms, base_ms * 2^(n-1)), or the provider `Retry-After` bounded by cap_ms. Start-up refuses a
 * send whose worst case (attempts x timeout_ms + pauses) exceeds 30 s; at run time, retries also stop
 * at the caller's deadline and after a 429/5xx of the same connector earlier in the same run.
 */
export interface SmsRetrySpec {
  /** Total attempts, first one included (1 to 5). */
  max_attempts: number;
  /** First delay in ms (100 to 10000, default 1000). */
  base_ms?: number;
  /** Longest delay in ms (base_ms to 30000, default 4000). */
  cap_ms?: number;
}

export interface SmsSendSpec extends RequestSpec {
  /**
   * Paths read in the response. A cost is kept only with a currency (`currency` path, or `cost.currency`).
   * `segments`: number of SMS parts billed by the provider. `error_code`: provider error code of a refusal (or of an
   * unknown outcome), kept after the HTTP code (`http_400:INVALID_PHONE_NUMBER`, `http_200:FAILED` for a 2xx whose
   * `success` check failed); a list of paths is read in order, the first short identifier wins.
   * `error_message_paths`: paths of the provider's free-text reason, read in order on a refusal; the first text found
   * is masked (secrets, number, text), cut to 200 characters, returned as `error_message` and logged, never stored.
   */
  result?: {
    ref?: JsonPath;
    cost_minor?: JsonPath;
    currency?: JsonPath;
    segments?: JsonPath;
    error_code?: JsonPath | JsonPath[];
    error_message_paths?: JsonPath[];
  };
  retry?: SmsRetrySpec;
  /**
   * HTTP codes whose outcome is unknown: the message may have left (e.g. 409 "idempotency key already
   * used"). Journaled "inconnu", never retried, never counted as a refusal. A 202 is journaled as sent and
   * marked pending (accepted, outcome being verified by the provider).
   */
  unknown_http?: number[];
}

export interface CostSpec {
  /** Fallback cost per SMS segment when the response gives none. */
  per_segment_minor: number;
  /** ISO 4217 code. */
  currency: string;
}

/**
 * Shared-secret or signature check on calls the aggregator makes to us. `previous_value` (header and query only): a second accepted
 * value during a rotation of the secret (new one in `value`, old one here), compared in constant time; removed once the provider uses
 * the new value. In production every secret (value, previous_value, HMAC key) needs 32 characters at least (start-up check).
 */
export type InboundAuthSpec =
  | { type: 'none' }
  | { type: 'header'; name: string; value: string; previous_value?: string }
  | { type: 'query'; name: string; value: string; previous_value?: string }
  | {
      type: 'hmac_sha256' | 'hmac_sha512';
      header: string;
      secret: string;
      encoding?: 'hex' | 'base64';
      /** Prefix stripped from the header value, e.g. "sha256=". */
      prefix?: string;
      /**
       * Anti-replay (recommended): header carrying the signing time (Unix seconds or milliseconds, or ISO 8601).
       * Calls older or newer than `tolerance_s` are refused, and a signature is accepted only once within the window.
       */
      timestamp_header?: string;
      /** Accepted clock difference in seconds (default 300). */
      tolerance_s?: number;
      /** What is signed: "{{body}}" (default) or e.g. "{{timestamp}}.{{body}}". Must contain {{body}} exactly once. */
      signed_payload?: string;
    };

export interface SmsSpec {
  send: SmsSendSpec;
  /** Sender id or short code sent as {{sender}}. */
  sender_id?: string;
  cost?: CostSpec;
  /** Mapping of an inbound SMS (POST, or GET with query parameters, to /v1/connectors/:name/sms). */
  inbound?: { from: JsonPath; text: JsonPath };
  /** Mapping of a delivery report (POST or GET /v1/connectors/:name/dlr; WhatsApp: ?channel=whatsapp). */
  dlr?: DlrSpec<PhoneDeliveryStatus>;
}

/** Statuses a delivery report may write on a journaled SMS or WhatsApp message. */
export type PhoneDeliveryStatus = 'delivre' | 'echoue' | 'envoye';
/**
 * Statuses a delivery report may write on a journaled e-mail: `rebondi` is a definitive bounce (dead or refused address, complaint),
 * final; the address is no longer usable for 30 days (docs/contracts/rappels-email.spec.json `contact.usable_email`).
 */
export type EmailDeliveryStatus = PhoneDeliveryStatus | 'rebondi';

/**
 * Mapping of a delivery report (ADR-002). `ref`: provider reference (or our message id) of the message. `status`: one path, or a list
 * read in order where the first non-empty value wins (e.g. a bounce type, else the event type). Unlisted values are acknowledged and
 * ignored. `error`: path of a short code kept on the row of a failure or a bounce.
 */
export interface DlrSpec<S extends string = EmailDeliveryStatus> {
  ref: JsonPath;
  status: JsonPath | JsonPath[];
  status_map: Record<string, S>;
  error?: JsonPath;
}

/**
 * Message stream chosen by template code (e.g. a provider stream for reminders apart from authentication e-mails), sent as
 * {{stream}}. Values are stream names or `${env:NAME}`; a template code not listed takes `default`. Template codes are generic message
 * codes (`rappel_email`, `otp_email`), never a country.
 */
export interface EmailStreamsSpec {
  default: string;
  by_template?: Record<string, string>;
}

/**
 * E-mail channel of a connector (ADR-002): same request model, retry policy and refusal reading as `sms.send`
 * (`result.ref`, `result.error_code`, `result.error_message_paths`, `retry`, `unknown_http`); `segments`, `cost_minor`
 * and `currency` are refused (no per-part billing for an e-mail). Template variables: {{to}} (address), {{subject}},
 * {{text}} (all three required in what is sent), {{from}}, {{message_id}} and {{stream}} (`streams`); `retry` needs `idempotent: true`. The code
 * knows only "email", never a provider.
 */
export interface EmailSpec {
  send: SmsSendSpec;
  /** Sender address sent as {{from}}; default: EMAIL_FROM. */
  from?: string;
  /**
   * true only when the provider documents de-duplication on the field carrying {{message_id}}: required for `send.retry`
   * (an e-mail retried without it can arrive twice). Postmark documents none: no retry.
   */
  idempotent?: boolean;
  /**
   * Refusal codes at send time (as journaled: `http_<status>` or `http_<status>:<provider code>`) meaning the address is dead or
   * deactivated at the provider: the message is journaled `rebondi` (not `echoue`), so the address stops being usable for 30 days
   * (Q-D14-IN-02; Postmark: `http_422:406` inactive recipient).
   */
  bounce_codes?: string[];
  /** Stream of each message, by template code ({{stream}}); see EmailStreamsSpec. */
  streams?: EmailStreamsSpec;
  /** Mapping of a delivery report (POST /v1/connectors/:name/dlr?channel=email); `rebondi` allowed. */
  dlr?: DlrSpec<EmailDeliveryStatus>;
}

/** Scalar value written for {{continue}} in a USSD response (e.g. true/false, "CON"/"END", "FC"/"FB"). */
export type UssdFlag = string | number | boolean;

export interface UssdSpec {
  /** Mapping of an inbound USSD hop (POST to /v1/connectors/:name/ussd). */
  inbound: {
    session_id: JsonPath;
    phone: JsonPath;
    text: JsonPath;
    /**
     * "cumulative" (default): the aggregator sends every input of the session, e.g. "1*2*4821".
     * "last": only the input of the last screen; the session state is kept on our side.
     */
    text_mode?: 'cumulative' | 'last';
    /** Separator of the cumulative input (default "*"). */
    separator?: string;
  };
  /** Maximum characters of one screen (default 160). Longer screens are paged with "0. Suite". */
  max_chars?: number;
  /** Lifetime of a session on our side, in seconds (default 180). */
  session_ttl_s?: number;
  /** Key and label of the "next page" choice (default "0" and "Suite"). */
  more?: { key?: string; label?: string };
  /**
   * "text": plain text, `continue_prefix` / `end_prefix` before the message (default "CON " / "END ").
   * "json": templated body with {{message}}, {{continue}} and {{session_id}}; {{continue}} is
   * `continue_values.continue` or `continue_values.end` (default true / false).
   * `headers` (templated, same variables) are added to the response, e.g. {"Freeflow": "{{continue}}"}.
   */
  response:
    | { type: 'text'; continue_prefix?: string; end_prefix?: string; headers?: Record<string, string>; continue_values?: { continue: UssdFlag; end: UssdFlag } }
    | { type: 'json'; body: unknown; headers?: Record<string, string>; continue_values?: { continue: UssdFlag; end: UssdFlag } };
}

export type PaymentStatusMap = Record<string, 'confirme' | 'echoue' | 'en_attente'>;
export type RefundStatusMap = Record<string, 'rembourse' | 'echoue' | 'en_attente'>;

export interface PaymentSpec {
  initiate: RequestSpec & {
    result: { ref: JsonPath; redirect_url?: JsonPath };
    /** True when the operator pushes a USSD prompt to the payer's phone (default true). */
    ussd_push?: boolean;
    /**
     * X3 (ADR-017, N3): classes of the answer (accepte, refus_sur, indisponible, inconnu). Recommended whenever the
     * aggregator answers HTTP 200 with a business status: without it, a 2xx that fails `success` is never read as a
     * refusal (unknown outcome, the payment stays pending), and only a 4xx is a refusal.
     */
    outcome?: OutcomeSpec;
  };
  /** Mapping of the asynchronous result (POST to /v1/connectors/:name/payment). */
  webhook: {
    /** Our payment id echoed back by the aggregator (we send it as {{reference}}). */
    payment_id?: JsonPath;
    /** Aggregator transaction reference (as returned by initiate). */
    ref?: JsonPath;
    status: JsonPath;
    /** Aggregator status → our status. Unlisted or "en_attente" statuses are acknowledged and ignored. */
    status_map: Record<string, 'confirme' | 'echoue' | 'en_attente'>;
    fees_minor?: JsonPath;
    /** When given, a confirmation is refused if the amount (minor units) or currency differ from the request. */
    amount_minor?: JsonPath;
    currency?: JsonPath;
    /** Body returned to the aggregator (default {"received": true}). */
    ack?: unknown;
  };
  /**
   * Optional status query (variables: payment_id, reference, provider_ref, method). Used for payments
   * left pending and for the daily reconciliation when `list` is absent. Prefer our reference
   * (`{{reference}}`): a payment whose initiation timed out has no `provider_ref`, and a query that
   * needs it is not sent (the payment stays "non interrogeable").
   */
  status?: RequestSpec & {
    result: { status: JsonPath; status_map: PaymentStatusMap; fees_minor?: JsonPath; amount_minor?: JsonPath; currency?: JsonPath };
  };
  /**
   * Optional refund of a confirmed payment (variables: payment_id, reference, provider_ref, refund_id,
   * amount_minor, amount, currency, phone, phone_e164, method, reason). `{{refund_id}}` is required in
   * the request: it is stable for a payment, so a retried refund carries the same idempotency key.
   * Outcome: `status_map` on the body, then `http_map` on the HTTP code (e.g. {"409": "rembourse"} for
   * "already refunded", {"202": "en_attente"}). Otherwise a 2xx is "en_attente" and any other code is
   * unknown: never read as a success or a refusal by default.
   */
  refund?: RequestSpec & {
    result?: { ref?: JsonPath; status?: JsonPath; status_map?: RefundStatusMap; http_map?: RefundStatusMap };
  };
  /**
   * Optional status query of a refund (variables of `refund` plus refund_ref). Without it, a refund
   * whose outcome is unknown is shown "a_verifier" to the administration.
   */
  refund_status?: RequestSpec & { result: { status: JsonPath; status_map: RefundStatusMap } };
  /**
   * Optional list of the aggregator transactions of one day, for the daily reconciliation
   * (variables: date "YYYY-MM-DD", from and to in UTC ISO 8601). One page is read.
   */
  list?: RequestSpec & {
    result: {
      items: JsonPath;
      payment_id?: JsonPath;
      ref?: JsonPath;
      status: JsonPath;
      status_map: PaymentStatusMap;
      amount_minor?: JsonPath;
      currency?: JsonPath;
    };
  };
}

export interface ConnectorSpec {
  label?: string;
  base_url?: string;
  auth?: AuthSpec;
  /** How phone numbers are written in requests: "+237..." (default), "237..." or national digits. */
  phone_format?: 'e164' | 'e164_no_plus' | 'national';
  /** Country calling code stripped by "national", e.g. "237". */
  national_prefix?: string;
  /** Check applied to every inbound call (SMS, DLR, USSD, payment webhook). */
  inbound_auth?: InboundAuthSpec;
  sms?: SmsSpec;
  whatsapp?: SmsSpec;
  email?: EmailSpec;
  ussd?: UssdSpec;
  payment?: PaymentSpec;
}

export interface ProvidersConfig {
  connectors: Record<string, ConnectorSpec>;
  /** Which connector serves which channel; payment is routed by method code (pack pays.*). */
  routing?: {
    sms?: string;
    whatsapp?: string;
    email?: string;
    ussd?: string;
    payment?: Record<string, string>;
  };
}
