import { decodeCursor, decodeKeyset, encodeCursor, encodeKeyset, money } from './pagination';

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

describe('cursors: a forged cursor is a 422 fields.cursor, never a 500 (revue contrats v6 M2)', () => {
  const forge = (raw: string) => Buffer.from(raw).toString('base64url');
  it('offset cursor: safe non-negative integers only', () => {
    expect(decodeCursor(encodeCursor(50))).toBe(50);
    expect(decodeCursor(undefined)).toBe(0);
    for (const raw of ['{"o":1e300}', '{"o":1e400}', '{"o":1.5}', '{"o":-1}', '{"o":"10"}', 'null', 'pas du json']) {
      expect(() => decodeCursor(forge(raw))).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR', extra: { fields: { cursor: 'curseur invalide' } } }));
    }
  });

  it('keyset cursor: timestamp with microseconds and UUID only', () => {
    const id = '00000000-0000-4000-8000-000000000001';
    expect(decodeKeyset(encodeKeyset('2026-11-30T08:00:00.123456Z', id))).toEqual({ at: '2026-11-30T08:00:00.123456Z', id });
    for (const raw of ['{"k":"2026-11-30","i":"x"}', `{"k":"2026-11-30T08:00:00Z","i":"${id}"}`, `{"k":"2026-11-30T08:00:00.123456Z","i":"pas-un-uuid"}`, `{"k":"2026-13-45T08:00:00.123456Z","i":"${id}"}`, `{"k":"2026-02-30T08:00:00.123456Z","i":"${id}"}`, `{"k":"0000-01-01T00:00:00.000000Z","i":"${id}"}`, `{"k":"2026-11-31T08:00:00.123456Z","i":"${id}"}`, '{}', 'x']) {
      expect(() => decodeKeyset(forge(raw))).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR' }));
    }
  });
});
