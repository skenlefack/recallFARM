/**
 * BB-04 (b), purge-decouverte.criteria.json 1.3.0 (notice.channels_rule, notice.idempotence, notice.delivery), on PostgreSQL through the SMS and e-mail
 * simulators. The pass and its items are inserted by the test (the purge command is DI-02's): SMS AND e-mail together, SMS to a proven number only,
 * the address rule of the PO, one send per (account, pass, channel) even for two concurrent passes, a resumed pass sends only the missing channels,
 * daily budgets, and notice_sent_at from DELIVERED channels only (inconnu or echoue never count; the display acknowledgement does).
 */
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { reloadConfig } from '../src/config';
import { PurgeNoticeSender, recomputeNoticeSentAt } from '../src/billing/purge-notice/purge-notice.sender';
import { bootSecStack, SecStack, Who } from './sec-paiement-boot';

let s: SecStack;
let sender: PurgeNoticeSender;
let n = 0;
const CAPS = { days_before: 30, sms_daily_cap: 1000, email_daily_cap: 1000 };

beforeAll(async () => {
  s = await bootSecStack({ SIGNUP_CUTOVER_AT: '2026-12-15T08:00:00Z', PUBLIC_APP_URL: 'https://app.recallfarm.example' });
  sender = s.app.get(PurgeNoticeSender);
}, 180_000);
afterAll(async () => {
  delete process.env.SIGNUP_CUTOVER_AT;
  delete process.env.PUBLIC_APP_URL;
  reloadConfig();
  await s?.close();
});

const run = async (status = 'preavis'): Promise<string> =>
  (await s.db.query(`INSERT INTO account_purge_runs (status, criteria_version) VALUES ($1, '1.3.0') RETURNING id`, [status])).rows[0].id;

/** An account: proven number or not; address verified, unverified (created before or after the cutover) or none. */
async function account(o: { phone?: boolean; email?: 'verifiee' | 'avant' | 'apres' | null } = {}): Promise<Who> {
  const w = await s.login(`+23769150${String(++n).padStart(4, '0')}`);
  const kind = o.email === undefined ? 'verifiee' : o.email;
  const email = kind === null ? null : `purge${n}@exemple.cm`;
  const created = kind === 'apres' ? '2026-12-20T00:00:00Z' : '2026-06-01T00:00:00Z';
  await s.db.query(`UPDATE users SET phone_verified_at = $2, email = $3, email_verified_at = $4, created_at = $5 WHERE id = $1`, [
    w.id, o.phone === false ? null : new Date(), email, kind === 'verifiee' ? new Date() : null, created,
  ]);
  return w;
}
async function item(runId: string, w: Who, extra = ''): Promise<string> {
  const id = (await s.db.query(`INSERT INTO account_purge_items (run_id, user_id) VALUES ($1, $2) RETURNING id`, [runId, w.id])).rows[0].id as string;
  if (extra) await s.db.query(`UPDATE account_purge_items SET ${extra} WHERE id = $1`, [id]);
  return id;
}
const itemRow = async (id: string) => (await s.db.query(`SELECT * FROM account_purge_items WHERE id = $1`, [id])).rows[0];
const messages = async (w: Who) =>
  (await s.db.query(`SELECT channel, template_code, status FROM outbound_messages WHERE recipient_user_id = $1 AND template_code LIKE 'purge_notice_%' ORDER BY channel`, [w.id])).rows;
const EMAIL_SENT = { channel: 'email', template_code: 'purge_notice_email', status: 'envoye' };
const SMS_SENT = { channel: 'sms', template_code: 'purge_notice_sms', status: 'envoye' };

describe('PurgeNoticeSender (BB-04 b)', () => {
  it('SMS AND e-mail together; two concurrent passes, then a replay, send each channel once; notice_sent_at set (delivered)', async () => {
    const r = await run();
    const w = await account();
    const id = await item(r, w);
    await Promise.all([sender.sendRun({ run_id: r, ...CAPS }), sender.sendRun({ run_id: r, ...CAPS })]);
    await sender.sendRun({ run_id: r, ...CAPS });
    expect(await messages(w)).toEqual([EMAIL_SENT, SMS_SENT]);
    const row = await itemRow(id);
    expect(row.notice_sms_at).not.toBeNull();
    expect(row.notice_email_at).not.toBeNull();
    expect(row.notice_app_at).toBeNull();
    expect(new Date(row.notice_sent_at).getTime()).toBe(Math.min(new Date(row.notice_sms_at).getTime(), new Date(row.notice_email_at).getTime()));
    const body = (await s.db.query(`SELECT body FROM outbound_messages WHERE recipient_user_id = $1 AND channel = 'sms'`, [w.id])).rows[0].body as string;
    expect(body).toContain('https://app.recallfarm.example/connexion');
    expect(body).toMatch(/\d{2}\/\d{2}\/\d{4}/);
  });

  it('address rule (Q-D14-02): unverified address created before SIGNUP_CUTOVER_AT -> e-mail; after it, or a recent bounce -> not; unproven number -> no SMS', async () => {
    const r = await run();
    const before = await account({ phone: true, email: 'avant' }); // purge 1.4.0: the unverified address of an account from before needs a proven number
    const beforeNoPhone = await account({ phone: false, email: 'avant' });
    const after = await account({ phone: false, email: 'apres' });
    const taken = await account({ phone: false, email: 'avant' });
    await s.db.query(
      `INSERT INTO outbound_messages (recipient_user_id, recipient_phone, channel, template_code, lang, status, queued_at) VALUES ($1, '-', 'email', 'rappel_email', 'fr', 'rebondi', now() - interval '2 days')`,
      [taken.id],
    );
    for (const w of [before, beforeNoPhone, after, taken]) await item(r, w);
    const rep = await sender.sendRun({ run_id: r, ...CAPS });
    expect(await messages(before)).toEqual([EMAIL_SENT, SMS_SENT]);
    expect(await messages(beforeNoPhone)).toEqual([]);
    expect(await messages(after)).toEqual([]);
    expect(await messages(taken)).toEqual([]);
    expect(rep).toMatchObject({ items: 1, app_only: 3, sms: { sent: 1, not_eligible: 0 }, email: { sent: 1, not_eligible: 0 } });
  });

  it('a resumed pass sends only the channels without a timestamp', async () => {
    const r = await run();
    const w = await account();
    const id = await item(r, w, `notice_sms_at = now() - interval '1 hour'`);
    await sender.sendRun({ run_id: r, ...CAPS });
    expect(await messages(w)).toEqual([EMAIL_SENT]);
    expect((await itemRow(id)).notice_email_at).not.toBeNull();
  });

  it('daily budget reached: nothing sent on that channel, no timestamp (the next pass resumes)', async () => {
    const r = await run();
    const w = await account();
    const id = await item(r, w);
    const rep = await sender.sendRun({ run_id: r, ...CAPS, sms_daily_cap: 0 });
    expect(rep.sms.budget_reached).toBe(1);
    expect(await messages(w)).toEqual([EMAIL_SENT]);
    expect((await itemRow(id)).notice_sms_at).toBeNull();
  });

  it('MAJ-4 (a): a bounded pass selects only items with an eligible channel not yet timestamped: a majority of ineligible items never starves the others', async () => {
    const r = await run();
    // six items first in creation order with no eligible channel: unproven number and no address, or an invalid address, or a bounced one
    const ineligible: Who[] = [];
    for (let i = 0; i < 4; i++) ineligible.push(await account({ phone: false, email: null }));
    const invalid = await account({ phone: false, email: 'verifiee' });
    await s.db.query(`UPDATE users SET email = $2 WHERE id = $1`, [invalid.id, `a..b${n}@exemple.cm`]);
    const bounced = await account({ phone: false, email: 'verifiee' });
    await s.db.query(
      `INSERT INTO outbound_messages (recipient_user_id, recipient_phone, channel, template_code, lang, status, queued_at) VALUES ($1, '-', 'email', 'rappel_email', 'fr', 'rebondi', now())`,
      [bounced.id],
    );
    for (const w of [...ineligible, invalid, bounced]) await item(r, w);
    const eligible = [await account(), await account({ phone: false, email: 'verifiee' }), await account({ email: null })];
    for (const w of eligible) await item(r, w);
    const rep = await sender.sendRun({ run_id: r, ...CAPS, limit: 3 });
    expect(rep).toMatchObject({ items: 3, app_only: 6 });
    expect(await messages(eligible[0])).toEqual([EMAIL_SENT, SMS_SENT]);
    expect(await messages(eligible[1])).toEqual([EMAIL_SENT]);
    expect(await messages(eligible[2])).toEqual([SMS_SENT]);
    // nothing left to do: the next bounded pass selects nothing
    expect((await sender.sendRun({ run_id: r, ...CAPS, limit: 3 })).items).toBe(0);
    // a channel whose budget is spent does not hold the slots either
    const later = await account({ phone: true, email: null });
    await item(r, later);
    expect((await sender.sendRun({ run_id: r, ...CAPS, sms_daily_cap: 0, limit: 3 })).items).toBe(0);
  });

  it('a pass not in phase preavis, or unknown: refused, nothing written', async () => {
    const r = await run('dry_run');
    const w = await account();
    await item(r, w);
    await expect(sender.sendRun({ run_id: r, ...CAPS })).rejects.toThrow(/pas en phase preavis/);
    await expect(sender.sendRun({ run_id: randomUUID(), ...CAPS })).rejects.toThrow(/inconnue/);
    expect(await messages(w)).toEqual([]);
  });
});

describe('recomputeNoticeSentAt (notice.delivery B1, QA-05)', () => {
  const manager = () => s.app.get(DataSource).manager;

  it('QA-05-PREAVIS-EMAIL-INCONNU: an e-mail inconnu alone -> NULL; an SMS sent then echoue -> NULL; the display acknowledgement counts', async () => {
    const r = await run();
    const w = await account();
    const id = await item(r, w);
    await sender.sendRun({ run_id: r, ...CAPS });
    expect((await itemRow(id)).notice_sent_at).not.toBeNull();
    await s.db.query(`UPDATE outbound_messages SET status = 'inconnu' WHERE recipient_user_id = $1 AND channel = 'email'`, [w.id]);
    await s.db.query(`UPDATE outbound_messages SET status = 'echoue' WHERE recipient_user_id = $1 AND channel = 'sms'`, [w.id]);
    expect(await recomputeNoticeSentAt(manager(), r, w.id)).toBe(0);
    expect((await itemRow(id)).notice_sent_at).toBeNull();
    await s.db.query(`UPDATE account_purge_items SET notice_app_at = now() WHERE id = $1`, [id]);
    expect(await recomputeNoticeSentAt(manager(), r)).toBe(1);
    const row = await itemRow(id);
    expect(new Date(row.notice_sent_at).getTime()).toBe(new Date(row.notice_app_at).getTime());
  });

  it('QA-05-PREAVIS-EMAIL-NON-VERIFIE (purge 1.4.0): an e-mail delivered to an UNVERIFIED address + SMS echoue + no acknowledgement -> NULL; proven AFTER the send -> still NULL; verified before the send -> dated', async () => {
    const r = await run();
    const w = await account({ phone: true, email: 'avant' });
    const id = await item(r, w);
    await sender.sendRun({ run_id: r, ...CAPS });
    expect(await messages(w)).toEqual([EMAIL_SENT, SMS_SENT]);
    await s.db.query(`UPDATE outbound_messages SET status = 'delivre' WHERE recipient_user_id = $1 AND channel = 'email'`, [w.id]);
    await s.db.query(`UPDATE outbound_messages SET status = 'echoue' WHERE recipient_user_id = $1 AND channel = 'sms'`, [w.id]);
    expect(await recomputeNoticeSentAt(manager(), r, w.id)).toBe(0);
    expect((await itemRow(id)).notice_sent_at).toBeNull();
    // the address is proven AFTER the e-mail left: the notice is still not dated by it
    await s.db.query(`UPDATE users SET email_verified_at = now() + interval '1 minute' WHERE id = $1`, [w.id]);
    expect(await recomputeNoticeSentAt(manager(), r, w.id)).toBe(0);
    // proven BEFORE the send (a verified address): the e-mail dates the notice
    await s.db.query(`UPDATE users SET email_verified_at = now() - interval '1 day' WHERE id = $1`, [w.id]);
    expect(await recomputeNoticeSentAt(manager(), r, w.id)).toBe(1);
    const row = await itemRow(id);
    expect(new Date(row.notice_sent_at).getTime()).toBe(new Date(row.notice_email_at).getTime());
  });

  it('QA-05-PREAVIS-NON-REMIS: no proven number, no eligible address, app never opened -> notice_sent_at NULL', async () => {
    const r = await run();
    const w = await account({ phone: false, email: null });
    const id = await item(r, w);
    const rep = await sender.sendRun({ run_id: r, ...CAPS });
    expect(rep).toMatchObject({ app_only: 1, delivered: 0 });
    expect((await itemRow(id)).notice_sent_at).toBeNull();
  });
});
