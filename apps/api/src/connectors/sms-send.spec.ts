/**
 * Generic SMS send features of the declarative connectors (ADR-002), checked without any provider name in code:
 * arrays in bodies, array paths in responses, templated idempotency header, 202 accepted (pending), provider error
 * code, provider segment count, retry of temporary failures only, send budget, caller deadline, circuit breaker per
 * run, Retry-After, unknown outcome (409), phone formats, masked reason of a refusal.
 */
import { Logger } from '@nestjs/common';
import { ConnectorMessageProvider } from '../notifications/providers';
import { ConnectorHttp, FetchFn, parseRetryAfter } from './connector-http';
import { ConnectorSpec, SmsSpec } from './connector.types';
import { validateProvidersConfig } from './connector.validation';
import { attemptMs, emitsVar, sendBudgetMs } from './send-policy';
import { formatPhone, getPath, render, renderText, usesVar } from './template';

interface Call {
  url: string;
  headers: Record<string, string>;
  body?: string;
  at: number;
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string>; takesMs?: number } | Error;

/** Virtual clock: sleeps and request durations advance it; nothing really waits. */
function clock() {
  let t = 1_000_000;
  return { now: () => t, advance: (ms: number) => void (t += ms) };
}

function fakeFetch(responses: Reply[], c: ReturnType<typeof clock>) {
  const calls: Call[] = [];
  const fn: FetchFn = async (input, init) => {
    calls.push({ url: String(input), headers: (init?.headers ?? {}) as Record<string, string>, body: init?.body as string | undefined, at: c.now() });
    const next = responses.shift();
    if (!next) throw new Error('no response queued');
    if (next instanceof Error) throw next;
    c.advance(next.takesMs ?? 0);
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status, headers: next.headers });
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
      timeout_ms: 5000,
      headers: { 'Idempotency-Key': '{{message_id}}' },
      body: { numbers: ['{{to}}'], text: '{{text}}', from: '{{sender}}' },
      success: { http: [200, 202], path: 'status', equals: ['ACCEPTED', 'PENDING'] },
      result: { ref: 'requestId', segments: 'results.0.smsCount', error_code: 'error.code' },
      ...extra,
    },
  };
}

function setup(responses: Reply[], spec: SmsSpec = sms(), connector: Partial<ConnectorSpec> = {}) {
  const c = clock();
  const f = fakeFetch(responses, c);
  const sleeps: number[] = [];
  const client = new ConnectorHttp('fournisseur', { base_url: 'https://sms.example', phone_format: 'e164', sms: spec, ...connector }, f.fn, c.now);
  const p = new ConnectorMessageProvider(
    client,
    spec,
    async (ms) => {
      sleeps.push(ms);
      c.advance(ms);
    },
    c.now,
  );
  return { p, calls: f.calls, sleeps, clock: c };
}

const ACCEPTED = (ref = 'req-ok') => ({ status: 200, body: { requestId: ref, status: 'ACCEPTED' } });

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

  it('usesVar is case-sensitive, like the variable lookup of render (M2)', () => {
    expect(usesVar({ h: '{{ message_id }}' }, 'message_id')).toBe(true);
    expect(usesVar({ h: '{{MESSAGE_ID}}' }, 'message_id')).toBe(false);
  });

  it('emitsVar ignores a body that is never sent (GET, format "none")', () => {
    expect(emitsVar({ url: '/s', body: { k: '{{message_id}}' } }, 'message_id')).toBe(true);
    expect(emitsVar({ url: '/s', method: 'GET', body: { k: '{{message_id}}' } }, 'message_id')).toBe(false);
    expect(emitsVar({ url: '/s', method: 'GET', format: 'json', body: { k: '{{message_id}}' } }, 'message_id')).toBe(false);
    expect(emitsVar({ url: '/s', format: 'none', body: { k: '{{message_id}}' } }, 'message_id')).toBe(false);
    expect(emitsVar({ url: '/s?ref={{message_id}}', method: 'GET' }, 'message_id')).toBe(true);
  });

  it('parses Retry-After in seconds or as an HTTP date', () => {
    const now = Date.parse('2026-12-04T10:00:00Z');
    expect(parseRetryAfter('2', now)).toBe(2000);
    expect(parseRetryAfter('Fri, 04 Dec 2026 10:00:03 GMT', now)).toBe(3000);
    expect(parseRetryAfter('Fri, 04 Dec 2026 09:59:00 GMT', now)).toBeUndefined();
    expect(parseRetryAfter('demain', now)).toBeUndefined();
    expect(parseRetryAfter(null, now)).toBeUndefined();
  });

  it('computes the worst case of one send: attempts x timeout + pauses', () => {
    expect(sendBudgetMs({ url: '/s' })).toBe(15_000);
    expect(sendBudgetMs({ url: '/s', timeout_ms: 8000, retry: { max_attempts: 3, base_ms: 1000, cap_ms: 2000 } })).toBe(27_000);
    expect(sendBudgetMs({ url: '/s', timeout_ms: 5000, retry: { max_attempts: 4 } })).toBe(20_000 + 1000 + 2000 + 4000);
  });
});

describe('ConnectorMessageProvider: generic send outcome', () => {
  it('sends the array body, the idempotency header and the e164 number; keeps the reference and the provider segment count', async () => {
    const { p, calls } = setup([{ status: 200, body: { requestId: 'req-1', status: 'ACCEPTED', results: [{ smsCount: 2 }] } }]);
    const res = await p.send('+237690000001', 'Bonjour', { message_id: MESSAGE_ID });
    expect(res).toEqual({ status: 'envoye', provider_ref: 'req-1', segments: 2 });
    expect(calls[0].headers['idempotency-key']).toBe(MESSAGE_ID);
    expect(JSON.parse(calls[0].body!)).toEqual({ numbers: ['+237690000001'], text: 'Bonjour', from: 'Expediteur' });
    expect(p.attemptMs).toBe(5000);
  });

  it('(d) a 202 "pending" answer is accepted, not a failure, and marked pending (M1)', async () => {
    const { p } = setup([{ status: 202, body: { requestId: 'req-2', status: 'PENDING', success: false } }]);
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'envoye', provider_ref: 'req-2', pending: true });
  });

  it('a 200 whose business status is not accepted is a definitive failure (its free-text reason is not journaled)', async () => {
    const { p, calls } = setup([{ status: 200, body: { requestId: 'req-3', status: 'FAILED', errorMessage: 'texte libre' } }], sms({ retry: { max_attempts: 3 } }));
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: 'http_200', retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('(e) 400, 401, 402, 403 and an undeclared 409 are definitive: never retried, provider code kept', async () => {
    for (const status of [400, 401, 402, 403, 409]) {
      const { p, calls, sleeps } = setup([{ status, body: { success: false, error: { code: 'SOME_CODE' } } }], sms({ retry: { max_attempts: 3 } }));
      expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: `http_${status}:SOME_CODE`, retryable: false });
      expect(calls).toHaveLength(1);
      expect(sleeps).toEqual([]);
    }
  });

  it('a code listed in unknown_http (409 on a replayed key) gives an unknown outcome: not retried, not a refusal (M2)', async () => {
    const { p, calls } = setup([{ status: 409, body: { error: { code: 'IDEMPOTENCY_CONFLICT' } } }], sms({ retry: { max_attempts: 3 }, unknown_http: [409] }));
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'inconnu', error_code: 'http_409:IDEMPOTENCY_CONFLICT', retryable: false });
    expect(calls).toHaveLength(1);
  });

  it('keeps a provider error code only when it is a short identifier (m7)', async () => {
    const cases: Array<[unknown, string]> = [
      ['bad code; <script>', 'http_400'],
      ['A'.repeat(65), 'http_400'],
      ['A'.repeat(64), `http_400:${'A'.repeat(64)}`],
      [4012, 'http_400:4012'],
    ];
    for (const [code, expected] of cases) {
      const { p } = setup([{ status: 400, body: { error: { code } } }]);
      expect(await p.send('+237690000001', 'x')).toEqual({ status: 'echoue', error_code: expected, retryable: false });
    }
  });

  it('(e) 408, 425, 429 and 5xx are temporary: retried with the same idempotency key, exponential delay with a cap', async () => {
    const { p, calls, sleeps } = setup(
      [{ status: 408 }, { status: 425 }, { status: 503 }, ACCEPTED('req-4')],
      sms({ retry: { max_attempts: 4, base_ms: 1000, cap_ms: 3000 } }),
    );
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'envoye', provider_ref: 'req-4' });
    expect(sleeps).toEqual([1000, 2000, 3000]);
    expect(calls.map((c) => c.headers['idempotency-key'])).toEqual([MESSAGE_ID, MESSAGE_ID, MESSAGE_ID, MESSAGE_ID]);
    // Without a journal id, one key is drawn and kept for every attempt.
    const again = setup([{ status: 429 }, ACCEPTED('req-5')], sms({ retry: { max_attempts: 2 } }));
    await again.p.send('+237690000001', 'x');
    expect(again.calls[0].headers['idempotency-key']).toBe(again.calls[1].headers['idempotency-key']);
  });

  it('honours Retry-After, bounded by cap_ms (m5)', async () => {
    const { p, sleeps } = setup(
      [{ status: 429, headers: { 'retry-after': '3' } }, { status: 429, headers: { 'retry-after': '60' } }, ACCEPTED()],
      sms({ retry: { max_attempts: 3, base_ms: 1000, cap_ms: 4000 } }),
    );
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toMatchObject({ status: 'envoye' });
    expect(sleeps).toEqual([3000, 4000]);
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

  it('a template error (unknown variable or missing secret) is definitive and sends nothing (m1)', async () => {
    const { p, calls } = setup([ACCEPTED()], sms({ body: { text: '{{texte}}' }, retry: { max_attempts: 3 } }));
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: 'template', retryable: false });
    expect(calls).toHaveLength(0);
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

  it('ignores a segment count that is not a positive integer or is implausible (m2)', async () => {
    const reply = (smsCount: unknown) => ({ status: 200, body: { requestId: 'r', status: 'ACCEPTED', results: [{ smsCount }] } });
    const { p } = setup([reply('2.5'), reply(11), reply(10), reply(0)]);
    expect(await p.send('+237690000001', 'x')).toEqual({ status: 'envoye', provider_ref: 'r' });
    // Limit max(10, 2 x our count): 11 is refused for a 1-part text, 10 is kept.
    expect(await p.send('+237690000001', 'x')).toEqual({ status: 'envoye', provider_ref: 'r' });
    expect(await p.send('+237690000001', 'x')).toEqual({ status: 'envoye', provider_ref: 'r', segments: 10 });
    expect(await p.send('+237690000001', 'x')).toEqual({ status: 'envoye', provider_ref: 'r' });
  });
});

describe('ConnectorMessageProvider: time bounds and circuit breaker (revue P1.3 B1)', () => {
  it('stops retrying when the next attempt could end after the caller deadline', async () => {
    const { p, calls, clock: c } = setup([{ status: 429, takesMs: 1000 }, { status: 429, takesMs: 1000 }, ACCEPTED()], sms({ retry: { max_attempts: 3 } }));
    // 2nd attempt: 1 s request + 1 s pause + 5 s timeout = ends by 7 s, allowed; 3rd: 3 s + 2 s pause + 5 s = 10 s > 9 s, refused.
    const deadline = c.now() + 9_000;
    expect(await p.send('+237690000001', 'x', { message_id: MESSAGE_ID, deadline })).toEqual({ status: 'echoue', error_code: 'http_429', retryable: true });
    expect(calls).toHaveLength(2);
    expect(calls.every((call) => call.at + 5000 <= deadline)).toBe(true);
  });

  it('starts nothing when even one attempt cannot end before the deadline', async () => {
    const { p, calls, clock: c } = setup([ACCEPTED()]);
    expect(await p.send('+237690000001', 'x', { deadline: c.now() + 4999 })).toEqual({ status: 'echoue', error_code: 'deadline', retryable: true });
    expect(calls).toHaveLength(0);
  });

  it('never exceeds the 30 s send budget, even with long Retry-After pauses and slow answers', async () => {
    const slow = { status: 503, takesMs: 4900, headers: { 'retry-after': '10' } };
    const { p, calls, clock: c } = setup([slow, slow, slow, slow, slow], sms({ retry: { max_attempts: 5, base_ms: 1000, cap_ms: 10_000 } }));
    const start = c.now();
    await p.send('+237690000001', 'x', { message_id: MESSAGE_ID });
    expect(c.now() - start).toBeLessThanOrEqual(30_000);
    expect(calls.length).toBeLessThan(5);
  });

  it('after a 429/5xx of a connector, the following messages of the same run get no immediate retry', async () => {
    const { p, calls, sleeps } = setup([{ status: 429 }, ACCEPTED('a'), { status: 503 }, { status: 503 }], sms({ retry: { max_attempts: 3 } }));
    const throttled = new Set<string>();
    // First message: retried once, then accepted; the connector is now marked for this run.
    expect(await p.send('+237690000001', 'x', { throttled })).toMatchObject({ status: 'envoye', provider_ref: 'a' });
    expect([...throttled]).toEqual(['fournisseur']);
    // Second message: a single attempt.
    expect(await p.send('+237690000002', 'y', { throttled })).toEqual({ status: 'echoue', error_code: 'http_503', retryable: true });
    expect(calls).toHaveLength(3);
    expect(sleeps).toEqual([1000]);
    // A new run (new set) retries again.
    expect(await p.send('+237690000003', 'z', { throttled: new Set() })).toMatchObject({ status: 'echoue' });
  });

  it('a success without any temporary failure does not mark the connector', async () => {
    const { p } = setup([ACCEPTED()], sms({ retry: { max_attempts: 3 } }));
    const throttled = new Set<string>();
    await p.send('+237690000001', 'x', { throttled });
    expect(throttled.size).toBe(0);
  });
});

describe('OAuth2 in the send budget (contre-revue P1.3 M-A)', () => {
  const OAUTH = { type: 'oauth2_client_credentials' as const, token_url: 'https://auth.example/token', client_id: 'id', client_secret: 'secret' };

  it('one OAuth2 attempt counts token + request, twice (401 then new token): 2 x (token_timeout_ms + timeout_ms)', () => {
    expect(attemptMs({ url: '/s', timeout_ms: 5000 })).toBe(5000);
    expect(attemptMs({ url: '/s', timeout_ms: 5000 }, OAUTH)).toBe(2 * (15_000 + 5000));
    expect(attemptMs({ url: '/s', timeout_ms: 3000 }, { ...OAUTH, token_timeout_ms: 2000 })).toBe(10_000);
    // The request's own auth wins over the connector's.
    expect(attemptMs({ url: '/s', timeout_ms: 3000, auth: { type: 'none' } }, OAUTH)).toBe(3000);
    expect(sendBudgetMs({ url: '/s', timeout_ms: 3000, retry: { max_attempts: 2, base_ms: 1000 } }, { ...OAUTH, token_timeout_ms: 2000 })).toBe(21_000);
  });

  const cfg = (auth: Record<string, unknown>, send: Record<string, unknown>) => ({
    connectors: { oauth: { base_url: 'https://sms.example', auth, sms: { send: { url: '/send', headers: { 'Idempotency-Key': '{{message_id}}' }, ...send } } } },
  });

  it('refuses an OAuth2 descriptor whose worst case exceeds 30 s', () => {
    expect(validateProvidersConfig(cfg(OAUTH, { timeout_ms: 5000 }))).toEqual([
      "connectors.oauth.sms.send: duree maximale d'un envoi 40000 ms (essais x 2 x (token_timeout_ms + timeout_ms) + pauses), 30000 ms au plus : reduire token_timeout_ms, timeout_ms ou retry.max_attempts",
    ]);
    expect(validateProvidersConfig(cfg({ ...OAUTH, token_timeout_ms: 3000 }, { timeout_ms: 5000, retry: { max_attempts: 2 } }))).toEqual([
      "connectors.oauth.sms.send: duree maximale d'un envoi 33000 ms (essais x 2 x (token_timeout_ms + timeout_ms) + pauses), 30000 ms au plus : reduire token_timeout_ms, timeout_ms ou retry.max_attempts",
    ]);
  });

  it('accepts an OAuth2 descriptor within the budget, and checks token_timeout_ms', () => {
    expect(validateProvidersConfig(cfg({ ...OAUTH, token_timeout_ms: 3000 }, { timeout_ms: 4000, retry: { max_attempts: 2, base_ms: 1000 } }))).toEqual([]);
    expect(validateProvidersConfig(cfg({ ...OAUTH, token_timeout_ms: 500 }, { timeout_ms: 4000 }))).toEqual(['connectors.oauth.auth.token_timeout_ms: entier entre 1000 et 30000']);
  });

  function oauthClient(fn: FetchFn, now: () => number = Date.now) {
    return new ConnectorHttp('oauth', { base_url: 'https://sms.example', auth: { ...OAUTH, token_timeout_ms: 3000 } }, fn, now);
  }

  it('the provider attempt and its guard count the OAuth2 worst case', async () => {
    const spec = sms({ timeout_ms: 4000 });
    const c = clock();
    const fetched: string[] = [];
    const p = new ConnectorMessageProvider(oauthClient(async (u) => void fetched.push(String(u)) as never, c.now), spec, async () => undefined, c.now);
    expect(p.attemptMs).toBe(14_000);
    expect(await p.send('+237690000001', 'x', { deadline: c.now() + 13_999 })).toEqual({ status: 'echoue', error_code: 'deadline', retryable: true });
    expect(fetched).toEqual([]);
  });

  it('the token request is not sent once the deadline has passed', async () => {
    const fetched: string[] = [];
    const client = oauthClient(async (u) => {
      fetched.push(String(u));
      return new Response('{}');
    });
    await expect(client.call({ url: '/send' }, {}, Date.now() - 1)).rejects.toMatchObject({ name: 'TimeoutError' });
    expect(fetched).toEqual([]);
  });

  it('a caller waiting for a token request already in flight gives up at its own deadline', async () => {
    let release: (r: Response) => void = () => undefined;
    const slowToken = new Promise<Response>((r) => (release = r));
    const client = oauthClient(async (u) => (String(u).includes('/token') ? slowToken : new Response(JSON.stringify({ ok: true }))));
    const first = client.call({ url: '/send' }, {});
    const second = client.call({ url: '/send' }, {}, Date.now() + 30);
    await expect(second).rejects.toMatchObject({ name: 'TimeoutError' });
    release(new Response(JSON.stringify({ access_token: 'T', expires_in: 3600 })));
    await expect(first).resolves.toMatchObject({ http_status: 200 });
  });
});

describe('validation of sms.send.retry, send budget and result paths', () => {
  const base = (send: Record<string, unknown>) => ({ connectors: { fsms: { base_url: 'https://sms.example', sms: { send: { url: '/send', ...send } } } } });
  const withKey = { headers: { 'Idempotency-Key': '{{message_id}}' } };
  const KEY_ERR = "connectors.fsms.sms.send.retry: {{message_id}} requis (url, en-tetes ou corps envoye) comme cle d'idempotence";

  it('accepts a retry with an idempotency key within the 30 s budget', () => {
    expect(validateProvidersConfig(base({ ...withKey, timeout_ms: 8000, retry: { max_attempts: 3, base_ms: 1000, cap_ms: 2000 } }))).toEqual([]);
    expect(validateProvidersConfig(base({ body: { ref: '{{message_id}}' }, timeout_ms: 10_000, retry: { max_attempts: 2 } }))).toEqual([]);
    expect(validateProvidersConfig(base({ url: '/send?ref={{message_id}}', method: 'GET', timeout_ms: 10_000, retry: { max_attempts: 2 } }))).toEqual([]);
  });

  it('refuses a send whose worst case exceeds 30 s (B1 (1))', () => {
    expect(validateProvidersConfig(base({ ...withKey, retry: { max_attempts: 3 } }))).toEqual([
      "connectors.fsms.sms.send: duree maximale d'un envoi 48000 ms (essais x timeout_ms + pauses), 30000 ms au plus : reduire timeout_ms ou retry.max_attempts",
    ]);
    expect(validateProvidersConfig(base({ timeout_ms: 45_000 }))).toEqual([
      "connectors.fsms.sms.send: duree maximale d'un envoi 45000 ms (essais x timeout_ms + pauses), 30000 ms au plus : reduire timeout_ms ou retry.max_attempts",
    ]);
  });

  it('refuses a retry without {{message_id}} really sent: missing, only in a GET body, or in another case (M2)', () => {
    expect(validateProvidersConfig(base({ timeout_ms: 5000, retry: { max_attempts: 3 } }))).toEqual([KEY_ERR]);
    expect(validateProvidersConfig(base({ method: 'GET', timeout_ms: 5000, body: { ref: '{{message_id}}' }, retry: { max_attempts: 2 } }))).toEqual([KEY_ERR]);
    expect(validateProvidersConfig(base({ format: 'none', timeout_ms: 5000, body: { ref: '{{message_id}}' }, retry: { max_attempts: 2 } }))).toEqual([KEY_ERR]);
    expect(validateProvidersConfig(base({ headers: { 'Idempotency-Key': '{{MESSAGE_ID}}' }, timeout_ms: 5000, retry: { max_attempts: 2 } }))).toEqual([KEY_ERR]);
  });

  it('checks unknown_http', () => {
    expect(validateProvidersConfig(base({ unknown_http: [409] }))).toEqual([]);
    expect(validateProvidersConfig(base({ unknown_http: [200] }))).toEqual(['connectors.fsms.sms.send.unknown_http: liste de codes HTTP 4xx ou 5xx']);
    expect(validateProvidersConfig(base({ unknown_http: '409' }))).toEqual(['connectors.fsms.sms.send.unknown_http: liste de codes HTTP 4xx ou 5xx']);
    expect(validateProvidersConfig(base({ unknown_http: [409], success: { http: [200, 409] } }))).toEqual(['connectors.fsms.sms.send.unknown_http: code deja dans success.http']);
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

describe('reason of a refused send (result.error_code list, result.error_message_paths)', () => {
  const KEY = 'cle-factice-fournisseur-0001';
  const PHONE = '+237690000001';
  const TEXT = 'Rappel : vaccin du lot B2 demain matin';
  const REASON_SPEC = sms({
    result: {
      ref: 'requestId',
      error_code: ['error.code', 'results.0.status', 'status'],
      error_message_paths: ['results.0.errorMessage', 'errorMessage', 'error.details', 'message'],
    },
  });
  const AUTH: Partial<ConnectorSpec> = { auth: { type: 'header', name: 'X-Key', value: '${env:FSMS_TEST_KEY}' } };
  let warn: jest.SpyInstance;
  const env = process.env;

  beforeEach(() => {
    process.env = { ...env, FSMS_TEST_KEY: KEY };
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    warn.mockRestore();
    process.env = env;
  });

  const logged = () => warn.mock.calls.map((c: unknown[]) => String(c[0])).join('\n');

  it('200 + FAILED + errorMessage: the business status completes http_200, the masked reason is returned and logged once', async () => {
    const { p, calls } = setup(
      [{ status: 200, body: { requestId: 'req-9', status: 'FAILED', results: [{ phoneNumber: PHONE, status: 'FAILED', errorMessage: 'Sender ID not authorized' }] } }],
      REASON_SPEC,
      AUTH,
    );
    expect(await p.send(PHONE, TEXT, { message_id: MESSAGE_ID })).toEqual({
      status: 'echoue',
      error_code: 'http_200:FAILED',
      error_message: 'Sender ID not authorized',
      retryable: false,
    });
    expect(calls).toHaveLength(1);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(logged()).toBe(`fournisseur: message ${MESSAGE_ID} refuse (http_200:FAILED) motif="Sender ID not authorized"`);
  });

  it('200 without any status: http_200 kept as is, the reason read from the next declared path', async () => {
    const { p } = setup([{ status: 200, body: { success: false, message: 'Unexpected payload' } }], REASON_SPEC, AUTH);
    expect(await p.send(PHONE, TEXT, { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: 'http_200', error_message: 'Unexpected payload', retryable: false });
    expect(logged()).toBe(`fournisseur: message ${MESSAGE_ID} refuse (http_200) motif="Unexpected payload"`);
  });

  it('200 with an empty body: http_200, no reason, still logged with the message id', async () => {
    const { p } = setup([{ status: 200, body: {} }], REASON_SPEC, AUTH);
    expect(await p.send(PHONE, TEXT, { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: 'http_200', retryable: false });
    expect(logged()).toBe(`fournisseur: message ${MESSAGE_ID} refuse (http_200)`);
  });

  it('4xx: the first path holding a short identifier wins (error.code), the reason comes from error.details', async () => {
    const { p } = setup(
      [{ status: 403, body: { success: false, message: 'Forbidden', error: { code: 'SENDER_ID_NOT_ALLOWED', details: 'Sender ID is not approved' } } }],
      REASON_SPEC,
      AUTH,
    );
    expect(await p.send(PHONE, TEXT, { message_id: MESSAGE_ID })).toEqual({
      status: 'echoue',
      error_code: 'http_403:SENDER_ID_NOT_ALLOWED',
      error_message: 'Sender ID is not approved',
      retryable: false,
    });
  });

  it('never logs nor returns the key, the headers, the full number or the text, even when the provider echoes them', async () => {
    const echo = `Rejected ${PHONE} key=${KEY} text="${TEXT}"`;
    const { p, calls } = setup([{ status: 400, body: { error: { code: 'BAD', details: echo } } }], REASON_SPEC, AUTH);
    const res = await p.send(PHONE, TEXT, { message_id: MESSAGE_ID });
    expect(res.error_message).toBe('Rejected <numero> key=<secret> text="<texte>"');
    expect(Object.entries(calls[0].headers).find(([k]) => k.toLowerCase() === 'x-key')?.[1]).toBe(KEY);
    const out = `${logged()}\n${JSON.stringify(res)}`;
    for (const leak of [KEY, PHONE, PHONE.slice(1), '690000001', TEXT, 'X-Key', 'Idempotency-Key']) expect(out).not.toContain(leak);
  });

  it('a temporary failure retried then refused logs only the final outcome; a success logs nothing', async () => {
    const { p } = setup(
      [
        { status: 503, body: { message: 'busy' } },
        { status: 400, body: { error: { code: 'INVALID_PHONE_NUMBER' }, message: 'Invalid request' } },
      ],
      { ...REASON_SPEC, send: { ...REASON_SPEC.send, retry: { max_attempts: 2 } } },
      AUTH,
    );
    expect(await p.send(PHONE, TEXT, { message_id: MESSAGE_ID })).toMatchObject({ error_code: 'http_400:INVALID_PHONE_NUMBER', error_message: 'Invalid request' });
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockClear();
    const ok = setup([ACCEPTED()], REASON_SPEC, AUTH);
    expect(await ok.p.send(PHONE, TEXT, { message_id: MESSAGE_ID })).toEqual({ status: 'envoye', provider_ref: 'req-ok' });
    expect(warn).not.toHaveBeenCalled();
  });

  it('an unknown outcome (unknown_http) also carries its reason', async () => {
    const spec = { ...REASON_SPEC, send: { ...REASON_SPEC.send, unknown_http: [409] } };
    const { p } = setup([{ status: 409, body: { error: { code: 'IDEMPOTENCY_KEY_CONFLICT', details: 'Same key with a different request' } } }], spec, AUTH);
    expect(await p.send(PHONE, TEXT, { message_id: MESSAGE_ID })).toEqual({
      status: 'inconnu',
      error_code: 'http_409:IDEMPOTENCY_KEY_CONFLICT',
      error_message: 'Same key with a different request',
      retryable: false,
    });
  });

  it('without error_message_paths no free-text reason is read nor logged (previous behaviour)', async () => {
    const { p } = setup([{ status: 200, body: { status: 'FAILED', errorMessage: 'texte libre' } }]);
    expect(await p.send(PHONE, TEXT, { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: 'http_200', retryable: false });
    expect(logged()).not.toContain('texte libre');
  });
});

describe('validation of result.error_code (path or list) and result.error_message_paths', () => {
  const base = (result: Record<string, unknown>) => ({ connectors: { fsms: { base_url: 'https://sms.example', sms: { send: { url: '/send', result } } } } });
  const CODE_ERR = 'connectors.fsms.sms.send.result.error_code: chemin texte ou liste de 1 a 10 chemins texte attendu';
  const MSG_ERR = 'connectors.fsms.sms.send.result.error_message_paths: liste de 1 a 10 chemins texte attendue';

  it('accepts a path or a list of paths for error_code, and a list of paths for error_message_paths', () => {
    expect(validateProvidersConfig(base({ error_code: 'error.code' }))).toEqual([]);
    expect(validateProvidersConfig(base({ error_code: ['error.code', 'results.0.status', 'status'], error_message_paths: ['results.0.errorMessage', 'message'] }))).toEqual([]);
  });

  it('refuses empty, too long or non-text lists', () => {
    const many = Array.from({ length: 11 }, (_, i) => `p${i}`);
    expect(validateProvidersConfig(base({ error_code: [], error_message_paths: [] }))).toEqual([CODE_ERR, MSG_ERR]);
    expect(validateProvidersConfig(base({ error_code: ['a', 2], error_message_paths: 'message' }))).toEqual([CODE_ERR, MSG_ERR]);
    expect(validateProvidersConfig(base({ error_code: many, error_message_paths: ['ok', ''] }))).toEqual([CODE_ERR, MSG_ERR]);
    expect(validateProvidersConfig(base({ error_code: ['ok', ''], error_message_paths: many }))).toEqual([CODE_ERR, MSG_ERR]);
  });
});
