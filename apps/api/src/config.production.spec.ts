/** Configuration de production : refus de demarrer sur secrets faibles, echo OTP, seed de demonstration (revue securite M8). */
const env = { ...process.env };
const KEYS = /^(NODE_ENV|JWT_|PAYMENT_|METRICS_|INBOUND_|OTP_DEV_ECHO|SEED_ON_START|ALLOW_DEMO_SEED|OPENAPI_EXPORT|TZ)$/;

const VALID = {
  NODE_ENV: 'production',
  TZ: 'Africa/Douala',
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

  it('refuse OTP_DEV_ECHO=true en production, sans exception', () => {
    expect(prod({ OTP_DEV_ECHO: 'true' })).toThrow(/OTP_DEV_ECHO=true interdit en production/);
    expect(prod({ OTP_DEV_ECHO: 'true', ALLOW_DEMO_SEED: '1' })).toThrow(/OTP_DEV_ECHO/);
    expect(prod({ OTP_DEV_ECHO: 'true', OPENAPI_EXPORT: 'true' })).toThrow(/OTP_DEV_ECHO/);
  });

  it('refuse SEED_ON_START=true en production sauf recette explicite (ALLOW_DEMO_SEED=1)', () => {
    expect(prod({ SEED_ON_START: 'true' })).toThrow(/SEED_ON_START=true refuse en production/);
    expect(prod({ SEED_ON_START: 'true', ALLOW_DEMO_SEED: 'true' })).toThrow(/ALLOW_DEMO_SEED=1/);
    expect(prod({ SEED_ON_START: 'true', ALLOW_DEMO_SEED: '1' })()).toMatchObject({ seedOnStart: true, allowDemoSeed: true });
    expect(prod({ SEED_ON_START: 'false' })()).toMatchObject({ seedOnStart: false });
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

  it('hors production, les valeurs de developpement restent acceptees (echo OTP actif par defaut)', () => {
    const run = prod({ NODE_ENV: 'development', JWT_ACCESS_SECRET: undefined, JWT_REFRESH_SECRET: undefined, PAYMENT_WEBHOOK_SECRET: undefined, METRICS_TOKEN: undefined });
    expect(run()).toMatchObject({ production: false, otpDevEcho: true });
  });
});
