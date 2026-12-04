/**
 * I-09, I-05, I-04 (ADR-017 D3, D4, D5, D8 X3, X12, R7, N3, N10, EF-ABO-01) : fournisseur de paiement sur un agregateur
 * en base (modele NOKASH reel), serveur simule ; cles FICTIVES, aucun appel reseau.
 */
import { EgressError } from '../common/security/egress-guard';
import { reloadConfig } from '../config';
import { ConnectorRegistry } from '../connectors/connector-registry';
import type { AggregatorHttp } from '../connectors/aggregator/aggregator-http';
import { createAggregatorClient, type AggregatorSource } from '../connectors/aggregator/source';
import { Payment } from '../database/entities';
import { FAKE_ENV, fixture, loadModel, nokashClient, type Reply } from '../testing/nokash-kit';
import { ConnectorPaymentProvider, redirectAllowed } from './payment.providers';

const PID = '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';
const payment = (extra: Partial<Payment> = {}) =>
  Object.assign(new Payment(), { id: PID, amount_minor: 200, currency: 'XAF', method: 'orange_money', phone: '+237690000001', purpose: 'test', country: 'CM', connector: 'nokash', connector_version: 1, ...extra });

function setup(replies: Reply[], over: Partial<Parameters<typeof nokashClient>[0]> = {}) {
  const { client, calls } = nokashClient({ replies, ...over });
  const asked: Array<[string, number | null | undefined]> = [];
  const source: AggregatorSource = {
    knows: (code) => code === 'nokash',
    client: (code, version) => {
      asked.push([code, version]);
      return code === 'nokash' && (version == null || version === client.version) ? client : null;
    },
    inboundCandidates: () => [client],
    codes: () => ['nokash'],
  };
  const onAlert = jest.fn();
  const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), source, onAlert);
  return { p, calls, asked, onAlert, client };
}

beforeAll(() => {
  process.env.PUBLIC_API_URL = 'https://api.recallfarm.example/';
  process.env.PUBLIC_APP_URL = 'https://app.recallfarm.example';
  reloadConfig();
});

describe('initiation NOKASH (agregateur en base)', () => {
  it('REQUEST_OK : reference, version, USSD pousse ; rappel vers /connectors/nokash/payment ; version du paiement demandee', async () => {
    const { p, calls, asked } = setup([{ body: { status: 'REQUEST_OK', data: { id: 'NK-1' } } }]);
    await expect(p.initiate(payment(), { connector: 'nokash', version: 1 })).resolves.toEqual({ provider_ref: 'NK-1', ussd_push: true, connector: 'nokash', connector_version: 1 });
    expect(JSON.parse(calls[0].body!).callback_url).toBe('https://api.recallfarm.example/v1/connectors/nokash/payment');
    expect(asked[0]).toEqual(['nokash', 1]);
  });

  it('N3 : _BAD_INFOS refus sur (definitif) ; _ERROR et _UNKNOW inconnus ; « provider is not available » indisponible', async () => {
    const cases: Array<[unknown, string, boolean]> = [
      [{ status: 'REQUEST_BAD_INFOS' }, 'refus_sur', true],
      [{ status: 'REQUEST_ERROR', message: 'x' }, 'inconnu', false],
      [{ status: 'REQUEST_UNKNOW' }, 'inconnu', false],
      [{ status: 'REQUEST_ERROR', message: 'provider is not available' }, 'indisponible', true],
    ];
    for (const [body, code, definitive] of cases) {
      const { p, calls } = setup([{ body }]);
      await expect(p.initiate(payment())).rejects.toMatchObject({ code, definitive, connector: 'nokash' });
      expect(calls).toHaveLength(1);
    }
  });

  it('delai : inconnu (PAY-PENDING) ; garde de sortie avant envoi : indisponible (definitif)', async () => {
    let t = setup([new EgressError('EGRESS_TIMEOUT', 'delai depasse')]);
    await expect(t.p.initiate(payment())).rejects.toMatchObject({ code: 'delai', definitive: false });
    t = setup([new EgressError('EGRESS_HOST', 'hote hors liste')]);
    await expect(t.p.initiate(payment())).rejects.toMatchObject({ code: 'garde_sortie', definitive: true });
    t = setup([new EgressError('EGRESS_REDIRECT', 'redirection refusee (HTTP 302)')]);
    await expect(t.p.initiate(payment())).rejects.toMatchObject({ code: 'garde_sortie', definitive: false });
  });

  it("revue m1 et m3 : message passe par le masqueur unique ; etape de l'appel portee par l'erreur", async () => {
    const t = setup([{ body: { status: 'REQUEST_BAD_INFOS' } }]);
    const spy = jest.spyOn(t.client, 'redact');
    const err = await t.p.initiate(payment()).catch((e) => e);
    expect(spy).toHaveBeenCalledWith(expect.stringContaining('refus_sur'));
    expect(err.step).toMatchObject({ name: 'initiate', http_status: 200, outcome: 'refus_sur', rule_index: 1 });
  });

  it("revue m2 : jeton oauth2 indisponible : refus definitif (rien n'est parti), code jeton_oauth2", async () => {
    const d = loadModel().descriptor;
    const oauth = { ...d, auth: { type: 'oauth2_client_credentials', token_url: 'https://api.nokash.app/token', client_id: 'c', client_secret: '${env:NOKASH_APP_SPACE_KEY}' } };
    const m = loadModel();
    const calls: string[] = [];
    const client = createAggregatorClient({
      code: 'nokash', version: 1, mode: 'integration', descriptor: oauth as never,
      template: { ...m, secret_paths: [...m.secret_paths, 'auth.client_secret'] }, secrets: () => undefined, envSource: FAKE_ENV,
      fetch: async (u) => (calls.push(String(u)), new Response('{}', { status: 503 })),
    });
    const p = new ConnectorPaymentProvider(ConnectorRegistry.empty(), { knows: () => true, client: () => client, inboundCandidates: () => [], codes: () => [] });
    await expect(p.initiate(payment())).rejects.toMatchObject({ code: 'jeton_oauth2', definitive: true });
    expect(calls).toEqual(['https://api.nokash.app/token']);
  });

  it('accepte sans reference : issue inconnue (le rappel ou le statut trancheront)', async () => {
    const { p } = setup([{ body: { status: 'REQUEST_OK', data: {} } }]);
    await expect(p.initiate(payment())).rejects.toMatchObject({ code: 'no_reference', definitive: false });
  });

  it('carte : nom et courriel envoyes et signes ; page de paiement sur redirect_hosts admise', async () => {
    const { p, calls } = setup([{ body: { status: 'REQUEST_OK', data: { id: 'NK-2', payment_url: 'https://checkout.nokash.co/pay?t=abc' } } }]);
    const res = await p.initiate(payment({ method: 'carte' }), undefined, { payer_name: 'Helene N Guessan', payer_email: 'serge@exemple.com' });
    expect(res).toEqual({ provider_ref: 'NK-2', ussd_push: false, connector: 'nokash', connector_version: 1, redirect_url: 'https://checkout.nokash.co/pay?t=abc' });
    expect(JSON.parse(calls[0].body!).user_data).toEqual({ user_name: 'Helene N Guessan', user_email: 'serge@exemple.com', user_phone: '237690000001' });
  });

  it('R7 : page hors redirect_hosts, en http ou absente : PAY-PENDING (non definitif) et alerte', async () => {
    for (const url of ['https://evil.example/pay', 'https://api.nokash.app/pay', 'http://checkout.nokash.co/pay', 'https://checkout.nokash.co:8443/pay', undefined]) {
      const { p, onAlert } = setup([{ body: { status: 'REQUEST_OK', data: { id: 'NK-3', ...(url ? { payment_url: url } : {}) } } }]);
      await expect(p.initiate(payment({ method: 'carte' }))).rejects.toMatchObject({ code: 'redirect_host', definitive: false });
      expect(onAlert).toHaveBeenCalledWith('PAY-REDIRECT-HOST', 'nokash');
    }
  });

  it("R9 refuse a l'execution : refus definitif sans appel (jamais PAY-PENDING) ; autre erreur relancee", async () => {
    const d = loadModel().descriptor;
    const bad = { ...d, payment: { ...d.payment, initiate: { ...d.payment.initiate, url: '/x?k=${env:NOKASH_I_SPACE_KEY}' } } };
    const { p, calls } = setup([], { descriptor: bad });
    await expect(p.initiate(payment())).rejects.toMatchObject({ code: 'reference_refusee', definitive: true });
    expect(calls).toHaveLength(0);
    const t = setup([]);
    jest.spyOn(t.client, 'call').mockRejectedValueOnce(new TypeError('bug'));
    await expect(t.p.initiate(payment())).rejects.toThrow('bug');
  });

  it('moyen non decrit par le descripteur : refus definitif sans appel', async () => {
    const { p, calls } = setup([]);
    await expect(p.initiate(payment({ method: 'wave' }))).rejects.toMatchObject({ code: 'not_configured', definitive: true });
    expect(calls).toHaveLength(0);
  });

  it('N10 : version enregistree introuvable (retiree, indisponible) : refus definitif, jamais la version active', async () => {
    const { p, calls } = setup([]);
    await expect(p.initiate(payment({ connector_version: 7 }))).rejects.toMatchObject({ code: 'suspended', definitive: true, connector: 'nokash' });
    await expect(p.initiate(payment(), { connector: 'nokash', version: 9 })).rejects.toMatchObject({ code: 'suspended' });
    expect(calls).toHaveLength(0);
  });
});

describe('statut NOKASH (X12 amount_unit, 403 sur identifiant inconnu)', () => {
  it('SUCCESS : confirme, montant en unite principale converti', async () => {
    const { p, calls } = setup([{ body: { status: 'REQUEST_OK', data: { status: 'SUCCESS', amount: 200 } } }]);
    await expect(p.status(payment({ provider_ref: 'NK-1' }))).resolves.toEqual({ status: 'confirme', raw_status: 'SUCCESS', amount_minor: 200 });
    expect(new URLSearchParams(calls[0].body).get('transaction_id')).toBe('NK-1');
  });

  it('statut inconnu du descripteur : inconnu', async () => {
    const { p } = setup([{ body: { status: 'REQUEST_OK', data: { status: 'NOUVEAU', amount: '200' } } }]);
    await expect(p.status(payment({ provider_ref: 'NK-1' }))).resolves.toEqual({ status: 'inconnu', raw_status: 'NOUVEAU', amount_minor: 200 });
  });

  it('revue M1 : SUCCESS avec montant absent, "200.5", "1 000" ou 1e21 : montant NaN (la facturation refuse la confirmation)', async () => {
    for (const data of [{ status: 'SUCCESS' }, { status: 'SUCCESS', amount: '200.5' }, { status: 'SUCCESS', amount: '1 000' }, { status: 'SUCCESS', amount: 1e21 }, { status: 'SUCCESS', amount: null }]) {
      const { p } = setup([{ body: { status: 'REQUEST_OK', data } }]);
      const st = await p.status(payment({ provider_ref: 'NK-1' }));
      expect(st?.status).toBe('confirme');
      expect(Number.isNaN(st?.amount_minor)).toBe(true);
      // The billing compares the amount: NaN never equals the payment amount (reason "montant").
      expect(st?.amount_minor === 200).toBe(false);
    }
  });

  it('403 REQUEST_ERROR (fixture reelle) : jamais un verdict, erreur non definitive', async () => {
    const r = fixture('03-statut-formulaire-inconnu').response;
    const { p } = setup([{ status: r.http_status, body: r.body }]);
    await expect(p.status(payment({ provider_ref: 'rfcapture9c5dd23a201b344f5f92e437' }))).rejects.toMatchObject({ code: 'inconnu', definitive: false });
  });

  it('sans reference agregateur : non interrogeable, sans appel', async () => {
    const { p, calls } = setup([]);
    await expect(p.status(payment({ provider_ref: null }))).rejects.toMatchObject({ code: 'non_interrogeable_sans_reference', definitive: true });
    expect(calls).toHaveLength(0);
  });

  it('descripteur sans statut : null ; frais et devise lus quand decrits', async () => {
    const d = loadModel().descriptor;
    const noStatus = { ...d, payment: { ...d.payment, status: undefined } };
    expect(await setup([], { descriptor: noStatus }).p.status(payment({ provider_ref: 'x' }))).toBeNull();
    const s = d.payment.status!;
    const rich = { ...d, payment: { ...d.payment, status: { ...s, result: { ...s.result, fees_minor: 'data.fees', currency: 'data.cur' } } } };
    const t = setup([{ body: { status: 'REQUEST_OK', data: { status: 'FAILED', amount: 200, fees: '3', cur: 'XAF' } } }], { descriptor: rich });
    await expect(t.p.status(payment({ provider_ref: 'x' }))).resolves.toEqual({ status: 'echoue', raw_status: 'FAILED', amount_minor: 200, fees_minor: 3, currency: 'XAF' });
  });
});

describe('remboursements, rapprochement', () => {
  it('pilote : remboursement manuel seulement ; pas de suivi de remboursement ; codes listes', async () => {
    const { p } = setup([]);
    await expect(p.refund(payment(), 'r1', 'motif')).rejects.toMatchObject({ code: 'not_supported', definitive: true });
    expect(p.refundStatusAvailable(payment())).toBe(false);
    expect(await p.refundStatus(payment(), 'r1')).toBeNull();
    expect(p.connectors()).toEqual(['nokash']);
  });
});

describe('redirectAllowed (R7)', () => {
  it('https, hote exact (casse ignoree), port par defaut, sans identifiants', () => {
    expect(redirectAllowed('https://API.nokash.app/x', ['api.nokash.app'])).toBe(true);
    expect(redirectAllowed('https://u:p@api.nokash.app/x', ['api.nokash.app'])).toBe(false);
    expect(redirectAllowed('https://api.nokash.app.evil.example/x', ['api.nokash.app'])).toBe(false);
    expect(redirectAllowed('pas une url', ['api.nokash.app'])).toBe(false);
  });
});

describe('I-09 : sans fetch injecte, le client passe par la garde de sortie de S-02', () => {
  it('hote hors PAYMENT_ALLOWED_HOSTS : garde_sortie avant toute resolution DNS ni connexion', async () => {
    const prev = process.env.PAYMENT_ALLOWED_HOSTS;
    process.env.PAYMENT_ALLOWED_HOSTS = 'autre.example';
    try {
      const m = loadModel();
      const client: AggregatorHttp = createAggregatorClient({ code: 'nokash', version: 1, mode: 'integration', descriptor: m.descriptor, template: m, secrets: () => undefined, envSource: FAKE_ENV });
      const r = await client.call('probe', m.descriptor.payment.probe!, { country: 'CM' }, () => 'payment.probe');
      expect(r.step).toMatchObject({ ok: false, error: 'garde_sortie', outcome: 'indisponible' });
    } finally {
      if (prev === undefined) delete process.env.PAYMENT_ALLOWED_HOSTS;
      else process.env.PAYMENT_ALLOWED_HOSTS = prev;
    }
  });
});

describe("revue M2 (ADR-017 D1) : la base l'emporte, jamais de retour au connecteur fichier du meme nom", () => {
  const fileHomonym = {
    connectors: {
      nokash: {
        base_url: 'https://fichier.example',
        inbound_auth: { type: 'header', name: 'x', value: 'v' },
        payment: {
          initiate: { url: '/pay', result: { ref: 'id' } },
          webhook: { ref: 'id', status: 's', status_map: { OK: 'confirme' } },
          status: { url: '/s/{{provider_ref}}', result: { status: 'st', status_map: { OK: 'confirme' } } },
          refund: { url: '/r', body: { k: '{{refund_id}}' } },
          refund_status: { url: '/rs/{{refund_id}}', result: { status: 'st', status_map: { OK: 'rembourse' } } },
          list: { url: '/l', result: { items: 'items', ref: 'id', status: 'st', status_map: { OK: 'confirme' } } },
        },
      },
    },
    routing: { payment: { orange_money: 'nokash' } },
  };

  it('agregateur en base suspendu ou indisponible : initiation, statut, remboursement refuses sans appel ; ni suivi ni liste', async () => {
    const fileCalls: string[] = [];
    const registry = new ConnectorRegistry(fileHomonym as never, async (input) => {
      fileCalls.push(String(input));
      return new Response('{"id":"FICHIER","st":"OK","items":[]}');
    });
    const source: AggregatorSource = { knows: (c) => c === 'nokash', client: () => null, inboundCandidates: () => [], codes: () => ['nokash'] };
    const p = new ConnectorPaymentProvider(registry, source);
    await expect(p.initiate(payment())).rejects.toMatchObject({ code: 'suspended', definitive: true, connector: 'nokash' });
    await expect(p.initiate(payment({ connector: null, connector_version: null }))).rejects.toMatchObject({ code: 'suspended' });
    await expect(p.status(payment({ provider_ref: 'X' }))).rejects.toMatchObject({ code: 'suspended', definitive: true });
    await expect(p.refund(payment({ provider_ref: 'X' }), 'r1', 'motif')).rejects.toMatchObject({ code: 'suspended' });
    expect(p.refundStatusAvailable(payment())).toBe(false);
    expect(await p.refundStatus(payment(), 'r1', 'R')).toBeNull();
    expect(await p.list('nokash', '2026-12-04', 'a', 'b')).toBeNull();
    expect(fileCalls).toEqual([]);
  });

  it('code inconnu en base : le connecteur fichier repond normalement', async () => {
    const registry = new ConnectorRegistry(fileHomonym as never, async () => new Response('{"id":"FICHIER","items":[]}'));
    const source: AggregatorSource = { knows: () => false, client: () => null, inboundCandidates: () => [], codes: () => [] };
    const p = new ConnectorPaymentProvider(registry, source);
    await expect(p.initiate(payment({ connector_version: null }))).resolves.toMatchObject({ provider_ref: 'FICHIER', connector: 'nokash' });
    expect(await p.list('nokash', '2026-12-04', 'a', 'b')).toEqual([]);
  });
});
