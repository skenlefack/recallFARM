/**
 * BE-MDP-07 (D-13, ADR-018, ADR-020) : inscription en libre service du site. Mot de passe + lien e-mail, aucun SMS : le numero n'est PAS
 * prouve (users.phone_verified_at nul), l'adresse l'est au clic (users.email_verified_at pose). Aucune session n'est ouverte par
 * l'inscription ni par le clic.
 *
 *  - register  : 202 identique dans tous les cas (numero libre ou pris, adresse libre, deja verifiee ailleurs ou non verifiee ailleurs,
 *                limite par identifiant atteinte) ; 429 seulement par source (IP, prefixe) ou budget d'e-mails ; 422 AVANT tout compteur.
 *  - verify    : consomme le jeton (usage unique), cree le compte, enregistre les consentements (canal web), demarre l'essai dans la MEME
 *                transaction ; 409 SIGNUP-PHONE-TAKEN / SIGNUP-EMAIL-TAKEN.
 *  - resend    : 202 identique ; un renvoi ne prolonge jamais la demande.
 * Les e-mails passent par MessagingService (canal email, sensible : corps jamais garde).
 */
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, randomUUID } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AppError, Errors } from '../common/errors';
import { ipRateKeys, normaliseEmail, phoneRangeKey, SIGNUP_LIMITS, trialEmailKey } from '../common/security/signup-identity';
import { E164, isEmailAddress, isNationalNumber, maskEmail, normalisePhone, phoneFormatError, renderTemplate } from '../common/text';
import { config } from '../config';
import { MessagingService, NO_RECIPIENT_PHONE } from '../notifications/messaging.service';
import { ParamsService } from '../params/params.service';
import { AUTH_EMAILS, AuthEmailCode, LOGIN_PATH, MailLang } from './auth-emails';
import { AuthLimits, subjectKey } from './auth-limits';
import { parseIdentifier } from './auth-password.service';
import { CONSENT_TEXT_TYPE, currentVersionsOf, isSignupOpen, knownTextVersions } from './legal-texts';
import { hashLinkToken, LINK_TTL_S, linkUrl, newLinkToken, publicAppBase } from './link-tokens';
import { PasswordHasher } from './password-hasher.service';
import { assertPasswordPolicy } from './password-policy';
import { EmailVerifiedView, EmailVerifyDto, LinkPreviewView, RegisterAcceptedView, RegisterDto } from './signup.dto';
import { exemptDomains, SignupLimits } from './signup-limits';
import { guardedTrial, TRIAL_STARTER, TrialStarter, TrialStarterResult } from './trial-starter';
import { MetricsService } from '../metrics/metrics.service';

/** Vie d'une demande (SIG-L28) : numero, adresse, nom, consentements et haché sont purges 24 h apres sa creation. */
export const SIGNUP_REQUEST_LIFE_S = SIGNUP_LIMITS.signup_request_life.windowS;
/** Attente avant un renvoi (secondes). */
export const RESEND_COOLDOWN_S = SIGNUP_LIMITS.resend_cooldown.windowS;

const CONSENT_SCOPES_OF_FORM = ['cgu_confidentialite', 'messages_sms', 'messages_whatsapp', 'surveillance_agregats'] as const;
type FormScope = (typeof CONSENT_SCOPES_OF_FORM)[number];
type ConsentChoice = { granted: boolean; text_version: string };

/** Entree normalisee d'une inscription (apres les controles qui n'ont besoin d'aucun compteur). */
export interface RegistrationInput {
  id: string;
  phone: string;
  phoneRange: string;
  email: string;
  emailKey: string;
  fullName: string | null;
  locale: MailLang;
  country: string;
  consents: Partial<Record<FormScope, ConsentChoice>>;
  bodyHash: string;
}

const linkInvalid = () => Errors.business('AUTH-LINK-INVALID', "Ce lien n'est plus valable. Si vous avez déjà confirmé, connectez-vous. Sinon, demandez-en un nouveau.");
const rateLimited = (retryAfterS: number) => Errors.rateLimited(retryAfterS, 'SIGNUP-RATE');

/** Empreinte du corps SANS le mot de passe (idempotence : meme id et meme corps = meme reponse, autre corps = 409). */
export function registrationBodyHash(parts: Omit<RegistrationInput, 'bodyHash' | 'country' | 'phoneRange' | 'emailKey'>): string {
  const sorted = Object.fromEntries(Object.entries(parts.consents).sort(([a], [b]) => (a < b ? -1 : 1)));
  const canonical = JSON.stringify({ phone: parts.phone, email: parts.email, full_name: parts.fullName, locale: parts.locale, consents: sorted });
  return createHash('sha256').update(canonical).digest('hex');
}

interface PendingRow {
  id: string;
  phone: string;
  email: string;
  email_norm: string;
  locale: string;
  last_sent_at: Date | null;
}

@Injectable()
export class SignupService {
  private readonly logger = new Logger('Signup');

  constructor(
    private readonly ds: DataSource,
    private readonly hasher: PasswordHasher,
    private readonly limits: AuthLimits,
    private readonly signupLimits: SignupLimits,
    private readonly messaging: MessagingService,
    private readonly params: ParamsService,
    private readonly audit: AuditService,
    @Optional() @Inject(TRIAL_STARTER) private readonly trial?: TrialStarter,
    /** Compte des echecs de l'essai rattrapes (rf_trial_failures_total) ; optionnel pour les tests unitaires. */
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  /**
   * Inscription ouverte ? (textes legaux valides et SIGNUP_CUTOVER_AT posee et passee, en production ; toujours vrai ailleurs). Lu par SignupOpenGuard
   * (422 SIGNUP-CLOSED avant toute validation) et par `GET /v1/countries` (`signup_open`) : une seule fonction.
   */
  isOpen(): boolean {
    return isSignupOpen({ production: config().production, cutoverAt: config().signupCutoverAt });
  }

  /** f-6 : en production, l'essai (BB-01) est obligatoire : sans lui, tous les comptes du site seraient crees en lecture seule. */
  onModuleInit(): void {
    if (config().production && !this.trial) throw new Error('SignupService : aucun fournisseur TRIAL_STARTER en production (lier TrialService, BB-01) : demarrage refuse');
  }

  /**
   * Controles qui ne dependent d'aucun compte et n'ont besoin d'aucun compteur : 422 AVANT tout compteur (une entree invalide ne cree
   * aucune cle de limite). Numero E.164 d'un pays servi (SIGNUP-COUNTRY), adresse conforme a normaliseEmail, consentement des CGU accepte
   * et d'une version publiee, politique du mot de passe.
   */
  async parse(dto: RegisterDto): Promise<RegistrationInput> {
    const phone = normalisePhone(dto.phone);
    if (!E164.test(phone)) throw Errors.validation({ phone: phoneFormatError() });
    const email = normaliseEmail(dto.email);
    const emailKey = email ? trialEmailKey(email) : null;
    if (!email || !emailKey || !isEmailAddress(email)) throw Errors.validation({ email: 'adresse e-mail invalide' });
    const country = await this.params.countryOfPhone(phone);
    if (!country) throw new AppError('VALIDATION_ERROR', "Ce pays n'est pas encore servi.", { fields: { phone: "indicatif d'un pays non servi" }, details: { rule: 'SIGNUP-COUNTRY' } });
    const block = await this.params.countryPhone(country);
    if (block && !isNationalNumber(phone.slice(1 + block.calling_code.length), block)) throw Errors.validation({ phone: phoneFormatError(block) });
    const consents = this.parseConsents(dto.consents as unknown as Partial<Record<FormScope, ConsentChoice>>);
    assertPasswordPolicy('password', dto.password, { phone, email });
    const fullName = dto.full_name?.trim() ? dto.full_name.trim() : null;
    const locale: MailLang = dto.locale === 'en' ? 'en' : 'fr';
    const range = phoneRangeKey(phone);
    if (!range) throw Errors.validation({ phone: phoneFormatError() });
    const bodyHash = registrationBodyHash({ id: dto.id, phone, email, fullName, locale, consents });
    return { id: dto.id, phone, phoneRange: range, email, emailKey, fullName, locale, country, consents, bodyHash };
  }

  private parseConsents(raw: Partial<Record<FormScope, ConsentChoice>>): Partial<Record<FormScope, ConsentChoice>> {
    const known = knownTextVersions();
    const out: Partial<Record<FormScope, ConsentChoice>> = {};
    for (const scope of CONSENT_SCOPES_OF_FORM) {
      const choice = raw?.[scope];
      if (!choice) continue;
      if (!known.has(choice.text_version)) throw Errors.validation({ consents: `version de texte inconnue (${scope})` });
      // Revue A3 : la version doit etre celle du texte de la case (CGU pour cgu_confidentialite, confidentialite pour les autres).
      if (!currentVersionsOf(CONSENT_TEXT_TYPE[scope]).has(choice.text_version)) {
        throw Errors.validation({ consents: `version d'un autre texte pour ${scope} (attendu : ${CONSENT_TEXT_TYPE[scope]})` });
      }
      out[scope] = { granted: choice.granted === true, text_version: choice.text_version };
    }
    if (out.cgu_confidentialite?.granted !== true) throw Errors.validation({ consents: 'les conditions d\'utilisation et la politique de confidentialité doivent être acceptées' });
    return out;
  }

  private deliverable(): boolean {
    const cfg = config();
    return !(cfg.production && cfg.emailProvider !== 'connector') && publicAppBase() !== null;
  }

  /**
   * E-mail d'une demande d'inscription (aucun compte). SIG-L28 : le numero saisi n'est jamais prouve et la demande vit 24 h ; il n'est donc PAS
   * journalise dans outbound_messages (conserve 24 mois) : la colonne recoit le marqueur NO_RECIPIENT_PHONE (l'adresse n'y est jamais ecrite).
   */
  private async deliver(code: AuthEmailCode, to: { email: string; lang: MailLang }, vars: Record<string, string>): Promise<void> {
    const mail = AUTH_EMAILS[code][to.lang];
    await this.messaging.send({
      channel: 'email',
      phone: NO_RECIPIENT_PHONE,
      email: to.email,
      subject: mail.subject,
      text: renderTemplate(mail.text, vars),
      template_code: code,
      lang: to.lang,
      user_id: null,
      sensitive: true,
    });
  }

  private accepted(id: string, devLink?: string): RegisterAcceptedView {
    return { id, status: 'lien_envoye', expires_in_s: SIGNUP_REQUEST_LIFE_S, retry_after_s: RESEND_COOLDOWN_S, ...(devLink ? { dev_link: devLink } : {}) };
  }

  /**
   * POST /auth/register. Ordre : controles d'entree (422) -> limites par source (429) -> rejeu par id -> compteurs par identifiant (202
   * silencieux au-dela) -> budget d'e-mails (429) -> hachage (seulement si les limites passent) -> une transaction. Le meme travail est fait
   * que le numero ou l'adresse existent ou non ; seul l'e-mail change (lien ou « vous avez deja un compte »).
   */
  async register(dto: RegisterDto, ip?: string): Promise<RegisterAcceptedView> {
    const input = await this.parse(dto);
    // Limites par source AVANT le rejeu (revue globale P1.4-v2) : un rejeu ne contourne pas le 429 et ne sert pas d'oracle sans limite.
    await this.signupLimits.assertSource(ip);
    const replay = await this.replay(input);
    if (replay) return this.accepted(input.id);

    const domain = input.emailKey.split('@')[1];
    const under = await this.signupLimits.takeIdentifier({ phone: input.phone, range: input.phoneRange, email: input.emailKey }, exemptDomains().has(domain));
    // Lu dans tous les cas (meme travail) : une adresse deja VERIFIEE sur un compte recoit « vous avez deja un compte » au lieu du lien.
    const holders: Array<{ id: string }> = await this.ds.query(`SELECT id FROM users WHERE lower(email) = $1 AND email_verified_at IS NOT NULL AND deleted_at IS NULL LIMIT 1`, [input.email]);
    const exists = holders.length > 0;
    const canSend = under && this.deliverable();
    const budgetHit = await this.limits.takeEmailBudgetDetailed(SIGNUP_LIMITS.email_daily_budget.limit, canSend);
    const budget = budgetHit.ok;
    if (canSend && !budget) throw rateLimited(budgetHit.retryAfterS);
    const send = canSend && budget;
    // Le haché n'est calcule qu'une fois les limites passees (AUTH-L05) ; dans tous les cas ou elles passent (meme duree : aucun oracle).
    // Limite par identifiant atteinte : un haché factice est calcule quand meme (meme duree, aucun oracle sur l'etat des compteurs).
    const computed = await this.hasher.hash(under ? dto.password : randomUUID());
    const passwordHash = under ? computed : null;
    const wantsLink = send && !exists;
    const { token, hash } = newLinkToken();
    const keys = ip ? ipRateKeys(ip) : null;

    const inserted = await this.ds.transaction(async (em) => {
      // Chaque demande a son propre lien : une nouvelle demande ne revoque jamais celui d'une autre, meme pour la meme adresse (revue A-2).
      const rows: unknown[] = await em.query(
        `INSERT INTO signup_requests (id, body_hash, phone, phone_range, email, email_norm, full_name, locale, country, consents, ip_hash, ip_prefix_hash,
                                      step, completed_at, last_sent_at, email_sends, password_hash, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11, $12,
                 $13::text, CASE WHEN $13::text = 'termine' THEN now() END, CASE WHEN $14::boolean THEN now() END, CASE WHEN $14::boolean THEN 1 ELSE 0 END, $15,
                 now() + make_interval(secs => $16))
         ON CONFLICT (id) DO NOTHING RETURNING id`,
        [
          input.id,
          input.bodyHash,
          input.phone,
          input.phoneRange,
          input.email,
          input.emailKey,
          input.fullName,
          input.locale,
          input.country,
          JSON.stringify(input.consents),
          keys ? subjectKey(`ip:${keys.address}`) : null,
          keys ? subjectKey(`ipp:${keys.prefix}`) : null,
          // « termine » sans issue : rien n'attend un lien (adresse deja inscrite, limite atteinte, e-mail non branche).
          wantsLink ? 'email' : 'termine',
          wantsLink,
          wantsLink ? passwordHash : null,
          SIGNUP_REQUEST_LIFE_S,
        ],
      );
      if (!rows.length) return false; // meme id deja ecrit entre-temps (deux envois simultanes) : traite comme un rejeu
      await em.query(
        `INSERT INTO auth_link_tokens (purpose, signup_request_id, email, token_hash, delivery, expires_at)
         SELECT 'email_verify', $1, $2, $3, 'email', LEAST(now() + make_interval(secs => $4), (SELECT expires_at FROM signup_requests WHERE id = $1)) WHERE $5::boolean`,
        [input.id, input.email, hash, LINK_TTL_S.email_verify, wantsLink],
      );
      return true;
    });

    if (!inserted) {
      const again = await this.replay(input);
      if (!again) throw Errors.conflict("Identifiant d'inscription déjà utilisé pour une autre demande : en générer un autre", { rule: 'SIGNUP-IDEMPOTENCY' });
      return this.accepted(input.id);
    }
    if (!send) {
      this.logger.log('inscription : aucun e-mail envoye (limite par identifiant, canal e-mail non branche ou budget)');
      return this.accepted(input.id);
    }
    const target = { email: input.email, lang: input.locale };
    if (exists) {
      const base = publicAppBase() as string; // non nul : deliverable()
      setImmediate(() => {
        this.deliver('auth_account_exists', target, { login_url: `${base}${LOGIN_PATH}` }).catch((e: Error) => this.logger.error(`envoi a ${maskEmail(input.email)} en echec : ${e.message}`));
      });
      return this.accepted(input.id);
    }
    const link = linkUrl('email_verify', token) as string; // non nul : deliverable()
    setImmediate(() => {
      this.deliver('auth_email_verify', target, { link }).catch((e: Error) => this.logger.error(`envoi du lien a ${maskEmail(input.email)} en echec : ${e.message}`));
    });
    return this.accepted(input.id, config().authDevEchoLinks ? link : undefined);
  }

  /** Rejeu : meme id et meme corps = true (aucun renvoi) ; meme id et autre corps = 409 SIGNUP-IDEMPOTENCY ; demande echue (purge pas encore passee) : effacee. */
  private async replay(input: RegistrationInput): Promise<boolean> {
    const rows: Array<{ body_hash: string; expired: boolean }> = await this.ds.query(`SELECT body_hash, expires_at <= now() AS expired FROM signup_requests WHERE id = $1`, [input.id]);
    const row = rows[0];
    if (!row) return false;
    if (row.expired) {
      // Revue A4 : ses jetons email_verify partent avec elle (ils portent l'adresse en clair), comme dans la purge horaire (purgeSignupRequests).
      await this.ds.transaction(async (em) => {
        await em.query(
          `DELETE FROM auth_link_tokens WHERE purpose = 'email_verify' AND signup_request_id IN (SELECT id FROM signup_requests WHERE id = $1 AND expires_at <= now())`,
          [input.id],
        );
        await em.query(`DELETE FROM signup_requests WHERE id = $1 AND expires_at <= now()`, [input.id]);
      });
      return false;
    }
    if (row.body_hash !== input.bodyHash) {
      throw Errors.conflict("Identifiant d'inscription déjà utilisé pour une autre demande : en générer un autre", { rule: 'SIGNUP-IDEMPOTENCY' });
    }
    return true;
  }

  /**
   * POST /auth/email/verify : consomme le jeton, cree le compte et demarre l'essai dans UNE transaction. Aucune session. Numero deja inscrit
   * ou adresse verifiee entre-temps : 409 (le jeton est consomme, la demande terminee sans issue). Deux liens cliques ensemble : la seconde
   * creation echoue sur l'index unique (users_email_lower_uq ou phone), sa transaction (essai compris) est annulee, 409.
   */
  async verifyEmail(dto: EmailVerifyDto, ip?: string): Promise<EmailVerifiedView | LinkPreviewView> {
    // Forme de l'action (avant tout compteur) : confirmer exige le mot de passe de l'inscription, apercu et refuser l'interdisent.
    // `== null` (revue A2) : un JSON `"password": null` passe @IsOptional ; il vaut absence, jamais un calcul scrypt sur null (500).
    if (dto.action === 'confirmer' && dto.password == null) throw Errors.validation({ password: "obligatoire : le mot de passe choisi à l'inscription" });
    if (dto.action !== 'confirmer' && dto.password != null) throw Errors.validation({ password: 'interdit pour cette action' });
    await this.limits.assertLinkAllowed(ip);
    const tokenHash = hashLinkToken(dto.token);
    if (dto.action === 'apercu') return this.preview(tokenHash, ip);
    if (dto.action === 'refuser') return this.refuse(tokenHash, ip);
    await this.assertSignupPassword(tokenHash, dto.password as string, ip);
    // La devise du compte vient du pack de son pays : lue AVANT la transaction (aucune requete du pool pendant qu'elle tient sa connexion).
    const pre: Array<{ country: string | null }> = await this.ds.query(
      `SELECT r.country FROM auth_link_tokens t JOIN signup_requests r ON r.id = t.signup_request_id WHERE t.token_hash = $1`,
      [tokenHash],
    );
    const pack = pre[0]?.country ? await this.params.countryPack(pre[0].country) : null;
    const currency = typeof pack?.currency === 'string' ? pack.currency : null;
    let outcome: VerifyOutcome;
    try {
      outcome = await this.ds.transaction((em) => this.confirm(em, tokenHash, currency));
    } catch (e) {
      const rule = uniqueViolationRule(e);
      if (!rule) throw e;
      // Course : la transaction (compte, essai) est annulee ; le jeton est consomme et la demande terminee par une transaction a part.
      await this.closeRequest(tokenHash);
      throw Errors.conflict(rule === 'SIGNUP-PHONE-TAKEN' ? 'Ce numéro a déjà un compte. Connectez-vous.' : 'Cette adresse a déjà un compte. Connectez-vous.', { rule });
    }
    if (outcome.kind === 'invalid') {
      await this.limits.registerInvalidLink(ip);
      throw linkInvalid();
    }
    if (outcome.kind === 'conflict') {
      throw Errors.conflict(outcome.rule === 'SIGNUP-PHONE-TAKEN' ? 'Ce numéro a déjà un compte. Connectez-vous.' : 'Cette adresse a déjà un compte. Connectez-vous.', { rule: outcome.rule });
    }
    for (const account of outcome.lost) {
      this.messaging
        .send({ channel: 'push', phone: account.phone, user_id: account.id, text: ADDRESS_REMOVED_MESSAGE[account.locale === 'en' ? 'en' : 'fr'], template_code: 'address_removed', lang: account.locale === 'en' ? 'en' : 'fr' })
        .catch((e: Error) => this.logger.error(`message « adresse retiree » non journalise pour le compte ${account.id} : ${e.message}`));
    }
    return { status: 'compte_cree', trial: outcome.trial, trial_last_day: outcome.last_day };
  }

  /** Demande vivante du lien (lien non consomme, non revoque, non echu ; demande en attente), avec ce que l'apercu et la verification du mot de passe lisent. */
  private async liveRequest(tokenHash: string): Promise<LiveRequest | null> {
    const rows: LiveRequest[] = await this.ds.query(
      `SELECT r.id, r.phone, r.country, r.full_name, r.created_at, r.password_hash
         FROM auth_link_tokens t JOIN signup_requests r ON r.id = t.signup_request_id
        WHERE t.token_hash = $1 AND t.purpose = 'email_verify' AND t.consumed_at IS NULL AND t.revoked_at IS NULL AND t.expires_at > now()
          AND r.step = 'email' AND r.completed_at IS NULL AND r.expires_at > now()`,
      [tokenHash],
    );
    return rows[0] ?? null;
  }

  /** Action apercu : ne consomme rien ; rien qui ne soit deja connu de la boite qui a recu le lien, sauf le numero masque. Les liens invalides comptent dans AUTH-L09. */
  private async preview(tokenHash: string, ip?: string): Promise<LinkPreviewView> {
    const req = await this.liveRequest(tokenHash);
    if (!req) {
      await this.limits.registerInvalidLink(ip);
      throw linkInvalid();
    }
    const block = await this.params.countryPhone(req.country);
    const name = req.full_name ? [...req.full_name.trim()][0] : undefined;
    return { purpose: 'inscription', phone_masked: maskPhoneForPreview(req.phone, block?.calling_code), name_initial: name ? name.toUpperCase() : null, requested_at: req.created_at.toISOString() };
  }

  /**
   * Action confirmer : le mot de passe de l'inscription est verifie AVANT toute consommation (un seul calcul scrypt). Faux : 403 AUTH-SIGNUP-PASSWORD, le lien n'est
   * PAS consomme, l'echec compte dans AUTH-L09 (IP) et par demande ; la 5e revoque les liens de la demande (celui qui n'a pas choisi le mot de passe ne confirme jamais).
   * Revue A1 : l'essai est RESERVE avant le calcul scrypt (`email_attempts < 5`, atomique) : des essais paralleles ne depassent jamais 5 calculs ; un essai juste
   * rend sa reservation. Un lien neuf (POST /auth/email/resend) remet le compteur a zero (contrat SignupPasswordErrorView).
   * C1 : un calcul impossible (429 AUTH-BUSY, erreur du hacheur) rend aussi la reservation. Securite f-1 : 15 essais au plus par demande, tous liens
   * confondus (SignupLimits.takeSignupPasswordAttempt) ; au-dela la demande est close.
   */
  private async assertSignupPassword(tokenHash: string, password: string, ip?: string): Promise<void> {
    const req = await this.liveRequest(tokenHash);
    if (!req || !req.password_hash) {
      await this.limits.registerInvalidLink(ip);
      throw linkInvalid();
    }
    const [reserved]: [Array<{ email_attempts: number }>, number] = await this.ds.query(
      `UPDATE signup_requests SET email_attempts = email_attempts + 1, updated_at = now() WHERE id = $1 AND email_attempts < $2 RETURNING email_attempts`,
      [req.id, SIGNUP_PASSWORD_ATTEMPTS],
    );
    if (!reserved[0]) {
      // Plus d'essai (essais paralleles au-dela du 5e) : aucun calcul, liens de la demande revoques (idempotent).
      await this.limits.registerInvalidLink(ip);
      await this.revokeRequestLinks(req.id);
      throw signupPasswordWrong(0);
    }
    // Securite f-1 : plafond cumule de la demande (15 essais, tous liens confondus). Atteint : la demande est close, plus aucun lien ne la confirme.
    if (!(await this.signupLimits.takeSignupPasswordAttempt(req.id))) {
      await this.limits.registerInvalidLink(ip);
      await this.closeRequestAfterAttempts(req.id);
      throw signupPasswordWrong(0);
    }
    const release = async () => {
      await this.ds.query(`UPDATE signup_requests SET email_attempts = email_attempts - 1, updated_at = now() WHERE id = $1 AND email_attempts > 0`, [req.id]);
      await this.signupLimits.releaseSignupPasswordAttempt(req.id);
    };
    let verdict;
    try {
      verdict = await this.hasher.verify(password, req.password_hash);
    } catch (e) {
      // C1 : calcul impossible (429 AUTH-BUSY de la porte AUTH-L05, ou autre erreur) : ce n'est pas un essai, la reservation est rendue.
      await release();
      throw e;
    }
    if (verdict.ok) {
      await release();
      return;
    }
    await this.limits.registerInvalidLink(ip);
    const left = Math.max(0, SIGNUP_PASSWORD_ATTEMPTS - reserved[0].email_attempts);
    if (left === 0) await this.revokeRequestLinks(req.id);
    throw signupPasswordWrong(left);
  }

  /** Plafond cumule atteint (f-1) : liens revoques et demande close (expiree, haché efface) ; un renvoi ne la rouvre pas. */
  private async closeRequestAfterAttempts(requestId: string): Promise<void> {
    await this.ds.transaction(async (em) => {
      await em.query(`UPDATE auth_link_tokens SET revoked_at = now(), updated_at = now() WHERE signup_request_id = $1 AND purpose = 'email_verify' AND consumed_at IS NULL AND revoked_at IS NULL`, [requestId]);
      await em.query(`UPDATE signup_requests SET step = 'expiree', outcome = NULL, completed_at = now(), password_hash = NULL, updated_at = now() WHERE id = $1 AND step = 'email'`, [requestId]);
    });
  }

  private async revokeRequestLinks(requestId: string): Promise<void> {
    await this.ds.query(`UPDATE auth_link_tokens SET revoked_at = now(), updated_at = now() WHERE signup_request_id = $1 AND purpose = 'email_verify' AND consumed_at IS NULL AND revoked_at IS NULL`, [requestId]);
  }

  /** Action refuser : consomme le lien sans rien creer ; la demande passe expiree (outcome NULL, haché efface). */
  private async refuse(tokenHash: string, ip?: string): Promise<EmailVerifiedView> {
    const done = await this.ds.transaction(async (em) => {
      const used = await em.query(
        `UPDATE auth_link_tokens SET consumed_at = now(), updated_at = now()
          WHERE token_hash = $1 AND purpose = 'email_verify' AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now() AND signup_request_id IS NOT NULL
          RETURNING signup_request_id`,
        [tokenHash],
      );
      const rows: Array<{ signup_request_id: string }> = Array.isArray(used) && Array.isArray(used[0]) ? used[0] : [];
      if (!rows.length) return false;
      await em.query(`UPDATE signup_requests SET step = 'expiree', outcome = NULL, completed_at = now(), password_hash = NULL, updated_at = now() WHERE id = $1 AND step = 'email'`, [rows[0].signup_request_id]);
      return true;
    });
    if (!done) {
      await this.limits.registerInvalidLink(ip);
      throw linkInvalid();
    }
    return { status: 'demande_refusee', trial: null, trial_last_day: null };
  }

  private async closeRequest(tokenHash: string): Promise<void> {
    await this.ds.transaction(async (em) => {
      const used: Array<[Array<{ signup_request_id: string | null }>, number] | { signup_request_id: string | null }> = await em.query(
        `UPDATE auth_link_tokens SET consumed_at = now(), updated_at = now() WHERE token_hash = $1 AND purpose = 'email_verify' AND consumed_at IS NULL RETURNING signup_request_id`,
        [tokenHash],
      );
      const rows = (Array.isArray(used[0]) ? used[0] : used) as unknown as Array<{ signup_request_id: string | null }>;
      const id = rows[0]?.signup_request_id;
      if (id) await em.query(`UPDATE signup_requests SET step = 'termine', outcome = NULL, completed_at = now(), password_hash = NULL, updated_at = now() WHERE id = $1`, [id]);
    });
  }

  private async confirm(em: EntityManager, tokenHash: string, currency: string | null): Promise<VerifyOutcome> {
    const used = await em.query(
      `UPDATE auth_link_tokens SET consumed_at = now(), updated_at = now()
        WHERE token_hash = $1 AND purpose = 'email_verify' AND consumed_at IS NULL AND revoked_at IS NULL AND expires_at > now()
        RETURNING signup_request_id`,
      [tokenHash],
    );
    // TypeORM rend `[lignes, nombre]` pour un UPDATE ... RETURNING (driver pg).
    const rows: Array<{ signup_request_id: string | null }> = Array.isArray(used) && Array.isArray(used[0]) ? used[0] : [];
    // Un lien de changement d'adresse (user_id, sans demande) n'est pas servi ici : il est refuse comme inconnu (POST /me/email : phase 3).
    const requestId = rows[0]?.signup_request_id;
    if (!requestId) return { kind: 'invalid' };
    const reqs: Array<RequestRow> = await em.query(
      `SELECT id, phone, email, email_norm, full_name, locale, country, consents, password_hash, step, completed_at, expires_at <= now() AS expired
         FROM signup_requests WHERE id = $1 FOR UPDATE`,
      [requestId],
    );
    const req = reqs[0];
    if (!req || req.expired || req.step !== 'email' || req.completed_at || !req.password_hash) return { kind: 'invalid' };

    const refuse = async (rule: 'SIGNUP-PHONE-TAKEN' | 'SIGNUP-EMAIL-TAKEN'): Promise<VerifyOutcome> => {
      await em.query(`UPDATE signup_requests SET step = 'termine', outcome = NULL, completed_at = now(), password_hash = NULL, updated_at = now() WHERE id = $1`, [req.id]);
      return { kind: 'conflict', rule };
    };
    const phoneTaken = await em.query(`SELECT 1 FROM users WHERE phone = $1`, [req.phone]); // lignes effacees comprises : users.phone est unique
    if (phoneTaken.length) return refuse('SIGNUP-PHONE-TAKEN');
    const holders: Array<{ id: string; email_verified_at: Date | null; phone: string; locale: string }> = await em.query(`SELECT id, email_verified_at, phone, locale FROM users WHERE lower(email) = $1 AND deleted_at IS NULL FOR UPDATE`, [req.email.toLowerCase()]);
    if (holders.some((h) => h.email_verified_at)) return refuse('SIGNUP-EMAIL-TAKEN');
    // Adresse posee SANS preuve sur un autre compte : la preuve l'emporte, l'adresse lui est retiree (Q-SEC01-02), avec une ligne de journal.
    const lost: LostAddress[] = [];
    for (const h of holders) {
      lost.push({ id: h.id, phone: h.phone, locale: h.locale });
      await em.query(`UPDATE users SET email = NULL, updated_at = now() WHERE id = $1 AND email_verified_at IS NULL`, [h.id]);
      // Meme transaction : ses liens de reinitialisation ouverts partent avec l'adresse (Q-MDP-18).
      await em.query(`UPDATE auth_link_tokens SET revoked_at = now(), updated_at = now() WHERE user_id = $1 AND purpose = 'password_reset' AND consumed_at IS NULL AND revoked_at IS NULL`, [h.id]);
      await this.audit.record({ entity: 'users', entity_id: h.id, action: 'update', actor: null, actor_role: 'lien', diff: { field: 'email', event: 'removed_unproven_address_claimed_by_signup' } }, em);
    }

    const userId = randomUUID();
    await em.query(
      // ADR-022 : seul ecrivain de account_origin = 'site' (marqueur immuable, migration 032), dans l'INSERT du compte.
      `INSERT INTO users (id, phone, email, email_verified_at, full_name, locale, country, ${currency ? 'default_currency, ' : ''}otp_verified, account_status, password_hash, last_active_at, account_origin)
       VALUES ($1, $2, $3, now(), $4, $5, $6, ${currency ? '$8, ' : ''}false, 'actif', $7, NULL, 'site')`,
      [userId, req.phone, req.email, req.full_name, req.locale, req.country, req.password_hash, ...(currency ? [currency] : [])],
    );
    for (const [scope, choice] of Object.entries(req.consents)) {
      await em.query(
        `INSERT INTO consents (user_id, scope, granted, text_version, granted_at, revoked_at, channel)
         VALUES ($1, $2, $3, $4, now(), CASE WHEN $3::boolean THEN NULL ELSE now() END, 'web')`,
        [userId, scope, choice.granted, choice.text_version],
      );
    }
    const starter = this.trial;
    // Sans fournisseur, ou si startTrial leve (sans poivre, f-d) : le compte est cree sans essai (essai_indisponible), jamais un 500.
    const trial: TrialStarterResult = (starter
      ? await guardedTrial(em, this.logger, 'startTrial', () => starter.startTrial({ id: userId, phone: req.phone, email: req.email, country: req.country }, 'email_verify', em), (kind) => this.metrics?.trialFailures.inc({ op: 'startTrial', kind }))
      : null) ?? { outcome: 'essai_indisponible' };
    if (!this.trial) this.logger.warn('aucun fournisseur TRIAL_STARTER : compte cree sans essai (lecture seule jusqu au paiement)');
    await em.query(
      `UPDATE signup_requests SET step = 'termine', outcome = $2, user_id = $3, completed_at = now(), email_verified_at = now(), password_hash = NULL, updated_at = now() WHERE id = $1`,
      [req.id, trial.outcome === 'essai_deja_utilise' ? 'essai_deja_utilise' : 'compte_cree', userId],
    );
    await this.audit.record({ entity: 'users', entity_id: userId, action: 'create', actor: null, actor_role: 'lien', diff: { event: 'signup_email_verified', country: req.country, trial: trial.outcome } }, em);
    return { kind: 'ok', trial: trial.outcome, last_day: trial.outcome === 'essai_demarre' ? trial.last_day : null, lost };
  }

  /**
   * POST /auth/email/resend : 202 { sent: true, retry_after_s: 60 } dans tous les cas (pas de demande en attente, deja confirmee, limite
   * atteinte, attente de 60 s, budget). 429 seulement par IP (AUTH-L07). Un renvoi revoque les liens de la demande et n'en prolonge pas la vie.
   */
  async resend(identifier: string, ip?: string): Promise<{ sent: true; retry_after_s: number; dev_link?: string }> {
    const id = parseIdentifier(identifier);
    const { send: underLimits } = await this.limits.takeLinkRequest(subjectKey(`resend:${id.value}`), ip);
    // Un lien neuf pour CHAQUE demande vivante de l'identifiant (3 au plus, revue A-2) : la demande d'un tiers ne masque jamais celle de la victime.
    // Toujours MAX_RESEND_REQUESTS tours (demande ou leurre) : meme travail dans tous les cas.
    const pendings = await this.findPending(id);
    const plan: Array<{ pending: PendingRow | null; send: boolean; token: string; hash: string }> = [];
    const emailChecked = new Map<string, boolean>();
    for (let i = 0; i < MAX_RESEND_REQUESTS; i++) {
      const pending = pendings[i] ?? null;
      // Les renvois comptent UNE fois par adresse (SIG-L05, L06) par appel, meme si plusieurs demandes vivantes la partagent.
      const key = pending?.email_norm ?? `decoy:${id.value}:${i}`;
      if (!emailChecked.has(key)) emailChecked.set(key, await this.signupLimits.takeEmail(key));
      else await this.signupLimits.touchEmail(key); // meme travail Redis dans tous les cas, sans compter deux fois
      const emailOk = emailChecked.get(key) as boolean;
      const cooledDown = !!pending && (!pending.last_sent_at || Date.now() - pending.last_sent_at.getTime() >= RESEND_COOLDOWN_S * 1000);
      const canSend = underLimits && emailOk && cooledDown && this.deliverable();
      const budget = await this.limits.takeEmailBudget(SIGNUP_LIMITS.email_daily_budget.limit, canSend);
      const { token, hash } = newLinkToken();
      plan.push({ pending, send: canSend && budget && !!pending, token, hash });
    }
    await this.ds.transaction(async (em) => {
      for (const p of plan) {
        const owner = p.send && p.pending ? p.pending.id : randomUUID();
        await em.query(`UPDATE auth_link_tokens SET revoked_at = now(), updated_at = now() WHERE signup_request_id = $1 AND purpose = 'email_verify' AND consumed_at IS NULL AND revoked_at IS NULL`, [owner]);
        await em.query(
          `INSERT INTO auth_link_tokens (purpose, signup_request_id, email, token_hash, delivery, expires_at)
           SELECT 'email_verify', r.id, r.email, $2, 'email', LEAST(now() + make_interval(secs => $3), r.expires_at)
             FROM signup_requests r WHERE r.id = $1 AND $4::boolean`,
          [owner, p.hash, LINK_TTL_S.email_verify, p.send],
        );
        // Un lien neuf remet a zero le compteur d'echecs du mot de passe (contrat SignupPasswordErrorView, revue A1).
        await em.query(`UPDATE signup_requests SET last_sent_at = now(), email_sends = email_sends + 1, email_attempts = 0, updated_at = now() WHERE id = $1 AND $2::boolean`, [owner, p.send]);
      }
    });
    const answer: { sent: true; retry_after_s: number; dev_link?: string } = { sent: true, retry_after_s: RESEND_COOLDOWN_S };
    const sent = plan.filter((p) => p.send && p.pending);
    if (!sent.length) {
      this.logger.log('renvoi du lien non effectue (pas de demande en attente, limite, attente, budget ou canal e-mail non branche)');
      return answer;
    }
    // Les envois partent apres la reponse (hors requete) : la duree ne depend pas du nombre de liens emis.
    for (const p of sent) {
      const pending = p.pending as PendingRow;
      const link = linkUrl('email_verify', p.token) as string;
      const lang: MailLang = pending.locale === 'en' ? 'en' : 'fr';
      setImmediate(() => {
        this.deliver('auth_email_verify', { email: pending.email, lang }, { link }).catch((e: Error) => this.logger.error(`renvoi du lien a ${maskEmail(pending.email)} en echec : ${e.message}`));
      });
    }
    return config().authDevEchoLinks ? { ...answer, dev_link: linkUrl('email_verify', sent[0].token) as string } : answer;
  }

  /** Demandes en attente de l'identifiant (numero ou adresse), non echues et sans clic : les MAX_RESEND_REQUESTS plus recentes. */
  private async findPending(id: { kind: 'phone' | 'email'; value: string }): Promise<PendingRow[]> {
    const key = id.kind === 'phone' ? id.value : trialEmailKey(id.value);
    if (!key) return [];
    return this.ds.query(
      `SELECT id, phone, email, email_norm, locale, last_sent_at FROM signup_requests
        WHERE ${id.kind === 'phone' ? 'phone' : 'email_norm'} = $1 AND step = 'email' AND completed_at IS NULL AND expires_at > now()
        ORDER BY created_at DESC LIMIT ${MAX_RESEND_REQUESTS}`,
      [key],
    );
  }
}

interface LiveRequest {
  id: string;
  phone: string;
  country: string;
  full_name: string | null;
  created_at: Date;
  password_hash: string | null;
}

/** Echecs du mot de passe de l'inscription avant la revocation du lien de la demande (AUTH-SIGNUP-PASSWORD). */
export const SIGNUP_PASSWORD_ATTEMPTS = 5;

/** 403 AUTH-SIGNUP-PASSWORD (SignupPasswordErrorView) avec les essais restants. */
const signupPasswordWrong = (left: number): AppError =>
  new AppError('FORBIDDEN', "Ce n'est pas le mot de passe choisi à l'inscription.", { details: { rule: 'AUTH-SIGNUP-PASSWORD', attempts_left: left } });
/** Demandes vivantes servies par un renvoi (revue A-2). */
export const MAX_RESEND_REQUESTS = 3;

/**
 * Numero masque de l'apercu : indicatif, un point par chiffre cache (groupes de 3 depuis la gauche), puis les deux derniers chiffres
 * (`+237 ••• ••• •01`). Sans indicatif connu du pack : les 3 premiers chiffres.
 */
export function maskPhoneForPreview(e164: string, callingCode?: string): string {
  const digits = e164.replace(/^\+/, '');
  const cc = callingCode && digits.startsWith(callingCode) ? callingCode : digits.slice(0, 3);
  const national = digits.slice(cc.length);
  const dots = '•'.repeat(Math.max(1, national.length - 2)).match(/.{1,3}/g) as string[];
  dots[dots.length - 1] += national.slice(-2); // les deux derniers chiffres restent d'un bloc (motif du contrat)
  return `+${cc} ${dots.join(' ')}`;
}

interface RequestRow {
  id: string;
  phone: string;
  email: string;
  email_norm: string;
  full_name: string | null;
  locale: string;
  country: string;
  consents: Record<string, ConsentChoice>;
  password_hash: string | null;
  step: string;
  completed_at: Date | null;
  expired: boolean;
}

type VerifyOutcome =
  | { kind: 'invalid' }
  | { kind: 'conflict'; rule: 'SIGNUP-PHONE-TAKEN' | 'SIGNUP-EMAIL-TAKEN' }
  | { kind: 'ok'; trial: 'essai_demarre' | 'essai_deja_utilise' | 'essai_indisponible'; last_day: string | null; lost: LostAddress[] };

/** Compte d'avant qui vient de perdre son adresse non prouvee (la preuve de l'autre l'emporte, Q-SEC01-02). */
interface LostAddress {
  id: string;
  phone: string;
  locale: string;
}

/** Message dans l'application (canal push, jamais d'e-mail ni de SMS : l'adresse vient d'etre retiree, le numero n'est peut-etre pas prouve). Aucune donnee de la personne qui a prouve l'adresse. */
export const ADDRESS_REMOVED_MESSAGE: Record<MailLang, string> = {
  fr: "L'adresse e-mail de votre compte a été retirée : une autre personne l'a confirmée. Si c'est un problème, ajoutez votre adresse dans votre profil ou contactez le support.",
  en: 'The e-mail address of your account was removed: someone else confirmed it. If this is a problem, add your address in your profile or contact support.',
};

/** Regle 409 d'une violation d'unicite de la creation du compte (numero ou adresse), ou null pour toute autre erreur. */
export function uniqueViolationRule(e: unknown): 'SIGNUP-PHONE-TAKEN' | 'SIGNUP-EMAIL-TAKEN' | null {
  const err = e as { code?: string; driverError?: { code?: string; constraint?: string }; constraint?: string } | null;
  const code = err?.driverError?.code ?? err?.code;
  if (code !== '23505') return null;
  const constraint = err?.driverError?.constraint ?? err?.constraint ?? '';
  // Noms exacts : users_email_lower_uq (index sur lower(email)) et users_email_key (unicite de la colonne) : la meme regle.
  if (constraint === 'users_email_lower_uq' || constraint === 'users_email_key') return 'SIGNUP-EMAIL-TAKEN';
  if (constraint === 'users_phone_key') return 'SIGNUP-PHONE-TAKEN';
  return null;
}
