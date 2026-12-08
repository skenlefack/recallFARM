import { DlrSpec } from './connector.types';
import { getString } from './template';

/** What a delivery report says, read through its connector mapping (ADR-002). */
export interface DlrReading<S extends string> {
  /** Provider reference (or our message id); undefined when absent or empty. */
  ref?: string;
  /** Value read for the status (first non-empty path), '' when none. */
  raw: string;
  /** Our status, only when `raw` is an own key of `status_map`. */
  status?: S;
  /** Short code read at `error`, when present. */
  error?: string;
}

/**
 * Reads a delivery report: the status is the first non-empty value of the `status` path(s); a value that is not an own key of
 * `status_map` (unlisted, or an inherited name such as "constructor") gives no status, so the report is acknowledged and ignored.
 */
export function readDeliveryReport<S extends string>(dlr: DlrSpec<S>, body: unknown): DlrReading<S> {
  const paths = Array.isArray(dlr.status) ? dlr.status : [dlr.status];
  let raw = '';
  for (const p of paths) {
    const v = getString(body, p);
    if (v !== undefined && v !== '') {
      raw = v;
      break;
    }
  }
  const ref = getString(body, dlr.ref);
  const error = dlr.error ? getString(body, dlr.error) : undefined;
  return {
    ...(ref !== undefined && ref !== '' ? { ref } : {}),
    raw,
    ...(Object.hasOwn(dlr.status_map, raw) ? { status: dlr.status_map[raw] } : {}),
    ...(error !== undefined && error !== '' ? { error } : {}),
  };
}
