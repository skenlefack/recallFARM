/**
 * SEC-01 C01 (BE-07, SIG-L08 a L11 et SIG-L20) : garde-fous de POST /auth/otp/request contre le pompage de SMS factures.
 * - Par adresse IP et par prefixe (IPv4 /24, IPv6 /64 puis /48) : cles `otp:ip:*` et `otp:pfx:*`, PROPRES a cette route.
 *   Elles ne dependent jamais de l'existence du compte : meme 429 pour tous.
 * - Budget journalier des SMS vers un numero SANS compte (`otp:newnum:budget`) : au-dela, code leurre et meme reponse.
 *   Les comptes existants ne le consomment jamais. Compteurs atomiques (INCR Redis via KvService.hit).
 * Fonctions sans acces a la base ni a l'horloge : le service d'authentification les appelle, les tests les couvrent seuls.
 */
import { KvService } from '../common/kv.service';
import { ipRateKeys } from '../common/security/signup-identity';

export interface OtpAbuseLimits {
  ipPerHour: number;
  ipPerDay: number;
  prefixPerHour: number;
  prefixPerDay: number;
  newNumberDailyCap: number;
}

export type OtpRefusalReason = 'ip_1h' | 'ip_24h' | 'prefix_1h' | 'prefix_24h';
export interface OtpIpVerdict {
  allowed: boolean;
  reason?: OtpRefusalReason;
  retryAfterS?: number;
  /** Compteur et plafond de la limite depassee (le premier depassement est count === limit + 1). */
  count?: number;
  limit?: number;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 86_400_000;
export const NEW_NUMBER_BUDGET_KEY = 'otp:newnum:budget';

/** Compte une demande pour son adresse et son prefixe ; s'arrete au premier plafond depasse. Adresse illisible : non limitee ici. */
export async function checkOtpIp(kv: KvService, ip: string | undefined, limits: OtpAbuseLimits): Promise<OtpIpVerdict> {
  const keys = ip ? ipRateKeys(ip) : null;
  if (!keys) return { allowed: true };
  const steps: Array<[string, number, number, OtpRefusalReason]> = [
    // Du plus large au plus etroit : une demande refusee par le prefixe n'incremente aucun compteur d'adresse.
    [`otp:pfx:1h:${keys.prefix}`, HOUR_MS, limits.prefixPerHour, 'prefix_1h'],
    [`otp:pfx:24h:${keys.prefix}`, DAY_MS, limits.prefixPerDay, 'prefix_24h'],
    [`otp:ip:1h:${keys.address}`, HOUR_MS, limits.ipPerHour, 'ip_1h'],
    [`otp:ip:24h:${keys.address}`, DAY_MS, limits.ipPerDay, 'ip_24h'],
  ];
  for (const [key, windowMs, limit, reason] of steps) {
    const hit = await kv.hit(key, windowMs);
    if (hit.count > limit) return { allowed: false, reason, retryAfterS: Math.ceil(hit.ttlMs / 1000), count: hit.count, limit };
  }
  return { allowed: true };
}

export interface OtpBudgetVerdict {
  /** true : le SMS peut partir. */
  allowed: boolean;
  /** SMS deja comptes dans la fenetre (celui-ci compris). */
  used: number;
}

/** Prend une unite du budget des numeros sans compte (une unite par SMS reellement envisage). */
export async function takeNewNumberBudget(kv: KvService, limits: OtpAbuseLimits): Promise<OtpBudgetVerdict> {
  const hit = await kv.hit(NEW_NUMBER_BUDGET_KEY, DAY_MS);
  return { allowed: hit.count <= limits.newNumberDailyCap, used: hit.count };
}
