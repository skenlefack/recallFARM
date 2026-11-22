import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { KeysService } from '../common/keys.service';
import { ParamsService } from './params.service';

type Row = { id: string; content: Record<string, unknown>; level: string; scope_ref: string | null; rollout: unknown; sync_version: number };

const pays = (country: string, version: string, phone?: unknown, rollout: unknown = null): Row => ({
  id: `${country}@${version}`,
  content: { pack: `pays.${country}`, version, level: 'pays', country, currency: 'XAF', objects: [], ...(phone ? { phone } : {}) },
  level: 'pays',
  scope_ref: country,
  rollout,
  sync_version: 1,
});

/** `retired`: versions with status 'retire', only returned by the phone fallback query (it selects publie + retire). */
/** Number of fallback queries (lastPhoneBlock), to prove the cache (contre-revue v8 m-2). */
let fallbackQueries = 0;
function service(rows: Row[], retired: Row[] = []): ParamsService {
  const query = async (sql: string) => {
    if (/'retire'/.test(sql)) {
      fallbackQueries++;
      return [...rows, ...retired];
    }
    return rows;
  };
  const ds = { query, manager: { query } } as unknown as DataSource; // read through dbOf(ds): ds.manager outside a transaction
  return new ParamsService(ds, {} as KeysService);
}

describe('ParamsService country phone (pack pays publie, Q-MOB-CTRY-01)', () => {
  const cm = { calling_code: '237', national_numbers: [{ prefixes: ['6'], length: 9 }], national_example: '6 90 00 00 01' };

  it('reads the phone block of the latest published version, outside progressive rollouts', async () => {
    const s = service([
      pays('CM', '1.0.0'),
      pays('CM', '1.1.0', cm),
      pays('CM', '1.2.0', { calling_code: '999', national_numbers: [{ prefixes: ['6'], length: 9 }] }, { percent: 10 }),
    ]);
    expect(await s.countryPhone('CM')).toMatchObject({ calling_code: '237', national_example: '6 90 00 00 01' });
    expect((await s.countryPack('CM'))?.version).toBe('1.1.0');
  });

  it('is null without country, without pack or without phone block', async () => {
    const s = service([pays('CM', '1.0.0', cm), pays('SN', '1.0.0')]);
    expect(await s.countryPhone(undefined)).toBeNull();
    expect(await s.countryPhone(null)).toBeNull();
    expect(await s.countryPhone('ZZ')).toBeNull();
    expect(await s.countryPhone('SN')).toBeNull();
  });

  it('finds the country owning the calling code of an E.164 number (longest code wins)', async () => {
    const s = service([
      pays('CM', '1.0.0', cm),
      pays('XA', '1.0.0', { calling_code: '2', national_numbers: [{ prefixes: ['2'], length: 11 }] }),
      pays('SN', '1.0.0'),
    ]);
    expect(await s.countryOfPhone('+237690000001')).toBe('CM');
    expect(await s.countryOfPhone('+221770000001')).toBe('XA');
    expect(await s.countryOfPhone('+33612345678')).toBeNull();
  });

  it('m6: two country packs with the same calling code: deterministic choice (country code order) and a warning', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      for (const order of [['ZB', 'ZA'], ['ZA', 'ZB']]) {
        const s = service(order.map((c) => pays(c, '1.0.0', cm)));
        expect(await s.countryOfPhone('+237690000001')).toBe('ZA');
      }
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('+237'));
      expect(warn.mock.calls[0][0]).toContain('ZA, ZB');
    } finally {
      warn.mockRestore();
    }
  });

  it('contre-revue v7 B1: served version without phone block: falls back to the latest published or retired version with one (warn)', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const s = service([pays('CM', '1.0.0')], [pays('CM', '1.1.0', cm), pays('CM', '1.2.0', { calling_code: '999', national_numbers: [{ prefixes: ['6'], length: 9 }] }), pays('CM', '1.3.0', { calling_code: 'x' })]);
      expect(await s.countryOfPhone('+999690000001')).toBe('CM'); // 1.2.0: highest semver with a valid block
      expect(await s.countryOfPhone('+237690000001')).toBeNull();
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('pays.CM@1.2.0'));
      // No version with a block at all: unknown.
      expect(await service([pays('SN', '1.0.0')], [pays('SN', '0.9.0')]).countryOfPhone('+221770000001')).toBeNull();
    } finally {
      warn.mockRestore();
    }
  });

  it('contre-revue v8 m-1/m-2: countryPhone gets the same fallback, cached until invalidate()', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    try {
      const s = service([pays('CM', '1.0.0')], [pays('CM', '1.1.0', cm)]);
      fallbackQueries = 0;
      expect(await s.countryPhone('CM')).toMatchObject({ calling_code: '237' });
      expect(await s.countryOfPhone('+237690000001')).toBe('CM');
      expect(await s.countryPhone('CM')).toMatchObject({ calling_code: '237' });
      expect(fallbackQueries).toBe(1);
      s.invalidate();
      expect(await s.countryOfPhone('+237690000001')).toBe('CM');
      expect(fallbackQueries).toBe(2);
      // A served version WITH a block never reads the fallback.
      fallbackQueries = 0;
      expect(await service([pays('CM', '1.1.0', cm)]).countryPhone('CM')).toMatchObject({ calling_code: '237' });
      expect(fallbackQueries).toBe(0);
    } finally {
      warn.mockRestore();
    }
  });
});
