import type { NextFunction, Request, Response } from 'express';
import type { MetricsService } from './metrics.service';

/** Route label: the Express route model (`/v1/farms/:id`), never the raw URL; no matched route (404, static docs) = "unmatched". */
export function routeLabel(req: Pick<Request, 'route'>): string {
  const p = (req.route as { path?: unknown } | undefined)?.path;
  return typeof p === 'string' && p ? p : 'unmatched';
}

/** Status recorded for a client that went away before the end of the response (nginx convention). */
export const CLIENT_CLOSED = '499';

/**
 * Observes the duration of every response, including those refused by a guard or not routed, and the requests the client
 * abandoned (slow 2G push cut off): they are the slow tail of the latency, counted once, as status_code "499".
 */
export function httpMetricsMiddleware(metrics: MetricsService) {
  return (req: Request, res: Response, next: NextFunction): void => {
    // Only the API (/v1): scanners and robots hitting other paths are not part of the SLO denominators.
    if (!/^\/v1(\/|\?|$)/i.test(req.originalUrl ?? req.url ?? '')) return next();
    const start = process.hrtime.bigint();
    let done = false;
    const record = (status: string) => {
      if (done) return;
      done = true;
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      metrics.httpDuration.observe({ method: req.method, route: routeLabel(req), status_code: status }, seconds);
    };
    res.once('finish', () => record(String(res.statusCode)));
    res.once('close', () => record(res.writableFinished ? String(res.statusCode) : CLIENT_CLOSED));
    next();
  };
}
