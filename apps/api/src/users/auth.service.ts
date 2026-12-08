import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { createHash, createHmac, randomBytes, randomInt } from 'crypto';
import { DataSource, EntityManager, IsNull } from 'typeorm';
import { TokenService } from '../common/auth';
import { Errors } from '../common/errors';
import { KvService } from '../common/kv.service';
import { E164, isEmailAddress, maskEmail, maskPhone, normalisePhone, phoneFormatError, renderTemplate } from '../common/text';
import { config } from '../config';
import { OtpCode, RefreshToken, User } from '../database/entities';
import { MetricsService } from '../metrics/metrics.service';
import { MessagingService } from '../notifications/messaging.service';
import type { Resolved } from '../params/engine/types';
import { ParamsService } from '../params/params.service';
import { checkOtpIp, OtpAbuseLimits, takeNewNumberBudget } from './otp-abuse';
import { guardedTrial, TRIAL_STARTER, TrialStarter } from './trial-starter';
import { UsersService } from './users.service';

const OTP_TTL_MS = 10 * 60_000; // RG-AUT-01
const OTP_MAX_ATTEMPTS = 5;
const DAY_MS = 24 * 60 * 60_000;
const HOUR_MS = 60 * 60_000;

/** Channel of a login code (POST /auth/otp/request `channel`). */
export type OtpChannel = 'sms' | 'email';
export const OTP_CHANNELS: readonly OtpChannel[] = ['sms', 'email'];

/**
 * Login code by e-mail when the country pack has no `otp_email` template (decision PO 2026-12-06: codes by e-mail while the SMS
 * sender is not validated). Subject and text per interface language; French by default.
 */
export const OTP_EMAIL_FALLBACK: Record<'fr' | 'en', { subject: string; text: string }> = {
  fr: {
    subject: 'Votre code RecallFarm',
    text: "RecallFarm : votre code de connexion est {{code}}. Il expire dans 10 minutes. Ne le donnez à personne, même à un agent RecallFarm. Si vous n'avez rien demandé, ignorez ce message.",
  },
  en: {
    subject: 'Your RecallFarm code',
    text: 'RecallFarm: your login code is {{code}}. It expires in 10 minutes. Do not give it to anyone, not even a RecallFarm agent. If you did not ask for it, ignore this message.',
  },
};

/**
 * Compte du site (Q-BEMDP07-04) : adresse prouvee par un lien, numero JAMAIS prouve. Son numero a ete saisi par un tiers possible : un code
 * SMS ne le connecte pas (le titulaire du numero ne prendrait pas le compte d'un autre). Un compte invite ou importe n'a ni l'un ni l'autre.
 */
export function isSiteAccount(u: { phone_verified_at?: Date | null; email_verified_at?: Date | null } | null | undefined): boolean {
  return !!u && !u.phone_verified_at && !!u.email_verified_at;
}

/** A signed pair whose refresh token is already stored. */
export interface SessionTokens {
  access: string;
  refresh: string;
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger('Auth');

  constructor(
    private readonly ds: DataSource,
    private readonly kv: KvService,
    private readonly tokens: TokenService,
    private readonly messaging: MessagingService,
    private readonly params: ParamsService,
    private readonly users: UsersService,
    private readonly metrics: MetricsService,
    /** Essai (BB-01, ADR-018) : ecrit dans la transaction qui cree ou prouve le compte ; absent (branche isolee) = compte sans essai. */
    @Optional() @Inject(TRIAL_STARTER) private readonly trial?: TrialStarter,
  ) {}

  /** M5 : en production, l'essai (BB-01) est obligatoire : sans lui, les comptes crees par code n'auraient pas d'essai. */
  onModuleInit(): void {
    if (config().production && !this.trial) throw new Error('AuthService : aucun fournisseur TRIAL_STARTER en production (lier TrialService, BB-01) : demarrage refuse');
  }

  private hash(phone: string, code: string): string {
    return createHash('sha256').update(`${config().jwtAccessSecret}:${phone}:${code}`).digest('hex');
  }

  /** OTP requests carry no country: only E.164 numbers (no calling code is ever assumed). */
  private phone(raw: string): string {
    const p = normalisePhone(raw);
    if (!E164.test(p)) throw Errors.validation({ phone: phoneFormatError() });
    return p;
  }

  /**
   * Country owning the calling code of a number (published country packs, ENGINES.md §3). Refused when none:
   * only used to create an account, after a valid code (a code is only issued when the country is known).
   * users.country is NOT NULL: never invented.
   */
  private async callingCodeCountry(phone: string): Promise<string> {
    const country = await this.params.countryOfPhone(phone);
    if (!country) throw Errors.validation({ phone: "aucun pays publié ne correspond à l'indicatif de ce numéro" });
    return country;
  }

  /**
   * POST /auth/otp/request — 3 requests / 15 min / number (05 §22). Nothing in the answer, its status or its time
   * depends on whether an account exists or on the calling code (no enumeration, contre-revue v7 B1 and v8 M-1):
   * - the per-number counter first, then ALWAYS { sent: true } ;
   * - a code row is ALWAYS stored (same TTL, same attempt counter): a real code when the country is known — the
   *   account's own country (users.country, never the calling code), else the country whose pack owns the calling
   *   code — otherwise a decoy (hash of a random secret, never sent), so that verify answers "Code invalide" then 429
   *   exactly as for an account;
   * - the SMS leaves outside the answer path (deliverOtp, errors journaled): the provider never changes the answer.
   * OTP_DEV_ECHO (never in production) adds dev_code only when a real code was issued.
   * SEC-01 C01 (BE-07): per IP and prefix limits (429, same for everybody) ; daily budget of the SMS sent to numbers WITHOUT an
   * account (SIG-L20): beyond it a decoy code and the same answer, no SMS. An existing account never touches that budget.
   * `channel` "email" (decision PO 2026-12-06): the code goes to users.email of the account of this number; no account, no
   * address, or the limit of that address reached (OTP_EMAIL_PER_1H / 24H) = decoy code, nothing sent, same answer. A number
   * without an account never consumes the SMS budget through this channel. The limits above apply the same to both channels.
   */
  async requestOtp(rawPhone: string, ip?: string, channel: OtpChannel = 'sms') {
    const phone = this.phone(rawPhone);
    const cfg = config();
    // L'adresse AVANT les compteurs par numero : depuis une IP bloquee, un attaquant ne consomme pas le quota d'un eleveur (verrouillage 24 h).
    const limits: OtpAbuseLimits = {
      ipPerHour: cfg.otpReqPerIpHour,
      ipPerDay: cfg.otpReqPerIpDay,
      prefixPerHour: cfg.otpReqPerPrefixHour,
      prefixPerDay: cfg.otpReqPerPrefixDay,
      newNumberDailyCap: cfg.otpNewNumberSmsDailyCap,
    };
    const ipVerdict = await checkOtpIp(this.kv, ip, limits);
    if (!ipVerdict.allowed) {
      this.metrics.otpRefusals.inc({ reason: ipVerdict.reason as string });
      if (ipVerdict.count === (ipVerdict.limit ?? 0) + 1) this.logger.warn(`OTP refuse (${ipVerdict.reason}) : premiere demande refusee depuis ${ip}`);
      throw Errors.rateLimited(ipVerdict.retryAfterS ?? 60);
    }
    const hit = await this.kv.hit(`otp:req:${phone}`, cfg.otpWindowS * 1000);
    if (hit.count > cfg.otpMaxPerWindow) throw Errors.rateLimited(Math.ceil(hit.ttlMs / 1000));
    // Plafond sur 24 h par numero (SMS bombing etale dans le temps) : meme reponse 429, que le compte existe ou non.
    const day = await this.kv.hit(`otp:reqday:${phone}`, DAY_MS);
    if (day.count > cfg.otpMaxRequestsPerDay) throw Errors.rateLimited(Math.ceil(day.ttlMs / 1000));
    const answer = { sent: true, retry_after_s: 60 };
    const user = await this.ds.getRepository(User).findOne({ where: { phone } });
    // Compte du site (numero non prouve, Q-BEMDP07-04) : aucun code ne peut le connecter, aucun SMS ne part vers son numero : code leurre, meme reponse.
    const siteAccount = isSiteAccount(user);
    if (channel === 'email') return this.requestEmailOtp(phone, siteAccount ? null : user, answer);
    const country = user ? user.country : await this.params.countryOfPhone(phone);
    let issue = !!country && !siteAccount;
    if (!user && country) {
      // Numero sans compte : un SMS facture pour un inconnu consomme le budget global du jour.
      const budget = await takeNewNumberBudget(this.kv, limits);
      if (budget.allowed) this.metrics.otpNewNumberSms.inc();
      else {
        issue = false;
        this.metrics.otpRefusals.inc({ reason: 'new_number_budget' });
        if (budget.used === limits.newNumberDailyCap + 1) this.logger.error(`OTP : budget journalier des numeros sans compte epuise (${limits.newNumberDailyCap}) : codes leurres jusqu'a la fin de la fenetre`);
      }
    }
    const code = issue ? String(randomInt(0, 1_000_000)).padStart(6, '0') : null;
    const secret = code ?? randomBytes(32).toString('hex'); // decoy: never a 6-digit code, never sent
    await this.ds.getRepository(OtpCode).save({ phone, code_hash: this.hash(phone, secret), expires_at: new Date(Date.now() + OTP_TTL_MS) });
    if (!code || !country) {
      this.metrics.otpCodes.inc({ channel: 'sms', outcome: 'decoy' });
      this.logger.log(`OTP non envoye : ni compte ni pack pays publie, ou budget des numeros sans compte epuise, pour ${maskPhone(phone)} (code leurre)`);
      return answer;
    }
    this.metrics.otpCodes.inc({ channel: 'sms', outcome: 'sent' });
    const lang = user?.locale === 'en' ? 'en' : 'fr';
    setImmediate(() => {
      this.deliverOtp(phone, code, country, lang, user?.id ?? null).catch((e: Error) =>
        this.logger.error(`envoi de l'OTP a ${maskPhone(phone)} en echec : ${e.message}`),
      );
    });
    return { ...answer, ...(cfg.otpDevEcho ? { dev_code: code } : {}) };
  }

  /**
   * The e-mail branch of requestOtp, after the common limits: a real code only for an ACTIVE account of this number with a valid
   * address still under its own limits, and only when a real e-mail adapter is configured (in production the simulator would
   * "send" nowhere: decoy). Otherwise a decoy row (same TTL, same attempts) and the same answer. The same work is done in every
   * case (two counter hits, one random code) so that the time does not tell whether the account has an address. The address is
   * never in the answer and appears in the logs only masked.
   */
  private async requestEmailOtp(phone: string, user: User | null, answer: { sent: boolean; retry_after_s: number }) {
    const cfg = config();
    // OTP_EMAIL_ENABLED=false (D-13): the channel is cut once the administrators have a password; the answer stays the same (decoy).
    const deliverable = cfg.otpEmailEnabled && !(cfg.production && cfg.emailProvider !== 'connector');
    const candidate = user && user.account_status === 'actif' && isEmailAddress(user.email) && deliverable ? user.email : null;
    // A number without a usable address counts on a fictive key derived from the number: same two hits, never a refusal metric.
    const under = await this.underEmailLimits(candidate ? `email:${candidate.toLowerCase()}` : `phone:${phone}`, candidate);
    const email = candidate && under ? candidate : null;
    const drawn = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const code = user && email ? drawn : null;
    const secret = code ?? randomBytes(32).toString('hex'); // decoy: never a 6-digit code, never sent
    await this.ds.getRepository(OtpCode).save({ phone, code_hash: this.hash(phone, secret), expires_at: new Date(Date.now() + OTP_TTL_MS) });
    if (!code || !user || !email) {
      this.metrics.otpCodes.inc({ channel: 'email', outcome: 'decoy' });
      this.logger.log(
        `OTP par e-mail non envoye pour ${maskPhone(phone)} : pas de compte actif, pas d'adresse, limite de l'adresse atteinte ou canal e-mail non branche (code leurre)`,
      );
      return answer;
    }
    this.metrics.otpCodes.inc({ channel: 'email', outcome: 'sent' });
    const lang: 'fr' | 'en' = user.locale === 'en' ? 'en' : 'fr';
    const to = email;
    setImmediate(() => {
      this.deliverOtpEmail(phone, to, code, user.country, lang, user.id).catch((e: Error) =>
        this.logger.error(`envoi de l'OTP par e-mail a ${maskEmail(to)} en echec : ${e.message}`),
      );
    });
    return { ...answer, ...(cfg.otpDevEcho ? { dev_code: code } : {}) };
  }

  /**
   * Per destination address: OTP_EMAIL_PER_1H then OTP_EMAIL_PER_24H codes; both counters are ALWAYS hit (same work whatever the
   * outcome). Keys carry an HMAC of `subject` peppered with the server's OTP secret (JWT_ACCESS_SECRET, which already peppers the
   * code hashes; no dedicated pepper in the configuration), never the address. `email` null = fictive key of a number without a
   * usable address: counted, never reported. Beyond: false (the caller answers the same with a decoy code: a 429 here would tell
   * that the account has an address).
   */
  private async underEmailLimits(subject: string, email: string | null): Promise<boolean> {
    const cfg = config();
    const key = createHmac('sha256', cfg.jwtAccessSecret).update(`rf-otp-mail-v1\u001f${subject}`).digest('hex').slice(0, 32);
    const hour = await this.kv.hit(`otp:mail1h:${key}`, HOUR_MS);
    const day = await this.kv.hit(`otp:mail24h:${key}`, DAY_MS);
    if (hour.count > cfg.otpEmailPerHour) {
      if (email) this.metrics.otpRefusals.inc({ reason: 'email_1h' });
      return false;
    }
    if (day.count > cfg.otpEmailPerDay) {
      if (email) this.metrics.otpRefusals.inc({ reason: 'email_24h' });
      if (email && day.count === cfg.otpEmailPerDay + 1) this.logger.warn(`OTP par e-mail : plafond de 24 h atteint pour ${maskEmail(email)} (codes leurres jusqu'a la fin de la fenetre)`);
      return false;
    }
    return true;
  }

  /**
   * Renders and sends the login code by e-mail: pack template `otp_email` (channel email) IN THE REQUESTED LANGUAGE if any, else
   * OTP_EMAIL_FALLBACK of that language (subject and text together: never a French text under an English subject).
   */
  private async deliverOtpEmail(phone: string, email: string, code: string, country: string, lang: 'fr' | 'en', userId: string): Promise<void> {
    const resolved: Resolved = await this.params.resolveBase(country);
    const fallback = OTP_EMAIL_FALLBACK[lang];
    const exact = resolved.objects?.[`message_template:otp_email:email:${lang}`] ? this.params.template(resolved, 'otp_email', 'email', lang) : undefined;
    const text = renderTemplate(exact ?? fallback.text, { code });
    await this.messaging.send({ channel: 'email', phone, email, subject: fallback.subject, text, template_code: 'otp_email', lang, user_id: userId, sensitive: true });
  }

  /** Renders and sends the OTP SMS (after the answer: journaled by MessagingService, failures logged by the caller). */
  private async deliverOtp(phone: string, code: string, country: string, lang: string, userId: string | null): Promise<void> {
    const resolved = await this.params.resolveBase(country);
    const text = renderTemplate(this.params.template(resolved, 'otp_sms', 'sms', lang) ?? 'RecallFarm: votre code est {{code}}.', { code });
    await this.messaging.send({ channel: 'sms', phone, text, template_code: 'otp_sms', lang, user_id: userId, sensitive: true });
  }

  /** POST /auth/otp/verify — the code is checked first (401, decoy codes included); the country only matters to create an account. */
  async verifyOtp(rawPhone: string, code: string, provisionalUserId?: string, ip?: string) {
    const phone = this.phone(rawPhone);
    // Garde-fous (force brute repartie) AVANT tout acces au code : memes reponses que le compte existe ou non (cles par numero).
    await this.assertNotBlocked(phone, ip);
    const repo = this.ds.getRepository(OtpCode);
    const otp = await repo.findOne({ where: { phone, consumed_at: IsNull() }, order: { created_at: 'DESC' } });
    if (!otp || otp.expires_at < new Date()) {
      await this.registerFailure(phone, ip);
      throw Errors.unauthenticated('Code expiré ou inconnu, demandez un nouveau code');
    }
    if (otp.attempts >= OTP_MAX_ATTEMPTS) throw Errors.rateLimited(15 * 60);
    const users0 = this.ds.getRepository(User);
    // Compte du site : meme refus qu'un code faux (compteurs compris), le code n'est pas consomme (E-1, Q-BEMDP07-04).
    const siteAccount = isSiteAccount(await users0.findOne({ where: { phone }, withDeleted: true }));
    if (siteAccount || otp.code_hash !== this.hash(phone, code)) {
      otp.attempts += 1;
      await repo.save(otp);
      await this.registerFailure(phone, ip);
      throw Errors.unauthenticated('Code invalide');
    }
    await this.clearFailures(phone);
    // Only once the code is right: a new account takes the country of its calling code, never a coded one
    // (checked before the code is consumed, so that it stays usable if the country pack is missing).
    const users = this.ds.getRepository(User);
    const existing = await users.findOne({ where: { phone }, withDeleted: true });
    const country = existing ? existing.country : await this.callingCodeCountry(phone);
    otp.consumed_at = new Date();
    await repo.save(otp);
    let user = existing ?? users.create({ phone, country, account_status: 'actif' });
    if (user.account_status === 'cloture' || user.account_status === 'suspendu') throw Errors.forbidden('Compte inactif');
    // Account created by this code, or first proof of the number of an invited / imported account (BE-02): the trial is asked once, in the
    // transaction that writes the proof (its fingerprint is then the number's, a proven identifier). A later code never asks again.
    const firstProof = !existing || !existing.phone_verified_at;
    // Lu AVANT la mutation ci-dessous (`user` est `existing`) : un compte existant dont le numero n'etait pas prouve.
    const lateProof = !!existing && !existing.phone_verified_at;
    user.otp_verified = true;
    // The code proves the number (D-13): same meaning as the back-fill of migration 025, kept for the accounts created after it.
    user.phone_verified_at = user.phone_verified_at ?? new Date();
    if (user.account_status === 'provisoire' || user.account_status === 'verifie') user.account_status = 'actif';
    user.last_active_at = new Date();
    const toSave = user;
    user = await this.ds.transaction(async (em) => {
      const saved = await em.getRepository(User).save(toSave);
      // startTrial never refuses an account for eligibility (outcome only): logging in is never blocked by the trial.
      // Numero prouve tardivement par un compte qui a deja une ligne d'essai : son empreinte s'y ajoute (M-2). Jamais bloquant (f-d : sans poivre ces appels levent).
      const starter = this.trial;
      if (starter?.recordProof && lateProof) {
        const record = starter.recordProof.bind(starter);
        await guardedTrial(em, this.logger, 'recordProof', () => record(saved.id, 'phone', em));
      }
      if (firstProof && starter) {
        await guardedTrial(em, this.logger, 'startTrial', () => starter.startTrial({ id: saved.id, phone: saved.phone, email: saved.email, country: saved.country }, 'otp_verify', em));
      }
      return saved;
    });

    // `provisional_user_id` is accepted for compatibility with the clients but never acted upon (revue securite v5 B1):
    // an identifier is no proof of possession, so no account is ever merged into the one that just logged in. The accounts created
    // by an invitation or an import are claimed by the OTP of their own number (the `existing` row above); the data created offline
    // reaches the account through /sync/push, which writes under the authenticated user.
    if (provisionalUserId && provisionalUserId !== user.id) {
      this.logger.warn(`provisional_user_id ignore pour ${maskPhone(phone)} : aucune fusion de compte sans preuve de possession`);
    }

    return this.issue(user);
  }

  /**
   * Proof of possession of the number for a sensitive action (account deletion, 05 section 3 `DELETE /me {otp_code}`): the latest
   * unexpired code of the account's own number, consumed on success. No token is issued, no account is created. Same brute-force
   * guards as the verification (failures counted per number, progressive lock).
   */
  async confirmOtp(rawPhone: string, code: string, ip?: string): Promise<void> {
    const phone = this.phone(rawPhone);
    await this.assertNotBlocked(phone, ip);
    const repo = this.ds.getRepository(OtpCode);
    const otp = await repo.findOne({ where: { phone, consumed_at: IsNull() }, order: { created_at: 'DESC' } });
    if (!otp || otp.expires_at < new Date()) {
      await this.registerFailure(phone, ip);
      throw Errors.unauthenticated('Code expiré ou inconnu, demandez un nouveau code');
    }
    if (otp.attempts >= OTP_MAX_ATTEMPTS) throw Errors.rateLimited(15 * 60);
    const siteAccount = isSiteAccount(await this.ds.getRepository(User).findOne({ where: { phone } }));
    if (siteAccount || otp.code_hash !== this.hash(phone, code)) {
      otp.attempts += 1;
      await repo.save(otp);
      await this.registerFailure(phone, ip);
      throw Errors.unauthenticated('Code invalide');
    }
    await this.clearFailures(phone);
    otp.consumed_at = new Date();
    await repo.save(otp);
  }

  /**
   * Force brute repartie : le compteur de code (5 essais) repartait a zero a chaque nouveau code, soit ~15 essais par quart d'heure
   * et par numero. Les echecs sont donc comptes PAR NUMERO d'un code a l'autre (cle `otp:fail:<numero>`, 24 h), verrouillage
   * progressif (15 min, 1 h, 24 h par defaut) apres chaque serie, plafond de verifications par numero sur 24 h et plafond
   * d'echecs par IP. Les cles ne dependent pas de l'existence du compte (pas d'oracle).
   */
  private async assertNotBlocked(phone: string, ip?: string): Promise<void> {
    const cfg = config();
    const lockedUntil = Number((await this.kv.get(`otp:lock:${phone}`)) ?? 0);
    if (lockedUntil > Date.now()) throw Errors.rateLimited(Math.ceil((lockedUntil - Date.now()) / 1000));
    if (ip) {
      const ipFails = Number((await this.kv.get(`otp:ipfail:${ip}`)) ?? 0);
      if (ipFails >= cfg.otpIpMaxFails) {
        this.logger.warn(`OTP : IP ${ip} bloquee (${ipFails} echecs en ${cfg.otpIpWindowS} s)`);
        throw Errors.rateLimited(cfg.otpIpWindowS);
      }
    }
    const day = await this.kv.hit(`otp:verday:${phone}`, DAY_MS);
    if (day.count > cfg.otpMaxVerifyPerDay) throw Errors.rateLimited(Math.ceil(day.ttlMs / 1000));
  }

  private async registerFailure(phone: string, ip?: string): Promise<void> {
    const cfg = config();
    if (ip) await this.kv.hit(`otp:ipfail:${ip}`, cfg.otpIpWindowS * 1000);
    const fails = await this.kv.hit(`otp:fail:${phone}`, DAY_MS);
    if (fails.count % cfg.otpLockAfterFails !== 0) return;
    const level = (await this.kv.hit(`otp:lvl:${phone}`, DAY_MS)).count;
    const minutes = cfg.otpLockMinutes[Math.min(level, cfg.otpLockMinutes.length) - 1];
    await this.kv.set(`otp:lock:${phone}`, String(Date.now() + minutes * 60_000), minutes * 60_000);
    this.logger.warn(`OTP verrouille : ${maskPhone(phone)} palier ${level} pour ${minutes} min apres ${fails.count} echecs cumules${ip ? ` (dernier echec depuis ${ip})` : ''}`);
  }

  private async clearFailures(phone: string): Promise<void> {
    await this.kv.del(`otp:fail:${phone}`);
    await this.kv.del(`otp:lvl:${phone}`);
    await this.kv.del(`otp:lock:${phone}`);
  }

  /** `em`: the transaction of the caller (login by password: the refresh token is written in the same transaction as the check of the password). */
  async issue(user: User, persisted?: SessionTokens) {
    const session = persisted ?? (await this.persistSession(user));
    return { access_token: session.access, refresh_token: session.refresh, token_type: 'Bearer', expires_in: this.tokens.accessTtlS(), user: await this.users.me(user.id) };
  }

  /**
   * Signs the pair and writes the refresh token. `em`: the transaction of the caller (login by password writes it in the same transaction as the
   * check of the password). NOTHING else runs on the pool here: the response (`issue`, which reads the profile on ANOTHER connection) is built
   * AFTER the commit, otherwise concurrent logins each hold a connection while waiting for a second one (pool deadlock).
   */
  async persistSession(user: User, em?: EntityManager): Promise<SessionTokens> {
    // `auth_time`: this issue is an authentication (code or password), unlike /auth/refresh (ADR-020 S, claim read by POST /me/password).
    const access = await this.tokens.signAccess({ id: user.id, phone: user.phone, platform_roles: user.platform_roles ?? [] }, Math.floor(Date.now() / 1000));
    const refresh = await this.tokens.signRefresh(user.id);
    await (em ?? this.ds).getRepository(RefreshToken).save({ id: refresh.jti, user_id: user.id, expires_at: refresh.expiresAt });
    return { access, refresh: refresh.token };
  }

  async refresh(token: string) {
    const claims = await this.tokens.verifyRefresh(token);
    const rt = await this.ds.getRepository(RefreshToken).findOne({ where: { id: claims.jti } });
    if (!rt || rt.revoked_at || rt.expires_at < new Date() || rt.user_id !== claims.sub) throw Errors.unauthenticated('Session expirée');
    const user = await this.ds.getRepository(User).findOne({ where: { id: claims.sub } });
    if (!user) throw Errors.unauthenticated();
    // ADR-020 S: a refresh token issued before the last password change is refused, even if its row was not revoked. A window of under one second
    // remains for iat (whole seconds); it is covered by the revocation of the refresh_tokens rows, written in the transaction of the change.
    if (user.password_changed_at && claims.iat < Math.floor(user.password_changed_at.getTime() / 1000)) throw Errors.unauthenticated('Session expirée');
    return {
      access_token: await this.tokens.signAccess({ id: user.id, phone: user.phone, platform_roles: user.platform_roles ?? [] }),
      token_type: 'Bearer',
      expires_in: this.tokens.accessTtlS(),
    };
  }

  async logout(token: string) {
    const claims = await this.tokens.verifyRefresh(token);
    await this.ds.getRepository(RefreshToken).update({ id: claims.jti }, { revoked_at: new Date() });
    return { revoked: true };
  }
}
