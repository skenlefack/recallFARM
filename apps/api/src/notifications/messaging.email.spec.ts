/**
 * MessagingService.send with channel "email" (decision PO 2026-12-06, codes de connexion par e-mail): journaled in
 * outbound_messages like an SMS (row first, our id as idempotency key, outcome stored), sensitive body never stored with a real
 * adapter, address never logged in clear, counted in rf_email_sent_total, and closed "echoue" without an adapter or a destination.
 */
import { Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { OutboundMessage } from '../database/entities';
import { MetricsService } from '../metrics/metrics.service';
import { MessagingService } from './messaging.service';
import { EmailMessage, EmailProvider, SendOptions, SendResult, SimulatorEmailProvider, SmsProvider } from './providers';

class StubEmail implements EmailProvider {
  readonly calls: Array<{ message: EmailMessage; opts?: SendOptions }> = [];
  constructor(
    readonly name: string,
    private readonly result: SendResult,
    readonly storesBody = false,
  ) {}
  async send(message: EmailMessage, opts?: SendOptions): Promise<SendResult> {
    this.calls.push({ message, opts });
    return this.result;
  }
}

const SMS: SmsProvider = {
  name: 'sms-stub',
  storesBody: false,
  send: async () => {
    throw new Error('aucun SMS ne doit partir pour un e-mail');
  },
};

function service(email?: EmailProvider, o: { stored?: Partial<OutboundMessage>[]; claimable?: string[] } = {}) {
  const saved: Array<Partial<OutboundMessage>> = [];
  const repo = {
    delete: async () => undefined,
    findOne: async ({ where }: { where: { id: string } }) => (o.stored ?? []).find((r) => r.id === where.id) ?? null,
    create: (x: Partial<OutboundMessage>) => ({ ...x }),
    save: async (x: Partial<OutboundMessage>) => {
      x.id ??= '0d7c3a52-8f1e-4b6a-9c2d-3e4f5a6b7c8d';
      saved.push({ ...x });
      return x;
    },
  };
  const query = async (_sql: string, params: unknown[]) => ((o.claimable ?? []).includes(params[0] as string) ? [[{ id: params[0] }], 1] : [[], 0]);
  const ds = { manager: { getRepository: () => repo, query } } as unknown as DataSource;
  const metrics = new MetricsService(ds);
  return { svc: new MessagingService(ds, SMS, SMS, metrics, email), saved, metrics };
}

async function emailCounter(metrics: MetricsService, provider: string, status: string): Promise<number> {
  const m = await metrics.emailSent.get();
  return m.values.find((v) => v.labels.provider === provider && v.labels.status === status)?.value ?? -1;
}

const ADDRESS = 'serge.k@mail-exemple.cm';
const OTP = {
  channel: 'email' as const,
  phone: '+237690000001',
  email: ADDRESS,
  subject: 'Votre code RecallFarm',
  text: 'RecallFarm : votre code de connexion est 482913.',
  template_code: 'otp_email',
  user_id: '11111111-2222-4333-8444-555555555555',
  sensitive: true,
};

describe('MessagingService: e-mail channel', () => {
  let logs: jest.SpyInstance[];
  const lines = () => logs.flatMap((s) => s.mock.calls.map((c: unknown[]) => String(c[0])));
  beforeEach(() => {
    logs = (['log', 'warn', 'error', 'debug'] as const).map((m) => jest.spyOn(Logger.prototype, m).mockImplementation(() => undefined));
  });
  afterEach(() => logs.forEach((s) => s.mockRestore()));

  it('sends to the address with subject and text, our journal id as message_id; the row keeps the phone, never the body', async () => {
    const mail = new StubEmail('courriel', { status: 'envoye', provider_ref: 'pm-1' });
    const { svc, saved, metrics } = service(mail);
    const row = await svc.send(OTP);
    expect(mail.calls).toHaveLength(1);
    // The template code travels with the message: the adapter chooses the provider stream from it (IN-EM-01).
    expect(mail.calls[0].message).toEqual({ to: ADDRESS, subject: OTP.subject, text: OTP.text, template_code: 'otp_email' });
    expect(mail.calls[0].opts?.message_id).toBe(saved[0].id);
    expect(saved[0]).toMatchObject({ channel: 'email', recipient_phone: OTP.phone, recipient_user_id: OTP.user_id, template_code: 'otp_email', status: 'en_file', provider: 'courriel', body: null });
    expect(row).toMatchObject({ status: 'envoye', provider_ref: 'pm-1', error_code: null });
    expect(JSON.stringify(saved)).not.toContain(ADDRESS);
    expect(JSON.stringify(saved)).not.toContain('482913');
    expect(await emailCounter(metrics, 'courriel', 'sent')).toBe(1);
    expect(await emailCounter(metrics, 'courriel', 'failed')).toBe(0);
    expect(lines().join('\n')).not.toContain(ADDRESS);
  });

  it('starts every e-mail series of the adapter at 0', async () => {
    const { metrics } = service(new StubEmail('courriel', { status: 'envoye' }));
    for (const status of ['sent', 'pending', 'failed', 'unknown']) expect(await emailCounter(metrics, 'courriel', status)).toBe(0);
  });

  it('a refusal is stored with its code, counted failed, and keeps retryable (not a column)', async () => {
    const mail = new StubEmail('courriel', { status: 'echoue', error_code: 'http_422:300', error_message: 'Invalid To', retryable: false });
    const { svc, metrics } = service(mail);
    const row = await svc.send(OTP);
    expect(row).toMatchObject({ status: 'echoue', error_code: 'http_422:300', retryable: false, sent_at: null });
    expect(await emailCounter(metrics, 'courriel', 'failed')).toBe(1);
  });

  it('an unknown outcome is counted unknown and traced without the address', async () => {
    const mail = new StubEmail('courriel', { status: 'inconnu', error_code: 'http_409' });
    const { svc, metrics } = service(mail);
    expect((await svc.send(OTP)).status).toBe('inconnu');
    expect(await emailCounter(metrics, 'courriel', 'unknown')).toBe(1);
    expect(lines().some((l) => l.includes("d'issue inconnue"))).toBe(true);
    expect(lines().join('\n')).not.toContain(ADDRESS);
  });

  it('the simulator keeps the body (dev outbox) and logs the address masked only', async () => {
    const { svc, saved } = service(new SimulatorEmailProvider());
    const row = await svc.send(OTP);
    expect(row.status).toBe('envoye');
    expect(row.provider_ref).toMatch(/^SIMMAIL-[0-9a-f]{8}$/);
    expect(saved[0].body).toBe(OTP.text);
    expect(lines().join('\n')).not.toContain(ADDRESS);
    expect(lines().some((l) => l.includes('s***@m***.cm'))).toBe(true);
  });

  it('no e-mail adapter: nothing sent, the row is closed "echoue" (not_configured), error logged with the masked address', async () => {
    const { svc, saved } = service(undefined);
    const row = await svc.send(OTP);
    expect(row).toMatchObject({ status: 'echoue', error_code: 'not_configured', channel: 'email', body: null });
    expect(saved).toHaveLength(1);
    expect(lines().join('\n')).toContain('s***@m***.cm');
    expect(lines().join('\n')).not.toContain(ADDRESS);
  });

  it('no destination: nothing sent, closed "echoue" (invalid_recipient)', async () => {
    const mail = new StubEmail('courriel', { status: 'envoye' });
    const { svc } = service(mail);
    expect(await svc.send({ ...OTP, email: undefined })).toMatchObject({ status: 'echoue', error_code: 'invalid_recipient', provider: 'courriel' });
    expect(await svc.send({ ...OTP, email: 'pas-une-adresse' })).toMatchObject({ status: 'echoue', error_code: 'invalid_recipient' });
    expect(mail.calls).toHaveLength(0);
  });

  it('resend of an e-mail left "en_file": same journal id as message_id; nothing without an adapter', async () => {
    const id = '0d7c3a52-8f1e-4b6a-9c2d-3e4f5a6b7c8d';
    const stored = [{ id, channel: 'email', status: 'en_file' } as Partial<OutboundMessage>];
    const mail = new StubEmail('courriel', { status: 'envoye', provider_ref: 'pm-2' });
    const { svc } = service(mail, { stored, claimable: [id] });
    expect(await svc.resend(id, OTP)).toMatchObject({ status: 'envoye', provider_ref: 'pm-2' });
    expect(mail.calls[0].opts?.message_id).toBe(id);
    const none = service(undefined, { stored, claimable: [id] });
    expect(await none.svc.resend(id, OTP)).toBeNull();
  });
});
