import { compareSemver, compareText, isPackVersion, PACK_VERSION } from './semver';
import { loadVectors } from './packs-loader';
import { compareSemver as fromStudio } from '../../studio/draft-stack';

describe('compareSemver: single version order of the API (ADR-007)', () => {
  it('is the one re-exported by the studio', () => expect(fromStudio).toBe(compareSemver));

  it.each([
    ['1.2.0', '1.1.0', 1],
    ['1.1.0', '1.2.0', -1],
    ['1.10.0', '1.9.9', 1],
    ['2.0.0', '1.99.99', 1],
    ['1.0.1', '1.0.0', 1],
    ['1.0.0', '1.0.0', 0],
  ])('x.y.z (agrees with the mobile compareSemver): %s vs %s -> %d', (a, b, expected) => expect(Math.sign(compareSemver(a, b))).toBe(expected));

  it('orders pre-releases and malformed versions totally', () => {
    expect(compareSemver('1.1.0-rc.1', '1.1.0')).toBeLessThan(0);
    expect(compareSemver('1.1.0', '1.1.0-rc.1')).toBeGreaterThan(0);
    expect(compareSemver('1.1.0-rc.2', '1.1.0-rc.10')).toBeLessThan(0);
    expect(compareSemver('1.1.0-1', '1.1.0-a')).toBeLessThan(0);
    expect(compareSemver('1.1.0-b', '1.1.0-a')).toBeGreaterThan(0);
    expect(compareSemver('1.0', '1.0.0')).toBeLessThan(0);
    expect(compareSemver('1.x.0', '1.0.0')).toBeGreaterThan(0);
    expect(compareSemver('01.0.0', '1.0.0')).toBeLessThan(0);
  });

  it('compareText is the plain code-unit order', () => {
    expect(compareText('a', 'b')).toBe(-1);
    expect(compareText('b', 'a')).toBe(1);
    expect(compareText('a', 'a')).toBe(0);
  });
});

describe('shared vector semver.json (RG-PAR-02, Q-PAR-SEMVER-01)', () => {
  const v = loadVectors('semver');

  it('PACK_VERSION is the pattern of the vector', () => expect(PACK_VERSION.source).toBe(v.pattern));
  it.each(v.valid as string[])('valid: %j', (x) => expect(isPackVersion(x)).toBe(true));
  it.each(v.invalid as string[])('invalid: %j', (x) => expect(isPackVersion(x)).toBe(false));
  it('non-string versions are invalid', () => {
    expect(isPackVersion(undefined)).toBe(false);
    expect(isPackVersion(100)).toBe(false);
  });
  it('compareSemver follows the ascending order of the vector (1.10.0 > 1.9.0)', () => {
    const asc = v.ascending as string[];
    for (let i = 0; i < asc.length; i++) {
      for (let j = 0; j < asc.length; j++) expect([asc[i], asc[j], Math.sign(compareSemver(asc[i], asc[j]))]).toEqual([asc[i], asc[j], Math.sign(i - j)]);
    }
  });
});
