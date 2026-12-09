/**
 * IN-EM-01 (D-14, ADR-021): delivery reports of the e-mail channel (`email.dlr`, status `rebondi`) and the message stream chosen by
 * template code (`email.streams`, variable {{stream}}). Generic connector rules (ADR-002): no provider and no country in the code.
 */
import { Logger } from '@nestjs/common';
import { ConnectorEmailProvider } from '../notifications/providers';
import { ConnectorHttp, inspectInbound } from './connector-http';
import { ConnectorConfigError, parseProvidersConfig } from './connector-registry';
import { ConnectorSpec, ProvidersConfig } from './connector.types';
import { validateProvidersConfig, weakInboundSecrets } from './connector.validation';
import { readDeliveryReport } from './dlr';
import { emailStream } from './email-stream';
import { TemplateError } from './template';

const AUTH = { type: 'header', name: 'x-webhook-token', value: '${env:WEBHOOK_TOKEN}' };
const SEND = { url: 'https://mail.example/send', body: { to: '{{to}}', subject: '{{subject}}', text: '{{text}}' } };

const errorsOf = (c: Record<string, unknown>) => validateProvidersConfig({ connectors: { mail: c } }).join('\n');

describe('email.dlr: validation', () => {
  const dlr = { ref: 'MessageID', status: ['Type', 'RecordType'], status_map: { Delivery: 'delivre', HardBounce: 'rebondi', SoftBounce: 'echoue' }, error: 'Type' };

  it('accepts rebondi on the e-mail channel, a list of status paths, and needs inbound_auth', () => {
    expect(validateProvidersConfig({ connectors: { mail: { inbound_auth: AUTH, email: { send: SEND, dlr } } } })).toEqual([]);
    expect(errorsOf({ email: { send: SEND, dlr } })).toContain('connectors.mail.inbound_auth: obligatoire des que le connecteur recoit des appels');
  });

  it('refuses rebondi on SMS and WhatsApp delivery reports (a bounce is an e-mail word)', () => {
    const smsDlr = { ref: 'id', status: 'st', status_map: { BOUNCED: 'rebondi' } };
    const errs = errorsOf({ inbound_auth: AUTH, sms: { send: { url: 'https://h.example/s' }, dlr: smsDlr }, whatsapp: { send: { url: 'https://h.example/w' }, dlr: smsDlr } });
    expect(errs).toContain('connectors.mail.sms.dlr.status_map.BOUNCED: delivre, echoue ou envoye');
    expect(errs).toContain('connectors.mail.whatsapp.dlr.status_map.BOUNCED: delivre, echoue ou envoye');
  });

  it('reports a wrong e-mail status, a missing ref, a bad status path list, a bad error path', () => {
    const bad = { ref: 3, status: [], status_map: { X: 'lu' }, error: 4 };
    const errs = errorsOf({ inbound_auth: AUTH, email: { send: SEND, dlr: bad } });
    expect(errs).toContain('connectors.mail.email.dlr: ref et status requis (status : chemin texte ou liste de 1 a 10 chemins texte)');
    expect(errs).toContain('connectors.mail.email.dlr.status_map.X: delivre, echoue, envoye ou rebondi');
    expect(errs).toContain('connectors.mail.email.dlr.error: chemin texte attendu');
    expect(errorsOf({ inbound_auth: AUTH, email: { send: SEND, dlr: 'x' } })).toContain('connectors.mail.email.dlr: objet attendu');
  });

  it('the SMS delivery report also reads a list of status paths', () => {
    const smsDlr = { ref: 'id', status: ['detail', 'state'], status_map: { OK: 'delivre' } };
    expect(validateProvidersConfig({ connectors: { smsagg: { inbound_auth: AUTH, sms: { send: { url: 'https://h.example/s' }, dlr: smsDlr } } } })).toEqual([]);
  });
});

describe('readDeliveryReport', () => {
  const dlr = { ref: 'MessageID', status: ['Type', 'RecordType'], status_map: { Delivery: 'delivre', HardBounce: 'rebondi', SoftBounce: 'echoue' } as const, error: 'Type' };

  it('first non-empty status path wins; mapped status, reference and error read', () => {
    expect(readDeliveryReport(dlr, { RecordType: 'Delivery', MessageID: 'm1' })).toEqual({ ref: 'm1', raw: 'Delivery', status: 'delivre' });
    expect(readDeliveryReport(dlr, { RecordType: 'Bounce', Type: 'HardBounce', MessageID: 'm2' })).toEqual({ ref: 'm2', raw: 'HardBounce', status: 'rebondi', error: 'HardBounce' });
    expect(readDeliveryReport(dlr, { RecordType: 'Bounce', Type: '', MessageID: 'm3' })).toEqual({ ref: 'm3', raw: 'Bounce' });
  });

  it('unlisted or inherited names are not statuses; a missing reference stays undefined', () => {
    expect(readDeliveryReport(dlr, { RecordType: 'Bounce', Type: 'AutoResponder', MessageID: 'm4' })).toEqual({ ref: 'm4', raw: 'AutoResponder', error: 'AutoResponder' });
    expect(readDeliveryReport(dlr, { Type: 'constructor', MessageID: 'm5' }).status).toBeUndefined();
    expect(readDeliveryReport(dlr, { Type: 'Delivery' }).ref).toBeUndefined();
    expect(readDeliveryReport({ ref: 'id', status: 'st', status_map: { OK: 'delivre' } }, {})).toEqual({ raw: '' });
  });
});

describe('email.streams: validation', () => {
  const send = { ...SEND, body: { ...SEND.body, stream: '{{stream}}' } };

  it('accepts a default stream and streams by template code, literal or ${env:}', () => {
    const streams = { default: 'outbound', by_template: { rappel_email: '${env:REMINDER_STREAM}', alerte: 'rappels' } };
    expect(validateProvidersConfig({ connectors: { mail: { email: { send, streams } } } })).toEqual([]);
  });

  it('{{stream}} without streams, and streams never sent, are refused', () => {
    expect(errorsOf({ email: { send } })).toContain('connectors.mail.email.send: {{stream}} demande email.streams.default');
    expect(errorsOf({ email: { send: SEND, streams: { default: 'outbound' } } })).toContain('connectors.mail.email.streams: {{stream}} absent de ce qui est envoye');
  });

  it('refuses a missing or empty default, a bad template code, an empty or too long stream', () => {
    const errs = errorsOf({ email: { send, streams: { default: '', by_template: { 'Rappel-Email': 'x', ok_code: '', long_code: 'x'.repeat(101) } } } });
    expect(errs).toContain('connectors.mail.email.streams.default: texte de 1 a 100 caracteres');
    expect(errs).toContain('connectors.mail.email.streams.by_template.Rappel-Email: code de gabarit invalide');
    expect(errs).toContain('connectors.mail.email.streams.by_template.ok_code: texte de 1 a 100 caracteres');
    expect(errs).toContain('connectors.mail.email.streams.by_template.long_code: texte de 1 a 100 caracteres');
    expect(errorsOf({ email: { send, streams: 'outbound' } })).toContain('connectors.mail.email.streams: objet { default, by_template } attendu');
    expect(errorsOf({ email: { send, streams: { default: 'o', by_template: [] } } })).toContain('connectors.mail.email.streams.by_template: objet { code: flux } attendu');
  });
});

describe('emailStream', () => {
  const spec = {
    send: SEND,
    streams: { default: 'outbound', by_template: { rappel_email: '${env:REMINDER_STREAM}', alerte: 'rappels' } },
  } as NonNullable<ConnectorSpec['email']>;
  const env = { REMINDER_STREAM: 'rappels-cm' };

  it('a reminder goes on its stream, an authentication e-mail (or no code) on the default one', () => {
    expect(emailStream(spec, 'rappel_email', env)).toBe('rappels-cm');
    expect(emailStream(spec, 'alerte', env)).toBe('rappels');
    for (const code of ['otp_email', 'auth_password_reset', 'auth_email_verify', undefined]) expect(emailStream(spec, code, env)).toBe('outbound');
    // An inherited name is not a template code.
    expect(emailStream(spec, 'constructor', env)).toBe('outbound');
  });

  it('no streams: undefined; a stream variable unset at send time: TemplateError (nothing sent)', () => {
    expect(emailStream({ send: SEND }, 'rappel_email', env)).toBeUndefined();
    expect(() => emailStream(spec, 'rappel_email', {})).toThrow(TemplateError);
  });
});

/** Review IN-EM-01 (5): in production, a shared secret or HMAC key of inbound_auth under 32 characters stops the start-up. */
describe('inbound_auth: secret strength at start-up', () => {
  const cfg = (auth: Record<string, unknown>) => JSON.stringify({ connectors: { mail: { inbound_auth: auth, email: { send: SEND, dlr: { ref: 'id', status: 's', status_map: { OK: 'delivre' } } } } } });
  const strong = 'x'.repeat(32);

  it('production: a short token (value, previous value) of ours is refused, naming the place, never the value', () => {
    const prod = { NODE_ENV: 'production', WEBHOOK_TOKEN: 'court-0123456789' };
    expect(() => parseProvidersConfig(cfg(AUTH), prod, 'providers.json')).toThrow(
      new ConnectorConfigError('providers.json : secret entrant trop court (32 caracteres au moins) : connectors.mail.inbound_auth.value'),
    );
    expect(() => parseProvidersConfig(cfg(AUTH), prod)).not.toThrow(/court-0123456789/);
    const prev = { ...AUTH, previous_value: 'ancien' };
    expect(() => parseProvidersConfig(cfg(prev), { NODE_ENV: 'production', WEBHOOK_TOKEN: strong }, 'p')).toThrow(/connectors\.mail\.inbound_auth\.previous_value/);
  });

  it('production: a short HMAC key (imposed by the provider) only warns, naming the place, never the value; start-up goes on', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const hmac = { type: 'hmac_sha256', header: 'x-sig', secret: '${env:PROVIDER_KEY}' };
      expect(() => parseProvidersConfig(cfg(hmac), { NODE_ENV: 'production', PROVIDER_KEY: 'petite-cle' }, 'p')).not.toThrow();
      expect(warn.mock.calls.map((c: unknown[]) => String(c[0]))).toEqual([
        'p : cle HMAC entrante courte (moins de 32 caracteres, imposee par le fournisseur ?) : connectors.mail.inbound_auth.secret',
      ]);
      warn.mockClear();
      parseProvidersConfig(cfg(hmac), { NODE_ENV: 'production', PROVIDER_KEY: strong }, 'p');
      parseProvidersConfig(cfg(hmac), { NODE_ENV: 'test', PROVIDER_KEY: 'petite-cle' }, 'p');
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });

  it('weakInboundSecrets: a missing variable is left to missingEnv (explicit check, nothing swallowed); tokens and HMAC keys apart', () => {
    const conf = (auth: Record<string, unknown>) => JSON.parse(cfg(auth)) as ProvidersConfig;
    expect(weakInboundSecrets(conf(AUTH), {})).toEqual({ tokens: [], hmac_keys: [] });
    expect(weakInboundSecrets(conf({ ...AUTH, previous_value: 'court' }), { WEBHOOK_TOKEN: strong })).toEqual({ tokens: ['connectors.mail.inbound_auth.previous_value'], hmac_keys: [] });
    expect(weakInboundSecrets(conf({ type: 'hmac_sha512', header: 'x', secret: 'k' }), {})).toEqual({ tokens: [], hmac_keys: ['connectors.mail.inbound_auth.secret'] });
    // The start-up still names the missing variable (missingEnv runs first).
    expect(() => parseProvidersConfig(cfg(AUTH), { NODE_ENV: 'production' }, 'p')).toThrow("p : variables d'environnement absentes : WEBHOOK_TOKEN");
  });

  it('production with 32 characters or more: accepted; development: short secrets still accepted (test fixtures)', () => {
    expect(() => parseProvidersConfig(cfg({ ...AUTH, previous_value: strong }), { NODE_ENV: 'production', WEBHOOK_TOKEN: strong })).not.toThrow();
    expect(() => parseProvidersConfig(cfg(AUTH), { NODE_ENV: 'test', WEBHOOK_TOKEN: 'court' })).not.toThrow();
  });
});

/** Review IN-EM-01 (9): during a rotation the previous token is accepted too, in constant time; never for HMAC. */
describe('inbound_auth: previous value during a rotation', () => {
  it('header and query accept value or previous_value; anything else is refused', () => {
    const env = process.env;
    process.env = { ...env, NEW_TOKEN: 'nouveau-jeton', OLD_TOKEN: 'ancien-jeton' };
    try {
      const auth = { type: 'header' as const, name: 'x-webhook-token', value: '${env:NEW_TOKEN}', previous_value: '${env:OLD_TOKEN}' };
      const check = (v?: string) => inspectInbound(auth, { headers: v === undefined ? {} : { 'x-webhook-token': v }, query: {}, rawBody: Buffer.from('{}') }).ok;
      expect([check('nouveau-jeton'), check('ancien-jeton'), check('autre'), check('')]).toEqual([true, true, false, false]);
      const q = { type: 'query' as const, name: 't', value: '${env:NEW_TOKEN}', previous_value: '${env:OLD_TOKEN}' };
      expect(inspectInbound(q, { headers: {}, query: { t: 'ancien-jeton' }, rawBody: Buffer.from('{}') }).ok).toBe(true);
    } finally {
      process.env = env;
    }
  });

  it('previous_value must be text, and only for header or query', () => {
    expect(errorsOf({ inbound_auth: { ...AUTH, previous_value: 3 }, email: { send: SEND } })).toContain('connectors.mail.inbound_auth.previous_value: texte attendu');
    const hmac = { type: 'hmac_sha256', header: 'x-sig', secret: 'k', previous_value: 'y' };
    expect(errorsOf({ inbound_auth: hmac, email: { send: SEND } })).toContain('connectors.mail.inbound_auth.previous_value: seulement pour header ou query');
  });
});

/** Q-D14-IN-02 (TRANCHEE): a refusal at send time whose code says the address is dead is journaled "rebondi", not "echoue". */
describe('email.bounce_codes', () => {
  it('validation: 1 to 20 journal codes http_<status>[:<provider code>]', () => {
    expect(validateProvidersConfig({ connectors: { mail: { email: { send: SEND, bounce_codes: ['http_422:406', 'http_410'] } } } })).toEqual([]);
    for (const bad of [[], 'http_422:406', ['422:406'], ['http_42:406'], ['http_422:'], Array(21).fill('http_422:406')])
      expect(errorsOf({ email: { send: SEND, bounce_codes: bad } })).toContain('connectors.mail.email.bounce_codes: liste de 1 a 20 codes http_<statut>[:<code>]');
  });

  it('a listed definitive refusal becomes "rebondi" (not retryable); other refusals and temporary failures are unchanged', async () => {
    const fetchFn = jest.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ ErrorCode: 406 }), { status: 422 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ErrorCode: 300 }), { status: 422 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ErrorCode: 406 }), { status: 500 }));
    const spec = { send: { ...SEND, result: { error_code: 'ErrorCode' } }, bounce_codes: ['http_422:406'] };
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const p = new ConnectorEmailProvider(new ConnectorHttp('mail', { email: spec }, fetchFn), spec, 'no-reply@exemple.cm');
      const msg = { to: 'a@exemple.cm', subject: 's', text: 't' };
      expect(await p.send(msg)).toMatchObject({ status: 'rebondi', error_code: 'http_422:406', retryable: false });
      expect(await p.send(msg)).toMatchObject({ status: 'echoue', error_code: 'http_422:300' });
      expect(await p.send(msg)).toMatchObject({ status: 'echoue', error_code: 'http_500:406', retryable: true });
    } finally {
      warn.mockRestore();
    }
  });
});
