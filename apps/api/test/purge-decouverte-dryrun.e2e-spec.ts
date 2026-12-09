/**
 * DI-02 (D-11 points 9 et 10, ADR-018, EF-CON-04) : `accounts:purge-decouverte` en ESSAI A BLANC sur une base reelle. Un compte par cas QA-05-*
 * du perimetre (docs/contracts/purge-decouverte.criteria.json 1.3.0) : decomptes exacts, relecture par compte sous `users FOR UPDATE` +
 * verrou `checkout:<compte>`, aucune ecriture (empreinte de chaque table avant / apres, deux passes = meme etat), `activeDuringNotice`.
 */
import { randomUUID } from 'crypto';
import { Client } from 'pg';
import type { DataSource } from 'typeorm';
import { trialFingerprint } from '../src/common/security/signup-identity';
import { activeDuringNotice, DryRunReport, dryRun, fromClient, fromDataSource, PurgeConfigError, recheckAccount, retiredPlanCodes, Transactor } from '../src/database/purge';
import type { PurgeContext } from '../src/database/purge';
import { RESET_SQL } from './db-harness';

const TEST_DB = process.env.TEST_DATABASE_URL || 'postgres://recallfarm:recallfarm@localhost:5432/recallfarm_test';
const PEPPER = Buffer.alloc(40, 7);
const DAY = 86_400_000;
const NOW = new Date();
const GO_LIVE = new Date(NOW.getTime() + DAY);
const CUTOVER = new Date(NOW.getTime() + 2 * DAY);
const ago = (days: number) => new Date(NOW.getTime() - days * DAY);

let db: Client;
let ds: DataSource;
let tx: Transactor;
let n = 0;
const phone = () => `+23769200${String(++n).padStart(4, '0')}`;
const ids: Record<string, string> = {};

const q = async (sql: string, params: unknown[] = []) => (await db.query(sql, params)).rows as Array<Record<string, any>>;

/** An old free account (created before go-live, before the cutover); `over` sets columns of `users`. */
async function user(name: string, over: Record<string, unknown> = {}): Promise<string> {
  const id = randomUUID();
  const row: Record<string, unknown> = { id, phone: phone(), created_at: ago(200), ...over };
  const cols = Object.keys(row);
  await db.query(`INSERT INTO users (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, cols.map((c) => row[c]));
  ids[name] = id;
  return id;
}
const phoneOf = async (id: string) => (await q(`SELECT phone FROM users WHERE id = $1`, [id]))[0].phone as string;
const payment = (payer: string, status: string, over: Record<string, unknown> = {}) =>
  db.query(
    `INSERT INTO payments (id, payer_type, payer_id, amount_minor, currency, method, status, created_at, updated_at, phone, created_by)
     VALUES ($1, $2, $3, 5000, 'XAF', 'mobile_money', $4, $5, $6, $7, $8) RETURNING id`,
    [over.id ?? randomUUID(), over.payer_type ?? 'user', payer, status, over.created_at ?? ago(100), over.updated_at ?? ago(100), over.phone ?? null, over.created_by ?? null],
  );
const subscription = async (account: string, plan: string, over: { price?: number | null; status?: string } = {}) => {
  const id = randomUUID();
  await db.query(
    `INSERT INTO subscriptions (id, account_type, account_id, plan, period, price_minor, currency, status, started_at, expires_at) VALUES ($1, 'user', $2, $3, 'mensuel', $4, 'XAF', $5, $6, $7)`,
    [id, account, plan, over.price ?? null, over.status ?? 'actif', ago(60), ago(30)],
  );
  return id;
};
const org = async () => {
  const id = randomUUID();
  await db.query(`INSERT INTO organisations (id, name) VALUES ($1, 'Org de test')`, [id]);
  return id;
};
const farm = async (owner: string, orgId: string | null = null) => {
  const id = randomUUID();
  await db.query(`INSERT INTO farms (id, owner_id, organisation_id, name) VALUES ($1, $2, $3, 'Ferme de test')`, [id, owner, orgId]);
  return id;
};
const run = async (status: string) => {
  const id = randomUUID();
  await db.query(`INSERT INTO account_purge_runs (id, status, criteria_version) VALUES ($1, $2, '1.3.0')`, [id, status]);
  return id;
};
const item = (runId: string, userId: string, over: { status?: string; reason?: string | null; notice?: Date | null } = {}) =>
  db.query(`INSERT INTO account_purge_items (run_id, user_id, status, reason, notice_sent_at) VALUES ($1, $2, $3, $4, $5)`, [runId, userId, over.status ?? 'a_traiter', over.reason ?? null, over.notice ?? null]);

/** Fingerprint of every table the pass must not touch (a pass writes nothing: no row, no version, no audit line). */
const TABLES = ['users', 'account_purge_runs', 'account_purge_items', 'audit_log', 'payments', 'subscriptions', 'farms', 'memberships', 'consents', 'trial_grants', 'account_requests', 'reminders', 'outbound_messages', 'import_jobs'];
async function snapshot(): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (const t of TABLES) out[t] = (await q(`SELECT count(*)::int AS c, md5(COALESCE(string_agg(to_jsonb(t)::text, '|' ORDER BY to_jsonb(t)::text), '')) AS h FROM ${t} t`))[0].h;
  return out;
}

const ctx = (retiredPlans: string[]): PurgeContext => ({ goLiveAt: GO_LIVE, cutoverAt: CUTOVER, retiredPlans, now: NOW });
const pass = () => dryRun(tx, { goLiveAt: GO_LIVE, cutoverAt: CUTOVER, now: NOW });
let report: DryRunReport;
let before: Record<string, string>;
let afterFirst: Record<string, string>;
let usersBefore: Array<Record<string, any>>;
let noticeRun: string;

beforeAll(async () => {
  process.env.TRIAL_HASH_PEPPER = PEPPER.toString('base64');
  /* eslint-disable-next-line @typescript-eslint/no-var-requires */
  const { createDataSource, runMigrations } = require('../src/database/data-source');
  db = new Client({ connectionString: TEST_DB });
  await db.connect();
  await db.query(RESET_SQL);
  await runMigrations(TEST_DB);
  ds = createDataSource(TEST_DB);
  await ds.initialize();
  tx = fromDataSource(ds);

  // Packs: `decouverte` retired, `pro` offered (a retired plan is the only one that leaves an account in the perimeter).
  const pack = randomUUID();
  await db.query(`INSERT INTO param_packs (id, code, level) VALUES ($1, 'global.core', 'global')`, [pack]);
  await db.query(`INSERT INTO param_pack_versions (pack_id, version, status, content) VALUES ($1, '1.3.0', 'publie', $2)`, [
    pack,
    JSON.stringify({ objects: [{ kind: 'plan', code: 'decouverte', retired: true }, { kind: 'plan', code: 'pro' }] }),
  ]);

  // ---- In the perimeter -----------------------------------------------------------------------------------------------------------------
  await user('LIBRE-DEUX-CANAUX', { email: 'a@exemple.cm', email_verified_at: ago(100), phone_verified_at: ago(100), last_active_at: ago(3) });
  const farmId = await farm(ids['LIBRE-DEUX-CANAUX']);
  await db.query(`INSERT INTO reminders (id, farm_id, due_date, status) VALUES ($1, $2, current_date, 'a_venir')`, [randomUUID(), farmId]);
  await db.query(`INSERT INTO sync_receipts (entity, entity_id, client_rev, device_id, user_id, outcome, created_at) VALUES ('farms', $1, 1, 'dev-1', $2, '{}'::jsonb, $3)`, [farmId, ids['LIBRE-DEUX-CANAUX'], ago(2)]);
  await user('LIBRE-EMAIL-NON-PROUVE-SANS-NUMERO-PROUVE', { email: 'b@exemple.cm' }); // 1.4.0 : d'avant la bascule mais numero non prouve : pas d'e-mail
  await user('QA-05-PREAVIS-EMAIL-NON-VERIFIE', { email: 'd@exemple.cm', phone_verified_at: ago(100) }); // numero prouve, adresse non verifiee : e-mail possible, sans date du preavis
  await user('LIBRE-EMAIL-REBONDI', { email: 'c@exemple.cm', email_verified_at: ago(100), phone_verified_at: ago(100) });
  await db.query(`INSERT INTO outbound_messages (recipient_user_id, channel, template_code, status, queued_at) VALUES ($1, 'email', 'rappel_email', 'rebondi', $2)`, [ids['LIBRE-EMAIL-REBONDI'], ago(5)]);
  await user('LIBRE-APPLICATION-SEULE'); // ni numero prouve ni adresse
  await user('DECOUVERTE-REECRITE-SANS-TRACE'); // ligne `decouverte` sans prix, aucune trace : reste dans le perimetre
  await subscription(ids['DECOUVERTE-REECRITE-SANS-TRACE'], 'decouverte');
  await user('ECHEC-ANCIEN-SANS-DEBIT');
  await payment(ids['ECHEC-ANCIEN-SANS-DEBIT'], 'echoue', { updated_at: ago(120) });
  await user('PREAVIS-NON-REMIS', { phone_verified_at: ago(50) });
  await user('PREAVIS-REMIS-SANS-ACTIVITE', { phone_verified_at: ago(50), last_active_at: ago(1) }); // une simple connexion ne suffit pas
  noticeRun = await run('preavis');
  await item(noticeRun, ids['PREAVIS-NON-REMIS'], { notice: null });
  await item(noticeRun, ids['PREAVIS-REMIS-SANS-ACTIVITE'], { notice: ago(10) });

  // ---- Out of the perimeter, one account per case QA-05-* ---------------------------------------------------------------------------------
  await user('QA-05-REMBOURSE');
  await payment(ids['QA-05-REMBOURSE'], 'rembourse');
  await user('QA-05-PAIEMENT-EN-COURS');
  await payment(ids['QA-05-PAIEMENT-EN-COURS'], 'en_attente');
  await user('QA-05-PAIEMENT-A-VERIFIER');
  await payment(ids['QA-05-PAIEMENT-A-VERIFIER'], 'a_verifier');
  await user('QA-05-ECHEC-RECENT');
  await payment(ids['QA-05-ECHEC-RECENT'], 'echoue', { updated_at: ago(3) });
  await user('QA-05-ECHEC-ANCIEN-DANS-UN-RAPPROCHEMENT');
  const reconciled = await payment(ids['QA-05-ECHEC-ANCIEN-DANS-UN-RAPPROCHEMENT'], 'echoue', { updated_at: ago(120) });
  await db.query(`INSERT INTO payment_reconciliations (day, report) VALUES (current_date, $1)`, [JSON.stringify({ divergences: [{ payment_id: reconciled.rows[0].id }] })]);
  await user('QA-05-PAIEMENT-PAR-NUMERO');
  await payment(randomUUID(), 'confirme', { payer_type: 'organisation', phone: await phoneOf(ids['QA-05-PAIEMENT-PAR-NUMERO']) });
  await user('QA-05-PAYEUR-ORGANISATION');
  const orgPayment = await payment(randomUUID(), 'confirme', { payer_type: 'organisation', phone: '+237600000099' });
  await db.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id) VALUES ('payment', $1, 'checkout', $2)`, [orgPayment.rows[0].id, ids['QA-05-PAYEUR-ORGANISATION']]);
  await user('QA-05-ABONNEMENT-PAYE'); // ligne de formule retiree mais prix non nul
  await subscription(ids['QA-05-ABONNEMENT-PAYE'], 'decouverte', { price: 2500 });
  await user('QA-05-ABONNEMENT-FINI');
  await subscription(ids['QA-05-ABONNEMENT-FINI'], 'pro', { status: 'expire' });
  await user('QA-05-REMBOURSE-REECRIT-DECOUVERTE'); // ligne reecrite en decouverte (retour_gratuit) : seule trace = l'audit
  const rewritten = await subscription(ids['QA-05-REMBOURSE-REECRIT-DECOUVERTE'], 'decouverte');
  await db.query(`INSERT INTO audit_log (entity, entity_id, action, diff) VALUES ('subscription', $1, 'droits_retires', '{"plan_after": null}'::jsonb)`, [rewritten]);
  await user('QA-05-ESSAI');
  await db.query(`INSERT INTO trial_grants (hash_key_id, phone_hmac, user_id, trial_code, source) VALUES ('k1', $1, $2, 'essai_standard', 'me_trial')`, [trialFingerprint('phone', randomUUID(), PEPPER), ids['QA-05-ESSAI']]);
  await user('QA-05-ESSAI-EMPREINTE'); // l'empreinte de son numero est deja utilisee (autre compte, depuis supprime)
  await db.query(`INSERT INTO trial_grants (hash_key_id, phone_hmac, user_id, trial_code, source) VALUES ('k1', $1, NULL, 'essai_standard', 'signup')`, [trialFingerprint('phone', await phoneOf(ids['QA-05-ESSAI-EMPREINTE']), PEPPER)]);
  const o = await org();
  for (const [name, role, status, deleted] of [
    ['QA-05-MEMBRE-ACTIF', 'proprietaire', 'actif', null],
    ['QA-05-MEMBRE-RETIRE', 'agent', 'retire', ago(10)],
    ['QA-05-VETERINAIRE', 'veterinaire', 'actif', null],
    ['QA-05-AGENT', 'agent', 'actif', null],
  ] as const) {
    await user(name);
    await db.query(`INSERT INTO memberships (user_id, organisation_id, role, status, deleted_at) VALUES ($1, $2, $3, $4, $5)`, [ids[name], o, role, status, deleted]);
  }
  await user('QA-05-PLATEFORME', { platform_roles: ['admin'] });
  await user('QA-05-FERME-ORGANISATION');
  await farm(ids['QA-05-FERME-ORGANISATION'], o);
  await user('QA-05-PARTAGE-VETERINAIRE');
  const sharedFarm = await farm(ids['QA-05-PARTAGE-VETERINAIRE']);
  await db.query(`INSERT INTO consents (user_id, farm_id, scope, granted, text_version) VALUES ($1, $2, 'partage_veterinaire', true, 'v1')`, [ids['QA-05-PARTAGE-VETERINAIRE'], sharedFarm]);
  await user('QA-05-CONSENTEMENT-REVOQUE'); // partage revoque : redevient candidat
  const revokedFarm = await farm(ids['QA-05-CONSENTEMENT-REVOQUE']);
  await db.query(`INSERT INTO consents (user_id, farm_id, scope, granted, text_version, revoked_at) VALUES ($1, $2, 'partage_veterinaire', true, 'v1', now())`, [ids['QA-05-CONSENTEMENT-REVOQUE'], revokedFarm]);
  await user('QA-05-PERIMETRE-AGENT');
  const scopedFarm = await farm(ids['QA-05-PERIMETRE-AGENT']);
  const agent = await user('AGENT-DE-L-ORGANISATION');
  await db.query(`INSERT INTO memberships (user_id, organisation_id, role, farmer_scope) VALUES ($1, $2, 'agent', $3)`, [agent, o, JSON.stringify([scopedFarm])]);
  await user('QA-05-IMPORT');
  await db.query(`INSERT INTO import_jobs (kind, organisation_id, rows) VALUES ('farmers', $1, $2)`, [o, JSON.stringify([{ phone: await phoneOf(ids['QA-05-IMPORT']), name: 'X' }])]);
  await user('QA-05-SUPPRESSION-DEMANDEE');
  await db.query(`INSERT INTO account_requests (user_id, type, status) VALUES ($1, 'suppression', 'recue')`, [ids['QA-05-SUPPRESSION-DEMANDEE']]);
  await user('QA-05-RESTAURE-JAMAIS-REPRIS');
  await item(await run('termine'), ids['QA-05-RESTAURE-JAMAIS-REPRIS'], { status: 'exclu', reason: 'restaure' });
  await user('QA-05-ESSAI-PENDANT-PREAVIS'); // un essai demarre apres le preavis (empreinte rendue au compte)
  await item(noticeRun, ids['QA-05-ESSAI-PENDANT-PREAVIS'], { notice: ago(10) });
  await db.query(`INSERT INTO trial_grants (hash_key_id, phone_hmac, user_id, trial_code, source, granted_at) VALUES ('k1', $1, $2, 'essai_standard', 'me_trial', $3)`, [trialFingerprint('phone', randomUUID(), PEPPER), ids['QA-05-ESSAI-PENDANT-PREAVIS'], ago(4)]);
  await user('QA-05-EXPORT-PENDANT-PREAVIS');
  await item(noticeRun, ids['QA-05-EXPORT-PENDANT-PREAVIS'], { notice: ago(10) });
  await db.query(`INSERT INTO account_requests (user_id, type, status, requested_at) VALUES ($1, 'export', 'en_cours', $2)`, [ids['QA-05-EXPORT-PENDANT-PREAVIS'], ago(2)]);
  await user('QA-05-PAYE-PENDANT-PREAVIS');
  await item(noticeRun, ids['QA-05-PAYE-PENDANT-PREAVIS'], { notice: ago(10) });
  await payment(ids['QA-05-PAYE-PENDANT-PREAVIS'], 'echoue', { created_at: ago(1), updated_at: ago(120) }); // echec ancien (non exclu en soi) mais initie apres le preavis
  await user('QA-05-VERIFIE-APRES-PREAVIS', { phone_verified_at: ago(2) }); // premiere verification par code apres le preavis (compte invite ou importe)
  await item(noticeRun, ids['QA-05-VERIFIE-APRES-PREAVIS'], { notice: ago(10) });
  await user('QA-05-EXPORT-AVANT-PREAVIS'); // export demande AVANT le preavis : ne compte pas
  await item(noticeRun, ids['QA-05-EXPORT-AVANT-PREAVIS'], { notice: ago(10) });
  await db.query(`INSERT INTO account_requests (user_id, type, status, requested_at) VALUES ($1, 'export', 'termine', $2)`, [ids['QA-05-EXPORT-AVANT-PREAVIS'], ago(40)]);

  // Never candidates: created after go-live, deleted, closed.
  await user('QA-05-INSCRIT-APRES', { created_at: new Date(GO_LIVE.getTime() + 3600_000) });
  await user('SUPPRIME', { deleted_at: ago(1) });
  await user('CLOTURE', { account_status: 'cloture' });

  usersBefore = await q(`SELECT id, md5(to_jsonb(u)::text) AS h FROM users u ORDER BY id`);
  before = await snapshot();
  report = await pass();
  afterFirst = await snapshot();
}, 180_000);

afterAll(async () => {
  await ds?.destroy();
  await db?.end();
});

describe('DI-02 essai a blanc : decomptes', () => {
  it('candidats = comptes vivants crees avant la mise en ligne (ni supprime, ni cloture, ni cree apres)', () => {
    const candidates = Object.keys(ids).filter((k) => !['QA-05-INSCRIT-APRES', 'SUPPRIME', 'CLOTURE'].includes(k));
    expect(report.total_candidats).toBe(candidates.length);
  });

  it('total_candidats = perimetre_final + exclus (aucun compte perdu)', () => {
    const excluded = Object.values(report.par_motif_exclusion).reduce((a, b) => a + b, 0);
    expect(report.perimetre_final + excluded).toBe(report.total_candidats);
    expect(report.relecture).toEqual({ confirmes: report.perimetre_final, exclus: 0, reportes: 0, hors_perimetre: 0 });
  });

  it('perimetre final : les comptes libres, la ligne decouverte sans trace, l echec ancien sans debit, le preavis sans activite', () => {
    expect(report.perimetre_final).toBe(11);
  });

  it('par motif (premier motif applicable)', () => {
    expect(report.par_motif_exclusion).toEqual({
      paiement_au_nom: 6, // rembourse, en cours, a verifier, echec recent, echec dans un rapprochement, paiement par numero
      payeur_organisation: 1,
      abonnement_paye: 1,
      formule_non_retiree: 1,
      trace_facturation: 1,
      essai_accorde: 3, // essai, empreinte du numero, essai pendant le preavis
      adhesion: 5, // actif, retire, veterinaire, agent, et l'agent qui porte le perimetre
      compte_plateforme: 1,
      ferme_organisation: 1,
      ferme_partagee: 3, // partage veterinaire, perimetre d'agent, import
      suppression_demandee: 1,
      cree_apres_mise_en_ligne: 0,
      actif_pendant_preavis: 3, // export, paiement initie, premiere verification par code, tous apres le preavis
      restaure: 1,
    });
  });

  it('par motif cumule : un compte peut compter dans plusieurs motifs', () => {
    expect(report.par_motif_cumule.actif_pendant_preavis).toBe(4); // essai, export, paiement, verification apres le preavis
    expect(report.par_motif_cumule.trace_facturation).toBeGreaterThanOrEqual(2); // reecrit en decouverte + payeur d'organisation (actor_id)
  });

  it('synchronises, connectes, fermes, rappels ouverts, canaux, preavis non remis', () => {
    expect(report.synchronises_30_jours).toBe(1);
    expect(report.connectes_30_jours).toBe(2);
    expect(report.avec_fermes).toBe(2); // le compte libre et celui du consentement revoque
    expect(report.avec_rappels_ouverts).toBe(1);
    // sms : numero prouve (deux canaux, rebondi, non remis, sans activite, adresse non verifiee) ; e-mail 1.4.0 : verifie, ou non verifiee d'un compte d'avant la bascule a numero prouve, sans rebond
    expect(report.preavis.par_canal).toEqual({ sms: 5, email: 2, sms_et_email: 2, application_seule: 6, email_sans_date_du_preavis: 1 });
    expect(report.preavis.preavis_non_remis).toBe(1);
  });

  it('retired_plans lu des packs publies', async () => {
    expect(report.retired_plans).toEqual(['decouverte']);
    expect(await retiredPlanCodes(tx)).toEqual(['decouverte']);
  });
});

describe('DI-02 un compte par cas QA-05 (relecture par compte)', () => {
  it.each([
    ['QA-05-REMBOURSE', 'paiement_au_nom'],
    ['QA-05-PAIEMENT-EN-COURS', 'paiement_au_nom'],
    ['QA-05-PAIEMENT-A-VERIFIER', 'paiement_au_nom'],
    ['QA-05-ECHEC-RECENT', 'paiement_au_nom'],
    ['QA-05-ECHEC-ANCIEN-DANS-UN-RAPPROCHEMENT', 'paiement_au_nom'],
    ['QA-05-PAIEMENT-PAR-NUMERO', 'paiement_au_nom'],
    ['QA-05-PAYEUR-ORGANISATION', 'payeur_organisation'],
    ['QA-05-ABONNEMENT-PAYE', 'abonnement_paye'],
    ['QA-05-ABONNEMENT-FINI', 'formule_non_retiree'],
    ['QA-05-REMBOURSE-REECRIT-DECOUVERTE', 'trace_facturation'],
    ['QA-05-ESSAI', 'essai_accorde'],
    ['QA-05-ESSAI-EMPREINTE', 'essai_accorde'],
    ['QA-05-MEMBRE-ACTIF', 'adhesion'],
    ['QA-05-MEMBRE-RETIRE', 'adhesion'],
    ['QA-05-VETERINAIRE', 'adhesion'],
    ['QA-05-AGENT', 'adhesion'],
    ['QA-05-PLATEFORME', 'compte_plateforme'],
    ['QA-05-FERME-ORGANISATION', 'ferme_organisation'],
    ['QA-05-PARTAGE-VETERINAIRE', 'ferme_partagee'],
    ['QA-05-PERIMETRE-AGENT', 'ferme_partagee'],
    ['QA-05-IMPORT', 'ferme_partagee'],
    ['QA-05-SUPPRESSION-DEMANDEE', 'suppression_demandee'],
    ['QA-05-INSCRIT-APRES', 'cree_apres_mise_en_ligne'],
    ['QA-05-ESSAI-PENDANT-PREAVIS', 'essai_accorde'],
    ['QA-05-EXPORT-PENDANT-PREAVIS', 'actif_pendant_preavis'],
    ['QA-05-PAYE-PENDANT-PREAVIS', 'actif_pendant_preavis'],
    ['QA-05-VERIFIE-APRES-PREAVIS', 'actif_pendant_preavis'],
    ['QA-05-RESTAURE-JAMAIS-REPRIS', 'restaure'],
  ])('%s -> exclu (%s)', async (name, reason) => {
    const r = await recheckAccount(tx, ids[name], ctx(['decouverte']));
    expect(r.status).toBe('exclu');
    expect(r.reason).toBe(reason);
  });

  it.each(['LIBRE-DEUX-CANAUX', 'QA-05-PREAVIS-EMAIL-NON-VERIFIE', 'LIBRE-EMAIL-NON-PROUVE-SANS-NUMERO-PROUVE', 'LIBRE-APPLICATION-SEULE', 'DECOUVERTE-REECRITE-SANS-TRACE', 'ECHEC-ANCIEN-SANS-DEBIT', 'QA-05-CONSENTEMENT-REVOQUE', 'PREAVIS-NON-REMIS', 'PREAVIS-REMIS-SANS-ACTIVITE', 'QA-05-EXPORT-AVANT-PREAVIS'])(
    '%s -> dans le perimetre',
    async (name) => {
      expect((await recheckAccount(tx, ids[name], ctx(['decouverte']))).status).toBe('perimetre');
    },
  );

  it('compte supprime ou cloture : hors perimetre, jamais un motif', async () => {
    expect(await recheckAccount(tx, ids.SUPPRIME, ctx(['decouverte']))).toMatchObject({ status: 'hors_perimetre', reason: null });
    expect(await recheckAccount(tx, ids.CLOTURE, ctx(['decouverte']))).toMatchObject({ status: 'hors_perimetre', reason: null });
  });

  it('une plan retire est lu des packs : sans pack, la ligne decouverte devient « formule non retiree »', async () => {
    expect((await recheckAccount(tx, ids['DECOUVERTE-REECRITE-SANS-TRACE'], ctx([]))).reason).toBe('formule_non_retiree');
  });
});

describe('DI-02 activeDuringNotice (Q-ESSAI-21)', () => {
  const since = ago(10);
  it('essai demarre, export demande, paiement initie apres le preavis : actif', async () => {
    for (const name of ['QA-05-ESSAI-PENDANT-PREAVIS', 'QA-05-EXPORT-PENDANT-PREAVIS', 'QA-05-PAYE-PENDANT-PREAVIS']) expect(await activeDuringNotice(tx, ids[name], since)).toBe(true);
  });
  it('une simple connexion, un export d avant le preavis, un compte sans activite : pas actif', async () => {
    for (const name of ['PREAVIS-REMIS-SANS-ACTIVITE', 'QA-05-EXPORT-AVANT-PREAVIS', 'LIBRE-APPLICATION-SEULE']) expect(await activeDuringNotice(tx, ids[name], since)).toBe(false);
  });
  it('sans preavis envoye (since null) : jamais actif ; lisible par un client pg comme par une DataSource', async () => {
    expect(await activeDuringNotice(tx, ids['QA-05-ESSAI-PENDANT-PREAVIS'], null)).toBe(false);
    expect(await activeDuringNotice(db, ids['QA-05-ESSAI-PENDANT-PREAVIS'], since)).toBe(true);
  });
  it('premiere verification par code apres le preavis (compte invite ou importe) : actif ; avant : non', async () => {
    expect(await activeDuringNotice(tx, ids['QA-05-VERIFIE-APRES-PREAVIS'], since)).toBe(true);
    expect(await activeDuringNotice(tx, ids['QA-05-VERIFIE-APRES-PREAVIS'], ago(1))).toBe(false);
  });
});

describe('DI-02 aucune ecriture, deux passes = meme etat', () => {
  it('apres la premiere passe, aucune table n a bouge', () => {
    expect(afterFirst).toEqual(before);
    expect(report.ecritures).toBe(0);
  });

  it('une seconde passe rend le meme rapport (hors horodatage) et laisse le meme etat', async () => {
    const second = await pass();
    expect({ ...second, generated_at: null }).toEqual({ ...report, generated_at: null });
    expect(await snapshot()).toEqual(afterFirst);
  });

  it('aucun compte touche, du perimetre ou hors perimetre : chaque ligne users est identique', async () => {
    expect(await q(`SELECT id, md5(to_jsonb(u)::text) AS h FROM users u ORDER BY id`)).toEqual(usersBefore);
    expect(usersBefore.length).toBeGreaterThan(40);
  });
});

describe('DI-02 paiement pendant la passe, sous verrou', () => {
  it('verrou checkout occupe : le compte est reporte (pas exclu, pas confirme), puis exclu une fois le paiement inscrit', async () => {
    const id = await user('QA-05-PAIEMENT-PENDANT-LA-PASSE');
    const holder = new Client({ connectionString: TEST_DB });
    await holder.connect();
    try {
      await holder.query('BEGIN'); // a checkout in progress: advisory lock of ADR-013, then the payment is written
      await holder.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [`checkout:user:${id}`]);
      const busy = await recheckAccount(tx, id, ctx(['decouverte']));
      expect(busy).toMatchObject({ status: 'reporte', reason: null });
      const during = await pass();
      expect(during.relecture.reportes).toBe(1);
      expect(during.perimetre_final).toBe(report.perimetre_final);
      await holder.query(`INSERT INTO payments (payer_type, payer_id, amount_minor, currency, method, status) VALUES ('user', $1, 5000, 'XAF', 'mobile_money', 'initie')`, [id]);
      await holder.query('COMMIT');
    } finally {
      await holder.end();
    }
    const after = await recheckAccount(tx, id, ctx(['decouverte']));
    expect(after).toMatchObject({ status: 'exclu', reason: 'paiement_au_nom' });
  });

  it('ligne users verrouillee par une autre transaction : reporte, la passe continue', async () => {
    const id = await user('QA-05-LIGNE-VERROUILLEE');
    const holder = new Client({ connectionString: TEST_DB });
    await holder.connect();
    try {
      await holder.query('BEGIN');
      await holder.query(`SELECT id FROM users WHERE id = $1 FOR UPDATE`, [id]);
      expect(await recheckAccount(fromClient(db), id, ctx(['decouverte']))).toMatchObject({ status: 'reporte' });
      await holder.query('ROLLBACK');
    } finally {
      await holder.end();
    }
    expect((await recheckAccount(fromClient(db), id, ctx(['decouverte']))).status).toBe('perimetre');
  });
});

describe('DI-02 configuration', () => {
  it('sans poivre d empreinte, la passe refuse (X-TRIAL ne peut pas etre verifie) au lieu de sous-exclure', async () => {
    const kept = process.env.TRIAL_HASH_PEPPER;
    delete process.env.TRIAL_HASH_PEPPER;
    try {
      await expect(pass()).rejects.toBeInstanceOf(PurgeConfigError);
    } finally {
      process.env.TRIAL_HASH_PEPPER = kept;
    }
  });
});
