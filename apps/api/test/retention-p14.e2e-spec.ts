/**
 * BE-12 (conservation P1.4, Q-ESSAI-22 transpose par Q-V3-02, Q-ESSAI-10) sur une base reelle :
 *  (a) outbound_messages canal email rattaches a un compte : garde a J+89, anonymise a J+91 (numero '***', corps NULL, lien au compte NULL) ;
 *      avis de preavis purge_notice_email garde a 11 mois, anonymise a 13 ; un SMS de 91 jours n'est pas touche (24 mois) ;
 *  (b) trial_grants d'un compte supprime : gardee a 23 mois, supprimee a 25 ; celle d'un compte actif n'est jamais touchee ;
 *  plans : les requetes exactes du service utilisent outbound_email_retention_idx et users_deleted_at_idx (migration 033, revue A-02).
 */
import { randomBytes } from 'crypto';
import {
  EMAIL_LOG_ANON_SQL,
  EMAIL_LOG_RETENTION_DAYS,
  PURGE_NOTICE_ANON_SQL,
  PURGE_NOTICE_EMAIL_RETENTION_MONTHS,
  PURGE_NOTICE_EMAIL_TEMPLATE,
  RetentionService,
  TRIAL_GRANT_RETENTION_MONTHS,
  TRIAL_GRANTS_PURGE_SQL,
} from '../src/users/retention.service';
import { bootSecStack, SecStack } from './sec-paiement-boot';

let s: SecStack;
let retention: RetentionService;
let n = 0;

beforeAll(async () => {
  s = await bootSecStack();
  retention = s.app.get(RetentionService);
}, 180_000);
afterAll(async () => {
  await s?.close();
});

const newUser = async (deletedMonthsAgo?: number): Promise<string> => {
  const phone = `+23769190${String(++n).padStart(4, '0')}`;
  const r = await s.db.query(
    `INSERT INTO users (phone, country, account_status, deleted_at) VALUES ($1, 'CM', 'actif', CASE WHEN $2::int IS NULL THEN NULL ELSE now() - make_interval(months => $2::int) END) RETURNING id`,
    [phone, deletedMonthsAgo ?? null],
  );
  return r.rows[0].id;
};
const message = async (userId: string, o: { channel: 'email' | 'sms'; template: string; age: string }): Promise<string> => {
  const r = await s.db.query(
    `INSERT INTO outbound_messages (recipient_user_id, recipient_phone, channel, template_code, body, status, queued_at)
     VALUES ($1, '+237690000000', $2, $3, 'texte', 'envoye', now() - $4::interval) RETURNING id`,
    [userId, o.channel, o.template, o.age],
  );
  return r.rows[0].id;
};
const row = async (id: string) => (await s.db.query(`SELECT recipient_user_id, recipient_phone, body FROM outbound_messages WHERE id = $1`, [id])).rows[0];
const hex = () => randomBytes(32).toString('hex');
const grant = async (userId: string) =>
  (await s.db.query(`INSERT INTO trial_grants (phone_hmac, email_hmac, hash_key_id, user_id, trial_code, source) VALUES ($1, $2, 'k-e2e', $3, 'essai_standard', 'otp_verify') RETURNING id`, [hex(), hex(), userId])).rows[0].id;
const grantExists = async (id: string) => (await s.db.query(`SELECT 1 FROM trial_grants WHERE id = $1`, [id])).rows.length === 1;

describe('(a) e-mails journalises : 90 jours, avis de preavis 12 mois', () => {
  it('J+89 garde, J+91 anonymise ; avis a 11 mois garde, a 13 mois anonymise ; SMS de 91 jours intact', async () => {
    const u = await newUser();
    const d89 = await message(u, { channel: 'email', template: 'auth_password_reset', age: '89 days' });
    const d91 = await message(u, { channel: 'email', template: 'auth_password_reset', age: '91 days' });
    const n11 = await message(u, { channel: 'email', template: PURGE_NOTICE_EMAIL_TEMPLATE, age: '11 months' });
    const n13 = await message(u, { channel: 'email', template: PURGE_NOTICE_EMAIL_TEMPLATE, age: '13 months' });
    const sms = await message(u, { channel: 'sms', template: 'reminder_due', age: '91 days' });

    expect(await retention.anonymizeEmailLogs()).toBeGreaterThanOrEqual(2);
    const kept = { recipient_user_id: u, recipient_phone: '+237690000000', body: 'texte' };
    const anonymised = { recipient_user_id: null, recipient_phone: '***', body: null };
    expect(await row(d89)).toEqual(kept);
    expect(await row(d91)).toEqual(anonymised);
    expect(await row(n11)).toEqual(kept);
    expect(await row(n13)).toEqual(anonymised);
    expect(await row(sms)).toEqual(kept);
    // Rejouee : rien de plus (une ligne traitee sort du filtre).
    const again = await s.db.query(EMAIL_LOG_ANON_SQL + ' AND recipient_user_id = $3', [EMAIL_LOG_RETENTION_DAYS, PURGE_NOTICE_EMAIL_TEMPLATE, u]);
    expect(again.rowCount).toBe(0);
  });
});

describe('(b) empreintes d essai des comptes supprimes : 24 mois', () => {
  it('compte supprime depuis 23 mois : garde ; depuis 25 mois : supprimee ; compte actif : jamais touchee', async () => {
    const g23 = await grant(await newUser(23));
    const g25 = await grant(await newUser(25));
    const active = await grant(await newUser());
    expect(await retention.purgeTrialGrants()).toBeGreaterThanOrEqual(1);
    expect([await grantExists(g23), await grantExists(g25), await grantExists(active)]).toEqual([true, false, true]);
  });
});

describe('plans d execution : index partiels de la migration 033', () => {
  const plan = async (sql: string, params: unknown[]): Promise<string> => {
    await s.db.query('BEGIN');
    try {
      await s.db.query('SET LOCAL enable_seqscan = off');
      const r = await s.db.query(`EXPLAIN ${sql}`, params);
      return r.rows.map((x: { 'QUERY PLAN': string }) => x['QUERY PLAN']).join('\n');
    } finally {
      await s.db.query('ROLLBACK');
    }
  };

  it('les deux requetes des e-mails passent par outbound_email_retention_idx', async () => {
    expect(await plan(EMAIL_LOG_ANON_SQL, [EMAIL_LOG_RETENTION_DAYS, PURGE_NOTICE_EMAIL_TEMPLATE])).toMatch(/outbound_email_retention_idx/);
    expect(await plan(PURGE_NOTICE_ANON_SQL, [PURGE_NOTICE_EMAIL_RETENTION_MONTHS, PURGE_NOTICE_EMAIL_TEMPLATE])).toMatch(/outbound_email_retention_idx/);
  });

  it('la purge des empreintes passe par users_deleted_at_idx', async () => {
    expect(await plan(TRIAL_GRANTS_PURGE_SQL, [TRIAL_GRANT_RETENTION_MONTHS])).toMatch(/users_deleted_at_idx/);
  });
});
