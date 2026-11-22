import { performance } from 'perf_hooks';
import { loadPacksFromDir, loadVectors } from './engine/packs-loader';
import { countryPhoneOf, phoneBlockErrors } from './phone';
import { E164, normalisePhone, phoneToE164 } from '../common/text';

// Shared vectors packages/params/vectors/phone.json, also read by
// apps/mobile/test/core/params/country_phone_test.dart (RG-PAR-02).
const v = loadVectors('phone');

describe('vectors/phone.json — bloc phone du pack pays (ENGINES.md §3)', () => {
  for (const c of v.blocks as Array<{ name: string; phone: unknown; valid: boolean; example?: string | null }>) {
    it(`bloc : ${c.name}`, () => {
      const p = countryPhoneOf({ phone: c.phone });
      expect(p !== null).toBe(c.valid);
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

  it('M1: the former catastrophic pattern is refused without ever being run (well under 10 ms)', () => {
    const t0 = performance.now();
    const p = countryPhoneOf({ phone: { calling_code: '237', national_pattern: '^(((\\d?){1,15}){1,15}){1,15}0$' } });
    expect(p).toBeNull();
    expect(normalisePhone('11111111111111', p)).toBe('11111111111111');
    expect(performance.now() - t0).toBeLessThan(10);
  });

  it('matching cost is bounded: 10 000 normalisations with 20 rules x 100 prefixes stay under 1 s', () => {
    const rules = Array.from({ length: 20 }, (_, i) => ({ prefixes: Array.from({ length: 100 }, (_, j) => String(1000 + i * 100 + j)), length: 12 }));
    const p = countryPhoneOf({ phone: { calling_code: '1', national_numbers: rules } });
    expect(p).not.toBeNull();
    const t0 = performance.now();
    for (let i = 0; i < 10_000; i++) normalisePhone('999999999999', p);
    expect(performance.now() - t0).toBeLessThan(1000);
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
