/**
 * SEC-01 (lot P1.4, ADR-018, D-11) : normalisations de securite de l'inscription en libre service.
 * Modele de menaces et tableau des limites : docs/security/modele-menace-inscription-purge.md (le test
 * signup-identity.spec.ts verifie que SIGNUP_LIMITS est identique au tableau).
 *
 * - normaliseEmail : adresse gardee sur le compte (index unique lower(email)) ; meme regle ASCII que users.email
 *   (common/text.ts isEmailAddress) ; ne retire ni point ni sous-adresse.
 * - trialEmailKey : cle de l'empreinte `trial_grants` et des compteurs par adresse ; replie toutes les ecritures
 *   d'une meme boite (casse, pleine chasse NFKC, +etiquette, points et googlemail.com de Gmail, domaine IDN en ASCII).
 *   Appeler normaliseEmail d'abord et refuser (400) si null : une adresse que normaliseEmail refuse ne recoit jamais d'essai,
 *   les replis NFKC et IDN ne servent alors qu'en defense en profondeur (cle d'un compteur calculee sur la saisie brute).
 * - Les journaux masquent une adresse avec common/text.ts maskEmail.
 * - phoneRangeKey, ipRateKeys : cles des compteurs par tranche de numeros, par adresse IP et par prefixe.
 * - trialFingerprint : HMAC-SHA256 a poivre (TRIAL_HASH_PEPPER, hors depot et hors sauvegardes de la base).
 *
 * Aucun pays ni aucune espece ici : seulement des regles de format (E.164, IP, adresse e-mail).
 */
import { createHmac } from 'crypto';
import { isIP } from 'net';
import { domainToASCII } from 'url';
import { E164, isEmailAddress } from '../text';

/** Limites de l'inscription (valeurs par defaut de configuration, ADR-018 « Anti-abus »). `windowS` en secondes. */
export const SIGNUP_LIMITS = Object.freeze({
  req_per_phone_15m: { limit: 3, windowS: 900 },
  req_per_phone_24h: { limit: 6, windowS: 86_400 },
  req_per_phone_range_1h: { limit: 10, windowS: 3_600 },
  req_per_phone_range_24h: { limit: 30, windowS: 86_400 },
  req_per_email_15m: { limit: 3, windowS: 900 },
  req_per_email_24h: { limit: 6, windowS: 86_400 },
  req_per_email_domain_1h: { limit: 20, windowS: 3_600 },
  req_per_ip_1h: { limit: 10, windowS: 3_600 },
  req_per_ip_24h: { limit: 30, windowS: 86_400 },
  req_per_ip_prefix_1h: { limit: 60, windowS: 3_600 },
  req_per_ip_prefix_24h: { limit: 300, windowS: 86_400 },
  email_daily_budget: { limit: 2_000, windowS: 86_400 },
  sms_per_phone_15m: { limit: 3, windowS: 900 },
  sms_per_phone_24h: { limit: 10, windowS: 86_400 },
  sms_per_phone_range_1h: { limit: 10, windowS: 3_600 },
  sms_per_ip_1h: { limit: 10, windowS: 3_600 },
  sms_per_ip_prefix_1h: { limit: 60, windowS: 3_600 },
  sms_hourly_budget: { limit: 150, windowS: 3_600 },
  sms_daily_budget: { limit: 600, windowS: 86_400 },
  otp_new_number_sms_daily_budget: { limit: 600, windowS: 86_400 },
  code_ttl: { limit: 1, windowS: 600 },
  code_fails_per_step: { limit: 5, windowS: 600 },
  verify_per_phone_24h: { limit: 30, windowS: 86_400 },
  verify_per_email_24h: { limit: 30, windowS: 86_400 },
  verify_fails_per_ip_1h: { limit: 30, windowS: 3_600 },
  resend_cooldown: { limit: 1, windowS: 60 },
  resends_per_channel: { limit: 3, windowS: 86_400 },
  signup_request_life: { limit: 1, windowS: 86_400 },
  assisted_per_agent_1h: { limit: 10, windowS: 3_600 },
  assisted_per_agent_24h: { limit: 30, windowS: 86_400 },
  assisted_per_organisation_24h: { limit: 200, windowS: 86_400 },
});

// Espaces et separateurs Unicode, guillemets ; controles C0, DEL et C1 testes par code (pas de controle dans une regex).
const FORBIDDEN = /[\s"]/;
const isControl = (c: string): boolean => c.charCodeAt(0) < 0x20 || (c.charCodeAt(0) >= 0x7f && c.charCodeAt(0) <= 0x9f);
const GMAIL_DOMAINS = new Set(['gmail.com', 'googlemail.com']);
const MAX_EMAIL = 254;

function splitAddress(s: string): [string, string] | null {
  if (s.length === 0 || s.length > MAX_EMAIL || FORBIDDEN.test(s) || [...s].some(isControl)) return null;
  const parts = s.split('@');
  if (parts.length !== 2) return null;
  const [local, domain] = parts;
  if (!local || !domain) return null;
  return [local, domain];
}

function validDomain(domain: string): boolean {
  const labels = domain.split('.');
  return labels.length >= 2 && labels.every((l) => l.length > 0);
}

/**
 * Adresse gardee sur le compte : espaces de bord retires, minuscules. null si l'adresse ne passe pas isEmailAddress
 * (ASCII seulement, 254 caracteres, partie locale de 64 au plus). Le controle precede la mise en minuscules : un caractere
 * non ASCII qui deviendrait ASCII en minuscules (signe kelvin U+212A -> « k ») est refuse, jamais replie.
 */
export function normaliseEmail(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  return isEmailAddress(s) ? s.toLowerCase() : null;
}

/**
 * Cle d'empreinte et de compteur d'une adresse : deux ecritures qui arrivent dans la meme boite donnent la meme cle.
 * NFKC (pleine chasse, ligatures), minuscules, point final du domaine retire, domaine en ASCII (IDNA), sous-adresse
 * retiree a partir du premier « + » ; Gmail : points ignores et googlemail.com = gmail.com. null si invalide.
 */
export function trialEmailKey(raw: string): string | null {
  if (typeof raw !== 'string') return null;
  const parts = splitAddress(raw.normalize('NFKC').trim().toLowerCase());
  if (!parts) return null;
  let [local, domain] = parts;
  domain = domainToASCII(domain.replace(/\.$/, ''));
  if (!domain || !validDomain(domain)) return null;
  local = local.split('+')[0];
  if (GMAIL_DOMAINS.has(domain)) {
    local = local.replace(/\./g, '');
    domain = 'gmail.com';
  }
  if (!local) return null;
  return `${local}@${domain}`;
}

/** Tranche de numeros : numero E.164 sans ses 3 derniers chiffres (1 000 numeros voisins). null si pas E.164. */
export function phoneRangeKey(e164: string): string | null {
  if (typeof e164 !== 'string' || !E164.test(e164)) return null;
  return e164.slice(0, -3);
}

export interface IpRateKeys {
  family: 4 | 6;
  /** Cle « adresse » : IPv4 entiere ; IPv6 : le /64 (un appareil ou un abonne, l'operateur attribue au moins un /64). */
  address: string;
  /** Cle « prefixe » : IPv4 /24 ; IPv6 /48. */
  prefix: string;
}

function v4Keys(a: number, b: number, c: number, d: number): IpRateKeys {
  return { family: 4, address: `${a}.${b}.${c}.${d}`, prefix: `${a}.${b}.${c}.0/24` };
}

/** Huit groupes de 16 bits d'une adresse IPv6 deja validee par net.isIPv6 (zone retiree). */
function ipv6Groups(ip: string): number[] {
  let s = ip.split('%')[0].toLowerCase();
  const v4 = /(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (v4) {
    const [a, b, c, d] = v4.slice(1).map(Number);
    s = `${s.slice(0, v4.index)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head, tail] = s.includes('::') ? s.split('::') : [s, undefined];
  const h = head ? head.split(':') : [];
  const t = tail ? tail.split(':') : [];
  const fill = tail === undefined ? [] : new Array(8 - h.length - t.length).fill('0');
  return [...h, ...fill, ...t].map((g) => parseInt(g, 16));
}

/**
 * Cles de limitation pour une adresse IP lue par Express (req.ip, derriere TRUST_PROXY_HOPS). Une IPv4 mappee
 * (::ffff:a.b.c.d) ou NAT64 (64:ff9b::/96) est traitee comme IPv4 : sinon tout IPv4 tomberait dans le meme /64 et
 * une seule limite de prefixe bloquerait tout le monde. null si ce n'est pas une adresse IP.
 */
export function ipRateKeys(ip: string): IpRateKeys | null {
  if (typeof ip !== 'string') return null;
  const family = isIP(ip); // accepte la zone IPv6 (fe80::1%eth0), refuse 1.2.3.4%eth0
  if (family === 4) {
    const [a, b, c, d] = ip.split('.').map(Number);
    return v4Keys(a, b, c, d);
  }
  if (family !== 6) return null;
  const g = ipv6Groups(ip);
  const mapped = g.slice(0, 5).every((x) => x === 0) && g[5] === 0xffff;
  const nat64 = g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0);
  if (mapped || nat64) return v4Keys(g[6] >> 8, g[6] & 0xff, g[7] >> 8, g[7] & 0xff);
  const hex = g.map((x) => x.toString(16));
  return { family: 6, address: `${hex.slice(0, 4).join(':')}::/64`, prefix: `${hex.slice(0, 3).join(':')}::/48` };
}

/**
 * Empreinte d'essai (`trial_grants`) : HMAC-SHA256(poivre, "rf-trial-v1" | type | valeur normalisee), en hexadecimal.
 * La valeur est le numero E.164 ou trialEmailKey(adresse). Le poivre (>= 32 octets) identifie la cle `hash_key_id`.
 * Sans le poivre, un numero (10^9 possibilites par pays) se retrouverait en quelques secondes : il ne vit jamais en base.
 */
export function trialFingerprint(kind: 'phone' | 'email', value: string, pepper: Buffer): string {
  if (kind !== 'phone' && kind !== 'email') throw new Error(`type d'empreinte inconnu : ${String(kind)}`);
  if (!Buffer.isBuffer(pepper) || pepper.length < 32) throw new Error('poivre d empreinte trop court (32 octets au moins)');
  if (!value) throw new Error('valeur d empreinte vide');
  return createHmac('sha256', pepper).update(`rf-trial-v1\u001f${kind}\u001f${value}`).digest('hex');
}
