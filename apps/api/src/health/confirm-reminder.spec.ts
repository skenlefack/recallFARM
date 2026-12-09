/** POST /reminders/{id}/confirm: the act body as received (BE-03 review, M-1 and reported bug). */
import { definedOnly, readOnlyConfirmExcess } from './health-events.service';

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
  });
  it('a stock consumption, a cost, an existing id, another disease: the field is named', () => {
    expect(readOnlyConfirmExcess({ consume_stock: { item_id: 'i', quantity: 1 } }, 'marek', false)).toBe('consume_stock');
    expect(readOnlyConfirmExcess({ cost: { amount_minor: 100, currency: 'XAF' } }, 'marek', false)).toBe('cost');
    expect(readOnlyConfirmExcess({ id: 'x' }, 'marek', true)).toBe('id');
    expect(readOnlyConfirmExcess({ disease: 'gumboro' }, 'marek', false)).toBe('disease');
  });
});
