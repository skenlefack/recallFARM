/**
 * I-04 (ADR-017 N3, N10, EF-ABO-01) : verdict d'initiation et connecteur enregistre.
 * Regles d'issue : celles du modele NOKASH (infra/providers/modeles/nokash.json), sur un connecteur fichier qui les porte.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { reloadConfig } from '../config';
import { FetchFn } from '../connectors/connector-http';
import { ConnectorRegistry } from '../connectors/connector-registry';
import { ProvidersConfig } from '../connectors/connector.types';
import { Payment } from '../database/entities';
import { ConnectorPaymentProvider, initiateVerdict, PaymentProviderError } from './payment.providers';

const model = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', 'infra', 'providers', 'modeles', 'nokash.json'), 'utf8'));
const OUTCOME = model.descriptor.payment.initiate.outcome;

function fakeFetch(responses: Array<{ status?: number; body?: unknown }>) {
  const calls: string[] = [];
  const fn: FetchFn = async (input) => {
    calls.push(String(input));
    const next = responses.shift() ?? { status: 599 };
    return new Response(JSON.stringify(next.body ?? {}), { status: next.status ?? 200 });
  };
  return { fn, calls };
}

const spec = (outcome: unknown, success?: unknown) => ({
  base_url: 'https://a.example',
  inbound_auth: { type: 'header', name: 'x', value: 'v' },
  payment: {
    initiate: { url: '/pay', result: { ref: 'data.id' }, ...(outcome ? { outcome } : {}), ...(success ? { success } : {}) },
    webhook: { ref: 'id', status: 's', status_map: { SUCCESS: 'confirme' } },
  },
});

function provider(responses: Array<{ status?: number; body?: unknown }>, withOutcome = true, success?: unknown) {
  const cfg = {
    connectors: { nk: spec(withOutcome ? OUTCOME : undefined, success), autre: spec(OUTCOME) },
    routing: { payment: { orange_money: 'autre' } },
  } as unknown as ProvidersConfig;
  const f = fakeFetch(responses);
  return { p: new ConnectorPaymentProvider(new ConnectorRegistry(cfg, f.fn)), calls: f.calls };
}

const payment = (extra: Partial<Payment> = {}) =>
  Object.assign(new Payment(), { id: '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f', amount_minor: 200, currency: 'XAF', method: 'orange_money', phone: '+237690000001', purpose: 'abonnement', ...extra });

beforeAll(() => {
  process.env.PUBLIC_API_URL = 'https://farm.example';
  reloadConfig();
});

describe('N3 : NOKASH repond 200 + statut metier (EF-ABO-01)', () => {
  it('REQUEST_OK : reference lue', async () => {
    const { p } = provider([{ body: { status: 'REQUEST_OK', data: { id: 'NK-1' } } }]);
    await expect(p.initiate(payment(), { connector: 'nk' })).resolves.toMatchObject({ provider_ref: 'NK-1', connector: 'nk' });
  });

  it('_ERROR et _UNKNOW en 200 : issue inconnue, jamais un echec definitif', async () => {
    for (const status of ['REQUEST_ERROR', 'REQUEST_UNKNOW']) {
      const { p } = provider([{ body: { status, message: 'oops', data: null } }]);
      await expect(p.initiate(payment(), { connector: 'nk' })).rejects.toMatchObject({ code: 'inconnu', definitive: false, connector: 'nk' });
    }
  });

  it('_BAD_INFOS en 200 sans success.path : refus sur (definitif), plus de faux en_attente', async () => {
    const { p } = provider([{ body: { status: 'REQUEST_BAD_INFOS', data: null } }]);
    await expect(p.initiate(payment(), { connector: 'nk' })).rejects.toMatchObject({ code: 'refus_sur', definitive: true });
  });

  it('« provider is not available » : indisponible (definitif, sans repli)', async () => {
    const { p, calls } = provider([{ body: { status: 'REQUEST_ERROR', message: 'provider is not available' } }]);
    await expect(p.initiate(payment(), { connector: 'nk' })).rejects.toMatchObject({ code: 'indisponible', definitive: true });
    expect(calls).toHaveLength(1);
  });

  it('sans outcome : 2xx qui echoue success.path = inconnu (N3 cas 1) ; 4xx = refus ; 5xx = inconnu', async () => {
    const success = { path: 'status', equals: ['REQUEST_OK'] };
    let t = provider([{ body: { status: 'REQUEST_ERROR' } }], false, success);
    await expect(t.p.initiate(payment(), { connector: 'nk' })).rejects.toMatchObject({ code: 'statut_inconnu', definitive: false });
    t = provider([{ status: 402 }], false);
    await expect(t.p.initiate(payment(), { connector: 'nk' })).rejects.toMatchObject({ code: 'http_402', definitive: true });
    t = provider([{ status: 503 }], false);
    await expect(t.p.initiate(payment(), { connector: 'nk' })).rejects.toMatchObject({ code: 'http_503', definitive: false });
  });

  it('initiateVerdict : 1xx/3xx sans outcome ne sont pas des refus', () => {
    expect(() => initiateVerdict('c', undefined, { http_status: 302, ok: false, body: null })).toThrow(expect.objectContaining({ definitive: false }));
    expect(() => initiateVerdict('c', undefined, { http_status: 200, ok: true, body: null })).not.toThrow();
  });
});

describe('N10 : le paiement reste au connecteur enregistre', () => {
  it('argument explicite, puis colonne, puis raw, puis route', async () => {
    let t = provider([{ body: { status: 'REQUEST_OK', data: { id: 'A' } } }]);
    // The route of orange_money is "autre"; the recorded connector "nk" wins.
    await expect(t.p.initiate(payment({ connector: 'autre' }), { connector: 'nk', version: null })).resolves.toMatchObject({ connector: 'nk' });
    t = provider([{ body: { status: 'REQUEST_OK', data: { id: 'B' } } }]);
    await expect(t.p.initiate(payment({ connector: 'nk' }))).resolves.toMatchObject({ connector: 'nk' });
    t = provider([{ body: { status: 'REQUEST_OK', data: { id: 'C' } } }]);
    await expect(t.p.initiate(payment({ raw: { connector: 'nk' } }))).resolves.toMatchObject({ connector: 'nk' });
    t = provider([{ body: { status: 'REQUEST_OK', data: { id: 'D' } } }]);
    await expect(t.p.initiate(payment())).resolves.toMatchObject({ connector: 'autre' });
  });

  it('connecteur enregistre disparu : refus definitif, aucun appel, jamais la route', async () => {
    const t = provider([]);
    const err = await t.p.initiate(payment(), { connector: 'retire' }).catch((e) => e);
    expect(err).toBeInstanceOf(PaymentProviderError);
    expect(err).toMatchObject({ code: 'not_configured', definitive: true, connector: 'retire' });
    expect(t.calls).toHaveLength(0);
  });

  it('statut : demande au connecteur de la colonne', async () => {
    const cfg = {
      connectors: {
        nk: { ...spec(OUTCOME), payment: { ...spec(OUTCOME).payment, status: { url: '/s/{{provider_ref}}', result: { status: 'st', status_map: { OK: 'confirme' } } } } },
        autre: spec(OUTCOME),
      },
      routing: { payment: { orange_money: 'autre' } },
    } as unknown as ProvidersConfig;
    const f = fakeFetch([{ body: { st: 'OK' } }]);
    const p = new ConnectorPaymentProvider(new ConnectorRegistry(cfg, f.fn));
    await expect(p.status(payment({ connector: 'nk', provider_ref: 'R1' }))).resolves.toMatchObject({ status: 'confirme' });
    expect(f.calls[0]).toBe('https://a.example/s/R1');
  });
});
