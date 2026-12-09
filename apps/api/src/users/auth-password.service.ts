import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { Counter } from 'prom-client';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser } from '../common/auth';
import { isSiteAccount } from '../common/site-account';
import { AppError, Errors } from '../common/errors';
import { normaliseEmail, SIGNUP_LIMITS } from '../common/security/signup-identity';
import { E164, isEmailAddress, maskEmail, normalisePhone, phoneFormatError, renderTemplate } from '../common/text';
import { config } from '../config';
import { User } from '../database/entities';
import { MessagingService } from '../notifications/messaging.service';
import { KvService } from '../common/kv.service';
import { MetricsService } from '../metrics/metrics.service';
import { ParamsService } from '../params/params.service';
import { AuditService } from '../audit/audit.service';
import { AUTH_EMAILS, AuthEmailCode, FORGOT_PATH, MailLang } from './auth-emails';
import { AuthLimits, subjectKey } from './auth-limits';
import { AuthService } from './auth.service';
import { hashLinkToken, LINK_TTL_S, linkUrl, newLinkToken, publicAppBase } from './link-tokens';
import { PasswordHasher } from './password-hasher.service';
import { assertPasswordPolicy } from './password-policy';
import { guardedTrial, TRIAL_STARTER, TrialStarter } from './trial-starter';

export type Identifier = { kind: 'phone' | 'email'; value: string };

/** First password for an account without one (old mobile accounts): the session must come from a login of less than 15 min (ADR-020 E). */
export const REAUTH_WINDOW_S = 15 * 60;

/**
 * Numero E.164 (normalise, aucun pays suppose) ou adresse e-mail (espaces retires, minuscules). 422 `fields.identifier` sinon : la forme
 * seule, jamais l'existence d'un compte.
 */
export function parseIdentifier(raw: string): Identifier {
  const text = raw.trim();
  if (text.includes('@')) {
    const email = normaliseEmail(text);
    if (!email || !isEmailAddress(email)) throw Errors.validation({ identifier: 'adresse e-mail invalide' });
    return { kind: 'email', value: email };
  }
  const phone = normalisePhone(text);
  if (!E164.test(phone)) throw Errors.validation({ identifier: phoneFormatError() });
  return { kind: 'phone', value: phone };
}

interface AccountRow {
  id: string;
  phone: string;
  email: string | null;
  locale: string;
  country: string;
  account_status: string;
  password_hash: string | null;
  phone_verified_at: Date | null;
  email_verified_at: Date | null;
  created_at: Date;
  /** ADR-022 : 'site' (cree par email/verify) | 'hors_site'. */
  account_origin: string;
}

const COLUMNS = `id, phone, email, locale, country, account_status, password_hash, phone_verified_at, email_verified_at, created_at, account_origin`;

/** Gabarit de pack du SMS « mot de passe change » (x-sms.auth_password_changed, global.core 1.4.0, MP-06). */
export const PASSWORD_CHANGED_SMS = 'auth_password_changed';
/**
 * M-4 (revue securite) : au plus 3 SMS « mot de passe change » par compte et par 24 h glissantes (cle KV par compte). Au-dela, aucun SMS (le
 * changement reste fait, l'e-mail d'avis part comme avant), compteur rf_auth_notice_capped_total{template}. Borne le cout et le harcelement d'un
 * numero par des reinitialisations repetees.
 */
export const PASSWORD_CHANGED_SMS_CAP = Object.freeze({ max: 3, windowMs: 24 * 3_600_000 });

/**
 * Regle du lien de reinitialisation par e-mail (Q-MDP-18, C24 ; auth-mot-de-passe 0.4.0) : adresse verifiee, OU compte d'avant l'inscription P1.4
 * (created_at < SIGNUP_CUTOVER_AT ; variable absente : aucun compte « d'avant ») dont le NUMERO est prouve. Un compte sans aucune preuve ne recoit
 * aucun lien. Meme regle en SQL : RESET_LINK_SQL (relue par reset pour un lien delivery = email).
 */
export function resetLinkAllowed(u: Pick<AccountRow, 'email_verified_at' | 'phone_verified_at' | 'created_at'>, cutover: Date | null): boolean {
  return u.email_verified_at !== null || (cutover !== null && u.phone_verified_at !== null && u.created_at.getTime() < cutover.getTime());
}

/** `resetLinkAllowed` en SQL sur une ligne `users` (alias `u`), la bascule en parametre (timestamptz ou NULL). */
export const RESET_LINK_SQL = (cutoverParam: string): string =>
  `(u.email_verified_at IS NOT NULL OR (${cutoverParam}::timestamptz IS NOT NULL AND u.phone_verified_at IS NOT NULL AND u.created_at < ${cutoverParam}::timestamptz))`;

/** Compte dont le mot de passe vient de changer (reset ou changement connecte) : ce que lit afterChange. */
interface ChangedAccount {
  id: string;
  phone: string;
  email: string | null;
  locale: string;
  country: string;
  account_origin: string;
  phone_verified_at: Date | null;
}

/** Lignes touchees d'un UPDATE ... RETURNING par TypeORM (driver pg : `[lignes, nombre]`). */
const touched = (res: unknown): number => (Array.isArray(res) && Array.isArray(res[0]) ? res[0].length : 0);
const INACTIVE = ['cloture', 'suspendu'];

const invalidCredentials = () =>
  new AppError('UNAUTHENTICATED', "Identifiant ou mot de passe incorrect. Pas encore de mot de passe ? Utilisez « Mot de passe oublié ».", {
    details: { rule: 'AUTH-INVALID-CREDENTIALS' },
  });
const linkInvalid = () => Errors.business('AUTH-LINK-INVALID', "Ce lien n'est plus valable. Demandez-en un nouveau.");

/**
 * D-13, ADR-020 : connexion par mot de passe, oubli et reinitialisation par lien e-mail, changement connecte.
 * Aucun oracle d'existence : meme 401, meme 202, memes 429 (cles de limite independantes du compte), un seul calcul scrypt par verification.
 */
@Injectable()
export class AuthPasswordService {
  private readonly logger = new Logger('AuthPassword');
  /** rf_auth_notice_failures_total{template} : avis de compte non envoye (gabarit de pack absent, envoi en echec). */
  private readonly noticeFailures: Counter<'template'>;
  /** rf_auth_notice_capped_total{template} : avis SMS non envoye, plafond par compte atteint (M-4). */
  private readonly noticeCapped: Counter<'template'>;

  constructor(
    private readonly ds: DataSource,
    private readonly hasher: PasswordHasher,
    private readonly limits: AuthLimits,
    private readonly auth: AuthService,
    private readonly messaging: MessagingService,
    private readonly audit: AuditService,
    private readonly params: ParamsService,
    private readonly metrics: MetricsService,
    private readonly kv: KvService,
    /** Preuve tardive de l'adresse au reset (recordProof, x-trial-start.fingerprints.later_proof) ; absent (branche isolee) : rien. */
    @Optional() @Inject(TRIAL_STARTER) private readonly trial?: TrialStarter,
  ) {
    const name = 'rf_auth_notice_failures_total';
    this.noticeFailures =
      (metrics.registry.getSingleMetric(name) as Counter<'template'> | undefined) ??
      new Counter({ name, help: 'Avis de compte (auth) non envoyes : gabarit de pack absent ou envoi en echec', labelNames: ['template'] as const, registers: [metrics.registry] });
    this.noticeFailures.inc({ template: PASSWORD_CHANGED_SMS }, 0);
    const capped = 'rf_auth_notice_capped_total';
    this.noticeCapped =
      (metrics.registry.getSingleMetric(capped) as Counter<'template'> | undefined) ??
      new Counter({ name: capped, help: 'Avis SMS de compte (auth) non envoyes : plafond par compte atteint', labelNames: ['template'] as const, registers: [metrics.registry] });
    this.noticeCapped.inc({ template: PASSWORD_CHANGED_SMS }, 0);
  }

  async onModuleInit(): Promise<void> {
    // Le hache factice des identifiants inconnus est cree au demarrage (jamais pendant la premiere requete).
    await this.hasher.warm();
  }

  private async find(id: Identifier): Promise<AccountRow | null> {
    const rows: AccountRow[] =
      id.kind === 'phone'
        ? await this.ds.query(`SELECT ${COLUMNS} FROM users WHERE phone = $1 AND deleted_at IS NULL`, [id.value])
        : await this.ds.query(`SELECT ${COLUMNS} FROM users WHERE lower(email) = $1 AND deleted_at IS NULL LIMIT 2`, [id.value]);
    // Deux comptes pour une meme adresse (casse differente, hors index unique de la phase 2) : aucun n'est choisi.
    return rows.length === 1 ? rows[0] : null;
  }

  /**
   * POST /auth/login. Les limites sont lues AVANT le hachage. Echec (identifiant inconnu, mot de passe faux, compte sans mot de passe) :
   * meme 401. Seul un mot de passe juste revele un etat : 403 AUTH-ACCOUNT-INACTIVE ou AUTH-EMAIL-UNVERIFIED (ni numero ni adresse prouves,
   * ou inscription en attente). Un compte du site (adresse prouvee, numero non prouve) se connecte : email_verified_at OU phone_verified_at.
   */
  async login(identifier: string, password: string, ip?: string) {
    const id = parseIdentifier(identifier);
    const key = subjectKey(id.value);
    await this.limits.assertLoginAllowed(key, ip);
    const user = await this.find(id);
    // Un seul calcul scrypt dans tous les cas : le haché du compte, sinon le haché factice. JAMAIS le haché d'une demande d'inscription en attente
    // (B2) : sinon register(identifiant d'autrui, P) puis login(identifiant, P) dirait si l'identifiant a deja un compte.
    const verdict = await this.hasher.verify(password, user?.password_hash ?? null);
    if (!user || !verdict.ok) {
      await this.limits.registerLoginFailure(key, ip);
      throw invalidCredentials();
    }
    if (INACTIVE.includes(user.account_status)) throw new AppError('FORBIDDEN', 'Compte inactif', { details: { rule: 'AUTH-ACCOUNT-INACTIVE' } });
    // La preuve du numero (code) OU de l'adresse (lien) : sans l'une des deux un mot de passe ne suffit pas.
    if (!user.phone_verified_at && !user.email_verified_at) {
      throw new AppError('FORBIDDEN', "Confirmez d'abord votre adresse e-mail avec le lien reçu.", { details: { rule: 'AUTH-EMAIL-UNVERIFIED' } });
    }
    // The hash computation is long: a reset or a change may have committed since the row was read. The session is opened only if the hash
    // the password was checked against is STILL the account's (conditional write, same transaction as the refresh token: a reset that follows
    // revokes it). Otherwise the same 401 as a wrong password (no oracle, and no session for a password that was just replaced).
    const current = user.password_hash as string;
    // Inside the transaction ONLY the conditional UPDATE and the refresh token INSERT (one connection): the profile of the response is read after
    // the COMMIT, on another connection (no request on the pool while this transaction holds its connection: 10 concurrent logins would freeze it).
    const opened = await this.ds.transaction(async (em) => {
      const [rows]: [Array<{ id: string }>, number] = await em.query(`UPDATE users SET last_active_at = now() WHERE id = $1 AND password_hash = $2 RETURNING id`, [user.id, current]);
      if (!rows.length) return null;
      const full = await em.getRepository(User).findOneOrFail({ where: { id: user.id } });
      return { full, tokens: await this.auth.persistSession(full, em) };
    });
    if (!opened) {
      await this.limits.registerLoginFailure(key, ip);
      throw invalidCredentials();
    }
    await this.limits.clearLoginPair(key, ip);
    if (verdict.rehash) await this.rehash(user.id, password, current);
    await this.audit.record({ entity: 'users', entity_id: user.id, action: 'access', actor: { id: user.id, platform_roles: [] }, actor_role: 'utilisateur', diff: { field: 'password', event: 'login' } });
    return this.auth.issue(opened.full, opened.tokens);
  }

  /** Parametres de hachage changes : le haché est refait avec les parametres courants, sans toucher password_changed_at (aucune session fermee). */
  private async rehash(userId: string, password: string, previous: string): Promise<void> {
    const fresh = await this.hasher.hash(password);
    // Conditional: never over a hash a reset replaced in the meantime.
    await this.ds.query(`UPDATE users SET password_hash = $2, updated_at = now() WHERE id = $1 AND password_hash = $3`, [userId, fresh, previous]);
  }

  /**
   * POST /auth/password/forgot : 202 { sent: true, retry_after_s: 60 } dans tous les cas. Le lien ne part qu'a l'adresse d'un compte actif,
   * jamais au-dela des limites (AUTH-L07, budget e-mail SIG-L12), jamais sans connecteur e-mail en production. Le meme travail est fait
   * dans tous les cas : trois compteurs, une lecture, un jeton tire, une transaction avec la meme revocation et le meme INSERT (qui n'ecrit
   * rien quand rien ne doit partir). Le jeton n'est jamais journalise.
   */
  async forgot(identifier: string, ip?: string) {
    const cfg = config();
    const id = parseIdentifier(identifier);
    const { send: underLimits } = await this.limits.takeLinkRequest(subjectKey(id.value), ip);
    const user = await this.find(id);
    const deliverable = !(cfg.production && cfg.emailProvider !== 'connector') && publicAppBase() !== null;
    // Q-MDP-18 + C24 (0.4.0) : adresse verifiee, OU compte d'avant l'inscription P1.4 a numero prouve, tant que personne d'autre n'a prouve l'adresse
    // (a cette preuve l'adresse est retiree du compte). Variable absente ou illisible : aucun compte « d'avant ».
    const eligible = !!user && resetLinkAllowed(user, cfg.signupCutoverAt);
    const to = user && eligible && !INACTIVE.includes(user.account_status) && isEmailAddress(user.email) && deliverable ? user.email : null;
    const budget = await this.limits.takeEmailBudget(SIGNUP_LIMITS.email_daily_budget.limit, underLimits && to !== null);
    const send = underLimits && budget && to !== null;
    const { token, hash } = newLinkToken();
    // Over a limit, the open link of the real account is NOT revoked (a third party would otherwise cancel the e-mailed link by spamming): same
    // statements on a random owner, which matches no row.
    const owner = send && user ? user.id : randomUUID();
    await this.ds.transaction(async (em) => {
      await em.query(`UPDATE auth_link_tokens SET revoked_at = now(), updated_at = now() WHERE user_id = $1 AND purpose = 'password_reset' AND consumed_at IS NULL AND revoked_at IS NULL`, [owner]);
      await em.query(
        `INSERT INTO auth_link_tokens (purpose, user_id, email, token_hash, delivery, expires_at)
         SELECT 'password_reset', $1, $2, $3, 'email', now() + make_interval(secs => $4) WHERE $5::boolean`,
        [owner, to, hash, LINK_TTL_S.password_reset_email, send],
      );
    });
    const answer: { sent: true; retry_after_s: number; dev_link?: string } = { sent: true, retry_after_s: 60 };
    if (!send || !user || !to) {
      this.logger.log('lien de reinitialisation non envoye (pas de compte actif avec adresse, limite atteinte, ou canal e-mail non branche)');
      return answer;
    }
    const link = linkUrl('password_reset', token) as string; // non nul : `deliverable` l'exige
    const lang: MailLang = user.locale === 'en' ? 'en' : 'fr';
    setImmediate(() => {
      this.deliver('auth_password_reset', user, to, lang, { link }).catch((e: Error) => this.logger.error(`envoi du lien a ${maskEmail(to)} en echec : ${e.message}`));
    });
    return cfg.authDevEchoLinks ? { ...answer, dev_link: link } : answer;
  }

  private async deliver(code: AuthEmailCode, user: Pick<AccountRow, 'id' | 'phone'>, email: string, lang: MailLang, vars: Record<string, string>): Promise<void> {
    const mail = AUTH_EMAILS[code][lang];
    await this.messaging.send({
      channel: 'email',
      phone: user.phone,
      email,
      subject: mail.subject,
      text: renderTemplate(mail.text, vars),
      template_code: code,
      lang,
      user_id: user.id,
      sensitive: true,
    });
  }

  /**
   * POST /auth/password/reset. La politique est controlee AVANT la consommation du jeton (un refus garde le lien utilisable), le haché est
   * calcule avant la transaction. Une transaction : jeton consomme (UPDATE ... RETURNING atomique, usage unique), mot de passe pose,
   * autres liens et tous les refresh tokens revoques, audit. Aucune session ouverte.
   */
  async reset(token: string, password: string, ip?: string) {
    await this.limits.assertLinkAllowed(ip);
    const tokenHash = hashLinkToken(token);
    // C24 (0.4.0) : un lien e-mail n'est valable que si le compte satisfait ENCORE la regle de forgot (un jeton emis avant ne la contourne pas) ;
    // un lien d'exploitation (operator) n'y est pas soumis.
    const rows: Array<{
      id: string; user_id: string; delivery: string; phone: string; email: string | null; token_email: string | null; locale: string; country: string; account_origin: string;
      phone_verified_at: Date | null;
    }> = await this.ds.query(
      `SELECT t.id, t.user_id, t.delivery, t.email AS token_email, u.phone, u.email, u.locale, u.country, u.account_origin, u.phone_verified_at
         FROM auth_link_tokens t JOIN users u ON u.id = t.user_id
        WHERE t.token_hash = $1 AND t.purpose = 'password_reset' AND t.consumed_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > now()
          AND u.deleted_at IS NULL AND u.account_status <> ALL($2)
          AND (t.delivery = 'operator' OR (t.email = u.email AND ${RESET_LINK_SQL('$3')}))`,
      [tokenHash, INACTIVE, config().signupCutoverAt],
    );
    const row = rows[0];
    if (!row) {
      await this.limits.registerInvalidLink(ip);
      throw linkInvalid();
    }
    assertPasswordPolicy('password', password, { phone: row.phone, email: row.email });
    const fresh = await this.hasher.hash(password);
    const changed = await this.ds.transaction(async (em) => {
      const used = await em.query(
        `UPDATE auth_link_tokens SET consumed_at = now(), updated_at = now()
          WHERE id = $1 AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now() RETURNING id`,
        [row.id],
      );
      // TypeORM rend `[lignes, nombre]` pour un UPDATE ... RETURNING (driver pg) : le nombre de lignes touchees decide.
      if (!touched(used)) return false;
      await this.applyNewPassword(em, row.user_id, fresh, { event: 'reset', delivery: row.delivery });
      if (row.delivery === 'email') await this.proveEmailByReset(em, { user_id: row.user_id, token_email: row.token_email, origin: row.account_origin });
      return true;
    });
    if (!changed) {
      await this.limits.registerInvalidLink(ip);
      throw linkInvalid();
    }
    await this.afterChange({ ...row, id: row.user_id });
    return { status: 'mot_de_passe_change' as const };
  }

  /** Effets communs du reset et du changement (x-sessions) : mot de passe, fermeture des sessions, autres liens revoques, audit. */
  private async applyNewPassword(em: EntityManager, userId: string, fresh: string, diff: Record<string, unknown>): Promise<void> {
    await em.query(`UPDATE users SET password_hash = $2, password_changed_at = $3, updated_at = now() WHERE id = $1`, [userId, fresh, new Date()]);
    await em.query(`UPDATE auth_link_tokens SET revoked_at = now(), updated_at = now() WHERE user_id = $1 AND purpose = 'password_reset' AND consumed_at IS NULL AND revoked_at IS NULL`, [userId]);
    await em.query(`UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL`, [userId]);
    await this.audit.record({ entity: 'users', entity_id: userId, action: 'update', actor: diff.event === 'change' ? { id: userId, platform_roles: [] } : null, actor_role: diff.event === 'change' ? 'utilisateur' : 'lien', diff: { field: 'password', ...diff } }, em);
  }

  /**
   * ADR-022 amende (SEC-05, 0.4.0) : le lien e-mail consomme prouve l'adresse du jeton, qui est celle du compte (relu par la requete du jeton).
   * Dans la transaction du reset : email_verified_at pose s'il manquait (jamais par un lien d'exploitation), empreinte de l'adresse ajoutee a
   * l'essai (recordProof sous guardedTrial : poivre absent, journalise, le reset reussit), audit pour un compte hors_site. L'origine ne change pas.
   */
  private async proveEmailByReset(em: EntityManager, row: { user_id: string; token_email: string | null; origin: string }): Promise<void> {
    const proven = await em.query(
      `UPDATE users SET email_verified_at = now(), updated_at = now()
        WHERE id = $1 AND email IS NOT NULL AND email = $2 AND email_verified_at IS NULL RETURNING id`,
      [row.user_id, row.token_email],
    );
    if (!touched(proven)) return;
    const starter = this.trial;
    if (starter?.recordProof) {
      const record = starter.recordProof.bind(starter);
      await guardedTrial(em, this.logger, 'recordProof', () => record(row.user_id, 'email', em), (kind) => this.metrics.trialFailures.inc({ op: 'recordProof', kind }));
    }
    if (row.origin === 'hors_site') {
      await this.audit.record(
        { entity: 'users', entity_id: row.user_id, action: 'update', actor: null, actor_role: 'lien', diff: { field: 'email_verified_at', action: 'email_proven_by_reset' } },
        em,
      );
    }
  }

  /**
   * C24 (x-sms.auth_password_changed, 0.4.2 F-3) : SMS au numero d'un compte qui n'est pas un compte du site (le titulaire du numero est averti),
   * jamais au numero non prouve d'un compte du site. Gabarit de pack ; absent : aucun SMS, erreur journalisee sans numero, compteur. Plafond par compte (M-4,
   * PASSWORD_CHANGED_SMS_CAP) : au-dela, aucun SMS, compteur. Ne leve jamais.
   */
  async smsPasswordChanged(user: { id: string; phone: string; locale: string; country: string }): Promise<void> {
    try {
      const hit = await this.kv.hit(`auth:pwchanged-sms:${user.id}`, PASSWORD_CHANGED_SMS_CAP.windowMs);
      if (hit.count > PASSWORD_CHANGED_SMS_CAP.max) {
        this.noticeCapped.inc({ template: PASSWORD_CHANGED_SMS });
        this.logger.warn(`SMS ${PASSWORD_CHANGED_SMS} non envoye : plafond de ${PASSWORD_CHANGED_SMS_CAP.max} par 24 h atteint ; compte ${user.id}`);
        return;
      }
      const resolved = await this.params.resolveBase(user.country);
      const text = this.params.template(resolved, PASSWORD_CHANGED_SMS, 'sms', user.locale);
      if (!text) {
        this.noticeFailures.inc({ template: PASSWORD_CHANGED_SMS });
        this.logger.error(`SMS ${PASSWORD_CHANGED_SMS} non envoye : gabarit absent du pack (pays ${user.country}, langue ${user.locale}) ; compte ${user.id}`);
        return;
      }
      await this.messaging.send({ channel: 'sms', phone: user.phone, text, template_code: PASSWORD_CHANGED_SMS, lang: user.locale, user_id: user.id });
    } catch (e) {
      this.noticeFailures.inc({ template: PASSWORD_CHANGED_SMS });
      this.logger.error(`SMS ${PASSWORD_CHANGED_SMS} en echec (compte ${user.id}) : ${(e as Error)?.message ?? String(e)}`);
    }
  }

  /**
   * Apres le COMMIT : compteurs L01 et L02 des identifiants du compte effaces ; SMS « mot de passe change » a tout compte qui n'est pas un compte du
   * site (C24, auth-mot-de-passe 0.4.2 : `!isSiteAccount`, donc aussi un compte du site dont le numero a ete prouve depuis) ; e-mail
   * « mot de passe change » si le compte a une adresse.
   */
  private async afterChange(user: ChangedAccount): Promise<void> {
    await this.limits.clearIdentifiers([subjectKey(user.phone), ...(user.email ? [subjectKey(normaliseEmail(user.email) ?? user.email.toLowerCase())] : [])]);
    if (!isSiteAccount(user)) setImmediate(() => void this.smsPasswordChanged(user));
    const base = publicAppBase();
    const email = user.email;
    if (!email || !isEmailAddress(email) || !base) return;
    if (config().production && config().emailProvider !== 'connector') return;
    const lang: MailLang = user.locale === 'en' ? 'en' : 'fr';
    setImmediate(() => {
      this.deliver('auth_password_changed', user, email, lang, { forgot_url: `${base}${FORGOT_PATH}` }).catch((e: Error) =>
        this.logger.error(`envoi de l'avis de changement a ${maskEmail(email)} en echec : ${e.message}`),
      );
    });
  }

  /**
   * DELETE /me (EF-CON-04, BE-MDP-08a) : preuve de la demande de suppression. Un compte AVEC mot de passe le donne (obligatoire ; faux : 403
   * AUTH-CURRENT-PASSWORD, comptes des echecs AUTH-L06, 5 / 15 min : 429) : un compte du site n'a pas de numero prouve, aucun code ne
   * peut lui parvenir. Un compte SANS mot de passe (ancien compte par code) garde la preuve par code : `otp` est rendu, l'appelant la verifie.
   */
  async assertDeletionProof(user: AuthUser, dto: { password?: string }): Promise<'password' | 'otp'> {
    await this.limits.assertAccountAllowed(user.id);
    const rows: Array<{ password_hash: string | null }> = await this.ds.query(`SELECT password_hash FROM users WHERE id = $1 AND deleted_at IS NULL`, [user.id]);
    if (!rows.length) throw Errors.unauthenticated();
    if (!rows[0].password_hash) return 'otp';
    // `== null` (revue A2) : `"password": null` vaut absence (422), jamais un calcul scrypt sur null (500).
    if (dto.password == null) throw Errors.validation({ password: 'obligatoire : le compte a un mot de passe' });
    const verdict = await this.hasher.verify(dto.password, rows[0].password_hash);
    if (!verdict.ok) {
      await this.limits.registerAccountFailure(user.id);
      throw new AppError('FORBIDDEN', 'Mot de passe actuel incorrect.', { details: { rule: 'AUTH-CURRENT-PASSWORD' } });
    }
    await this.limits.clearAccountFailures(user.id);
    return 'password';
  }

  /**
   * POST /me/password : changement (ancien mot de passe obligatoire) ou creation du premier mot de passe d'un ancien compte par code
   * (session de moins de 15 min). Echecs de l'ancien mot de passe : AUTH-L06. Rend une nouvelle paire pour l'appareil courant.
   */
  async changePassword(user: AuthUser, dto: { current_password?: string; new_password: string }) {
    await this.limits.assertAccountAllowed(user.id);
    const rows: Array<AccountRow> = await this.ds.query(`SELECT ${COLUMNS} FROM users WHERE id = $1 AND deleted_at IS NULL`, [user.id]);
    const account = rows[0];
    if (!account) throw Errors.unauthenticated();
    if (account.password_hash) {
      if (dto.current_password == null) throw Errors.validation({ current_password: 'obligatoire : le compte a déjà un mot de passe' });
      const verdict = await this.hasher.verify(dto.current_password, account.password_hash);
      if (!verdict.ok) {
        await this.limits.registerAccountFailure(user.id);
        throw new AppError('FORBIDDEN', 'Mot de passe actuel incorrect.', { details: { rule: 'AUTH-CURRENT-PASSWORD' } });
      }
    } else {
      if (dto.current_password !== undefined) throw Errors.business('AUTH-NO-PASSWORD', "Ce compte n'a pas encore de mot de passe : ne donnez pas de mot de passe actuel.");
      const age = user.auth_time ? Math.floor(Date.now() / 1000) - user.auth_time : Number.POSITIVE_INFINITY;
      if (!(age >= 0 && age <= REAUTH_WINDOW_S)) {
        throw new AppError('FORBIDDEN', 'Reconnectez-vous pour créer votre mot de passe.', { details: { rule: 'AUTH-REAUTH-REQUIRED' } });
      }
    }
    assertPasswordPolicy('new_password', dto.new_password, { phone: account.phone, email: account.email });
    const fresh = await this.hasher.hash(dto.new_password);
    await this.ds.transaction((em) => this.applyNewPassword(em, user.id, fresh, { event: 'change', first: !account.password_hash }));
    await this.limits.clearAccountFailures(user.id);
    await this.afterChange(account);
    const full = await this.ds.getRepository(User).findOneOrFail({ where: { id: user.id } });
    // Every refresh token of the account was revoked in the transaction: this pair is the only open session.
    return this.auth.issue(full);
  }
}
