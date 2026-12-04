/**
 * I-06 (ADR-017 D2, D8) : validateur des descripteurs d'agregateurs (forme + R1-R9). Le modele NOKASH reel
 * (infra/providers/modeles/nokash.json) sert de base ; chaque regle est prouvee par une mutation. Valeurs fictives.
 */
import { loadModel } from '../testing/nokash-kit';
import {
  AggregatorTemplateRef,
  PayerFieldSpec,
  aggregatorIssuesAsError,
  AggregatorValidationOptions,
  checkPayerValue,
  normalizePayerValue,
  matchesPayerFormat,
  validateAggregatorDescriptor,
} from './aggregator-validation';

/**
 * `any` justifie (revue I-06 m6) : copie JSON du descripteur de test, mutee en profondeur par des dizaines de cas
 * (d.payment.initiate.body.x = ...). Rien n'est lu sans controle : chaque document mute passe par le validateur,
 * dont l'entree est `unknown`. Le seul alias est ici.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- voir ci-dessus
type TestDoc = Record<string, any>;

// Template of contract 0.5.0 (format ferme, redirect_hosts checkout.nokash.co, solde sans result).
const MODEL = loadModel() as unknown as {
  fields: AggregatorTemplateRef['fields'];
  secret_paths: string[];
  descriptor: TestDoc;
};
const template: AggregatorTemplateRef = { fields: MODEL.fields, secret_paths: MODEL.secret_paths };
const base: AggregatorValidationOptions = { template, allowedHosts: ['api.nokash.app'] };
const fresh = () => JSON.parse(JSON.stringify(MODEL.descriptor)) as TestDoc;
const run = (d: unknown, o: Partial<AggregatorValidationOptions> = {}) => validateAggregatorDescriptor(d, { ...base, ...o });
const rules = (d: unknown, o: Partial<AggregatorValidationOptions> = {}) => run(d, o).map((i) => i.rule);

describe('validateAggregatorDescriptor : modele NOKASH', () => {
  it('le descripteur du modele NOKASH est accepte (hote autorise, references declarees)', () => {
    expect(run(fresh())).toEqual([]);
  });

  it('refuse un descripteur qui n\'est pas un objet', () => {
    expect(rules(null)).toEqual(['PAY-AGG-INVALID']);
    expect(rules([])).toEqual(['PAY-AGG-INVALID']);
  });
});

describe('keep_fields : jamais un chemin par __proto__, constructor ou prototype (m-5)', () => {
  it.each(['__proto__.x', 'a.constructor.b', 'prototype', 'a.__proto__'])('refuse %s', (path) => {
    const d = fresh();
    d.payment.webhook.keep_fields = ['id', path];
    expect(run(d).map((i) => i.path)).toEqual(['payment.webhook.keep_fields.1']);
    expect(rules(d)).toEqual(['PAY-AGG-INVALID']);
  });
  it('admet les noms ordinaires, dont ceux qui contiennent ces mots', () => {
    const d = fresh();
    d.payment.webhook.keep_fields = ['id', 'constructor_id', 'a.prototype_x', 'proto'];
    expect(run(d)).toEqual([]);
  });
});

describe('R1 : ${env:X} declare par le modele ou couvert par PAYMENT_ENV_ALLOWLIST (PAY-AGG-ENV-FORBIDDEN)', () => {
  it('${env:JWT_ACCESS_SECRET} a un chemin de secret est refuse', () => {
    const d = fresh();
    d.payment.initiate.body.i_space_key = '${env:JWT_ACCESS_SECRET}';
    const issues = run(d);
    expect(issues).toEqual([expect.objectContaining({ rule: 'PAY-AGG-ENV-FORBIDDEN', path: 'payment.initiate.body.i_space_key' })]);
  });
  it('une variable couverte par la liste blanche est admise', () => {
    const d = fresh();
    d.payment.initiate.body.i_space_key = '${env:NOKASH_OTHER}';
    expect(rules(d)).toEqual(['PAY-AGG-ENV-FORBIDDEN']);
    expect(rules(d, { envAllowlist: ['NOKASH_*'] })).toEqual([]);
  });
});

describe('R9 : reference seulement aux chemins secret_paths (PAY-AGG-SECRET-REF)', () => {
  it('${secret:i_space_key} dans ?country= de la sonde est refuse', () => {
    const d = fresh();
    d.payment.probe.url = '/transaction-options/payin?country=${secret:i_space_key}';
    expect(run(d)).toEqual([expect.objectContaining({ rule: 'PAY-AGG-SECRET-REF', path: 'payment.probe.url' })]);
  });
  it('${env:} hors chemin de secret aussi, meme une variable declaree', () => {
    const d = fresh();
    d.label = 'NOKASH ${env:NOKASH_I_SPACE_KEY}';
    expect(rules(d)).toEqual(['PAY-AGG-SECRET-REF']);
  });
  it('${param:} est admis hors des chemins de secret ; reference mal formee ou champ inconnu refuses', () => {
    const withParam: AggregatorTemplateRef = { ...template, fields: [...template.fields, { name: 'merchant', kind: 'param' }] };
    const d = fresh();
    d.label = 'NOKASH ${param:merchant}';
    expect(rules(d, { template: withParam })).toEqual([]);
    d.label = 'NOKASH ${param:i_space_key}';
    expect(run(d, { template: withParam })[0].message).toMatch(/designe un secret/);
    d.label = 'x';
    d.payment.initiate.body.i_space_key = '${secret:merchant}';
    expect(run(d, { template: withParam })[0].message).toMatch(/designe un parametre/);
    d.payment.initiate.body.i_space_key = '${secret:inconnu}';
    expect(run(d)[0].message).toMatch(/champ inconnu/);
    d.payment.initiate.body.i_space_key = '${vault:i_space_key}';
    expect(rules(d)).toContain('PAY-AGG-INVALID');
    d.payment.initiate.body.i_space_key = '${secret:i_space_key';
    expect(rules(d)).toContain('PAY-AGG-INVALID');
  });
});

describe('R2 : chaque chemin secret_paths porte une reference', () => {
  it('une valeur ecrite a un chemin de secret est refusee', () => {
    const d = fresh();
    d.payment.initiate.body.app_space_key = 'pas-une-reference';
    expect(run(d)).toEqual([expect.objectContaining({ rule: 'PAY-AGG-INVALID', path: 'payment.initiate.body.app_space_key', message: expect.stringMatching(/R2/) })]);
  });
  it('une chaine composee est admise ; une valeur faite seulement de {{variables}} aussi (code a usage unique)', () => {
    const d = fresh();
    expect(d.payment.balance.url).toContain('${env:');
    expect(d.payment.balance.headers['auth-code']).toBe('{{auth_code}}');
    expect(run(d)).toEqual([]);
    d.payment.balance.headers['auth-code'] = 'code {{auth_code}}';
    expect(rules(d)).toEqual(['PAY-AGG-INVALID']);
  });
});

describe('R3 : aucune valeur ni aucun jeton egal a un secret de 16 caracteres ou plus (PAY-AGG-LITERAL-SECRET)', () => {
  const SECRET = 'Zx9+fake/Secret=Value0123456789';
  const ALNUM = 'FakeSecretValue0123456789abcdef';
  it('valeur exacte, jeton d\'une URL, forme encodee, cle d\'objet', () => {
    const cases: Array<(d: TestDoc) => void> = [
      (d) => (d.label = SECRET),
      (d) => (d.payment.probe.url = `/transaction-options/payin?country=CM&k=${ALNUM}`),
      (d) => (d.payment.probe.url = `/transaction-options/payin?k=${encodeURIComponent(SECRET)}`),
      (d) => (d.payment.webhook.ack = { [ALNUM]: true }),
    ];
    for (const mutate of cases) {
      const d = fresh();
      mutate(d);
      const issues = run(d, { secretValues: { i_space_key: SECRET, app_space_key: ALNUM } });
      expect(issues.map((i) => i.rule)).toContain('PAY-AGG-LITERAL-SECRET');
      expect(JSON.stringify(issues)).not.toContain(SECRET);
      expect(JSON.stringify(issues)).not.toContain(ALNUM);
    }
  });
  it('pas de recherche de sous-chaine ni de controle des secrets courts (pas d\'oracle)', () => {
    const d = fresh();
    d.label = `ab${ALNUM}cd`;
    expect(rules(d, { secretValues: { app_space_key: ALNUM } })).toEqual([]);
    d.label = 'short-secret';
    expect(rules(d, { secretValues: { app_space_key: 'short-secret' } })).toEqual([]);
  });
});

describe('R4 : URL https vers un hote autorise (PAY-AGG-HOST)', () => {
  it.each([
    ['base_url', 'https://evil.example/lapas-on-trans'],
    ['payment.status.url', 'https://evil.example/x'],
    ['payment.status.url', 'https://{{host}}/x'],
    ['payment.status.url', 'https://user@api.nokash.app/x'],
    ['payment.status.url', 'https://api.nokash.app:8443/x'],
    ['payment.status.url', '//evil.example/x'],
  ])('%s = %s refuse', (path, url) => {
    const d = fresh();
    const keys = path.split('.');
    let o: TestDoc = d;
    for (const k of keys.slice(0, -1)) o = o[k] as TestDoc;
    o[keys[keys.length - 1]] = url;
    expect(rules(d)).toContain('PAY-AGG-HOST');
  });
  it('http refuse (forme et R4) ; port 443 et majuscules admis ; sans liste, la forme seule est controlee', () => {
    const d = fresh();
    d.payment.status.url = 'http://api.nokash.app/x';
    expect(rules(d)).toEqual(expect.arrayContaining(['PAY-AGG-INVALID', 'PAY-AGG-HOST']));
    d.payment.status.url = 'https://API.nokash.app:443/trans/611/status-request';
    expect(rules(d)).toEqual([]);
    d.payment.status.url = 'https://autre.example/x';
    expect(rules(d, { allowedHosts: undefined })).toEqual([]);
  });
  it('token_url oauth2 controle aussi', () => {
    const d = fresh();
    d.auth = { type: 'oauth2_client_credentials', token_url: 'https://evil.example/token', client_id: 'id', client_secret: '${secret:i_space_key}' };
    const withAuth: AggregatorTemplateRef = { ...template, secret_paths: [...template.secret_paths, 'auth.client_secret'] };
    expect(rules(d, { template: withAuth })).toEqual(['PAY-AGG-HOST']);
  });
});

describe('R5 : tout chemin lu par le rappel est signe dans chaque variante', () => {
  it('statut non signe dans la variante carte -> refuse', () => {
    const d = fresh();
    d.inbound_auth.variants[1].fields = ['id', 'amount', 'orderId', 'user_name'];
    expect(run(d)).toEqual([expect.objectContaining({ rule: 'PAY-AGG-INVALID', path: 'payment.webhook', message: expect.stringMatching(/status.*carte.*R5/) })]);
  });
  it('inbound_auth propre au rappel et refund_webhook verifies aussi', () => {
    const d = fresh();
    d.payment.webhook.inbound_auth = { ...d.inbound_auth, variants: [{ name: 'seule', fields: ['id'] }] };
    expect(rules(d).filter((r) => r === 'PAY-AGG-INVALID').length).toBeGreaterThan(0);
    const e = fresh();
    e.payment.refund_webhook = { status: 'status', status_map: { SUCCESS: 'rembourse' }, refund_id: 'refundId' };
    expect(run(e).map((i) => i.message).join()).toMatch(/refundId/);
    const f = fresh();
    // Sans hmac_fields, R5 ne s'applique pas ; inbound_auth.value n'est pas un chemin de secret du modele : R9.
    f.inbound_auth = { type: 'header', name: 'x-key', value: '${env:NOKASH_I_SPACE_KEY}' };
    expect(rules(f)).toEqual(['PAY-AGG-SECRET-REF']);
  });
});

describe('R6 : apres import, ${secret:} seulement (PAY-AGG-ENV-FORBIDDEN)', () => {
  it('secret importe : son ${env:} est refuse, les autres restent admis en brouillon', () => {
    const issues = run(fresh(), { importedSecrets: ['i_space_key'] });
    expect(issues.length).toBeGreaterThan(0);
    expect(issues.every((i) => i.rule === 'PAY-AGG-ENV-FORBIDDEN' && /importe/.test(i.message))).toBe(true);
    const d = JSON.parse(JSON.stringify(fresh()).split('${env:NOKASH_I_SPACE_KEY}').join('${secret:i_space_key}'));
    expect(run(d, { importedSecrets: ['i_space_key'] })).toEqual([]);
  });
  it('version active : aucun ${env:}', () => {
    expect(rules(fresh(), { forbidEnv: true }).every((r) => r === 'PAY-AGG-ENV-FORBIDDEN')).toBe(true);
    const d = JSON.parse(
      JSON.stringify(fresh())
        .split('${env:NOKASH_I_SPACE_KEY}')
        .join('${secret:i_space_key}')
        .split('${env:NOKASH_APP_SPACE_KEY}')
        .join('${secret:app_space_key}')
        .split('${env:NOKASH_INTEGRATION_HEADER}')
        .join('${secret:nk_integration}'),
    );
    expect(run(d, { forbidEnv: true })).toEqual([]);
  });
});

describe('R7 et R8', () => {
  it('R7 : redirect_url sans redirect_hosts refuse ; redirection sans redirect_url refusee', () => {
    const d = fresh();
    delete d.redirect_hosts;
    expect(run(d)).toEqual([expect.objectContaining({ path: 'payment.methods.carte.initiate.result.redirect_url', message: expect.stringMatching(/R7/) })]);
    const e = fresh();
    delete e.payment.methods.carte.initiate.result.redirect_url;
    expect(run(e)).toEqual([expect.objectContaining({ path: 'payment.methods.carte.redirect' })]);
    const f = fresh();
    f.payment.initiate.result.redirect_url = 'data.url';
    f.redirect_hosts = [];
    expect(run(f).map((i) => i.path)).toEqual(expect.arrayContaining(['payment.initiate.result.redirect_url']));
  });
  it('R8 : failover true refuse (pas de repli automatique, Q-PAY-18) ; false admis', () => {
    const d = fresh();
    d.payment.initiate.outcome.rules[2].failover = true;
    expect(run(d)).toEqual([expect.objectContaining({ rule: 'PAY-AGG-INVALID', message: expect.stringMatching(/R8/) })]);
    d.payment.initiate.outcome.rules[2].failover = false;
    expect(run(d)).toEqual([]);
  });
});

describe('forme : ce que le schema refuse', () => {
  it.each<[string, (d: TestDoc) => void]>([
    ['cle inconnue a la racine', (d) => (d.sms = {})],
    ['cle inconnue dans une requete', (d) => (d.payment.status.retry = 3)],
    ['base_url absent', (d) => delete d.base_url],
    ['inbound_auth inconnu', (d) => (d.inbound_auth = { type: 'none' })],
    ['methods vide', (d) => (d.payment.methods = {})],
    ['code de moyen invalide', (d) => (d.payment.methods['Carte-Bleue'] = {})],
    ['timeout_ms trop petit', (d) => (d.payment.initiate.timeout_ms = 999)],
    ['timeout_ms non entier', (d) => (d.payment.initiate.timeout_ms = 1500.5)],
    ['chemin pointe invalide', (d) => (d.payment.webhook.status = 'a..b')],
    ['matcher a deux cles', (d) => (d.payment.initiate.outcome.rules[0].match = { equals: 'A', suffix: 'B' })],
    ['matcher vide', (d) => (d.payment.initiate.outcome.rules[0].match = {})],
    ['classe inconnue', (d) => (d.payment.initiate.outcome.default = 'succes')],
    ['code http invalide', (d) => (d.payment.initiate.outcome.http = { '600': 'inconnu' })],
    ['status_map hors statuts', (d) => (d.payment.webhook.status_map.SUCCESS = 'paye')],
    ['secret litteral dans sign.secret', (d) => (d.payment.initiate.sign.secret = 'abc')],
    ['sign sans champ', (d) => (d.payment.initiate.sign.fields = [])],
    ['optional_headers en double', (d) => (d.optional_headers = ['x-a', 'x-a'])],
    ['mode inconnu', (d) => (d.modes.staging = {})],
    ['limite negative', (d) => (d.modes.integration.limits.max_amount_minor = 0)],
    ['devise invalide', (d) => (d.modes.integration.limits.currency = 'FCFA')],
    ['payer_fields en double', (d) => d.payment.methods.carte.payer_fields.push({ ...d.payment.methods.carte.payer_fields[0] })],
    ['payer_field inconnu', (d) => (d.payment.methods.carte.payer_fields[0].name = 'payer_phone')],
    ['en-tete au nom invalide', (d) => (d.modes.integration.headers['X NK'] = 'x')],
    ['variable de moyen invalide', (d) => (d.payment.methods.carte.vars.Method = 'x')],
    ['pre.as invalide', (d) => (d.payment.balance.pre.as = 'A')],
    ['pre sans url', (d) => delete d.payment.balance.pre.request.url],
    ['status sans url', (d) => delete d.payment.status.url],
    ['status.result sans status_map', (d) => delete d.payment.status.result.status_map],
    ['webhook sans status', (d) => delete d.payment.webhook.status],
    ['dedupe trop long', (d) => (d.payment.webhook.dedupe = ['a', 'b', 'c', 'd', 'e'])],
    ['variantes trop nombreuses', (d) => (d.inbound_auth.variants = [1, 2, 3, 4, 5].map((i) => ({ name: `v${i}`, fields: ['id'] })))],
    ['header_pairs sans signature_key', (d) => delete d.inbound_auth.header_pairs.signature_key],
    ['tolerance hors bornes', (d) => (d.inbound_auth.tolerance_s = 5)],
    ['auth inconnue', (d) => (d.auth = { type: 'magic' })],
    ['auth bearer litterale', (d) => (d.auth = { type: 'bearer', token: 'abc' })],
    ['success.equals objet', (d) => (d.payment.initiate.success = { equals: [{}] })],
    ['label trop long', (d) => (d.label = 'x'.repeat(81))],
    ['url vide', (d) => (d.payment.status.url = '')],
    ['redirect_hosts en majuscules', (d) => (d.redirect_hosts = ['API.nokash.app'])],
    ['ussd_push non booleen', (d) => (d.payment.initiate.ussd_push = 'oui')],
    ['national_prefix invalide', (d) => (d.national_prefix = '+237')],
  ])('%s', (_name, mutate) => {
    const d = fresh();
    mutate(d);
    expect(rules(d)).toContain('PAY-AGG-INVALID');
  });

  it('controles que le schema ne peut pas exprimer', () => {
    const a = fresh();
    a.payment.initiate.sign.header_format = 't={{timestamp}}';
    expect(run(a)[0].message).toMatch(/signature/);
    const b = fresh();
    delete b.payment.webhook.payment_id;
    delete b.payment.webhook.ref;
    expect(run(b)[0].message).toMatch(/payment_id ou ref/);
    const c = fresh();
    c.payment.refund = { url: '/trans/refund', body: { order: '{{reference}}' } };
    expect(run(c)[0].message).toMatch(/refund_id/);
    c.payment.refund.body.key = '{{refund_id}}';
    expect(run(c)).toEqual([]);
    const e = fresh();
    e.phone_format = 'national';
    expect(run(e)[0].path).toBe('national_prefix');
    const f = fresh();
    f.payment.methods.carte.payer_fields[0].pattern = '^(a+)+$';
    expect(run(f)[0].message).toMatch(/cle inconnue/);
  });

  it('aggregatorIssuesAsError : fields par chemin et regle de la premiere issue', () => {
    expect(aggregatorIssuesAsError([])).toBeNull();
    const d = fresh();
    d.payment.probe.url = '/x?c=${secret:i_space_key}';
    d.payment.initiate.timeout_ms = 1;
    const err = aggregatorIssuesAsError(run(d));
    expect(err?.fields['payment.probe.url']).toMatch(/R9/);
    expect(err?.fields['payment.initiate.timeout_ms']).toMatch(/au moins 1000/);
    expect(aggregatorIssuesAsError([{ rule: 'PAY-AGG-INVALID', path: '', message: 'm' }])?.fields).toEqual({ descriptor: 'm' });
  });
});

describe('payer_fields (X8, contrat 0.5.0) : format ferme, normalisation au checkout', () => {
  const carte = MODEL.descriptor.payment.methods.carte.payer_fields as PayerFieldSpec[];
  const name = carte.find((f) => f.name === 'payer_name')!;
  const email = carte.find((f) => f.name === 'payer_email')!;

  it('le modele de l\'architecte (format, min_length, max_length) est accepte', () => {
    expect(name).toMatchObject({ format: 'ascii_alnum_space', min_length: 2, max_length: 60 });
    expect(run(fresh())).toEqual([]);
  });
  it("« Hélène N'Guessan » -> « Helene N Guessan »", () => {
    expect(normalizePayerValue("Hélène N'Guessan", 'ascii_alnum_space')).toBe('Helene N Guessan');
    expect(checkPayerValue(name, "  Hélène   N'Guessan ")).toEqual({ value: 'Helene N Guessan' });
  });
  it('serge@exemple.com accepte ; « a b@x.y » refuse ; casse et espaces de bord normalises', () => {
    expect(checkPayerValue(email, 'serge@exemple.com')).toEqual({ value: 'serge@exemple.com' });
    expect(checkPayerValue(email, '  Serge@Exemple.COM ')).toEqual({ value: 'serge@exemple.com' });
    expect(checkPayerValue(email, 'a b@x.y')).toEqual({ error: expect.stringMatching(/forme invalide/) });
  });
  it('vide, trop court, trop long', () => {
    expect(checkPayerValue(name, "'''")).toEqual({ error: 'payer_name : requis' });
    expect(checkPayerValue(name, 'A')).toEqual({ error: 'payer_name : forme invalide' });
    expect(checkPayerValue(name, 'a'.repeat(61))).toEqual({ error: 'payer_name : au plus 60 caracteres' });
    expect(checkPayerValue(name, 'a'.repeat(1000))).toEqual({ error: 'payer_name : trop long' });
    expect(normalizePayerValue('X', 'none')).toBe('X');
    expect(checkPayerValue({ name: 'payer_name', format: 'ascii_alnum_space' }, 'Libre 1')).toEqual({ value: 'Libre 1' });
  });
  it('les quatre formats et leurs longueurs (lineaires)', () => {
    expect(matchesPayerFormat('ascii_alnum_space', 'Abé', 1, 10)).toBe(false);
    expect(matchesPayerFormat('digits', '1234', 4, 6)).toBe(true);
    expect(matchesPayerFormat('digits', '12a4', 4, 6)).toBe(false);
    expect(matchesPayerFormat('phone_e164', '+237690000000', 8, 15)).toBe(true);
    expect(matchesPayerFormat('phone_e164', '237690000000', 8, 15)).toBe(false);
    expect(matchesPayerFormat('phone_e164', '+1234567', 8, 15)).toBe(false);
    expect(matchesPayerFormat('email', 'sans-arobase')).toBe(false);
    expect(matchesPayerFormat('email', `${'a'.repeat(65)}@x.y`)).toBe(false);
    expect(matchesPayerFormat('email', `a@${'b'.repeat(191)}`)).toBe(false);
    expect(matchesPayerFormat('email', 'a@b', 4, 254)).toBe(false);
    expect(matchesPayerFormat('email', 'a@')).toBe(false);
    expect(matchesPayerFormat('autre' as never, 'x')).toBe(false);
  });
  it('pattern refuse (cle inconnue), format inconnu ou absent refuse, min_length > max_length refuse', () => {
    const p = fresh();
    p.payment.methods.carte.payer_fields[0].pattern = '((a+))+$';
    expect(run(p)).toEqual([expect.objectContaining({ rule: 'PAY-AGG-INVALID', path: 'payment.methods.carte.payer_fields.0.pattern' })]);
    const f = fresh();
    f.payment.methods.carte.payer_fields[0].format = 'regex';
    expect(rules(f)).toEqual(['PAY-AGG-INVALID']);
    const a = fresh();
    delete a.payment.methods.carte.payer_fields[0].format;
    expect(run(a).map((i) => i.path)).toEqual(['payment.methods.carte.payer_fields.0.format']);
    const m = fresh();
    m.payment.methods.carte.payer_fields[0].min_length = 61;
    expect(run(m).map((i) => i.path)).toEqual(['payment.methods.carte.payer_fields.0.min_length']);
  });
  it('revue I-06 bloquant 1 : aucune expression n\'est jamais compilee, controle borne en temps', () => {
    const attack = `${'a'.repeat(253)}!`;
    const t0 = process.hrtime.bigint();
    for (const f of [name, email]) checkPayerValue(f, attack);
    expect(Number(process.hrtime.bigint() - t0) / 1e6).toBeLessThan(50);
  });
});

describe('revue I-06 majeur 2 : cles heritees du prototype', () => {
  const withOwnKey = (o: Record<string, unknown>, k: string, v: unknown) => {
    Object.defineProperty(o, k, { value: v, enumerable: true, configurable: true, writable: true });
    return o;
  };
  it.each(['constructor', '__proto__', 'toString', 'valueOf', 'hasOwnProperty'])('%s refuse dans un objet ferme et absent d\'un objet requis', (k) => {
    const root = withOwnKey(fresh(), k, {});
    expect(rules(root)).toContain('PAY-AGG-INVALID');
    const d = fresh();
    withOwnKey(d.payment.status, k, 'x');
    expect(rules(d)).toContain('PAY-AGG-INVALID');
    // Une cle requise ne peut pas etre « presente » par heritage.
    const e = fresh();
    delete e.payment.webhook.status;
    expect(run(e).map((i) => i.path)).toContain('payment.webhook.status');
  });
  it('JSON.parse d\'un corps avec "__proto__" : cle propre, refusee', () => {
    const d = JSON.parse(JSON.stringify(fresh()).replace('{"label"', '{"__proto__":{"x":1},"label"'));
    expect(rules(d)).toContain('PAY-AGG-INVALID');
  });
});

describe('revue I-06 mineurs 3 et 5', () => {
  it('3 : cle contenant un point ou vide refusee partout, meme dans un corps libre', () => {
    const d = fresh();
    d.payment.initiate.body['user.data'] = 'x';
    expect(run(d)).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'PAY-AGG-INVALID', path: 'payment.initiate.body', message: expect.stringMatching(/point/) })]));
    const e = fresh();
    e.payment.webhook.ack = { '': 1 };
    expect(rules(e)).toContain('PAY-AGG-INVALID');
    expect(run({ '': 1 } as unknown)[0]).toBeDefined();
  });
  it('5 : une reference invalide n\'est pas recopiee dans le message', () => {
    const d = fresh();
    d.payment.initiate.body.i_space_key = '${vault:CONTENU-A-NE-PAS-RECOPIER}';
    const msg = run(d).map((i) => i.message).join(' ');
    expect(msg).not.toContain('CONTENU-A-NE-PAS-RECOPIER');
    expect(msg).toMatch(/attendu/);
  });
});

describe("vague 2 : __proto__ dans un objet libre, outcome d'initiation (I-09, I-04)", () => {
  it("__proto__ dans le corps ou l'accuse (objets libres) est refuse", () => {
    const d = JSON.parse(JSON.stringify(fresh()).replace('"order_id":', '"__proto__":{"polluted":true},"order_id":'));
    expect(Object.hasOwn(d.payment.methods.carte.initiate.body, '__proto__')).toBe(true);
    expect(run(d)).toEqual(expect.arrayContaining([expect.objectContaining({ rule: 'PAY-AGG-INVALID', message: expect.stringMatching(/__proto__/) })]));
    const e = fresh();
    e.payment.webhook.ack = JSON.parse('{"__proto__":{"x":1}}');
    expect(rules(e)).toContain('PAY-AGG-INVALID');
  });
  it('N3 : payment.initiate sans outcome refuse', () => {
    const d = fresh();
    delete d.payment.initiate.outcome;
    expect(run(d)).toEqual([expect.objectContaining({ rule: 'PAY-AGG-INVALID', path: 'payment.initiate.outcome' })]);
  });
});

describe('revue vague 2 M1 : montant exige au rappel et au statut', () => {
  it('webhook.amount_minor et status.result.amount_minor requis', () => {
    const d = fresh();
    delete d.payment.webhook.amount_minor;
    delete d.payment.status.result.amount_minor;
    expect(run(d).map((i) => i.path).sort()).toEqual(['payment.status.result.amount_minor', 'payment.webhook.amount_minor']);
  });
});
