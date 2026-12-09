/** POST /reminders/{id}/confirm: the act body as received (BE-03 review, M-1 and reported bug). */
import { definedOnly } from './health-events.service';

describe('definedOnly: absent DTO fields never override the reminder defaults', () => {
  it('drops undefined keys, keeps null, false, 0 and empty strings', () => {
    const dto = { id: undefined, event_type: undefined, protocol_step: undefined, notes: null, doses_count: 0, product: '' };
    expect(definedOnly(dto)).toEqual({ notes: null, doses_count: 0, product: '' });
    expect({ protocol_step: 'marek_j1', event_type: 'vaccination', ...definedOnly(dto) }).toMatchObject({ protocol_step: 'marek_j1', event_type: 'vaccination' });
  });
});
