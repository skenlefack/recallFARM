import { PackDoc } from '../params/engine/types';
import { compareSemver, draftCountries, draftStack } from './draft-stack';

const doc = (pack: string, level: string, extra: Partial<PackDoc> = {}): PackDoc => ({ pack, version: '1.0.0', level, objects: [], ...extra }) as PackDoc;

// Arbitrary codes: the rule names no species and no country.
const PUBLISHED = [
  doc('pays.XB', 'pays', { country: 'XB' }),
  doc('filiere.zeta', 'filiere'),
  doc('global.core', 'global'),
  doc('org.o1', 'org'),
  doc('filiere.alpha', 'filiere'),
  doc('pays.XA', 'pays', { country: 'XA' }),
];

describe('studio draft stack (Q-PAR-PHONE-03: no coded country or species)', () => {
  it('global + every published filière + the country pack, the draft replacing its published version', () => {
    const draft = doc('filiere.zeta', 'filiere', { version: '1.1.0' });
    const s = draftStack(PUBLISHED, draft, 'XA');
    expect(s.map((p) => `${p.pack}@${p.version}`)).toEqual(['global.core@1.0.0', 'filiere.alpha@1.0.0', 'filiere.zeta@1.1.0', 'pays.XA@1.0.0']);
  });

  it('a new filière draft is inserted at its level; a country draft replaces the country pack', () => {
    expect(draftStack(PUBLISHED, doc('filiere.beta', 'filiere'), 'XB').map((p) => p.pack)).toEqual(['global.core', 'filiere.alpha', 'filiere.beta', 'filiere.zeta', 'pays.XB']);
    const pays = doc('pays.XB', 'pays', { country: 'XB', version: '2.0.0' });
    expect(draftStack(PUBLISHED, pays, 'XB').at(-1)).toBe(pays);
  });

  it('an organisation draft comes last, other organisation packs never', () => {
    const org = doc('org.o2', 'org');
    expect(draftStack(PUBLISHED, org, 'XA').map((p) => p.pack)).toEqual(['global.core', 'filiere.alpha', 'filiere.zeta', 'pays.XA', 'org.o2']);
  });

  it('without country: global + filières only', () => {
    expect(draftStack(PUBLISHED, doc('global.core', 'global', { version: '9.0.0' }), null).map((p) => `${p.pack}@${p.version}`)).toEqual([
      'global.core@9.0.0',
      'filiere.alpha@1.0.0',
      'filiere.zeta@1.0.0',
    ]);
  });

  it('countries: the pack country, the organisation country, else DEFAULT_COUNTRY, else every published country', () => {
    expect(draftCountries(doc('pays.XC', 'pays', { country: 'XC' }), { scopeRef: 'XC', published: PUBLISHED, defaultCountry: 'XA' })).toEqual(['XC']);
    expect(draftCountries(doc('pays.XD', 'pays'), { scopeRef: 'XD', published: PUBLISHED, defaultCountry: '' })).toEqual(['XD']);
    expect(draftCountries(doc('org.o1', 'org'), { orgCountry: 'XB', published: PUBLISHED, defaultCountry: 'XA' })).toEqual(['XB']);
    expect(draftCountries(doc('filiere.zeta', 'filiere'), { published: PUBLISHED, defaultCountry: 'XB' })).toEqual(['XB']);
    expect(draftCountries(doc('global.core', 'global'), { published: PUBLISHED, defaultCountry: '' })).toEqual(['XA', 'XB']);
    expect(draftCountries(doc('global.core', 'global'), { published: [], defaultCountry: '' })).toEqual([null]);
    expect(draftCountries(doc('org.o1', 'org'), { orgCountry: null, published: PUBLISHED, defaultCountry: '' })).toEqual(['XA', 'XB']);
    // A country pack without `country` field: its scope, else the code suffix; without any, the default rule.
    const legacy = doc('pays.XE', 'pays');
    expect(draftCountries(legacy, { published: [...PUBLISHED, legacy], defaultCountry: '' })).toEqual(['XA', 'XB', 'XE']);
    expect(draftStack([...PUBLISHED, legacy], doc('global.core', 'global'), 'XE').map((p) => p.pack)).toEqual(['global.core', 'filiere.alpha', 'filiere.zeta', 'pays.XE']);
  });

  it('one version per pack: the highest semver of the published ones, whatever the input order (revue m4)', () => {
    const v = (pack: string, level: string, version: string, extra: Partial<PackDoc> = {}) => doc(pack, level, { version, ...extra });
    const published = [
      v('pays.XA', 'pays', '1.10.0', { country: 'XA' }),
      v('global.core', 'global', '1.2.0'),
      v('pays.XA', 'pays', '1.9.0', { country: 'XA' }),
      v('global.core', 'global', '1.10.0'),
      v('filiere.alpha', 'filiere', '2.0.0-rc.1'),
      v('filiere.alpha', 'filiere', '1.0.0'),
      v('filiere.alpha', 'filiere', '2.0.0'),
      v('global.core', 'global', '1.10.0-beta'),
    ];
    const expected = ['global.core@1.10.0', 'filiere.alpha@2.0.0', 'filiere.beta@1.0.0', 'pays.XA@1.10.0'];
    const draft = doc('filiere.beta', 'filiere');
    expect(draftStack(published, draft, 'XA').map((p) => `${p.pack}@${p.version}`)).toEqual(expected);
    expect(draftStack([...published].reverse(), draft, 'XA').map((p) => `${p.pack}@${p.version}`)).toEqual(expected);
    // The draft still replaces every published version of its own pack.
    expect(draftStack(published, v('pays.XA', 'pays', '1.11.0', { country: 'XA' }), 'XA').filter((p) => p.pack === 'pays.XA').map((p) => p.version)).toEqual(['1.11.0']);
  });

  it('compareSemver is a total order (numeric parts, pre-release before release, then text)', () => {
    expect(compareSemver('1.10.0', '1.9.0')).toBeGreaterThan(0);
    expect(compareSemver('1.9.0', '1.10.0')).toBeLessThan(0);
    expect(compareSemver('2.0.0-rc.1', '2.0.0')).toBeLessThan(0);
    expect(compareSemver('2.0.0', '2.0.0-rc.1')).toBeGreaterThan(0);
    expect(compareSemver('2.0.0-rc.1', '2.0.0-rc.2')).toBeLessThan(0);
    expect(compareSemver('1.0', '1.0.0')).toBeLessThan(0);
    expect(compareSemver('1.0.0', '1.0')).toBeGreaterThan(0);
    expect(compareSemver('1.0.0', '1.0.0')).toBe(0);
    expect(compareSemver('1.0.0-1', '1.0.0-a')).toBeLessThan(0); // numeric identifier before alphanumeric
    expect(compareSemver('1.0.0-a', '1.0.0-1')).toBeGreaterThan(0);
    expect(compareSemver('1.x.0', '1.y.0')).toBeLessThan(0); // malformed core: still a total order
    expect(compareSemver('1.x', '1.0')).toBeGreaterThan(0);
    expect(compareSemver('01.0.0', '1.0.0')).toBeLessThan(0); // numerically equal: text decides
  });
});
