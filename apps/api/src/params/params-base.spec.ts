import { DataSource } from 'typeorm';
import { KeysService } from '../common/keys.service';
import { reloadConfig } from '../config';
import { ParamsService } from './params.service';

type Row = { id: string; content: Record<string, unknown>; level: string; scope_ref: string | null; rollout: unknown; sync_version: number; content_hash?: string; signature?: string };

const pack = (code: string, level: string, scope: string | null, extra: Record<string, unknown> = {}): Row => ({
  id: `${code}@1.0.0`,
  content: { pack: code, version: '1.0.0', level, objects: [{ kind: 'marker', code }], ...extra },
  level,
  scope_ref: scope,
  rollout: null,
  sync_version: 1,
});

// No species and no country known to the code: arbitrary codes, including a filière the engine has no alias for.
const ROWS: Row[] = [
  pack('filiere.alpha', 'filiere', 'alpha'),
  pack('filiere.zeta', 'filiere', 'zeta'),
  pack('global.core', 'global', null),
  pack('org.o1', 'org', 'org-1'),
  pack('org.o2', 'org', 'org-2'),
  pack('pays.XA', 'pays', 'XA', { country: 'XA' }),
  pack('pays.XB', 'pays', 'XB', { country: 'XB' }),
];

function service(rows: Row[], users: Record<string, string | null> = {}): ParamsService {
  const query = async (sql: string, args?: unknown[]) => {
    if (/FROM users/.test(sql)) {
      const id = String(args?.[0]);
      return id in users ? [{ country: users[id] }] : [];
    }
    return rows;
  };
  const ds = { query, manager: { query } } as unknown as DataSource;
  return new ParamsService(ds, {} as KeysService);
}

describe('ParamsService base stack without farm (Q-PAR-PHONE-03, no coded country or species)', () => {
  const saved = process.env.DEFAULT_COUNTRY;
  afterEach(() => {
    if (saved === undefined) delete process.env.DEFAULT_COUNTRY;
    else process.env.DEFAULT_COUNTRY = saved;
    reloadConfig();
  });

  it('resolves global + every published filière + the given country pack, never another country', async () => {
    const r = await service(ROWS).resolveBase('XB');
    expect(r.param_version).toBe('global.core@1.0.0+filiere.alpha@1.0.0+filiere.zeta@1.0.0+pays.XB@1.0.0');
    expect(Object.keys(r.objects)).toEqual(expect.arrayContaining(['marker:filiere.alpha', 'marker:filiere.zeta', 'marker:pays.XB']));
    expect(r.objects['marker:pays.XA']).toBeUndefined();
    expect(r.objects['marker:org.o1']).toBeUndefined();
  });

  it('adds the organisation pack when an organisation is given', async () => {
    const r = await service(ROWS).resolveBase('XA', 'org-2');
    expect(r.param_version).toBe('global.core@1.0.0+filiere.alpha@1.0.0+filiere.zeta@1.0.0+pays.XA@1.0.0+org.o2@1.0.0');
  });

  it('a country without published pack keeps global + filières (no fallback to another country)', async () => {
    const r = await service(ROWS).resolveBase('ZZ');
    expect(r.param_version).toBe('global.core@1.0.0+filiere.alpha@1.0.0+filiere.zeta@1.0.0');
  });

  it('refuses an empty country with a 422 validation error', async () => {
    await expect(service(ROWS).resolveBase('')).rejects.toMatchObject({ code: 'VALIDATION_ERROR', extra: { fields: { country: expect.any(String) } } });
    await expect(service(ROWS).baseManifest('')).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });

  it('base manifest lists the same stack', async () => {
    const m = await service(ROWS).baseManifest('XA');
    expect(m.map((x) => x.pack)).toEqual(['global.core', 'filiere.alpha', 'filiere.zeta', 'pays.XA']);
  });

  it('context country: explicit, else the account country, else DEFAULT_COUNTRY, else 422', async () => {
    const s = service(ROWS, { u1: 'XB', u2: null });
    process.env.DEFAULT_COUNTRY = 'XA';
    reloadConfig();
    expect(await s.contextCountry({ explicit: 'XC', userId: 'u1' })).toBe('XC');
    expect(await s.contextCountry({ userId: 'u1' })).toBe('XB');
    expect(await s.contextCountry({ userId: 'u2' })).toBe('XA');
    expect(await s.contextCountry({ userId: 'inconnu' })).toBe('XA');
    expect(await s.contextCountry({})).toBe('XA');
    delete process.env.DEFAULT_COUNTRY;
    reloadConfig();
    await expect(s.contextCountry({ userId: 'u2' })).rejects.toMatchObject({ code: 'VALIDATION_ERROR', extra: { fields: { country: expect.any(String) } } });
    await expect(s.contextCountry({})).rejects.toMatchObject({ code: 'VALIDATION_ERROR' });
  });
});
