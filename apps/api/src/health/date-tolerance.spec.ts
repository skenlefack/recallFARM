/**
 * Tolerance J+1 sur la date future et "aujourd'hui" d'une ferme, dans le fuseau de son pays (Q-SYNC-05, Q-PAR-SPEC-04).
 * Fuseaux factices extremes : UTC+14 et UTC-11. Horloge figee : 2026-06-15 12:00 UTC.
 */
import { latestEntryDate, todayOfFarm } from './date-tolerance';

const zones: Record<string, string> = { XA: 'Pacific/Kiritimati', XB: 'Pacific/Pago_Pago' };
const params = { countryTimezone: async (c: string | null | undefined) => zones[c ?? ''] ?? 'UTC' };

describe('date-tolerance', () => {
  beforeAll(() => {
    jest.useFakeTimers();
    jest.setSystemTime(new Date('2026-06-15T12:00:00Z'));
  });
  afterAll(() => jest.useRealTimers());

  it('todayOfFarm: the date of the country zone (UTC+14 is already the 16th, UTC-11 still the 15th)', async () => {
    expect(await todayOfFarm(params, { country: 'XA' })).toBe('2026-06-16');
    expect(await todayOfFarm(params, { country: 'XB' })).toBe('2026-06-15');
    expect(await todayOfFarm(params, { country: null })).toBe('2026-06-15');
  });

  it('latestEntryDate: the country today + 1 day, never more', async () => {
    expect(await latestEntryDate(params, 'XA')).toBe('2026-06-17');
    expect(await latestEntryDate(params, 'XB')).toBe('2026-06-16');
  });
});
