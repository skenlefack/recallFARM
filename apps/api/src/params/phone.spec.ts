import { loadPacksFromDir } from './engine/packs-loader';
import { countryPhoneOf, nationalPatternError } from './phone';
import { E164, normalisePhone } from '../common/text';

// Same table as apps/mobile/test/core/params/country_phone_test.dart (RG-PAR-02: both sides read the
// `phone` block of a country pack with the same rules).
const PATTERNS: Array<[string, boolean]> = [
  ['^6\\d{8}$', true],
  ['^(6|2)\\d{8}$', true],
  ['^[67]\\d{7,8}$', true],
  ['^0?7\\d{8}$', true],
  ['6\\d{8}$', false], // not anchored at the start
  ['^6\\d{8}', false], // not anchored at the end
  ['^\\w+$', false], // only \d is allowed
  ['^6|7$', false], // top-level alternative: "starts with 6 OR ends with 7"
  ['^(6\\d{8}))$', false], // unbalanced
  ['^.*$', false],
  ['^6\\d{8}$|^x$', false],
  ['^(6\\d{8}$', false], // unbalanced (would not compile either)
  ['^' + '\\d'.repeat(40) + '$', false], // too long
  ['^$', false],
  ['^[9-0]\\d{8}$', false], // passes the character checks but does not compile
  ['^\\d+$', false], // unbounded quantifiers are not allowed
];

describe('countryPhoneOf (bloc phone du pack pays, ENGINES.md §3)', () => {
  it.each(PATTERNS)('national_pattern %s accepted: %s', (pattern, ok) => {
    expect(nationalPatternError(pattern) === null).toBe(ok);
    const p = countryPhoneOf({ phone: { calling_code: '237', national_pattern: pattern } });
    expect(p !== null).toBe(ok);
  });

  it('reads calling code, pattern and example', () => {
    const p = countryPhoneOf({ phone: { calling_code: '237', national_pattern: '^6\\d{8}$', national_example: '6 90 00 00 01' } });
    expect(p).toMatchObject({ calling_code: '237', national_example: '6 90 00 00 01' });
    expect(p!.national.test('690000001')).toBe(true);
    expect(p!.national.test('790000001')).toBe(false);
  });

  it('drops an example that does not match the pattern', () => {
    expect(countryPhoneOf({ phone: { calling_code: '237', national_pattern: '^6\\d{8}$', national_example: '7 90 00 00 01' } })).toMatchObject({ national_example: null });
    expect(countryPhoneOf({ phone: { calling_code: '237', national_pattern: '^6\\d{8}$', national_example: 12 } })).toMatchObject({ national_example: null });
  });

  it.each([
    [undefined],
    [null],
    ['237'],
    [{}],
    [{ calling_code: 237, national_pattern: '^6\\d{8}$' }],
    [{ calling_code: '0237', national_pattern: '^6\\d{8}$' }],
    [{ calling_code: '2370', national_pattern: '^6\\d{8}$' }],
    [{ calling_code: '+237', national_pattern: '^6\\d{8}$' }],
    [{ calling_code: '237' }],
    [{ calling_code: '237', national_pattern: 5 }],
  ])('no usable phone block: %p', (phone) => {
    expect(countryPhoneOf({ phone })).toBeNull();
  });

  it('the shipped country packs declare a valid phone block, used by normalisePhone', () => {
    const pays = loadPacksFromDir().filter((d) => d.level === 'pays');
    expect(pays.length).toBeGreaterThan(0);
    for (const d of pays) {
      const p = countryPhoneOf(d);
      expect(p).not.toBeNull();
      const example = p!.national_example!.replace(/\s/g, '');
      expect(normalisePhone(p!.national_example!, p)).toBe(`+${p!.calling_code}${example}`);
      expect(E164.test(normalisePhone(example, p))).toBe(true);
    }
  });
});
