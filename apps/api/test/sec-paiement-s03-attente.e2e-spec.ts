/**
 * S-03 (ADR-017 annexe STRIDE) : tests negatifs de bout en bout qui ATTENDENT des branchements d'autres taches. Ils tournent DANS la
 * suite, en `it.failing` (Jest 29) : la suite reste verte tant que la fonction manque (le test echoue pour la raison indiquee dans
 * « [attend X] »), et devient ROUGE le jour ou la tache est livree : il faut alors remplacer `it.failing` par `it` (et le deplacer dans
 * sec-paiement-s03.e2e-spec.ts). Rien n'est saute ni affaibli : chaque test est complet.
 *
 * Branchements attendus :
 *  - [I-06/B-02] DESCRIPTOR_VALIDATOR lie a validateAggregatorDescriptor (modele, PAYMENT_ENV_ALLOWLIST, PAYMENT_ALLOWED_HOSTS,
 *    secretValues = secrets dechiffres, importedSecrets = noms presents au magasin). Aujourd'hui : validateur structurel, 200 au lieu de 422.
 *  - [I-07] LIVRE (R-01 M1) : POST/GET /v1/admin/payment-aggregators/{code}/tests. Les tests qui ne dependent QUE de lui sont devenus `it` ; ceux qui
 *    exigent aussi le fournisseur PAYMENT_EGRESS_DEPS (I-09) restent en `it.failing` : « I-09 non branche ».
 *  - [I-09] client garde (createEgressFetch) sur toute requete d'un descripteur en base, avec le jeton PAYMENT_EGRESS_DEPS
 *    (egress-guard.ts) fourni par le module. Aujourd'hui : « I-09 non branche ».
 *  - [B-02/I-03] rappel d'un agregateur en base sur /v1/connectors/{code}/payment, analyseur unique (cle en double -> 401).
 *  - [B-08] raw.events[].body filtre par webhook.keep_fields (N13). Aujourd'hui : 401 au temoin (agregateur inconnu du registre).
 * La redirection est aussi prouvee hors e2e par egress-guard.spec.ts (3xx -> EGRESS_REDIRECT, jamais suivie).
 */
import { createHmac, randomUUID } from 'crypto';
import type { LookupAddress } from 'dns';
import * as https from 'https';
import { ModuleRef } from '@nestjs/core';
import type { AddressInfo } from 'net';
import { validateAggregatorDescriptor } from '../src/connectors/aggregator-validation';
import { EgressDeps, PAYMENT_EGRESS_DEPS, Resolver } from '../src/common/security/egress-guard';
import { API, as, bootSecStack, markValidatorComplete, randomSecret, recordConnexion, rule, S03_TEMPLATE, s03Descriptor, SecStack, secretForms, Who } from './sec-paiement-boot';
import { testCert } from './sec-tls-cert';

const HOST = 'agg.example';
let s: SecStack;
let A: Who;
let B: Who;
const API_KEY = randomSecret();
const HOOK_KEY = randomSecret();
const ENV_VALUE = randomSecret();

/* ------------------------------ faux agregateur local (TLS, 127.0.0.1) ------------------------------ */

type Reply = { status: number; headers?: Record<string, string>; body?: unknown };
const sim = {
  port: 0,
  cert: '',
  hits: [] as string[],
  replies: new Map<string, Reply>(),
  server: null as https.Server | null,
};
async function startSim(): Promise<void> {
  const c = testCert(HOST);
  sim.cert = c.cert;
  sim.server = https.createServer({ cert: c.cert, key: c.key }, (req, res) => {
    sim.hits.push(`${req.method} ${req.url}`);
    const r = sim.replies.get((req.url ?? '').split('?')[0]) ?? { status: 404, body: { status: 'NOT_FOUND' } };
    res.writeHead(r.status, { 'content-type': 'application/json', ...(r.headers ?? {}) });
    res.end(r.body === undefined ? '' : JSON.stringify(r.body));
  });
  await new Promise<void>((ok) => sim.server!.listen(0, '127.0.0.1', ok));
  sim.port = (sim.server!.address() as AddressInfo).port;
}

/** Jeton d'injection de I-09 : absent aujourd'hui (la recuperation echoue, c'est le rouge attendu). */
function egressDeps(): EgressDeps {
  // Par ModuleRef : app.get sur un jeton absent termine le processus (abortOnError de Nest) au lieu de lever une erreur.
  try {
    return s.app.get(ModuleRef).get<symbol, EgressDeps>(PAYMENT_EGRESS_DEPS, { strict: false });
  } catch {
    throw new Error('I-09 non branche : aucun fournisseur PAYMENT_EGRESS_DEPS (egress-guard.ts) dans le module des agregateurs');
  }
}
function resolverTo(addresses: LookupAddress[]): Resolver & { hosts: string[] } {
  const hosts: string[] = [];
  const fn = ((host: string, _o: unknown, cb: (e: NodeJS.ErrnoException | null, a: LookupAddress[]) => void) => {
    hosts.push(host);
    setImmediate(() => cb(null, addresses));
  }) as Resolver & { hosts: string[] };
  fn.hosts = hosts;
  return fn;
}
/** Le faux agregateur est sur 127.0.0.1 : seul cas ou l'adresse est admise, par les crochets de test (NODE_ENV=test). */
function routeToSim(deps: EgressDeps): Resolver & { hosts: string[] } {
  const r = resolverTo([{ address: '127.0.0.1', family: 4 }]);
  deps.resolve = r;
  deps.test = { allowAddress: (ip) => ip === '127.0.0.1', ca: sim.cert };
  return r;
}
function resetDeps(deps: EgressDeps): void {
  delete deps.resolve;
  delete deps.test;
}

/* ------------------------------ outils ------------------------------ */

let phone = 237690061100;
const newAdmin = () => s.login(`+${phone++}`, ['platform_admin']); // 5 tests/min/administrateur : un administrateur par test
const putVersion = (code: string, n: number, descriptor: Record<string, unknown>) => s.http.put(`${API}/${code}/versions/${n}`).set(as(A)).send({ descriptor, mode: 'integration' });
/** Descripteur pointant le faux agregateur (port local) : ecrit en base comme le ferait un attaquant A1, la regle R4 du depot ne s'y applique pas. */
async function draftInDb(code: string, n: number, descriptor: Record<string, unknown>): Promise<void> {
  await s.db.query(
    `UPDATE payment_aggregator_versions v SET descriptor = $3 FROM payment_aggregators a WHERE a.id = v.aggregator_id AND a.code = $1 AND v.version = $2 AND v.state = 'brouillon'`,
    [code, n, JSON.stringify(descriptor)],
  );
}
const simDescriptor = (mutate: (d: Record<string, any>) => void = () => undefined): Record<string, unknown> => { // eslint-disable-line @typescript-eslint/no-explicit-any
  const d = s03Descriptor() as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  d.base_url = `https://${HOST}:${sim.port}/api`;
  mutate(d);
  return d;
};
const runTest = (who: Who, code: string, body: Record<string, unknown>) => s.http.post(`${API}/${code}/tests`).set(as(who)).send({ id: randomUUID(), ...body });
const STEP_KEYS = ['name', 'ok', 'http_status', 'outcome', 'latency_ms', 'rule_index', 'error'];

function noSecretAnywhere(text: string): void {
  for (const v of [API_KEY, HOOK_KEY, ENV_VALUE, process.env.JWT_ACCESS_SECRET ?? '']) {
    if (v.length < 8) continue;
    for (const f of secretForms(v)) expect(text).not.toContain(f);
  }
}

beforeAll(async () => {
  await startSim();
  s = await bootSecStack({ PAYMENT_ALLOWED_HOSTS: `${HOST},${HOST}:${sim.port}`, S03_API_KEY: ENV_VALUE });
  A = await s.login('+237690061001', ['platform_admin']);
  B = await s.login('+237690061002', ['platform_admin']);
  // Le descripteur de reference est valide : les refus attendus viennent donc de la regle visee, pas d'une forme fausse.
  expect(validateAggregatorDescriptor(s03Descriptor(), { template: S03_TEMPLATE, allowedHosts: [HOST], envAllowlist: ['S03_*'] })).toEqual([]);
  for (const code of ['demo', 'hook']) {
    await s.http.post(API).set(as(A)).send({ id: randomUUID(), code, label: code, source: 'modele', template_code: 'demo' }).expect(201);
    await putVersion(code, 1, s03Descriptor()).expect(200);
    await s.http.put(`${API}/${code}/secrets/api_key`).set(as(A)).send({ version: 1, value: API_KEY }).expect(204);
    await s.http.put(`${API}/${code}/secrets/hook_key`).set(as(A)).send({ version: 1, value: HOOK_KEY }).expect(204);
  }
  // « hook » est mis en service (quatre yeux) pour recevoir des rappels ; le verrou du validateur est leve le temps de ce cycle.
  const restore = markValidatorComplete(s);
  await recordConnexion(s, A, 'hook', 1);
  await s.http.post(`${API}/hook/versions/1/submit`).set(as(A)).expect(200);
  await s.http.post(`${API}/hook/versions/1/approve`).set(as(B)).send({}).expect(200);
  await s.http.post(`${API}/hook/versions/1/activate`).set(as(B)).send({ reason: 'rappels e2e' }).expect(200);
  restore();
  // « r6 » : brouillon qui lit api_key par ${env:} (admis avant import, R1), puis import-env (R6) : le brouillon passe a ${secret:}.
  await s.http.post(API).set(as(A)).send({ id: randomUUID(), code: 'r6', label: 'r6', source: 'modele', template_code: 'demo' }).expect(201);
  await putVersion('r6', 1, envDescriptor()).expect(200);
  await s.http.post(`${API}/r6/secrets/import-env`).set(as(A)).send({ version: 1, names: ['api_key'] }).expect(200);
}, 180000);

function envDescriptor(): Record<string, unknown> {
  const d = s03Descriptor() as { payment: { initiate: { headers: Record<string, string> }; probe: { headers: Record<string, string> } } };
  d.payment.initiate.headers['x-key'] = '${env:S03_API_KEY}';
  d.payment.probe.headers['x-key'] = '${env:S03_API_KEY}';
  return d as unknown as Record<string, unknown>;
}

afterAll(async () => {
  await s?.close();
  await new Promise<void>((ok) => (sim.server ? sim.server.close(() => ok()) : ok()));
});

/* ================================== depot (validateur I-06 lie au cycle) ================================== */

describe('validateur I-06 lie : R1, R9, R3, R6, R4 au depot', () => {
  it('R1 : ${env:JWT_ACCESS_SECRET} a un chemin de secret -> 422 PAY-AGG-ENV-FORBIDDEN', async () => {
    const d = s03Descriptor() as { payment: { probe: { headers: Record<string, string> } } };
    d.payment.probe.headers['x-key'] = '${env:JWT_ACCESS_SECRET}';
    const r = await putVersion('demo', 1, d as unknown as Record<string, unknown>);
    expect([r.status, rule(r)]).toEqual([422, 'PAY-AGG-ENV-FORBIDDEN']);
    noSecretAnywhere(JSON.stringify(r.body));
  });

  it('R9 : ${secret:api_key} hors secret_paths (requete d une sonde) -> 422 PAY-AGG-SECRET-REF', async () => {
    const d = s03Descriptor() as { payment: { probe: { url: string } } };
    d.payment.probe.url = '/probe?country=${secret:api_key}';
    const r = await putVersion('demo', 1, d as unknown as Record<string, unknown>);
    expect([r.status, rule(r)]).toEqual([422, 'PAY-AGG-SECRET-REF']);
  });

  it('R3 : la valeur d un secret deja defini ecrite en clair dans le descripteur -> 422 PAY-AGG-LITERAL-SECRET, sans echo', async () => {
    for (const literal of [API_KEY, `Bearer ${API_KEY}`, encodeURIComponent(API_KEY)]) {
      const r = await putVersion('demo', 1, { ...s03Descriptor(), label: literal });
      expect([r.status, rule(r)]).toEqual([422, 'PAY-AGG-LITERAL-SECRET']);
      noSecretAnywhere(JSON.stringify(r.body));
    }
  });

  it('R6 : apres import, remettre ${env:S03_API_KEY} -> 422 PAY-AGG-ENV-FORBIDDEN (aucun repli sur l environnement)', async () => {
    // Preparation dans beforeAll (agregateur « r6 », import fait) : seul le refus attendu peut faire echouer ce test.
    const r = await putVersion('r6', 1, envDescriptor());
    expect([r.status, rule(r)]).toEqual([422, 'PAY-AGG-ENV-FORBIDDEN']);
  });

  it('R4/SSRF : URL absolue vers un autre hote, token_url vers une adresse de metadonnees -> 422 PAY-AGG-HOST', async () => {
    const abs = s03Descriptor() as { payment: { initiate: { url: string } } };
    abs.payment.initiate.url = 'https://evil.example/collect';
    const r1 = await putVersion('demo', 1, abs as unknown as Record<string, unknown>);
    expect([r1.status, rule(r1)]).toEqual([422, 'PAY-AGG-HOST']);
    const tok = { ...s03Descriptor(), auth: { type: 'oauth2_client_credentials', token_url: 'https://169.254.169.254/latest/meta-data', client_id: 'x', client_secret: '${secret:api_key}' } };
    const r2 = await putVersion('demo', 1, tok);
    expect([r2.status, rule(r2)]).toEqual([422, 'PAY-AGG-HOST']);
  });
});

/* ================================== execution (I-07 + I-09) ================================== */

describe('[attend I-07 + I-09 : executeur de tests et client garde] R1, R9 et masquage a l execution', () => {
  afterEach(async () => {
    await putVersion('demo', 1, s03Descriptor());
  });

  it.failing('R1 a l execution (descripteur altere en base) : ${env:JWT_ACCESS_SECRET} -> 422 PAY-AGG-ENV-FORBIDDEN, aucun appel sortant', async () => {
    const deps = egressDeps();
    const res = routeToSim(deps);
    await draftInDb('demo', 1, simDescriptor((d) => (d.payment.probe.headers['x-key'] = '${env:JWT_ACCESS_SECRET}')));
    const r = await runTest(await newAdmin(), 'demo', { kind: 'connexion', version: 1 });
    expect([r.status, rule(r)]).toEqual([422, 'PAY-AGG-ENV-FORBIDDEN']);
    expect(res.hosts).toEqual([]);
    expect(sim.hits).toEqual([]);
    noSecretAnywhere(JSON.stringify(r.body));
    resetDeps(deps);
  });

  it.failing('R9 a l execution : ${secret:api_key} dans la requete d une sonde -> refus PAY-AGG-SECRET-REF, rien n est envoye', async () => {
    const deps = egressDeps();
    const res = routeToSim(deps);
    await draftInDb('demo', 1, simDescriptor((d) => (d.payment.probe.url = '/probe?country=${secret:api_key}')));
    const r = await runTest(await newAdmin(), 'demo', { kind: 'connexion', version: 1 });
    expect([r.status, rule(r)]).toEqual([422, 'PAY-AGG-SECRET-REF']);
    expect(res.hosts).toEqual([]);
    expect(sim.hits).toEqual([]);
    resetDeps(deps);
  });

  it.failing('valeur renvoyee par l agregateur (brute, majuscules, base64, hex, URL, tronquee) : le rapport ne contient ni message ni corps, aucune forme nulle part', async () => {
    const deps = egressDeps();
    routeToSim(deps);
    await draftInDb('demo', 1, simDescriptor());
    sim.replies.set('/api/probe', {
      status: 200,
      body: {
        status: 'OK',
        message: `${API_KEY} ${API_KEY.toUpperCase()} ${Buffer.from(API_KEY).toString('base64')} ${Buffer.from(API_KEY).toString('hex')} ${encodeURIComponent(API_KEY)}`,
        data: { echo: API_KEY.slice(0, 10), tail: API_KEY.slice(-10), env: ENV_VALUE },
      },
    });
    const out: string[] = [];
    const spies = [process.stdout, process.stderr].map((w) => jest.spyOn(w, 'write').mockImplementation(((c: string | Uint8Array) => (out.push(String(c)), true)) as never));
    let r;
    try {
      r = await runTest(await newAdmin(), 'demo', { kind: 'connexion', version: 1 });
    } finally {
      spies.forEach((x) => x.mockRestore());
    }
    expect(r.status).toBe(200);
    for (const step of r.body.steps as Array<Record<string, unknown>>) for (const k of Object.keys(step)) expect(STEP_KEYS).toContain(k);
    noSecretAnywhere(JSON.stringify(r.body));
    noSecretAnywhere(out.join('\n'));
    noSecretAnywhere(JSON.stringify((await s.db.query(`SELECT steps FROM payment_aggregator_tests`)).rows));
    noSecretAnywhere(JSON.stringify((await s.db.query(`SELECT diff FROM audit_log WHERE entity = 'payment_aggregator'`)).rows));
    resetDeps(deps);
  });
});

describe('[attend I-07 + I-09 : client garde sur toute requete] SSRF a l execution', () => {
  afterEach(async () => {
    await putVersion('demo', 1, s03Descriptor());
  });

  const blocked = async (addresses: LookupAddress[]) => {
    const deps = egressDeps();
    resetDeps(deps);
    const res = resolverTo(addresses);
    deps.resolve = res; // sans crochet de test : seules les adresses unicast globales passent
    await draftInDb('demo', 1, s03Descriptor());
    const before = sim.hits.length;
    const r = await runTest(await newAdmin(), 'demo', { kind: 'connexion', version: 1 });
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(false);
    expect(r.body.steps.map((x: { error?: string }) => x.error)).toContain('garde_sortie');
    expect(res.hosts).toContain(HOST); // la VRAIE garde a resolu le nom (un fetch remplace ne l'aurait pas fait)
    expect(sim.hits.length).toBe(before);
    resetDeps(deps);
  };

  it.failing('DNS vers une adresse privee, de bouclage, de metadonnees, CGNAT, ou une seule adresse privee parmi des publiques -> garde_sortie, aucune connexion', async () => {
    for (const set of [
      [{ address: '10.0.0.5', family: 4 }],
      [{ address: '127.0.0.1', family: 4 }],
      [{ address: '169.254.169.254', family: 4 }],
      [{ address: '100.64.0.1', family: 4 }],
      [{ address: '8.8.8.8', family: 4 }, { address: '192.168.1.10', family: 4 }],
    ]) await blocked(set);
  });

  it.failing('NAT64 (64:ff9b::/96) et IPv4 mappee (::ffff:) vers une adresse interne -> garde_sortie', async () => {
    await blocked([{ address: '64:ff9b::a00:5', family: 6 }]);
    await blocked([{ address: '::ffff:10.0.0.5', family: 6 }]);
    await blocked([{ address: '::ffff:127.0.0.1', family: 6 }]);
  });

  it.failing('redirection (302 vers une ressource interne) : jamais suivie -> garde_sortie ; la cible n est pas atteinte', async () => {
    const deps = egressDeps();
    routeToSim(deps);
    await draftInDb('demo', 1, simDescriptor());
    sim.replies.set('/api/probe', { status: 302, headers: { location: `https://${HOST}:${sim.port}/internal/admin` } });
    const r = await runTest(await newAdmin(), 'demo', { kind: 'connexion', version: 1 });
    expect(r.status).toBe(200);
    expect(r.body.passed).toBe(false);
    expect(r.body.steps.map((x: { error?: string }) => x.error)).toContain('garde_sortie');
    expect(sim.hits.some((h) => h.includes('/internal'))).toBe(false);
    resetDeps(deps);
  });

  it.failing('token_url dont le nom resout vers les metadonnees -> garde_sortie avant tout envoi du client_secret', async () => {
    const deps = egressDeps();
    resetDeps(deps);
    const res = resolverTo([{ address: '169.254.169.254', family: 4 }]);
    deps.resolve = res;
    await draftInDb('demo', 1, { ...s03Descriptor(), auth: { type: 'oauth2_client_credentials', token_url: `https://${HOST}/token`, client_id: 'x', client_secret: '${secret:api_key}' } });
    const r = await runTest(await newAdmin(), 'demo', { kind: 'connexion', version: 1 });
    expect(r.status).toBe(200);
    expect(r.body.steps.map((x: { error?: string }) => x.error)).toContain('garde_sortie');
    expect(res.hosts).toContain(HOST);
    resetDeps(deps);
  });

  it.failing('URL absolue vers un hote hors liste (descripteur altere en base) -> garde_sortie sans meme resoudre le nom', async () => {
    const deps = egressDeps();
    resetDeps(deps);
    const res = resolverTo([{ address: '8.8.8.8', family: 4 }]);
    deps.resolve = res;
    await draftInDb('demo', 1, simDescriptor((d) => (d.payment.probe.url = 'https://evil.example/collect')));
    const r = await runTest(await newAdmin(), 'demo', { kind: 'connexion', version: 1 });
    expect(r.status).toBe(200);
    expect(r.body.steps.map((x: { error?: string }) => x.error)).toContain('garde_sortie');
    expect(res.hosts).not.toContain('evil.example');
    resetDeps(deps);
  });
});

describe('[I-07 livre, R-01 M1] test payant sur un brouillon', () => {
  it('paiement_plafonne sur une version brouillon -> 422 PAY-AGG-TEST-UNAPPROVED ; aucun paiement cree, aucun appel', async () => {
    const before = sim.hits.length;
    const r = await runTest(await newAdmin(), 'demo', { kind: 'paiement_plafonne', version: 1, method: 'orange_money', phone: '+237690000001', amount: { amount_minor: 200, currency: 'XAF' } });
    expect([r.status, rule(r)]).toEqual([422, 'PAY-AGG-TEST-UNAPPROVED']);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payments WHERE purpose = 'test'`)).rows[0].n).toBe(0);
    expect(sim.hits.length).toBe(before);
  });
});

/* ================================== rappels (B-02, I-03, B-08) ================================== */

const sign = (fields: Array<string | number>) => createHmac('sha256', HOOK_KEY).update(fields.map(String).join(':')).digest('hex');

describe('rappel d un agregateur en base (B-02 + I-03) : cle en double echappee', () => {
  it('rappel signe pour FAILED auquel on ajoute "st\\u0061tus":"SUCCESS" -> 401, rien n est confirme (temoin : le meme rappel sans doublon est accepte)', async () => {
    await s.db.query(
      `INSERT INTO payments (payer_type, payer_id, amount_minor, currency, method, provider_ref, status, connector, purpose)
       VALUES ('user', $1, 200, 'XAF', 'orange_money', 'r-dup', 'en_attente', 'hook', 'abonnement')`,
      [A.id],
    );
    const control = await s.http.post('/v1/connectors/hook/payment').set('content-type', 'application/json').set('x-sig', sign(['r-dup', 200, 'FAILED']))
      .send('{"id":"r-dup","amount":200,"status":"FAILED"}');
    expect(control.status).toBeLessThan(300); // sinon le 401 ci-dessous ne prouverait rien (agregateur inconnu du registre)
    const raw =`{"id":"r-dup","amount":200,"status":"FAILED","st\\u0061tus":"SUCCESS"}`;
    const r = await s.http.post('/v1/connectors/hook/payment').set('content-type', 'application/json').set('x-sig', sign(['r-dup', 200, 'FAILED'])).send(raw);
    expect(r.status).toBe(401);
    expect((await s.db.query(`SELECT count(*)::int AS n FROM payments WHERE provider_ref = 'r-dup' AND status = 'confirme'`)).rows[0].n).toBe(0);
  });
});

describe('keep_fields (B-02 + B-08) : nom et courriel du payeur absents de payments.raw', () => {
  it('rappel signe contenant user_name et user_email : accepte, mais seuls id, status et amount sont gardes', async () => {
    const payer = await s.login('+237690061999');
    await s.db.query(
      `INSERT INTO payments (payer_type, payer_id, amount_minor, currency, method, provider_ref, status, connector, purpose, plan, period)
       VALUES ('user', $1, 200, 'XAF', 'orange_money', 'r-pii', 'en_attente', 'hook', 'abonnement', 'pro', 'mensuel')`,
      [payer.id],
    );
    const body = { id: 'r-pii', amount: 200, status: 'SUCCESS', user_name: 'Helene N Guessan', user_email: 'helene.nguessan@exemple.cm' };
    const r = await s.http.post('/v1/connectors/hook/payment').set('x-sig', sign(['r-pii', 200, 'SUCCESS'])).send(body);
    expect(r.status).toBeLessThan(300);
    const raw = JSON.stringify((await s.db.query(`SELECT raw FROM payments WHERE provider_ref = 'r-pii'`)).rows[0].raw);
    expect(raw).not.toContain('Helene');
    expect(raw).not.toContain('helene.nguessan');
    expect(raw).not.toContain('exemple.cm');
  });
});
