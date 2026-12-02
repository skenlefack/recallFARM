import { isDeepStrictEqual } from 'util';
import type { DataSource, EntitySubscriberInterface, InsertEvent, UpdateEvent } from 'typeorm';
import { Errors } from '../common/errors';
import { Device } from '../database/entities';
import { collectCalls, EXPR_MAX_SOURCE_LENGTH, ExprError, isKnownFunction, parse } from '../params/expr';

/**
 * Longest source of an expression, in UTF-16 code units (`String.length`): rule of the language (Q-PAR-WF-03, EXPRESSIONS.md
 * §Budget). Checked here at WRITE time so a sensor rule the engine would refuse (`budget`) is never stored: such a rule would
 * otherwise never fire, silently (Q-PAR-WF-05 (e)).
 */
export const DEVICE_EXPR_MAX_LENGTH = EXPR_MAX_SOURCE_LENGTH;

/** Fields of `devices.config` evaluated by the expression language (AlertsService.deviceRule / live). */
export const DEVICE_EXPR_FIELDS = ['warn_when', 'alert.when'] as const;

export interface DeviceConfigIssue {
  /** Path in the payload, e.g. `config.alert.when`. */
  path: string;
  /** Short French message, shown as is. */
  message: string;
}

function at(cfg: Record<string, unknown>, dotted: string): unknown {
  let cur: unknown = cfg;
  for (const k of dotted.split('.')) {
    if (cur === null || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

/** Problem of one expression source, or null when the language parses it (unknown functions included). */
export function deviceExprIssue(src: unknown): string | null {
  if (typeof src !== 'string') return 'Expression attendue (texte).';
  if (src.length > DEVICE_EXPR_MAX_LENGTH) return `Expression trop longue (${DEVICE_EXPR_MAX_LENGTH} caractères au plus).`;
  try {
    for (const fn of collectCalls(parse(src))) {
      if (!isKnownFunction(fn)) return `Fonction inconnue : ${fn}.`;
    }
  } catch (e) {
    // RangeError: stack exhausted by a deeply nested source (the evaluator maps it the same way, evaluator.ts `evaluate`).
    if (e instanceof ExprError || e instanceof RangeError) return 'Expression invalide.';
    throw e;
  }
  return null;
}

/** Message when `config` is written by a SQL expression (QueryBuilder `.set({ config: () => '...' })`): not checkable. */
export const DEVICE_CONFIG_SQL_MESSAGE = 'Expression SQL interdite sur la configuration du capteur.';

const isPlainObject = (x: unknown): x is Record<string, unknown> => x !== null && typeof x === 'object' && !Array.isArray(x);

/** Same JSON once stored (jsonb drops `undefined` keys and ignores key order). */
function sameJson(a: unknown, b: unknown): boolean {
  const norm = (x: unknown) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
  return isDeepStrictEqual(norm(a), norm(b));
}

/**
 * Issues of a sensor `config`. `alert` must be an object when present; absent or null fields are not checked (the pack
 * sensor_profile default applies). `config` itself must be an object. With `previous` (the stored config, when known), only the
 * checked fields that CHANGE are checked: an old sensor whose rule is invalid can still be saved with its other keys modified.
 */
export function deviceConfigIssues(config: unknown, previous?: unknown): DeviceConfigIssue[] {
  if (typeof config === 'function') return [{ path: 'config', message: DEVICE_CONFIG_SQL_MESSAGE }];
  if (!isPlainObject(config)) return [{ path: 'config', message: 'Configuration attendue (objet).' }];
  const prev = isPlainObject(previous) ? previous : undefined;
  const changed = (path: string) => prev === undefined || !sameJson(at(config, path), at(prev, path));
  const out: DeviceConfigIssue[] = [];
  if (changed('alert') && config.alert !== undefined && config.alert !== null && !isPlainObject(config.alert)) {
    out.push({ path: 'config.alert', message: 'Règle d’alerte attendue (objet).' });
  }
  for (const f of DEVICE_EXPR_FIELDS) {
    const v = at(config, f);
    if (v === undefined || v === null || !changed(f)) continue;
    const m = deviceExprIssue(v);
    if (m) out.push({ path: `config.${f}`, message: m });
  }
  return out;
}

/** 422 VALIDATION_ERROR (fields = path -> message) when the sensor config holds an invalid expression. */
export function assertDeviceConfig(config: unknown, previous?: unknown): void {
  const issues = deviceConfigIssues(config, previous);
  if (issues.length) throw Errors.validation(Object.fromEntries(issues.map((i) => [i.path, i.message])), 'Règle du capteur invalide');
}

/**
 * Guard on EVERY ORM write of `devices` (insert, insert of an array, update, QueryBuilder update, save, upsert, inside a
 * transaction or not: seed, import, future device routes), whichever module writes. A write that does not carry `config` is not
 * checked. On a `save` (stored row known), only the checked fields that change are checked: an already stored invalid sensor
 * stays readable and updatable on its other columns and keys. Telemetry ingestion never writes `config` (targeted update).
 *
 * Bypasses, forbidden in src/ by `device-config.static.spec.ts`: raw SQL writing `devices.config` (`ds.query('UPDATE devices
 * SET config ...')`) and a QueryBuilder with `.callListeners(false)` (subscribers are skipped). A SQL expression as value
 * (`.set({ config: () => '...' })`) cannot be checked: it is refused (DEVICE_CONFIG_SQL_MESSAGE).
 */
export class DeviceConfigSubscriber implements EntitySubscriberInterface<Device> {
  listenTo() {
    return Device;
  }

  beforeInsert(event: InsertEvent<Device>): void {
    const row = event.entity as Partial<Device> | undefined;
    if (carriesConfig(row)) assertDeviceConfig(row.config);
  }

  beforeUpdate(event: UpdateEvent<Device>): void {
    const row = event.entity as Partial<Device> | undefined;
    if (!carriesConfig(row)) return;
    const stored = event.databaseEntity as Partial<Device> | undefined;
    assertDeviceConfig(row.config, stored ? stored.config : undefined);
  }
}

function carriesConfig(row: Partial<Device> | undefined): row is Partial<Device> & { config: unknown } {
  return !!row && typeof row === 'object' && 'config' in row && row.config !== undefined;
}

/**
 * Registers the guard once on the DataSource (idempotent: skipped when an instance is already there, e.g. once
 * `subscribers: [DeviceConfigSubscriber]` is declared in dataSourceOptions, requested in docs/plan/requests.md).
 */
export function registerDeviceConfigGuard(ds: Pick<DataSource, 'subscribers'>): void {
  if (!ds.subscribers.some((s) => s instanceof DeviceConfigSubscriber)) ds.subscribers.push(new DeviceConfigSubscriber());
}
