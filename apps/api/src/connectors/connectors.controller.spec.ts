import { Logger } from '@nestjs/common';
import { createHmac } from 'crypto';
import type { Response } from 'express';
import { BillingService } from '../billing/billing.service';
import { KvService } from '../common/kv.service';
import { InboundService } from '../notifications/inbound.service';
import { MessagingService } from '../notifications/messaging.service';
import { UssdSessionService } from '../notifications/ussd-session.service';
import { ConnectorRegistry } from './connector-registry';
import { ConnectorsController } from './connectors.controller';

/** Anti-replay without losing a legitimate retry (M2, revue P1.1-P1.2-integrations). */
describe('ConnectorsController: signed calls and replays', () => {
  const registry = new ConnectorRegistry({
    connectors: {
      sig: {
        inbound_auth: { type: 'hmac_sha256', header: 'x-sig', secret: 'k', timestamp_header: 'x-ts', signed_payload: '{{timestamp}}.{{body}}' },
        sms: { send: { url: 'https://h.example/s' }, inbound: { from: 'from', text: 'text' }, dlr: { ref: 'id', status: 'st', status_map: { OK: 'delivre' } } },
        ussd: { inbound: { session_id: 'sid', phone: 'p', text: 't' }, response: { type: 'text' } },
        payment: {
          initiate: { url: 'https://h.example/c', result: { ref: 'id' } },
          webhook: { payment_id: 'ref', status: 'status', status_map: { OK: 'confirme' }, ack: { ok: 1 } },
        },
      },
    },
  });

  function signedReq(body: Record<string, unknown>) {
    const raw = JSON.stringify(body);
    const ts = String(Math.floor(Date.now() / 1000));
    const sig = createHmac('sha256', 'k').update(`${ts}.${raw}`).digest('hex');
    return { method: 'POST', headers: { 'x-ts': ts, 'x-sig': sig }, query: {}, rawBody: Buffer.from(raw) } as never;
  }

  function controller() {
    const billing = { applyResult: jest.fn().mockRejectedValueOnce(new Error('base indisponible')).mockResolvedValue({ status: 'confirme' }) };
    const messaging = { applyDeliveryReport: jest.fn().mockResolvedValue(1) };
    const inbound = { handleSms: jest.fn().mockResolvedValue({ handled: true }) };
    const sessions = { hop: jest.fn().mockResolvedValue({ text: 'Menu', end: false }), current: jest.fn().mockResolvedValue({ text: 'Menu', end: false }) };
    const c = new ConnectorsController(
      registry,
      inbound as unknown as InboundService,
      messaging as unknown as MessagingService,
      billing as unknown as BillingService,
      sessions as unknown as UssdSessionService,
      new KvService(),
    );
    return { c, billing, messaging, inbound, sessions };
  }

  it('a failed webhook releases its signature: the identical retry is processed; a later replay gets the ack only', async () => {
    const { c, billing } = controller();
    const body = { ref: '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', status: 'OK' };
    const req = signedReq(body);
    await expect(c.payment('sig', req, body)).rejects.toThrow('base indisponible');
    expect(await c.payment('sig', req, body)).toEqual({ ok: 1 });
    expect(await c.payment('sig', req, body)).toEqual({ ok: 1 });
    expect(billing.applyResult).toHaveBeenCalledTimes(2);
  });

  it('replayed SMS, DLR and USSD calls are answered without a second processing', async () => {
    const { c, inbound, messaging, sessions } = controller();
    const sms = { from: '+237690000001', text: 'OK 1234' };
    const smsReq = signedReq(sms);
    expect(await c.inboundSms('sig', smsReq, sms)).toEqual({ handled: true });
    expect(await c.inboundSms('sig', smsReq, sms)).toEqual({ handled: false, duplicate: true });
    expect(inbound.handleSms).toHaveBeenCalledTimes(1);
    const dlr = { id: 'M1', st: 'OK' };
    const dlrReq = signedReq(dlr);
    expect(await c.dlr('sig', dlrReq, dlr)).toEqual({ received: true, applied: true });
    expect(await c.dlr('sig', dlrReq, dlr)).toEqual({ received: true, applied: false, duplicate: true });
    expect(messaging.applyDeliveryReport).toHaveBeenCalledTimes(1);
    const hop = { sid: 's', p: '+237690000001', t: '' };
    const hopReq = signedReq(hop);
    const res = { setHeader: jest.fn(), type: jest.fn() } as unknown as Response;
    expect(await c.ussd('sig', hopReq, hop, res)).toBe('CON Menu');
    expect(await c.ussd('sig', hopReq, hop, res)).toBe('CON Menu');
    expect(sessions.hop).toHaveBeenCalledTimes(1);
    expect(sessions.current).toHaveBeenCalledTimes(1);
  });

  it('a call refused by validation leaves no claim behind', async () => {
    const { c, inbound } = controller();
    const bad = { text: 'OK 1234' };
    const req = signedReq(bad);
    await expect(c.inboundSms('sig', req, bad)).rejects.toMatchObject({ status: 422 });
    await expect(c.inboundSms('sig', req, bad)).rejects.toMatchObject({ status: 422 });
    expect(inbound.handleSms).not.toHaveBeenCalled();
  });
});

/** IN-EM-01 (D-14): e-mail delivery reports on /v1/connectors/:name/dlr?channel=email, shared-secret header checked in constant time. */
describe('ConnectorsController: e-mail delivery reports', () => {
  const env = process.env;
  beforeAll(() => {
    process.env = { ...env, MAIL_WEBHOOK_TOKEN: 'jeton-webhook-factice-0001' };
  });
  afterAll(() => {
    process.env = env;
  });

  const registry = new ConnectorRegistry({
    connectors: {
      mail: {
        inbound_auth: { type: 'header', name: 'x-webhook-token', value: '${env:MAIL_WEBHOOK_TOKEN}' },
        email: {
          send: { url: 'https://mail.example/send', body: { to: '{{to}}', subject: '{{subject}}', text: '{{text}}' } },
          dlr: { ref: 'MessageID', status: ['Type', 'RecordType'], status_map: { Delivery: 'delivre', HardBounce: 'rebondi', SoftBounce: 'echoue' }, error: 'Type' },
        },
        sms: { send: { url: 'https://mail.example/sms' }, dlr: { ref: 'id', status: 'st', status_map: { OK: 'delivre' } } },
      },
    },
  });
  const req = (token = 'jeton-webhook-factice-0001') => ({ method: 'POST', headers: { 'x-webhook-token': token }, query: {}, rawBody: Buffer.from('{}') }) as never;

  function controller(applied = 1) {
    const messaging = { applyDeliveryReport: jest.fn().mockResolvedValue(applied) };
    const c = new ConnectorsController(
      registry,
      {} as InboundService,
      messaging as unknown as MessagingService,
      {} as BillingService,
      {} as UssdSessionService,
      new KvService(),
    );
    return { c, messaging };
  }

  it('a hard bounce is applied as "rebondi" on the e-mail channel with its type as error code', async () => {
    const { c, messaging } = controller();
    const body = { RecordType: 'Bounce', Type: 'HardBounce', MessageID: 'pm-1' };
    expect(await c.dlr('mail', req(), body, 'email')).toEqual({ received: true, applied: true });
    expect(messaging.applyDeliveryReport).toHaveBeenCalledWith('mail', 'email', 'pm-1', 'rebondi', 'HardBounce');
  });

  it('a delivery is "delivre"; an unlisted bounce type is acknowledged and ignored', async () => {
    const { c, messaging } = controller();
    expect(await c.dlr('mail', req(), { RecordType: 'Delivery', MessageID: 'pm-2' }, 'email')).toEqual({ received: true, applied: true });
    expect(messaging.applyDeliveryReport).toHaveBeenCalledWith('mail', 'email', 'pm-2', 'delivre', undefined);
    expect(await c.dlr('mail', req(), { RecordType: 'Bounce', Type: 'AutoResponder', MessageID: 'pm-3' }, 'email')).toEqual({ received: true, applied: false });
    expect(messaging.applyDeliveryReport).toHaveBeenCalledTimes(1);
  });

  it('a wrong or missing secret gets 401 and nothing is applied; a missing reference gets 422', async () => {
    const { c, messaging } = controller();
    await expect(c.dlr('mail', req('jeton-webhook-factice-0002'), { RecordType: 'Delivery', MessageID: 'pm-4' }, 'email')).rejects.toMatchObject({ status: 401 });
    const noHeader = { method: 'POST', headers: {}, query: {}, rawBody: Buffer.from('{}') } as never;
    await expect(c.dlr('mail', noHeader, { RecordType: 'Delivery', MessageID: 'pm-4' }, 'email')).rejects.toMatchObject({ status: 401 });
    await expect(c.dlr('mail', req(), { RecordType: 'Delivery' }, 'email')).rejects.toMatchObject({ status: 422 });
    expect(messaging.applyDeliveryReport).not.toHaveBeenCalled();
  });

  it('channels stay apart: without ?channel the SMS mapping is used; a connector without e-mail reports gets 404', async () => {
    const { c, messaging } = controller();
    expect(await c.dlr('mail', req(), { id: 'sms-1', st: 'OK' })).toEqual({ received: true, applied: true });
    expect(messaging.applyDeliveryReport).toHaveBeenCalledWith('mail', 'sms', 'sms-1', 'delivre', undefined);
    const smsOnly = new ConnectorsController(
      new ConnectorRegistry({ connectors: { sms1: { inbound_auth: { type: 'header', name: 'x-webhook-token', value: 'jeton-webhook-factice-0001' }, sms: { send: { url: 'https://h.example/s' } } } } }),
      {} as InboundService,
      messaging as unknown as MessagingService,
      {} as BillingService,
      {} as UssdSessionService,
      new KvService(),
    );
    await expect(smsOnly.dlr('sms1', req(), { MessageID: 'x' }, 'email')).rejects.toMatchObject({ status: 404 });
  });
});

/** Review IN-EM-01 (4, 7): e-mail reports only by POST; a report matching no journaled message is logged. */
describe('ConnectorsController: e-mail reports by POST only, unmatched reports traced', () => {
  const registry = new ConnectorRegistry({
    connectors: {
      mail: {
        inbound_auth: { type: 'header', name: 'x-webhook-token', value: 'jeton-webhook-factice-0003' },
        email: {
          send: { url: 'https://mail.example/send', body: { to: '{{to}}', subject: '{{subject}}', text: '{{text}}' } },
          dlr: { ref: 'MessageID', status: 'RecordType', status_map: { Delivery: 'delivre' } },
        },
      },
    },
  });
  const req = (method = 'POST') => ({ method, headers: { 'x-webhook-token': 'jeton-webhook-factice-0003' }, query: { MessageID: 'pm-9', RecordType: 'Delivery' }, rawBody: Buffer.from('{}') }) as never;
  const make = (applied: number, known: boolean) => {
    const messaging = { applyDeliveryReport: jest.fn().mockResolvedValue(applied), hasJournaledMessage: jest.fn().mockResolvedValue(known) };
    const c = new ConnectorsController(registry, {} as InboundService, messaging as unknown as MessagingService, {} as BillingService, {} as UssdSessionService, new KvService());
    return { c, messaging };
  };

  it('GET ?channel=email is refused (404) before anything is read or applied', async () => {
    const { c, messaging } = make(1, true);
    await expect(c.dlrGet('mail', req('GET'), 'email')).rejects.toMatchObject({ status: 404 });
    expect(messaging.applyDeliveryReport).not.toHaveBeenCalled();
  });

  it('nothing updated and no journaled message: one warning with connector, channel and reference; known message: no warning', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const unknown = make(0, false);
      expect(await unknown.c.dlr('mail', req(), { MessageID: 'pm-9', RecordType: 'Delivery' }, 'email')).toEqual({ received: true, applied: false });
      expect(unknown.messaging.hasJournaledMessage).toHaveBeenCalledWith('mail', 'email', 'pm-9');
      expect(warn.mock.calls.map((x: unknown[]) => String(x[0]))).toEqual(['mail: accuse email sans message correspondant (ref pm-9, statut delivre)']);
      warn.mockClear();
      const known = make(0, true);
      await known.c.dlr('mail', req(), { MessageID: 'pm-9', RecordType: 'Delivery' }, 'email');
      const applied = make(1, true);
      await applied.c.dlr('mail', req(), { MessageID: 'pm-9', RecordType: 'Delivery' }, 'email');
      expect(applied.messaging.hasJournaledMessage).not.toHaveBeenCalled();
      expect(warn).not.toHaveBeenCalled();
    } finally {
      warn.mockRestore();
    }
  });
});
