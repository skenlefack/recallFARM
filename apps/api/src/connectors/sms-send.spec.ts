/**
 * Generic SMS send features of the declarative connectors (ADR-002), checked without any provider name in code:
 * arrays in bodies, array paths in responses, templated idempotency header, 202 accepted, provider error code,
 * provider segment count, retry of temporary failures only (with an idempotency key), phone formats.
 */
import { ConnectorMessageProvider } from '../notifications/providers';
import { ConnectorHttp, FetchFn } from './connector-http';
import { ConnectorSpec, SmsSpec } from './connector.types';
import { validateProvidersConfig } from './connector.validation';
import { formatPhone, getPath, render, renderText } from './template';

interface Call {
  url: string;
  headers: Record<string, string>;
  body?: string;
}

function fakeFetch(responses: Array<{ status: number; body?: unknown } | Error>) {
  const calls: Call[] = [];
  const fn: FetchFn = async (input, init) => {
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body as string | undefined });
    const next = responses.shift();
    if (!next) throw new Error('no response queued');
    if (next instanceof Error) throw next;
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status });
  };
  return { fn, calls };
}

const MESSAGE_ID = '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';

function sms(extra: Partial<SmsSpec['send']> = {}): SmsSpec {
  return {
    sender_id: 'Expediteur',
    send: {
      method: 'POST',
      url: '/send',
      headers: { 'Idempotency-Key': '{{message_id}}' },
      body: { numbers: ['{{to}}'], text: '{{text}}', from: '{{sender}}' },
      success: { http: [200, 202], path: 'status', equals: ['ACCEPTED', 'PENDING'] },
      result: { ref: 'requestId', segments: 'results.0.smsCount', error_code: 'error.code' },
      ...extra,
    },
  };
}

function setup(responses: Parameters<typeof fakeFetch>[0], spec: SmsSpec = sms(), connector: Partial<ConnectorSpec> = {}) {
  const f = fakeFetch(responses);
  const sleeps: number[] = [];
  const client = new ConnectorHttp('fournisseur', { base_url: 'https://sms.example', phone_format: 'e164', sms: spec, ...connector }, f.fn);
  const p = new ConnectorMessageProvider(client, spec, async (ms) => void sleeps.push(ms));
  return { p, calls: f.calls, sleeps };
}

describe('template engine: what an SMS descriptor can express', () => {
  it('(a) renders {{to}} inside a JSON array, keeping other values', () => {
    expect(render({ numbers: ['{{to}}'], n: '{{segments}}' }, { to: '+237690000001', segments: 2 })).toEqual({ numbers: ['+237690000001'], n: 2 });
  });

  it('(b) reads a path through an array index (results.0.messageId)', () => {
    const body = { results: [{ messageId: 'msg_1', smsCount: 2 }] };
    expect(getPath(body, 'results.0.messageId')).toBe('msg_1');
    expect(getPath(body, 'results.1.messageId')).toBeUndefined();
    expect(getPath(body, 'results.x.messageId')).toBeUndefined();
  });

  it('(c) renders a templated header value ({{message_id}})', () => {
    expect(renderText('{{message_id}}', { message_id: MESSAGE_ID })).toBe(MESSAGE_ID);
  });

  it('(f) writes phone numbers in e164 with "+", without "+" or national', () => {
    expect(formatPhone('+237690000001', 'e164')).toBe('+237690000001');
    expect(formatPhone('+237690000001')).toBe('+237690000001');
    expect(formatPhone('+237690000001', 'e164_no_plus')).toBe('237690000001');
    expect(formatPhone('+237690000001', 'national', '237')).toBe('690000001');
  });
});

describe('ConnectorMessageProvider: generic send outcome', () => {
  it('sends the array body, the idempotency header and the e164 number; keeps the reference and the provider segment count', async () => {
    const { p, calls } = setup([{ status: 200, body: { requestId: 'req-1', status: 'ACCEPTED', results: [{ smsCount: 2 }] } }]);
    const res = await p.send('+237690000001', 'Bonjour', { message_id: MESSAGE_ID });
    expect(res).toEqual({ status: 'envoye', provider_ref: 'req-1', segments: 2 });
    expect(calls[0].headers['idempotency-key']).toBe(MESSAGE_ID);
    expect(JSON.parse(calls[0].body!)).toEqual({ numbers: ['+237690000001'], text: 'Bonjour', from: 'Expediteur' });
  });

  it('(d) a 202 "pending" answer is accepted, not a failure', async () => {
    const { p } = setup([{ status: 202, body: { requestId: 'req-2', status: 'PENDING', success: false } }]);
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'envoye', provider_ref: 'req-2' });
  });

  it('a 200 whose business status is not accepted is a definitive failure', async () => {
    const { p, calls } = setup([{ status: 200, body: { requestId: 'req-3', status: 'FAILED' } }], sms({ retry: { max_attempts: 3 } }));
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: 'http_200', retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('(e) 400, 402, 403, 409 are definitive: never retried, provider code kept', async () => {
    for (const status of [400, 402, 403, 409]) {
      const { p, calls, sleeps } = setup([{ status, body: { success: false, error: { code: 'SOME_CODE' } } }], sms({ retry: { max_attempts: 3 } }));
      expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: `http_${status}:SOME_CODE`, retryable: false });
      expect(calls).toHaveLength(1);
      expect(sleeps).toEqual([]);
    }
  });

  it('ignores a provider error code that is not a short identifier', async () => {
    const { p } = setup([{ status: 400, body: { error: { code: 'bad code; <script>' } } }]);
    expect(await p.send('+237690000001', 'x')).toEqual({ status: 'echoue', error_code: 'http_400', retryable: false });
  });

  it('(e) 429 and 5xx are temporary: retried with the same idempotency key, exponential delay with a cap', async () => {
    const { p, calls, sleeps } = setup(
      [{ status: 429 }, { status: 503 }, { status: 500 }, { status: 200, body: { requestId: 'req-4', status: 'ACCEPTED' } }],
      sms({ retry: { max_attempts: 4, base_ms: 1000, cap_ms: 3000 } }),
    );
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'envoye', provider_ref: 'req-4' });
    expect(sleeps).toEqual([1000, 2000, 3000]);
    expect(calls.map((c) => c.headers['idempotency-key'])).toEqual([MESSAGE_ID, MESSAGE_ID, MESSAGE_ID, MESSAGE_ID]);
    // Without a journal id, one key is drawn and kept for every attempt.
    const again = setup([{ status: 429 }, { status: 200, body: { requestId: 'req-5', status: 'ACCEPTED' } }], sms({ retry: { max_attempts: 2 } }));
    await again.p.send('+237690000001', 'x');
    expect(again.calls[0].headers['idempotency-key']).toBe(again.calls[1].headers['idempotency-key']);
  });

  it('(e) after the last attempt, a temporary failure is reported as retryable', async () => {
    const { p, calls, sleeps } = setup([{ status: 429, body: { error: { code: 'RATE_LIMIT' } } }, { status: 502 }], sms({ retry: { max_attempts: 2 } }));
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: 'http_502', retryable: true });
    expect(calls).toHaveLength(2);
    // Default delays: base 1000 ms.
    expect(sleeps).toEqual([1000]);
  });

  it('a network error is temporary and retried; a timeout is temporary but not retried at once (time-bound run)', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    const { p, calls, sleeps } = setup([new TypeError('fetch failed'), timeout, { status: 200 }], sms({ retry: { max_attempts: 3, base_ms: 100, cap_ms: 100 } }));
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: 'timeout', retryable: true });
    expect(calls).toHaveLength(2);
    expect(sleeps).toEqual([100]);
  });

  it('without "retry", a temporary failure is tried once and reported as retryable', async () => {
    const { p, calls } = setup([{ status: 503 }]);
    expect(await p.send('+237690000001', 'x')).toEqual({ status: 'echoue', error_code: 'http_503', retryable: true });
    expect(calls).toHaveLength(1);
  });

  it('prices the per-segment fallback with the parts billed by the provider, else with our own count', async () => {
    const priced: SmsSpec = { ...sms(), cost: { per_segment_minor: 15, currency: 'XAF' } };
    const { p } = setup(
      [
        { status: 200, body: { requestId: 'r1', status: 'ACCEPTED', results: [{ smsCount: 3 }] } },
        { status: 200, body: { requestId: 'r2', status: 'ACCEPTED' } },
      ],
      priced,
    );
    expect(await p.send('+237690000001', 'x')).toEqual({ status: 'envoye', provider_ref: 'r1', segments: 3, cost_minor: 45, currency: 'XAF' });
    expect(await p.send('+237690000001', 'a'.repeat(161))).toEqual({ status: 'envoye', provider_ref: 'r2', cost_minor: 30, currency: 'XAF' });
  });

  it('ignores a segment count that is not a positive integer', async () => {
    const { p } = setup([{ status: 200, body: { requestId: 'r', status: 'ACCEPTED', results: [{ smsCount: '2.5' }] } }]);
    expect(await p.send('+237690000001', 'x')).toEqual({ status: 'envoye', provider_ref: 'r' });
  });
});

describe('validation of sms.send.retry and result paths', () => {
  const base = (send: Record<string, unknown>) => ({ connectors: { fsms: { base_url: 'https://sms.example', sms: { send: { url: '/send', ...send } } } } });
  const withKey = { headers: { 'Idempotency-Key': '{{message_id}}' } };

  it('accepts a retry with an idempotency key', () => {
    expect(validateProvidersConfig(base({ ...withKey, retry: { max_attempts: 3, base_ms: 1000, cap_ms: 4000 } }))).toEqual([]);
    expect(validateProvidersConfig(base({ body: { ref: '{{message_id}}' }, retry: { max_attempts: 2 } }))).toEqual([]);
  });

  it('refuses a retry without {{message_id}}: a retried send could be sent twice', () => {
    expect(validateProvidersConfig(base({ retry: { max_attempts: 3 } }))).toEqual([
      "connectors.fsms.sms.send.retry: {{message_id}} requis (url, headers ou body) comme cle d'idempotence",
    ]);
  });

  it('refuses out-of-range retry values and non-text result paths', () => {
    expect(validateProvidersConfig(base({ ...withKey, retry: { max_attempts: 9, base_ms: 10, cap_ms: 60000 } }))).toEqual([
      'connectors.fsms.sms.send.retry.max_attempts: entier entre 1 et 5',
      'connectors.fsms.sms.send.retry.base_ms: entier entre 100 et 10000',
      'connectors.fsms.sms.send.retry.cap_ms: entier entre base_ms et 30000',
    ]);
    expect(validateProvidersConfig(base({ ...withKey, retry: 'oui' }))).toEqual(['connectors.fsms.sms.send.retry: objet attendu']);
    expect(validateProvidersConfig(base({ ...withKey, retry: { base_ms: 2000, cap_ms: 1000 } }))).toEqual([
      'connectors.fsms.sms.send.retry.max_attempts: entier entre 1 et 5',
      'connectors.fsms.sms.send.retry.cap_ms: entier entre base_ms et 30000',
    ]);
    expect(validateProvidersConfig(base({ result: { ref: 1, segments: [], error_code: {} } }))).toEqual([
      'connectors.fsms.sms.send.result.ref: chemin texte attendu',
      'connectors.fsms.sms.send.result.segments: chemin texte attendu',
      'connectors.fsms.sms.send.result.error_code: chemin texte attendu',
    ]);
  });
});
