/**
 * Codes de connexion par e-mail (decision PO 2026-12-06), avec le vrai service d'authentification (KV memoire) :
 * POST /auth/otp/request {phone, channel: "email"} envoie le code a users.email du compte de ce numero ; sinon code leurre, rien
 * envoye, MEME reponse ; jamais le budget SMS des numeros sans compte ; memes limites IP / numero que le SMS ; limite par adresse.
 * Contrat : OtpRequestDto.channel et la reponse OtpRequestView de apps/api/openapi.json.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { Logger } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { KvService } from '../common/kv.service';
import { config, reloadConfig } from '../config';
import { OtpCode, User } from '../database/entities';
import { MetricsService } from '../metrics/metrics.service';
import { AuthService, OTP_EMAIL_FALLBACK } from './auth.service';
import { OtpRequestDto } from './users.controller';

const ENV = [
  'OTP_NEW_NUMBER_SMS_DAILY_CAP',
  'OTP_REQ_PER_IP_1H',
  'OTP_REQ_PER_IP_24H',
  'OTP_REQ_PER_PREFIX_1H',
  'OTP_REQ_PER_PREFIX_24H',
  'OTP_MAX_PER_WINDOW',
  'OTP_MAX_REQUESTS_PER_DAY',
  'OTP_EMAIL_PER_1H',
  'OTP_EMAIL_PER_24H',
  'OTP_DEV_ECHO',
];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

interface Account {
  phone: string;
  email: string | null;
  locale?: string;
  account_status?: string;
}
interface Sent {
  channel: string;
  phone: string;
  email?: string;
  subject?: string;
  text: string;
  template_code: string;
  lang?: string;
  user_id?: string | null;
  sensitive?: boolean;
}

function build(opts: { accounts?: Account[]; kv?: KvService; packTemplates?: Record<string, string> } = {}) {
  const saves: Array<{ phone?: string; code_hash?: string }> = [];
  const sent: Sent[] = [];
  const templates: Array<[string, string, string]> = [];
  const accounts = new Map((opts.accounts ?? []).map((a, i) => [a.phone, { id: `00000000-0000-4000-8000-00000000000${i}`, country: 'CM', locale: a.locale ?? 'fr', account_status: 'actif', ...a }]));
  const otpRepo = { save: async (o: { phone?: string }) => (saves.push(o), o) };
  const userRepo = { findOne: async ({ where }: { where: { phone: string } }) => accounts.get(where.phone) ?? null };
  const ds = { getRepository: (e: unknown) => (e === OtpCode ? otpRepo : e === User ? userRepo : {}) };
  const countryOfPhone = jest.fn(async () => 'CM');
  const params = {
    countryOfPhone,
    resolveBase: async () => ({ objects: Object.fromEntries(Object.keys(opts.packTemplates ?? {}).map((l) => [`message_template:otp_email:email:${l}`, {}])) }),
    template: (_r: unknown, code: string, channel: string, lang: string) => {
      templates.push([code, channel, lang]);
      // Like ParamsService.template: the requested language, else French.
      return code === 'otp_email' ? (opts.packTemplates?.[lang] ?? opts.packTemplates?.fr) : undefined;
    },
  };
  const messaging = { send: async (m: Sent) => void sent.push(m) };
  const metrics = new MetricsService({} as never);
  const kv = opts.kv ?? new KvService();
  const svc = new AuthService(ds as never, kv, {} as never, messaging as never, params as never, {} as never, metrics);
  const flush = () => new Promise((r) => setImmediate(r)).then(() => new Promise((r) => setImmediate(r)));
  return { svc, metrics, sent, saves, flush, kv, countryOfPhone, templates };
}

const value = async (m: MetricsService, name: string, labels: Record<string, string> = {}): Promise<number> => {
  const metric = await m.registry.getSingleMetric(name)?.get();
  return (metric?.values ?? []).filter((v) => Object.entries(labels).every(([k, x]) => v.labels[k] === x)).reduce((a, v) => a + v.value, 0);
};
const errorCode = (p: Promise<unknown>) =>
  p.then(
    () => 'ok',
    (e: { response?: { error?: { code?: string } } }) => e.response?.error?.code,
  );

type Schema = { $ref?: string; type?: string; enum?: string[]; default?: string; required?: string[]; properties?: Record<string, Schema> };
const OPENAPI = JSON.parse(readFileSync(join(__dirname, '..', '..', 'openapi.json'), 'utf8')) as {
  paths: Record<string, Record<string, { responses: Record<string, { content?: Record<string, { schema: Schema }> }> }>>;
  components: { schemas: Record<string, Schema> };
};
const deref = (s: Schema): Schema => (s.$ref ? OPENAPI.components.schemas[s.$ref.replace('#/components/schemas/', '')] : s);
/** Differences between an answer and the documented schema of an object (required, no undocumented key, scalar types). */
function conform(value: Record<string, unknown>, schema: Schema): string[] {
  const s = deref(schema);
  const errs = (s.required ?? []).filter((k) => !(k in value)).map((k) => `${k}: requis`);
  for (const [k, v] of Object.entries(value)) {
    const p = s.properties?.[k];
    if (!p) errs.push(`${k}: non documente`);
    else if (p.type === 'integer' ? !Number.isInteger(v) : typeof v !== p.type) errs.push(`${k}: type ${typeof v}, attendu ${p.type}`);
  }
  return errs;
}

const WITH_EMAIL = { phone: '+237690000101', email: 'serge.k@mail-exemple.cm' };
const NO_EMAIL = { phone: '+237690000102', email: null };
const STRANGER = '+237690000199';

describe('POST /auth/otp/request : contrat (openapi.json)', () => {
  it('OtpRequestDto.channel : "sms" | "email", facultatif, defaut "sms" ; phone seul requis', () => {
    const dto = OPENAPI.components.schemas.OtpRequestDto as Required<Pick<Schema, 'properties' | 'required'>>;
    expect(dto.properties.channel.enum).toEqual(['sms', 'email']);
    expect(dto.properties.channel.default).toBe('sms');
    expect(dto.required).toEqual(['phone']);
  });

  it('validation : canal inconnu refuse, absent accepte', () => {
    const errs = (o: object) => validateSync(plainToInstance(OtpRequestDto, o)).map((e) => e.property);
    expect(errs({ phone: '+237690000001' })).toEqual([]);
    expect(errs({ phone: '+237690000001', channel: 'email' })).toEqual([]);
    expect(errs({ phone: '+237690000001', channel: 'whatsapp' })).toEqual(['channel']);
    expect(errs({ phone: '+237690000001', channel: 'EMAIL' })).toEqual(['channel']);
  });

  it('la reponse 200 est documentee (OtpRequestView) et les vraies reponses du service s y conforment', async () => {
    process.env.OTP_DEV_ECHO = 'true';
    reloadConfig();
    const { svc } = build({ accounts: [WITH_EMAIL] });
    const schema = OPENAPI.paths['/v1/auth/otp/request'].post.responses['200'].content?.['application/json'].schema as Schema;
    expect(schema.$ref).toBe('#/components/schemas/OtpRequestView');
    expect(deref(schema).required).toEqual(['sent', 'retry_after_s']);
    const answers = [await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email'), await svc.requestOtp(STRANGER, '41.0.0.1', 'email')];
    expect(answers[0]).toHaveProperty('dev_code');
    for (const a of answers) expect(conform(a as Record<string, unknown>, schema)).toEqual([]);
    expect(conform({ sent: true, retry_after_s: 60, email: 'x' }, schema)).toEqual(['email: non documente']);
  });
});

describe('AuthService.requestOtp : canal e-mail', () => {
  let logs: jest.SpyInstance[];
  const lines = () => logs.flatMap((s) => s.mock.calls.map((c: unknown[]) => String(c[0])));
  beforeEach(() => {
    for (const k of ENV) delete process.env[k];
    process.env.OTP_DEV_ECHO = 'false';
    reloadConfig();
    logs = (['log', 'warn', 'error'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined));
  });
  afterEach(() => logs.forEach((s) => s.mockRestore()));
  afterAll(() => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    reloadConfig();
  });

  it('compte avec adresse : le code part par e-mail (objet, texte de repli FR, sensible), jamais par SMS', async () => {
    const { svc, sent, saves, flush, metrics } = build({ accounts: [WITH_EMAIL] });
    await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
    await flush();
    expect(sent).toHaveLength(1);
    const m = sent[0];
    expect(m).toMatchObject({ channel: 'email', phone: WITH_EMAIL.phone, email: WITH_EMAIL.email, subject: 'Votre code RecallFarm', template_code: 'otp_email', lang: 'fr', sensitive: true });
    expect(m.user_id).toBe('00000000-0000-4000-8000-000000000000');
    expect(m.text).toMatch(/^RecallFarm : votre code de connexion est \d{6}\. Il expire dans 10 minutes\. Ne le donnez à personne, même à un agent RecallFarm\. Si vous n'avez rien demandé, ignorez ce message\.$/);
    expect(saves).toHaveLength(1);
    expect(await value(metrics, 'rf_otp_codes_total', { channel: 'email', outcome: 'sent' })).toBe(1);
    expect(lines().join('\n')).not.toContain(WITH_EMAIL.email);
  });

  it('le code envoye est celui que verify attend (meme empreinte que pour le SMS)', async () => {
    process.env.OTP_DEV_ECHO = 'true';
    reloadConfig();
    const { svc, sent, saves, flush } = build({ accounts: [WITH_EMAIL] });
    const a = (await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email')) as { dev_code?: string };
    await flush();
    expect(sent[0].text).toContain(a.dev_code as string);
    const { createHash } = await import('crypto');
    expect(saves[0].code_hash).toBe(createHash('sha256').update(`${config().jwtAccessSecret}:${WITH_EMAIL.phone}:${a.dev_code}`).digest('hex'));
  });

  it('compte anglophone : objet et texte anglais ; modele de pack otp_email (canal email) prefere au repli', async () => {
    const en = build({ accounts: [{ ...WITH_EMAIL, locale: 'en' }] });
    await en.svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
    await en.flush();
    expect(en.sent[0]).toMatchObject({ subject: OTP_EMAIL_FALLBACK.en.subject, lang: 'en' });
    expect(en.sent[0].text).toMatch(/^RecallFarm: your login code is \d{6}\./);
    expect(en.sent[0].text).toContain('Do not give it to anyone, not even a RecallFarm agent.');
    const pack = build({ accounts: [WITH_EMAIL], packTemplates: { fr: 'Code {{code}} (pack)' } });
    await pack.svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
    await pack.flush();
    expect(pack.sent[0].text).toMatch(/^Code \d{6} \(pack\)$/);
    expect(pack.templates).toContainEqual(['otp_email', 'email', 'fr']);
  });

  it('modele de pack seulement en francais, compte anglophone : repli anglais complet (jamais un texte francais sous un objet anglais)', async () => {
    const { svc, sent, flush, templates } = build({ accounts: [{ ...WITH_EMAIL, locale: 'en' }], packTemplates: { fr: 'Code {{code}} (pack fr)' } });
    await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
    await flush();
    expect(sent[0]).toMatchObject({ subject: OTP_EMAIL_FALLBACK.en.subject, lang: 'en' });
    expect(sent[0].text).toMatch(/^RecallFarm: your login code is \d{6}\./);
    expect(templates).toEqual([]);
    const en = build({ accounts: [{ ...WITH_EMAIL, locale: 'en' }], packTemplates: { fr: 'x', en: 'Code {{code}} (pack en)' } });
    await en.svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
    await en.flush();
    expect(en.sent[0].text).toMatch(/^Code \d{6} \(pack en\)$/);
  });

  it('compte non actif (provisoire, suspendu, cloture) : leurre, rien envoye, meme reponse', async () => {
    const accounts = ['provisoire', 'suspendu', 'cloture'].map((st, i) => ({ phone: `+23769000030${i}`, email: `a${i}@exemple.cm`, account_status: st }));
    const { svc, sent, flush, metrics } = build({ accounts });
    for (const a of accounts) expect(await svc.requestOtp(a.phone, '41.0.0.1', 'email')).toEqual({ sent: true, retry_after_s: 60 });
    await flush();
    expect(sent).toEqual([]);
    expect(await value(metrics, 'rf_otp_codes_total', { channel: 'email', outcome: 'decoy' })).toBe(3);
  });

  it('production avec EMAIL_PROVIDER=simulator : leurre (rien ne partirait), meme reponse ; avec connector : envoye', async () => {
    // Une vraie configuration de production exige tous ses secrets : on fixe seulement les deux champs lus par le service sur la
    // configuration en cache, rechargee ensuite (reloadConfig).
    const cfg = config() as { production: boolean; emailProvider: string };
    try {
      cfg.production = true;
      cfg.emailProvider = 'simulator';
      const { svc, sent, flush, metrics } = build({ accounts: [WITH_EMAIL] });
      expect(await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email')).toEqual({ sent: true, retry_after_s: 60 });
      await flush();
      expect(sent).toEqual([]);
      expect(await value(metrics, 'rf_otp_codes_total', { channel: 'email', outcome: 'decoy' })).toBe(1);
      cfg.emailProvider = 'connector';
      await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
      await flush();
      expect(sent).toHaveLength(1);
    } finally {
      reloadConfig();
    }
  });

  it('meme reponse (statut, corps) : compte avec adresse, compte sans adresse, numero sans compte, et en SMS', async () => {
    const { svc, sent, saves, flush, metrics } = build({ accounts: [WITH_EMAIL, NO_EMAIL] });
    const answers = [
      await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email'),
      await svc.requestOtp(NO_EMAIL.phone, '41.0.0.1', 'email'),
      await svc.requestOtp(STRANGER, '41.0.0.1', 'email'),
      await svc.requestOtp('+237690000103', '41.0.0.1'),
    ];
    await flush();
    for (const a of answers) expect(a).toEqual({ sent: true, retry_after_s: 60 });
    // Une ligne de code dans tous les cas (leurre pour les deux derniers e-mails), un seul e-mail parti.
    expect(saves).toHaveLength(4);
    expect(sent.filter((m) => m.channel === 'email')).toHaveLength(1);
    expect(await value(metrics, 'rf_otp_codes_total', { channel: 'email', outcome: 'decoy' })).toBe(2);
  });

  it('numero sans compte : rien envoye, ni e-mail ni SMS, le budget SMS des numeros sans compte n est pas touche', async () => {
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '1';
    reloadConfig();
    const { svc, sent, flush, metrics, countryOfPhone, kv } = build();
    for (let i = 0; i < 3; i++) await svc.requestOtp(`+23769000020${i}`, '41.0.0.1', 'email');
    await flush();
    expect(sent).toEqual([]);
    expect(countryOfPhone).not.toHaveBeenCalled();
    expect(await value(metrics, 'rf_otp_new_number_sms_total')).toBe(0);
    expect(await value(metrics, 'rf_otp_request_refusals_total', { reason: 'new_number_budget' })).toBe(0);
    // Le budget (1) reste entier pour un vrai SMS vers un numero sans compte.
    await svc.requestOtp('+237690000299', '41.0.0.1');
    await flush();
    expect(sent.map((m) => m.channel)).toEqual(['sms']);
    expect(await kv.get('otp:req:+237690000200')).toBe('1'); // la limite par numero a quand meme compte
  });

  it('adresse invalide en base : traitee comme absente (leurre)', async () => {
    const { svc, sent, flush } = build({ accounts: [{ phone: '+237690000104', email: 'pas une adresse' }] });
    expect(await svc.requestOtp('+237690000104', '41.0.0.1', 'email')).toEqual({ sent: true, retry_after_s: 60 });
    await flush();
    expect(sent).toEqual([]);
  });

  it('limites IP : 429 identique en e-mail, avec ou sans compte', async () => {
    process.env.OTP_REQ_PER_IP_1H = '2';
    reloadConfig();
    const { svc, metrics } = build({ accounts: [WITH_EMAIL] });
    await svc.requestOtp(WITH_EMAIL.phone, '41.5.5.5', 'email');
    await svc.requestOtp(STRANGER, '41.5.5.5', 'email');
    expect(await errorCode(svc.requestOtp(WITH_EMAIL.phone, '41.5.5.5', 'email'))).toBe('RATE_LIMITED');
    expect(await errorCode(svc.requestOtp(STRANGER, '41.5.5.5', 'email'))).toBe('RATE_LIMITED');
    expect(await value(metrics, 'rf_otp_request_refusals_total', { reason: 'ip_1h' })).toBe(2);
  });

  it('limite par numero (fenetre et 24 h) : partagee entre SMS et e-mail', async () => {
    process.env.OTP_MAX_PER_WINDOW = '2';
    reloadConfig();
    const { svc } = build({ accounts: [WITH_EMAIL] });
    await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1');
    await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
    expect(await errorCode(svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email'))).toBe('RATE_LIMITED');
    expect(await errorCode(svc.requestOtp(STRANGER, '41.0.0.1', 'email'))).toBe('ok');
    expect(await errorCode(svc.requestOtp(STRANGER, '41.0.0.1', 'email'))).toBe('ok');
    expect(await errorCode(svc.requestOtp(STRANGER, '41.0.0.1', 'email'))).toBe('RATE_LIMITED');
  });

  it('limite par adresse (OTP_EMAIL_PER_1H) : au-dela, leurre et meme reponse (pas de 429 qui trahirait l adresse), motif email_1h', async () => {
    process.env.OTP_MAX_PER_WINDOW = '100';
    process.env.OTP_MAX_REQUESTS_PER_DAY = '100';
    process.env.OTP_EMAIL_PER_1H = '2';
    reloadConfig();
    const { svc, sent, flush, metrics, kv } = build({ accounts: [WITH_EMAIL] });
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email'));
    await flush();
    for (const a of answers) expect(a).toEqual({ sent: true, retry_after_s: 60 });
    expect(sent).toHaveLength(2);
    expect(await value(metrics, 'rf_otp_request_refusals_total', { reason: 'email_1h' })).toBe(2);
    // Cles par empreinte de l'adresse, jamais l'adresse.
    const keys = (kv as unknown as { mem?: Map<string, unknown> }).mem;
    if (keys) for (const k of keys.keys()) expect(k).not.toContain('@');
  });

  it('limite par adresse sur 24 h (OTP_EMAIL_PER_24H) : motif email_24h, un seul avertissement, adresse masquee', async () => {
    process.env.OTP_MAX_PER_WINDOW = '100';
    process.env.OTP_MAX_REQUESTS_PER_DAY = '100';
    process.env.OTP_EMAIL_PER_1H = '2';
    process.env.OTP_EMAIL_PER_24H = '3';
    reloadConfig();
    const { svc, sent, flush, metrics } = build({ accounts: [WITH_EMAIL] });
    const t0 = Date.now();
    const clock = jest.spyOn(Date, 'now');
    try {
      clock.mockReturnValue(t0);
      for (let i = 0; i < 2; i++) await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
      // Une heure plus tard : la fenetre horaire repart, le compteur de 24 h continue (3e admis, 4e refuse) ; puis encore une heure (5e refuse).
      clock.mockReturnValue(t0 + 61 * 60_000);
      for (let i = 0; i < 2; i++) await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
      clock.mockReturnValue(t0 + 122 * 60_000);
      await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
    } finally {
      clock.mockRestore();
    }
    await flush();
    expect(sent).toHaveLength(3);
    expect(await value(metrics, 'rf_otp_request_refusals_total', { reason: 'email_24h' })).toBe(2);
    expect(await value(metrics, 'rf_otp_request_refusals_total', { reason: 'email_1h' })).toBe(0);
    const warns = lines().filter((l) => l.includes('plafond de 24 h'));
    expect(warns).toEqual(['OTP par e-mail : plafond de 24 h atteint pour s***@m***.cm (codes leurres jusqu\'a la fin de la fenetre)']);
    expect(lines().join('\n')).not.toContain(WITH_EMAIL.email);
  });

  it('meme travail dans tous les cas : autant d acces au compteur, un tirage de code ; cles poivrees, jamais l adresse ni son simple hachage', async () => {
    const kv = new KvService();
    const hits = jest.spyOn(kv, 'hit');
    const { svc } = build({ accounts: [WITH_EMAIL, NO_EMAIL, { phone: '+237690000105', email: 'x@exemple.cm', account_status: 'suspendu' }], kv });
    const crypto = await import('crypto');
    const counts: number[] = [];
    for (const phone of [WITH_EMAIL.phone, NO_EMAIL.phone, '+237690000105', STRANGER]) {
      hits.mockClear();
      await svc.requestOtp(phone, '41.0.0.1', 'email');
      counts.push(hits.mock.calls.length);
    }
    expect(new Set(counts).size).toBe(1);
    const keys = hits.mock.calls.map((c) => String(c[0]));
    expect(keys.filter((k) => k.startsWith('otp:mail'))).toHaveLength(2);
    const plain = crypto.createHash('sha256').update(WITH_EMAIL.email).digest('hex').slice(0, 32);
    hits.mockClear();
    await svc.requestOtp(WITH_EMAIL.phone, '41.0.0.1', 'email');
    for (const k of hits.mock.calls.map((c) => String(c[0]))) {
      expect(k).not.toContain('@');
      expect(k).not.toContain(plain);
    }
  });

  it('series initialisees a 0 : codes par canal et motifs e-mail', async () => {
    const { metrics } = build();
    const text = await metrics.registry.metrics();
    for (const c of ['sms', 'email']) for (const o of ['sent', 'decoy']) expect(text).toContain(`rf_otp_codes_total{channel="${c}",outcome="${o}"} 0`);
    for (const r of ['email_1h', 'email_24h']) expect(text).toContain(`rf_otp_request_refusals_total{reason="${r}"} 0`);
  });

  it('configuration : OTP_EMAIL_PER_1H/24H bornes, l heure ne depasse pas le jour, EMAIL_FROM et EMAIL_PROVIDER verifies', () => {
    expect(config().otpEmailPerHour).toBe(5);
    expect(config().otpEmailPerDay).toBe(6);
    const bad = (k: string, v: string, msg: RegExp) => {
      const before = process.env[k];
      process.env[k] = v;
      try {
        expect(() => reloadConfig()).toThrow(msg);
      } finally {
        if (before === undefined) delete process.env[k];
        else process.env[k] = before;
        reloadConfig();
      }
    };
    bad('OTP_EMAIL_PER_1H', '0', /OTP_EMAIL_PER_1H invalide/);
    bad('OTP_EMAIL_PER_24H', 'dix', /OTP_EMAIL_PER_24H invalide/);
    bad('OTP_EMAIL_PER_1H', '7', /OTP_EMAIL_PER_1H ne peut pas depasser OTP_EMAIL_PER_24H/);
    bad('EMAIL_FROM', 'RecallFarm <no-reply@recallfarm.com>', /EMAIL_FROM invalide/);
    bad('EMAIL_PROVIDER', 'smtp', /emailProvider invalide/);
  });
});
