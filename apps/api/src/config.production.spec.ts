/** Configuration de production : refus de demarrer sur secrets faibles, echo OTP, seed de demonstration (revue securite M8). */
const env = { ...process.env };
const KEYS = /^(NODE_ENV|TRIAL_|JWT_|PAYMENT_|METRICS_|INBOUND_|OTP_DEV_ECHO|SEED_ON_START|ALLOW_DEMO_SEED|DEMO_ADMIN_PHONE|TRUST_PROXY_HOPS|OPENAPI_EXPORT|TZ|PUBLIC_VERIFY_URL|SIGNUP_CUTOVER_AT)$/;

const VALID = {
  NODE_ENV: 'production',
  TRIAL_HASH_PEPPER: Buffer.alloc(40, 5).toString('base64'),
  TZ: 'Africa/Douala',
  PUBLIC_VERIFY_URL: 'https://pilote.recallfarm.app/verifier',
  JWT_ACCESS_SECRET: 'a'.repeat(32),
  JWT_REFRESH_SECRET: 'b'.repeat(32),
  PAYMENT_WEBHOOK_SECRET: 'c'.repeat(32),
  METRICS_TOKEN: 'd'.repeat(24),
};

function prod(over: Record<string, string | undefined> = {}) {
  for (const k of Object.keys(process.env)) if (KEYS.test(k)) delete process.env[k];
  for (const [k, v] of Object.entries({ ...VALID, ...over })) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  return () => require('./config').loadConfig();
}

describe('config : production', () => {
  afterEach(() => {
    process.env = { ...env };
  });

  it('demarre avec des secrets valides, sans echo OTP ni seed', () => {
    expect(prod()()).toMatchObject({ production: true, otpDevEcho: false, seedOnStart: false });
  });

  it('EF-VAC-06 : PUBLIC_VERIFY_URL obligatoire et en https en production (le QR des certificats est fige)', () => {
    expect(prod({ PUBLIC_VERIFY_URL: undefined })).toThrow(/PUBLIC_VERIFY_URL requis en production/);
    expect(prod({ PUBLIC_VERIFY_URL: 'http://app.example.org/verifier' })).toThrow(/https/);
    expect(prod({ PUBLIC_VERIFY_URL: 'https://' })).toThrow(/PUBLIC_VERIFY_URL/);
    expect(prod({ PUBLIC_VERIFY_URL: 'https://app.example.org/verifier' })).toThrow(/valeur d'exemple/);
    expect(prod({ PUBLIC_VERIFY_URL: 'https://example.com/verifier' })).toThrow(/valeur d'exemple/);
    expect(prod({ PUBLIC_VERIFY_URL: 'https://pilote.recallfarm.app/verifier' })().publicVerifyUrl).toBe('https://pilote.recallfarm.app/verifier');
    // Hors production la valeur par defaut (localhost) reste permise.
    const dev = prod({ PUBLIC_VERIFY_URL: undefined, NODE_ENV: 'development' });
    expect(dev().publicVerifyUrl).toContain('localhost');
  });

  it('SIGNUP_CUTOVER_AT posee mais illisible : demarrage refuse en production ; absente ou lisible : permis ; hors production : ignoree (null)', () => {
    expect(prod({ SIGNUP_CUTOVER_AT: '15/12/2026' })).toThrow(/SIGNUP_CUTOVER_AT illisible/);
    expect(prod({ SIGNUP_CUTOVER_AT: '2026-12-15T08:00:00+01:00' })).toThrow(/SIGNUP_CUTOVER_AT illisible/);
    expect(prod({ SIGNUP_CUTOVER_AT: '2026-12-15T08:00:00Z' })().signupCutoverAt?.toISOString()).toBe('2026-12-15T08:00:00.000Z');
    expect(prod({ SIGNUP_CUTOVER_AT: undefined })().signupCutoverAt).toBeNull();
    expect(prod({ SIGNUP_CUTOVER_AT: '   ' })().signupCutoverAt).toBeNull();
    expect(prod({ SIGNUP_CUTOVER_AT: 'demain', NODE_ENV: 'development' })().signupCutoverAt).toBeNull();
  });

  it('refuse OTP_DEV_ECHO=true en production, sans exception', () => {
    expect(prod({ OTP_DEV_ECHO: 'true' })).toThrow(/OTP_DEV_ECHO=true interdit en production/);
    expect(prod({ OTP_DEV_ECHO: 'true', ALLOW_DEMO_SEED: '1' })).toThrow(/OTP_DEV_ECHO/);
    expect(prod({ OTP_DEV_ECHO: 'true', OPENAPI_EXPORT: 'true' })).toThrow(/OTP_DEV_ECHO/);
  });

  it('refuse SEED_ON_START=true en production sauf recette explicite (ALLOW_DEMO_SEED=1)', () => {
    expect(prod({ SEED_ON_START: 'true' })).toThrow(/SEED_ON_START=true refuse en production/);
    expect(prod({ SEED_ON_START: 'true', ALLOW_DEMO_SEED: 'true' })).toThrow(/ALLOW_DEMO_SEED=1/);
    expect(prod({ SEED_ON_START: 'true', ALLOW_DEMO_SEED: '1', DEMO_ADMIN_PHONE: '+33600000000' })()).toMatchObject({ seedOnStart: true, allowDemoSeed: true });
    expect(prod({ SEED_ON_START: 'false' })()).toMatchObject({ seedOnStart: false });
  });

  it('ADR-018, M-3 : refuse de demarrer sans poivre des empreintes d essai valide (absent, trop court, base64 non strict, valeur d exemple, identifiant de cle invalide)', () => {
    expect(prod({ TRIAL_HASH_PEPPER: undefined })).toThrow(/TRIAL_HASH_PEPPER absent/);
    expect(prod({ TRIAL_HASH_PEPPER: Buffer.alloc(16, 5).toString('base64') })).toThrow(/16 octets, 32 au moins/);
    expect(prod({ TRIAL_HASH_PEPPER: Buffer.alloc(40, 5).toString('base64url') + '-_' })).toThrow(/base64 strict/);
    expect(prod({ TRIAL_HASH_PEPPER: ' ' + Buffer.alloc(40, 5).toString('base64') })).toThrow(/base64 strict/);
    expect(prod({ TRIAL_HASH_PEPPER: Buffer.from('change-me-change-me-change-me-change-me').toString('base64') })).toThrow(/valeur d exemple/);
    expect(prod({ TRIAL_HASH_KEY_ID: 'cle invalide !' })).toThrow(/TRIAL_HASH_KEY_ID invalide/);
    expect(prod({ TRIAL_HASH_KEY_ID: 'k2' })()).toBeDefined();
    // f-c: a previous key malformed refuses the start like the current one; a good one is accepted
    expect(prod({ TRIAL_HASH_PEPPERS_PREVIOUS: `k0:${Buffer.alloc(8, 1).toString('base64')}` })).toThrow(/TRIAL_HASH_PEPPERS_PREVIOUS invalide : cle k0/);
    expect(prod({ TRIAL_HASH_PEPPERS_PREVIOUS: 'sans-forme' })).toThrow(/TRIAL_HASH_PEPPERS_PREVIOUS invalide/);
    expect(prod({ TRIAL_HASH_PEPPERS_PREVIOUS: `k0:${Buffer.alloc(40, 2).toString('base64')}` })()).toBeDefined();
    // the export of the OpenAPI document needs none
    expect(prod({ TRIAL_HASH_PEPPER: undefined, OPENAPI_EXPORT: 'true' })()).toBeDefined();
  });

  it('refuse des secrets trop courts, manquants ou d\'exemple', () => {
    expect(prod({ JWT_ACCESS_SECRET: 'a'.repeat(31) })).toThrow(/JWT_ACCESS_SECRET : 32 caracteres au moins \(recu 31\)/);
    expect(prod({ JWT_REFRESH_SECRET: undefined })).toThrow(/JWT_REFRESH_SECRET manquant/);
    expect(prod({ PAYMENT_WEBHOOK_SECRET: 'CHANGE_ME_webhook_hmac_0123456789abcdef' })).toThrow(/PAYMENT_WEBHOOK_SECRET : valeur d'exemple/);
    expect(prod({ JWT_ACCESS_SECRET: 'change-me-access-0123456789abcdef0123' })).toThrow(/valeur d'exemple/);
    expect(prod({ JWT_REFRESH_SECRET: 'dev-only-change-me-refresh-0123456789' })).toThrow(/valeur d'exemple/);
    expect(prod({ INBOUND_SECRET: 'court' })).toThrow(/INBOUND_SECRET : 32 caracteres au moins/);
    expect(prod({ INBOUND_SECRET: 'e'.repeat(32) })()).toMatchObject({ inboundSecret: 'e'.repeat(32) });
  });

  it('refuse des secrets identiques entre eux (un secret par usage) et ne se contourne pas par OPENAPI_EXPORT', () => {
    const same = 'z'.repeat(40);
    expect(prod({ JWT_ACCESS_SECRET: same, JWT_REFRESH_SECRET: same })).toThrow(/JWT_ACCESS_SECRET et JWT_REFRESH_SECRET sont identiques/);
    expect(prod({ PAYMENT_WEBHOOK_SECRET: same, JWT_ACCESS_SECRET: same })).toThrow(/identiques/);
    expect(prod({ METRICS_TOKEN: 'a'.repeat(32) })).toThrow(/METRICS_TOKEN sont identiques|identiques/);
    expect(prod({ JWT_ACCESS_SECRET: 'court', OPENAPI_EXPORT: 'true' })).toThrow(/JWT_ACCESS_SECRET : 32 caracteres/);
  });


  it('toute valeur de NODE_ENV hors liste blanche (prod, staging...) est traitee comme la production : pas d echo OTP, pas de /v1/dev, secrets exiges', () => {
    for (const env of ['prod', 'staging', 'Production', 'recette']) {
      expect(prod({ NODE_ENV: env, OTP_DEV_ECHO: 'true' })).toThrow(/OTP_DEV_ECHO=true interdit en production/);
      expect(prod({ NODE_ENV: env, JWT_ACCESS_SECRET: 'court' })).toThrow(/JWT_ACCESS_SECRET : 32 caracteres/);
      expect(prod({ NODE_ENV: env })()).toMatchObject({ production: true, devEndpoints: false, otpDevEcho: false });
    }
    const dev = { NODE_ENV: 'test', JWT_ACCESS_SECRET: undefined, JWT_REFRESH_SECRET: undefined, PAYMENT_WEBHOOK_SECRET: undefined, METRICS_TOKEN: undefined };
    expect(prod(dev)()).toMatchObject({ production: false, devEndpoints: true, otpDevEcho: true });
  });

  it('NODE_ENV absent = production : secrets exiges, pas d echo OTP, pas de /v1/dev', () => {
    expect(prod({ NODE_ENV: undefined })()).toMatchObject({ production: true, nodeEnv: 'production', devEndpoints: false, otpDevEcho: false });
    expect(prod({ NODE_ENV: undefined, JWT_ACCESS_SECRET: undefined })).toThrow(/JWT_ACCESS_SECRET manquant/);
    expect(prod({ NODE_ENV: undefined, OTP_DEV_ECHO: 'true' })).toThrow(/OTP_DEV_ECHO=true interdit en production/);
  });

  it('TRUST_PROXY_HOPS : entier explicite entre 0 et 5 (1 par defaut), jamais `true`', () => {
    expect(prod()()).toMatchObject({ trustProxyHops: 1 });
    expect(prod({ TRUST_PROXY_HOPS: '0' })()).toMatchObject({ trustProxyHops: 0 });
    expect(prod({ TRUST_PROXY_HOPS: 'true' })).toThrow(/TRUST_PROXY_HOPS invalide/);
    expect(prod({ TRUST_PROXY_HOPS: '99' })).toThrow(/TRUST_PROXY_HOPS invalide/);
  });

  it('ALLOW_DEMO_SEED=1 en production exige DEMO_ADMIN_PHONE (E.164), sinon refus', () => {
    const seed = { SEED_ON_START: 'true', ALLOW_DEMO_SEED: '1' };
    expect(prod(seed)).toThrow(/DEMO_ADMIN_PHONE/);
    expect(prod({ ...seed, DEMO_ADMIN_PHONE: '690000009' })).toThrow(/DEMO_ADMIN_PHONE/);
    expect(prod({ ...seed, DEMO_ADMIN_PHONE: '+33600000000' })()).toMatchObject({ seedOnStart: true, allowDemoSeed: true });
  });

  it('hors production, les valeurs de developpement restent acceptees (echo OTP actif par defaut)', () => {
    const run = prod({ NODE_ENV: 'development', JWT_ACCESS_SECRET: undefined, JWT_REFRESH_SECRET: undefined, PAYMENT_WEBHOOK_SECRET: undefined, METRICS_TOKEN: undefined });
    expect(run()).toMatchObject({ production: false, otpDevEcho: true });
  });
});
