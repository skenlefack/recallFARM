/**
 * IN-EM-01 (D-14, ADR-021): delivery reports of the e-mail channel (`email.dlr`, status `rebondi`) and the message stream chosen by
 * template code (`email.streams`, variable {{stream}}). Generic connector rules (ADR-002): no provider and no country in the code.
 */
import { ConnectorSpec } from './connector.types';
import { validateProvidersConfig } from './connector.validation';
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
