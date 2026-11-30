import { serverFields } from './sync.service';

/** Contract of AppliedDto.server_fields: an absent key means "unchanged" for the device (m5 of the review of eb1ffc0). */
describe('serverFields (applied[].server_fields)', () => {
  const row = { id: 'x', amount_minor: 5, description: null, notes: null, present_count: 12, created_at: 't', sync_version: 9 };

  it('new row: a null column the device did not send is left out; what the device sent and the server computed are kept as before', () => {
    expect(serverFields(row, { amount_minor: 5 }, null)).toEqual({ present_count: 12, created_at: 't' });
  });

  it('a column the device sent as null is not echoed (equal), one the server changed is returned', () => {
    expect(serverFields(row, { description: null, amount_minor: 6 }, null)).toEqual({ amount_minor: 5, present_count: 12, created_at: 't' });
  });

  it('known row: a null column stays out when the row did not hold a value for it before (unchanged)', () => {
    expect(serverFields(row, { amount_minor: 5 }, { description: null, notes: undefined })).toEqual({ present_count: 12, created_at: 't' });
  });

  it('known row: a column brought back to null by the server (it held a value before, the device did not send it) is always sent', () => {
    expect(serverFields(row, { amount_minor: 5 }, { description: 'ancien', notes: null })).toEqual({ description: null, present_count: 12, created_at: 't' });
  });

  it('server bookkeeping never leaves (id, sync_version...)', () => {
    expect(Object.keys(serverFields(row, {}, null))).not.toEqual(expect.arrayContaining(['id', 'sync_version']));
  });
});
