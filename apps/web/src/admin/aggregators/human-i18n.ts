/** Textes humains a la place des codes techniques (revue UX M3) : moyens, etapes de test, statuts, auteurs, noms de rappel. Fusionnes dans ROUTING_FR et ROUTING_EN. */
export const HUMAN_FR: Record<string, string> = {
  // moyen dont aucun pack a portee ne donne le libelle (les libelles viennent des packs, jamais du code)
  'method.unknown': 'Moyen « {code} »',
  // etapes d'un test
  'agg.step.human.probe.ok': 'Connexion réussie',
  'agg.step.human.probe.ko': 'Connexion échouée',
  'agg.step.human.balance.ok': 'Solde lu',
  'agg.step.human.balance.ko': 'Lecture du solde échouée',
  'agg.step.human.pre.ok': 'Vérifications faites',
  'agg.step.human.pre.ko': 'Vérifications échouées',
  'agg.step.human.initiate.ok': 'Paiement lancé',
  'agg.step.human.initiate.ko': 'Paiement refusé',
  'agg.step.human.other.ok': 'Étape « {name} » réussie',
  'agg.step.human.other.ko': 'Étape « {name} » échouée',
  'agg.step.human.ms': '{n} ms',
  // statuts d'un remboursement
  'padm.refund.status.en_attente': 'en attente',
  'padm.refund.status.en_cours': 'en cours',
  'padm.refund.status.a_verifier': 'à vérifier',
  'padm.refund.status.inconnu': 'issue inconnue',
  'padm.refund.status.rembourse': 'remboursé',
  'padm.refund.status.echoue': 'échoué',
  // auteurs de journal : le nom si l'API le donne, sinon « un administrateur » et un identifiant court
  'agg.actor.admin': 'un administrateur ({id})',
  'agg.actor.named': '{name}',
  // noms techniques, en texte secondaire a cote du libelle humain
  'agg.callback.name.payment': 'Paiement',
  'agg.callback.name.refund': 'Remboursement',
  'padm.detail.techref': 'Référence technique',
};

export const HUMAN_EN: Record<string, string> = {
  'method.unknown': 'Method “{code}”',
  'agg.step.human.probe.ok': 'Connection succeeded',
  'agg.step.human.probe.ko': 'Connection failed',
  'agg.step.human.balance.ok': 'Balance read',
  'agg.step.human.balance.ko': 'Balance reading failed',
  'agg.step.human.pre.ok': 'Checks done',
  'agg.step.human.pre.ko': 'Checks failed',
  'agg.step.human.initiate.ok': 'Payment started',
  'agg.step.human.initiate.ko': 'Payment refused',
  'agg.step.human.other.ok': 'Step “{name}” succeeded',
  'agg.step.human.other.ko': 'Step “{name}” failed',
  'agg.step.human.ms': '{n} ms',
  'padm.refund.status.en_attente': 'pending',
  'padm.refund.status.en_cours': 'in progress',
  'padm.refund.status.a_verifier': 'to check',
  'padm.refund.status.inconnu': 'outcome unknown',
  'padm.refund.status.rembourse': 'refunded',
  'padm.refund.status.echoue': 'failed',
  'agg.actor.admin': 'an administrator ({id})',
  'agg.actor.named': '{name}',
  'agg.callback.name.payment': 'Payment',
  'agg.callback.name.refund': 'Refund',
  'padm.detail.techref': 'Technical reference',
};
