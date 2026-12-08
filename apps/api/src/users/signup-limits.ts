/**
 * SEC-01, ADR-018 : limites de POST /auth/register (SIG-L01 a SIG-L11), valeurs de SIGNUP_LIMITS (signup-identity.ts) et cles construites
 * avec ipRateKeys / phoneRangeKey / trialEmailKey. Issue de chaque limite (contrat x-register-rate-limits.outcomes) :
 *  - par source (IP L08-L09, prefixe L10-L11) : 429 RATE_LIMITED SIGNUP-RATE ;
 *  - par identifiant (numero L01-L02, tranche L03-L04, adresse L05-L06, domaine L07) : 202 identique, rien n'est envoye (aucun oracle :
 *    un tiers ne peut pas bloquer l'inscription d'autrui par un 429).
 * Les cles Redis sont des HMAC (subjectKey), jamais un numero, une adresse ou une IP en clair (C19). Un compteur est TOUJOURS touche, que
 * le compte existe ou non : meme travail dans tous les cas.
 */
import { Injectable } from '@nestjs/common';
import { Errors } from '../common/errors';
import { KvService } from '../common/kv.service';
import { IpRateKeys, ipRateKeys, SIGNUP_LIMITS } from '../common/security/signup-identity';
import { subjectKey } from './auth-limits';

/** Grands fournisseurs : la limite par domaine (SIG-L07) ne s'applique pas (valeur par defaut de SIGNUP_EMAIL_DOMAIN_EXEMPT). */
export const DEFAULT_EXEMPT_DOMAINS: readonly string[] = ['gmail.com', 'yahoo.com', 'yahoo.fr', 'outlook.com', 'outlook.fr', 'hotmail.com', 'hotmail.fr', 'live.com', 'icloud.com'];

/** `SIGNUP_EMAIL_DOMAIN_EXEMPT` (liste separee par des virgules) ou la liste par defaut. */
export function exemptDomains(env: NodeJS.ProcessEnv = process.env): ReadonlySet<string> {
  const raw = env.SIGNUP_EMAIL_DOMAIN_EXEMPT;
  if (raw === undefined) return new Set(DEFAULT_EXEMPT_DOMAINS);
  return new Set(raw.split(',').map((d) => d.trim().toLowerCase()).filter(Boolean));
}

export interface IdentifierKeys {
  phone: string;
  /** Numero sans ses 3 derniers chiffres (phoneRangeKey). */
  range: string;
  /** trialEmailKey de l'adresse. */
  email: string;
}

type Window = { limit: number; windowS: number };

/** Securite f-1 : essais du mot de passe d'une demande, tous liens confondus (5 par lien, 15 au total). */
export const SIGNUP_PASSWORD_TOTAL = 15;
const SIGNUP_PASSWORD_TOTAL_WINDOW_S = 24 * 3600;

@Injectable()
export class SignupLimits {
  constructor(private readonly kv: KvService) {}

  /**
   * Securite f-1 : plafond CUMULE des essais du mot de passe d'une demande d'inscription (tous liens confondus), en plus des 5 par lien
   * (`signup_requests.email_attempts`, remis a zero par un lien neuf). Reserve un essai AVANT le calcul scrypt ; false au-dela du plafond.
   * Fenetre = duree de vie d'une demande (24 h, SIG-L28). Cle = id de la demande (UUID du client, aucune donnee personnelle).
   */
  async takeSignupPasswordAttempt(requestId: string): Promise<boolean> {
    const hit = await this.kv.hit(`sig:pwtotal:${requestId}`, SIGNUP_PASSWORD_TOTAL_WINDOW_S * 1000);
    return hit.count <= SIGNUP_PASSWORD_TOTAL;
  }

  /** Rend l'essai reserve (mot de passe juste, ou calcul impossible : 429 AUTH-BUSY, erreur) : seul un essai faux reste compte. */
  async releaseSignupPasswordAttempt(requestId: string): Promise<void> {
    await this.kv.decr(`sig:pwtotal:${requestId}`);
  }

  private async over(prefix: string, key: string, w: Window): Promise<number> {
    const hit = await this.kv.hit(`sig:${prefix}:${key}`, w.windowS * 1000);
    return hit.count > w.limit ? Math.max(1, Math.ceil(hit.ttlMs / 1000)) : 0;
  }

  /**
   * SIG-L08 a L11 : 429 SIGNUP-RATE si l'IP ou son prefixe a depasse sa limite. Appele AVANT les compteurs d'identifiant : une requete
   * qu'une IP bloquee ne peut pas faire n'use pas le quota d'une victime. Sans IP lisible : aucune limite par source.
   */
  async assertSource(ip: string | undefined): Promise<void> {
    const keys: IpRateKeys | null = ip ? ipRateKeys(ip) : null;
    if (!keys) return;
    const address = subjectKey(`ip:${keys.address}`);
    const prefix = subjectKey(`ipp:${keys.prefix}`);
    const waits = [
      await this.over('ip1h', address, SIGNUP_LIMITS.req_per_ip_1h),
      await this.over('ip24h', address, SIGNUP_LIMITS.req_per_ip_24h),
      await this.over('ipp1h', prefix, SIGNUP_LIMITS.req_per_ip_prefix_1h),
      await this.over('ipp24h', prefix, SIGNUP_LIMITS.req_per_ip_prefix_24h),
    ];
    const wait = Math.max(...waits);
    if (wait > 0) throw Errors.rateLimited(wait, 'SIGNUP-RATE');
  }

  /**
   * SIG-L01 a L07 : tous les compteurs sont touches ; vrai si aucun n'est depasse (le lien peut partir). Faux : 202 identique, rien n'est envoye.
   * Le domaine d'un grand fournisseur ne compte que sur une cle leurre (meme travail).
   */
  async takeIdentifier(keys: IdentifierKeys, domainExempt: boolean): Promise<boolean> {
    const phone = subjectKey(`reg:phone:${keys.phone}`);
    const range = subjectKey(`reg:range:${keys.range}`);
    const email = subjectKey(`reg:email:${keys.email}`);
    const domain = subjectKey(`reg:domain:${domainExempt ? 'exempt' : keys.email.split('@')[1]}`);
    const waits = [
      await this.over('p15m', phone, SIGNUP_LIMITS.req_per_phone_15m),
      await this.over('p24h', phone, SIGNUP_LIMITS.req_per_phone_24h),
      await this.over('r1h', range, SIGNUP_LIMITS.req_per_phone_range_1h),
      await this.over('r24h', range, SIGNUP_LIMITS.req_per_phone_range_24h),
      await this.over('e15m', email, SIGNUP_LIMITS.req_per_email_15m),
      await this.over('e24h', email, SIGNUP_LIMITS.req_per_email_24h),
      domainExempt ? 0 : await this.over('d1h', domain, SIGNUP_LIMITS.req_per_email_domain_1h),
    ];
    if (domainExempt) await this.over('d1h', domain, SIGNUP_LIMITS.req_per_email_domain_1h); // cle leurre : meme travail
    return waits.every((w) => w === 0);
  }

  /** SIG-L05, L06 pour un renvoi (email/resend) : les renvois comptent sur les compteurs de l'adresse. Vrai si aucun n'est depasse. */
  async takeEmail(emailKey: string): Promise<boolean> {
    const email = subjectKey(`reg:email:${emailKey}`);
    const waits = [await this.over('e15m', email, SIGNUP_LIMITS.req_per_email_15m), await this.over('e24h', email, SIGNUP_LIMITS.req_per_email_24h)];
    return waits.every((w) => w === 0);
  }

  /** Lecture sans comptage des deux compteurs d'adresse (meme nombre d'acces Redis qu'un comptage, aucune incrementation). */
  async touchEmail(emailKey: string): Promise<void> {
    const email = subjectKey(`reg:email:${emailKey}`);
    await this.kv.get(`sig:e15m:${email}`);
    await this.kv.get(`sig:e24h:${email}`);
  }
}
