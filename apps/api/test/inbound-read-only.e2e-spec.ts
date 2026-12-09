/**
 * BE-05 (ADR-018 M-2, D-11 point 6, E16): the inbound channels have no HTTP user, so the read-only rule is applied by InboundService through ReadOnlyPolicy,
 * on the rights of the FARM written to. Real stack, simulator provider (no real SMS): generic routes /v1/inbound/{sms,ussd} and a declarative connector
 * (/v1/connectors/:name/{sms,ussd}). In read-only, "OK code" (SMS) and the USSD confirmation pass (action rappel_fait); the USSD mortality ends the session
 * with the short read-only text and writes nothing. With live rights (trial, paid) and with TRIAL_ENFORCEMENT=off, behaviour is unchanged.
 */
import { randomUUID } from 'crypto';
import { reloadConfig } from '../src/config';
import { EntitlementsService } from '../src/billing/entitlements.service';
import { READ_ONLY_COVERAGE } from '../src/billing/read-only/read-only.coverage';
import { READ_ONLY_INBOUND_DEFAULT } from '../src/notifications/inbound.service';
import { as, bootSecStack, SecStack, Who } from './sec-paiement-boot';

const CB = { 'x-callback-token': 'be05-callback' };
/** Inbound-only connector: outbound SMS stays on the simulator (SMS_PROVIDER unset), its send URL is never called. */
const PROVIDERS = {
  connectors: {
    rfagg: {
      base_url: 'http://127.0.0.1:9/v1',
      phone_format: 'e164_no_plus',
      inbound_auth: { type: 'header', name: 'x-callback-token', value: 'be05-callback' },
      sms: { send: { url: '/sms', body: { to: '{{to}}', message: '{{text}}' } }, inbound: { from: 'msisdn', text: 'content' } },
      ussd: { inbound: { session_id: 'sessionId', phone: 'phoneNumber', text: 'text' }, response: { type: 'text' } },
    },
  },
  routing: {},
};

let s: SecStack;
let ent: EntitlementsService;
let n = 0;
const DAY = 86_400_000;
const iso = (offsetMs: number) => new Date(Date.now() + offsetMs).toISOString();
const phone = () => `+23769150${String(++n).padStart(4, '0')}`;

const enforce = (v: 'on' | 'off') => {
  process.env.TRIAL_ENFORCEMENT = v;
  reloadConfig();
  ent.invalidateAll();
};
beforeAll(async () => {
  s = await bootSecStack({ DEFAULT_COUNTRY: 'CM', PROVIDERS_CONFIG: JSON.stringify(PROVIDERS) });
  ent = s.app.get(EntitlementsService);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_ENFORCEMENT;
  reloadConfig();
  await s?.close();
});
afterEach(() => enforce('off'));

const setSub = (userId: string, over: { status?: string; expires: string; trial?: boolean }) =>
  s.db.query(
    `INSERT INTO subscriptions (account_type, account_id, plan, period, status, trial_code, started_at, expires_at, grace_until)
     VALUES ('user', $1, 'pro', 'mensuel', $2, $3, now() - interval '30 days', $4, NULL)
     ON CONFLICT (account_type, account_id) DO UPDATE SET plan = 'pro', status = $2, trial_code = $3, expires_at = $4, grace_until = NULL`,
    [userId, over.status ?? (over.trial ? 'essai' : 'actif'), over.trial ? 'essai_standard' : null, over.expires],
  );

/** A farmer with a farm, a batch in progress and two open reminders (codes for SMS and USSD), created while the rights are live. */
async function farmer() {
  const tel = phone();
  const w: Who = await s.login(tel);
  await setSub(w.id, { expires: iso(30 * DAY) });
  const farmId = randomUUID();
  await s.http.post('/v1/farms').set(as(w)).send({ id: farmId, name: 'Ferme', speculations: ['volaille'], country: 'CM' }).expect(201);
  const batchId = randomUUID();
  const today = new Date().toISOString().slice(0, 10);
  await s.http.post(`/v1/farms/${farmId}/batches`).set(as(w)).send({ id: batchId, name: 'Lot BE05', start_date: today, initial_count: 50, species: 'poulet_chair' }).expect(201);
  const code = async () => {
    const short = `B${String(++n).padStart(4, '0')}`;
    const id = randomUUID();
    await s.db.query(
      `INSERT INTO reminders (id, farm_id, source_type, subject_ref, disease, kind, due_date, status, priority, short_code)
       VALUES ($1, $2, 'manuel', 'Lot BE05', 'newcastle', 'protocole', (now() AT TIME ZONE 'Africa/Douala')::date, 'a_venir', 'haute', $3)`,
      [id, farmId, short],
    );
    return { id, short };
  };
  return { w, tel, farmId, batchId, smsCode: await code(), ussdCode: await code() };
}
type Farmer = Awaited<ReturnType<typeof farmer>>;

const mortality = async (batchId: string) =>
  (await s.db.query(`SELECT COALESCE(SUM(mortality), 0)::int AS n FROM daily_logs WHERE subject_id = $1`, [batchId])).rows[0].n as number;
const reminder = async (id: string) => (await s.db.query(`SELECT status, confirmed_via FROM reminders WHERE id = $1`, [id])).rows[0];

/** Generic USSD: cumulative input, one hop per screen. */
async function genericUssd(tel: string, inputs: string[]): Promise<string> {
  const sid = `be05-${randomUUID()}`;
  let last = '';
  for (let i = 0; i <= inputs.length; i++) {
    last = (await s.http.post('/v1/inbound/ussd').send({ session_id: sid, phone: tel, text: inputs.slice(0, i).join('*') }).expect(200)).body.response;
  }
  return last;
}
/** Connector USSD (text response), same cumulative input. */
async function connectorUssd(tel: string, inputs: string[]): Promise<string> {
  const sid = `be05c-${randomUUID()}`;
  let last = '';
  for (let i = 0; i <= inputs.length; i++) {
    last = (await s.http.post('/v1/connectors/rfagg/ussd').set(CB).send({ sessionId: sid, phoneNumber: tel.slice(1), text: inputs.slice(0, i).join('*') }).expect(200)).text;
  }
  return last;
}

/** Mortality (menu 3, batch 1, 4 dead) and confirmation (menu 2, code) by USSD; "OK code" and a non-command text by SMS. */
async function exercise(f: Farmer, via: 'generic' | 'connector') {
  const ussd = via === 'generic' ? genericUssd : connectorUssd;
  const dead = await ussd(f.tel, ['3', '1', '4']);
  const confirm = await ussd(f.tel, ['2', f.ussdCode.short]);
  const sms =
    via === 'generic'
      ? (await s.http.post('/v1/inbound/sms').send({ from: f.tel, text: `OK ${f.smsCode.short}` }).expect(200)).body
      : (await s.http.post('/v1/connectors/rfagg/sms').set(CB).send({ msisdn: f.tel.slice(1), content: `ok ${f.smsCode.short}` }).expect(200)).body;
  return { dead, confirm, sms };
}

describe('BE-05: inbound channels in read-only (TRIAL_ENFORCEMENT=on)', () => {
  it('the inbound and connectors channels are declared wired (READ_ONLY_COVERAGE)', () => {
    expect(READ_ONLY_COVERAGE).toMatchObject({ inbound: true, connectors: true });
  });

  for (const via of ['generic', 'connector'] as const) {
    it(`${via}: ended trial -> USSD mortality refused with the short text (nothing written), USSD and SMS "OK code" accepted`, async () => {
      const f = await farmer();
      await setSub(f.w.id, { trial: true, expires: iso(-DAY) });
      enforce('on');
      expect((await s.http.get('/v1/me').set(as(f.w))).body.entitlements).toMatchObject({ status: 'lecture_seule', read_only_reason: 'essai_termine' });

      const r = await exercise(f, via);
      expect(r.dead).toContain(READ_ONLY_INBOUND_DEFAULT);
      expect(r.dead).toMatch(/^END /);
      expect(await mortality(f.batchId)).toBe(0);
      expect(r.confirm).toMatch(/^END Merci, rappel .* confirmé\.$/);
      expect(await reminder(f.ussdCode.id)).toEqual({ status: 'confirme', confirmed_via: 'ussd' });
      expect(r.sms).toMatchObject({ handled: true, reminder_id: f.smsCode.id });
      expect(await reminder(f.smsCode.id)).toEqual({ status: 'confirme', confirmed_via: 'sms' });
    });
  }

  it('the read-only text is refused at the batch choice: the number is never asked; an SMS other than "OK code" writes nothing', async () => {
    const f = await farmer();
    await setSub(f.w.id, { status: 'expire', expires: iso(-20 * DAY) });
    enforce('on');
    expect(await genericUssd(f.tel, ['3', '1'])).toBe(`END ${READ_ONLY_INBOUND_DEFAULT}`);
    const other = (await s.http.post('/v1/inbound/sms').send({ from: f.tel, text: 'MORT 4' }).expect(200)).body;
    expect(other).toMatchObject({ handled: false, reminder_id: null });
    expect(await mortality(f.batchId)).toBe(0);
    expect(await reminder(f.smsCode.id)).toEqual({ status: 'a_venir', confirmed_via: null });
  });

  for (const [label, sub] of [
    ['live trial', { trial: true, expires: iso(3 * DAY) }],
    ['paid subscription', { expires: iso(30 * DAY) }],
  ] as const) {
    it(`${label}: unchanged, the mortality is written and the codes confirm`, async () => {
      const f = await farmer();
      await setSub(f.w.id, sub);
      enforce('on');
      const r = await exercise(f, 'generic');
      // The 4 dead out of 50 also raise the mortality alert of the pack (suffix "Alerte transmise.").
      expect(r.dead).toMatch(/^END 4 mort\(s\) enregistré\(s\) pour Lot BE05\.( Alerte transmise\.)?$/);
      expect(await mortality(f.batchId)).toBe(4);
      expect(await reminder(f.ussdCode.id)).toEqual({ status: 'confirme', confirmed_via: 'ussd' });
      expect(r.sms).toMatchObject({ handled: true, reminder_id: f.smsCode.id });
    });
  }
});

describe('BE-05: TRIAL_ENFORCEMENT=off blocks nothing', () => {
  it('an ended trial still declares a mortality by USSD (connector and generic)', async () => {
    const f = await farmer();
    await setSub(f.w.id, { trial: true, expires: iso(-DAY) });
    enforce('off');
    expect(await connectorUssd(f.tel, ['3', '1', '2'])).toContain('2 mort(s) enregistré(s) pour Lot BE05.');
    expect(await genericUssd(f.tel, ['3', '1', '3'])).toMatch(/^END 3 mort\(s\) enregistré\(s\) pour Lot BE05\.( Alerte transmise\.)?$/);
    expect(await mortality(f.batchId)).toBe(5);
  });
});
