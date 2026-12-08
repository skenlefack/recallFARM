/**
 * Port de l'essai (ADR-018, contrat x-trial-start) : le seul chemin qui ecrit un essai est `startTrial` de BB-01
 * (apps/api/src/billing/trial.service.ts, TrialService). Ce fichier n'en reprend que la forme utile a l'inscription et a la verification
 * d'un code, pour ne pas dependre du code de la branche BB-01 : l'integration branche le vrai service sous le jeton TRIAL_STARTER
 * (`{ provide: TRIAL_STARTER, useExisting: TrialService }` dans UsersModule). Sans fournisseur (branche isolee), l'essai est « indisponible » :
 * le compte est cree en lecture seule, jamais bloque (meme regle que TrialService quand le pack n'a pas d'objet `trial`).
 */
import type { EntityManager } from 'typeorm';

export const TRIAL_STARTER = Symbol('TRIAL_STARTER');

/** Ce que l'on sait du compte : l'essai relit l'etat de preuve (numero, adresse) dans la transaction de l'appelant. */
export interface TrialStarterUser {
  id: string;
  /** E.164. */
  phone: string;
  email?: string | null;
  /** ISO 3166-1 alpha-2. */
  country: string;
}

/** Source d'un essai (x-trial-start.triggers) : confirmation d'adresse (site), verification d'un code (application), POST /me/trial. */
export type TrialStarterSource = 'email_verify' | 'otp_verify' | 'me_trial';

/** Issue de startTrial (x-trial-start.outcomes) ; seul `last_day` est lu ici. */
export type TrialStarterResult =
  | { outcome: 'essai_demarre'; last_day: string }
  | { outcome: 'essai_deja_utilise' }
  | { outcome: 'essai_indisponible' };

export interface TrialStarter {
  /** Dans la transaction `m` de l'appelant : l'essai devient visible avec son COMMIT. Ne leve jamais pour une raison d'eligibilite. */
  startTrial(user: TrialStarterUser, source: TrialStarterSource, m: EntityManager): Promise<TrialStarterResult>;
  /**
   * Preuve tardive (x-trial-start.fingerprints.later_proof, M-2) : ajoute l'empreinte du numero (ou de l'adresse) qui vient d'etre prouve a la ligne
   * trial_grants du compte, dans la transaction de la preuve. Fournie par BB (`TrialService.recordProof`) ; optionnelle tant que l'integration n'est pas faite.
   */
  recordProof?(userId: string, kind: 'phone' | 'email', m: EntityManager): Promise<void>;
}
