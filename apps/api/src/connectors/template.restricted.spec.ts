/**
 * I-01 (ADR-017 D2, N14) : rendu restreint des descripteurs d'agregateurs stockes en base.
 * R1 (${env:X} seulement si declare par le modele ou couvert par PAYMENT_ENV_ALLOWLIST), R9 (reference seulement
 * aux chemins secret_paths), ${secret:}, ${param:}, espaces de variables ({{method.x}}), {{country}}, {{payer_*}},
 * references encodees dans les URL. Valeurs de test fictives.
 */
import { matchesSecretPath, parseEnvAllowlist, RefPolicyError, RestrictedResolver } from './ref-resolver';
import { render, renderRestricted, renderRestrictedText, renderRestrictedUrl, renderText, TemplateError, usesVar } from './template';

const SECRET_PATHS = ['payment.*.body.i_space_key', 'payment.*.headers.*', 'payment.balance.url', 'modes.*.headers.X-NK-Integration'];
const ISK = 'k3y+With/Odd=Chars&more_0123456789';

function resolver(over: Partial<ConstructorParameters<typeof RestrictedResolver>[0]> = {}) {
  return new RestrictedResolver({
    secretPaths: SECRET_PATHS,
    templateEnv: ['NOKASH_I_SPACE_KEY'],
    envSource: { NOKASH_I_SPACE_KEY: ISK, JWT_ACCESS_SECRET: 'jwt-secret-value-0123456789', NOKASH_EXTRA: 'extra-value' },
    secrets: (n) => ({ i_space_key: ISK, app_space_key: 'app-key-0123456789abcdef' })[n],
    params: { merchant: 'Ferme & Co' },
    ...over,
  });
}

describe('matchesSecretPath', () => {
  it("'*' remplace exactement un segment", () => {
    expect(matchesSecretPath('payment.initiate.body.i_space_key', SECRET_PATHS)).toBe(true);
    expect(matchesSecretPath('payment.methods.carte.initiate.body.i_space_key', SECRET_PATHS)).toBe(false);
    expect(matchesSecretPath('payment.balance.url', SECRET_PATHS)).toBe(true);
    expect(matchesSecretPath('payment.probe.url', SECRET_PATHS)).toBe(false);
    expect(matchesSecretPath('payment.balance.headers.auth-code', SECRET_PATHS)).toBe(true);
    expect(matchesSecretPath('payment.balance', SECRET_PATHS)).toBe(false);
  });
});

describe('parseEnvAllowlist (PAYMENT_ENV_ALLOWLIST)', () => {
  it('lit des noms et des prefixes', () => {
    expect(parseEnvAllowlist(' NOKASH_* , CAMPAY_KEY ,')).toEqual(['NOKASH_*', 'CAMPAY_KEY']);
    expect(parseEnvAllowlist(undefined)).toEqual([]);
    expect(parseEnvAllowlist('')).toEqual([]);
  });
  it("refuse '*' seul, un prefixe trop court ou un nom invalide (tout l'environnement serait visible)", () => {
    expect(() => parseEnvAllowlist('*')).toThrow(/PAYMENT_ENV_ALLOWLIST/);
    expect(() => parseEnvAllowlist('N*')).toThrow(/PAYMENT_ENV_ALLOWLIST/);
    expect(() => parseEnvAllowlist('nokash_*')).toThrow(/PAYMENT_ENV_ALLOWLIST/);
    expect(() => parseEnvAllowlist('A*B')).toThrow(/PAYMENT_ENV_ALLOWLIST/);
  });
});

describe('RestrictedResolver', () => {
  it('R9 : ${secret:} et ${env:} seulement aux chemins secret_paths (422 PAY-AGG-SECRET-REF)', () => {
    const r = resolver();
    expect(r.resolve('secret', 'i_space_key', 'payment.initiate.body.i_space_key')).toBe(ISK);
    try {
      r.resolve('secret', 'i_space_key', 'payment.probe.url');
      throw new Error('aurait du refuser');
    } catch (e) {
      expect(e).toBeInstanceOf(RefPolicyError);
      expect((e as RefPolicyError).code).toBe('PAY-AGG-SECRET-REF');
      expect((e as RefPolicyError).path).toBe('payment.probe.url');
      expect(String((e as Error).message)).not.toContain(ISK);
    }
    expect(() => r.resolve('env', 'NOKASH_I_SPACE_KEY', 'payment.probe.url')).toThrow(expect.objectContaining({ code: 'PAY-AGG-SECRET-REF' }));
  });

  it("R1 : ${env:JWT_ACCESS_SECRET} refuse meme a un chemin de secret (422 PAY-AGG-ENV-FORBIDDEN)", () => {
    const r = resolver();
    expect(() => r.resolve('env', 'JWT_ACCESS_SECRET', 'payment.initiate.body.i_space_key')).toThrow(
      expect.objectContaining({ code: 'PAY-AGG-ENV-FORBIDDEN' }),
    );
    expect(r.resolve('env', 'NOKASH_I_SPACE_KEY', 'payment.initiate.body.i_space_key')).toBe(ISK);
  });

  it('R1 : PAYMENT_ENV_ALLOWLIST couvre une variable non declaree par le modele', () => {
    const r = resolver({ envAllowlist: ['NOKASH_*'] });
    expect(r.resolve('env', 'NOKASH_EXTRA', 'payment.initiate.headers.x-extra')).toBe('extra-value');
    expect(() => r.resolve('env', 'JWT_ACCESS_SECRET', 'payment.initiate.headers.x-extra')).toThrow(RefPolicyError);
  });

  it("ne lit jamais la valeur d'une variable non admise (le resolveur ne voit pas process.env entier)", () => {
    const read: string[] = [];
    const source = new Proxy({ NOKASH_I_SPACE_KEY: ISK, JWT_ACCESS_SECRET: 'x', DATABASE_URL: 'y', NOKASH_EXTRA: 'z' } as Record<string, string>, {
      get(t, k) {
        read.push(String(k));
        return t[String(k)];
      },
    });
    resolver({ envSource: source, envAllowlist: ['NOKASH_*'] });
    expect(read.sort()).toEqual(['NOKASH_EXTRA', 'NOKASH_I_SPACE_KEY']);
  });

  it('variable admise mais absente, secret ou parametre non defini : erreur sans valeur', () => {
    const r = resolver({ envSource: {} });
    expect(() => r.resolve('env', 'NOKASH_I_SPACE_KEY', 'payment.initiate.body.i_space_key')).toThrow(TemplateError);
    expect(() => r.resolve('secret', 'absent', 'payment.initiate.body.i_space_key')).toThrow(/absent/);
    expect(() => r.resolve('param', 'absent', 'payment.initiate.url')).toThrow(/absent/);
  });

  it('${param:} est admis partout (valeur non secrete)', () => {
    expect(resolver().resolve('param', 'merchant', 'payment.probe.url')).toBe('Ferme & Co');
  });

  it('signale chaque valeur resolue (pour le masquage S-02)', () => {
    const seen: string[] = [];
    const r = resolver({ onResolved: (v) => seen.push(v) });
    r.resolve('secret', 'i_space_key', 'payment.initiate.body.i_space_key');
    r.resolve('param', 'merchant', 'payment.probe.url');
    expect(seen).toEqual([ISK, 'Ferme & Co']);
  });
});

describe('renderRestricted (corps, en-tetes)', () => {
  const vars = { 'method.payment_type': 'CM_MOBILEMONEY', country: 'CM', payer_name: 'Helene N Guessan', payer_email: 'serge@exemple.com', amount: 500, reference: 'r-1' };

  it('rend les espaces de variables, {{country}}, {{payer_*}} et les references selon le chemin', () => {
    const body = {
      i_space_key: '${secret:i_space_key}',
      payment_type: '{{method.payment_type}}',
      country: '{{country}}',
      amount: '{{amount}}',
      order_id: '{{reference}}',
      user_data: { user_name: '{{payer_name}}', user_email: '{{payer_email}}' },
      note: 'pays={{ country }}',
    };
    expect(renderRestricted(body, vars, resolver(), 'payment.initiate.body')).toEqual({
      i_space_key: ISK,
      payment_type: 'CM_MOBILEMONEY',
      country: 'CM',
      amount: 500,
      order_id: 'r-1',
      user_data: { user_name: 'Helene N Guessan', user_email: 'serge@exemple.com' },
      note: 'pays=CM',
    });
  });

  it('R9 a l\'execution : une reference dans un champ non liste est refusee', () => {
    expect(() => renderRestricted({ country: '${secret:i_space_key}' }, vars, resolver(), 'payment.initiate.body')).toThrow(
      expect.objectContaining({ code: 'PAY-AGG-SECRET-REF', path: 'payment.initiate.body.country' }),
    );
    expect(() => renderRestricted(['${secret:i_space_key}'], vars, resolver(), 'payment.initiate.body')).toThrow(
      expect.objectContaining({ path: 'payment.initiate.body.0' }),
    );
  });

  it('une valeur inseree pour {{var}} n\'est jamais relue comme une reference', () => {
    expect(renderRestricted({ note: 'x {{payer_name}}' }, { payer_name: '${secret:i_space_key}' }, resolver(), 'payment.initiate.body')).toEqual({
      note: 'x ${secret:i_space_key}',
    });
  });

  it('variable inconnue, reference mal formee : erreur', () => {
    expect(() => renderRestricted('{{nope}}', {}, resolver(), 'payment.initiate.body.x')).toThrow(TemplateError);
    expect(() => renderRestricted('a {{nope}}', {}, resolver(), 'payment.initiate.body.x')).toThrow(TemplateError);
    expect(() => renderRestricted('${foo:bar}', {}, resolver(), 'payment.initiate.body.i_space_key')).toThrow(/reference invalide/);
    expect(() => renderRestricted('${env:lower}', {}, resolver(), 'payment.initiate.body.i_space_key')).toThrow(/reference invalide/);
    expect(() => renderRestricted('${secret:Upper}', {}, resolver(), 'payment.initiate.body.i_space_key')).toThrow(/reference invalide/);
  });

  it('garde les types et valeurs non textuelles ; variable non definie -> null ou texte vide', () => {
    expect(renderRestricted({ n: 3, b: true, z: null, u: '{{u}}', t: 'a{{u}}b' }, { u: undefined }, resolver(), 'payment.initiate.body')).toEqual({
      n: 3,
      b: true,
      z: null,
      u: null,
      t: 'ab',
    });
  });

  it('en-tete : chaine composee a un chemin de secret', () => {
    expect(renderRestrictedText('Key ${secret:app_space_key}', {}, resolver(), 'payment.initiate.headers.authorization')).toBe('Key app-key-0123456789abcdef');
    expect(renderRestrictedText('{{u}}', { u: undefined }, resolver(), 'payment.initiate.headers.x')).toBe('');
  });
});

describe('renderRestrictedUrl (references encodees dans les URL)', () => {
  it('encode la valeur d\'une reference et des variables inserees dans une URL', () => {
    const url = renderRestrictedUrl('/trans/301/get-balance?i_space_key=${secret:i_space_key}', {}, resolver(), 'payment.balance.url');
    expect(url).toBe(`/trans/301/get-balance?i_space_key=${encodeURIComponent(ISK)}`);
    expect(new URL(`https://h.test${url}`).searchParams.get('i_space_key')).toBe(ISK);
    expect(renderRestrictedUrl('/transaction-options/payin?country={{country}}&m=${param:merchant}', { country: 'C&M' }, resolver(), 'payment.probe.url')).toBe(
      '/transaction-options/payin?country=C%26M&m=Ferme%20%26%20Co',
    );
  });

  it('R9 : ${secret:i_space_key} dans ?country= d\'une sonde est refuse', () => {
    expect(() => renderRestrictedUrl('/transaction-options/payin?country=${secret:i_space_key}', {}, resolver(), 'payment.probe.url')).toThrow(
      expect.objectContaining({ code: 'PAY-AGG-SECRET-REF' }),
    );
  });

  it('variable seule dans une URL : encodee aussi', () => {
    expect(renderRestrictedUrl('{{ref}}', { ref: 'a b' }, resolver(), 'payment.status.url')).toBe('a%20b');
  });
});

describe('mode fichier (ADR-002) : espaces de variables', () => {
  it('render et usesVar acceptent {{method.payment_type}} ; le point n\'est pas un joker', () => {
    expect(render({ t: '{{method.payment_type}}', u: 'x-{{method.payment_type}}' }, { 'method.payment_type': 'MTN_MOMO' })).toEqual({ t: 'MTN_MOMO', u: 'x-MTN_MOMO' });
    expect(usesVar({ a: ['{{ method.payment_type }}'] }, 'method.payment_type')).toBe(true);
    expect(usesVar('{{methodXpayment_type}}', 'method.payment_type')).toBe(false);
  });
});

describe('revue I-06 majeur 2 : variables et parametres herites du prototype', () => {
  it('{{constructor}}, {{toString}} et ${param:constructor} sont inconnus', () => {
    expect(() => renderRestricted('{{constructor}}', {}, resolver(), 'payment.initiate.body.x')).toThrow(/variable inconnue/);
    expect(() => renderRestricted('a {{tostring}}', {}, resolver(), 'payment.initiate.body.x')).toThrow(/variable inconnue/);
    expect(() => render('{{constructor}}', {})).toThrow(TemplateError);
    expect(() => renderText('x {{constructor}}', {})).toThrow(TemplateError);
    expect(() => resolver().resolve('param', 'constructor', 'payment.probe.url')).toThrow(/absent/);
  });
});

describe('revue I-06 mineurs 3, 4, 5', () => {
  it('3 : une cle vide ou contenant un point est refusee (chemin ambigu pour R9)', () => {
    expect(() => renderRestricted({ 'body.i_space_key': '${secret:i_space_key}' }, {}, resolver(), 'payment.initiate')).toThrow(/contenant un point/);
    expect(() => renderRestricted({ '': 'x' }, {}, resolver(), 'payment.initiate.body')).toThrow(/cle vide/);
  });
  it('4 : un caractere de substitution isole dans une URL donne une TemplateError, sans la valeur', () => {
    const lone = 'a\ud800b';
    expect(() => renderRestrictedUrl('/x?c={{country}}', { country: lone }, resolver(), 'payment.probe.url')).toThrow(TemplateError);
    expect(() => renderRestrictedUrl('/x?c={{country}}', { country: lone }, resolver(), 'payment.probe.url')).toThrow(/non encodable/);
    expect(() => renderRestrictedUrl('/x?c={{country}}', { country: lone }, resolver(), 'payment.probe.url')).not.toThrow(URIError);
  });
  it('5 : le message d\'une reference invalide cite le chemin et la forme attendue, pas le descripteur', () => {
    const bad = '${vault:CONTENU-DU-DESCRIPTEUR-A-NE-PAS-RECOPIER}';
    try {
      renderRestricted(bad, {}, resolver(), 'payment.initiate.body.i_space_key');
      throw new Error('aurait du refuser');
    } catch (e) {
      expect((e as Error).message).toBe('payment.initiate.body.i_space_key : reference invalide (attendu ${secret:nom}, ${param:nom} ou ${env:NOM})');
    }
  });
});

describe('renderRestricted : __proto__ (revue vague 1, I-09)', () => {
  it('une cle __proto__ propre est refusee et ne change jamais le prototype', () => {
    const body = JSON.parse('{"a":"x","__proto__":{"polluted":"oui"}}');
    expect(() => renderRestricted(body, {}, resolver(), 'payment.initiate.body')).toThrow(/__proto__/);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
  it('les autres cles sont des proprietes propres', () => {
    const out = renderRestricted({ constructor: 'c', a: { b: '{{v}}' } }, { v: 1 }, resolver(), 'payment.initiate.body') as Record<string, unknown>;
    expect(Object.hasOwn(out, 'constructor')).toBe(true);
    expect(out).toEqual({ constructor: 'c', a: { b: 1 } });
  });
});
