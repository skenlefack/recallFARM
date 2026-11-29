import type { NextFunction, Request, Response } from 'express';
import type { MetricsService } from './metrics.service';

/** Route label: the Express route model (`/v1/farms/:id`), never the raw URL; no matched route (404, static docs) = "unmatched". */
export function routeLabel(req: Pick<Request, 'route'>): string {
  const p = (req.route as { path?: unknown } | undefined)?.path;
  return typeof p === 'string' && p ? p : 'unmatched';
}

/** Observes the duration of every response, including those refused by a guard or not routed. */
export function httpMetricsMiddleware(metrics: MetricsService) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const start = process.hrtime.bigint();
    res.once('finish', () => {
      const seconds = Number(process.hrtime.bigint() - start) / 1e9;
      metrics.httpDuration.observe({ method: req.method, route: routeLabel(req), status_code: String(res.statusCode) }, seconds);
    });
    next();
  };
}
