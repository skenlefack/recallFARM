import 'package:flutter/widgets.dart';

import '../../core/i18n/strings.dart';

/// Strings of the per-organisation consents (EF-CON-02, RG-CON-01). Kept next to the screens until they are merged
/// into core/i18n (same pattern as `subscription_strings.dart`). French is the source; English falls back to French,
/// then to the core catalogue.
const Map<String, String> kConsentStringsFr = {
  'consent_org_partage_organisation': 'Partager avec {org}',
  'consent_org_partage_organisation_desc':
      'Cette structure voit mon élevage, mes lots et mes rappels. Je peux retirer mon accord à tout moment : le retrait est pris en compte dès que le téléphone se synchronise.',
  'consent_org_partage_veterinaire': 'Partager avec les vétérinaires de {org}',
  'consent_org_partage_veterinaire_desc':
      'Ils voient mes actes de santé et mes rappels. Je peux retirer mon accord à tout moment : le retrait est pris en compte dès que le téléphone se synchronise.',
  'consent_org_unnamed': 'ma structure',
  'consent_pending': "En attente d'envoi",
  'consent_former_partage_organisation': 'Partager avec une ancienne organisation',
  'consent_former_partage_veterinaire': "Partager avec les vétérinaires d'une ancienne organisation",
  'err_consent_required':
      "Autorisez d'abord le partage avec cette structure dans Mes données (Consentements), puis recommencez le rattachement.",
};

const Map<String, String> kConsentStringsEn = {
  'consent_org_partage_organisation': 'Share with {org}',
  'consent_org_partage_organisation_desc':
      'This organisation sees my farm, my batches and my reminders. I can withdraw at any time: it counts as soon as the phone syncs.',
  'consent_org_partage_veterinaire': 'Share with the vets of {org}',
  'consent_org_partage_veterinaire_desc':
      'They see my health acts and my reminders. I can withdraw at any time: it counts as soon as the phone syncs.',
  'consent_org_unnamed': 'my organisation',
  'consent_pending': 'Waiting to be sent',
  'consent_former_partage_organisation': 'Share with a former organisation',
  'consent_former_partage_veterinaire': 'Share with the vets of a former organisation',
  'err_consent_required':
      'First allow sharing with this organisation in My data (Consents), then attach the farm again.',
};

extension ConsentTr on BuildContext {
  /// Looks in the consent catalogue first, then in the core catalogue.
  String trCo(String key, [Map<String, Object?> params = const {}]) {
    final own = (lang == 'en' ? kConsentStringsEn[key] : null) ?? kConsentStringsFr[key];
    if (own == null) return tr(key, params);
    var s = own;
    params.forEach((k, v) => s = s.replaceAll('{$k}', '${v ?? ''}'));
    return s;
  }
}
