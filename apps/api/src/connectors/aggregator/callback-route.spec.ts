/**
 * I-03 (ADR-017 D8 X2) : route POST /v1/connectors/:name/payment pour un agregateur en base.
 * dedupe (un evenement traite une fois), keep_fields (rien d'autre stocke), 401 sur cle en double, base > fichier.
 * Cles FICTIVES ; aucun appel reseau.
 */
import { createHmac } from 'crypto';
import { isKept } from './kept';
import { BillingService } from '../../billing/billing.service';
import { KvService } from '../../common/kv.service';
import { InboundService } from '../../notifications/inbound.service';
import { MessagingService } from '../../notifications/messaging.service';
import { UssdSessionService } from '../../notifications/ussd-session.service';
import { FAKE_ENV, nokashClient } from '../../testing/nokash-kit';
import { ConnectorRegistry } from '../connector-registry';
import { ConnectorsController } from '../connectors.controller';
import type { AggregatorSource } from './source';

const PID = '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';
const BODY = `{"id":"NK-77","amount":200,"orderId":"${PID}","status":"SUCCESS","phone":"237690000001"}`;
const SIG = createHmac('sha256', FAKE_ENV.NOKASH_I_SPACE_KEY).update(`NK-77:200:${PID}:SUCCESS:237690000001`).digest('hex');
const req = (body = BODY, sig = SIG) => ({ method: 'POST', headers: { 'hmac-signature': `t=1,s=${sig}` }, query: {}, rawBody: Buffer.from(body) }) as never;

function setup(rows: Array<{ method: string; currency: string }> = [{ method: 'orange_money', currency: 'XAF' }]) {
  const { client } = nokashClient();
  const source: AggregatorSource = { knows: (c) => c === 'nokash', client: () => client, inboundCandidates: (c) => (c === 'nokash' ? [client] : []), codes: () => ['nokash'] };
  const billing = { applyResult: jest.fn().mockRejectedValueOnce(new Error('base indisponible')).mockResolvedValue({ status: 'confirme' }) };
  const ds = { query: jest.fn().mockResolvedValue(rows) };
  // A file connector with the same name: the database one wins (D1).
  const registry = new ConnectorRegistry({ connectors: { nokash: { inbound_auth: { type: 'header', name: 'x', value: 'v' } } } });
  const c = new ConnectorsController(
    registry,
    {} as InboundService,
    {} as MessagingService,
    billing as unknown as BillingService,
    {} as UssdSessionService,
    new KvService(),
    source,
    ds as never,
  );
  return { c, billing, ds };
}

describe('POST /connectors/:name/payment (agregateur en base)', () => {
  it('rappel signe applique une fois (dedupe), libere apres echec, corps limite a keep_fields', async () => {
    const { c, billing, ds } = setup();
    await expect(c.payment('nokash', req(), {})).rejects.toThrow('base indisponible');
    expect(await c.payment('nokash', req(), {})).toEqual({ received: true });
    expect(await c.payment('nokash', req(), {})).toEqual({ received: true });
    expect(billing.applyResult).toHaveBeenCalledTimes(2);
    expect(billing.applyResult).toHaveBeenLastCalledWith(
      { payment_id: PID, status: 'confirme' },
      { source: 'webhook', connector: 'nokash', body: { id: 'NK-77', orderId: PID, status: 'SUCCESS', amount: 200 }, amount_minor: 200 },
    );
    // The body is the one produced by keepFields (marked): billing stores it as is.
    expect(isKept(billing.applyResult.mock.calls[1][1].body)).toBe(true);
    expect(ds.query).toHaveBeenCalledWith(expect.stringContaining('connector = $2'), [PID, 'nokash']);
  });

  it('cle en double : 401, rien applique', async () => {
    const { c, billing } = setup();
    const dup = BODY.replace('"status":"SUCCESS"', '"status":"FAILED","st\\u0061tus":"SUCCESS"');
    await expect(c.payment('nokash', req(dup), {})).rejects.toMatchObject({ status: 401 });
    expect(billing.applyResult).not.toHaveBeenCalled();
  });

  it('paiement inconnu de ce connecteur : accuse, rien applique', async () => {
    const { c, billing } = setup([]);
    expect(await c.payment('nokash', req(), {})).toEqual({ received: true });
    expect(billing.applyResult).not.toHaveBeenCalled();
  });

  it('PENDING : accuse sans journal', async () => {
    const { c, billing } = setup();
    const pending = BODY.replace('SUCCESS', 'PENDING');
    const sig = createHmac('sha256', FAKE_ENV.NOKASH_I_SPACE_KEY).update(`NK-77:200:${PID}:PENDING:237690000001`).digest('hex');
    expect(await c.payment('nokash', req(pending, sig), {})).toEqual({ received: true });
    expect(billing.applyResult).not.toHaveBeenCalled();
  });

  it('sans base de donnees : aucun paiement retrouve', async () => {
    const { client } = nokashClient();
    const source: AggregatorSource = { knows: () => true, client: () => client, inboundCandidates: () => [client], codes: () => [] };
    const billing = { applyResult: jest.fn() };
    const c = new ConnectorsController(ConnectorRegistry.empty(), {} as InboundService, {} as MessagingService, billing as unknown as BillingService, {} as UssdSessionService, new KvService(), source);
    expect(await c.payment('nokash', req(), {})).toEqual({ received: true });
    expect(billing.applyResult).not.toHaveBeenCalled();
  });

  it('revue M2 : agregateur connu en base mais indisponible : 401, jamais le connecteur fichier du meme nom', async () => {
    const source: AggregatorSource = { knows: (c) => c === 'nokash', client: () => null, inboundCandidates: () => [], codes: () => ['nokash'] };
    const billing = { applyResult: jest.fn() };
    // File connector "nokash" whose header secret the caller knows: it must never be consulted.
    const registry = new ConnectorRegistry({
      connectors: { nokash: { inbound_auth: { type: 'header', name: 'x-key', value: 'v' }, payment: { initiate: { url: 'https://h.example/c', result: { ref: 'id' } }, webhook: { ref: 'id', status: 's', status_map: { OK: 'confirme' } } } } },
    });
    const c = new ConnectorsController(registry, {} as InboundService, {} as MessagingService, billing as unknown as BillingService, {} as UssdSessionService, new KvService(), source);
    const fileReq = { method: 'POST', headers: { 'x-key': 'v' }, query: {}, rawBody: Buffer.from('{"id":"X","s":"OK"}') } as never;
    await expect(c.payment('nokash', fileReq, { id: 'X', s: 'OK' })).rejects.toMatchObject({ status: 401 });
    expect(billing.applyResult).not.toHaveBeenCalled();
  });

  it('au demarrage : NODE_TLS_REJECT_UNAUTHORIZED=0 refuse (D3)', () => {
    const { c } = setup();
    const prev = process.env.NODE_TLS_REJECT_UNAUTHORIZED;
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
    try {
      expect(() => c.onModuleInit()).toThrow(/NODE_TLS_REJECT_UNAUTHORIZED/);
    } finally {
      if (prev === undefined) delete process.env.NODE_TLS_REJECT_UNAUTHORIZED;
      else process.env.NODE_TLS_REJECT_UNAUTHORIZED = prev;
    }
    expect(() => c.onModuleInit()).not.toThrow();
  });
});
