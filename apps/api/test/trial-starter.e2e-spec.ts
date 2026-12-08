/**
 * BE-02 (EF-ABO-01, D-11 point 3, contrat inscription-essai 0.4.0 x-trial-start) : le port TRIAL_STARTER est branche sur le VRAI TrialService
 * (BB-01), sans double de test. otp/verify qui cree un compte demarre son essai (trial_grants.source = otp_verify, empreinte du numero prouve) ;
 * un nouveau compte cree avec le meme numero apres l'effacement du premier (EF-CON-04) n'a pas de second essai (essai_deja_utilise) ;
 * la confirmation d'adresse du site (email/verify, action confirmer) demarre l'essai (source email_verify, empreinte de l'adresse seule).
 */
import { randomUUID } from 'crypto';
import { reloadConfig } from '../src/config';
import { TrialService } from '../src/billing/trial.service';
import { RetentionService } from '../src/users/retention.service';
import { loadFragment, makeChecker } from './fragment-contract';
import { as, bootSecStack, SecStack } from './sec-paiement-boot';

const fragment = makeChecker(loadFragment('inscription-essai.openapi.json'));
let s: SecStack;
let trials: TrialService;
let n = 0;
const phone = () => `+23769140${String(++n).padStart(4, '0')}`;
const PW = 'ferme-du-lac-2026';
const VERSION = 'cgu-2026-10';
/** Version de la politique de confidentialite : celle des cases de messages et de surveillance (revue A3, CONSENT_TEXT_TYPE). */
const PRIVACY = 'confidentialite-2026-10';

beforeAll(async () => {
  process.env.TRIAL_HASH_PEPPER = Buffer.alloc(40, 11).toString('base64');
  s = await bootSecStack({
    AUTH_SCRYPT_LN: '14',
    AUTH_SCRYPT_P: '1',
    AUTH_DEV_ECHO_LINKS: 'true',
    SIGNUP_CUTOVER_AT: '2020-01-01T00:00:00Z',
    PUBLIC_APP_URL: 'https://app.exemple.test',
    EMAIL_PROVIDER: 'simulator',
  });
  trials = s.app.get(TrialService);
}, 180_000);
afterAll(async () => {
  delete process.env.TRIAL_HASH_PEPPER;
  reloadConfig();
  await s?.close();
});
afterEach(() => jest.restoreAllMocks());

const grantsOf = async (userId: string) =>
  (await s.db.query(`SELECT source, trial_code, phone_hmac IS NOT NULL AS has_phone, email_hmac IS NOT NULL AS has_email FROM trial_grants WHERE user_id = $1`, [userId])).rows;
const subOf = async (userId: string) => (await s.db.query(`SELECT status, plan, trial_code FROM subscriptions WHERE account_type = 'user' AND account_id = $1`, [userId])).rows;

describe('otp/verify : essai demarre par le vrai TrialService (source otp_verify)', () => {
  it('creation d un compte par code : essai_demarre, une ligne trial_grants otp_verify (empreinte du numero seule), abonnement essai, droits en essai conformes au fragment', async () => {
    const spy = jest.spyOn(trials, 'startTrial');
    const w = await s.login(phone());
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toBe('otp_verify');
    expect(await spy.mock.results[0].value).toMatchObject({ outcome: 'essai_demarre', already: false });
    expect(await grantsOf(w.id)).toEqual([{ source: 'otp_verify', trial_code: 'essai_standard', has_phone: true, has_email: false }]);
    expect(await subOf(w.id)).toEqual([{ status: 'essai', plan: 'pro', trial_code: 'essai_standard' }]);
    const me = (await s.http.get('/v1/me').set(as(w)).expect(200)).body;
    expect(me.entitlements.status).toBe('essai');
    expect(me.entitlements.trial).toMatchObject({ code: 'essai_standard', plan: 'pro' });
    expect(fragment.errors(me.entitlements, 'EntitlementsView')).toEqual([]);
  });

  it('reconnexion par code : aucun second appel, toujours une seule ligne', async () => {
    const p = phone();
    const w = await s.login(p);
    const spy = jest.spyOn(trials, 'startTrial');
    await s.login(p);
    expect(spy).not.toHaveBeenCalled();
    expect(await grantsOf(w.id)).toHaveLength(1);
  });

  it('compte efface (EF-CON-04) puis nouveau compte avec le meme numero : essai_deja_utilise, aucun essai ni ligne pour le nouveau compte', async () => {
    const p = phone();
    const first = await s.login(p);
    expect(await grantsOf(first.id)).toHaveLength(1);
    // Effacement demande par le titulaire (preuve par code : compte sans mot de passe), delai de retractation ecoule, purge de nuit.
    const code = (await s.http.post('/v1/auth/otp/request').send({ phone: p }).expect(200)).body.dev_code;
    await s.http.delete('/v1/me').set(as(first)).send({ otp_code: code }).expect(202);
    await s.db.query(`UPDATE account_requests SET scheduled_for = now() - interval '1 minute' WHERE user_id = $1 AND type = 'suppression'`, [first.id]);
    expect(await s.app.get(RetentionService).purgeExpiredDeletions()).toBeGreaterThanOrEqual(1);
    expect((await s.db.query(`SELECT 1 FROM users WHERE phone = $1`, [p])).rowCount).toBe(0);

    const spy = jest.spyOn(trials, 'startTrial');
    const second = await s.login(p);
    expect(second.id).not.toBe(first.id);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(spy.mock.calls[0][1]).toBe('otp_verify');
    expect(await spy.mock.results[0].value).toEqual({ outcome: 'essai_deja_utilise' });
    expect(await grantsOf(second.id)).toEqual([]);
    expect(await subOf(second.id)).toEqual([]);
    // L'empreinte du numero reste (anti-abus) : une seule ligne d'essai pour ce numero, celle du premier compte.
    expect((await s.db.query(`SELECT 1 FROM trial_grants WHERE source = 'otp_verify' AND (user_id = $1 OR user_id IS NULL OR user_id = $2)`, [first.id, second.id])).rowCount).toBe(1);
    const me = (await s.http.get('/v1/me').set(as(second)).expect(200)).body;
    expect(me.entitlements.status).not.toBe('essai');
    expect(me.entitlements.trial).toBeNull();
  });
});

describe('email/verify (confirmer) : essai demarre par le vrai TrialService (source email_verify)', () => {
  it('compte cree au clic du lien : trial essai_demarre, une ligne email_verify avec l empreinte de l adresse seule (numero non prouve)', async () => {
    const body = {
      id: randomUUID(),
      phone: phone(),
      email: `eleveur.${n}@ferme-essai.cm`,
      password: PW,
      full_name: 'Awa Mballa',
      locale: 'fr',
      consents: { cgu_confidentialite: { granted: true, text_version: VERSION }, messages_sms: { granted: false, text_version: PRIVACY }, surveillance_agregats: { granted: true, text_version: PRIVACY } },
    };
    const r = await s.http.post('/v1/auth/register').set('X-Forwarded-For', '198.51.100.7').send(body).expect(202);
    const token = String(r.body.dev_link).split('#t=')[1];
    const spy = jest.spyOn(trials, 'startTrial');
    const confirmed = await s.http.post('/v1/auth/email/verify').set('X-Forwarded-For', '198.51.100.8').send({ token, action: 'confirmer', password: PW }).expect(200);
    expect(confirmed.body.status).toBe('compte_cree');
    expect(confirmed.body.trial).toBe('essai_demarre');
    expect(confirmed.body.trial_last_day).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(spy.mock.calls.map((c) => c[1])).toEqual(['email_verify']);
    const user = (await s.db.query(`SELECT id FROM users WHERE phone = $1`, [body.phone])).rows[0];
    expect(await grantsOf(user.id)).toEqual([{ source: 'email_verify', trial_code: 'essai_standard', has_phone: false, has_email: true }]);
    expect(await subOf(user.id)).toEqual([{ status: 'essai', plan: 'pro', trial_code: 'essai_standard' }]);
  });
});
