/** Textes du geste commercial et de l'effet d'un remboursement sur l'abonnement (fragment 0.6.1, Q-PAY-29, W-A02-11). Fusionnes dans ROUTING_FR et ROUTING_EN. */
export const REFUND_FR: Record<string, string> = {
  'padm.keep.default': 'Par défaut, la période payée est retirée de l’abonnement.',
  'padm.keep.check': 'Garder l’abonnement (geste commercial)',
  'padm.keep.reason': 'Motif du geste commercial',
  'padm.keep.reason.help': 'De 3 à 300 caractères. Il est inscrit au journal.',
  'padm.keep.reason.bad': 'Le motif du geste commercial doit faire entre 3 et 300 caractères.',
  'padm.effect.title': 'Effet sur l’abonnement',
  'padm.effect.droits_retires_jusqu_au': 'Droits retirés : l’abonnement court jusqu’au {date}.',
  'padm.effect.retour_gratuit': 'Droits retirés : le compte revient à la formule gratuite, ses données restent en lecture.',
  'padm.effect.droits_gardes': 'Abonnement gardé (geste commercial) : {reason}',
  'padm.effect.sans_objet': 'Aucun effet sur l’abonnement.',
  'padm.effect.a_verifier': 'L’abonnement porte une autre formule que ce paiement : rien n’a été retiré, à vérifier à la main.',
  'padm.effect.unknown': 'Effet sur l’abonnement non reconnu.',
};

export const REFUND_EN: Record<string, string> = {
  'padm.keep.default': 'By default, the paid period is removed from the subscription.',
  'padm.keep.check': 'Keep the subscription (goodwill gesture)',
  'padm.keep.reason': 'Reason for the goodwill gesture',
  'padm.keep.reason.help': 'From 3 to 300 characters. It is written to the journal.',
  'padm.keep.reason.bad': 'The reason for the goodwill gesture must be 3 to 300 characters long.',
  'padm.effect.title': 'Effect on the subscription',
  'padm.effect.droits_retires_jusqu_au': 'Rights removed: the subscription runs until {date}.',
  'padm.effect.retour_gratuit': 'Rights removed: the account goes back to the free plan, its data stays readable.',
  'padm.effect.droits_gardes': 'Subscription kept (goodwill gesture): {reason}',
  'padm.effect.sans_objet': 'No effect on the subscription.',
  'padm.effect.a_verifier': 'The subscription is on another plan than this payment: nothing was removed, to check by hand.',
  'padm.effect.unknown': 'Unrecognised effect on the subscription.',
};
