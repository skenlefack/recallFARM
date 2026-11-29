import { timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { Errors } from '../common/errors';

/** Constant-time comparison of two strings of any length (the length of the secret is not leaked either). */
export function safeEqual(a: string, b: string): boolean {
  const ha = Buffer.from(a);
  const hb = Buffer.from(b);
  const len = Math.max(ha.length, hb.length, 1);
  const pa = Buffer.alloc(len);
  const pb = Buffer.alloc(len);
  ha.copy(pa);
  hb.copy(pb);
  return timingSafeEqual(pa, pb) && ha.length === hb.length;
}

/**
 * Access rule of GET /v1/metrics (ADR-010): METRICS_TOKEN set = Bearer required (it is mandatory in production, the
 * configuration refuses to start without it); without a token (development, tests only) the endpoint is open.
 * The check lives in the handler: every spelling Express routes to it (`/v1/metrics/`, `/V1/Metrics`) goes through it.
 */
export function assertMetricsAccess(req: Pick<Request, 'headers'>, cfg: { metricsToken: string }): void {
  if (!cfg.metricsToken) return;
  const m = /^Bearer (.+)$/.exec(String(req.headers.authorization ?? ''));
  if (!m || !safeEqual(m[1], cfg.metricsToken)) throw Errors.unauthenticated('Jeton de métriques invalide');
}
