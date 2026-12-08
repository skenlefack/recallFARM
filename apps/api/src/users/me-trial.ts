/**
 * BE-09 (EF-ABO-01, D-11 point 3, Q-SEC01-01) : regles pures de POST /v1/me/trial (contrat inscription-essai.openapi.json 0.4.0, Trial_start).
 * L'issue de startTrial (x-trial-start.outcomes) donne le code HTTP : 201 essai demarre par cet appel, 200 essai deja en cours sur CE compte
 * (idempotent), 409 CONFLICT SIGNUP-TRIAL-USED, 422 BUSINESS_RULE TRIAL-UNAVAILABLE avec details.reason. Limite : 10 appels par heure et par compte.
 */
import type { StartTrialResult, TrialUnavailableReason } from '../billing/trial.service';
import { AppError, Errors } from '../common/errors';

/** x-rate-limits.per_account : 10 appels par heure et par compte ; l'idempotence (200) compte aussi. */
export const ME_TRIAL_LIMIT = 10;
export const ME_TRIAL_WINDOW_MS = 3_600_000;

/** Cle du compteur (KvService, Redis en production) : l'id du compte, jamais l'IP (plusieurs eleveurs partagent le NAT d'un operateur). */
export const meTrialRateKey = (userId: string): string => `metrial:${userId}`;

/** 429 au-dela de la limite ; `retry_after_s` = reste de la fenetre (au moins 1 s). */
export function meTrialRateLimit(hit: { count: number; ttlMs: number }): AppError | null {
  if (hit.count <= ME_TRIAL_LIMIT) return null;
  return Errors.rateLimited(Math.max(1, Math.ceil(hit.ttlMs / 1000)));
}

const UNAVAILABLE: Record<TrialUnavailableReason, string> = {
  pays_sans_essai: "Pas d'essai gratuit dans votre pays pour le moment.",
  aucun_identifiant_prouve: "Confirmez votre numero ou votre adresse e-mail pour demarrer l'essai.",
  compte_inconnu: 'Compte introuvable.',
  fenetre_impossible: "L'essai ne peut pas demarrer pour le moment.",
};

/** 422 BUSINESS_RULE TRIAL-UNAVAILABLE (TrialUnavailableErrorView) : jamais une faute de l'eleveur, le mobile adapte le bouton selon `reason`. */
export const trialUnavailable = (reason: TrialUnavailableReason): AppError => Errors.business('TRIAL-UNAVAILABLE', UNAVAILABLE[reason], { reason });

/** 409 CONFLICT SIGNUP-TRIAL-USED : une empreinte prouvee du compte a deja eu un essai, ou un abonnement paye est en cours. */
export const trialUsed = (): AppError => Errors.conflict('Votre essai gratuit a deja ete utilise. Choisissez une formule.', { rule: 'SIGNUP-TRIAL-USED' });

/** Code HTTP d'une issue de startTrial ; leve l'erreur du contrat pour les refus. */
export function meTrialStatus(result: StartTrialResult): 200 | 201 {
  switch (result.outcome) {
    case 'essai_demarre':
      return result.already ? 200 : 201;
    case 'essai_deja_utilise':
      throw trialUsed();
    case 'essai_indisponible':
      throw trialUnavailable(result.reason);
  }
}
