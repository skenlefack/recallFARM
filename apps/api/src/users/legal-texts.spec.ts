import { AppError } from '../common/errors';
import { LEGAL_LANGS, LEGAL_TEXTS, LEGAL_TYPES, assertSignupOpen, currentLegalText, knownTextVersions, legalTextsValidated } from './legal-texts';
import { countryName, preferredLang } from './public-catalog.controller';

/** BE-08 (EF-CON-01, Q-WEB-INS-02) : textes legaux versionnes. */
describe('legal-texts', () => {
  it('chaque type existe dans chaque langue, avec une version de 1 a 40 caracteres', () => {
    for (const type of LEGAL_TYPES) {
      for (const lang of LEGAL_LANGS) {
        const t = currentLegalText(type, lang);
        expect(t).not.toBeNull();
        expect(t!.version.length).toBeGreaterThanOrEqual(1);
        expect(t!.version.length).toBeLessThanOrEqual(40);
        expect(Number.isNaN(Date.parse(t!.published_at))).toBe(false);
      }
    }
  });

  it('rend null pour un type ou une langue inconnus', () => {
    expect(currentLegalText('cookies', 'fr')).toBeNull();
    expect(currentLegalText('cgu', 'wo')).toBeNull();
  });

  it('le texte en vigueur est le premier de la liste pour ce type et cette langue', () => {
    const texts = [
      { ...LEGAL_TEXTS[0], version: 'cgu-2027-01' },
      { ...LEGAL_TEXTS[0], version: 'cgu-2026-10' },
    ];
    expect(currentLegalText('cgu', 'fr', texts)!.version).toBe('cgu-2027-01');
  });

  it('les versions connues couvrent tous les textes (valeur de text_version acceptee a l inscription)', () => {
    const known = knownTextVersions();
    for (const t of LEGAL_TEXTS) expect(known.has(t.version)).toBe(true);
    expect(known.has('cgu-1999-01')).toBe(false);
    expect(known.has('cgu-2026-10')).toBe(true); // version de l'application mobile
  });
});

describe('catalogue public', () => {
  it('preferredLang lit la premiere entree de Accept-Language, fr par defaut', () => {
    expect(preferredLang('en-GB,en;q=0.8')).toBe('en');
    expect(preferredLang(undefined)).toBe('fr');
    expect(preferredLang('')).toBe('fr');
    expect(preferredLang('*')).toBe('fr');
  });

  it('countryName rend le nom dans la langue demandee, le code ISO en repli', () => {
    expect(countryName('CM', 'fr')).toBe('Cameroun');
    expect(countryName('CM', 'en')).toBe('Cameroon');
    expect(countryName('ZZZ-invalide', 'fr')).toBe('ZZZ-invalide');
  });
});

describe('textes de travail (E-3)', () => {
  it('les textes livres sont des brouillons, avec une version distincte par type', () => {
    expect(LEGAL_TEXTS.every((t) => t.status === 'brouillon')).toBe(true);
    expect(currentLegalText('cgu', 'fr')!.version).not.toBe(currentLegalText('confidentialite', 'fr')!.version);
    expect(legalTextsValidated()).toBe(false);
  });

  it('en production, l inscription est refusee (422 SIGNUP-LEGAL-DRAFT) tant qu un texte en vigueur est un brouillon ; hors production ou une fois valides, elle s ouvre', () => {
    expect(() => assertSignupOpen(true)).toThrow(AppError);
    try {
      assertSignupOpen(true);
    } catch (e) {
      expect((e as AppError).getResponse()).toMatchObject({ error: { code: 'BUSINESS_RULE', details: { rule: 'SIGNUP-LEGAL-DRAFT' } } });
    }
    expect(() => assertSignupOpen(false)).not.toThrow();
    const valid = LEGAL_TEXTS.map((t) => ({ ...t, status: 'valide' as const }));
    expect(() => assertSignupOpen(true, valid)).not.toThrow();
    expect(legalTextsValidated(valid.filter((t) => t.lang === 'fr'))).toBe(false); // une langue sans texte valide : fermee
  });
});

describe('versions en vigueur seulement (M6)', () => {
  it('une version historique n est plus acceptee a l inscription', () => {
    const next = LEGAL_TEXTS.map((t) => (t.type === 'cgu' ? { ...t, version: 'cgu-2027-01' } : t));
    const texts = [...next, ...LEGAL_TEXTS.filter((t) => t.type === 'cgu')]; // les anciennes versions suivent dans la liste
    const known = knownTextVersions(texts);
    expect(known.has('cgu-2027-01')).toBe(true);
    expect(known.has('cgu-2026-10')).toBe(false);
  });
});
