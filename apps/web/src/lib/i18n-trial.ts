/** Textes de la carte d'essai de l'accueil (fr, en par cles). Aucun prix ni aucune duree : tout vient de GET /plans. */
import { extendDict } from './i18n';

export const TRIAL_FR = {
  'trial.title': 'Essai gratuit {n} jours',
  'trial.title.na': 'Essai gratuit',
  'trial.price': 'Gratuit pendant {n} jours, puis {price} par mois',
  'trial.price.free': 'Gratuit pendant {n} jours',
  'trial.all': 'Toutes les fonctions {plan}',
  'trial.q.sms_per_month': '{n} SMS de rappel pendant l’essai',
  'trial.q.farms.one': '{n} exploitation',
  'trial.q.farms.many': '{n} exploitations',
  'trial.q.cameras.none': 'Pas de caméra pendant l’essai',
  'trial.q.cameras': '{n} caméras pendant l’essai',
  'trial.nocard': 'Sans carte, sans engagement',
  'trial.cta': 'Créer mon compte',
} as const satisfies Record<string, string>;

export const TRIAL_EN: Record<keyof typeof TRIAL_FR, string> = {
  'trial.title': 'Free trial, {n} days',
  'trial.title.na': 'Free trial',
  'trial.price': 'Free for {n} days, then {price} per month',
  'trial.price.free': 'Free for {n} days',
  'trial.all': 'All {plan} features',
  'trial.q.sms_per_month': '{n} reminder SMS during the trial',
  'trial.q.farms.one': '{n} farm',
  'trial.q.farms.many': '{n} farms',
  'trial.q.cameras.none': 'No camera during the trial',
  'trial.q.cameras': '{n} cameras during the trial',
  'trial.nocard': 'No card, no commitment',
  'trial.cta': 'Create my account',
};

let loaded = false;
/** Ajoute les textes de la carte d'essai au dictionnaire. Idempotent. */
export function ensureTrialTexts(): void {
  if (loaded) return;
  loaded = true;
  extendDict('fr', TRIAL_FR);
  extendDict('en', TRIAL_EN);
}
