import { isDeepStrictEqual } from 'util';
import type { DataSource, EntitySubscriberInterface, InsertEvent, UpdateEvent } from 'typeorm';
import { Errors } from '../common/errors';
import { Device } from '../database/entities';
import { collectCalls, ExprError, isKnownFunction, parse } from '../params/expr';

/**
 * Longest source of an expression, in UTF-16 code units (`String.length`): rule of the language (Q-PAR-WF-03, EXPRESSIONS.md
 * §Budget). Checked here at WRITE time so a sensor rule the engine would refuse (`budget`) is never stored: such a rule would
 * otherwise never fire, silently (Q-PAR-WF-05 (e)).
 */
export const DEVICE_EXPR_MAX_LENGTH = 1000;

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
    if (e instanceof ExprError) return 'Expression invalide.';
    throw e;
  }
  return null;
}

/**
 * Issues of a sensor `config`. `alert` must be an object when present; absent or null fields are not checked (the pack
 * sensor_profile default applies). `config` itself must be an object.
 */
export function deviceConfigIssues(config: unknown): DeviceConfigIssue[] {
  if (config === null || typeof config !== 'object' || Array.isArray(config)) return [{ path: 'config', message: 'Configuration attendue (objet).' }];
  const cfg = config as Record<string, unknown>;
  const out: DeviceConfigIssue[] = [];
  if (cfg.alert !== undefined && cfg.alert !== null && (typeof cfg.alert !== 'object' || Array.isArray(cfg.alert))) {
    out.push({ path: 'config.alert', message: 'Règle d’alerte attendue (objet).' });
  }
  for (const f of DEVICE_EXPR_FIELDS) {
    const v = at(cfg, f);
    if (v === undefined || v === null) continue;
    const m = deviceExprIssue(v);
    if (m) out.push({ path: `config.${f}`, message: m });
  }
  return out;
}

/** 422 VALIDATION_ERROR (fields = path -> message) when the sensor config holds an invalid expression. */
export function assertDeviceConfig(config: unknown): void {
  const issues = deviceConfigIssues(config);
  if (issues.length) throw Errors.validation(Object.fromEntries(issues.map((i) => [i.path, i.message])), 'Règle du capteur invalide');
}

/**
 * Guard on EVERY ORM write of `devices` (insert, update, save, upsert: seed, import, future device routes), whichever module
 * writes. A write that does not carry `config`, or a `save` whose config equals the stored one (telemetry ingestion saves the
 * whole loaded row), is not checked: an already stored invalid sensor stays readable, keeps receiving its readings and stays
 * updatable on its other columns; only a NEW config is checked. Raw SQL bypasses it (none writes config).
 */
export class DeviceConfigSubscriber implements EntitySubscriberInterface<Device> {
  listenTo() {
    return Device;
  }

  beforeInsert(event: InsertEvent<Device>): void {
    this.check(event.entity as Partial<Device> | undefined);
  }

  beforeUpdate(event: UpdateEvent<Device>): void {
    const row = event.entity as Partial<Device> | undefined;
    const stored = event.databaseEntity as Partial<Device> | undefined;
    if (row && stored && isDeepStrictEqual(row.config, stored.config)) return;
    this.check(row);
  }

  private check(row: Partial<Device> | undefined): void {
    if (row && typeof row === 'object' && 'config' in row && row.config !== undefined) assertDeviceConfig(row.config);
  }
}

/** Registers the guard once on the DataSource (idempotent: one instance per DataSource). */
export function registerDeviceConfigGuard(ds: Pick<DataSource, 'subscribers'>): void {
  if (!ds.subscribers.some((s) => s instanceof DeviceConfigSubscriber)) ds.subscribers.push(new DeviceConfigSubscriber());
}
