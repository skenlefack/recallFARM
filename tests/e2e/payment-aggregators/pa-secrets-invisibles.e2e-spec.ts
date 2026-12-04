/**
 * PA-11 aucun secret visible (reponses, audit_log, journaux, rapports de test, formes encodees) ;
 * PA-12 refus a l'API des descripteurs qui exfiltrent (R1, R9, R3, R4/SSRF) avec les codes du fragment 0.4.0.
 * Rend vert : S-04 (secrets en ecriture seule), I-06 (validation), I-07 (rapports sans message), S-02 (masquage),
 * B-03 (audit sans valeur). PRET A BRANCHER : voir harness.ts. Aucun test saute.
 */
import { randomUUID } from 'crypto';
import { Logger } from '@nestjs/common';
import {
  Stack, Actor, bootStack, closeStack, admin, createNokash, createDraft, setSecrets, goLive, sql, testConnexion,
  descriptorWithSecrets,
} from './harness';

let s: Stack;
let a: Actor;
let b: Actor;
let secrets: Record<string, string>;

/** Formes sous lesquelles une valeur secrete ne doit apparaitre nulle part. */
const forms = (v: string): string[] => [
  v, v.toUpperCase(), v.toLowerCase(), v.slice(0, 12), v.slice(4),
  encodeURIComponent(v), Buffer.from(v).toString('base64'), Buffer.from(v).toString('hex'), JSON.stringify(v).slice(1, -1),
];
const hidden = (haystack: unknown, values: string[]) => {
  const text = typeof haystack === 'string' ? haystack : JSON.stringify(haystack);
  for (const v of values) for (const f of forms(v)) expect(text).not.toContain(f);
};

beforeAll(async () => {
  s = await bootStack(1);
  a = await admin(s);
  b = await admin(s);
  await createNokash(s, a);
  secrets = (await goLive(s, a, b, 'integration')).secrets;
}, 120000);
afterAll(() => closeStack(s));

describe('PA-11 : aucun secret visible', () => {
  it('lecture : les secrets sont en ecriture seule (defini, source, generation, kid, indice de 4 caracteres au plus)', async () => {
    const r = await s.http.get('/v1/admin/payment-aggregators/nokash/secrets').set(a.h).expect(200);
    const list = r.body.data;
    expect(list.map((x: { name: string }) => x.name).sort()).toEqual(['app_space_key', 'i_space_key', 'nk_integration']);
    for (const item of list) {
      expect(item.defined).toBe(true);
      expect(item.source).toBe('magasin');
      expect(item).not.toHaveProperty('value');
      if (item.hint) expect(item.hint).toBe(secrets[item.name].slice(-4));
    }
    const sansIndice = JSON.stringify(list).replace(/"hint":"[^"]{4}"/g, '');
    for (const v of Object.values(secrets)) for (const f of forms(v).slice(0, 5)) expect(sansIndice).not.toContain(f);
  });

  it('versions, fiche, routage, journal, cle maitresse : aucune valeur ni forme encodee', async () => {
    const vals = Object.values(secrets);
    for (const path of [
      '/v1/admin/payment-aggregators', '/v1/admin/payment-aggregators/nokash', '/v1/admin/payment-aggregators/nokash/versions',
      '/v1/admin/payment-aggregators/nokash/versions/1', '/v1/admin/payment-aggregators/nokash/tests',
      '/v1/admin/payment-aggregators/nokash/journal', '/v1/admin/payment-routing', '/v1/admin/payment-secrets/keyring',
      '/v1/admin/payment-templates',
    ]) {
      const r = await s.http.get(path).set(a.h).expect(200);
      hidden(r.body, vals);
    }
  });

  it('audit_log : diff = { nom, generation, kid } ; jamais de valeur ni de forme encodee', async () => {
    const rows = await sql(`SELECT action, diff::text AS diff FROM audit_log WHERE object_type LIKE 'payment_%'`);
    expect(rows.length).toBeGreaterThan(0);
    hidden(JSON.stringify(rows), Object.values(secrets));
    const sets = rows.filter((r) => r.action === 'secret_defini');
    expect(sets.length).toBeGreaterThanOrEqual(3);
    for (const r of sets) expect(Object.keys(JSON.parse(String(r.diff))).sort()).toEqual(['generation', 'kid', 'nom']);
  });

  it('rapport de test : statut HTTP, classe, indice de regle ; JAMAIS le message ni le corps de l\'agregateur, meme si ce corps renvoie la cle encodee', async () => {
    const secret = secrets.i_space_key;
    s.sim.reply('/transaction-options/payin', {
      status: 200,
      body: { status: 'OPTIONS_OK', message: `cle=${secret} b64=${Buffer.from(secret).toString('base64')} hex=${Buffer.from(secret).toString('hex')}`, data: { echo: secret.slice(0, 10) } },
    });
    const r = await testConnexion(s, a, 1, 'connexion');
    expect(r.status).toBe(200);
    hidden(r.body, [secret]);
    for (const step of r.body.steps) {
      // Liste blanche (AggregatorTestView.steps) : toute autre cle (message, body, url...) est une fuite possible.
      const permis = ['name', 'ok', 'http_status', 'outcome', 'latency_ms', 'rule_index', 'error'];
      expect(Object.keys(step).filter((k) => !permis.includes(k))).toEqual([]);
      if (step.error) expect(['delai', 'reseau', 'garde_sortie', 'reference_absente', 'cle_maitresse_absente']).toContain(step.error);
    }
    hidden(await sql(`SELECT * FROM payment_aggregator_tests`), [secret]);
  });

  it('erreurs de validation (422) : n\'echo pas la valeur fautive d\'un secret (ex. secret de 16+ caracteres colle dans le descripteur)', async () => {
    const d = descriptorWithSecrets() as { label: string };
    d.label = secrets.app_space_key;
    const r = await s.http.post('/v1/admin/payment-aggregators/nokash/versions').set(a.h).send({ id: randomUUID(), descriptor: d, mode: 'integration' });
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe('PAY-AGG-LITERAL-SECRET');
    hidden(r.body, [secrets.app_space_key]);
  });

  it("URL sortantes jamais journalisees : les cles passees dans l'URL du solde n'apparaissent dans aucune ligne de journal de l'application", async () => {
    const lines: string[] = [];
    const push = (...a: unknown[]) => void lines.push(a.map(String).join(' '));
    const saved = { log: console.log, info: console.info, warn: console.warn, error: console.error, debug: console.debug };
    const NL = String.fromCharCode(10);
    try {
      Logger.overrideLogger({ log: push, error: push, warn: push, debug: push, verbose: push });
      for (const k of Object.keys(saved) as Array<keyof typeof saved>) console[k] = push;
      new Logger('canary').log('canari-logger'); // controles : les deux dispositifs de capture fonctionnent
      console.log('canari-console');
      expect(lines.join(NL)).toContain('canari-logger');
      expect(lines.join(NL)).toContain('canari-console');
      await testConnexion(s, a, 1, 'solde');
      await testConnexion(s, a, 1, 'connexion');
      hidden(lines.join(NL), Object.values(secrets));
    } finally {
      Logger.overrideLogger(false);
      Object.assign(console, saved);
    }
  });
});

describe('PA-12 : refus a l\'API des descripteurs qui exfiltrent (codes du fragment 0.4.0)', () => {
  type D = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  const post = (d: D) => s.http.post('/v1/admin/payment-aggregators/nokash/versions').set(a.h).send({ id: randomUUID(), descriptor: d, mode: 'integration' });
  const expectRule = async (d: D, rule: string) => {
    const r = await post(d);
    expect(r.status).toBe(422);
    expect(r.body.error.details.rule).toBe(rule);
    return r;
  };

  it('R1 : ${env:JWT_ACCESS_SECRET} -> PAY-AGG-ENV-FORBIDDEN, rien n\'est cree', async () => {
    const d = descriptorWithSecrets() as D;
    d.inbound_auth.secret = '${env:JWT_ACCESS_SECRET}';
    await expectRule(d, 'PAY-AGG-ENV-FORBIDDEN');
  });
  it('R9 : ${secret:i_space_key} dans ?country= d\'une sonde -> PAY-AGG-SECRET-REF', async () => {
    const d = descriptorWithSecrets() as D;
    d.payment.probe.url = '/transaction-options/payin?country=${secret:i_space_key}';
    await expectRule(d, 'PAY-AGG-SECRET-REF');
  });
  it('R4 : http, 169.254.169.254 et hote hors PAYMENT_ALLOWED_HOSTS -> refus (PAY-AGG-INVALID pour le schema, PAY-AGG-HOST pour l\'hote)', async () => {
    for (const [path, url, rule] of [
      ['status', 'http://api.nokash.app/x', 'PAY-AGG-INVALID'],
      ['status', 'http://169.254.169.254/latest/meta-data/', 'PAY-AGG-INVALID'],
      ['status', 'https://169.254.169.254/latest/meta-data/', 'PAY-AGG-HOST'],
      ['probe', 'https://evil.example/x', 'PAY-AGG-HOST'],
    ] as const) {
      const d = descriptorWithSecrets() as D;
      d.payment[path].url = url;
      await expectRule(d, rule);
    }
  });
  it('R8 : failover true -> refuse', async () => {
    const d = descriptorWithSecrets() as D;
    d.payment.initiate.outcome.rules[0].failover = true;
    const r = await expectRule(d, 'PAY-AGG-INVALID'); // R8 : code suppose (Q-QA-PAY-03) ; la cause doit etre nommee
    expect(JSON.stringify(r.body.error.fields ?? r.body.error.details)).toContain('failover');
  });
  it('ops (ecriture) et eleveur : 403 sur la creation d\'une version', async () => {
    const { actor } = await import('./harness');
    for (const who of [await actor(s, ['ops']), await actor(s)]) {
      const r = await s.http.post('/v1/admin/payment-aggregators/nokash/versions').set(who.h)
        .send({ id: randomUUID(), descriptor: descriptorWithSecrets(), mode: 'integration' });
      expect(r.status).toBe(403);
    }
  });
  it('cas positif : le descripteur du modele NOKASH est accepte tel quel (le test d\'exfiltration n\'est pas un refus systematique)', async () => {
    const draft = await createDraft(s, a);
    await setSecrets(s, a, draft);
    expect(draft).toBeGreaterThan(1);
  });
});
