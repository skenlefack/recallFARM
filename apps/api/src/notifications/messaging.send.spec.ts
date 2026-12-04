/**
 * MessagingService.sendWith with the new send outcomes (revue P1.3): pending (202) and unknown outcomes are
 * journaled and counted apart, the run options (deadline, throttled connectors) reach the provider, and
 * canStart refuses a send that could not end before the caller's deadline.
 */
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OutboundMessage } from '../database/entities';
import { MetricsService } from '../metrics/metrics.service';
import { MessagingService } from './messaging.service';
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

function service(sms: SmsProvider, whatsapp: SmsProvider = new StubProvider('wa', { status: 'envoye' })) {
  const saved: Array<Partial<OutboundMessage>> = [];
  const deleted: unknown[] = [];
  const repo = {
    delete: async (id: unknown) => void deleted.push(id),
    create: (x: Partial<OutboundMessage>) => ({ ...x }),
    save: async (x: Partial<OutboundMessage>) => {
      x.id ??= '6b1f2d4e-0a3c-4b5d-8e7f-9a0b1c2d3e4f';
      saved.push({ ...x });
      return x;
    },
  };
  const ds = { manager: { getRepository: () => repo } } as unknown as DataSource;
  const metrics = new MetricsService(ds);
  return { svc: new MessagingService(ds, sms, whatsapp, metrics), saved, metrics, deleted };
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
