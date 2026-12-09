import type { DataSource } from 'typeorm';
import type { KvService } from '../common/kv.service';
import { MetricsService } from '../metrics/metrics.service';
import type { MessagingService } from '../notifications/messaging.service';
import type { ParamsService } from '../params/params.service';
import { AuthPasswordService, PASSWORD_CHANGED_SMS, PASSWORD_CHANGED_SMS_CAP, RESET_LINK_SQL, resetLinkAllowed } from './auth-password.service';

/**
 * BE-MDP-04bis (auth-mot-de-passe 0.4.0, C24) : regle du lien de reinitialisation par e-mail et SMS « mot de passe change » d'un compte hors_site.
 */
describe('resetLinkAllowed (forgot, et relu par reset pour un lien e-mail)', () => {
  const cutover = new Date('2026-06-01T00:00:00Z');
  const before = new Date('2026-01-01T00:00:00Z');
  const after = new Date('2026-07-01T00:00:00Z');
  const at = new Date('2026-12-01T00:00:00Z');

  it.each([
    ['adresse verifiee (compte du site ou non)', { email_verified_at: at, phone_verified_at: null, created_at: after }, cutover, true],
    ['adresse verifiee, sans bascule', { email_verified_at: at, phone_verified_at: null, created_at: before }, null, true],
    ['avant la bascule, numero prouve, adresse non verifiee', { email_verified_at: null, phone_verified_at: at, created_at: before }, cutover, true],
    ['avant la bascule, AUCUNE preuve (C24)', { email_verified_at: null, phone_verified_at: null, created_at: before }, cutover, false],
    ['apres la bascule, numero prouve, adresse non verifiee', { email_verified_at: null, phone_verified_at: at, created_at: after }, cutover, false],
    ['bascule absente : aucun compte « d avant »', { email_verified_at: null, phone_verified_at: at, created_at: before }, null, false],
  ] as const)('%s -> %p', (_label, u, c, expected) => {
    expect(resetLinkAllowed(u, c)).toBe(expected);
  });

  it('SQL : meme regle, bascule en parametre, numero prouve exige', () => {
    expect(RESET_LINK_SQL('$3')).toBe(
      '(u.email_verified_at IS NOT NULL OR ($3::timestamptz IS NOT NULL AND u.phone_verified_at IS NOT NULL AND u.created_at < $3::timestamptz))',
    );
  });
});

describe('smsPasswordChanged (x-sms.auth_password_changed)', () => {
  const user = { id: '2b7b6f0e-5d7a-4f43-8f0c-6b8f3c1d2e10', phone: '+237690000123', locale: 'fr', country: 'CM' };
  const build = (template: string | undefined, send: jest.Mock = jest.fn().mockResolvedValue({})) => {
    const metrics = new MetricsService({} as DataSource);
    // Fixed-window counter per key, like KvService.hit (the window itself is KvService's, tested there).
    const counts = new Map<string, number>();
    const kv = { hit: jest.fn(async (key: string) => ({ count: counts.set(key, (counts.get(key) ?? 0) + 1).get(key) as number, ttlMs: 1000 })) };
    const params = { resolveBase: jest.fn().mockResolvedValue({ objects: {} }), template: jest.fn().mockReturnValue(template) };
    const svc = new AuthPasswordService(
      {} as never, {} as never, {} as never, {} as never,
      { send } as unknown as MessagingService, {} as never, params as unknown as ParamsService, metrics, kv as unknown as KvService,
    );
    const failures = async () => (await metrics.registry.getSingleMetricAsString('rf_auth_notice_failures_total')).match(/template="auth_password_changed"} (\d+)/)?.[1];
    const capped = async () => (await metrics.registry.getSingleMetricAsString('rf_auth_notice_capped_total')).match(/template="auth_password_changed"} (\d+)/)?.[1];
    return { svc, params, send, failures, capped, kv };
  };

  it('gabarit present : un SMS au numero du compte, template_code auth_password_changed, user_id, gabarit lu au pays et a la langue du compte', async () => {
    const { svc, params, send, failures } = build('RecallFarm: le mot de passe de votre compte vient de changer.');
    await svc.smsPasswordChanged(user);
    expect(params.resolveBase).toHaveBeenCalledWith('CM');
    expect(params.template).toHaveBeenCalledWith({ objects: {} }, PASSWORD_CHANGED_SMS, 'sms', 'fr');
    expect(send).toHaveBeenCalledWith({
      channel: 'sms', phone: user.phone, text: 'RecallFarm: le mot de passe de votre compte vient de changer.', template_code: 'auth_password_changed', lang: 'fr', user_id: user.id,
    });
    expect(await failures()).toBe('0');
  });

  it('gabarit absent : aucun SMS, aucune exception, compteur incremente, journal sans numero', async () => {
    const { svc, send, failures } = build(undefined);
    const log = jest.spyOn((svc as unknown as { logger: { error: (m: string) => void } }).logger, 'error').mockImplementation(() => undefined);
    await expect(svc.smsPasswordChanged(user)).resolves.toBeUndefined();
    expect(send).not.toHaveBeenCalled();
    expect(await failures()).toBe('1');
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0][0]).not.toContain(user.phone);
  });

  it('M-4 : plafond de 3 SMS par compte et par 24 h ; au-dela aucun SMS, compteur, sans exception ; un autre compte n est pas touche', async () => {
    const { svc, send, capped, kv } = build('RecallFarm: le mot de passe de votre compte vient de changer.');
    jest.spyOn((svc as unknown as { logger: { warn: (m: string) => void } }).logger, 'warn').mockImplementation(() => undefined);
    expect(PASSWORD_CHANGED_SMS_CAP).toEqual({ max: 3, windowMs: 86_400_000 });
    for (let i = 0; i < 5; i++) await expect(svc.smsPasswordChanged(user)).resolves.toBeUndefined();
    expect(send).toHaveBeenCalledTimes(3);
    expect(await capped()).toBe('2');
    expect(kv.hit).toHaveBeenCalledWith(`auth:pwchanged-sms:${user.id}`, 86_400_000);
    await svc.smsPasswordChanged({ ...user, id: 'autre-compte' });
    expect(send).toHaveBeenCalledTimes(4);
  });

  it('envoi en echec : aucune exception remontee, compteur incremente, journal sans numero', async () => {
    const { svc, failures } = build('x', jest.fn().mockRejectedValue(new Error('connecteur indisponible')));
    const log = jest.spyOn((svc as unknown as { logger: { error: (m: string) => void } }).logger, 'error').mockImplementation(() => undefined);
    await expect(svc.smsPasswordChanged(user)).resolves.toBeUndefined();
    expect(await failures()).toBe('1');
    expect(log.mock.calls[0][0]).not.toContain(user.phone);
  });
});
