/**
 * Types of an aggregator descriptor stored in the database (ADR-017 D8, schema
 * docs/contracts/schemas/agregateur-descripteur.schema.json). The validator (aggregator-validation.ts) has accepted the
 * shape before any of these types is used at run time: the engine reads, it does not re-validate.
 */
import type { AuthSpec, JsonPath, SuccessSpec } from '../connector.types';

/** X3. accepte: request taken; refus_sur: certain refusal, nothing debited; indisponible: certain refusal, counted by the
 * circuit breaker; inconnu: no conclusion (pending, status queried). No class ever triggers a failover (Q-PAY-18). */
export type OutcomeClass = 'accepte' | 'refus_sur' | 'indisponible' | 'inconnu';

export interface Matcher {
  equals?: string;
  prefix?: string;
  suffix?: string;
  contains?: string;
}

export interface OutcomeRule {
  match: Matcher;
  message?: Matcher;
  class: OutcomeClass;
  /** Always false (R8, Q-PAY-18): the validator refuses true. */
  failover?: false;
}

export interface OutcomeSpec {
  path: JsonPath;
  message_path?: JsonPath;
  case_insensitive?: boolean;
  /** "5xx", "4xx", "403"...: classified by HTTP code before the body. */
  http?: Record<string, OutcomeClass>;
  rules: OutcomeRule[];
  default?: OutcomeClass;
}

/** X1. Outbound signature computed on fields of the RENDERED body. */
export interface SignSpec {
  algo: 'hmac_sha256' | 'hmac_sha512';
  secret: string;
  fields: Array<JsonPath | { value: string }>;
  separator?: string;
  missing?: string;
  encoding?: 'hex' | 'base64';
  header: string;
  header_format?: string;
  timestamp?: 'unix_s' | 'unix_ms' | 'iso';
  empty?: 'as_is' | 'missing';
}

/** X5. Prior call (e.g. one-time auth code). */
export interface PreSpec {
  as: string;
  request: AggRequestSpec;
  value: JsonPath;
  ttl_s?: number;
}

export interface AggRequestSpec {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH';
  url?: string;
  format?: 'json' | 'form' | 'none';
  headers?: Record<string, string>;
  body?: unknown;
  auth?: AuthSpec;
  success?: SuccessSpec;
  timeout_ms?: number;
  sign?: SignSpec;
  pre?: PreSpec;
  outcome?: OutcomeSpec;
  result?: Record<string, unknown>;
  ussd_push?: boolean;
  min_interval_s?: number;
  amount_unit?: 'minor' | 'major';
}

export interface HmacFieldsVariant {
  name: string;
  fields: JsonPath[];
  /** Method codes covered; absent = every method. */
  methods?: string[];
}

/** X2. HMAC over a chain of fields of the received body. */
export interface HmacFieldsAuth {
  type: 'hmac_fields';
  algo: 'sha256' | 'sha512';
  secret: string;
  encoding?: 'hex' | 'base64';
  header: string;
  header_pairs?: {
    pair_separator?: string;
    kv_separator?: string;
    signature_key: string;
    timestamp_key?: string;
    timestamp_signed?: boolean;
  };
  tolerance_s?: number;
  separator?: string;
  missing?: string;
  variants: HmacFieldsVariant[];
}

export type AggInboundAuth =
  | { type: 'header'; name: string; value: string }
  | {
      type: 'hmac_sha256' | 'hmac_sha512';
      header: string;
      secret: string;
      encoding?: 'hex' | 'base64';
      prefix?: string;
      timestamp_header?: string;
      tolerance_s?: number;
      signed_payload?: string;
    }
  | HmacFieldsAuth;

export interface Limits {
  currency?: string;
  min_amount_minor?: number;
  max_amount_minor?: number;
  daily_payin_minor?: number;
  daily_payout_minor?: number;
  day_tz?: string;
}

export interface PayerFieldDecl {
  name: 'payer_name' | 'payer_email';
  normalize?: 'none' | 'ascii_alnum_space' | 'lower_trim';
  format: 'ascii_alnum_space' | 'digits' | 'phone_e164' | 'email';
  min_length?: number;
  max_length?: number;
}

/** X8. Settings of one method code of the country pack. */
export interface MethodVariant {
  vars?: Record<string, string>;
  initiate?: AggRequestSpec;
  ussd_push?: boolean;
  redirect?: boolean;
  payer_fields?: PayerFieldDecl[];
  limits?: Limits;
}

export interface AggWebhookSpec {
  payment_id?: JsonPath;
  ref?: JsonPath;
  status: JsonPath;
  status_map: Record<string, 'confirme' | 'echoue' | 'en_attente'>;
  fees_minor?: JsonPath;
  amount_minor?: JsonPath;
  currency?: JsonPath;
  ack?: unknown;
  inbound_auth?: AggInboundAuth;
  dedupe?: JsonPath[];
  amount_unit?: 'minor' | 'major';
  keep_fields?: JsonPath[];
}

export interface AggPaymentSpec {
  methods: Record<string, MethodVariant>;
  initiate: AggRequestSpec & { url: string; result: { ref: JsonPath; redirect_url?: JsonPath } };
  webhook: AggWebhookSpec;
  status?: AggRequestSpec & {
    url: string;
    result: { status: JsonPath; status_map: Record<string, 'confirme' | 'echoue' | 'en_attente'>; fees_minor?: JsonPath; amount_minor?: JsonPath; currency?: JsonPath };
  };
  refund?: AggRequestSpec & { url: string; safe_retry?: boolean };
  refund_status?: AggRequestSpec & { url: string };
  list?: AggRequestSpec & { url: string };
  probe?: AggRequestSpec & { url: string };
  balance?: AggRequestSpec & { url: string; result?: { amount_minor?: JsonPath; currency?: JsonPath; [k: string]: unknown } };
}

export interface AggregatorDescriptor {
  label?: string;
  base_url: string;
  auth?: AuthSpec;
  phone_format?: 'e164' | 'e164_no_plus' | 'national';
  national_prefix?: string;
  inbound_auth: AggInboundAuth;
  optional_headers?: string[];
  modes?: Partial<Record<'integration' | 'production', { headers?: Record<string, string>; limits?: Limits }>>;
  payment: AggPaymentSpec;
  redirect_hosts?: string[];
}

export type AggregatorMode = 'integration' | 'production';
