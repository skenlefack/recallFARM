import { AppError } from '../common/errors';
import * as configModule from '../config';
import { ParamsService } from '../params/params.service';
import { RegisterDto } from './signup.dto';
import { maskPhoneForPreview, registrationBodyHash, SignupService, uniqueViolationRule } from './signup.service';

const consents = { cgu_confidentialite: { granted: true, text_version: 'cgu-2026-10' } };
const dto = (over: Record<string, unknown> = {}): RegisterDto =>
  ({ id: '0b6f1c3e-2d4a-4b8e-9c1d-5e7f8a9b0c1d', phone: '+237690000001', email: 'Awa@Exemple-Ferme.cm', password: 'ferme-du-lac-2026', consents, ...over }) as unknown as RegisterDto;

const block = { calling_code: '237', national_numbers: [{ prefixes: ['6'], length: 9 }], national_example: '6 90 00 00 01' };
const params = {
  countryOfPhone: async (p: string) => (p.startsWith('+237') ? 'CM' : null),
  countryPhone: async () => block,
} as unknown as ParamsService;
// parse() ne touche ni la base, ni Redis, ni le courrier : les autres dependances ne servent pas ici.
const service = new SignupService(null as never, null as never, null as never, null as never, null as never, params, null as never);

const fields = async (over: Record<string, unknown>) => {
  try {
    await service.parse(dto(over));
  } catch (e) {
    return (e as AppError).getResponse() as { error: { fields?: Record<string, string>; details?: Record<string, unknown> } };
  }
  throw new Error('422 attendu');
};

/** BE-MDP-07 : controles d'entree d'une inscription, faits AVANT tout compteur (pur, sans base). */
describe('SignupService.parse', () => {
  it('normalise : numero E.164, adresse en minuscules, cle de boite (+etiquette retiree), tranche de numeros', async () => {
    const r = await service.parse(dto({ email: ' Awa.Mballa+ferme@Exemple-Ferme.cm ', full_name: '  Awa  ', locale: 'en' }));
    expect(r).toMatchObject({ phone: '+237690000001', phoneRange: '+237690000', email: 'awa.mballa+ferme@exemple-ferme.cm', emailKey: 'awa.mballa@exemple-ferme.cm', fullName: 'Awa', locale: 'en', country: 'CM' });
    expect(r.bodyHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it('langue absente : fr ; nom vide : null', async () => {
    expect(await service.parse(dto({ full_name: '   ' }))).toMatchObject({ locale: 'fr', fullName: null });
  });

  it('422 : adresse non conforme (ASCII strict, forme)', async () => {
    for (const email of ['sans-arobase', 'é@exemple.cm', 'a b@exemple.cm', 'a@b']) expect((await fields({ email })).error.fields?.email).toBeDefined();
  });

  it('422 : numero hors E.164, hors bloc phone du pack, ou d un pays non servi (SIGNUP-COUNTRY)', async () => {
    expect((await fields({ phone: '690000001' })).error.fields?.phone).toBeDefined();
    expect((await fields({ phone: '+237512345678' })).error.fields?.phone).toBeDefined();
    expect((await fields({ phone: '+33612345678' })).error.details).toEqual({ rule: 'SIGNUP-COUNTRY' });
  });

  it('422 AUTH-PASSWORD-POLICY : trop court, courant, egal au numero', async () => {
    expect((await fields({ password: 'court' })).error.details).toEqual({ rule: 'AUTH-PASSWORD-POLICY', reason: 'too_short' });
    expect((await fields({ password: 'password' })).error.details).toMatchObject({ reason: 'too_common' });
    expect((await fields({ password: '+237690000001' })).error.details).toMatchObject({ reason: 'contains_identifier' });
  });

  it('422 fields.consents : CGU refusees, version inconnue (y compris sur un choix facultatif)', async () => {
    expect((await fields({ consents: { cgu_confidentialite: { granted: false, text_version: 'cgu-2026-10' } } })).error.fields?.consents).toBeDefined();
    expect((await fields({ consents: { cgu_confidentialite: { granted: true, text_version: 'cgu-1999-01' } } })).error.fields?.consents).toBeDefined();
    expect((await fields({ consents: { ...consents, messages_sms: { granted: true, text_version: 'inconnue' } } })).error.fields?.consents).toBeDefined();
    expect((await fields({ consents: {} })).error.fields?.consents).toBeDefined();
  });

  it('422 fields.consents (revue A3) : une version d un AUTRE texte que celui de la case est refusee', async () => {
    // cgu_confidentialite porte la version des CGU ; les cases de messages et de surveillance celle de la politique de confidentialite.
    expect((await fields({ consents: { cgu_confidentialite: { granted: true, text_version: 'confidentialite-2026-10' } } })).error.fields?.consents).toMatch(/cgu_confidentialite/);
    expect((await fields({ consents: { ...consents, messages_sms: { granted: false, text_version: 'cgu-2026-10' } } })).error.fields?.consents).toMatch(/messages_sms/);
    expect((await fields({ consents: { ...consents, surveillance_agregats: { granted: true, text_version: 'cgu-2026-10' } } })).error.fields?.consents).toMatch(/surveillance_agregats/);
    const ok = await service.parse(dto({ consents: { ...consents, messages_sms: { granted: true, text_version: 'confidentialite-2026-10' }, messages_whatsapp: { granted: false, text_version: 'confidentialite-2026-10' } } }));
    expect(ok.consents).toMatchObject({ cgu_confidentialite: { text_version: 'cgu-2026-10' }, messages_sms: { granted: true, text_version: 'confidentialite-2026-10' } });
  });

  it('un pays sans bloc phone : seul E.164 est exige', async () => {
    const open = new SignupService(null as never, null as never, null as never, null as never, null as never, { ...params, countryPhone: async () => null } as unknown as ParamsService, null as never);
    expect((await open.parse(dto({ phone: '+237512345678' }))).country).toBe('CM');
  });
});

describe('registrationBodyHash (idempotence)', () => {
  const base = { id: 'x', phone: '+237690000001', email: 'a@b.cm', fullName: 'Awa', locale: 'fr' as const, consents };
  it('ne depend pas de l ordre des consentements ni du mot de passe, change avec tout autre champ', () => {
    const a = registrationBodyHash({ ...base, consents: { cgu_confidentialite: consents.cgu_confidentialite, messages_sms: { granted: false, text_version: 'v' } } });
    const b = registrationBodyHash({ ...base, consents: { messages_sms: { granted: false, text_version: 'v' }, cgu_confidentialite: consents.cgu_confidentialite } });
    expect(a).toBe(b);
    for (const other of [{ phone: '+237690000002' }, { email: 'c@b.cm' }, { fullName: 'Bi' }, { locale: 'en' as const }]) expect(registrationBodyHash({ ...base, ...other })).not.toBe(registrationBodyHash(base));
  });
});

describe('uniqueViolationRule (course de deux confirmations)', () => {
  it('reconnait l index des adresses et la contrainte du numero ; ignore tout autre erreur', () => {
    expect(uniqueViolationRule({ driverError: { code: '23505', constraint: 'users_email_lower_uq' } })).toBe('SIGNUP-EMAIL-TAKEN');
    expect(uniqueViolationRule({ code: '23505', constraint: 'users_email_key' })).toBe('SIGNUP-EMAIL-TAKEN');
    expect(uniqueViolationRule({ code: '23505', constraint: 'users_phone_key' })).toBe('SIGNUP-PHONE-TAKEN');
    expect(uniqueViolationRule({ driverError: { code: '23505', constraint: 'autre_uq' } })).toBeNull();
    expect(uniqueViolationRule({ driverError: { code: '23503', constraint: 'users_email_lower_uq' } })).toBeNull();
    expect(uniqueViolationRule(new Error('boom'))).toBeNull();
    expect(uniqueViolationRule(null)).toBeNull();
  });
});

describe('SignupService : production (f-6, E-3)', () => {
  afterEach(() => jest.restoreAllMocks());
  it('onModuleInit refuse le demarrage en production sans fournisseur d essai ; l accepte avec ou hors production', () => {
    const make = (trial?: unknown) => new SignupService(null as never, null as never, null as never, null as never, null as never, params, null as never, trial as never);
    jest.spyOn(configModule, 'config').mockReturnValue({ production: true } as never);
    expect(() => make().onModuleInit()).toThrow(/TRIAL_STARTER/);
    expect(() => make({ startTrial: jest.fn() }).onModuleInit()).not.toThrow();
    jest.spyOn(configModule, 'config').mockReturnValue({ production: false } as never);
    expect(() => make().onModuleInit()).not.toThrow();
  });

  it('isOpen suit la production, les textes et la bascule', () => {
    const svc = new SignupService(null as never, null as never, null as never, null as never, null as never, params, null as never);
    jest.spyOn(configModule, 'config').mockReturnValue({ production: false, signupCutoverAt: null } as never);
    expect(svc.isOpen()).toBe(true);
    jest.spyOn(configModule, 'config').mockReturnValue({ production: true, signupCutoverAt: new Date('2026-01-01T00:00:00Z') } as never);
    expect(svc.isOpen()).toBe(false); // textes de travail
  });

});

describe('maskPhoneForPreview (apercu du lien)', () => {
  const PATTERN = /^\+[0-9]{1,4} [• ]*•[• ]*[0-9]{2}$/;
  it('indicatif, un point par chiffre cache (groupes de 3), deux derniers chiffres ; aucun autre chiffre', () => {
    expect(maskPhoneForPreview('+237690000001', '237')).toBe('+237 ••• ••• •01');
    for (const [phone, cc] of [['+237690000001', '237'], ['+221771234567', '221'], ['+33612345678', '33'], ['+15551234567', '1']] as const) {
      const masked = maskPhoneForPreview(phone, cc);
      expect(masked).toMatch(PATTERN);
      expect(masked.replace(/\D/g, '')).toBe(`${cc}${phone.slice(-2)}`);
    }
  });
  it('sans indicatif connu : les 3 premiers chiffres ; indicatif qui ne prefixe pas le numero : meme repli', () => {
    expect(maskPhoneForPreview('+237690000001')).toMatch(PATTERN);
    expect(maskPhoneForPreview('+237690000001', '99')).toMatch(PATTERN);
  });
});

/** C1 et securite f-1 : la reservation d'un essai du mot de passe d'inscription (par lien et cumulee) est rendue quand le calcul est impossible. */
describe('SignupService.verifyEmail confirmer : reservation de l essai du mot de passe', () => {
  const make = (opts: { verify: () => Promise<{ ok: boolean }>; total?: boolean }) => {
    const sqls: string[] = [];
    const ds = {
      query: jest.fn(async (q: string) => {
        sqls.push(q);
        if (q.includes('FROM auth_link_tokens t JOIN signup_requests r')) return [{ id: 'req-1', phone: '+237690000001', country: 'CM', full_name: null, created_at: new Date(), password_hash: '$scrypt$x' }];
        if (q.includes('email_attempts = email_attempts + 1')) return [[{ email_attempts: 1 }], 1];
        return [[], 0];
      }),
      transaction: jest.fn(async (fn: (em: { query: (q: string) => Promise<unknown> }) => Promise<unknown>) => fn({ query: async (q: string) => { sqls.push(q); return []; } })),
    };
    const hasher = { verify: jest.fn(opts.verify) };
    const limits = { assertLinkAllowed: jest.fn(async () => undefined), registerInvalidLink: jest.fn(async () => undefined) };
    const signupLimits = { takeSignupPasswordAttempt: jest.fn(async () => opts.total ?? true), releaseSignupPasswordAttempt: jest.fn(async () => undefined) };
    const svc = new SignupService(ds as never, hasher as never, limits as never, signupLimits as never, null as never, params, null as never);
    return { svc, sqls, hasher, limits, signupLimits };
  };
  const confirm = (svc: SignupService) => svc.verifyEmail({ token: 'A'.repeat(43), action: 'confirmer', password: 'pas-le-bon' } as never, '198.51.100.1');

  it('C1 : le hacheur leve (429 AUTH-BUSY) : l erreur remonte, les deux reservations sont rendues, aucun echec compte', async () => {
    const busy = new AppError('RATE_LIMITED', 'occupe', { details: { rule: 'AUTH-BUSY', retry_after_s: 1 } });
    const t = make({ verify: async () => { throw busy; } });
    await expect(confirm(t.svc)).rejects.toBe(busy);
    expect(t.sqls.some((q) => q.includes('email_attempts = email_attempts - 1'))).toBe(true);
    expect(t.signupLimits.releaseSignupPasswordAttempt).toHaveBeenCalledWith('req-1');
    expect(t.limits.registerInvalidLink).not.toHaveBeenCalled();
  });

  it('C1 : toute autre erreur du hacheur : meme chose', async () => {
    const t = make({ verify: async () => { throw new Error('scrypt en panne'); } });
    await expect(confirm(t.svc)).rejects.toThrow('scrypt en panne');
    expect(t.signupLimits.releaseSignupPasswordAttempt).toHaveBeenCalledTimes(1);
  });

  it('mot de passe faux : 403 AUTH-SIGNUP-PASSWORD, 4 restants, reservations gardees', async () => {
    const t = make({ verify: async () => ({ ok: false }) });
    const e = await confirm(t.svc).catch((x: unknown) => x);
    expect((e as AppError).getResponse()).toMatchObject({ error: { code: 'FORBIDDEN', details: { rule: 'AUTH-SIGNUP-PASSWORD', attempts_left: 4 } } });
    expect(t.signupLimits.releaseSignupPasswordAttempt).not.toHaveBeenCalled();
    expect(t.sqls.some((q) => q.includes('email_attempts = email_attempts - 1'))).toBe(false);
  });

  it('f-1 : plafond cumule atteint : 403 attempts_left 0 sans aucun calcul, liens revoques et demande close', async () => {
    const t = make({ verify: async () => ({ ok: true }), total: false });
    const e = await confirm(t.svc).catch((x: unknown) => x);
    expect((e as AppError).getResponse()).toMatchObject({ error: { details: { rule: 'AUTH-SIGNUP-PASSWORD', attempts_left: 0 } } });
    expect(t.hasher.verify).not.toHaveBeenCalled();
    expect(t.sqls.some((q) => q.includes('UPDATE auth_link_tokens SET revoked_at'))).toBe(true);
    expect(t.sqls.some((q) => q.includes("step = 'expiree'"))).toBe(true);
  });
});

/** register() avec dependances simulees : ordre des controles (SEC-01, revue globale P1.4-v2) et journal des e-mails d'inscription (SIG-L28). */
describe('SignupService.register : journal des e-mails et ordre des controles', () => {
  afterEach(() => jest.restoreAllMocks());
  const PHONE = '+237690000001';
  const make = (opts: { holder?: boolean; replayRow?: boolean; sourceError?: Error } = {}) => {
    const calls: string[] = [];
    const ds = {
      query: jest.fn(async (q: string) => {
        calls.push('query');
        if (q.includes('FROM signup_requests WHERE id = $1')) return opts.replayRow ? [{ body_hash: registrationBodyHash({ id: dto().id, phone: PHONE, email: 'awa@exemple-ferme.cm', fullName: null, locale: 'fr', consents }), expired: false }] : [];
        if (q.includes('FROM users WHERE lower(email)')) return opts.holder ? [{ id: 'u-1' }] : [];
        return [];
      }),
      transaction: jest.fn(async (fn: (em: { query: (q: string) => Promise<unknown> }) => Promise<unknown>) => fn({ query: async (q: string) => (q.includes('RETURNING id') ? [{ id: dto().id }] : []) })),
    };
    const signupLimits = {
      assertSource: jest.fn(async () => {
        calls.push('assertSource');
        if (opts.sourceError) throw opts.sourceError;
      }),
      takeIdentifier: jest.fn(async () => true),
    };
    const limits = { takeEmailBudgetDetailed: jest.fn(async () => ({ ok: true, retryAfterS: 0 })) };
    const hasher = { hash: jest.fn(async () => '$scrypt$x') };
    const sent: Array<Record<string, unknown>> = [];
    const messaging = { send: jest.fn(async (m: Record<string, unknown>) => { sent.push(m); return {}; }) };
    jest.spyOn(configModule, 'config').mockReturnValue({ production: false, emailProvider: 'connector', publicAppUrl: 'http://localhost:5173', authDevEchoLinks: false, jwtAccessSecret: 'secret-de-test-unitaire' } as never);
    const svc = new SignupService(ds as never, hasher as never, limits as never, signupLimits as never, messaging as never, params, null as never);
    return { svc, calls, sent, signupLimits };
  };
  const flush = () => new Promise((r) => setImmediate(r));

  it.each([[false, 'auth_email_verify'], [true, 'auth_account_exists']] as const)(
    'SIG-L28 : l e-mail d inscription (adresse deja inscrite : %s) est journalise SANS le numero saisi (marqueur, aucun user_id)',
    async (holder, code) => {
      const t = make({ holder });
      await t.svc.register(dto(), '198.51.100.1');
      await flush();
      expect(t.sent).toHaveLength(1);
      expect(t.sent[0]).toMatchObject({ channel: 'email', template_code: code, phone: '-', user_id: null });
      expect(JSON.stringify(t.sent[0])).not.toContain('690000001');
    },
  );

  it('SEC-01 : les limites par source passent AVANT le rejeu (un rejeu ne contourne pas le 429)', async () => {
    const busy = new AppError('RATE_LIMITED', 'trop', { details: { rule: 'SIGNUP-SOURCE', retry_after_s: 60 } });
    const t = make({ replayRow: true, sourceError: busy });
    await expect(t.svc.register(dto(), '198.51.100.1')).rejects.toBe(busy);
    expect(t.calls[0]).toBe('assertSource');
    expect(t.calls).toEqual(['assertSource']);
  });

  it('rejeu (meme id, meme corps) apres les limites par source : 202 sans nouvel envoi', async () => {
    const t = make({ replayRow: true });
    await expect(t.svc.register(dto(), '198.51.100.1')).resolves.toMatchObject({ id: dto().id, status: 'lien_envoye' });
    await flush();
    expect(t.calls.slice(0, 2)).toEqual(['assertSource', 'query']);
    expect(t.sent).toHaveLength(0);
  });
});
