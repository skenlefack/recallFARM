import type { DataSource, InsertEvent, UpdateEvent } from 'typeorm';
import { AppError } from '../common/errors';
import { Device } from '../database/entities';
import {
  assertDeviceConfig,
  DEVICE_CONFIG_SQL_MESSAGE,
  DEVICE_EXPR_MAX_LENGTH,
  DeviceConfigSubscriber,
  deviceConfigIssues,
  deviceExprIssue,
  registerDeviceConfigGuard,
} from './device-config';

/** Valid expression of exactly `n` UTF-16 code units: `reading.value > 1 || 'xxx…' == ''`. */
function exprOfLength(n: number, filler = 'x'): string {
  const head = "reading.value > 1 || '";
  const tail = "' == ''";
  const room = n - head.length - tail.length;
  const body = filler.repeat(Math.floor(room / filler.length)) + 'x'.repeat(room % filler.length);
  const s = head + body + tail;
  if (s.length !== n) throw new Error(`length ${s.length} != ${n}`);
  return s;
}

function errorOf(fn: () => void): AppError {
  try {
    fn();
  } catch (e) {
    if (e instanceof AppError) return e;
    throw e;
  }
  throw new Error('no error raised');
}

describe('device config expressions (Q-PAR-WF-05 (e), Q-PAR-WF-03)', () => {
  it('limit is 1 000 UTF-16 code units', () => {
    expect(DEVICE_EXPR_MAX_LENGTH).toBe(1000);
  });

  it('accepts 1 000 code units, refuses 1 001', () => {
    expect(deviceExprIssue(exprOfLength(1000))).toBeNull();
    expect(deviceExprIssue(exprOfLength(1001))).toBe('Expression trop longue (1000 caractères au plus).');
  });

  it('counts an emoji (surrogate pair) as 2 units', () => {
    const at1000 = exprOfLength(1000, '\u{1F414}');
    expect(at1000.length).toBe(1000);
    expect([...at1000].length).toBeLessThan(1000);
    expect(deviceExprIssue(at1000)).toBeNull();
    // 999 units + one emoji = 1 001 units, though only 1 000 code points.
    const over1001 = exprOfLength(999).replace("' == ''", "\u{1F414}' == ''");
    expect(over1001.length).toBe(1001);
    expect([...over1001].length).toBe(1000);
    expect(deviceExprIssue(over1001)).toMatch(/trop longue/);
  });

  it('refuses invalid syntax, unknown functions and non-text values', () => {
    expect(deviceExprIssue('reading.value >')).toBe('Expression invalide.');
    expect(deviceExprIssue("'non fermee")).toBe('Expression invalide.');
    expect(deviceExprIssue('frobnicate(reading.value) > 1')).toBe('Fonction inconnue : frobnicate.');
    expect(deviceExprIssue(31)).toBe('Expression attendue (texte).');
    expect(deviceExprIssue('reading.value > 31')).toBeNull();
  });

  it('maps a RangeError (stack exhausted while parsing) to an invalid expression', () => {
    jest.isolateModules(() => {
      jest.doMock('../params/expr', () => ({
        ...jest.requireActual('../params/expr'),
        parse: () => {
          throw new RangeError('Maximum call stack size exceeded');
        },
      }));
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const m = require('./device-config') as typeof import('./device-config');
      expect(m.deviceExprIssue('reading.value > 1')).toBe('Expression invalide.');
    });
    jest.dontMock('../params/expr');
  });

  it('refuses a config written by a SQL expression with a dedicated message', () => {
    expect(deviceConfigIssues(() => "config || '{}'::jsonb")).toEqual([{ path: 'config', message: DEVICE_CONFIG_SQL_MESSAGE }]);
    expect(DEVICE_CONFIG_SQL_MESSAGE).toBe('Expression SQL interdite sur la configuration du capteur.');
  });

  it('with the stored config, checks only the checked fields that change (jsonb equality: undefined keys, key order)', () => {
    const bad = { warn_when: 'reading.value >', alert: { when: exprOfLength(1001), for: '0m' }, threshold: 3 };
    // Other keys change, or an undefined key appears (jsonb does not store it), or key order differs: nothing to check.
    expect(deviceConfigIssues({ ...bad, threshold: 4 }, bad)).toEqual([]);
    expect(deviceConfigIssues({ ...bad, threshold: undefined }, bad)).toEqual([]);
    expect(deviceConfigIssues({ alert: { for: '0m', when: bad.alert.when }, warn_when: bad.warn_when }, bad)).toEqual([]);
    // Only the changed field is checked.
    expect(deviceConfigIssues({ ...bad, warn_when: 'reading.value <' }, bad)).toEqual([{ path: 'config.warn_when', message: 'Expression invalide.' }]);
    expect(deviceConfigIssues({ ...bad, alert: { ...bad.alert, for: '5m' } }, bad)).toEqual([]);
    expect(deviceConfigIssues({ ...bad, alert: { ...bad.alert, when: exprOfLength(1002) } }, bad)).toEqual([
      { path: 'config.alert.when', message: 'Expression trop longue (1000 caractères au plus).' },
    ]);
    expect(deviceConfigIssues({ alert: 'x' }, { alert: 'x' })).toEqual([]);
    expect(deviceConfigIssues({ alert: 'y' }, { alert: 'x' })).toEqual([{ path: 'config.alert', message: 'Règle d’alerte attendue (objet).' }]);
    // Stored config not an object (or unknown): everything is checked.
    expect(deviceConfigIssues(bad, 'x')).toHaveLength(2);
    expect(deviceConfigIssues(bad, undefined)).toHaveLength(2);
  });

  it('rethrows an unexpected (non language) error instead of hiding it', () => {
    jest.isolateModules(() => {
      jest.doMock('../params/expr', () => ({
        ...jest.requireActual('../params/expr'),
        parse: () => {
          throw new TypeError('bug');
        },
      }));
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const m = require('./device-config') as typeof import('./device-config');
      expect(() => m.deviceExprIssue('reading.value > 1')).toThrow(TypeError);
    });
    jest.dontMock('../params/expr');
  });

  it('checks warn_when and alert.when, ignores absent or null fields', () => {
    expect(deviceConfigIssues({})).toEqual([]);
    expect(deviceConfigIssues({ threshold: 32, auto_journal: true })).toEqual([]);
    expect(deviceConfigIssues({ warn_when: null, alert: null })).toEqual([]);
    expect(deviceConfigIssues({ alert: { for: '15m' } })).toEqual([]);
    expect(deviceConfigIssues({ warn_when: 'reading.value > 31', alert: { when: 'reading.value < 10', for: '15m', severity: 'critique' } })).toEqual([]);
    expect(deviceConfigIssues({ warn_when: exprOfLength(1001), alert: { when: 'reading.value <' } })).toEqual([
      { path: 'config.warn_when', message: 'Expression trop longue (1000 caractères au plus).' },
      { path: 'config.alert.when', message: 'Expression invalide.' },
    ]);
  });

  it('refuses a config or an alert that is not an object', () => {
    expect(deviceConfigIssues(null)).toEqual([{ path: 'config', message: 'Configuration attendue (objet).' }]);
    expect(deviceConfigIssues([])).toEqual([{ path: 'config', message: 'Configuration attendue (objet).' }]);
    expect(deviceConfigIssues('x')).toEqual([{ path: 'config', message: 'Configuration attendue (objet).' }]);
    expect(deviceConfigIssues({ alert: 'reading.value > 1' })).toEqual([{ path: 'config.alert', message: 'Règle d’alerte attendue (objet).' }]);
    expect(deviceConfigIssues({ alert: ['reading.value > 1'] })).toEqual([{ path: 'config.alert', message: 'Règle d’alerte attendue (objet).' }]);
  });

  it('assertDeviceConfig raises a 422 VALIDATION_ERROR with the fields', () => {
    expect(() => assertDeviceConfig({ warn_when: 'reading.value > 31' })).not.toThrow();
    const e = errorOf(() => assertDeviceConfig({ alert: { when: exprOfLength(1001) } }));
    expect(e.getStatus()).toBe(422);
    expect(e.getResponse()).toEqual({
      error: { code: 'VALIDATION_ERROR', message: 'Règle du capteur invalide', fields: { 'config.alert.when': 'Expression trop longue (1000 caractères au plus).' } },
    });
  });
});

describe('DeviceConfigSubscriber (every ORM write of devices)', () => {
  const sub = new DeviceConfigSubscriber();
  const ins = (entity: unknown) => ({ entity }) as unknown as InsertEvent<Device>;
  const upd = (entity: unknown, databaseEntity?: unknown) => ({ entity, databaseEntity }) as unknown as UpdateEvent<Device>;

  it('listens to Device', () => {
    expect(sub.listenTo()).toBe(Device);
  });

  it('refuses an insert or an update carrying an invalid config', () => {
    expect(() => sub.beforeInsert(ins({ config: { warn_when: exprOfLength(1001) } }))).toThrow(AppError);
    expect(() => sub.beforeUpdate(upd({ config: { alert: { when: 'reading.value >' } } }))).toThrow(AppError);
    expect(() => sub.beforeInsert(ins({ config: null }))).toThrow(AppError);
  });

  it('lets through valid configs and writes that do not carry config', () => {
    expect(() => sub.beforeInsert(ins({ config: { warn_when: exprOfLength(1000) } }))).not.toThrow();
    expect(() => sub.beforeInsert(ins({ name: 'x' }))).not.toThrow();
    expect(() => sub.beforeUpdate(upd({ last_value: 3, config: undefined }))).not.toThrow();
    expect(() => sub.beforeUpdate(upd(undefined))).not.toThrow();
  });

  it('save of a row whose config is unchanged (old invalid sensor) is not checked; a changed config is', () => {
    const bad = { warn_when: 'reading.value >' };
    expect(() => sub.beforeUpdate(upd({ config: { ...bad }, last_value: 3 }, { config: { ...bad }, last_value: 2 }))).not.toThrow();
    expect(() => sub.beforeUpdate(upd({ config: { warn_when: 'reading.value <' } }, { config: bad }))).toThrow(AppError);
    expect(() => sub.beforeUpdate(upd({ config: { ...bad, threshold: undefined } }, { config: bad }))).not.toThrow();
    expect(() => sub.beforeUpdate(upd({ config: () => "config || '{}'::jsonb" }))).toThrow(AppError);
  });

  it('registers once per DataSource', () => {
    const ds = { subscribers: [] as unknown[] } as unknown as DataSource;
    registerDeviceConfigGuard(ds);
    registerDeviceConfigGuard(ds);
    expect(ds.subscribers).toHaveLength(1);
    expect(ds.subscribers[0]).toBeInstanceOf(DeviceConfigSubscriber);
  });
});
