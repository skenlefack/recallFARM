import { loadConfig } from './config';

describe('configuration des delais de base et du bail de synchro', () => {
  const keys = ['DB_CONNECT_TIMEOUT_MS', 'DB_STATEMENT_TIMEOUT_MS', 'DB_LOCK_TIMEOUT_MS', 'SYNC_LEASE_MS'];
  const saved: Array<string | undefined> = [];
  beforeEach(() => keys.forEach((k, i) => ((saved[i] = process.env[k]), delete process.env[k])));
  afterEach(() => keys.forEach((k, i) => (saved[i] === undefined ? delete process.env[k] : (process.env[k] = saved[i]))));

  it('valeurs par defaut : 10 s, 30 s, 10 s, 120 s', () => {
    const c = loadConfig();
    expect([c.dbConnectTimeoutMs, c.dbStatementTimeoutMs, c.dbLockTimeoutMs, c.syncLeaseMs]).toEqual([10_000, 30_000, 10_000, 120_000]);
  });

  it.each([
    ['DB_STATEMENT_TIMEOUT_MS', 'abc'],
    ['DB_STATEMENT_TIMEOUT_MS', '10'],
    ['DB_LOCK_TIMEOUT_MS', '1.5'],
    ['SYNC_LEASE_MS', '-5'],
    ['DB_CONNECT_TIMEOUT_MS', '99999999'],
  ])('%s=%s : erreur au demarrage', (k, v) => {
    process.env[k] = v;
    expect(() => loadConfig()).toThrow(k);
  });

  it('le verrou ne depasse pas le delai d instruction, et le delai d instruction reste sous la moitie du bail', () => {
    process.env.DB_STATEMENT_TIMEOUT_MS = '5000';
    process.env.DB_LOCK_TIMEOUT_MS = '6000';
    expect(() => loadConfig()).toThrow('DB_LOCK_TIMEOUT_MS');
    process.env.DB_LOCK_TIMEOUT_MS = '5000';
    process.env.SYNC_LEASE_MS = '9000';
    expect(() => loadConfig()).toThrow('SYNC_LEASE_MS');
    process.env.SYNC_LEASE_MS = '10000';
    expect(loadConfig().syncLeaseMs).toBe(10_000);
  });
});
