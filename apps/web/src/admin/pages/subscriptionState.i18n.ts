import { extendDict } from '../../lib/i18n';

extendDict('fr', {
  'sub.state.trial': 'Essai',
  'sub.state.readonly': 'Lecture seule',
  'sub.trial.until': 'Essai en cours : jusqu’au {date} inclus.',
  'sub.trial.ended': 'Essai terminé : le compte est en lecture seule. Choisissez une formule pour reprendre la saisie.',
  'sub.ro.essai_termine': 'Essai terminé : le compte est en lecture seule. Choisissez une formule pour reprendre la saisie.',
  'sub.ro.abonnement_termine': 'Abonnement terminé : le compte est en lecture seule. Renouvelez pour reprendre la saisie.',
  'sub.ro.aucun_droit': 'Aucun droit actif : le compte est en lecture seule.',
  'sub.ro.default': 'Le compte est en lecture seule.',
});
extendDict('en', {
  'sub.state.trial': 'Trial',
  'sub.state.readonly': 'Read only',
  'sub.trial.until': 'Trial in progress: until {date} inclusive.',
  'sub.trial.ended': 'Trial ended: the account is read only. Choose a plan to resume data entry.',
  'sub.ro.essai_termine': 'Trial ended: the account is read only. Choose a plan to resume data entry.',
  'sub.ro.abonnement_termine': 'Subscription ended: the account is read only. Renew to resume data entry.',
  'sub.ro.aucun_droit': 'No active entitlement: the account is read only.',
  'sub.ro.default': 'The account is read only.',
});
