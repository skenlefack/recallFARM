/**
 * I-05 / I-03 (ADR-017 D8 X12) : montants lus chez l'agregateur, en unite mineure entiere, sans flottant.
 */
import { toMinorUnits } from './amount';

describe('toMinorUnits (X12 amount_unit)', () => {
  it('major : decale par l\'exposant ISO 4217', () => {
    expect(toMinorUnits('5000', 'major', 'XAF')).toBe(5000);
    expect(toMinorUnits('5000.00', 'major', 'XAF')).toBe(5000);
    expect(toMinorUnits('19.99', 'major', 'EUR')).toBe(1999);
    expect(toMinorUnits('19.9', 'major', 'EUR')).toBe(1990);
    expect(toMinorUnits('19', 'major', 'EUR')).toBe(1900);
    expect(toMinorUnits(' 7 ', 'major', 'XAF')).toBe(7);
  });

  it('valeur qui n\'est pas un nombre entier d\'unites mineures : refusee', () => {
    expect(toMinorUnits('10.5', 'major', 'XAF')).toBeNull();
    expect(toMinorUnits('19.999', 'major', 'EUR')).toBeNull();
    expect(toMinorUnits('2.5', 'minor', 'XAF')).toBeNull();
    expect(toMinorUnits('2.5', undefined, 'XAF')).toBeNull();
  });

  it('minor (defaut) ; signe ; zero', () => {
    expect(toMinorUnits('2500', undefined, 'XAF')).toBe(2500);
    expect(toMinorUnits('2500.000', 'minor', 'EUR')).toBe(2500);
    expect(toMinorUnits('-3', 'minor', 'XAF')).toBe(-3);
    expect(Object.is(toMinorUnits('-0', 'minor', 'XAF'), 0)).toBe(true);
  });

  it('formes refusees : absent, exposant, texte, zeros en tete, trop grand', () => {
    for (const bad of [undefined, '5e3', 'abc', '', '+5', '05', '1.', '.5', '9007199254740993']) expect(toMinorUnits(bad, 'major', 'XAF')).toBeNull();
  });
});
