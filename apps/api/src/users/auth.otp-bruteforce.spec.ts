/** Force brute OTP repartie (revue securite m-a) : echecs comptes par numero d'un code a l'autre, verrouillage progressif, plafonds 24 h et par IP. */
import { createHash } from 'crypto';
import { AuthService } from './auth.service';
import { KvService } from '../common/kv.service';
import { OtpCode, User } from '../database/entities';
import { MetricsService } from '../metrics/metrics.service';
import { reloadConfig } from '../config';

const PHONE = '+237690777001';
const KEYS = ['OTP_LOCK_AFTER_FAILS', 'OTP_LOCK_MINUTES', 'OTP_MAX_REQUESTS_PER_DAY', 'OTP_MAX_VERIFY_PER_DAY', 'OTP_IP_MAX_FAILS', 'OTP_MAX_PER_WINDOW'];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));

function build() {
  const otps: Array<Partial<OtpCode> & { id: string }> = [];
  const hash = (phone: string, code: string) => createHash('sha256').update(`${reloadConfig().jwtAccessSecret}:${phone}:${code}`).digest('hex');
  const otpRepo = {
    findOne: async ({ where }: { where: { phone: string } }) => [...otps].reverse().find((o) => o.phone === where.phone && !o.consumed_at) ?? null,
    save: async (o: Partial<OtpCode>) => {
      if (!o.id) otps.push({ ...o, id: String(otps.length), attempts: 0 });
      return o;
    },
  };
  const userRepo = { findOne: async () => null, create: (u: Partial<User>) => ({ ...u }), save: async (u: Partial<User>) => ({ ...u, id: 'u1' }) };
  const repoOf = (e: unknown) => (e === OtpCode ? otpRepo : userRepo);
  const ds = { getRepository: repoOf, transaction: async (fn: (em: unknown) => Promise<unknown>) => fn({ getRepository: repoOf }) };
  const params = { countryOfPhone: async () => 'CM', resolveBase: async () => ({}), template: () => null };
  const messaging = { send: async () => undefined };
  const tokens = { signAccess: async () => 'a', signRefresh: async () => ({ token: 'r', jti: 'j', expiresAt: new Date() }), accessTtlS: () => 900 };
  const users = { me: async () => ({ id: 'u1' }) };
  const kv = new KvService();
  const svc = new AuthService(ds as never, kv, tokens as never, messaging as never, params as never, users as never, new MetricsService({} as never));
  return { svc, kv, otps, hash };
}

type Coded = { response?: { error?: { code?: string } } };
const errorCode = (e: unknown) => (e as Coded).response?.error?.code ?? String(e);

describe('OTP : force brute repartie', () => {
  beforeEach(() => {
    for (const k of KEYS) delete process.env[k];
    reloadConfig();
  });
  afterAll(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    reloadConfig();
  });

  const wrong = (svc: AuthService, phone = PHONE, ip = '10.0.0.1') =>
    svc.verifyOtp(phone, '000000', undefined, ip).then(
      () => 'ok',
      (e) => errorCode(e),
    );

  it('le compteur d echecs persiste d un code a l autre : 5 echecs verrouillent meme apres un NOUVEAU code', async () => {
    const { svc } = build();
    for (let code = 0; code < 2; code++) {
      await svc.requestOtp(PHONE); // un nouveau code : le compteur PAR CODE repart a zero
      for (let i = 0; i < (code === 0 ? 3 : 2); i++) expect(await wrong(svc)).toBe('UNAUTHENTICATED');
    }
    // 3 + 2 = 5 echecs cumules sur DEUX codes : verrou pose
    await svc.requestOtp(PHONE);
    expect(await wrong(svc)).toBe('RATE_LIMITED');
  });

  it('verrouillage progressif 15 min -> 1 h -> 24 h et journal des verrouillages', async () => {
    jest.useFakeTimers({ now: new Date('2026-12-01T08:00:00Z') });
    try {
      process.env.OTP_LOCK_AFTER_FAILS = '2';
      process.env.OTP_MAX_PER_WINDOW = '100';
      reloadConfig();
      const { svc } = build();
      const logger = (svc as unknown as { logger: { warn: (m: string) => void } }).logger;
      const warn = jest.spyOn(logger, 'warn').mockImplementation(() => undefined);
      const lock = async (minutes: number) => {
        await svc.requestOtp(PHONE);
        expect(await wrong(svc)).toBe('UNAUTHENTICATED');
        expect(await wrong(svc)).toBe('UNAUTHENTICATED'); // 2e echec : verrou
        expect(await wrong(svc)).toBe('RATE_LIMITED');
        jest.setSystemTime(Date.now() + minutes * 60_000 - 1000);
        expect(await wrong(svc)).toBe('RATE_LIMITED'); // encore verrouille 1 s avant la fin
        jest.setSystemTime(Date.now() + 2000);
      };
      await lock(15);
      await lock(60);
      await lock(1440);
      const logs = warn.mock.calls.map((c) => String(c[0])).filter((m) => m.startsWith('OTP verrouille'));
      expect(logs).toHaveLength(3);
      expect(logs[0]).toContain('palier 1 pour 15 min');
      expect(logs[1]).toContain('palier 2 pour 60 min');
      expect(logs[2]).toContain('palier 3 pour 1440 min');
      expect(logs.join('')).not.toContain(PHONE); // numero masque dans le journal
    } finally {
      jest.useRealTimers();
    }
  });

  it('un succes remet les echecs et le palier a zero', async () => {
    const { svc, otps, hash } = build();
    await svc.requestOtp(PHONE);
    for (let i = 0; i < 3; i++) await wrong(svc);
    otps[otps.length - 1].code_hash = hash(PHONE, '123456');
    await expect(svc.verifyOtp(PHONE, '123456', undefined, '10.0.0.1')).resolves.toMatchObject({ access_token: 'a' });
    // 4 nouveaux echecs : toujours pas de verrou (compteur remis a zero par le succes)
    await svc.requestOtp(PHONE);
    for (let i = 0; i < 4; i++) expect(await wrong(svc)).toBe('UNAUTHENTICATED');
  });

  it('pas d oracle d existence : un numero sans code ni compte se verrouille exactement comme les autres', async () => {
    const { svc } = build();
    const statuses: string[] = [];
    for (let i = 0; i < 6; i++) statuses.push(await wrong(svc, '+237690777002')); // aucune demande de code
    expect(statuses).toEqual(['UNAUTHENTICATED', 'UNAUTHENTICATED', 'UNAUTHENTICATED', 'UNAUTHENTICATED', 'UNAUTHENTICATED', 'RATE_LIMITED']);
  });

  it('limite par IP : trop d echecs depuis une IP bloquent aussi les autres numeros', async () => {
    process.env.OTP_IP_MAX_FAILS = '4';
    process.env.OTP_LOCK_AFTER_FAILS = '100';
    reloadConfig();
    const { svc } = build();
    for (let i = 0; i < 4; i++) expect(await wrong(svc, `+23769077710${i}`, '203.0.113.9')).toBe('UNAUTHENTICATED');
    expect(await wrong(svc, '+237690777199', '203.0.113.9')).toBe('RATE_LIMITED');
    expect(await wrong(svc, '+237690777199', '203.0.113.10')).toBe('UNAUTHENTICATED'); // une autre IP n est pas touchee
  });

  it('plafonds sur 24 h par numero : demandes de code et verifications', async () => {
    process.env.OTP_MAX_REQUESTS_PER_DAY = '4';
    process.env.OTP_MAX_PER_WINDOW = '100';
    process.env.OTP_MAX_VERIFY_PER_DAY = '3';
    process.env.OTP_LOCK_AFTER_FAILS = '100';
    reloadConfig();
    const { svc } = build();
    for (let i = 0; i < 4; i++) await svc.requestOtp(PHONE);
    await expect(svc.requestOtp(PHONE)).rejects.toMatchObject({ response: { error: { code: 'RATE_LIMITED' } } });
    for (let i = 0; i < 3; i++) expect(await wrong(svc)).toBe('UNAUTHENTICATED');
    expect(await wrong(svc)).toBe('RATE_LIMITED');
  });

  it('OTP_LOCK_MINUTES invalide : erreur de demarrage', () => {
    process.env.OTP_LOCK_MINUTES = '15,abc';
    expect(() => reloadConfig()).toThrow(/OTP_LOCK_MINUTES invalide/);
  });
});
