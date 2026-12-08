import { LEGAL_LANGS, LEGAL_TEXTS, LEGAL_TYPES, currentLegalText, knownTextVersions } from './legal-texts';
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
