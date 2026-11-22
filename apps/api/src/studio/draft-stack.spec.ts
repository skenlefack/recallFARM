import { PackDoc } from '../params/engine/types';
import { draftCountries, draftStack } from './draft-stack';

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
});
