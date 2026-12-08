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
};

const Map<String, String> kAccessStringsEn = {
  'trial_banner': 'Free trial until {last_day} included',
  'read_only_title': 'Read only',
  'read_only_done_ok': 'You can still tick « Done » on a reminder.',
  'read_only_see_plans': 'See the plans',
  'read_only_locked_hint': 'Entry blocked: pay to continue.',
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
