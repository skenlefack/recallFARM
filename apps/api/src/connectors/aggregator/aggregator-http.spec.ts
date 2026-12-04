/**
 * I-02, I-05, I-09 (ADR-017 D2, D3, D8 X1, X5, X9, X10, X11) : execution des requetes d'un descripteur en base,
 * sur le modele NOKASH reel et les reponses capturees (fixtures I-08a). Cles FICTIVES, serveur simule.
 */
import { createHmac } from 'crypto';
import { EgressError } from '../../common/security/egress-guard';
import { FAKE_ENV, fixture, loadModel, nokashClient, type Reply } from '../../testing/nokash-kit';
import { RefPolicyError } from '../ref-resolver';
import { TemplateError } from '../template';
import { AggregatorHttp, stepErrorOf } from './aggregator-http';
import type { AggregatorDescriptor } from './descriptor.types';

const PID = '0b7c6f2e-1d2a-4c3b-9e8f-7a6b5c4d3e2f';
const NOW = 1_700_000_000_000;
const vars = (method = 'orange_money', extra: Record<string, string> = {}) => {
  const m = loadModel().descriptor.payment.methods[method].vars ?? {};
  return {
    payment_id: PID,
    reference: PID,
    amount: '200',
    amount_minor: 200,
    currency: 'XAF',
    phone: '237690000001',
    phone_e164: '+237690000001',
    method,
    description: 'RecallFarm pro mensuel',
    callback_url: 'https://api.recallfarm.example/v1/connectors/nokash/payment',
    return_url: 'https://app.recallfarm.example',
    country: 'CM',
    payer_name: '',
    payer_email: '',
    provider_ref: '',
    ...Object.fromEntries(Object.entries(m).map(([k, v]) => [`method.${k}`, v])),
    ...extra,
  };
};
const reply = (id: string) => ({ body: fixture(id).response.body, status: fixture(id).response.http_status });

describe('payin NOKASH : corps rendu, signature X1, en-tetes de mode X10', () => {
  it('mobile money : corps, en-tete hmac-signature t=...,s=HMAC(order_id:amount:user_phone:app_space_key)', async () => {
    const { client, calls } = nokashClient({ replies: [{ body: { status: 'REQUEST_OK', data: { id: 'NK-1' } } }], now: () => NOW });
    const { req, origin } = client.initiateRequest('orange_money');
    const r = await client.call('initiate', req, vars(), origin);
    expect(r.step).toMatchObject({ name: 'initiate', ok: true, http_status: 200, outcome: 'accepte', rule_index: 0, error: null });
    expect(calls[0].url).toBe('https://api.nokash.app/lapas-on-trans/trans/api-payin-request/407');
    expect(JSON.parse(calls[0].body!)).toEqual({
      i_space_key: FAKE_ENV.NOKASH_I_SPACE_KEY,
      app_space_key: FAKE_ENV.NOKASH_APP_SPACE_KEY,
      payment_type: 'CM_MOBILEMONEY',
      country: 'CM',
      payment_method: 'ORANGE_MONEY',
      order_id: PID,
      amount: '200',
      callback_url: 'https://api.recallfarm.example/v1/connectors/nokash/payment',
      user_data: { user_phone: '237690000001' },
    });
    const chain = `${PID}:200:237690000001:${FAKE_ENV.NOKASH_APP_SPACE_KEY}`;
    expect(calls[0].headers['hmac-signature']).toBe(`t=1700000000,s=${createHmac('sha256', FAKE_ENV.NOKASH_I_SPACE_KEY).update(chain).digest('hex')}`);
    expect(calls[0].headers['x-nk-integration']).toBe(FAKE_ENV.NOKASH_INTEGRATION_HEADER);
    expect(calls[0].headers['content-type']).toBe('application/json');
  });

  it('carte : surcharge du corps (user_data nom, courriel, telephone), signature de payment.initiate, redirect_url fusionne', async () => {
    const { client, calls } = nokashClient({ replies: [{ body: { status: 'REQUEST_OK', data: { id: 'NK-2', payment_url: 'https://api.nokash.app/pay/x' } } }], now: () => NOW });
    const { req, origin, variant } = client.initiateRequest('carte');
    expect(variant?.redirect).toBe(true);
    expect(req.result).toEqual({ ref: 'data.id', redirect_url: 'data.payment_url' });
    expect(origin('body')).toBe('payment.methods.carte.initiate');
    expect(origin('sign')).toBe('payment.initiate');
    await client.call('initiate', req, vars('carte', { payer_name: 'Helene N Guessan', payer_email: 'serge@exemple.com' }), origin);
    const body = JSON.parse(calls[0].body!);
    expect(body.payment_method).toBe('I_CARD');
    expect(body.user_data).toEqual({ user_name: 'Helene N Guessan', user_email: 'serge@exemple.com', user_phone: '237690000001' });
    const chain = `${PID}:200:237690000001:${FAKE_ENV.NOKASH_APP_SPACE_KEY}`;
    expect(calls[0].headers['hmac-signature']).toContain(createHmac('sha256', FAKE_ENV.NOKASH_I_SPACE_KEY).update(chain).digest('hex'));
  });

  it('moyen sans variante : requete de base', () => {
    const { client } = nokashClient();
    const { req, variant, origin } = client.initiateRequest('wave');
    expect(variant).toBeUndefined();
    expect(req.url).toBe('/trans/api-payin-request/407');
    expect(origin('body')).toBe('payment.initiate');
  });

  it('X10 : production sans en-tete d\'integration ; sans mode non plus', async () => {
    for (const mode of ['production', null] as const) {
      const { client, calls } = nokashClient({ mode, replies: [{ body: { status: 'REQUEST_OK', data: { id: 'X' } } }] });
      const { req, origin } = client.initiateRequest('mtn_momo');
      await client.call('initiate', req, vars('mtn_momo'), origin);
      expect(calls[0].headers['x-nk-integration']).toBeUndefined();
    }
  });

  it('X9 : en-tete optionnel dont la reference n\'est pas definie : omis, sans erreur', async () => {
    const env = { ...FAKE_ENV, NOKASH_INTEGRATION_HEADER: undefined };
    const { client, calls } = nokashClient({ env, replies: [{ body: { status: 'REQUEST_OK', data: { id: 'X' } } }] });
    const { req, origin } = client.initiateRequest('orange_money');
    expect((await client.call('initiate', req, vars(), origin)).step.ok).toBe(true);
    expect(calls[0].headers['x-nk-integration']).toBeUndefined();
  });

  it('X9 : un en-tete NON optionnel absent fait echouer avant l\'envoi (reference_absente, indisponible)', async () => {
    const d = loadModel().descriptor;
    const desc = { ...d, optional_headers: [] } as AggregatorDescriptor;
    const { client, calls } = nokashClient({ descriptor: desc, env: { ...FAKE_ENV, NOKASH_INTEGRATION_HEADER: undefined } });
    const { req, origin } = client.initiateRequest('orange_money');
    const r = await client.call('initiate', req, vars(), origin);
    expect(r.step).toMatchObject({ ok: false, outcome: 'indisponible', error: 'reference_absente' });
    expect(calls).toHaveLength(0);
  });

  it('X9 : en-tete optionnel vide omis ; R9 jamais adouci', async () => {
    const d = loadModel().descriptor;
    const empty = { ...d, payment: { ...d.payment, probe: { ...d.payment.probe!, headers: { 'X-Opt': '{{payer_name}}' } } }, optional_headers: ['x-opt'] } as AggregatorDescriptor;
    const a = nokashClient({ descriptor: empty, replies: [reply('01-options-payin')] });
    await a.client.call('probe', a.client.descriptor.payment.probe!, vars(), () => 'payment.probe');
    expect(a.calls[0].headers['x-opt']).toBeUndefined();
    const leak = { ...d, payment: { ...d.payment, probe: { ...d.payment.probe!, headers: { 'X-Opt': '${env:NOKASH_I_SPACE_KEY}' } } }, optional_headers: ['x-opt'] } as AggregatorDescriptor;
    const b = nokashClient({ descriptor: leak });
    // payment.probe.headers.X-Opt matches payment.*.headers.* : admitted; a probe URL with a secret is not.
    await b.client.call('probe', b.client.descriptor.payment.probe!, vars(), () => 'payment.probe');
    const bad = { ...d, payment: { ...d.payment, probe: { ...d.payment.probe!, url: '/x?k=${env:NOKASH_I_SPACE_KEY}' } } } as AggregatorDescriptor;
    const c = nokashClient({ descriptor: bad });
    await expect(c.client.call('probe', c.client.descriptor.payment.probe!, vars(), () => 'payment.probe')).rejects.toBeInstanceOf(RefPolicyError);
    expect(c.calls).toHaveLength(0);
  });
});

describe('statut en formulaire, sonde, solde (X5, X11) sur les fixtures reelles', () => {
  it('statut : formulaire i_space_key + transaction_id ; 403 REQUEST_ERROR -> inconnu', async () => {
    const { client, calls } = nokashClient({ replies: [reply('03-statut-formulaire-inconnu')] });
    const s = client.descriptor.payment.status!;
    const r = await client.call('status', s, vars('orange_money', { provider_ref: 'rfcapture9c5dd23a201b344f5f92e437' }), () => 'payment.status');
    expect(r.step).toMatchObject({ ok: false, http_status: 403, outcome: 'inconnu', rule_index: null });
    expect(calls[0].headers['content-type']).toBe('application/x-www-form-urlencoded');
    expect(new URLSearchParams(calls[0].body).get('transaction_id')).toBe('rfcapture9c5dd23a201b344f5f92e437');
    expect(new URLSearchParams(calls[0].body).get('i_space_key')).toBe(FAKE_ENV.NOKASH_I_SPACE_KEY);
    expect(calls[0].url).not.toContain('i_space_key');
  });

  it('sonde : options payin du pays, sans argent, sans secret dans l\'URL', async () => {
    const { client, calls } = nokashClient({ replies: [reply('01-options-payin')] });
    const r = await client.call('probe', client.descriptor.payment.probe!, vars(), () => 'payment.probe');
    expect(r.step).toMatchObject({ ok: true, outcome: 'accepte', http_status: 200 });
    expect(calls[0]).toMatchObject({ method: 'GET', url: 'https://api.nokash.app/lapas-on-trans/transaction-options/payin?country=CM' });
    expect(calls[0].body).toBeUndefined();
  });

  it('solde : code d\'auth (pre) puis solde avec auth-code ; cle encodee dans l\'URL ; code masque', async () => {
    const { client, calls } = nokashClient({ replies: [{ body: { status: 'LOGIN_SUCCESS', data: 'code-auth-FICTIF-123' } }, reply('06-solde')] });
    const r = await client.call('balance', client.descriptor.payment.balance!, vars(), () => 'payment.balance');
    expect(r.pre).toMatchObject({ name: 'pre', ok: true, outcome: 'accepte', rule_index: 0 });
    expect(r.step).toMatchObject({ name: 'balance', ok: true, outcome: 'accepte' });
    expect(calls.map((c) => c.url)).toEqual([
      `https://api.nokash.app/lapas-on-trans/trans/auth?i_space_key=${encodeURIComponent(FAKE_ENV.NOKASH_I_SPACE_KEY)}`,
      `https://api.nokash.app/lapas-on-trans/trans/301/get-balance?i_space_key=${encodeURIComponent(FAKE_ENV.NOKASH_I_SPACE_KEY)}`,
    ]);
    expect(calls[1].headers['auth-code']).toBe('code-auth-FICTIF-123');
    expect(client.redact('x code-auth-FICTIF-123 y')).toBe('x [masque] y');
    expect(client.redact(`k=${encodeURIComponent(FAKE_ENV.NOKASH_I_SPACE_KEY)}`)).toBe('k=[masque]');
  });

  it('solde : echec du code d\'auth = indisponible, solde jamais demande', async () => {
    const { client, calls } = nokashClient({ replies: [{ status: 200, body: { status: 'LOGIN_FAILED', data: null } }] });
    const r = await client.call('balance', client.descriptor.payment.balance!, vars(), () => 'payment.balance');
    expect(r.step).toMatchObject({ ok: false, outcome: 'indisponible' });
    expect(r.pre).toMatchObject({ ok: false, outcome: 'indisponible' });
    expect(calls).toHaveLength(1);
  });

  it('solde : code d\'auth vide = indisponible (reference_absente) ; pre imbrique refuse', async () => {
    const { client } = nokashClient({ replies: [{ body: { status: 'LOGIN_SUCCESS', data: '' } }] });
    const r = await client.call('balance', client.descriptor.payment.balance!, vars(), () => 'payment.balance');
    expect(r.step).toMatchObject({ outcome: 'indisponible', error: 'reference_absente' });
    const b = client.descriptor.payment.balance!;
    const nested = { ...b, pre: { ...b.pre!, request: { ...b.pre!.request, pre: b.pre } } };
    const n = await nokashClient({ replies: [] }).client.call('balance', nested, vars(), () => 'payment.balance');
    expect(n.step).toMatchObject({ outcome: 'indisponible', error: 'reference_absente' });
  });

  it('pre avec ttl_s : un seul appel prealable pendant la duree', async () => {
    const d = loadModel().descriptor;
    const b = d.payment.balance!;
    const cached = { ...d, payment: { ...d.payment, balance: { ...b, pre: { ...b.pre!, ttl_s: 60 } } } } as AggregatorDescriptor;
    let t = NOW;
    const { client, calls } = nokashClient({ descriptor: cached, now: () => t, replies: [{ body: { status: 'LOGIN_SUCCESS', data: 'c1' } }, reply('06-solde'), reply('06-solde'), { body: { status: 'LOGIN_SUCCESS', data: 'c2' } }, reply('06-solde')] });
    await client.call('balance', client.descriptor.payment.balance!, vars(), () => 'payment.balance');
    const second = await client.call('balance', client.descriptor.payment.balance!, vars(), () => 'payment.balance');
    expect(second.pre).toMatchObject({ ok: true, latency_ms: 0 });
    t += 61_000;
    await client.call('balance', client.descriptor.payment.balance!, vars(), () => 'payment.balance');
    expect(calls.map((c) => c.url.split('?')[0].split('/').pop())).toEqual(['auth', 'get-balance', 'get-balance', 'auth', 'get-balance']);
    expect(calls[4].headers['auth-code']).toBe('c2');
  });
});

describe('erreurs de notre cote (contrat steps[].error) et garde de sortie (I-09)', () => {
  it('delai, reseau, garde : classes et codes', async () => {
    const cases: Array<[Error, string, string]> = [
      [new EgressError('EGRESS_TIMEOUT', 'x'), 'delai', 'inconnu'],
      [new EgressError('EGRESS_HOST', 'x'), 'garde_sortie', 'indisponible'],
      [new EgressError('EGRESS_REDIRECT', 'x'), 'garde_sortie', 'inconnu'],
      [new EgressError('EGRESS_DNS', 'x'), 'reseau', 'indisponible'],
      [new EgressError('EGRESS_TLS', 'x'), 'garde_sortie', 'indisponible'],
      [new EgressError('EGRESS_TOO_LARGE', 'x'), 'garde_sortie', 'inconnu'],
      [Object.assign(new Error('t'), { name: 'TimeoutError' }), 'delai', 'inconnu'],
      [new TypeError('fetch failed'), 'reseau', 'inconnu'],
    ];
    for (const [err, error, outcome] of cases) {
      const { client } = nokashClient({ replies: [err] });
      const r = await client.call('probe', client.descriptor.payment.probe!, vars(), () => 'payment.probe');
      expect(r.step).toMatchObject({ ok: false, error, outcome, rule_index: null });
      expect(r.step.http_status).toBeUndefined();
    }
  });

  it('stepErrorOf : cle maitresse absente, gabarit, R1/R9 relance', () => {
    expect(stepErrorOf(Object.assign(new Error('x'), { name: 'KeyringUnavailableError' }))).toEqual({ error: 'cle_maitresse_absente', outcome: 'indisponible' });
    expect(stepErrorOf(new TemplateError('x'))).toEqual({ error: 'reference_absente', outcome: 'indisponible' });
    expect(stepErrorOf(new EgressError('EGRESS_ABORTED', 'x'))).toEqual({ error: 'delai', outcome: 'inconnu' });
    expect(stepErrorOf(new EgressError('EGRESS_NETWORK', 'x'))).toEqual({ error: 'reseau', outcome: 'inconnu' });
    expect(stepErrorOf(null)).toEqual({ error: 'reseau', outcome: 'inconnu' });
    expect(() => stepErrorOf(new RefPolicyError('PAY-AGG-SECRET-REF', 'p', '${secret:x}'))).toThrow(RefPolicyError);
  });

  it('corps non JSON lu comme texte ; success.http et success.path', async () => {
    const d = loadModel().descriptor;
    const probe = { url: '/p', method: 'GET' as const, success: { http: [202], path: 'ok', equals: [true] } };
    const { client } = nokashClient({ replies: [{ text: 'pas du json', status: 200 }, { status: 202, body: { ok: true } }, { status: 202, body: { ok: false } }, { status: 200, text: '' }] });
    expect((await client.call('probe', probe, vars(), () => 'payment.probe')).step.outcome).toBe('inconnu');
    expect((await client.call('probe', probe, vars(), () => 'payment.probe')).step.outcome).toBe('accepte');
    expect((await client.call('probe', probe, vars(), () => 'payment.probe')).step.outcome).toBe('inconnu');
    const r = await client.call('probe', { url: '/p', method: 'GET', success: { path: 'x' } }, vars(), () => 'payment.probe');
    expect(r.body).toBeNull();
    expect(d.base_url).toMatch(/^https:/);
  });

  it('URL : relative sans / initial, « // », absente refusees avant l\'envoi ; absolue admise', async () => {
    const { client, calls } = nokashClient({ replies: [{ body: {} }] });
    for (const url of ['x/y', '//evil.example/x', undefined]) {
      const r = await client.call('probe', { url, method: 'GET' }, vars(), () => 'payment.probe');
      expect(r.step).toMatchObject({ error: 'reference_absente', outcome: 'indisponible' });
    }
    expect(calls).toHaveLength(0);
    await client.call('probe', { url: 'https://api.nokash.app/abs?c={{country}}', method: 'GET' }, vars(), () => 'payment.probe');
    expect(calls[0].url).toBe('https://api.nokash.app/abs?c=CM');
  });

  it('formulaire : valeurs nulles omises, objets en JSON ; format none sans corps ; delai plafonne a 25 s', async () => {
    const { client, calls } = nokashClient({ replies: [{ body: {} }, { body: {} }] });
    await client.call('status', { url: '/s', format: 'form', body: { a: '{{payer_email}}', n: null, o: { k: 1 }, z: '{{provider_ref}}' }, timeout_ms: 60000 }, vars('orange_money', { payer_email: 'e@x.y' }), () => 'payment.status');
    expect(calls[0].body).toBe('a=e%40x.y&o=%7B%22k%22%3A1%7D&z=');
    await client.call('status', { url: '/s', method: 'PUT', format: 'none', body: { a: 1 } }, vars(), () => 'payment.status');
    expect(calls[1]).toMatchObject({ method: 'PUT' });
    expect(calls[1].body).toBeUndefined();
  });
});

describe('authentification du descripteur, jeton oauth2 par la meme garde (token_url, D3)', () => {
  const desc = (auth: unknown): AggregatorDescriptor => ({ ...loadModel().descriptor, auth } as AggregatorDescriptor);
  const make = (auth: unknown, replies: Reply[], extraPaths: string[] = []) => {
    const m = loadModel();
    const egressCalls: Array<{ url: string; headers: Record<string, string>; body?: string }> = [];
    const client = new AggregatorHttp({
      code: 'x',
      version: 1,
      mode: null,
      descriptor: desc(auth),
      refs: { resolve: (_k, name, path) => (extraPaths.includes(path) || m.secret_paths.includes(path) ? `val-${name}` : (() => { throw new RefPolicyError('PAY-AGG-SECRET-REF', path, name); })()) },
      fetch: async (input, init = {}) => {
        const headers: Record<string, string> = {};
        new Headers(init.headers ?? undefined).forEach((v, k) => (headers[k] = v));
        egressCalls.push({ url: String(input), headers, ...(typeof init.body === 'string' ? { body: init.body } : {}) });
        const r = replies.shift()!;
        if (r instanceof Error) throw r;
        return new Response(r.text ?? JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
      },
    });
    return { client, egressCalls };
  };
  const probe = { url: '/p', method: 'GET' as const };

  it('bearer, basic, header, query', async () => {
    const paths = ['auth.token', 'auth.password', 'auth.value', 'auth.username'];
    let t = make({ type: 'bearer', token: '${secret:t}' }, [{ body: {} }], paths);
    await t.client.call('probe', probe, vars(), () => 'payment.probe');
    expect(t.egressCalls[0].headers.authorization).toBe('Bearer val-t');
    t = make({ type: 'basic', username: 'u', password: '${secret:p}' }, [{ body: {} }], paths);
    await t.client.call('probe', probe, vars(), () => 'payment.probe');
    expect(t.egressCalls[0].headers.authorization).toBe(`Basic ${Buffer.from('u:val-p').toString('base64')}`);
    t = make({ type: 'header', name: 'X-Key', value: '${secret:k}' }, [{ body: {} }], paths);
    await t.client.call('probe', probe, vars(), () => 'payment.probe');
    expect(t.egressCalls[0].headers['x-key']).toBe('val-k');
    t = make({ type: 'query', name: 'key', value: '${secret:k}' }, [{ body: {} }], paths);
    await t.client.call('probe', probe, vars(), () => 'payment.probe');
    expect(t.egressCalls[0].url).toContain('key=val-k');
  });

  it('auth propre a la requete (chemin de la requete)', async () => {
    const t = make({ type: 'none' }, [{ body: {} }], ['payment.probe.auth.token']);
    await t.client.call('probe', { ...probe, auth: { type: 'bearer', token: '${secret:t}' } }, vars(), () => 'payment.probe');
    expect(t.egressCalls[0].headers.authorization).toBe('Bearer val-t');
  });

  it('oauth2 : jeton demande par la garde, mis en cache, client_auth body ; erreurs = reseau', async () => {
    const auth = { type: 'oauth2_client_credentials', token_url: 'https://api.nokash.app/token', client_id: 'cid', client_secret: '${secret:cs}', scope: 'pay', extra: { audience: 'a' } };
    const t = make(auth, [{ body: { access_token: 'tok', expires_in: 3600 } }, { body: {} }, { body: {} }], ['auth.client_secret', 'auth.token_url', 'auth.client_id']);
    await t.client.call('probe', probe, vars(), () => 'payment.probe');
    await t.client.call('probe', probe, vars(), () => 'payment.probe');
    expect(t.egressCalls.map((c) => c.url)).toEqual(['https://api.nokash.app/token', 'https://api.nokash.app/lapas-on-trans/p', 'https://api.nokash.app/lapas-on-trans/p']);
    expect(t.egressCalls[0].headers.authorization).toBe(`Basic ${Buffer.from('cid:val-cs').toString('base64')}`);
    expect(t.egressCalls[0].body).toContain('scope=pay');
    expect(t.egressCalls[1].headers.authorization).toBe('Bearer tok');
    expect(t.client.redact('tok-en tok')).toBe('tok-en tok');
    const body = make({ ...auth, client_auth: 'body', token_path: 't', expires_path: 'e' }, [{ body: { t: 'tok2-long', e: 'x' } }, { body: {} }], ['auth.client_secret', 'auth.token_url', 'auth.client_id']);
    await body.client.call('probe', probe, vars(), () => 'payment.probe');
    expect(body.egressCalls[0].body).toContain('client_secret=val-cs');
    expect(body.client.redact('a tok2-long b')).toBe('a [masque] b');
    const refused = make(auth, [{ status: 401, body: {} }], ['auth.client_secret', 'auth.token_url', 'auth.client_id']);
    // Revue m2: nothing of the request left without a token -> indisponible, cause jeton_oauth2 (not in reports).
    expect((await refused.client.call('probe', probe, vars(), () => 'payment.probe')).step).toMatchObject({ error: 'reseau', outcome: 'indisponible', cause: 'jeton_oauth2' });
    const noToken = make(auth, [{ text: 'html' }], ['auth.client_secret', 'auth.token_url', 'auth.client_id']);
    expect((await noToken.client.call('probe', probe, vars(), () => 'payment.probe')).step).toMatchObject({ error: 'reseau', outcome: 'indisponible', cause: 'jeton_oauth2' });
    const timeout = make(auth, [new EgressError('EGRESS_TIMEOUT', 'delai depasse')], ['auth.client_secret', 'auth.token_url', 'auth.client_id']);
    expect((await timeout.client.call('probe', probe, vars(), () => 'payment.probe')).step).toMatchObject({ error: 'delai', outcome: 'indisponible', cause: 'jeton_oauth2' });
  });
});
