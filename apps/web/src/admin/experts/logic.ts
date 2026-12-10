import type { Me } from '../../api/types';
import type { AttestationScope, ExpertQuality } from '../../api/parcoursConsole';
import { t } from '../../lib/i18n';

/** Fenetre d'alerte avant expiration (maquette C09 : « expire dans 30 j »). */
export const SOON_DAYS = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** Droits d'apres le contrat : lecture et ecriture reservees a platform_admin (le role expert n'est jamais herite, SEC-PARC-07). */
export function expertRights(me: Me | undefined) {
  const admin = !!me?.platform_roles.includes('platform_admin');
  return { read: admin, write: admin };
}

/** Texte d'une cle dynamique, ou `fallback` si la cle est inconnue. */
export const tOr = (key: string, fallback: string, vars?: Record<string, string>): string => {
  const v = t(key, vars);
  return v === key ? fallback : v;
};

/** Date d'echeance maximale : deux ans apres `today` (29 fevrier ramene au 28). */
export function maxExpiry(today: string): string {
  const [y, m, d] = today.split('-').map(Number);
  const target = new Date(Date.UTC(y + 2, m - 1, d));
  if (target.getUTCMonth() !== (m - 1 + 12) % 12) target.setUTCDate(0);
  return target.toISOString().slice(0, 10);
}

export interface AttestForm {
  user_id: string;
  quality: ExpertQuality;
  country: string;
  scope: AttestationScope;
  organisation_id: string;
  credential_ref: string;
  expires_on: string;
  display_consent: boolean;
}
export type AttestErrors = Partial<Record<'user_id' | 'country' | 'organisation_id' | 'credential_ref' | 'expires_on', string>>;

/** Controles avant envoi ; les valeurs sont des cles i18n. Le serveur revalide toujours (PARC-AUTO-ATTRIBUTION compris). */
export function validateAttest(f: AttestForm, meId: string | undefined, today: string): AttestErrors {
  const e: AttestErrors = {};
  const uid = f.user_id.trim();
  if (meId && uid.toLowerCase() === meId.toLowerCase()) e.user_id = 'pexp.err.self';
  else if (!UUID.test(uid)) e.user_id = 'pexp.err.person';
  if (!/^[A-Z]{2}$/.test(f.country.trim())) e.country = 'pexp.err.country';
  if (f.scope === 'organisation' && !UUID.test(f.organisation_id.trim())) e.organisation_id = 'pexp.err.org';
  const c = f.credential_ref.trim().length;
  if (c < 3 || c > 100) e.credential_ref = 'pexp.err.credential';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(f.expires_on)) e.expires_on = 'pexp.err.expires.format';
  else if (f.expires_on <= today) e.expires_on = 'pexp.err.expires.past';
  else if (f.expires_on > maxExpiry(today)) e.expires_on = 'pexp.err.expires.max';
  return e;
}
