import { EventEmitter } from 'events';
import type { DataSource } from 'typeorm';
import { AppError } from '../common/errors';
import { routeLabel, httpMetricsMiddleware } from './http-metrics.middleware';
import { assertMetricsAccess, safeEqual } from './metrics.access';
import { MetricsService } from './metrics.service';

const req = (headers: Record<string, string> = {}) => ({ headers }) as never;
const code = (fn: () => void): string | null => {
  try {
    fn();
    return null;
  } catch (e) {
    return (e as AppError).code;
  }
};

describe('metrics : acces (ADR-010)', () => {
  it('safeEqual : egalite exacte, longueurs differentes refusees', () => {
    expect(safeEqual('abc', 'abc')).toBe(true);
    expect(safeEqual('abc', 'abd')).toBe(false);
    expect(safeEqual('abc', 'abcd')).toBe(false);
    expect(safeEqual('', '')).toBe(true);
  });

  it('jeton defini : Bearer exact obligatoire', () => {
    const cfg = { metricsToken: 's3cret' };
    expect(code(() => assertMetricsAccess(req({ authorization: 'Bearer s3cret' }), cfg))).toBeNull();
    expect(code(() => assertMetricsAccess(req({ authorization: 'Bearer faux' }), cfg))).toBe('UNAUTHENTICATED');
    expect(code(() => assertMetricsAccess(req({ authorization: 's3cret' }), cfg))).toBe('UNAUTHENTICATED');
    expect(code(() => assertMetricsAccess(req(), cfg))).toBe('UNAUTHENTICATED');
  });

  it('sans jeton (developpement, tests) : ouvert', () => {
    expect(code(() => assertMetricsAccess(req(), { metricsToken: '' }))).toBeNull();
  });
});

describe('metrics : histogramme HTTP', () => {
  it('route = modele, unmatched sinon', () => {
    expect(routeLabel({ route: { path: '/v1/farms/:id' } } as never)).toBe('/v1/farms/:id');
    expect(routeLabel({} as never)).toBe('unmatched');
    expect(routeLabel({ route: { path: /x/ } } as never)).toBe('unmatched');
  });

  it('observe a la fin de la reponse avec methode, modele de route et statut', async () => {
    const m = new MetricsService({} as DataSource);
    const res = Object.assign(new EventEmitter(), { statusCode: 201 });
    const next = jest.fn();
    httpMetricsMiddleware(m)({ method: 'POST', route: { path: '/v1/sync/push' } } as never, res as never, next);
    expect(next).toHaveBeenCalled();
    res.emit('finish');
    const text = await m.registry.metrics();
    expect(text).toContain('http_request_duration_seconds_count{method="POST",route="/v1/sync/push",status_code="201"} 1');
    expect(text).toContain('le="0.05"');
    expect(text).toContain('le="10"');
  });
});

describe('metrics : requete abandonnee par le client (M3)', () => {
  it('close sans finish = status 499, compte une seule fois ; finish puis close = un seul point', async () => {
    const m = new MetricsService({} as DataSource);
    const mw = httpMetricsMiddleware(m);
    const aborted = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: false });
    mw({ method: 'POST', route: { path: '/v1/sync/push' } } as never, aborted as never, jest.fn());
    aborted.emit('close');
    aborted.emit('close');
    const done = Object.assign(new EventEmitter(), { statusCode: 200, writableFinished: true });
    mw({ method: 'GET', route: { path: '/v1/ready' } } as never, done as never, jest.fn());
    done.emit('finish');
    done.emit('close');
    const t = await m.registry.metrics();
    expect(t).toContain('http_request_duration_seconds_count{method="POST",route="/v1/sync/push",status_code="499"} 1');
    expect(t).toContain('http_request_duration_seconds_count{method="GET",route="/v1/ready",status_code="200"} 1');
  });
});

describe('metrics : jauges calculees a la collecte', () => {
  const ds = (impl: (sql: string) => unknown) =>
    ({ transaction: async (fn: (m: unknown) => unknown) => fn({ query: async (sql: string) => (sql.startsWith('SET LOCAL') ? [] : impl(sql)) }) }) as unknown as DataSource;

  it('profondeur et age par canal, canaux vides a 0, age du paiement', async () => {
    const m = new MetricsService(
      ds((sql) => (sql.includes('outbound_messages') ? [{ channel: 'sms', depth: '3', oldest: '120.5' }, { channel: 'autre', depth: '1', oldest: '1' }] : [{ age: '42' }])),
    );
    const t = await m.render();
    expect(t).toContain('rf_outbound_queue_depth{channel="sms"} 3');
    expect(t).toContain('rf_outbound_queue_depth{channel="whatsapp"} 0');
    expect(t).toContain('rf_outbound_queue_depth{channel="autre"} 1');
    expect(t).toContain('rf_outbound_oldest_pending_seconds{channel="sms"} 120.5');
    expect(t).toContain('rf_payments_pending_webhook_oldest_seconds 42');
    expect(m.contentType()).toBe('text/plain; version=0.0.4; charset=utf-8');
  });

  it('echec SQL : series absentes (jamais un faux 0), la collecte continue', async () => {
    const m = new MetricsService({ transaction: async () => { throw new Error('statement timeout'); } } as unknown as DataSource);
    await m.render();
    const t = await m.render(); // the counter of a collection is visible from the next scrape
    expect(t).not.toMatch(/^rf_outbound_queue_depth\{/m);
    expect(t).toMatch(/^rf_payments_pending_webhook_oldest_seconds nan$/im);
    expect(t).toContain('rf_metrics_collect_failures_total{gauge="outbound_queue"} 1');
    expect(t).toContain('rf_metrics_collect_failures_total{gauge="payments_pending"} 1');
    expect(t).toContain('process_cpu_user_seconds_total');
  });

  it('payment sans ligne : 0', async () => {
    const m = new MetricsService(ds((sql) => (sql.includes('outbound_messages') ? [] : [])));
    expect(await m.render()).toContain('rf_payments_pending_webhook_oldest_seconds 0');
  });
});

describe('apps/api/.env.example : demarre en production', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });
  it('les valeurs de .env.example suffisent au demarrage en production (aucun secret requis ne manque)', () => {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const { readFileSync } = require('fs') as typeof import('fs');
    const text = readFileSync(`${__dirname}/../../.env.example`, 'utf8');
    const vars = Object.fromEntries(
      text
        .split(/\r?\n/)
        .map((l) => /^([A-Z][A-Z0-9_]*)=([^#\s]*)/.exec(l))
        .filter((m): m is RegExpExecArray => m !== null)
        .map((m) => [m[1], m[2]]),
    );
    expect(vars.METRICS_TOKEN).toBeDefined();
    for (const k of Object.keys(env)) if (/^(METRICS_|JWT_|PAYMENT_|NODE_ENV|OPENAPI_EXPORT)/.test(k)) delete process.env[k];
    Object.assign(process.env, vars, { NODE_ENV: 'production' });
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    expect(() => require('../config').loadConfig()).not.toThrow();
  });
});

describe('config : METRICS_TOKEN en production', () => {
  const env = { ...process.env };
  afterEach(() => {
    process.env = { ...env };
  });
  const prod = (token?: string) => {
    Object.assign(process.env, { NODE_ENV: 'production', JWT_ACCESS_SECRET: 'a', JWT_REFRESH_SECRET: 'b', PAYMENT_WEBHOOK_SECRET: 'c' });
    if (token === undefined) delete process.env.METRICS_TOKEN;
    else process.env.METRICS_TOKEN = token;
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    return () => require('../config').loadConfig();
  };
  it('refuse de demarrer sans jeton ou avec un jeton trop court, accepte un jeton de 16 caracteres', () => {
    expect(prod()).toThrow(/METRICS_TOKEN requis en production/);
    expect(prod('court')).toThrow(/METRICS_TOKEN requis/);
    expect(prod('                ')).toThrow(/METRICS_TOKEN requis/);
    expect(prod('0123456789abcdef')()).toMatchObject({ metricsToken: '0123456789abcdef' });
    // No bypass by OPENAPI_EXPORT for a real start.
    process.env.OPENAPI_EXPORT = 'true';
    expect(prod()).toThrow(/METRICS_TOKEN requis/);
  });
});
