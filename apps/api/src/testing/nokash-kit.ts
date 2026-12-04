/**
 * Test helpers shared by the aggregator specs and e2e. Never imported by the application; excluded from the build
 * (tsconfig.build.json: src/testing).
 * Values are FICTITIOUS: no NOKASH key is ever read (connectors.env is never opened by tests).
 */
import { generateKeyPairSync, randomBytes, sign as edSign, createHmac } from 'crypto';
import * as https from 'https';
import * as tls from 'tls';
import type { IncomingMessage, ServerResponse } from 'http';
import type { AddressInfo } from 'net';
import { readFileSync } from 'fs';
import { join } from 'path';
import type { EgressFetch } from '../common/security/egress-guard';
import type { AggregatorDescriptor, AggregatorMode } from '../connectors/aggregator/descriptor.types';
import { createAggregatorClient } from '../connectors/aggregator/source';

export const MODEL_PATH = join(__dirname, '..', '..', '..', '..', 'infra', 'providers', 'modeles', 'nokash.json');
export const FIXTURES = join(__dirname, '..', '..', 'test', 'fixtures', 'nokash');

export interface NokashModel {
  fields: Array<{ name: string; kind: 'secret' | 'param'; env?: string; min_length?: number }>;
  secret_paths: string[];
  descriptor: AggregatorDescriptor;
}

/**
 * The NOKASH template as published by the architect in contract 0.5.0 (feat/P1.2v2-architecte, commit 2115152):
 * payer_fields in a closed `format` (no `pattern`), redirect_hosts = checkout.nokash.co, balance without `result`.
 * This branch still carries the previous file (the template is not ours to edit): the same changes are applied here,
 * and the function becomes a no-op once the architect's template is merged.
 */
export function toContract05(m: NokashModel): NokashModel {
  const d = m.descriptor as unknown as {
    payment: { methods: Record<string, { payer_fields?: Array<Record<string, unknown>> }>; balance?: Record<string, unknown> };
    redirect_hosts?: string[];
  };
  const formats: Record<string, Record<string, unknown>> = {
    payer_name: { format: 'ascii_alnum_space', min_length: 2, max_length: 60 },
    payer_email: { format: 'email', min_length: 3, max_length: 254 },
  };
  for (const mv of Object.values(d.payment.methods)) {
    if (!mv.payer_fields) continue;
    mv.payer_fields = mv.payer_fields.map((f) => {
      if (!('pattern' in f)) return f;
      const { pattern: _drop, ...rest } = f;
      void _drop;
      return { ...rest, ...formats[String(f.name)] };
    });
  }
  if (!d.redirect_hosts?.includes('checkout.nokash.co')) d.redirect_hosts = ['checkout.nokash.co'];
  if (d.payment.balance) delete d.payment.balance.result;
  return m;
}

export function loadModel(): NokashModel {
  return toContract05(JSON.parse(readFileSync(MODEL_PATH, 'utf8')) as NokashModel);
}

export function fixture(id: string): { request: { method: string; url: string }; response: { http_status: number; body: unknown } } {
  return JSON.parse(readFileSync(join(FIXTURES, `${id}.json`), 'utf8'));
}

/** Fictitious secrets, long enough for the template's min_length, with characters changed by URL encoding. */
export const FAKE_ENV = {
  NOKASH_I_SPACE_KEY: 'isk-FICTIVE+key/with=odd&chars_000111222333',
  NOKASH_APP_SPACE_KEY: 'ask-FICTIVE-0123456789abcdefABCDEF',
  NOKASH_INTEGRATION_HEADER: 'nki-FICTIVE-0123456789abcdef0123',
};

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export type Reply = { status?: number; body?: unknown; text?: string } | Error;

/** Fake egress: records calls, answers in order (599 when exhausted). */
export function fakeEgress(replies: Reply[]): { fetch: EgressFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: EgressFetch = async (input, init = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers ?? undefined).forEach((v, k) => (headers[k] = v));
    calls.push({ url: String(input), method: init.method ?? 'GET', headers, ...(typeof init.body === 'string' ? { body: init.body } : {}) });
    const r = replies.shift() ?? { status: 599, body: {} };
    if (r instanceof Error) throw r;
    return new Response(r.text ?? JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  };
  return { fetch, calls };
}

export function nokashClient(opts: {
  replies?: Reply[];
  mode?: AggregatorMode | null;
  env?: Record<string, string | undefined>;
  descriptor?: AggregatorDescriptor;
  version?: number;
  now?: () => number;
  secrets?: (n: string) => string | undefined;
} = {}) {
  const m = loadModel();
  const egress = fakeEgress(opts.replies ?? []);
  const client = createAggregatorClient({
    code: 'nokash',
    version: opts.version ?? 1,
    mode: opts.mode === undefined ? 'integration' : opts.mode,
    descriptor: opts.descriptor ?? m.descriptor,
    template: m,
    secrets: opts.secrets ?? (() => undefined),
    envSource: opts.env ?? FAKE_ENV,
    fetch: egress.fetch,
    now: opts.now,
  });
  return { client, calls: egress.calls, model: m };
}

// ---------------------------------------------------------------- fake NOKASH server (TLS, from the fixtures)


function derLen(n: number): Buffer {
  if (n < 128) return Buffer.from([n]);
  const b: number[] = [];
  for (let x = n; x > 0; x >>= 8) b.unshift(x & 255);
  return Buffer.from([0x80 | b.length, ...b]);
}
const tlv = (t: number, ...c: Buffer[]) => {
  const v = Buffer.concat(c);
  return Buffer.concat([Buffer.from([t]), derLen(v.length), v]);
};
const seq = (...c: Buffer[]) => tlv(0x30, ...c);
function oid(s: string): Buffer {
  const p = s.split('.').map(Number);
  const out = [40 * p[0] + p[1]];
  for (const x of p.slice(2)) {
    const st = [x & 127];
    for (let y = x >> 7; y > 0; y >>= 7) st.unshift((y & 127) | 128);
    out.push(...st);
  }
  return tlv(0x06, Buffer.from(out));
}
const utcTime = (d: Date) => tlv(0x17, Buffer.from(`${d.toISOString().replace(/[-:T]/g, '').slice(2, 14)}Z`));

/** Self-signed certificate for `dns`, built in DER with node:crypto (same method as egress-guard.spec.ts; no PEM in the repo). */
export function testCert(dns: string): { cert: string; key: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const name = seq(tlv(0x31, seq(oid('2.5.4.3'), tlv(0x0c, Buffer.from(dns)))));
  const alg = seq(oid('1.2.840.10045.4.3.2'));
  const now = Date.now();
  const san = seq(oid('2.5.29.17'), tlv(0x04, seq(tlv(0x82, Buffer.from(dns)))));
  const serial = randomBytes(8);
  serial[0] = 0x11;
  const tbs = seq(
    tlv(0xa0, tlv(0x02, Buffer.from([2]))),
    tlv(0x02, serial),
    alg,
    name,
    seq(utcTime(new Date(now - 3_600_000)), utcTime(new Date(now + 86_400_000))),
    name,
    publicKey.export({ type: 'spki', format: 'der' }),
    tlv(0xa3, seq(san)),
  );
  const der = seq(tbs, alg, tlv(0x03, Buffer.concat([Buffer.from([0]), edSign('sha256', tbs, privateKey)])));
  return {
    cert: `-----BEGIN CERTIFICATE-----\n${der.toString('base64').match(/.{1,64}/g)!.join('\n')}\n-----END CERTIFICATE-----\n`,
    key: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
  };
}

export interface FakeHit {
  method: string;
  path: string;
  query: string;
  headers: IncomingMessage['headers'];
  body: string;
}

/**
 * Simulated NOKASH on 127.0.0.1 (certificate for api.nokash.app). Answers come from the I-08a fixtures; the payin and
 * the known-transaction status (no capture before Q-PAY-21) follow the official documentation (Guide v6 §5, §7; I_CARD v2 §III).
 * The server checks what NOKASH documents: X-NK-Integration in integration mode, the payin HMAC, the auth-code.
 */
export async function startFakeNokash(): Promise<{ port: number; cert: string; hits: FakeHit[]; close(): Promise<void> }> {
  const c = testCert('api.nokash.app');
  const hits: FakeHit[] = [];
  let authCode = '';
  const json = (res: ServerResponse, status: number, body: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(body));
  };
  const srv = https.createServer({ cert: c.cert, key: c.key }, (req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      const [path, query = ''] = (req.url ?? '').split('?');
      hits.push({ method: req.method ?? '', path, query, headers: req.headers, body });
      if (req.headers['x-nk-integration'] !== FAKE_ENV.NOKASH_INTEGRATION_HEADER) return json(res, 403, { status: 'REQUEST_ERROR', data: null, message: 'Unauthorized', code: null });
      const p = path.replace(/^\/lapas-on-trans/, '');
      if (p === '/transaction-options/payin') return json(res, 200, fixture('01-options-payin').response.body);
      if (p === '/trans/auth') {
        authCode = `code-${randomBytes(6).toString('hex')}`;
        return json(res, 200, { ...(fixture('05-auth-solde').response.body as object), data: authCode });
      }
      if (p === '/trans/301/get-balance') {
        if (!authCode || req.headers['auth-code'] !== authCode) return json(res, 403, { status: 'REQUEST_ERROR', data: null, message: 'Unauthorized', code: null });
        authCode = '';
        return json(res, 200, fixture('06-solde').response.body);
      }
      if (p === '/trans/611/status-request') {
        const id = new URLSearchParams(body).get('transaction_id');
        // Shape of Guide v6 §7 p. 14-15 (no capture of a known transaction yet): REQUEST_OK, data.status, data.amount as a string.
        if (id === 'NK-E2E-1') return json(res, 200, { status: 'REQUEST_OK', message: '...', data: { id, orderId: 'o', amount: '200', status: 'SUCCESS', statusReason: null, phone: '237690000001' } });
        // Revue M1: SUCCESS whose amount is absent or unreadable.
        const bad: Record<string, unknown> = { 'NK-E2E-ABSENT': undefined, 'NK-E2E-DEC': '200.5', 'NK-E2E-SPACE': '1 000', 'NK-E2E-EXP': 1e21 };
        if (id && Object.hasOwn(bad, id)) return json(res, 200, { status: 'REQUEST_OK', message: '...', data: { id, status: 'SUCCESS', ...(bad[id] !== undefined ? { amount: bad[id] } : {}) } });
        const f = fixture('03-statut-formulaire-inconnu').response;
        return json(res, f.http_status, f.body);
      }
      if (p === '/trans/api-payin-request/407') {
        const b = JSON.parse(body) as { order_id: string; amount: string; user_data: { user_phone?: string; user_name?: string }; app_space_key: string; payment_method: string };
        const chain = `${b.order_id}:${b.amount}:${b.user_data.user_phone ?? 'null'}:${b.app_space_key}`;
        const expected = createHmac('sha256', FAKE_ENV.NOKASH_I_SPACE_KEY).update(chain).digest('hex');
        const given = /(?:^|,)s=([0-9a-f]+)/.exec(String(req.headers['hmac-signature']))?.[1];
        if (given !== expected) return json(res, 200, { status: 'REQUEST_BAD_INFOS', data: null, message: 'bad signature', code: null });
        if (b.amount === '999') return json(res, 200, { status: 'REQUEST_ERROR', data: null, message: 'provider is not available', code: null });
        // Shapes of Guide v6 §5 p. 11 (mobile money) and I_CARD v2 §III (card: payment_url on checkout.nokash.co).
        if (b.payment_method === 'I_CARD')
          return json(res, 200, { status: 'REQUEST_OK', message: 'Payment pending validation', data: { id: 'NK-E2E-1', order_id: b.order_id, amount: b.amount, currency: 'XAF', country: 'CM', status: 'PENDING', payment_url: 'https://checkout.nokash.co/pay?t=NK-E2E-1' } });
        return json(res, 200, { status: 'REQUEST_OK', message: '...', data: { id: 'NK-E2E-1', status: 'PENDING', amount: b.amount, orderId: b.order_id, phone: b.user_data.user_phone } });
      }
      if (p === '/redirect') {
        res.writeHead(302, { location: 'https://169.254.169.254/latest/meta-data' });
        return res.end();
      }
      json(res, 404, { status: 'REQUEST_ERROR', data: null, message: 'not found', code: null });
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return {
    port: (srv.address() as AddressInfo).port,
    cert: c.cert,
    hits,
    close: () =>
      new Promise<void>((r) => {
        srv.closeAllConnections();
        srv.close(() => r());
      }),
  };
}

/**
 * TLS server that records every DECRYPTED byte it receives (Q-PAY-24 proof): with a certificate the client refuses, the
 * handshake fails before the client writes anything of the request, so `received()` stays 0.
 */
export async function startTlsRecorder(certFor = 'api.nokash.app'): Promise<{ port: number; received(): number; handshakes(): number; connections(): number; close(): Promise<void> }> {
  const c = testCert(certFor);
  let bytes = 0;
  let handshakes = 0;
  const srv = tls.createServer({ cert: c.cert, key: c.key }, (socket) => {
    handshakes++;
    socket.on('data', (d: Buffer) => (bytes += d.length));
    socket.on('error', () => undefined); // The client aborts the connection: expected.
  });
  let connections = 0;
  srv.on('connection', () => connections++);
  srv.on('tlsClientError', () => undefined);
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  return {
    port: (srv.address() as AddressInfo).port,
    received: () => bytes,
    handshakes: () => handshakes,
    connections: () => connections,
    close: () => new Promise<void>((r) => srv.close(() => r())),
  };
}
