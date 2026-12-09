/**
 * Postmark model (infra/providers/modeles/postmark.json), e-mail channel of the generic connector (ADR-002): it passes the start-up
 * validation, and it sends e-mails correctly against a LOCAL fake HTTP server reproducing the documented answers (200 ErrorCode 0,
 * 422 ErrorCode 300/406/412, 401 ErrorCode 10, 429, 500, and a 200 whose ErrorCode is not 0). No call ever reaches
 * api.postmarkapp.com: the base URL is replaced by 127.0.0.1 and the token is fake.
 */
import { readFileSync } from 'fs';
import { createServer, IncomingMessage, Server, ServerResponse } from 'http';
import { AddressInfo } from 'net';
import { resolve } from 'path';
import { Logger } from '@nestjs/common';
import { emailProviderFor } from '../modules';
import { ConnectorEmailProvider, SimulatorEmailProvider, SimulatorSmsProvider } from '../notifications/providers';
import { ConnectorConfigError, ConnectorRegistry, parseProvidersConfig } from './connector-registry';
import { ConnectorSpec, ProvidersConfig } from './connector.types';
import { sendBudgetMs } from './send-policy';
import { envRefs } from './template';
import { inspectInbound } from './connector-http';
import { readDeliveryReport } from './dlr';

const MODEL_PATH = resolve(__dirname, '../../../../infra/providers/modeles/postmark.json');
const FIXTURES = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/postmark.responses.json'), 'utf8')) as Record<string, { status: number; body: unknown }>;
const FAKE_TOKEN = 'jeton-factice-de-test-0000';
const FAKE_WEBHOOK_TOKEN = 'jeton-webhook-factice-de-test-0000000000';
const REMINDER_STREAM = 'rappels-test';
/** The three variables of the model (values fake): server token, webhook token, reminders stream. */
const ENV = { POSTMARK_SERVER_TOKEN: FAKE_TOKEN, POSTMARK_WEBHOOK_TOKEN: FAKE_WEBHOOK_TOKEN, POSTMARK_REMINDER_STREAM: REMINDER_STREAM };
const WEBHOOKS = JSON.parse(readFileSync(resolve(__dirname, 'fixtures/postmark.webhooks.json'), 'utf8')) as Record<string, Record<string, unknown>>;
const MESSAGE_ID = '5e2a7c91-3b4d-4f60-a8e1-2c3d4e5f6a7b';
const TO = 'eleveur@exemple.cm';

interface Model {
  template: { code: string; hosts: string[]; callbacks: string[]; docs_url: string; docs_read_at: string; notes: string[] };
  fields: Array<{ name: string; kind: string; env: string }>;
  secret_paths: string[];
  descriptor: ConnectorSpec;
}

const model = JSON.parse(readFileSync(MODEL_PATH, 'utf8')) as Model;

function config(descriptor: ConnectorSpec = model.descriptor): string {
  const cfg: ProvidersConfig = { connectors: { postmark: descriptor }, routing: { email: 'postmark' } };
  return JSON.stringify(cfg);
}

describe('Postmark model: start-up validation', () => {
  it('passes the connector validation with the token in the environment; summary shows the e-mail channel', () => {
    const cfg = parseProvidersConfig(config(), ENV, MODEL_PATH);
    expect(cfg.routing?.email).toBe('postmark');
    expect(new ConnectorRegistry(cfg).summary()).toEqual([{ name: 'postmark', label: 'Postmark (e-mail)', channels: ['email'], routed_for: ['email'] }]);
  });

  it('refuses to start without its variables, naming the variables only', () => {
    expect(() => parseProvidersConfig(config(), {}, 'providers.json')).toThrow(
      new ConnectorConfigError("providers.json : variables d'environnement absentes : POSTMARK_REMINDER_STREAM, POSTMARK_SERVER_TOKEN, POSTMARK_WEBHOOK_TOKEN"),
    );
    const noWebhook = { POSTMARK_SERVER_TOKEN: FAKE_TOKEN, POSTMARK_REMINDER_STREAM: REMINDER_STREAM };
    expect(() => parseProvidersConfig(config(), noWebhook, 'providers.json')).toThrow(new ConnectorConfigError("providers.json : variables d'environnement absentes : POSTMARK_WEBHOOK_TOKEN"));
  });

  it('holds no secret: the tokens and the stream are only ${env:} references; tokens declared as secret fields', () => {
    expect(model.descriptor.email?.send.headers?.['X-Postmark-Server-Token']).toBe('${env:POSTMARK_SERVER_TOKEN}');
    expect(model.descriptor.inbound_auth).toEqual({ type: 'header', name: 'X-RecallFarm-Webhook-Token', value: '${env:POSTMARK_WEBHOOK_TOKEN}' });
    expect([...envRefs(model)].sort()).toEqual(['POSTMARK_REMINDER_STREAM', 'POSTMARK_SERVER_TOKEN', 'POSTMARK_WEBHOOK_TOKEN']);
    expect(model.fields).toEqual([
      expect.objectContaining({ name: 'server_token', kind: 'secret', env: 'POSTMARK_SERVER_TOKEN' }),
      expect.objectContaining({ name: 'webhook_token', kind: 'secret', env: 'POSTMARK_WEBHOOK_TOKEN' }),
      expect.objectContaining({ name: 'reminder_stream', kind: 'param', env: 'POSTMARK_REMINDER_STREAM' }),
    ]);
    expect(model.secret_paths).toEqual(['email.send.headers.X-Postmark-Server-Token', 'inbound_auth.value']);
  });

  it('cites the official pages read, one host, the delivery report callback; sender in the file, not in the code', () => {
    expect(model.template.docs_url).toBe('https://postmarkapp.com/developer/api/email-api');
    const notes = model.template.notes.join(' ');
    for (const page of ['api/overview', 'webhooks/webhooks-overview', 'webhooks/delivery-webhook', 'webhooks/bounce-webhook', 'webhooks/spam-complaint-webhook', 'api/bounce-api', 'api/webhooks-api', 'api/message-streams-api'])
      expect(notes).toContain(`https://postmarkapp.com/developer/${page}`);
    expect(model.template.hosts).toEqual(['api.postmarkapp.com']);
    expect(model.template.callbacks).toEqual(['dlr']);
    expect(model.descriptor.base_url).toBe('https://api.postmarkapp.com');
    expect(model.descriptor.email?.from).toBe('no-reply@recallfarm.com');
  });

  it('the documented example (providers.example.json) carries exactly the model descriptor', () => {
    const example = JSON.parse(readFileSync(resolve(__dirname, '../../../../infra/providers/providers.example.json'), 'utf8')) as ProvidersConfig;
    expect(example.connectors.postmark).toEqual(model.descriptor);
    expect(example.routing?.email).toBe('postmark');
  });

  it('bounce_codes: only the refusal 422 / ErrorCode 406 (inactive recipient) is a bounce at send time', () => {
    expect(model.descriptor.email?.bounce_codes).toEqual(['http_422:406']);
  });

  it('no immediate retry (Postmark documents no idempotency key) and one 10 s attempt within the 30 s budget', () => {
    expect(model.descriptor.email?.send.retry).toBeUndefined();
    expect(sendBudgetMs(model.descriptor.email!.send)).toBe(10_000);
  });

  it('success = HTTP 200 and ErrorCode 0; reference MessageID; code ErrorCode; reason Message', () => {
    expect(model.descriptor.email?.send.success).toEqual({ http: [200], path: 'ErrorCode', equals: [0] });
    expect(model.descriptor.email?.send.result).toEqual({ ref: 'MessageID', error_code: ['ErrorCode'], error_message_paths: ['Message'] });
  });
});

describe('E-mail channel: validation and adapter selection', () => {
  const env = ENV;
  const withEmail = (email: unknown, routing: Record<string, string> = { email: 'postmark' }) =>
    JSON.stringify({ connectors: { postmark: { base_url: 'https://api.postmarkapp.com', email } }, routing });

  it('refuses SMS-only result paths, a bad sender, a missing request', () => {
    const bad = { ...model.descriptor.email, from: 'RecallFarm <no-reply@recallfarm.com>', send: { ...model.descriptor.email!.send, result: { ref: 'MessageID', segments: 'x', cost_minor: 'y', currency: 'z' } } };
    expect(() => parseProvidersConfig(withEmail(bad), env)).toThrow(/email\.send\.result\.segments: sans objet pour un e-mail/);
    expect(() => parseProvidersConfig(withEmail(bad), env)).toThrow(/email\.send\.result\.cost_minor/);
    expect(() => parseProvidersConfig(withEmail(bad), env)).toThrow(/email\.from: adresse e-mail simple attendue/);
    expect(() => parseProvidersConfig(withEmail({}), env)).toThrow(/email\.send: requete requise/);
    expect(() => parseProvidersConfig(withEmail('x'), env)).toThrow(/connectors\.postmark\.email: objet attendu/);
  });

  it('a retry on the e-mail channel needs {{message_id}} in what is sent, as for SMS', () => {
    const send = { ...model.descriptor.email!.send, body: { To: '{{to}}', Subject: '{{subject}}', TextBody: '{{text}}' }, retry: { max_attempts: 2 } };
    expect(() => parseProvidersConfig(withEmail({ send, idempotent: true }), env)).toThrow(/email\.send\.retry: \{\{message_id\}\} requis/);
  });

  it('a retry on the e-mail channel is refused without an explicit "idempotent": true (an e-mail retried can arrive twice)', () => {
    const send = { ...model.descriptor.email!.send, retry: { max_attempts: 2 } };
    const streams = model.descriptor.email!.streams;
    expect(() => parseProvidersConfig(withEmail({ streams, send }), env)).toThrow(/email\.send\.retry: refuse sans "idempotent": true/);
    expect(() => parseProvidersConfig(withEmail({ streams, send, idempotent: false }), env)).toThrow(/refuse sans "idempotent": true/);
    expect(() => parseProvidersConfig(withEmail({ streams, send, idempotent: 'oui' }), env)).toThrow(/email\.idempotent: booleen attendu/);
    expect(() => parseProvidersConfig(withEmail({ streams, send, idempotent: true }), env)).not.toThrow();
  });

  it('the e-mail template must send {{to}}, {{subject}} and {{text}} (url, headers or emitted body)', () => {
    const send = { ...model.descriptor.email!.send, body: { From: '{{from}}', TextBody: '{{text}}' } };
    expect(() => parseProvidersConfig(withEmail({ send }), env)).toThrow(/email\.send: \{\{to\}\} requis/);
    expect(() => parseProvidersConfig(withEmail({ send }), env)).toThrow(/email\.send: \{\{subject\}\} requis/);
    // A GET body is never sent: the variables there do not count.
    const get = { ...model.descriptor.email!.send, method: 'GET' };
    expect(() => parseProvidersConfig(withEmail({ send: get }), env)).toThrow(/email\.send: \{\{text\}\} requis/);
  });

  it('EMAIL_PROVIDER not connector in production: the simulator, with one error at start-up; it never keeps bodies there', () => {
    const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const nodeEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      const p = emailProviderFor(ConnectorRegistry.empty(), { emailProvider: 'simulator', emailFrom: '' });
      expect(p).toBeInstanceOf(SimulatorEmailProvider);
      expect(p.storesBody).toBe(false);
      expect(new SimulatorSmsProvider().storesBody).toBe(false);
      expect(errors.mock.calls.map((c: unknown[]) => String(c[0]))).toEqual([
        "EMAIL_PROVIDER n'est pas connector en production : aucun e-mail ne part, les codes demandes par e-mail sont des leurres",
      ]);
      process.env.NODE_ENV = 'test';
      expect(new SimulatorEmailProvider().storesBody).toBe(true);
      expect(new SimulatorSmsProvider().storesBody).toBe(true);
    } finally {
      process.env.NODE_ENV = nodeEnv;
      errors.mockRestore();
    }
  });

  it('routing.email must name a connector that declares "email"', () => {
    expect(() => parseProvidersConfig(withEmail(model.descriptor.email, { email: 'absent' }), env)).toThrow(/routing\.email: connecteur "absent" inconnu/);
    const smsOnly = JSON.stringify({ connectors: { x: { base_url: 'https://h.example', sms: { send: { url: '/s' } } } }, routing: { email: 'x' } });
    expect(() => parseProvidersConfig(smsOnly, env)).toThrow(/routing\.email: le connecteur "x" ne declare pas "email"/);
  });

  it('EMAIL_PROVIDER=simulator (default): the simulator', () => {
    expect(emailProviderFor(ConnectorRegistry.empty(), { emailProvider: 'simulator', emailFrom: '' })).toBeInstanceOf(SimulatorEmailProvider);
  });

  it('EMAIL_PROVIDER=connector: fails fast without routing.email, or without a sender (email.from or EMAIL_FROM)', () => {
    expect(() => emailProviderFor(ConnectorRegistry.empty(), { emailProvider: 'connector', emailFrom: '' })).toThrow(/routing\.email absent/);
    const noFrom = { ...model.descriptor, email: { send: model.descriptor.email!.send, streams: model.descriptor.email!.streams } };
    const reg = new ConnectorRegistry(parseProvidersConfig(config(noFrom), env));
    expect(() => emailProviderFor(reg, { emailProvider: 'connector', emailFrom: '' })).toThrow(/expediteur absent \(connectors\.postmark\.email\.from ou EMAIL_FROM\)/);
    const p = emailProviderFor(reg, { emailProvider: 'connector', emailFrom: 'contact@recallfarm.com' });
    expect(p).toBeInstanceOf(ConnectorEmailProvider);
    expect(p.name).toBe('postmark');
    expect(p.storesBody).toBe(false);
    expect(p.attemptMs).toBe(10_000);
  });
});

interface Received {
  method?: string;
  url?: string;
  headers: IncomingMessage['headers'];
  body: unknown;
}

describe('Postmark model against a local fake server', () => {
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
        res.writeHead(fx.status, { 'content-type': 'application/json' }).end(JSON.stringify(fx.body));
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
    process.env = { ...env, ...ENV };
  });
  afterAll(() => {
    process.env = env;
  });

  function provider(fromEnv = '') {
    const cfg = parseProvidersConfig(config({ ...model.descriptor, base_url: base }), ENV);
    const sleeps: number[] = [];
    const p = emailProviderFor(new ConnectorRegistry(cfg), { emailProvider: 'connector', emailFrom: fromEnv });
    return { p, sleeps };
  }

  const MSG = { to: TO, subject: 'Votre code RecallFarm', text: "RecallFarm : votre code de connexion est 482913. Il expire dans 10 minutes. Si vous n'avez rien demandé, ignorez ce message." };

  it('200 ErrorCode 0: sends token, Accept and the documented body; records MessageID', async () => {
    queue.push('accepted');
    const { p } = provider('ignore@recallfarm.com');
    expect(await p.send(MSG, { message_id: MESSAGE_ID })).toEqual({ status: 'envoye', provider_ref: '0a129aee-e1cd-480d-b08d-4f48548ff48d' });
    expect(received).toHaveLength(1);
    const r = received[0];
    expect(r.method).toBe('POST');
    expect(r.url).toBe('/email');
    expect(r.headers['x-postmark-server-token']).toBe(FAKE_TOKEN);
    expect(r.headers.accept).toBe('application/json');
    expect(r.headers['content-type']).toBe('application/json');
    // email.from of the connector wins over EMAIL_FROM.
    expect(r.body).toEqual({ From: 'no-reply@recallfarm.com', To: TO, Subject: MSG.subject, TextBody: MSG.text, MessageStream: 'outbound', TrackLinks: 'None', Metadata: { message_id: MESSAGE_ID } });
  });

  it.each([
    ['invalid_request', 'http_422:300', "Invalid 'To' address: 'e***@e***'."],
    ['pending_approval', 'http_422:412', "While your account is pending approval, all recipient addresses must share the same domain as the 'From' address."],
    ['bad_token', 'http_401:10', 'Request does not contain a valid Server token.'],
    ['ok_http_with_error', 'http_200:300', 'Zero recipients specified'],
  ])('%s: definitive refusal with its code and reason, sent once', async (fixture, code, reason) => {
    queue.push(fixture);
    const { p } = provider();
    expect(await p.send(MSG, { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: code, error_message: reason, retryable: false });
    expect(received).toHaveLength(1);
  });

  it('406 inactive recipient: "rebondi" (Q-D14-IN-02, address deactivated at Postmark), the address in the reason is masked', async () => {
    queue.push('inactive_recipient');
    const { p } = provider();
    const res = await p.send(MSG, { message_id: MESSAGE_ID });
    expect(res).toMatchObject({ status: 'rebondi', error_code: 'http_422:406', retryable: false });
    expect(res.error_message).toContain('Found inactive addresses: e***@e***.cm.');
    expect(res.error_message).not.toContain(TO);
    expect([...(res.error_message ?? '')].length).toBeLessThanOrEqual(200);
  });

  it.each([
    ['rate_limited', 'http_429:429'],
    ['server_error', 'http_500:500'],
  ])('%s: temporary failure, reported retryable, never retried at once (no idempotency key at Postmark)', async (fixture, code) => {
    queue.push(fixture, 'accepted');
    const { p } = provider();
    expect(await p.send(MSG, { message_id: MESSAGE_ID })).toMatchObject({ status: 'echoue', error_code: code, retryable: true });
    expect(received).toHaveLength(1);
  });

  it('one log line for a refusal: message id, code, masked reason; never the token, the address nor the code sent', async () => {
    queue.push('inactive_recipient');
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const { p } = provider();
      await p.send(MSG, { message_id: MESSAGE_ID });
      const lines = warn.mock.calls.map((c: unknown[]) => String(c[0]));
      expect(lines).toHaveLength(1);
      // Logged under the e-mail connector context, not the SMS one.
      expect(warn.mock.contexts[0]).toMatchObject({ context: 'EmailConnector' });
      expect(lines[0]).toMatch(new RegExp(`^postmark: message ${MESSAGE_ID} refuse \\(http_422:406\\) motif=`));
      for (const leak of [FAKE_TOKEN, TO, '482913']) expect(lines.join(' | ')).not.toContain(leak);
    } finally {
      warn.mockRestore();
    }
  });
  it.each([
    ['rappel_email', REMINDER_STREAM],
    ['alerte', REMINDER_STREAM],
    ['otp_email', 'outbound'],
    ['auth_password_reset', 'outbound'],
    ['auth_email_verify', 'outbound'],
  ])('template %s leaves on the stream %s (reminders apart from authentication e-mails, revue M-3)', async (code, stream) => {
    queue.push('accepted');
    const { p } = provider();
    expect(await p.send({ ...MSG, template_code: code }, { message_id: MESSAGE_ID })).toMatchObject({ status: 'envoye' });
    expect(received).toHaveLength(1);
    expect(received[0].body).toMatchObject({ MessageStream: stream, Metadata: { message_id: MESSAGE_ID } });
  });

  it('reminders stream variable unset at send time: nothing sent, failed "template", not retryable', async () => {
    queue.push('accepted');
    const { p } = provider();
    const errors = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const saved = process.env.POSTMARK_REMINDER_STREAM;
    try {
      delete process.env.POSTMARK_REMINDER_STREAM;
      expect(await p.send({ ...MSG, template_code: 'rappel_email' }, { message_id: MESSAGE_ID })).toEqual({ status: 'echoue', error_code: 'template', retryable: false });
      expect(received).toHaveLength(0);
      expect(errors.mock.calls.map((c: unknown[]) => String(c[0]))).toEqual(["postmark: gabarit d'envoi invalide (variable d'environnement POSTMARK_REMINDER_STREAM absente)"]);
    } finally {
      process.env.POSTMARK_REMINDER_STREAM = saved;
      errors.mockRestore();
    }
  });
});

/** IN-EM-01: Postmark webhooks (Delivery, Bounce, SpamComplaint) read through the model's `email.dlr` and checked by `inbound_auth`. */
describe('Postmark model: webhooks', () => {
  const dlr = model.descriptor.email!.dlr!;

  it.each([
    ['delivery', 'delivre', undefined],
    ['hard_bounce', 'rebondi', 'HardBounce'],
    ['spam_complaint', 'rebondi', 'SpamComplaint'],
    ['soft_bounce', 'echoue', 'SoftBounce'],
  ])('%s -> %s on the row of its MessageID', (fixture, status, error) => {
    const body = WEBHOOKS[fixture];
    expect(readDeliveryReport(dlr, body)).toEqual({ ref: body.MessageID, raw: error ?? 'Delivery', status, ...(error ? { error } : {}) });
  });

  it.each(['transient', 'auto_responder'])('%s: no status (not final, or not a failure): acknowledged, nothing written, no fallback', (fixture) => {
    expect(readDeliveryReport(dlr, WEBHOOKS[fixture]).status).toBeUndefined();
  });

  it('maps only documented Postmark types: definitive bounces and complaints -> rebondi, final failures -> echoue; temporary ones unlisted', () => {
    expect(dlr.ref).toBe('MessageID');
    expect(dlr.status).toEqual(['Type', 'RecordType']);
    expect(dlr.error).toBe('Type');
    expect(dlr.status_map).toEqual({
      Delivery: 'delivre',
      HardBounce: 'rebondi',
      BadEmailAddress: 'rebondi',
      SpamComplaint: 'rebondi',
      ManuallyDeactivated: 'rebondi',
      SoftBounce: 'echoue',
      Blocked: 'echoue',
      DMARCPolicy: 'echoue',
      SMTPApiError: 'echoue',
      TemplateRenderingFailed: 'echoue',
    });
    for (const unlisted of ['Transient', 'DnsError', 'AutoResponder', 'Unknown', 'Unsubscribe', 'Subscribe', 'Open', 'Click', 'SubscriptionChange'])
      expect(Object.hasOwn(dlr.status_map, unlisted)).toBe(false);
  });

  it('webhook token checked in constant time from the environment; wrong, missing or other header refused', () => {
    const env = process.env;
    process.env = { ...env, ...ENV };
    try {
      const raw = Buffer.from(JSON.stringify(WEBHOOKS.delivery));
      const check = (headers: Record<string, string>) => inspectInbound(model.descriptor.inbound_auth, { headers, query: {}, rawBody: raw }).ok;
      expect(check({ 'x-recallfarm-webhook-token': FAKE_WEBHOOK_TOKEN })).toBe(true);
      expect(check({ 'x-recallfarm-webhook-token': `${FAKE_WEBHOOK_TOKEN}x` })).toBe(false);
      expect(check({ 'x-recallfarm-webhook-token': FAKE_TOKEN })).toBe(false);
      expect(check({ 'x-postmark-server-token': FAKE_WEBHOOK_TOKEN })).toBe(false);
      expect(check({})).toBe(false);
    } finally {
      process.env = env;
    }
  });
});
