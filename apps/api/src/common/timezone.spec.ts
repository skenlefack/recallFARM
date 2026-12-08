/**
 * Time zone of the deployment and of the countries (ENGINES.md §6, R-SPEC-6, Q-PAR-SPEC-01): TZ mandatory in production,
 * otherwise the pack of DEFAULT_COUNTRY, otherwise UTC; no zone written in the code. Fictitious countries.
 */
import { DataSource } from 'typeorm';
import { KeysService } from './keys.service';
import { configuredTz, deploymentZone, isTimeZone, setDeploymentZoneFromPack, todayIn, zoneStartUtc } from './dates';
import { reloadConfig } from '../config';
import { ParamsService } from '../params/params.service';
import { countryTimezoneIssues, rollbackTimezoneError } from '../studio/pack-validation';
import { PackDoc } from '../params/engine/types';

const KEYS = ['TZ', 'NODE_ENV', 'DEFAULT_COUNTRY', 'JWT_ACCESS_SECRET', 'JWT_REFRESH_SECRET', 'PAYMENT_WEBHOOK_SECRET'];
const saved: Record<string, string | undefined> = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
afterEach(() => {
  // Same process.env object, keys restored one by one (no replacement of process.env).
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  reloadConfig();
});

const NOT_IANA = ['+01:00', '-05:00', 'africa/douala', 'EST', 'CET', 'Nulle/Part', '', 'UTC+1'];

describe('zone names', () => {
  it('isTimeZone: canonical IANA names and UTC only', () => {
    // Current names that ICU resolves to older ones stay accepted (no equality with resolvedOptions).
    for (const ok of ['UTC', 'Etc/UTC', 'America/Sao_Paulo', 'Asia/Tokyo', 'Africa/Abidjan', 'Africa/Asmara', 'Asia/Kolkata', 'Europe/Kyiv']) expect([ok, isTimeZone(ok)]).toEqual([ok, true]);
    for (const bad of NOT_IANA) expect([bad, isTimeZone(bad)]).toEqual([bad, false]);
    expect(isTimeZone(3)).toBe(false);
  });
});

describe('deployment zone', () => {
  it('TZ given by the deployment wins; without it, the pack zone (or UTC) becomes the zone of the process', () => {
    process.env.TZ = 'Asia/Tokyo';
    expect(deploymentZone()).toBe('Asia/Tokyo');
    expect(configuredTz()).toBe('Asia/Tokyo');
    delete process.env.TZ;
    setDeploymentZoneFromPack('America/Sao_Paulo');
    expect(deploymentZone()).toBe('America/Sao_Paulo');
    expect(configuredTz()).toBeUndefined(); // written by the pack, not given by the deployment
    expect(reloadConfig().tz).toBe('America/Sao_Paulo');
    // Start of the business day in the deployment zone, never the local time of the system (SMS cap, revue m2).
    expect(zoneStartUtc('2026-11-30').toISOString()).toBe('2026-11-30T03:00:00.000Z');
    setDeploymentZoneFromPack(null);
    expect(deploymentZone()).toBe('UTC');
    expect(zoneStartUtc('2026-11-30').toISOString()).toBe('2026-11-30T00:00:00.000Z');
    expect(zoneStartUtc('2026-11-30', 'Asia/Tokyo').toISOString()).toBe('2026-11-29T15:00:00.000Z');
    // Daylight saving change: New York leaves summer time on 2026-11-01 (midnight still EDT, UTC-4).
    expect(zoneStartUtc('2026-11-01', 'America/New_York').toISOString()).toBe('2026-11-01T04:00:00.000Z');
    expect(zoneStartUtc('2026-11-02', 'America/New_York').toISOString()).toBe('2026-11-02T05:00:00.000Z');
    // A business date follows the zone: 23:30 UTC is already tomorrow in Tokyo.
    expect(todayIn(undefined, new Date('2026-11-30T23:30:00Z'))).toBe('2026-11-30');
    expect(todayIn('Asia/Tokyo', new Date('2026-11-30T23:30:00Z'))).toBe('2026-12-01');
  });

  it('config: TZ mandatory in production (startup stops); a set TZ must be a canonical IANA name everywhere', () => {
    Object.assign(process.env, { NODE_ENV: 'production', TRIAL_HASH_PEPPER: Buffer.alloc(40, 5).toString('base64'), JWT_ACCESS_SECRET: 'a'.repeat(32), JWT_REFRESH_SECRET: 'b'.repeat(32), PAYMENT_WEBHOOK_SECRET: 'c'.repeat(32), METRICS_TOKEN: '0123456789abcdef', PUBLIC_VERIFY_URL: 'https://pilote.recallfarm.app/verifier' });
    delete process.env.TZ;
    expect(() => reloadConfig()).toThrow(/TZ obligatoire en production/);
    for (const bad of NOT_IANA.filter(Boolean)) {
      process.env.TZ = bad;
      expect(() => reloadConfig()).toThrow(/TZ invalide/);
    }
    process.env.TZ = 'Africa/Abidjan';
    expect(reloadConfig().tz).toBe('Africa/Abidjan');
    // A TZ written by the pack is not a TZ of the deployment: production still refuses to start (c1).
    delete process.env.TZ;
    setDeploymentZoneFromPack('Africa/Abidjan');
    expect(process.env.TZ).toBe('Africa/Abidjan');
    expect(() => reloadConfig()).toThrow(/TZ obligatoire en production/);
    process.env.NODE_ENV = 'development';
    process.env.TZ = '+01:00';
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

  it('countryTimezone: the zone of the served pack when canonical, else the deployment zone', async () => {
    process.env.TZ = 'Asia/Tokyo';
    const s = service([pays('XA', 'America/Sao_Paulo'), pays('XB', '+01:00'), pays('XC'), pays('XD', 'africa/douala'), pays('XE', 'CET')]);
    expect(await s.countryTimezone('XA')).toBe('America/Sao_Paulo');
    for (const c of ['XB', 'XC', 'XD', 'XE']) expect([c, await s.countryTimezone(c)]).toEqual([c, 'Asia/Tokyo']);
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
    // Called again (publication of the country pack, m3): the zone written by the pack is not taken for a given TZ.
    await s.checkDeploymentZone();
    expect(spies.error).not.toHaveBeenCalled();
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

  it('non-canonical or unknown zone: error; absent: warning; absent while the served version has one: error', () => {
    expect(countryTimezoneIssues(doc('America/Sao_Paulo'), null)).toEqual({ errors: [], warnings: [] });
    for (const bad of NOT_IANA) expect([bad, countryTimezoneIssues(doc(bad), null).errors.map((e) => e.path)]).toEqual([bad, ['timezone']]);
    expect(countryTimezoneIssues(doc(), null).warnings[0].path).toBe('timezone');
    const served = doc('America/Sao_Paulo');
    expect(countryTimezoneIssues(doc(), served).errors[0].message).toContain('fuseau obligatoire');
    expect(rollbackTimezoneError(doc('+01:00'), served)).toContain('fuseau obligatoire');
    expect(rollbackTimezoneError(doc(), null)).toBeNull();
    expect(countryTimezoneIssues(doc(undefined, 'filiere'), served)).toEqual({ errors: [], warnings: [] });
  });
});
