import { money } from './pagination';

describe('money (montants : entier en unite mineure + devise, jamais de devise par defaut)', () => {
  it('keeps the stored currency', () => {
    expect(money(2500, 'XOF')).toEqual({ amount_minor: 2500, currency: 'XOF' });
  });

  it('no amount: no money', () => {
    expect(money(null, null)).toBeNull();
    expect(money(undefined, 'XAF')).toBeNull();
  });

  it('an amount without currency is reported, never completed with XAF', () => {
    expect(() => money(100, null)).toThrow('sans devise');
  });
});
