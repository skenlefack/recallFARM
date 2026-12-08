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
