/**
 * I-03 (ADR-017 D5, D6, D8 X2, N13, EF-ABO-01) : rappel de paiement d'un agregateur en base.
 * Le rappel signe reel n'a pas ete capture (Q-PAY-21) : corps construit d'apres le modele NOKASH ; cles FICTIVES.
 */
import { createHmac } from 'crypto';
import { FAKE_ENV, loadModel, nokashClient } from '../../testing/nokash-kit';
import { readPaymentCallback } from './callback';
import type { AggregatorDescriptor } from './descriptor.types';

const KEY = FAKE_ENV.NOKASH_I_SPACE_KEY;
const PID = '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';
const sig = (chain: string, key = KEY) => ({ 'hmac-signature': `t=1700000000,s=${createHmac('sha256', key).update(chain).digest('hex')}` });
const momo = (status = 'SUCCESS', amount = '200') => `{"id":"NK-77","amount":${amount},"orderId":"${PID}","status":"${status}","phone":"237690000001"}`;
const momoChain = (status = 'SUCCESS', amount = '200') => `NK-77:${amount}:${PID}:${status}:237690000001`;
const facts = (method = 'orange_money') => jest.fn().mockResolvedValue({ method, currency: 'XAF' });

describe('readPaymentCallback (NOKASH)', () => {
  it('SUCCESS signe : applique, montant en unite principale converti, corps reduit a keep_fields, cle de dedupe', async () => {
    const { client } = nokashClient();
    const f = facts();
    const v = await readPaymentCallback([client], Buffer.from(momo()), sig(momoChain()), f);
    expect(v).toMatchObject({ kind: 'apply', version: 1, ack: { received: true }, input: { payment_id: PID, status: 'confirme' }, amount_minor: 200 });
    if (v.kind !== 'apply') throw new Error('apply attendu');
    expect(v.body).toEqual({ id: 'NK-77', orderId: PID, status: 'SUCCESS', amount: 200 });
    expect(JSON.stringify(v.body)).not.toContain('237690000001');
    expect(v.dedupe).toMatch(/^[0-9a-f]{64}$/);
    expect(f).toHaveBeenCalledWith({ payment_id: PID });
  });

  it('cle « status » en double (meme echappee) : 401 avant toute lecture', async () => {
    const { client } = nokashClient();
    const f = facts();
    const body = `{"id":"NK-77","amount":200,"orderId":"${PID}","status":"FAILED","st\\u0061tus":"SUCCESS","phone":"237690000001"}`;
    expect(await readPaymentCallback([client], Buffer.from(body), sig(momoChain('FAILED')), f)).toEqual({ kind: 'refused', reason: 'json' });
    expect(f).not.toHaveBeenCalled();
  });

  it('signature fausse, absente, corps absent, aucune version : refus', async () => {
    const { client } = nokashClient();
    expect(await readPaymentCallback([client], Buffer.from(momo()), sig(momoChain('FAILED')), facts())).toEqual({ kind: 'refused', reason: 'signature' });
    expect(await readPaymentCallback([client], Buffer.from(momo()), {}, facts())).toEqual({ kind: 'refused', reason: 'header' });
    expect(await readPaymentCallback([client], undefined, sig(momoChain()), facts())).toEqual({ kind: 'refused', reason: 'json' });
    expect(await readPaymentCallback([], Buffer.from(momo()), sig(momoChain()), facts())).toEqual({ kind: 'refused', reason: 'json' });
  });

  it('secret absent (cle non importee) : refus « secret »', async () => {
    const { client } = nokashClient({ env: {} });
    expect(await readPaymentCallback([client], Buffer.from(momo()), sig(momoChain()), facts())).toEqual({ kind: 'refused', reason: 'secret' });
  });

  it('version active puis version retiree (paiement ouvert) : la retiree verifie quand la cle a change, pour SON paiement', async () => {
    const active = nokashClient({ version: 2, env: { ...FAKE_ENV, NOKASH_I_SPACE_KEY: 'nouvelle-cle-FICTIVE-0123456789' } }).client;
    const retired = nokashClient({ version: 1 }).client;
    const own = jest.fn().mockResolvedValue({ method: 'orange_money', currency: 'XAF', connector_version: 1 });
    const v = await readPaymentCallback([active, retired], Buffer.from(momo()), sig(momoChain()), own);
    expect(v).toMatchObject({ kind: 'apply', version: 1 });
    expect(own).toHaveBeenCalledTimes(1); // one read serves the version check and the method check
  });

  it("m-9 : une version non active ne confirme pas le paiement d'une AUTRE version (ni d'un paiement inconnu ou sans version)", async () => {
    const active = nokashClient({ version: 2, env: { ...FAKE_ENV, NOKASH_I_SPACE_KEY: 'nouvelle-cle-FICTIVE-0123456789' } }).client;
    const other = nokashClient({ version: 3 }).client;
    for (const found of [{ method: 'orange_money', currency: 'XAF', connector_version: 2 }, { method: 'orange_money', currency: 'XAF', connector_version: null }, null]) {
      const v = await readPaymentCallback([active, other], Buffer.from(momo()), sig(momoChain()), jest.fn().mockResolvedValue(found));
      expect(v).toEqual({ kind: 'refused', reason: 'signature' });
    }
    // no active version at all: every candidate must be the payment's own
    const own = jest.fn().mockResolvedValue({ method: 'orange_money', currency: 'XAF', connector_version: 3 });
    expect(await readPaymentCallback([other], Buffer.from(momo()), sig(momoChain()), own, null)).toMatchObject({ kind: 'apply', version: 3 });
    expect(await readPaymentCallback([other], Buffer.from(momo()), sig(momoChain()), facts(), null)).toEqual({ kind: 'refused', reason: 'signature' });
  });

  it('variante carte sur un paiement mobile money : ignore (moyen)', async () => {
    const { client } = nokashClient();
    const body = `{"id":"NK-78","amount":200,"orderId":"${PID}","status":"SUCCESS","user_name":"Helene N Guessan"}`;
    const v = await readPaymentCallback([client], Buffer.from(body), sig(`NK-78:200:${PID}:SUCCESS:Helene N Guessan`), facts('mtn_momo'));
    expect(v).toMatchObject({ kind: 'ignored', reason: 'moyen' });
    expect(await readPaymentCallback([client], Buffer.from(body), sig(`NK-78:200:${PID}:SUCCESS:Helene N Guessan`), facts('carte'))).toMatchObject({ kind: 'apply' });
  });

  it('statut inconnu ou PENDING : accuse sans application', async () => {
    const { client } = nokashClient();
    expect(await readPaymentCallback([client], Buffer.from(momo('BIZARRE')), sig(momoChain('BIZARRE')), facts())).toMatchObject({ kind: 'ignored', reason: 'statut', raw_status: 'BIZARRE' });
    expect(await readPaymentCallback([client], Buffer.from(momo('PENDING')), sig(momoChain('PENDING')), facts())).toMatchObject({ kind: 'ignored', reason: 'en_attente' });
  });

  it('FAILED : echoue ; montant non entier en unite mineure : NaN (confirmation ignoree par la facturation)', async () => {
    const { client } = nokashClient();
    expect(await readPaymentCallback([client], Buffer.from(momo('FAILED')), sig(momoChain('FAILED')), facts())).toMatchObject({ kind: 'apply', input: { status: 'echoue' } });
    const v = await readPaymentCallback([client], Buffer.from(momo('SUCCESS', '200.5')), sig(momoChain('SUCCESS', '200.5')), facts());
    expect(v.kind === 'apply' && Number.isNaN(v.amount_minor)).toBe(true);
  });

  it('paiement introuvable ou sans reference : ignore', async () => {
    const { client } = nokashClient();
    expect(await readPaymentCallback([client], Buffer.from(momo()), sig(momoChain()), jest.fn().mockResolvedValue(null))).toMatchObject({ kind: 'ignored', reason: 'reference' });
    const noRef = '{"amount":200,"status":"SUCCESS"}';
    expect(await readPaymentCallback([client], Buffer.from(noRef), sig('null:200:null:SUCCESS:null'), facts())).toMatchObject({ kind: 'ignored', reason: 'reference' });
  });

  it('orderId qui n\'est pas un UUID : recherche par reference agregateur', async () => {
    const { client } = nokashClient();
    const body = '{"id":"NK-9","amount":200,"orderId":"pas-un-uuid","status":"SUCCESS","phone":"2376"}';
    const f = facts();
    await readPaymentCallback([client], Buffer.from(body), sig('NK-9:200:pas-un-uuid:SUCCESS:2376'), f);
    expect(f).toHaveBeenCalledWith({ provider_ref: 'NK-9' });
  });

  describe('autres formes d\'authentification du descripteur', () => {
    const base = loadModel().descriptor;
    const withAuth = (inbound: unknown, webhook: Record<string, unknown> = {}): AggregatorDescriptor =>
      ({ ...base, inbound_auth: inbound, payment: { ...base.payment, webhook: { ...base.payment.webhook, ...webhook } } }) as AggregatorDescriptor;

    it('secret d\'en-tete en temps constant ; propre au rappel ; devise et frais lus', async () => {
      const d = withAuth({ type: 'header', name: 'x-key', value: '${env:NOKASH_APP_SPACE_KEY}' }, { currency: 'cur', fees_minor: 'fee', dedupe: undefined, keep_fields: undefined });
      const { client } = nokashClient({ descriptor: d, env: FAKE_ENV });
      const body = Buffer.from(`{"id":"NK","amount":200,"orderId":"${PID}","status":"SUCCESS","cur":"XAF","fee":"5"}`);
      // inbound_auth.value is not a secret path of the NOKASH template: R9 refuses it at run time -> "secret".
      expect(await readPaymentCallback([client], body, { 'x-key': FAKE_ENV.NOKASH_APP_SPACE_KEY }, facts())).toEqual({ kind: 'refused', reason: 'secret' });
      const own = withAuth(base.inbound_auth, { inbound_auth: { type: 'header', name: 'x-key', value: '${env:NOKASH_I_SPACE_KEY}' }, currency: 'cur', fees_minor: 'fee', keep_fields: undefined, dedupe: undefined });
      const m = loadModel();
      const c2 = nokashClient({ descriptor: own }).client;
      expect(m.secret_paths).toContain('payment.*.inbound_auth.secret');
      // payment.webhook.inbound_auth.value is not in secret_paths either: refused, never resolved.
      expect(await readPaymentCallback([c2], body, { 'x-key': KEY }, facts())).toEqual({ kind: 'refused', reason: 'secret' });
    });

    it('auth d\'en-tete admise par un modele qui la declare : valeur exacte seulement', async () => {
      const d = withAuth({ type: 'header', name: 'x-key', value: '${env:NOKASH_I_SPACE_KEY}' }, { currency: 'cur', fees_minor: 'fee', dedupe: undefined, keep_fields: undefined });
      const { createAggregatorClient } = await import('./source');
      const m = loadModel();
      const client = createAggregatorClient({
        code: 'nk', version: 1, mode: null, descriptor: d,
        template: { ...m, secret_paths: [...m.secret_paths, 'inbound_auth.value'] },
        secrets: () => undefined, envSource: FAKE_ENV, fetch: async () => new Response('{}'),
      });
      const body = Buffer.from(`{"id":"NK","amount":200,"orderId":"${PID}","status":"SUCCESS","cur":"XAF","fee":"5"}`);
      const v = await readPaymentCallback([client], body, { 'x-key': KEY }, facts());
      expect(v).toMatchObject({ kind: 'apply', currency: 'XAF', input: { fees_minor: 5 }, body: {}, dedupe: null });
      expect(await readPaymentCallback([client], body, { 'x-key': `${KEY}x` }, facts())).toEqual({ kind: 'refused', reason: 'signature' });
      expect(await readPaymentCallback([client], body, { 'x-key': ['a', 'b'] }, facts())).toEqual({ kind: 'refused', reason: 'signature' });
    });

    it('HMAC du corps brut (forme ADR-002) : refuse pour un descripteur en base', async () => {
      const d = withAuth({ type: 'hmac_sha256', header: 'x-sig', secret: '${env:NOKASH_I_SPACE_KEY}' });
      const { client } = nokashClient({ descriptor: d });
      expect(await readPaymentCallback([client], Buffer.from(momo()), {}, facts())).toEqual({ kind: 'refused', reason: 'auth_type' });
    });

    it('accuse par defaut, devise absente du corps', async () => {
      const d = withAuth(base.inbound_auth, { ack: undefined, currency: 'cur', amount_minor: undefined });
      const { client } = nokashClient({ descriptor: d });
      expect(await readPaymentCallback([client], Buffer.from(momo()), sig(momoChain()), facts())).toMatchObject({ kind: 'apply', ack: { received: true }, currency: '' });
    });
  });

  it('une erreur inattendue de l\'analyseur n\'est pas avalee', async () => {
    const { client } = nokashClient();
    const strict = await import('./strict-json');
    const spy = jest.spyOn(strict, 'parseStrictJson').mockImplementation(() => {
      throw new TypeError('bug');
    });
    await expect(readPaymentCallback([client], Buffer.from('{}'), {}, facts())).rejects.toThrow('bug');
    spy.mockRestore();
  });
});
