import { PackDoc } from '../params/engine/types';
import { countryPhoneIssues, rollbackPhoneError } from './pack-validation';

const pays = (country: string, phone?: unknown): PackDoc => ({
  pack: `pays.${country}`,
  version: '1.1.0',
  level: 'pays',
  country,
  objects: [],
  ...(phone === undefined ? {} : { phone }),
});
const cm = { calling_code: '237', national_numbers: [{ prefixes: ['6'], length: 9 }], national_example: '6 90 00 00 01' };

describe('studio: bloc phone d\'un pack pays (revue v6 M1(c), m6, m7)', () => {
  it('a valid block: no error, no warning', () => {
    expect(countryPhoneIssues(pays('CM', cm), [])).toEqual({ errors: [], warnings: [] });
  });

  it('M1: an invalid block (catastrophic regex of the former form) is an error: the pack is refused', () => {
    const r = countryPhoneIssues(pays('XX', { calling_code: '237', national_pattern: '^(((\\d?){1,15}){1,15}){1,15}0$' }), []);
    expect(r.errors).toEqual(expect.arrayContaining([{ path: 'phone.national_pattern', message: expect.stringContaining('national_numbers') }]));
    expect(r.warnings).toEqual([]);
  });

  it('a wrong example is an error (silently dropped at run time)', () => {
    expect(countryPhoneIssues(pays('CM', { ...cm, national_example: '7 90 00 00 01' }), []).errors).toEqual([
      { path: 'phone.national_example', message: expect.any(String) },
    ]);
  });

  it('m7: a country pack without phone block is a warning, not an error', () => {
    expect(countryPhoneIssues(pays('SN'), [])).toEqual({
      errors: [],
      warnings: [{ path: 'phone', message: expect.stringContaining('inscriptions') }],
    });
  });

  it('m6: a calling code already owned by another published country pack is refused', () => {
    const r = countryPhoneIssues(pays('XC', cm), [pays('CM', cm), pays('SN')]);
    expect(r.errors).toEqual([{ path: 'phone.calling_code', message: expect.stringContaining('pays.CM') }]);
    // Another version of the same pack is not a conflict.
    expect(countryPhoneIssues(pays('CM', cm), [pays('CM', cm)]).errors).toEqual([]);
  });

  it('other levels are not concerned', () => {
    expect(countryPhoneIssues({ pack: 'global.core', version: '1.0.0', level: 'global', objects: [] }, [])).toEqual({ errors: [], warnings: [] });
  });

  it('contre-revue v7 B1: without phone block while the served version has one: error (no silent loss of the calling code)', () => {
    const r = countryPhoneIssues(pays('CM'), [], pays('CM', cm));
    expect(r.errors).toEqual([{ path: 'phone', message: expect.stringContaining('bloc phone') }]);
    expect(r.warnings).toEqual([]);
    expect(rollbackPhoneError(pays('CM'), pays('CM', cm))).toContain('bloc phone');
    expect(rollbackPhoneError(pays('CM', cm), pays('CM', cm))).toBeNull();
    expect(rollbackPhoneError(pays('CM'), pays('CM'))).toBeNull();
    expect(rollbackPhoneError(pays('CM'), null)).toBeNull();
  });
});

