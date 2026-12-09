/**
 * BE-MDP-04bis (ADR-022 + amendement SEC-05, auth-mot-de-passe 0.4.x, C24) sur une pile reelle :
 *  (a) compte d'avant la bascule, hors_site, numero prouve, adresse non verifiee : forgot -> reset -> email_verified_at pose, audit email_proven_by_reset,
 *      SMS auth_password_changed en file vers son numero (gabarit present) ; rappel SMS toujours envoye, code SMS toujours accepte ; gabarit absent :
 *      aucun SMS, le reset reussit ; poivre absent : la preuve est posee, le reset reussit ;
 *  (b) compte hors_site sans aucune preuve : forgot n'emet aucun lien ; un jeton emis avant (insere par le test) -> reset 422 AUTH-LINK-INVALID ;
 *  (c) compte du site (numero non prouve) : reset sans SMS, toujours filtre (aucun SMS de rappel) ; (c bis) compte du site a numero prouve : SMS (0.4.2) ;
 *  (d) lien d'exploitation (delivery = operator) : aucune preuve d'adresse.
 * Le gabarit SMS arrive avec MP-06 (global.core 1.4.0) : sa presence est simulee par un espion sur ParamsService.template, son absence aussi
 * (le test ne depend pas de l'etat du pack).
 */
import { ParamsService } from '../src/params/params.service';
import { MessagingService } from '../src/notifications/messaging.service';
import { hashLinkToken, newLinkToken } from '../src/users/link-tokens';
import { reloadConfig } from '../src/config';
import { bootSecStack, SecStack } from './sec-paiement-boot';

const PEPPER = Buffer.alloc(40, 21).toString('base64');
const CUTOVER = '2026-06-01T00:00:00Z';
const BEFORE = '2026-01-01T00:00:00Z';
const PASSWORD = 'Tournesol-Baobab-2026';
const SMS_TEXT = "RecallFarm: le mot de passe de votre compte vient de changer. Si ce n'est pas vous, contactez le support RecallFarm.";
let s: SecStack;
let n = 0;
let ip = 10;
const nextIp = () => `198.51.120.${ip++ % 250}`;

beforeAll(async () => {
  s = await bootSecStack({
    SIGNUP_CUTOVER_AT: CUTOVER,
    AUTH_DEV_ECHO_LINKS: 'true',
    PUBLIC_APP_URL: 'https://app.exemple.test',
    EMAIL_PROVIDER: 'simulator',
    AUTH_SCRYPT_LN: '14',
    AUTH_SCRYPT_P: '1',
    TRIAL_HASH_PEPPER: PEPPER,
  });
}, 180_000);
afterAll(async () => {
  await new Promise((r) => setTimeout(r, 500)); // the e-mails and SMS sent after the answers (setImmediate) end before the pool closes
  delete process.env.SIGNUP_CUTOVER_AT;
  delete process.env.AUTH_DEV_ECHO_LINKS;
  delete process.env.TRIAL_HASH_PEPPER;
  reloadConfig();
  await s?.close();
});
afterEach(() => {
  jest.restoreAllMocks();
  process.env.TRIAL_HASH_PEPPER = PEPPER;
  reloadConfig();
});

/** Simulates the pack template of MP-06 (present) or its absence; every other template is the real one. */
const smsTemplate = (text: string | undefined) => {
  const params = s.app.get(ParamsService);
  const real = params.template.bind(params);
  jest.spyOn(params, 'template').mockImplementation((r, code, channel, lang) => (code === 'auth_password_changed' ? text : real(r, code, channel, lang)));
};

type Account = { id: string; phone: string; email: string };
async function account(o: { origin: 'site' | 'hors_site'; phoneProven: boolean; emailProven: boolean; created: string }): Promise<Account> {
  const k = ++n;
  const phone = `+23769180${String(k).padStart(4, '0')}`;
  const email = `reset.${k}@ferme-proof.cm`;
  const r = await s.db.query(
    `INSERT INTO users (phone, email, email_verified_at, otp_verified, phone_verified_at, created_at, account_origin, country, account_status)
     VALUES ($1, $2, CASE WHEN $3::boolean THEN now() END, $4, CASE WHEN $4::boolean THEN now() END, $5, $6, 'CM', 'actif') RETURNING id`,
    [phone, email, o.emailProven, o.phoneProven, o.created, o.origin],
  );
  return { id: r.rows[0].id, phone, email };
}
const forgot = (identifier: string) => s.http.post('/v1/auth/password/forgot').set('X-Forwarded-For', nextIp()).send({ identifier });
const reset = (token: string) => s.http.post('/v1/auth/password/reset').set('X-Forwarded-For', nextIp()).send({ token, password: PASSWORD });
const linkFor = async (a: Account): Promise<string> => {
  const r = await forgot(a.email).expect(202);
  expect(r.body.dev_link).toBeDefined();
  return (r.body.dev_link as string).split('#t=')[1];
};
const userRow = async (a: Account) =>
  (await s.db.query(`SELECT email_verified_at IS NOT NULL AS email_proven, account_origin, password_hash IS NOT NULL AS has_password FROM users WHERE id = $1`, [a.id])).rows[0];
const proofAudits = async (a: Account) =>
  (await s.db.query(`SELECT diff FROM audit_log WHERE entity = 'users' AND entity_id = $1 AND diff->>'action' = 'email_proven_by_reset'`, [a.id])).rows;
/** SMS only: the e-mail « mot de passe change » carries the same template_code. */
const smsOut = async (a: Account, template: string) =>
  (await s.db.query(`SELECT recipient_phone, status, error_code, body FROM outbound_messages WHERE recipient_user_id = $1 AND template_code = $2 AND channel = 'sms'`, [a.id, template])).rows;
const settle = () => new Promise((r) => setTimeout(r, 300));
const remind = (a: Account) => s.app.get(MessagingService).send({ channel: 'sms', phone: a.phone, text: 'Rappel : vaccin demain.', template_code: 'reminder_due', lang: 'fr', user_id: a.id });

describe('(a) compte d avant la bascule, hors_site, numero prouve, adresse non verifiee', () => {
  it('forgot -> reset : preuve d adresse, audit, SMS auth_password_changed vers son numero ; rappel SMS et code SMS toujours la', async () => {
    smsTemplate(SMS_TEXT);
    const a = await account({ origin: 'hors_site', phoneProven: true, emailProven: false, created: BEFORE });
    const token = await linkFor(a);
    await reset(token).expect(200);
    expect(await userRow(a)).toEqual({ email_proven: true, account_origin: 'hors_site', has_password: true });
    expect(await proofAudits(a)).toEqual([{ diff: { field: 'email_verified_at', action: 'email_proven_by_reset' } }]);
    await settle();
    const sms = await smsOut(a, 'auth_password_changed');
    expect(sms).toHaveLength(1);
    expect(sms[0]).toMatchObject({ recipient_phone: a.phone, body: SMS_TEXT });
    expect(sms[0].status).not.toBe('ignore');
    // Toujours un compte ordinaire : son rappel SMS part, son code SMS le connecte.
    expect((await remind(a)).status).not.toBe('ignore');
    const code = await s.http.post('/v1/auth/otp/request').send({ phone: a.phone }).expect(200);
    await s.http.post('/v1/auth/otp/verify').send({ phone: a.phone, code: code.body.dev_code }).expect(200);
  });

  it('gabarit SMS absent : aucun SMS, le reset reussit quand meme (preuve posee)', async () => {
    smsTemplate(undefined);
    const a = await account({ origin: 'hors_site', phoneProven: true, emailProven: false, created: BEFORE });
    await reset(await linkFor(a)).expect(200);
    await settle();
    expect(await smsOut(a, 'auth_password_changed')).toEqual([]);
    expect(await userRow(a)).toMatchObject({ email_proven: true, has_password: true });
  });

  it('poivre de l essai absent : recordProof echoue sous savepoint, la preuve est posee et le reset reussit', async () => {
    smsTemplate(undefined);
    const a = await account({ origin: 'hors_site', phoneProven: true, emailProven: false, created: BEFORE });
    const token = await linkFor(a);
    delete process.env.TRIAL_HASH_PEPPER;
    reloadConfig();
    await reset(token).expect(200);
    expect(await userRow(a)).toMatchObject({ email_proven: true, has_password: true });
    expect(await proofAudits(a)).toHaveLength(1);
  });
});

describe('(b) compte hors_site sans aucune preuve', () => {
  it('forgot n emet aucun lien ; un jeton emis avant -> reset 422 AUTH-LINK-INVALID, rien ecrit', async () => {
    const a = await account({ origin: 'hors_site', phoneProven: false, emailProven: false, created: BEFORE });
    const r = await forgot(a.email).expect(202);
    expect(r.body).toEqual({ sent: true, retry_after_s: 60 });
    expect((await s.db.query(`SELECT 1 FROM auth_link_tokens WHERE user_id = $1`, [a.id])).rows).toEqual([]);
    const { token } = newLinkToken();
    await s.db.query(
      `INSERT INTO auth_link_tokens (purpose, user_id, email, token_hash, delivery, expires_at) VALUES ('password_reset', $1, $2, $3, 'email', now() + interval '1 hour')`,
      [a.id, a.email, hashLinkToken(token)],
    );
    const bad = await reset(token).expect(422);
    expect(bad.body.error.details.rule).toBe('AUTH-LINK-INVALID');
    expect(await userRow(a)).toEqual({ email_proven: false, account_origin: 'hors_site', has_password: false });
    expect((await s.db.query(`SELECT consumed_at FROM auth_link_tokens WHERE user_id = $1`, [a.id])).rows).toEqual([{ consumed_at: null }]);
  });
});

describe('(c) compte du site', () => {
  it('reset sans SMS ; toujours filtre (rappel SMS ignore, phone_unproven)', async () => {
    smsTemplate(SMS_TEXT);
    const a = await account({ origin: 'site', phoneProven: false, emailProven: true, created: new Date().toISOString() });
    await reset(await linkFor(a)).expect(200);
    await settle();
    expect(await smsOut(a, 'auth_password_changed')).toEqual([]);
    expect(await proofAudits(a)).toEqual([]);
    const sent = await remind(a);
    expect(sent.status).toBe('ignore');
    expect(await userRow(a)).toEqual({ email_proven: true, account_origin: 'site', has_password: true });
  });
});

describe('(c bis) compte du site dont le numero a ete prouve depuis (auth-mot-de-passe 0.4.2, F-3)', () => {
  it('reset : SMS auth_password_changed vers son numero (n est plus un compte du site), aucun audit de preuve (adresse deja prouvee)', async () => {
    smsTemplate(SMS_TEXT);
    const a = await account({ origin: 'site', phoneProven: true, emailProven: true, created: new Date().toISOString() });
    await reset(await linkFor(a)).expect(200);
    await settle();
    const sms = await smsOut(a, 'auth_password_changed');
    expect(sms).toHaveLength(1);
    expect(sms[0]).toMatchObject({ recipient_phone: a.phone, body: SMS_TEXT });
    expect(sms[0].status).not.toBe('ignore');
    expect(await proofAudits(a)).toEqual([]);
    expect(await userRow(a)).toEqual({ email_proven: true, account_origin: 'site', has_password: true });
  });
});

describe('(d) lien d exploitation (delivery = operator)', () => {
  it('reset reussi, aucune preuve d adresse ni audit de preuve', async () => {
    smsTemplate(undefined);
    const a = await account({ origin: 'hors_site', phoneProven: true, emailProven: false, created: BEFORE });
    const { token } = newLinkToken();
    await s.db.query(
      `INSERT INTO auth_link_tokens (purpose, user_id, email, token_hash, delivery, operator, expires_at) VALUES ('password_reset', $1, NULL, $2, 'operator', 'ops-e2e', now() + interval '30 minutes')`,
      [a.id, hashLinkToken(token)],
    );
    await reset(token).expect(200);
    expect(await userRow(a)).toEqual({ email_proven: false, account_origin: 'hors_site', has_password: true });
    expect(await proofAudits(a)).toEqual([]);
  });
});
