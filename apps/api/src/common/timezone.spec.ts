/**
 * Time zone of the deployment and of the countries (ENGINES.md §6, R-SPEC-6, Q-PAR-SPEC-01): TZ mandatory in production,
 * otherwise the pack of DEFAULT_COUNTRY, otherwise UTC; no zone written in the code. Fictitious zones and countries.
 */
import { DataSource } from 'typeorm';
import { KeysService } from './keys.service';
import { deploymentZone, isTimeZone, setDeploymentZoneFromPack, todayIn } from './dates';
import { reloadConfig } from '../config';
import { ParamsService } from '../params/params.service';
import { countryTimezoneIssues, rollbackTimezoneError } from '../studio/pack-validation';
import { PackDoc } from '../params/engine/types';

const saved = { ...process.env };
afterEach(() => {
  process.env = { ...saved };
  setDeploymentZoneFromPack(null);
  reloadConfig();
});

describe('deployment zone', () => {
  it('isTimeZone: IANA names and UTC known to the runtime; anything else refused', () => {
    expect(isTimeZone('UTC')).toBe(true);
    expect(isTimeZone('America/Sao_Paulo')).toBe(true);
    expect(isTimeZone('Nulle/Part')).toBe(false);
    expect(isTimeZone('')).toBe(false);
    expect(isTimeZone(3)).toBe(false);
  });

  it('TZ first, then the zone of the pack once read, then UTC', () => {
    process.env.TZ = 'Asia/Tokyo';
    setDeploymentZoneFromPack('America/Sao_Paulo');
    expect(deploymentZone()).toBe('Asia/Tokyo');
    delete process.env.TZ;
    expect(deploymentZone()).toBe('America/Sao_Paulo');
    expect(reloadConfig().tz).toBe('America/Sao_Paulo');
    setDeploymentZoneFromPack(null);
    expect(deploymentZone()).toBe('UTC');
    // A business date follows that zone: 23:30 UTC is already tomorrow in Tokyo.
    expect(todayIn(undefined, new Date('2026-11-30T23:30:00Z'))).toBe('2026-11-30');
    expect(todayIn('Asia/Tokyo', new Date('2026-11-30T23:30:00Z'))).toBe('2026-12-01');
  });

  it('config: TZ mandatory in production (startup stops), a set TZ must be an IANA zone everywhere', () => {
    Object.assign(process.env, { NODE_ENV: 'production', JWT_ACCESS_SECRET: 'a', JWT_REFRESH_SECRET: 'b', PAYMENT_WEBHOOK_SECRET: 'c' });
    delete process.env.TZ;
    expect(() => reloadConfig()).toThrow(/TZ obligatoire en production/);
    process.env.TZ = 'Nulle/Part';
    expect(() => reloadConfig()).toThrow(/TZ invalide/);
    process.env.TZ = 'Africa/Abidjan';
    expect(reloadConfig().tz).toBe('Africa/Abidjan');
    process.env.NODE_ENV = 'development';
    process.env.TZ = 'Nulle/Part';
    expect(() => reloadConfig()).toThrow(/TZ invalide/);
  });
});

describe('ParamsService: country zone and deployment check', () => {
  const pays = (country: string, timezone?: string) => ({
    id: `pays.${country}`,
    content: { pack: `pays.${country}`, version: '1.0.0', level: 'pays', country, ...(timezone ? { timezone } : {}), objects: [] },
    level: 'pays',
    scope_ref: country,
    rollout: null,
    sync_version: 1,
  });
  const service = (rows: unknown[]) => {
    const query = async () => rows;
    return new ParamsService({ query, manager: { query } } as unknown as DataSource, {} as KeysService);
  };

  it('countryTimezone: the zone of the served pack, else the deployment zone (unknown zone ignored)', async () => {
    process.env.TZ = 'Asia/Tokyo';
    const s = service([pays('XA', 'America/Sao_Paulo'), pays('XB', 'Nulle/Part'), pays('XC')]);
    expect(await s.countryTimezone('XA')).toBe('America/Sao_Paulo');
    expect(await s.countryTimezone('XB')).toBe('Asia/Tokyo');
    expect(await s.countryTimezone('XC')).toBe('Asia/Tokyo');
    expect(await s.countryTimezone(null)).toBe('Asia/Tokyo');
  });

  it('checkDeploymentZone: without TZ, the pack of DEFAULT_COUNTRY, else UTC + warn; TZ different from the pack: error', async () => {
    const s = service([pays('XA', 'America/Sao_Paulo')]);
    const logger = (s as unknown as { logger: { log: jest.Mock; warn: jest.Mock; error: jest.Mock } }).logger;
    const spies = { log: jest.spyOn(logger, 'log').mockImplementation(), warn: jest.spyOn(logger, 'warn').mockImplementation(), error: jest.spyOn(logger, 'error').mockImplementation() };
    delete process.env.TZ;
    process.env.DEFAULT_COUNTRY = 'XA';
    reloadConfig();
    await s.checkDeploymentZone();
    expect(deploymentZone()).toBe('America/Sao_Paulo');
    process.env.DEFAULT_COUNTRY = 'XZ';
    reloadConfig();
    await s.checkDeploymentZone();
    expect(deploymentZone()).toBe('UTC');
    expect(spies.warn).toHaveBeenCalledWith(expect.stringContaining('dates metier en UTC'));
    delete process.env.DEFAULT_COUNTRY;
    reloadConfig();
    await s.checkDeploymentZone();
    expect(spies.warn).toHaveBeenCalledTimes(2);
    process.env.TZ = 'Asia/Tokyo';
    process.env.DEFAULT_COUNTRY = 'XA';
    reloadConfig();
    await s.checkDeploymentZone();
    expect(spies.error).toHaveBeenCalledWith(expect.stringContaining('TZ=Asia/Tokyo differe du fuseau du pack pays.XA (America/Sao_Paulo)'));
    process.env.TZ = 'America/Sao_Paulo';
    await s.checkDeploymentZone();
    expect(spies.error).toHaveBeenCalledTimes(1);
  });
});

describe('studio: timezone of a country pack', () => {
  const doc = (timezone?: unknown, level = 'pays'): PackDoc => ({ pack: 'pays.XA', version: '1.1.0', level, ...(timezone !== undefined ? { timezone } : {}), objects: [] }) as PackDoc;

  it('unknown zone: error; absent: warning; absent while the served version has one: error (publication and rollback)', () => {
    expect(countryTimezoneIssues(doc('America/Sao_Paulo'), null)).toEqual({ errors: [], warnings: [] });
    expect(countryTimezoneIssues(doc('Nulle/Part'), null).errors[0].path).toBe('timezone');
    expect(countryTimezoneIssues(doc(), null).warnings[0].path).toBe('timezone');
    const served = doc('America/Sao_Paulo');
    expect(countryTimezoneIssues(doc(), served).errors[0].message).toContain('fuseau obligatoire');
    expect(rollbackTimezoneError(doc(), served)).toContain('America/Sao_Paulo');
    expect(rollbackTimezoneError(doc(), null)).toBeNull();
    expect(countryTimezoneIssues(doc(undefined, 'filiere'), served)).toEqual({ errors: [], warnings: [] });
  });
});
