/** POST /reminders/{id}/confirm: the act body as received (BE-03 review, M-1 and reported bug). */
import { isNonZeroCost } from './act-restrictions';
import { definedOnly, readOnlyConfirmExcess } from './health-events.service';
import { syncActExcess } from '../sync/sync-write-gate';

describe('definedOnly: absent DTO fields never override the reminder defaults', () => {
  it('drops undefined keys, keeps null, false, 0 and empty strings', () => {
    const dto = { id: undefined, event_type: undefined, protocol_step: undefined, notes: null, doses_count: 0, product: '' };
    expect(definedOnly(dto)).toEqual({ notes: null, doses_count: 0, product: '' });
    expect({ protocol_step: 'marek_j1', event_type: 'vaccination', ...definedOnly(dto) }).toMatchObject({ protocol_step: 'marek_j1', event_type: 'vaccination' });
  });
});

describe('readOnlyConfirmExcess: in read-only a confirmation records the act the reminder imposes, nothing more (M-1)', () => {
  it('the act of the reminder (same or no disease, new id, no cost, no stock): nothing in excess', () => {
    expect(readOnlyConfirmExcess({}, 'marek', false)).toBeNull();
    expect(readOnlyConfirmExcess({ disease: 'marek', event_type: 'vaccination', notes: 'fait', cost: null }, 'marek', false)).toBeNull();
    expect(readOnlyConfirmExcess({ disease: 'rage' }, null, false)).toBeNull();
    // a cost of 0 is no cost (sync_act_restrictions, same rule as the sync push)
    expect(readOnlyConfirmExcess({ cost: { amount_minor: 0, currency: 'XAF' } }, 'marek', false)).toBeNull();
  });
  it('a stock consumption, a cost, an existing id, another disease: the field is named', () => {
    expect(readOnlyConfirmExcess({ consume_stock: { item_id: 'i', quantity: 1 } }, 'marek', false)).toBe('consume_stock');
    expect(readOnlyConfirmExcess({ cost: { amount_minor: 100, currency: 'XAF' } }, 'marek', false)).toBe('cost');
    expect(readOnlyConfirmExcess({ id: 'x' }, 'marek', true)).toBe('id');
    expect(readOnlyConfirmExcess({ disease: 'gumboro' }, 'marek', false)).toBe('disease');
  });
});

describe('isNonZeroCost: one rule for /confirm and the sync push (sync_act_restrictions « cout autre que 0 »)', () => {
  const cases: Array<[unknown, boolean]> = [
    [undefined, false], [null, false], [0, false], ['0', false], [{ amount_minor: 0, currency: 'XAF' }, false], [{ amount_minor: null }, false], [{}, false],
    [500, true], ['500', true], [{ amount_minor: 500, currency: 'XAF' }, true], ['abc', true],
  ];
  it.each(cases)('%j -> %s', (cost, expected) => {
    expect(isNonZeroCost(cost)).toBe(expected);
  });
  it('both channels give the same answer for the same cost', () => {
    for (const [cost, expected] of cases) {
      expect(readOnlyConfirmExcess({ cost: cost as never }, 'marek', false) === 'cost').toBe(expected);
      expect(syncActExcess({ cost }) === 'cost').toBe(expected);
    }
  });
});
