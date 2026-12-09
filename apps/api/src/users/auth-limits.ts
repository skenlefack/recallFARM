import { Injectable } from '@nestjs/common';
import { createHmac, randomBytes } from 'crypto';
import { Errors } from '../common/errors';
import { KvService } from '../common/kv.service';
import { ipRateKeys } from '../common/security/signup-identity';
import { config } from '../config';

const MIN_MS = 60_000;
const HOUR_MS = 60 * MIN_MS;
const DAY_MS = 24 * HOUR_MS;

/**
 * ADR-020 « L » : limites AUTH-L01 a L09 (valeurs du contrat `x-rate-limits-auth`, non configurables : une limite plus lache serait un
 * affaiblissement, pas un reglage).
 */
export const AUTH_LIMITS = Object.freeze({
  /** AUTH-L01 identifiant + IP : echecs / fenetre. */
  identifierIp: { limit: 5, windowMs: 15 * MIN_MS },
  /** AUTH-L02 identifiant, toutes IP : echecs / fenetre puis verrou progressif (jamais plus de 60 min). */
  identifier: { limit: 10, windowMs: 15 * MIN_MS, lockMinutes: [15, 30, 60] as readonly number[], levelsResetMs: DAY_MS },
  /** AUTH-L03 IP : 20 echecs / 15 min et 100 / 24 h. */
  ip15m: { limit: 20, windowMs: 15 * MIN_MS },
  ip24h: { limit: 100, windowMs: DAY_MS },
  /** AUTH-L04 prefixe /24 ou /48 : 200 echecs / h. */
  prefix: { limit: 200, windowMs: HOUR_MS },
  /** AUTH-L06 compte (me/password, DELETE /me) : 5 echecs / 15 min. */
  account: { limit: 5, windowMs: 15 * MIN_MS },
  /** AUTH-L07 oubli et renvoi : par identifiant 3 / h et 5 / 24 h (au-dela 202 sans envoi), par IP 10 / h (429). */
  forgotIdentifier1h: { limit: 3, windowMs: HOUR_MS },
  forgotIdentifier24h: { limit: 5, windowMs: DAY_MS },
  forgotIp: { limit: 10, windowMs: HOUR_MS },
  /** AUTH-L09 liens invalides : 20 / h par IP. */
  invalidLinks: { limit: 20, windowMs: HOUR_MS },
});

/** Cle opaque d'un sujet (identifiant normalise, id de compte) : HMAC poivre par JWT_ACCESS_SECRET (comme les codes), jamais l'identifiant en clair. */
export function subjectKey(subject: string): string {
  return createHmac('sha256', config().jwtAccessSecret).update(`rf-auth-v1\u001f${subject}`).digest('hex').slice(0, 32);
}

/**
 * Compteurs Redis des routes de mot de passe. Les cles ne dependent JAMAIS de l'existence du compte (meme 429 pour un compte existant
 * ou non) et sont lues AVANT le hachage. Un compteur qui atteint sa limite pose une cle de blocage avec la fin exacte de la fenetre :
 * la verification ne lit que ces cles et rend un `retry_after_s` exact.
 * Une reinitialisation reussie change l'« epoque » de l'identifiant : les compteurs L01 et L02 repartent de zero sans qu'on ait a
 * connaitre les adresses IP qui les ont alimentes (« le titulaire a toujours une sortie »).
 */
@Injectable()
export class AuthLimits {
  constructor(private readonly kv: KvService) {}

  private async epoch(idKey: string): Promise<string> {
    return (await this.kv.get(`auth:ep:${idKey}`)) ?? '0';
  }

  /** Compte un echec ; a la limite, pose le blocage jusqu'a la fin de la fenetre. Retourne le compteur. */
  private async fail(counter: string, block: string, limit: number, windowMs: number): Promise<number> {
    const hit = await this.kv.hit(counter, windowMs);
    if (hit.count >= limit) await this.kv.set(block, String(Date.now() + hit.ttlMs), hit.ttlMs);
    return hit.count;
  }

  /** Secondes restantes du plus long blocage parmi `blocks` (0 : aucun). */
  private async remaining(blocks: string[]): Promise<number> {
    let max = 0;
    for (const b of blocks) {
      const until = Number((await this.kv.get(b)) ?? 0);
      if (until > Date.now()) max = Math.max(max, Math.ceil((until - Date.now()) / 1000));
    }
    return max;
  }

  private loginBlocks(idKey: string, ep: string, ip: string | undefined): string[] {
    const keys = ip ? ipRateKeys(ip) : null;
    const blocks = [`auth:b2:${idKey}`];
    if (keys) blocks.push(`auth:b1:${idKey}:${ep}:${keys.address}`, `auth:b3a:${keys.address}`, `auth:b3b:${keys.address}`, `auth:b4:${keys.prefix}`);
    return blocks;
  }

  /** AUTH-L01 a L04 : 429 `AUTH-RATE` si l'un des blocages est actif. */
  async assertLoginAllowed(idKey: string, ip: string | undefined): Promise<void> {
    const ep = await this.epoch(idKey);
    const wait = await this.remaining(this.loginBlocks(idKey, ep, ip));
    if (wait > 0) throw Errors.rateLimited(wait, 'AUTH-RATE');
  }

  /** Un echec de connexion (identifiant inconnu, mot de passe faux ou compte sans mot de passe : meme comptage). */
  async registerLoginFailure(idKey: string, ip: string | undefined): Promise<void> {
    const ep = await this.epoch(idKey);
    const keys = ip ? ipRateKeys(ip) : null;
    if (keys) {
      await this.fail(`auth:f1:${idKey}:${ep}:${keys.address}`, `auth:b1:${idKey}:${ep}:${keys.address}`, AUTH_LIMITS.identifierIp.limit, AUTH_LIMITS.identifierIp.windowMs);
      await this.fail(`auth:f3a:${keys.address}`, `auth:b3a:${keys.address}`, AUTH_LIMITS.ip15m.limit, AUTH_LIMITS.ip15m.windowMs);
      await this.fail(`auth:f3b:${keys.address}`, `auth:b3b:${keys.address}`, AUTH_LIMITS.ip24h.limit, AUTH_LIMITS.ip24h.windowMs);
      await this.fail(`auth:f4:${keys.prefix}`, `auth:b4:${keys.prefix}`, AUTH_LIMITS.prefix.limit, AUTH_LIMITS.prefix.windowMs);
    }
    const count = await this.kv.hit(`auth:f2:${idKey}:${ep}`, AUTH_LIMITS.identifier.windowMs);
    if (count.count < AUTH_LIMITS.identifier.limit) return;
    // Serie de 10 echecs : verrou de 15, puis 30, puis 60 min (jamais plus) ; les paliers retombent apres 24 h sans nouvelle serie.
    const levelKey = `auth:lvl:${idKey}:${ep}`;
    const level = Number((await this.kv.get(levelKey)) ?? 0) + 1;
    const lock = AUTH_LIMITS.identifier.lockMinutes;
    const minutes = lock[Math.min(level, lock.length) - 1];
    await this.kv.set(levelKey, String(level), AUTH_LIMITS.identifier.levelsResetMs);
    await this.kv.set(`auth:b2:${idKey}`, String(Date.now() + minutes * MIN_MS), minutes * MIN_MS);
    await this.kv.del(`auth:f2:${idKey}:${ep}`);
  }

  /** Connexion reussie : les compteurs de ce couple identifiant + IP repartent de zero (les autres compteurs gardent leur histoire). */
  async clearLoginPair(idKey: string, ip: string | undefined): Promise<void> {
    const keys = ip ? ipRateKeys(ip) : null;
    if (!keys) return;
    const ep = await this.epoch(idKey);
    await this.kv.del(`auth:f1:${idKey}:${ep}:${keys.address}`);
    await this.kv.del(`auth:b1:${idKey}:${ep}:${keys.address}`);
  }

  /** Reinitialisation reussie : L01 et L02 des identifiants du compte repartent de zero (nouvelle epoque, verrou leve). */
  async clearIdentifiers(idKeys: string[]): Promise<void> {
    for (const idKey of idKeys) {
      await this.kv.set(`auth:ep:${idKey}`, randomBytes(8).toString('hex'), 2 * DAY_MS);
      await this.kv.del(`auth:b2:${idKey}`);
    }
  }

  /** AUTH-L06 : 5 echecs / 15 min par compte (changement de mot de passe, suppression). */
  async assertAccountAllowed(userId: string): Promise<void> {
    const wait = await this.remaining([`auth:b6:${subjectKey(userId)}`]);
    if (wait > 0) throw Errors.rateLimited(wait, 'AUTH-RATE');
  }

  async registerAccountFailure(userId: string): Promise<void> {
    const k = subjectKey(userId);
    await this.fail(`auth:f6:${k}`, `auth:b6:${k}`, AUTH_LIMITS.account.limit, AUTH_LIMITS.account.windowMs);
  }

  async clearAccountFailures(userId: string): Promise<void> {
    const k = subjectKey(userId);
    await this.kv.del(`auth:f6:${k}`);
    await this.kv.del(`auth:b6:${k}`);
  }

  /**
   * AUTH-L07 : demande de lien. Les trois compteurs sont TOUJOURS touches (meme travail). 429 si l'IP depasse 10 / h ; au-dela de
   * 3 / h ou 5 / 24 h pour l'identifiant, `send` est faux : la reponse reste la meme 202, rien n'est envoye.
   */
  async takeLinkRequest(idKey: string, ip: string | undefined): Promise<{ send: boolean }> {
    const keys = ip ? ipRateKeys(ip) : null;
    const byIp = keys ? await this.kv.hit(`auth:fg:ip:${keys.address}`, AUTH_LIMITS.forgotIp.windowMs) : null;
    // A request the IP limit already refuses does not consume the counters of the identifier (a third party must not use up the quota of a victim from a blocked IP).
    if (byIp && byIp.count > AUTH_LIMITS.forgotIp.limit) throw Errors.rateLimited(Math.ceil(byIp.ttlMs / 1000), 'AUTH-RATE');
    const hour = await this.kv.hit(`auth:fg:1h:${idKey}`, AUTH_LIMITS.forgotIdentifier1h.windowMs);
    const day = await this.kv.hit(`auth:fg:24h:${idKey}`, AUTH_LIMITS.forgotIdentifier24h.windowMs);
    return { send: hour.count <= AUTH_LIMITS.forgotIdentifier1h.limit && day.count <= AUTH_LIMITS.forgotIdentifier24h.limit };
  }

  /** AUTH-L09 : 429 si l'IP a deja envoye 20 liens invalides dans l'heure. */
  async assertLinkAllowed(ip: string | undefined): Promise<void> {
    const keys = ip ? ipRateKeys(ip) : null;
    if (!keys) return;
    const wait = await this.remaining([`auth:b9:${keys.address}`]);
    if (wait > 0) throw Errors.rateLimited(wait, 'AUTH-RATE');
  }

  async registerInvalidLink(ip: string | undefined): Promise<void> {
    const keys = ip ? ipRateKeys(ip) : null;
    if (keys) await this.fail(`auth:f9:${keys.address}`, `auth:b9:${keys.address}`, AUTH_LIMITS.invalidLinks.limit, AUTH_LIMITS.invalidLinks.windowMs);
  }

  /** SIG-L12 : budget d'e-mails du jour, commun a tous les e-mails d'authentification (`email_daily_budget`). `real` : un e-mail partirait vraiment. true : il peut partir. */
  async takeEmailBudget(cap: number, real: boolean): Promise<boolean> {
    return (await this.takeEmailBudgetDetailed(cap, real)).ok;
  }

  /** Comme takeEmailBudget, avec le reste de la fenetre (`retryAfterS`) pour le 429 SIGNUP-RATE (f-2). */
  async takeEmailBudgetDetailed(cap: number, real: boolean): Promise<{ ok: boolean; retryAfterS: number }> {
    // Only an e-mail that really leaves consumes the budget (else anyone could exhaust it with unknown identifiers and block every reset):
    // the other requests hit a decoy key of the same form (same Redis work).
    const hit = await this.kv.hit(real ? 'mail:budget:24h' : 'mail:budget:decoy:24h', DAY_MS);
    return { ok: real && hit.count <= cap, retryAfterS: Math.max(1, Math.ceil(hit.ttlMs / 1000)) };
  }
}
