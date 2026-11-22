import { readFileSync } from 'fs';
import { join } from 'path';
import { loadPacksFromDir, loadVectors } from './engine/packs-loader';
import { countryPhoneOf, phoneBlockErrors } from './phone';
import { E164, normalisePhone, phoneToE164 } from '../common/text';

// Shared vectors packages/params/vectors/phone.json, also read by
// apps/mobile/test/core/params/country_phone_test.dart (RG-PAR-02).
const v = loadVectors('phone');

describe('vectors/phone.json — bloc phone du pack pays (ENGINES.md §3)', () => {
  for (const c of v.blocks as Array<{ name: string; phone: unknown; valid: boolean; errors: string[]; example?: string | null }>) {
    it(`bloc : ${c.name}`, () => {
      const p = countryPhoneOf({ phone: c.phone });
      expect(p !== null).toBe(c.valid);
      expect(phoneBlockErrors(c.phone).map((e) => e.path)).toEqual(c.errors);
      if (c.valid) expect(p!.national_example).toBe(c.example ?? null);
    });
  }

  for (const c of v.normalise as Array<{ name: string; phone: string | null; input: string; expect: string | null }>) {
    it(`saisie : ${c.name}`, () => {
      const phone = c.phone ? countryPhoneOf({ phone: v.countries[c.phone] }) : null;
      if (c.phone) expect(phone).not.toBeNull();
      expect(phoneToE164(c.input, phone)).toBe(c.expect);
      // normalisePhone + E164 (what every caller does) gives the same verdict.
      const n = normalisePhone(c.input, phone);
      expect(E164.test(n) ? n : null).toBe(c.expect);
    });
  }
});

describe('bloc phone : details hors vecteurs', () => {
  it('reports where a block is wrong (studio validation)', () => {
    expect(phoneBlockErrors({ calling_code: '237', national_numbers: [{ prefixes: ['6a'], length: 9 }] })).toEqual([
      { path: 'phone.national_numbers[0].prefixes[0]', message: expect.stringContaining('chiffres') },
    ]);
    expect(phoneBlockErrors({ calling_code: '237', national_numbers: [{ prefixes: ['6'], length: 9 }], national_example: '7 90 00 00 01' })).toEqual([
      { path: 'phone.national_example', message: expect.stringContaining('ne respecte') },
    ]);
    expect(phoneBlockErrors({ calling_code: '237', national_pattern: '^6\\d{8}$' })).toEqual(
      expect.arrayContaining([{ path: 'phone.national_pattern', message: expect.stringContaining('national_numbers') }]),
    );
    expect(phoneBlockErrors(undefined)).toEqual([{ path: 'phone', message: expect.stringContaining('absent') }]);
  });

  // Contre-revue v8 m-5: the former time bounds (< 10 ms, then < 1 s / 5 s) are replaced by structural proofs,
  // stable on any CI: no RegExp is ever built from a pack, and the matching work is linear in the prefixes.
  it('M1: no RegExp is ever constructed while reading blocks and normalising inputs (all vectors, catastrophic pattern included)', () => {
    const spy = jest.spyOn(global, 'RegExp');
    try {
      for (const c of v.blocks as Array<{ phone: unknown }>) {
        const p = countryPhoneOf({ phone: c.phone });
        phoneBlockErrors(c.phone);
        normalisePhone('11111111111111', p);
      }
      for (const c of v.normalise as Array<{ phone: string | null; input: string }>) {
        phoneToE164(c.input, c.phone ? countryPhoneOf({ phone: v.countries[c.phone] }) : null);
      }
      const p = countryPhoneOf({ phone: { calling_code: '237', national_pattern: '^(((\\d?){1,15}){1,15}){1,15}0$' } });
      expect(p).toBeNull();
      expect(normalisePhone('11111111111111', p)).toBe('11111111111111');
      expect(spy).not.toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });

  it('control: the RegExp spy does see a constructed RegExp (the test above can fail)', () => {
    const spy = jest.spyOn(global, 'RegExp');
    try {
      expect(new RegExp('^6').test('6')).toBe(true);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('M1: the phone modules contain no RegExp constructor at all (source check)', () => {
    for (const f of ['phone.ts', '../common/text.ts']) {
      const src = readFileSync(join(__dirname, f), 'utf8');
      expect(src).not.toMatch(/\bRegExp\s*\(/);
    }
  });

  it('matching work is linear: one normalisation with 20 rules x 100 prefixes makes at most 2 000 prefix comparisons', () => {
    const rules = Array.from({ length: 20 }, (_, i) => ({ prefixes: Array.from({ length: 100 }, (_, j) => String(1000 + i * 100 + j)), length: 12 }));
    const p = countryPhoneOf({ phone: { calling_code: '1', national_numbers: rules } });
    expect(p).not.toBeNull();
    const spy = jest.spyOn(String.prototype, 'startsWith');
    try {
      expect(normalisePhone('999999999999', p)).toBe('999999999999');
      // 2 000 prefixes + the '+' and '00' checks of phoneToE164.
      expect(spy.mock.calls.length).toBeLessThanOrEqual(2000 + 2);
    } finally {
      spy.mockRestore();
    }
  });

  it('the shipped country packs declare a valid phone block whose example normalises', () => {
    const pays = loadPacksFromDir().filter((d) => d.level === 'pays');
    expect(pays.length).toBeGreaterThan(0);
    for (const d of pays) {
      expect(phoneBlockErrors(d.phone)).toEqual([]);
      const p = countryPhoneOf(d)!;
      expect(phoneToE164(p.national_example!, p)).toBe(`+${p.calling_code}${p.national_example!.replace(/\s/g, '')}`);
    }
  });
});
