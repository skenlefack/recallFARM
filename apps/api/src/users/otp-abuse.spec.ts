/** SEC-01 C01 (BE-07) : limites par IP / prefixe et budget des numeros sans compte, avec le vrai service d'authentification (KV memoire). */
import { Logger } from '@nestjs/common';
import { KvService } from '../common/kv.service';
import { OtpCode, User } from '../database/entities';
import { config, reloadConfig } from '../config';
import { MetricsService } from '../metrics/metrics.service';
import { AuthService } from './auth.service';
import { checkOtpIp, OtpAbuseLimits, takeNewNumberBudget } from './otp-abuse';

const LIMITS: OtpAbuseLimits = { ipPerHour: 2, ipPerDay: 3, prefixPerHour: 4, prefixPerDay: 5, newNumberDailyCap: 2 };
const ENV = ['OTP_NEW_NUMBER_SMS_DAILY_CAP', 'OTP_REQ_PER_IP_1H', 'OTP_REQ_PER_IP_24H', 'OTP_REQ_PER_PREFIX_1H', 'OTP_REQ_PER_PREFIX_24H', 'OTP_MAX_PER_WINDOW', 'OTP_MAX_REQUESTS_PER_DAY'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

describe('checkOtpIp / takeNewNumberBudget (fonctions sur le KV)', () => {
  it('adresse illisible ou absente : non limitee', async () => {
    const kv = new KvService();
    expect(await checkOtpIp(kv, undefined, LIMITS)).toEqual({ allowed: true });
    expect(await checkOtpIp(kv, 'pas-une-ip', LIMITS)).toEqual({ allowed: true });
  });

  it('plafond horaire par adresse : refus a la 3e, avec retry', async () => {
    const kv = new KvService();
    expect((await checkOtpIp(kv, '41.202.1.9', LIMITS)).allowed).toBe(true);
    expect((await checkOtpIp(kv, '41.202.1.9', LIMITS)).allowed).toBe(true);
    const v = await checkOtpIp(kv, '41.202.1.9', LIMITS);
    expect(v).toMatchObject({ allowed: false, reason: 'ip_1h' });
    expect(v.retryAfterS).toBeGreaterThan(3500);
  });

  it('plafond du prefixe /24 : des adresses differentes du meme /24 le partagent', async () => {
    const kv = new KvService();
    for (let i = 1; i <= 4; i++) expect((await checkOtpIp(kv, `41.202.7.${i}`, LIMITS)).allowed).toBe(true);
    expect(await checkOtpIp(kv, '41.202.7.99', LIMITS)).toMatchObject({ allowed: false, reason: 'prefix_1h' });
    expect((await checkOtpIp(kv, '41.202.8.1', LIMITS)).allowed).toBe(true); // autre /24
  });

  it('IPv6 : le /64 est l adresse, le /48 le prefixe ; IPv4 mappee comptee comme IPv4', async () => {
    const kv = new KvService();
    const v6: OtpAbuseLimits = { ...LIMITS, prefixPerHour: 5 }; // le prefixe compte aussi les demandes refusees par l'adresse
    await checkOtpIp(kv, '2001:db8:1:1::1', v6);
    await checkOtpIp(kv, '2001:db8:1:1::2', v6); // meme /64
    expect(await checkOtpIp(kv, '2001:db8:1:1::3', v6)).toMatchObject({ allowed: false, reason: 'ip_1h' });
    expect((await checkOtpIp(kv, '2001:db8:1:2::1', v6)).allowed).toBe(true); // autre /64, meme /48
    expect((await checkOtpIp(kv, '2001:db8:1:3::1', v6)).allowed).toBe(true);
    expect(await checkOtpIp(kv, '2001:db8:1:4::1', v6)).toMatchObject({ allowed: false, reason: 'prefix_1h' });
    expect((await checkOtpIp(kv, '::ffff:41.202.9.1', LIMITS)).allowed).toBe(true);
    expect((await checkOtpIp(kv, '::ffff:41.202.9.1', LIMITS)).allowed).toBe(true);
    expect((await checkOtpIp(kv, '::ffff:41.202.9.1', LIMITS)).allowed).toBe(false); // meme cle que 41.202.9.1
  });

  it('plafond journalier par adresse (ip_24h) puis par prefixe (prefix_24h)', async () => {
    const kv = new KvService();
    const wide: OtpAbuseLimits = { ...LIMITS, ipPerHour: 100, prefixPerHour: 100, ipPerDay: 1, prefixPerDay: 3 };
    expect((await checkOtpIp(kv, '41.1.1.1', wide)).allowed).toBe(true);
    expect(await checkOtpIp(kv, '41.1.1.1', wide)).toMatchObject({ allowed: false, reason: 'ip_24h' });
    expect(await checkOtpIp(kv, '41.1.1.2', wide)).toMatchObject({ allowed: true });
    expect(await checkOtpIp(kv, '41.1.1.3', wide)).toMatchObject({ allowed: false, reason: 'prefix_24h' });
  });

  it('budget : autorise jusqu au plafond puis refuse, le compte monte toujours', async () => {
    const kv = new KvService();
    expect(await takeNewNumberBudget(kv, LIMITS)).toEqual({ allowed: true, used: 1 });
    expect(await takeNewNumberBudget(kv, LIMITS)).toEqual({ allowed: true, used: 2 });
    expect(await takeNewNumberBudget(kv, LIMITS)).toEqual({ allowed: false, used: 3 });
  });
});

function build(opts: { existing?: Set<string>; kv?: KvService } = {}) {
  const saves: Array<{ phone?: string }> = [];
  const sent: string[] = [];
  const otpRepo = { save: async (o: { phone?: string }) => (saves.push(o), o) };
  const userRepo = { findOne: async ({ where }: { where: { phone: string } }) => (opts.existing?.has(where.phone) ? { id: 'u', phone: where.phone, country: 'CM', locale: 'fr' } : null) };
  const ds = { getRepository: (e: unknown) => (e === OtpCode ? otpRepo : e === User ? userRepo : {}) };
  const params = { countryOfPhone: async () => 'CM', resolveBase: async () => ({}), template: () => null };
  const messaging = { send: async (m: { phone: string }) => void sent.push(m.phone) };
  const metrics = new MetricsService({} as never);
  const svc = new AuthService(ds as never, opts.kv ?? new KvService(), {} as never, messaging as never, params as never, {} as never, metrics);
  const flush = () => new Promise((r) => setImmediate(r)).then(() => new Promise((r) => setImmediate(r)));
  return { svc, metrics, sent, saves, flush };
}
function buildWithKv() {
  const kv = new KvService();
  return { ...build({ kv }), kv };
}
const counter = async (m: MetricsService, name: string, reason?: string): Promise<number> => {
  const metric = await m.registry.getSingleMetric(name)?.get();
  return (metric?.values ?? []).filter((v) => !reason || v.labels.reason === reason).reduce((a, v) => a + v.value, 0);
};

describe('AuthService.requestOtp : budget SIG-L20 et IP', () => {
  beforeEach(() => {
    for (const k of ENV) delete process.env[k];
    process.env.OTP_MAX_PER_WINDOW = '1000';
    process.env.OTP_MAX_REQUESTS_PER_DAY = '1000';
    reloadConfig();
  });
  afterAll(() => {
    for (const k of ENV) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    reloadConfig();
  });

  it('valeur par defaut : 600 par jour (tableau SIG-L20), exposee par la jauge de plafond', async () => {
    const { metrics } = build();
    expect(await counter(metrics, 'rf_otp_new_number_budget_cap')).toBe(600);
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '7';
    reloadConfig();
    expect(await counter(metrics, 'rf_otp_new_number_budget_cap')).toBe(7);
  });

  it('series initialisees a 0 au demarrage', async () => {
    const { metrics } = build();
    const text = await metrics.registry.metrics();
    for (const r of ['ip_1h', 'ip_24h', 'prefix_1h', 'prefix_24h', 'new_number_budget']) expect(text).toContain(`rf_otp_request_refusals_total{reason="${r}"} 0`);
    expect(text).toContain('rf_otp_new_number_sms_total 0');
  });

  it('budget atteint : meme reponse, aucun SMS, code leurre stocke, motif compte', async () => {
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '2';
    process.env.OTP_REQ_PER_IP_1H = '100';
    reloadConfig();
    const { svc, metrics, sent, saves, flush } = build();
    const answers = [];
    for (let i = 0; i < 4; i++) answers.push(await svc.requestOtp(`+23769000000${i}`, '41.0.0.1'));
    await flush();
    expect(sent).toHaveLength(2);
    expect(saves).toHaveLength(4); // une ligne de code dans tous les cas
    expect(answers.every((a) => a.sent === true && a.retry_after_s === 60)).toBe(true);
    // Seul l'echo de developpement (OTP_DEV_ECHO, jamais en production) distingue le code reel du leurre.
    expect(answers.map((a) => 'dev_code' in a)).toEqual([true, true, false, false]);
    expect(await counter(metrics, 'rf_otp_new_number_sms_total')).toBe(2);
    expect(await counter(metrics, 'rf_otp_request_refusals_total', 'new_number_budget')).toBe(2);
  });

  it('un compte existant n est jamais touche par le budget des numeros sans compte', async () => {
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '1';
    process.env.OTP_REQ_PER_IP_1H = '100';
    reloadConfig();
    const { svc, metrics, sent, flush } = build({ existing: new Set(['+237690000010', '+237690000011']) });
    await svc.requestOtp('+237690000001', '41.0.0.1'); // consomme le budget
    await svc.requestOtp('+237690000002', '41.0.0.1'); // refuse (leurre)
    await svc.requestOtp('+237690000010', '41.0.0.1');
    await svc.requestOtp('+237690000011', '41.0.0.1');
    await flush();
    expect(sent).toEqual(['+237690000001', '+237690000010', '+237690000011']);
    expect(await counter(metrics, 'rf_otp_new_number_sms_total')).toBe(1);
  });

  it('plafond par IP : 429 identique que le numero ait un compte ou non, motif compte', async () => {
    process.env.OTP_REQ_PER_IP_1H = '2';
    reloadConfig();
    const { svc, metrics } = build({ existing: new Set(['+237690000020']) });
    await svc.requestOtp('+237690000020', '41.5.5.5');
    await svc.requestOtp('+237690000021', '41.5.5.5');
    const code = (p: string) =>
      svc.requestOtp(p, '41.5.5.5').then(
        () => 'ok',
        (e: { response?: { error?: { code?: string } } }) => e.response?.error?.code,
      );
    expect(await code('+237690000020')).toBe('RATE_LIMITED');
    expect(await code('+237690000022')).toBe('RATE_LIMITED');
    expect(await counter(metrics, 'rf_otp_request_refusals_total', 'ip_1h')).toBe(2);
  });

  it('depuis une IP bloquee, les compteurs par numero ne bougent pas (pas de verrouillage d un eleveur)', async () => {
    process.env.OTP_REQ_PER_IP_1H = '1';
    reloadConfig();
    const { svc, kv } = buildWithKv();
    await svc.requestOtp('+237690000030', '41.7.7.7');
    for (let i = 0; i < 5; i++) await svc.requestOtp('+237690000031', '41.7.7.7').catch(() => undefined);
    expect(await kv.get('otp:req:+237690000031')).toBeNull();
    expect(await kv.get('otp:reqday:+237690000031')).toBeNull();
    expect(await kv.get('otp:req:+237690000030')).toBe('1');
  });

  it('un refus par prefixe n incremente aucun compteur d adresse', async () => {
    const kv = new KvService();
    const lim: OtpAbuseLimits = { ...LIMITS, prefixPerHour: 1, ipPerHour: 100 };
    await checkOtpIp(kv, '41.9.9.1', lim);
    expect(await checkOtpIp(kv, '41.9.9.2', lim)).toMatchObject({ allowed: false, reason: 'prefix_1h', count: 2, limit: 1 });
    expect(await kv.get('otp:ip:1h:41.9.9.2')).toBeNull();
    expect(await kv.get('otp:ip:24h:41.9.9.2')).toBeNull();
  });

  it('le refus n est journalise qu au premier depassement', async () => {
    process.env.OTP_REQ_PER_IP_1H = '1';
    reloadConfig();
    const { svc } = buildWithKv();
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      await svc.requestOtp('+237690000040', '41.8.8.8');
      for (let i = 0; i < 4; i++) await svc.requestOtp('+237690000041', '41.8.8.8').catch(() => undefined);
      expect(warn.mock.calls.filter((c) => String(c[0]).includes('OTP refuse'))).toHaveLength(1);
    } finally {
      warn.mockRestore();
    }
  });

  it('valeurs par defaut de loadConfig : 10 / 30 / 60 / 300 et 600 (tableau SIG-L08 a L11, L20)', () => {
    const c = config();
    expect([c.otpReqPerIpHour, c.otpReqPerIpDay, c.otpReqPerPrefixHour, c.otpReqPerPrefixDay, c.otpNewNumberSmsDailyCap]).toEqual([10, 30, 60, 300, 600]);
  });

  it('un plafond de budget a 0 est refuse au demarrage', () => {
    process.env.OTP_NEW_NUMBER_SMS_DAILY_CAP = '0';
    expect(() => reloadConfig()).toThrow(/OTP_NEW_NUMBER_SMS_DAILY_CAP/);
  });
});
