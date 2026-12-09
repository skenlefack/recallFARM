import { resolve } from 'path';
import { isProductionEnv } from './common/env';
import { configuredTz, deploymentZone, isTimeZone } from './common/dates';
import { isEmailAddress } from './common/text';
import { trialPepperConfigProblem } from './billing/trial-fingerprints';
import { defaultPacksDir, defaultVectorsDir } from './params/engine/packs-loader';

function bool(v: string | undefined, def: boolean): boolean {
  if (v === undefined || v === '') return def;
  return ['1', 'true', 'yes', 'on'].includes(v.toLowerCase());
}

function int(v: string | undefined, def: number): number {
  const n = v === undefined || v === '' ? NaN : Number(v);
  return Number.isFinite(n) ? n : def;
}

/** Integer within [min, max]; a set but invalid value is a startup error (never silently ignored). */
function bounded(name: string, v: string | undefined, def: number, min: number, max: number): number {
  if (v === undefined || v === '') return def;
  const n = Number(v);
  if (!Number.isInteger(n) || n < min || n > max) throw new Error(`${name} invalide : "${v}" (entier entre ${min} et ${max})`);
  return n;
}

/** TRIAL_ENFORCEMENT : `off` (defaut) ou `on` ; toute autre valeur est une erreur de demarrage (jamais « a peu pres on »). */
function trialEnforcement(v: string | undefined): boolean {
  if (v === undefined || v.trim() === '') return false;
  const s = v.trim().toLowerCase();
  if (s === 'on') return true;
  if (s === 'off') return false;
  throw new Error(`TRIAL_ENFORCEMENT invalide : "${v}" (off ou on)`);
}

const DEV_SECRET = 'dev-only-change-me';

/** Paliers de verrouillage OTP en minutes (defaut 15 min, 1 h, 24 h) ; le dernier palier se repete. */
function lockSteps(v: string | undefined): number[] {
  if (v === undefined || v === '') return [15, 60, 1440];
  const steps = v.split(',').map((x) => Number(x.trim()));
  if (!steps.length || steps.some((n) => !Number.isInteger(n) || n < 1 || n > 10_080)) throw new Error(`OTP_LOCK_MINUTES invalide : "${v}" (minutes entieres separees par des virgules, ex. 15,60,1440)`);
  return steps;
}

/** Valeurs d'exemple (.env.example, docs) : jamais acceptees comme secret de production. */
const EXAMPLE_SECRET = /change[-_]?me|dev-only|example|exemple|placeholder|secret123|password/i;
/** Longueur minimale des secrets de signature en production (JWT, webhook de paiement, entrant). */
export const MIN_SECRET_LENGTH = 32;

/** Typed application configuration, read once from the environment. */
export function loadConfig() {
  const env = process.env;
  // Liste blanche (common/env.ts) : seuls `development` et `test` activent les fonctions de dev ; toute autre valeur = production.
  const nodeEnv = env.NODE_ENV === undefined ? 'production' : env.NODE_ENV.trim().toLowerCase(); // absent = production (common/env.ts)
  const production = isProductionEnv(env);
  const cfg = {
    nodeEnv,
    production,
    port: int(env.PORT, 3000),
    databaseUrl: env.DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm',
    redisUrl: env.REDIS_URL || '',
    jwtAccessSecret: env.JWT_ACCESS_SECRET || (production ? '' : `${DEV_SECRET}-access`),
    jwtRefreshSecret: env.JWT_REFRESH_SECRET || (production ? '' : `${DEV_SECRET}-refresh`),
    jwtAccessTtl: env.JWT_ACCESS_TTL || '15m',
    jwtRefreshTtl: env.JWT_REFRESH_TTL || '30d',
    keysDir: env.KEYS_DIR || resolve(process.cwd(), 'var/keys'),
    exportsDir: env.EXPORTS_DIR || resolve(process.cwd(), 'var/exports'),
    /** Days an export file (organisation CSV, data portability) is kept before the nightly purge (03 section 8: limited-time link). */
    exportRetentionDays: int(env.EXPORT_RETENTION_DAYS, 7),
    /** PROVISIONAL (Q-RET-01, to be validated by the PO): months before leads and analytics events are purged. */
    leadsRetentionMonths: int(env.LEADS_RETENTION_MONTHS, 13),
    analyticsRetentionMonths: int(env.ANALYTICS_RETENTION_MONTHS, 24),
    packsDir: defaultPacksDir(),
    vectorsDir: defaultVectorsDir(),
    otpDevEcho: bool(env.OTP_DEV_ECHO, !production),
    smsProvider: (env.SMS_PROVIDER || 'simulator') as 'simulator' | 'http' | 'connector',
    smsHttpUrl: env.SMS_HTTP_URL || '',
    smsHttpToken: env.SMS_HTTP_TOKEN || '',
    smsSenderId: env.SMS_SENDER_ID || 'RecallFarm',
    /** Cost recorded by the SMS simulator per segment (ISO 4217 minor units). */
    smsSimCostMinor: int(env.SMS_SIM_COST_MINOR, 15),
    /** ISO 4217 code of the simulated cost; empty = no cost recorded (no currency in code). */
    smsSimCurrency: env.SMS_SIM_CURRENCY || '',
    whatsappProvider: (env.WHATSAPP_PROVIDER || 'simulator') as 'simulator' | 'connector',
    /** E-mail adapter (codes de connexion par e-mail, decision PO 2026-12-06) : simulator (journal seulement) ou connector (routing.email). */
    emailProvider: (env.EMAIL_PROVIDER || 'simulator') as 'simulator' | 'connector',
    /** Expediteur des e-mails quand le connecteur ne donne pas `email.from` (ex. no-reply@recallfarm.com). */
    emailFrom: (env.EMAIL_FROM ?? '').trim(),
    paymentProvider: (env.PAYMENT_PROVIDER || 'simulator') as 'simulator' | 'connector',
    /** Public base URL of the API, used for aggregator callbacks (…/v1/connectors/:name/payment). */
    publicApiUrl: env.PUBLIC_API_URL || 'http://localhost:8080',
    publicAppUrl: env.PUBLIC_APP_URL || 'http://localhost:8080',
    /** Country of the deployment, for public pages without ?country= (no country written in the code). */
    defaultCountry: /^[A-Z]{2}$/.test(env.DEFAULT_COUNTRY ?? '') ? (env.DEFAULT_COUNTRY as string) : '',
    paymentWebhookSecret: env.PAYMENT_WEBHOOK_SECRET || (production ? '' : `${DEV_SECRET}-webhook`),
    paymentSimAutoConfirmMs: int(env.PAYMENT_SIM_AUTOCONFIRM_MS, 5000),
    /** Pending payments: first status query after N minutes, then N, 2N, 4N... capped (M6). */
    paymentStatusAfterMin: Math.max(1, int(env.PAYMENT_STATUS_AFTER_MIN, 5)),
    paymentStatusMaxAttempts: Math.max(1, int(env.PAYMENT_STATUS_MAX_ATTEMPTS, 6)),
    paymentStatusBackoffCapMin: Math.max(1, int(env.PAYMENT_STATUS_BACKOFF_CAP_MIN, 60)),
    /** PAY-RECENT: a new subscription checkout this soon after a confirmed one needs confirm_repeat (0 = off). */
    /** Checkouts per minute and client (each one sends a payment prompt), see @Throttle on the route. */
    checkoutThrottleLimit: env.CHECKOUT_THROTTLE_LIMIT === undefined || env.CHECKOUT_THROTTLE_LIMIT === '' ? 10 : Number(env.CHECKOUT_THROTTLE_LIMIT),
    paymentRecentGuardMin: env.PAYMENT_RECENT_GUARD_MIN === undefined || env.PAYMENT_RECENT_GUARD_MIN === '' ? 30 : Number(env.PAYMENT_RECENT_GUARD_MIN),
    /** Local time (country time zone) after which yesterday's reconciliation is produced. */
    paymentReconcileAt: /^\d{2}:\d{2}$/.test(env.PAYMENT_RECONCILE_AT ?? '') ? (env.PAYMENT_RECONCILE_AT as string) : '02:00',
    corsOrigins: (env.CORS_ORIGINS || 'http://localhost:5173,http://localhost:8080')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    /** Time zone of the deployment (ENGINES.md §6): TZ, else the pack of DEFAULT_COUNTRY once read, else UTC. */
    get tz(): string {
      return deploymentZone();
    },
    seedOnStart: bool(env.SEED_ON_START, false),
    /** Seed de DEMONSTRATION (comptes connus, numeros publics) en production : refuse sauf recette explicite. */
    allowDemoSeed: env.ALLOW_DEMO_SEED === '1',
    schedulerEnabled: bool(env.SCHEDULER_ENABLED, true),
    // Database safety nets (ms): never wait forever for a connection, a statement or a lock. They stay well under the push lease.
    dbConnectTimeoutMs: bounded('DB_CONNECT_TIMEOUT_MS', env.DB_CONNECT_TIMEOUT_MS, 10_000, 100, 120_000),
    dbStatementTimeoutMs: bounded('DB_STATEMENT_TIMEOUT_MS', env.DB_STATEMENT_TIMEOUT_MS, 30_000, 1_000, 600_000),
    dbLockTimeoutMs: bounded('DB_LOCK_TIMEOUT_MS', env.DB_LOCK_TIMEOUT_MS, 10_000, 1_000, 600_000),
    /** A session idle inside a transaction longer than this is closed by PostgreSQL: it would hold back the pull cursor of every device (migration 013, DEPLOIEMENT 013). */
    dbIdleInTxTimeoutMs: bounded('DB_IDLE_IN_TX_TIMEOUT_MS', env.DB_IDLE_IN_TX_TIMEOUT_MS, 60_000, 5_000, 3_600_000),
    /** Pool size (same variable as database/data-source.ts) and the push transactions allowed at the same time: the pool minus 2, so that other routes keep a connection. */
    dbPoolMax: bounded('DB_POOL_MAX', env.DB_POOL_MAX, 10, 1, 200),
    // Partial reminder recomputations retried at most this many times, then closed as failed (revue v10 m-6).
    recomputeMaxRetries: bounded('RECOMPUTE_MAX_RETRIES', env.RECOMPUTE_MAX_RETRIES, 3, 0, 100),
    syncTxSlots: bounded('SYNC_TX_SLOTS', env.SYNC_TX_SLOTS, Math.max(1, bounded('DB_POOL_MAX', env.DB_POOL_MAX, 10, 1, 200) - 2), 1, 200),
    /** How long a change waits for a transaction slot before the push is answered 503 + Retry-After. */
    syncTxWaitMs: bounded('SYNC_TX_WAIT_MS', env.SYNC_TX_WAIT_MS, 2_000, 10, 60_000),
    syncLeaseMs: bounded('SYNC_LEASE_MS', env.SYNC_LEASE_MS, 120_000, 2_000, 3_600_000),
    throttleLimit: int(env.THROTTLE_LIMIT, 300),
    throttleTtlMs: int(env.THROTTLE_TTL_S, 60) * 1000,
    otpMaxPerWindow: int(env.OTP_MAX_PER_WINDOW, 3),
    otpWindowS: int(env.OTP_WINDOW_S, 900),
    /** Force brute repartie (revue securite) : echecs comptes PAR NUMERO d'un code a l'autre, verrouillage progressif. */
    otpLockAfterFails: bounded('OTP_LOCK_AFTER_FAILS', env.OTP_LOCK_AFTER_FAILS, 5, 1, 100),
    otpLockMinutes: lockSteps(env.OTP_LOCK_MINUTES),
    otpMaxRequestsPerDay: bounded('OTP_MAX_REQUESTS_PER_DAY', env.OTP_MAX_REQUESTS_PER_DAY, 10, 1, 10_000),
    otpMaxVerifyPerDay: bounded('OTP_MAX_VERIFY_PER_DAY', env.OTP_MAX_VERIFY_PER_DAY, 30, 1, 10_000),
    otpIpMaxFails: bounded('OTP_IP_MAX_FAILS', env.OTP_IP_MAX_FAILS, 100, 1, 100_000),
    /** Nombre de PROXYS de la pile devant l'API (le gateway nginx = 1) dont on croit X-Forwarded-For : jamais `true`, jamais de confiance illimitee. 0 = API exposee directement. */
    trustProxyHops: bounded('TRUST_PROXY_HOPS', env.TRUST_PROXY_HOPS, 1, 0, 5),
    /** SEC-01 C01 (BE-07) : POST /auth/otp/request par IP (/64 en IPv6) et par prefixe (/24, /48), SIG-L08 a L11. */
    otpReqPerIpHour: bounded('OTP_REQ_PER_IP_1H', env.OTP_REQ_PER_IP_1H, 10, 1, 1_000_000),
    otpReqPerIpDay: bounded('OTP_REQ_PER_IP_24H', env.OTP_REQ_PER_IP_24H, 30, 1, 1_000_000),
    otpReqPerPrefixHour: bounded('OTP_REQ_PER_PREFIX_1H', env.OTP_REQ_PER_PREFIX_1H, 60, 1, 1_000_000),
    otpReqPerPrefixDay: bounded('OTP_REQ_PER_PREFIX_24H', env.OTP_REQ_PER_PREFIX_24H, 300, 1, 10_000_000),
    /** SIG-L20 : SMS d'OTP par jour vers des numeros SANS compte, tous confondus ; au-dela : code leurre, meme reponse. */
    otpNewNumberSmsDailyCap: bounded('OTP_NEW_NUMBER_SMS_DAILY_CAP', env.OTP_NEW_NUMBER_SMS_DAILY_CAP, 600, 1, 10_000_000),
    /** Codes de connexion envoyes par e-mail vers une MEME adresse, par heure et par 24 h ; au-dela : code leurre, meme reponse. */
    otpEmailPerHour: bounded('OTP_EMAIL_PER_1H', env.OTP_EMAIL_PER_1H, 5, 1, 1000),
    otpEmailPerDay: bounded('OTP_EMAIL_PER_24H', env.OTP_EMAIL_PER_24H, 6, 1, 10_000),
    otpIpWindowS: bounded('OTP_IP_WINDOW_S', env.OTP_IP_WINDOW_S, 3600, 60, 86_400),
    /** D-12 : canal e-mail des codes de connexion. Coupe (false) des que les administrateurs ont un mot de passe (D-13) : codes leurres. */
    otpEmailEnabled: bool(env.OTP_EMAIL_ENABLED, true),
    /** D-13, ADR-020 H : parametres scrypt courants (changer ln ou p fait re-hacher a la connexion reussie suivante) et charge (AUTH-L05). */
    authScryptLn: bounded('AUTH_SCRYPT_LN', env.AUTH_SCRYPT_LN, 15, 14, 17),
    authScryptP: bounded('AUTH_SCRYPT_P', env.AUTH_SCRYPT_P, 3, 1, 16),
    authHashConcurrency: bounded('AUTH_HASH_CONCURRENCY', env.AUTH_HASH_CONCURRENCY, 2, 1, 16),
    authHashQueue: bounded('AUTH_HASH_QUEUE', env.AUTH_HASH_QUEUE, 20, 0, 1000),
    /** Hors production seulement : le lien emis (oubli du mot de passe) est rendu dans la reponse `dev_link` (refuse au demarrage en production). */
    authDevEchoLinks: bool(env.AUTH_DEV_ECHO_LINKS, !production),
    /**
     * Bascule de l'inscription du site (Q-MDP-18, ADR-018) : instant ISO 8601 UTC fixe UNE fois a la mise en service. Les comptes crees avant sont des comptes
     * « d'avant P1.4 » (leur adresse non verifiee recoit encore le lien d'oubli) ; `POST /v1/auth/register` n'est ouvert que si elle est posee et passee.
     * Absente ou illisible : aucun compte « d'avant » et register ferme.
     */
    signupCutoverAt: parseCutoverAt(env.SIGNUP_CUTOVER_AT),
    inboundSecret: env.INBOUND_SECRET || '',
    /** GET /v1/metrics : Bearer obligatoire quand defini, et obligatoire en production (ADR-010). */
    metricsToken: (env.METRICS_TOKEN || '').trim(),
    publicVerifyUrl: env.PUBLIC_VERIFY_URL || 'http://localhost:8080/verifier',
    /**
     * ADR-018, D-11 : application de la lecture seule. `off` (defaut) : les droits sont calcules mais RIEN n'est bloque et les comptes
     * existants gardent leur comportement visible ; `on` : fin d'essai = lecture seule (403 SUB-READ-ONLY). Bascule apres la version minimale du mobile (MS-05).
     */
    trialEnforcement: trialEnforcement(env.TRIAL_ENFORCEMENT),
    devEndpoints: !production,
    openapiExport: bool(env.OPENAPI_EXPORT, false),
  };
  if (cfg.dbLockTimeoutMs > cfg.dbStatementTimeoutMs) throw new Error('DB_LOCK_TIMEOUT_MS ne peut pas dépasser DB_STATEMENT_TIMEOUT_MS');
  if (cfg.dbStatementTimeoutMs * 2 > cfg.syncLeaseMs) throw new Error('DB_STATEMENT_TIMEOUT_MS doit rester au plus la moitié de SYNC_LEASE_MS (un changement ne doit pas caler plus longtemps que le bail)');
  const allowed = { smsProvider: ['simulator', 'http', 'connector'], whatsappProvider: ['simulator', 'connector'], emailProvider: ['simulator', 'connector'], paymentProvider: ['simulator', 'connector'] };
  for (const [k, values] of Object.entries(allowed)) {
    const v = (cfg as Record<string, unknown>)[k] as string;
    if (!values.includes(v)) throw new Error(`${k} invalide : "${v}" (valeurs : ${values.join(', ')})`);
  }
  if (cfg.emailFrom && !isEmailAddress(cfg.emailFrom)) {
    throw new Error(`EMAIL_FROM invalide : "${cfg.emailFrom}" (adresse e-mail simple, ex. no-reply@recallfarm.com)`);
  }
  if (cfg.otpEmailPerHour > cfg.otpEmailPerDay) throw new Error('OTP_EMAIL_PER_1H ne peut pas depasser OTP_EMAIL_PER_24H');
  if (!Number.isInteger(cfg.checkoutThrottleLimit) || cfg.checkoutThrottleLimit < 1) {
    throw new Error(`CHECKOUT_THROTTLE_LIMIT invalide : "${env.CHECKOUT_THROTTLE_LIMIT}" (entier >= 1, demandes de paiement par minute)`);
  }
  if (!Number.isInteger(cfg.paymentRecentGuardMin) || cfg.paymentRecentGuardMin < 0 || cfg.paymentRecentGuardMin > 1440) {
    throw new Error(`PAYMENT_RECENT_GUARD_MIN invalide : "${env.PAYMENT_RECENT_GUARD_MIN}" (entier de 0 a 1440 minutes, 0 = garde coupee)`);
  }
  if (production && !cfg.openapiExport && (cfg.paymentProvider === 'connector' || cfg.smsProvider === 'connector') && !env.PUBLIC_API_URL) {
    throw new Error('PUBLIC_API_URL requis en production avec des connecteurs (URL de rappel des agregateurs)');
  }
  if (production && (cfg.metricsToken.length < 16 || EXAMPLE_SECRET.test(cfg.metricsToken))) {
    throw new Error('METRICS_TOKEN requis en production (16 caracteres au moins, pas une valeur exemple `change-me...`) : jeton Bearer de GET /v1/metrics, le meme que celui du job Prometheus');
  }
  // ENGINES.md §6: TZ mandatory in production (the country pack is read after the database, too late for the first
  // computations); a set TZ must be a zone known to the runtime, everywhere.
  // TZ given by the deployment only: a zone written by the pack (setDeploymentZoneFromPack) never satisfies it.
  if (production && !cfg.openapiExport && !configuredTz()) throw new Error('TZ obligatoire en production (fuseau IANA du deploiement, ex. celui du pays de DEFAULT_COUNTRY)');
  if (env.TZ && !isTimeZone(env.TZ)) throw new Error(`TZ invalide : "${env.TZ}" (nom de fuseau IANA attendu)`);
  // EF-VAC-06: the QR of every certificate encodes this URL and stays frozen in phones and PDFs: a forgotten variable would
  // print `localhost` on certificates for good.
  if (production && !cfg.openapiExport && !/^https:\/\/[^\s/]+\S*$/.test(env.PUBLIC_VERIFY_URL ?? '')) {
    throw new Error('PUBLIC_VERIFY_URL requis en production, en https (page de verification ouverte par le QR des certificats)');
  }
  if (production && !cfg.openapiExport && /^https:\/\/([^/]*\.)?example\./i.test(env.PUBLIC_VERIFY_URL ?? '')) {
    throw new Error('PUBLIC_VERIFY_URL est une valeur d\'exemple (example.*) : mettre le vrai domaine de la page de verification');
  }
  if (production) {
    // Sans contournement (pas d'OPENAPI_EXPORT) : un demarrage reel ne doit jamais passer ces controles par une variable.
    if (cfg.authDevEchoLinks) {
      throw new Error('AUTH_DEV_ECHO_LINKS=true interdit en production : le lien de reinitialisation serait renvoye dans la reponse et donnerait le compte a qui connait un identifiant');
    }
    if (cfg.otpDevEcho) {
      throw new Error('OTP_DEV_ECHO=true interdit en production : le code OTP serait renvoye dans la reponse et tout le monde se connecterait avec un numero connu');
    }
    if (cfg.seedOnStart && !cfg.allowDemoSeed) {
      throw new Error('SEED_ON_START=true refuse en production : le seed de demonstration cree des comptes connus (dont un platform_admin). Recette fictive seulement : poser ALLOW_DEMO_SEED=1 en plus');
    }
    if (cfg.seedOnStart && cfg.allowDemoSeed && !/^\+[1-9][0-9]{7,14}$/.test((env.DEMO_ADMIN_PHONE ?? '').trim())) {
      throw new Error('ALLOW_DEMO_SEED=1 en production exige DEMO_ADMIN_PHONE (numero E.164 fourni par vous) : le seed ne donne jamais platform_admin a un numero reel code en dur');
    }
    const secrets: Array<[string, string]> = [
      ['JWT_ACCESS_SECRET', cfg.jwtAccessSecret],
      ['JWT_REFRESH_SECRET', cfg.jwtRefreshSecret],
      ['PAYMENT_WEBHOOK_SECRET', cfg.paymentWebhookSecret],
    ];
    if (cfg.inboundSecret) secrets.push(['INBOUND_SECRET', cfg.inboundSecret]);
    const problems: string[] = [];
    for (const [name, v] of secrets) {
      if (!v) problems.push(`${name} manquant`);
      else if (v.length < MIN_SECRET_LENGTH) problems.push(`${name} : ${MIN_SECRET_LENGTH} caracteres au moins (recu ${v.length})`);
      else if (EXAMPLE_SECRET.test(v)) problems.push(`${name} : valeur d'exemple (change-me...) refusee`);
    }
    const distinct = [...secrets, ['METRICS_TOKEN', cfg.metricsToken] as [string, string]].filter(([, v]) => v);
    for (let i = 0; i < distinct.length; i++) {
      for (let j = i + 1; j < distinct.length; j++) {
        if (distinct[i][1] === distinct[j][1]) problems.push(`${distinct[i][0]} et ${distinct[j][0]} sont identiques : un secret par usage`);
      }
    }
    if (problems.length) throw new Error(`Secrets invalides en production : ${problems.join(' ; ')} (generer avec : openssl rand -hex 32)`);
  }
  // Revue (mineure 2) : SIGNUP_CUTOVER_AT POSEE mais illisible = erreur de saisie (register resterait ferme et l'oubli du mot de passe
  // traiterait tous les anciens comptes comme recents, sans que personne le voie) : demarrage refuse en production. Absente : permis (register ferme).
  if (production && (env.SIGNUP_CUTOVER_AT ?? '').trim() !== '' && cfg.signupCutoverAt === null) {
    throw new Error(`SIGNUP_CUTOVER_AT illisible : "${env.SIGNUP_CUTOVER_AT}" (ISO 8601 UTC strict, ex. 2026-12-15T08:00:00Z ; ou retirer la variable)`);
  }
  // ADR-018: without a valid pepper no trial could be fingerprinted (one trial per number AND per address): refused at start-up, like a missing secret.
  if (production && !cfg.openapiExport) {
    const pepper = trialPepperConfigProblem(env);
    if (pepper) throw new Error(`${pepper} (poivre des empreintes d essai : base64 de 32 octets au moins, hors depot, voir README)`);
  }
  return cfg;
}

export type AppConfig = ReturnType<typeof loadConfig>;

let cached: AppConfig | null = null;
/** `SIGNUP_CUTOVER_AT` : ISO 8601 UTC strict (`2026-12-15T08:00:00Z`, fraction admise) ; null si absente ou illisible. */
export function parseCutoverAt(raw: string | undefined): Date | null {
  const text = (raw ?? '').trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/.test(text)) return null;
  const at = new Date(text);
  return Number.isNaN(at.getTime()) ? null : at;
}

export function config(): AppConfig {
  if (!cached) cached = loadConfig();
  return cached;
}

/** For tests: re-read the environment. */
export function reloadConfig(): AppConfig {
  cached = loadConfig();
  return cached;
}

export const APP_CONFIG = 'APP_CONFIG';
