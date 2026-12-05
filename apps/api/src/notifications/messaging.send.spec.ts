/**
 * MessagingService.sendWith with the new send outcomes (revue P1.3): pending (202) and unknown outcomes are
 * journaled and counted apart, the run options (deadline, throttled connectors) reach the provider, and
 * canStart refuses a send that could not end before the caller's deadline.
 */
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OutboundMessage } from '../database/entities';
import { MetricsService } from '../metrics/metrics.service';
import { MessagingService, RESEND_AFTER_MS } from './messaging.service';
import { SendOptions, SendResult, SmsProvider } from './providers';

class StubProvider implements SmsProvider {
  readonly storesBody = false;
  readonly calls: Array<{ to: string; opts?: SendOptions }> = [];
  constructor(
    readonly name: string,
    private readonly result: SendResult,
    readonly attemptMs?: number,
  ) {}
  async send(to: string, _text: string, opts?: SendOptions): Promise<SendResult> {
    this.calls.push({ to, opts });
    return this.result;
  }
}

function service(
  sms: SmsProvider,
  whatsapp: SmsProvider = new StubProvider('wa', { status: 'envoye' }),
  o: { failDelete?: boolean; stored?: Partial<OutboundMessage>[]; claimable?: string[] } = {},
) {
  const saved: Array<Partial<OutboundMessage>> = [];
  const deleted: unknown[] = [];
  const queries: Array<{ sql: string; params: unknown[] }> = [];
  const repo = {
    delete: async (id: unknown) => {
      if (o.failDelete) throw new Error('connexion perdue');
      deleted.push(id);
    },
    findOne: async ({ where }: { where: { id: string } }) => (o.stored ?? []).find((r) => r.id === where.id) ?? null,
    create: (x: Partial<OutboundMessage>) => ({ ...x }),
    save: async (x: Partial<OutboundMessage>) => {
      x.id ??= '6b1f2d4e-0a3c-4b5d-8e7f-9a0b1c2d3e4f';
      saved.push({ ...x });
      return x;
    },
  };
  // The claim UPDATE ... RETURNING answers [rows, count] like pg through TypeORM; the database decides the age.
  const query = async (sql: string, params: unknown[]) => {
    queries.push({ sql, params });
    const id = params[0] as string;
    return (o.claimable ?? []).includes(id) ? [[{ id }], 1] : [[], 0];
  };
  const ds = { manager: { getRepository: () => repo, query } } as unknown as DataSource;
  const metrics = new MetricsService(ds);
  return { svc: new MessagingService(ds, sms, whatsapp, metrics), saved, metrics, deleted, queries };
}

async function counter(metrics: MetricsService, provider: string, status: string): Promise<number> {
  const m = await metrics.smsSent.get();
  return m.values.find((v) => v.labels.provider === provider && v.labels.status === status)?.value ?? -1;
}

const INPUT = { channel: 'sms' as const, phone: '+237690000001', text: 'Rappel', template_code: 'rappel_sms' };

describe('MessagingService: pending, unknown outcome, run options', () => {
  let warn: jest.SpyInstance;
  beforeEach(() => {
    warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => warn.mockRestore());

  it('starts every SMS series at 0, pending and unknown included', async () => {
    const { metrics } = service(new StubProvider('prov', { status: 'envoye' }));
    for (const status of ['sent', 'pending', 'failed', 'unknown']) expect(await counter(metrics, 'prov', status)).toBe(0);
  });

  it('a 202 pending send is journaled "envoye", counted pending (not sent) and traced in the logs (M1)', async () => {
    const p = new StubProvider('prov', { status: 'envoye', provider_ref: 'req-9', pending: true });
    const { svc, saved, metrics } = service(p);
    const row = await svc.sendWith(p, INPUT);
    expect(row).toMatchObject({ status: 'envoye', provider_ref: 'req-9', error_code: null });
    expect(saved.at(-1)?.sent_at).toBeInstanceOf(Date);
    expect(await counter(metrics, 'prov', 'pending')).toBe(1);
    expect(await counter(metrics, 'prov', 'sent')).toBe(0);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('accepte en attente (ref req-9)'));
    // No phone number in the trace.
    expect(warn.mock.calls.flat().join(' ')).not.toContain('+237690000001');
  });

  it('an unknown outcome is journaled "inconnu" without sent_at nor cost, counted unknown and traced', async () => {
    const p = new StubProvider('prov', { status: 'inconnu', error_code: 'http_409:X', retryable: false, cost_minor: 5, currency: 'XAF' });
    const { svc, metrics } = service(p);
    const row = await svc.sendWith(p, INPUT);
    expect(row).toMatchObject({ status: 'inconnu', error_code: 'http_409:X', sent_at: null, cost_minor: null, currency: null });
    expect(await counter(metrics, 'prov', 'unknown')).toBe(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("d'issue inconnue (http_409:X)"));
  });

  it('passes the deadline and the throttled set of the run, with the journal id as message_id', async () => {
    const p = new StubProvider('prov', { status: 'echoue', error_code: 'http_503', retryable: true });
    const { svc, metrics } = service(p);
    const throttled = new Set<string>();
    const row = await svc.send(INPUT, { deadline: 123, throttled });
    expect(p.calls[0].opts).toEqual({ deadline: 123, throttled, message_id: row.id });
    expect(await counter(metrics, 'prov', 'failed')).toBe(1);
  });

  it('canStart: a first attempt plus a 2 s margin must end before the deadline, per channel (m-1)', () => {
    const { svc } = service(new StubProvider('prov', { status: 'envoye' }, 8000), new StubProvider('wa', { status: 'envoye' }));
    expect(svc.canStart('sms', 10_000, 0)).toBe(true);
    expect(svc.canStart('sms', 10_000, 1)).toBe(false);
    // A provider without network call (simulator): only the margin.
    expect(svc.canStart('whatsapp', 10_000, 8000)).toBe(true);
    expect(svc.canStart('whatsapp', 10_000, 8001)).toBe(false);
  });

  it('a send stopped by the provider guard (deadline) leaves no journal row and is returned "reporte", not counted (m-1)', async () => {
    const p = new StubProvider('prov', { status: 'echoue', error_code: 'deadline', retryable: true });
    const { svc, metrics, deleted } = service(p);
    const row = await svc.sendWith(p, INPUT, { deadline: 1 });
    expect(row.status).toBe('reporte');
    expect(deleted).toEqual([row.id]);
    for (const status of ['sent', 'pending', 'failed', 'unknown']) expect(await counter(metrics, 'prov', status)).toBe(0);
  });

  it('if the "deadline" row cannot be deleted, the error is logged and the row is closed "echoue" / deadline (mn-1)', async () => {
    const error = jest.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    const p = new StubProvider('prov', { status: 'echoue', error_code: 'deadline', retryable: true });
    const { svc, saved } = service(p, undefined, { failDelete: true });
    const row = await svc.sendWith(p, INPUT, { deadline: 1 });
    expect(row).toMatchObject({ status: 'echoue', error_code: 'deadline', retryable: true });
    expect(saved.at(-1)).toMatchObject({ status: 'echoue', error_code: 'deadline' });
    expect(error).toHaveBeenCalledWith(expect.stringContaining('ligne non supprimee : connexion perdue'));
    error.mockRestore();
  });

  it('the result carries retryable from the provider (MB-2), not when the provider says nothing', async () => {
    const temp = new StubProvider('prov', { status: 'echoue', error_code: 'http_429', retryable: true });
    expect((await service(temp).svc.sendWith(temp, INPUT)).retryable).toBe(true);
    const silent = new StubProvider('prov', { status: 'echoue', error_code: 'http_503' });
    expect((await service(silent).svc.sendWith(silent, INPUT)).retryable).toBeUndefined();
  });

  it('resend: claims the row atomically on the database clock (en_file, older than budget + 5 s), then sends with THE SAME id (MB-1, mn-A, mn-B)', async () => {
    const p = new StubProvider('prov', { status: 'envoye', provider_ref: 'R' });
    const stored = [{ id: 'old-row-id', status: 'en_file', channel: 'sms' }];
    const { svc, queries } = service(p, undefined, { stored, claimable: ['old-row-id'] });
    const throttled = new Set<string>();
    const row = await svc.resend('old-row-id', INPUT, { deadline: 99, throttled });
    expect(queries).toHaveLength(1);
    expect(queries[0].sql).toMatch(/UPDATE outbound_messages SET queued_at = now\(\)\s+WHERE id = \$1 AND status = 'en_file' AND queued_at < now\(\) - make_interval\(secs => \$2\)\s+RETURNING id/);
    expect(queries[0].params).toEqual(['old-row-id', (RESEND_AFTER_MS / 1000)]);
    expect(RESEND_AFTER_MS).toBe(35_000);
    expect(p.calls).toEqual([{ to: INPUT.phone, opts: { deadline: 99, throttled, message_id: 'old-row-id' } }]);
    expect(row).toMatchObject({ id: 'old-row-id', status: 'envoye', provider_ref: 'R' });
  });

  it('resend: a row not claimed (recent, already handled, or claimed by another pass) sends nothing and returns null (mn-A)', async () => {
    const p = new StubProvider('prov', { status: 'envoye' });
    const { svc } = service(p, undefined, { stored: [{ id: 'recent', status: 'en_file', channel: 'sms' }] });
    expect(await svc.resend('recent', INPUT)).toBeNull();
    expect(await svc.resend('missing', INPUT)).toBeNull();
    expect(p.calls).toEqual([]);
  });

  it('resend: a claimed row that vanished before it is read sends nothing; a claimed push row is closed "envoye"', async () => {
    const p = new StubProvider('prov', { status: 'envoye' });
    const { svc } = service(p, undefined, { stored: [{ id: 'push', status: 'en_file', channel: 'push', provider_ref: null }], claimable: ['gone', 'push'] });
    expect(await svc.resend('gone', INPUT)).toBeNull();
    expect(await svc.resend('push', { ...INPUT, channel: 'push' })).toMatchObject({ id: 'push', status: 'envoye', provider_ref: 'app' });
    expect(p.calls).toEqual([]);
  });

  it('countDeferred adds to rf_notifications_deferred_total only for a positive count', async () => {
    const { svc, metrics } = service(new StubProvider('prov', { status: 'envoye' }));
    svc.countDeferred('rappels', 'lost', 0);
    svc.countDeferred('escalade', 'next_pass', 3);
    const values = (await metrics.notificationsDeferred.get()).values;
    const v = (source: string, outcome: string) => values.find((x) => x.labels.source === source && x.labels.outcome === outcome)?.value;
    expect(v('rappels', 'lost')).toBe(0);
    expect(v('escalade', 'next_pass')).toBe(3);
  });
});
