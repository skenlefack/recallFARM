/**
 * Payment callback of an aggregator stored in the database (ADR-017 D5, D6, D8 X2, N13).
 *
 * 1. The raw body is read ONCE by the strict analyzer: a duplicate key (after decoding escapes), a syntax error or an
 *    invalid UTF-8 body is refused (401) before anything is read.
 * 2. The signature is checked by the active version, then by the retired versions still referenced by open payments
 *    (in the order given). `hmac_fields`: every variant, constant time; `header`: shared secret, constant time. A version that
 *    is NOT the active one is accepted only for the payment it launched (`payments.connector_version`, m-9): the key of an
 *    approved or retired version never confirms a payment of another version.
 * 3. Status, payment id, reference, amount and dedupe key are read on the analyzer's output only.
 * 4. The matched variant must cover the method of the payment (read by the caller): otherwise ignored and logged.
 * 5. Only `keep_fields` are kept for storage and logs (name, email, phone dropped).
 */
import { timingSafeEqual } from 'crypto';
import type { AggregatorHttp } from './aggregator-http';
import { toMinorUnits } from './amount';
import type { AggInboundAuth, HmacFieldsVariant } from './descriptor.types';
import { coversMethod, dedupeKey, verifyHmacFields } from './hmac-fields';
import { JNode, keepFields, nodeAt, nodeText, parseStrictJson, StrictJsonError } from './strict-json';

type Headers = Record<string, string | string[] | undefined>;

export type CallbackRefusal = 'json' | 'header' | 'signature' | 'timestamp' | 'auth_type' | 'secret';

export interface PaymentFacts {
  method: string;
  currency: string;
  /** Version of the descriptor the payment was launched with (null: file connector or a row older than the registry). */
  connector_version?: number | null;
}

export type CallbackVerdict =
  | { kind: 'refused'; reason: CallbackRefusal }
  | { kind: 'ignored'; reason: 'statut' | 'en_attente' | 'moyen' | 'reference'; ack: unknown; version: number; raw_status?: string }
  | {
      kind: 'apply';
      version: number;
      ack: unknown;
      input: { payment_id?: string; provider_ref?: string; status: 'confirme' | 'echoue'; fees_minor?: number };
      amount_minor?: number;
      currency?: string;
      /** keep_fields only (N13). */
      body: Record<string, unknown>;
      /** Event key (X2 dedupe): one (connector, key) is processed once. */
      dedupe: string | null;
    };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  // Constant time on equal lengths; a length difference is not secret enough to hide at the cost of padding tricks.
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Checks one version's inbound auth; returns the matched hmac_fields variants (empty for a header secret). */
function authorise(client: AggregatorHttp, headers: Headers, root: JNode): { ok: true; variants: HmacFieldsVariant[] | null } | { ok: false; reason: CallbackRefusal } {
  const w = client.descriptor.payment.webhook;
  const auth: AggInboundAuth = w.inbound_auth ?? client.descriptor.inbound_auth;
  const base = w.inbound_auth ? 'payment.webhook.inbound_auth' : 'inbound_auth';
  if (auth.type === 'hmac_fields') {
    let secret: string;
    try {
      secret = client.resolveText(auth.secret, `${base}.secret`);
    } catch {
      return { ok: false, reason: 'secret' };
    }
    const r = verifyHmacFields(auth, secret, headers, root);
    return r.ok ? { ok: true, variants: r.variants } : { ok: false, reason: r.reason ?? 'signature' };
  }
  if (auth.type === 'header') {
    const given = headers[auth.name.toLowerCase()];
    let expected: string;
    try {
      expected = client.resolveText(auth.value, `${base}.value`);
    } catch {
      return { ok: false, reason: 'secret' };
    }
    return typeof given === 'string' && same(given, expected) ? { ok: true, variants: null } : { ok: false, reason: 'signature' };
  }
  // Body-HMAC (hmac_sha256/512) is an ADR-002 form: a database descriptor uses hmac_fields or a header secret.
  return { ok: false, reason: 'auth_type' };
}

type FactsQuery = { payment_id?: string; provider_ref?: string };

/** Our payment id (a UUID) when the callback carries one, else the aggregator reference; null when it names no payment. */
function queryOf(client: AggregatorHttp, root: JNode): FactsQuery | null {
  const w = client.descriptor.payment.webhook;
  const paymentId = nodeText(nodeAt(root, w.payment_id));
  const ref = nodeText(nodeAt(root, w.ref));
  return paymentId && UUID.test(paymentId) ? { payment_id: paymentId } : ref || paymentId ? { provider_ref: ref ?? paymentId } : null;
}

/**
 * Reads and checks a payment callback against the candidate versions (active first). `facts` reads the method, currency and
 * version of the payment designated by the callback (by our id, else by the aggregator reference among this connector's
 * payments); null when unknown. `activeVersion` is the active version of the aggregator (default: the first candidate's;
 * null: none is active, so every candidate must be the payment's own version).
 */
export async function readPaymentCallback(
  candidates: readonly AggregatorHttp[],
  rawBody: Buffer | undefined,
  headers: Headers,
  facts: (q: FactsQuery) => Promise<PaymentFacts | null>,
  activeVersion: number | null = candidates[0]?.version ?? null,
): Promise<CallbackVerdict> {
  if (!rawBody || !candidates.length) return { kind: 'refused', reason: 'json' };
  let root: JNode;
  try {
    root = parseStrictJson(rawBody);
  } catch (e) {
    if (e instanceof StrictJsonError) return { kind: 'refused', reason: 'json' };
    throw e;
  }
  // One read per payment: the version check and the method check below share it.
  const seen = new Map<string, Promise<PaymentFacts | null>>();
  const lookup = (q: FactsQuery): Promise<PaymentFacts | null> => {
    const key = q.payment_id ? `id:${q.payment_id}` : `ref:${q.provider_ref}`;
    let f = seen.get(key);
    if (!f) {
      f = facts(q);
      seen.set(key, f);
    }
    return f;
  };
  let chosen: { client: AggregatorHttp; variants: HmacFieldsVariant[] | null } | null = null;
  let firstRefusal: CallbackRefusal = 'signature';
  for (const client of candidates) {
    const r = authorise(client, headers, root);
    if (!r.ok) {
      if (client === candidates[0]) firstRefusal = r.reason;
      continue;
    }
    if (client.version !== activeVersion) {
      // m-9: a version that is not the active one answers only for the payment it launched, never for another version's payment.
      const q = queryOf(client, root);
      const own = q ? await lookup(q) : null;
      if (!own || own.connector_version !== client.version) continue;
    }
    chosen = { client, variants: r.variants };
    break;
  }
  if (!chosen) return { kind: 'refused', reason: firstRefusal };

  const { client, variants } = chosen;
  const w = client.descriptor.payment.webhook;
  const ack = w.ack ?? { received: true };
  const version = client.version;
  const rawStatus = nodeText(nodeAt(root, w.status)) ?? '';
  const status = Object.hasOwn(w.status_map, rawStatus) ? w.status_map[rawStatus] : undefined;
  if (!status) return { kind: 'ignored', reason: 'statut', ack, version, raw_status: rawStatus.slice(0, 40) };
  if (status === 'en_attente') return { kind: 'ignored', reason: 'en_attente', ack, version };
  const q = queryOf(client, root);
  if (!q) return { kind: 'ignored', reason: 'reference', ack, version };
  const found = await lookup(q);
  if (!found) return { kind: 'ignored', reason: 'reference', ack, version };
  // The matched variant must cover the method of the payment (a card signature cannot confirm a mobile-money payment).
  if (variants && !coversMethod(variants, found.method)) return { kind: 'ignored', reason: 'moyen', ack, version };
  const currency = w.currency ? nodeText(nodeAt(root, w.currency)) : undefined;
  const amountText = w.amount_minor ? nodeText(nodeAt(root, w.amount_minor)) : undefined;
  const fees = w.fees_minor ? toMinorUnits(nodeText(nodeAt(root, w.fees_minor)), w.amount_unit, currency ?? found.currency) : null;
  return {
    kind: 'apply',
    version,
    ack,
    input: { ...q, status, ...(fees !== null ? { fees_minor: fees } : {}) },
    // A non-integer amount in minor units is refused: NaN makes the billing ignore the confirmation (reason "montant").
    ...(w.amount_minor ? { amount_minor: toMinorUnits(amountText, w.amount_unit, currency ?? found.currency) ?? NaN } : {}),
    ...(w.currency ? { currency: currency ?? '' } : {}),
    body: keepFields(root, w.keep_fields),
    dedupe: dedupeKey(w.dedupe, root),
  };
}
