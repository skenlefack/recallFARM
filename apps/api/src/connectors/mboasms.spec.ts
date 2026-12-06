/**
 * MboaSMS model (infra/providers/modeles/mboasms.json): it passes the start-up validation, and it sends
 * SMS correctly against a LOCAL fake HTTP server reproducing the documented answers (200, 202, 400, 402,
 * 403, 429, 200 FAILED, 200 without status, and the REAL 200 refusal of an unrecognised Sender ID), with the masked reason of a refusal. No call ever reaches api.mboasms.com: the base URL is replaced by 127.0.0.1 and the key is fake.
 */
import { readFileSync } from 'fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { resolve } from 'path';
import { Logger } from '@nestjs/common';
import { ConnectorMessageProvider } from '../notifications/providers';
import { ConnectorRegistry, ConnectorConfigError, parseProvidersConfig } from './connector-registry';
import { ConnectorSpec, ProvidersConfig } from './connector.types';
import { sendBudgetMs } from './send-policy';
import { envRefs, smsSegments } from './template';

const MODEL_PATH = resolve(__dirname, '../../../../infra/providers/modeles/mboasms.json');
const FIXTURES = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/mboasms.responses.json'), 'utf8')) as Record<
  string,
  { status: number; headers?: Record<string, string>; body: unknown }
>;
const FAKE_KEY = 'cle-factice-de-test-0000';
const MESSAGE_ID = '3d9f0b6a-8c2e-4a71-b5d4-1e6f7a8b9c0d';

interface Model {
  template: { code: string; hosts: string[]; callbacks: string[]; docs_url: string; docs_read_at: string };
  fields: Array<{ name: string; kind: string; env: string }>;
  secret_paths: string[];
  descriptor: ConnectorSpec;
}

const model = JSON.parse(readFileSync(MODEL_PATH, 'utf8')) as Model;

/** Providers configuration built from the model, as an operator would write it in providers.json. */
function config(descriptor: ConnectorSpec = model.descriptor): string {
  const cfg: ProvidersConfig = { connectors: { mboasms: descriptor }, routing: { sms: 'mboasms' } };
  return JSON.stringify(cfg);
}

describe('MboaSMS model: start-up validation', () => {
  it('passes the connector validation with the key in the environment', () => {
    const cfg = parseProvidersConfig(config(), { MBOASMS_API_KEY: FAKE_KEY }, MODEL_PATH);
    expect(cfg.routing?.sms).toBe('mboasms');
    expect(new ConnectorRegistry(cfg).summary()).toEqual([{ name: 'mboasms', label: 'MboaSMS', channels: ['sms'], routed_for: ['sms'] }]);
  });

  it('refuses to start without MBOASMS_API_KEY, naming the variable only', () => {
    expect(() => parseProvidersConfig(config(), {}, 'providers.json')).toThrow(
      new ConnectorConfigError("providers.json : variables d'environnement absentes : MBOASMS_API_KEY"),
    );
  });

  it('holds no secret: the key is only an ${env:} reference, declared as a secret field', () => {
    expect(model.descriptor.auth).toEqual({ type: 'header', name: 'X-API-Key', value: '${env:MBOASMS_API_KEY}' });
    expect([...envRefs(model)]).toEqual(['MBOASMS_API_KEY']);
    expect(model.fields).toEqual([expect.objectContaining({ name: 'api_key', kind: 'secret', env: 'MBOASMS_API_KEY' })]);
    expect(model.secret_paths).toEqual(['auth.value']);
  });

  it('declares no inbound SMS and no delivery report (not documented by MboaSMS), hence no callback', () => {
    expect(model.descriptor.sms?.inbound).toBeUndefined();
    expect(model.descriptor.sms?.dlr).toBeUndefined();
    expect(model.descriptor.inbound_auth).toBeUndefined();
    expect(model.template.callbacks).toEqual([]);
    expect(model.template.hosts).toEqual(['api.mboasms.com']);
    expect(model.descriptor.base_url).toBe('https://api.mboasms.com');
  });

  it('fits the 30 s send budget (3 attempts of 8 s, pauses 1 s then 2 s) and treats 409 as an unknown outcome', () => {
    expect(sendBudgetMs(model.descriptor.sms!.send)).toBe(27_000);
    expect(model.descriptor.sms?.send.unknown_http).toEqual([409]);
  });

  it('declares where the code and the reason of a refusal are read (top-level status for a 200 FAILED)', () => {
    expect(model.descriptor.sms?.send.result?.error_code).toEqual(['error.code', 'results.0.status', 'status']);
    expect(model.descriptor.sms?.send.result?.error_message_paths).toEqual(['results.0.errorMessage', 'errorMessage', 'error.details', 'message']);
  });

  it('records no cost: MboaSMS bills credits, not a currency', () => {
    expect(model.descriptor.sms?.cost).toBeUndefined();
    expect(model.descriptor.sms?.send.result?.cost_minor).toBeUndefined();
    expect(model.descriptor.sms?.send.result?.currency).toBeUndefined();
  });
});

interface Received {
  method?: string;
  url?: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}

describe('MboaSMS model against a local fake server', () => {
  let server: Server;
  let base: string;
  const received: Received[] = [];
  const queue: string[] = [];

  beforeAll(async () => {
    server = createServer((req: IncomingMessage, res: ServerResponse) => {
      let raw = '';
      req.on('data', (c: Buffer) => (raw += c.toString('utf8')));
      req.on('end', () => {
        received.push({ method: req.method, url: req.url, headers: req.headers, body: raw ? JSON.parse(raw) : null });
        const fx = FIXTURES[queue.shift() ?? 'missing'];
        if (!fx) {
          res.writeHead(500).end();
          return;
        }
        res.writeHead(fx.status, { 'content-type': 'application/json', ...(fx.headers ?? {}) }).end(JSON.stringify(fx.body));
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });

  afterAll(async () => {
    await new Promise<void>((r) => server.close(() => r()));
  });

  beforeEach(() => {
    received.length = 0;
    queue.length = 0;
  });

  const env = process.env;
  beforeAll(() => {
    process.env = { ...env, MBOASMS_API_KEY: FAKE_KEY };
  });
  afterAll(() => {
    process.env = env;
  });

  /** The model, pointed at the local server; delays of the retry policy are recorded, not waited. */
  function provider() {
    const cfg = parseProvidersConfig(config({ ...model.descriptor, base_url: base }), { MBOASMS_API_KEY: FAKE_KEY });
    const { client, spec } = new ConnectorRegistry(cfg).get('mboasms')!;
    const sleeps: number[] = [];
    return { p: new ConnectorMessageProvider(client, spec.sms!, async (ms) => void sleeps.push(ms)), sleeps };
  }

  const TEXT = 'RecallFarm : vaccin Newcastle du lot B2 demain. Repondez OK 4821 quand c\'est fait. ' + 'Merci et a bientot. '.repeat(4);

  it('200: sends key, idempotency key and body; records the request id and the billed segments', async () => {
    queue.push('accepted');
    const { p } = provider();
    const res = await p.send('+237690000001', TEXT, { message_id: MESSAGE_ID });
    expect(res).toEqual({ status: 'envoye', provider_ref: '5f0c2a8e-4b1d-4c7a-9e3f-2d6b8a1c0e47', segments: 2 });
    expect(smsSegments(TEXT).segments).toBe(2);
    expect(received).toHaveLength(1);
    const r = received[0];
    expect(r.method).toBe('POST');
    expect(r.url).toBe('/api/v1/developer/sms/send');
    expect(r.headers['x-api-key']).toBe(FAKE_KEY);
    expect(r.headers['idempotency-key']).toBe(MESSAGE_ID);
    expect(r.headers['content-type']).toBe('application/json');
    expect(r.body).toEqual({ phoneNumbers: ['+237690000001'], message: TEXT, senderId: 'RecallFarm' });
  });

  it('202 PENDING: accepted (credit reserved), not a failure, marked pending; the request id is kept for a status query', async () => {
    queue.push('pending');
    const { p } = provider();
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({
      status: 'envoye',
      provider_ref: '9a7e1b52-0c3d-4f8e-8b2a-6d1c4e5f7a90',
      pending: true,
      segments: 1,
    });
  });

  it('409 on our idempotency key: unknown outcome (the SMS may have left), never retried nor counted as a refusal', async () => {
    queue.push('idempotency_conflict');
    const { p, sleeps } = provider();
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({
      status: 'inconnu',
      error_code: 'http_409:IDEMPOTENCY_KEY_CONFLICT',
      error_message: 'Same key with a different request',
      retryable: false,
    });
    expect(received).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it.each([
    ['invalid_phone', 'http_400:INVALID_PHONE_NUMBER', 'Phone number format is invalid'],
    ['insufficient_credit', 'http_402:INSUFFICIENT_CREDITS', 'Not enough credits'],
    ['sender_not_allowed', 'http_403:SENDER_ID_NOT_ALLOWED', 'Sender ID is not approved'],
    ['failed_200', 'http_200:FAILED', 'Sender ID not authorized'],
    ['no_status_200', 'http_200', 'Request could not be processed'],
    ['sender_unrecognized_200', 'http_200', 'The Sender ID "RecallFarm" is not recognized as belonging to your company. ...'],
  ])('%s: definitive failure with its reason, sent once, never retried', async (fixture, code, reason) => {
    queue.push(fixture);
    const { p, sleeps } = provider();
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: code, error_message: reason, retryable: false });
    expect(received).toHaveLength(1);
    expect(sleeps).toEqual([]);
  });

  it('429: retried after at least 1 s with the same idempotency key, then accepted', async () => {
    queue.push('rate_limited', 'rate_limited', 'accepted');
    const { p, sleeps } = provider();
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toMatchObject({ status: 'envoye', provider_ref: '5f0c2a8e-4b1d-4c7a-9e3f-2d6b8a1c0e47' });
    expect(sleeps).toEqual([1000, 2000]);
    expect(received.map((r) => r.headers['idempotency-key'])).toEqual([MESSAGE_ID, MESSAGE_ID, MESSAGE_ID]);
  });

  it('429 on every attempt: reported retryable, no deferred resend yet (3 attempts, pauses 1 s then 2 s)', async () => {
    queue.push('rate_limited', 'rate_limited', 'rate_limited');
    const { p, sleeps } = provider();
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({
      status: 'echoue',
      error_code: 'http_429:RATE_LIMIT_EXCEEDED',
      error_message: 'Retry after 1 second',
      retryable: true,
    });
    expect(received).toHaveLength(3);
    expect(sleeps).toEqual([1000, 2000]);
  });

  it('200 FAILED "Sender ID not authorized": one log line with the message id, code and reason; no key, header, number nor text', async () => {
    queue.push('failed_200');
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { p } = provider();
      await p.send('+237690000001', TEXT, { message_id: MESSAGE_ID });
      const lines = warn.mock.calls.map((c: unknown[]) => String(c[0]));
      expect(lines).toEqual([`mboasms: message ${MESSAGE_ID} refuse (http_200:FAILED) motif="Sender ID not authorized"`]);
      for (const leak of [FAKE_KEY, 'X-API-Key', 'x-api-key', '690000001', TEXT.slice(0, 30)]) expect(lines.join(' | ')).not.toContain(leak);
    } finally {
      warn.mockRestore();
    }
  });
});
