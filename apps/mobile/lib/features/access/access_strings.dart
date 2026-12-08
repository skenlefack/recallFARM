import 'package:flutter/widgets.dart';

import '../../core/i18n/strings.dart';

/// Strings of the access screens of lot P1.4 (trial, read-only, trial start, purge notice, password sign-in, channel
/// preferences, archive and transfer). Kept next to the screens, like `subscription_strings.dart`, until they are merged
/// into core/i18n. French is the source; English falls back to French, then to the core catalogue. Parity is tested in
/// test/widgets/access_strings_test.dart.
const Map<String, String> kAccessStringsFr = {
  // ME-01 — trial and read-only (D-11 points 3, 4, 6)
  'trial_banner': 'Essai gratuit jusqu\'au {last_day} inclus',
  'read_only_title': 'Lecture seule',
  'read_only_done_ok': 'Vous pouvez toujours cocher « Fait » sur un rappel.',
  'read_only_see_plans': 'Voir les formules',
  'read_only_locked_hint': 'Saisie bloquée : payez pour continuer.',
  // ME-02 — E50 trial card (texts of x-public-page, inscription-essai 0.4.0) and writes waiting for payment
  'trial_card_title': 'Essai gratuit {n} jours',
  'trial_card_price': 'Gratuit pendant {n} jours, puis {price} par mois',
  'trial_card_price_free': 'Gratuit pendant {n} jours',
  'trial_card_all_features': 'Toutes les fonctions {plan}',
  'trial_card_sms': '{n} SMS de rappel pendant l\'essai',
  'trial_card_farms_one': '1 exploitation',
  'trial_card_farms_many': '{n} exploitations',
  'trial_card_no_card': 'Sans carte, sans engagement',
  'held_title': 'Saisies en attente de paiement',
  'held_hint': 'Elles restent sur ce téléphone. Elles partiront dès que vous aurez payé ou démarré un essai.',
  'held_n_one': '1 saisie en attente',
  'held_n_many': '{n} saisies en attente',
  'held_more': 'et {n} autres',
  'held_entity_batches': 'Lot',
  'held_entity_dogs': 'Chien',
  'held_entity_animals': 'Animal',
  'held_entity_daily_logs': 'Journal du jour',
  'held_entity_health_events': 'Acte de santé',
  'held_entity_tasks': 'Tâche',
  'held_entity_sales': 'Vente',
  'held_entity_expenses': 'Dépense',
  'held_entity_stock_movements': 'Mouvement de stock',
  'held_entity_farms': 'Exploitation',
  'held_entity_action': 'Action sur un rappel ou une alerte',
  'held_entity_other': 'Saisie',
  'held_reason_essai_termine': 'Essai terminé',
  'held_reason_abonnement_termine': 'Abonnement terminé',
  'held_reason_aucun_droit': 'Aucune formule',
  // ME-03 — trial start (texts of the lot)
  'trial_start_cta': 'Démarrer mon essai gratuit',
  'trial_keep_data_cta': 'Garder mes données : essai gratuit',
  'trial_needs_network': 'Il faut du réseau pour démarrer l\'essai',
  'trial_needs_proof': 'Confirmez votre numéro ou votre adresse e-mail pour démarrer l\'essai',
  'trial_used': 'Votre essai gratuit a déjà été utilisé. Choisissez une formule.',
  'trial_unavailable_country': 'L\'essai gratuit n\'est pas proposé dans votre pays. Choisissez une formule.',
  'trial_unavailable_account': 'Votre compte est introuvable. Déconnectez-vous puis reconnectez-vous.',
  'trial_unavailable_window': 'L\'essai ne peut pas démarrer pour le moment. Réessayez plus tard ou choisissez une formule.',
  'trial_unavailable_other': 'L\'essai gratuit n\'est pas disponible pour ce compte. Choisissez une formule.',
  'trial_rate_limited': 'Trop de demandes. Réessayez dans {n} min.',
  'trial_failed': 'Le service ne répond pas. Réessayez dans un moment.',
  // ME-04 — purge notice (purge-decouverte.criteria notice.text_hint)
  'purge_title': 'Votre compte gratuit sera supprimé le {date}',
  'purge_title_nodate': 'Votre compte gratuit va être supprimé',
  'purge_body': 'Pour garder vos données, démarrez votre essai gratuit ou exportez-les.',
  'purge_export': 'Exporter mes données',
};

const Map<String, String> kAccessStringsEn = {
  'trial_banner': 'Free trial until {last_day} included',
  'read_only_title': 'Read only',
  'read_only_done_ok': 'You can still tick « Done » on a reminder.',
  'read_only_see_plans': 'See the plans',
  'read_only_locked_hint': 'Entry blocked: pay to continue.',
  'trial_card_title': 'Free trial {n} days',
  'trial_card_price': 'Free for {n} days, then {price} per month',
  'trial_card_price_free': 'Free for {n} days',
  'trial_card_all_features': 'All the {plan} features',
  'trial_card_sms': '{n} reminder SMS during the trial',
  'trial_card_farms_one': '1 farm',
  'trial_card_farms_many': '{n} farms',
  'trial_card_no_card': 'No card, no commitment',
  'held_title': 'Entries waiting for payment',
  'held_hint': 'They stay on this phone. They will be sent as soon as you pay or start a trial.',
  'held_n_one': '1 entry waiting',
  'held_n_many': '{n} entries waiting',
  'held_more': 'and {n} more',
  'held_entity_batches': 'Batch',
  'held_entity_dogs': 'Dog',
  'held_entity_animals': 'Animal',
  'held_entity_daily_logs': 'Daily log',
  'held_entity_health_events': 'Health act',
  'held_entity_tasks': 'Task',
  'held_entity_sales': 'Sale',
  'held_entity_expenses': 'Expense',
  'held_entity_stock_movements': 'Stock movement',
  'held_entity_farms': 'Farm',
  'held_entity_action': 'Action on a reminder or an alert',
  'held_entity_other': 'Entry',
  'held_reason_essai_termine': 'Trial over',
  'held_reason_abonnement_termine': 'Subscription over',
  'held_reason_aucun_droit': 'No plan',
  'trial_start_cta': 'Start my free trial',
  'trial_keep_data_cta': 'Keep my data: free trial',
  'trial_needs_network': 'You need a network to start the trial',
  'trial_needs_proof': 'Confirm your number or your e-mail address to start the trial',
  'trial_used': 'Your free trial has already been used. Choose a plan.',
  'trial_unavailable_country': 'The free trial is not offered in your country. Choose a plan.',
  'trial_unavailable_account': 'Your account cannot be found. Sign out, then sign in again.',
  'trial_unavailable_window': 'The trial cannot start right now. Try again later or choose a plan.',
  'trial_unavailable_other': 'The free trial is not available for this account. Choose a plan.',
  'trial_rate_limited': 'Too many requests. Try again in {n} min.',
  'trial_failed': 'The service is not answering. Try again in a moment.',
  'purge_title': 'Your free account will be deleted on {date}',
  'purge_title_nodate': 'Your free account is going to be deleted',
  'purge_body': 'To keep your data, start your free trial or export it.',
  'purge_export': 'Export my data',
};

extension AccessTr on BuildContext {
  /// Looks in the access catalogue first, then in the core catalogue.
  String trM(String key, [Map<String, Object?> params = const {}]) {
    final own = (lang == 'en' ? kAccessStringsEn[key] : null) ?? kAccessStringsFr[key];
    if (own == null) return tr(key, params);
    var s = own;
    params.forEach((k, v) => s = s.replaceAll('{$k}', '${v ?? ''}'));
    return s;
  }
}
