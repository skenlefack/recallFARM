import { createHash, timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { Errors } from '../common/errors';

/** Constant-time comparison: the SHA-256 digests (32 bytes each) are compared, so neither content nor length leaks. */
export function safeEqual(a: string, b: string): boolean {
  return timingSafeEqual(createHash('sha256').update(a).digest(), createHash('sha256').update(b).digest());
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
