// ME-PARC-02 — éléments communs des écrans de réglages, de situation de départ et de résultats : formats de
// quantités (devise du pack, jamais « FCFA »), lecture des saisies, pas à pas « − / + », messages de refus du moteur.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/format.dart';
import 'parcours_widgets.dart';

/// Écran qui affiche le refus du moteur : un texte par raison et par écran (même convention que ME-PARC-01).
enum AdjustScreen { settings, personal }

/// Raisons de refus (ENGINES.md §9.4) qui ont un texte propre sur chaque écran ; autre raison : texte « other ».
const Map<AdjustScreen, Set<String>> kAdjustRefusalCodes = {
  AdjustScreen.settings: {
    'hors_bornes', 'verrouille_structure', 'fige', 'non_ajustable', 'jalon', 'revert_invalide', 'type', 'devise', 'inconnu'
  },
  AdjustScreen.personal: {'hors_bornes', 'non_ajustable', 'doublon', 'limite', 'type', 'inconnu'},
};

String adjustRefusalMessage(BuildContext context, String? reason, AdjustScreen screen) {
  if (reason == 'indisponible') return context.tr('parcours_refused_indisponible');
  if (reason != null && kAdjustRefusalCodes[screen]!.contains(reason)) return context.tr('parcours_adjust_refused_$reason');
  return context.tr('parcours_adjust_refused_${screen.name}_other');
}

/// Nombre (ou montant en unité mineure) sans unité : « 9 000 », « 4,25 ».
String qtyNumber(num v, String lang, {int minorUnit = 0, bool money = false, int maxDigits = 2}) {
  if (money) {
    final major = minorUnit == 0 ? v : v / _pow10(minorUnit);
    return minorUnit == 0 ? Fmt.integer(major, lang) : Fmt.dec(major, lang, digits: minorUnit);
  }
  return Fmt.number(v, lang, maxDigits: maxDigits);
}

/// « 9 000 XAF » ou « 42 jours » : la devise vient du pack.
String qtyText(num v, String lang, {String unit = '', String? currency, int minorUnit = 0, int maxDigits = 2}) {
  if (currency != null) return parcoursMoney(v.round(), currency, minorUnit, lang);
  final s = Fmt.number(v, lang, maxDigits: maxDigits);
  return unit.isEmpty ? s : '$s $unit';
}

num _pow10(int n) {
  var r = 1;
  for (var i = 0; i < n; i++) {
    r *= 10;
  }
  return r;
}

/// Lit une saisie (virgule ou point, espaces ignorés). Un montant est lu en chaîne, sans flottant : « 4,25 » avec 2
/// décimales -> 425 ; plus de décimales que la devise n'en porte -> nul (la saisie est refusée, jamais arrondie).
/// Un nombre ordinaire sans partie décimale revient en entier.
num? parseQuantity(String text, {bool money = false, int minorUnit = 0}) {
  final t = text.replaceAll(RegExp(r'[\s  ]'), '').replaceAll(',', '.');
  if (t.isEmpty) return null;
  if (money) {
    final m = RegExp(r'^(\d{1,12})(?:\.(\d+))?$').firstMatch(t);
    if (m == null) return null;
    final frac = m.group(2) ?? '';
    if (frac.length > minorUnit) {
      if (frac.substring(minorUnit).replaceAll('0', '').isNotEmpty) return null;
    }
    final digits = frac.length >= minorUnit ? frac.substring(0, minorUnit) : frac.padRight(minorUnit, '0');
    return int.tryParse('${m.group(1)}$digits');
  }
  final m = RegExp(r'^-?\d{1,12}(?:\.\d{1,6})?$').firstMatch(t);
  if (m == null) return null;
  final d = double.parse(t);
  return d == d.roundToDouble() ? d.round() : d;
}

/// Bouton « − » ou « + » de 48 x 48 dp, rayon 14 (maquette M08).
class StepButton extends StatelessWidget {
  const StepButton({super.key, required this.plus, required this.label, required this.onPressed});
  final bool plus;
  final String label;
  final VoidCallback? onPressed;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      enabled: onPressed != null,
      label: label,
      excludeSemantics: true,
      child: SizedBox(
        width: RfSpace.minTouch,
        height: RfSpace.minTouch,
        child: OutlinedButton(
          onPressed: onPressed,
          style: OutlinedButton.styleFrom(
            padding: EdgeInsets.zero,
            minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch),
            foregroundColor: RfColors.text,
            side: const BorderSide(color: RfColors.border),
            shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(RfRadii.field)),
          ),
          child: Text(plus ? '+' : '−', style: RfType.body(size: 22, color: RfColors.text)),
        ),
      ),
    );
  }
}

/// Champ numérique central du pas à pas : valeur modifiable au clavier + unité, bordure d'erreur avec icône à côté.
class QuantityField extends StatelessWidget {
  const QuantityField({
    super.key,
    required this.controller,
    required this.focusNode,
    required this.unit,
    required this.label,
    this.error = false,
    this.decimal = false,
    this.onSubmitted,
    this.onChanged,
    this.enabled = true,
  });

  final TextEditingController controller;
  final FocusNode focusNode;
  final String unit;
  final String label;
  final bool error;
  final bool decimal;
  final ValueChanged<String>? onSubmitted;
  final ValueChanged<String>? onChanged;
  final bool enabled;

  @override
  Widget build(BuildContext context) {
    return Container(
      constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
      padding: const EdgeInsets.symmetric(horizontal: 8),
      decoration: BoxDecoration(
        color: RfColors.panel,
        borderRadius: BorderRadius.circular(RfRadii.field),
        border: Border.all(color: error ? RfColors.errorText : RfColors.border, width: error ? 2 : 1),
      ),
      child: Row(mainAxisAlignment: MainAxisAlignment.center, children: [
        Flexible(
          child: IntrinsicWidth(
            child: TextField(
              controller: controller,
              focusNode: focusNode,
              enabled: enabled,
              textAlign: TextAlign.center,
              keyboardType: TextInputType.numberWithOptions(decimal: decimal),
              inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.,\s  ]'))],
              textInputAction: TextInputAction.done,
              onSubmitted: onSubmitted,
              onChanged: onChanged,
              style: RfType.body(size: 17, weight: FontWeight.w600, color: RfColors.text),
              decoration: const InputDecoration(
                isDense: true,
                border: InputBorder.none,
                enabledBorder: InputBorder.none,
                focusedBorder: InputBorder.none,
                filled: false,
                contentPadding: EdgeInsets.symmetric(vertical: 12),
              ),
            ),
          ),
        ),
        if (unit.isNotEmpty) ...[
          const SizedBox(width: 6),
          Flexible(child: Text(unit, style: RfType.body(size: 13, color: RfColors.textMuted))),
        ],
      ]),
    );
  }
}

/// Ligne d'erreur : icône + texte (jamais la couleur seule), annoncée par le lecteur d'écran.
class ErrorLine extends StatelessWidget {
  const ErrorLine(this.message, {super.key});
  final String message;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      liveRegion: true,
      container: true,
      child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        const Padding(padding: EdgeInsets.only(top: 1), child: Icon(Icons.error_outline, size: 18, color: RfColors.errorText)),
        const SizedBox(width: 6),
        Expanded(child: Text(message, style: RfType.body(size: 13, color: RfColors.errorText, height: 1.35))),
      ]),
    );
  }
}

/// « Ajusté par vous » : contour cyan, crayon (maquette M08).
class AdjustedTag extends StatelessWidget {
  const AdjustedTag({super.key});

  @override
  Widget build(BuildContext context) {
    final label = context.tr('parcours_set_adjusted');
    return Semantics(
      container: true,
      label: label,
      child: ExcludeSemantics(
        child: Container(
          padding: const EdgeInsets.fromLTRB(7, 2, 9, 2),
          decoration: BoxDecoration(
            borderRadius: BorderRadius.circular(RfRadii.pill),
            border: Border.all(color: RfColors.cyanText),
          ),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            const Icon(Icons.edit_outlined, size: 14, color: RfColors.cyanText),
            const SizedBox(width: 4),
            Flexible(child: Text(label, style: RfType.body(size: 12, color: RfColors.cyanText))),
          ]),
        ),
      ),
    );
  }
}

/// Texte secondaire d'un réglage (12 dp, textMuted).
Text hintText(String s) => Text(s, style: RfType.body(size: 12, color: RfColors.textMuted, height: 1.4));

/// Séparateur de ligne de réglage (lineSoft).
BoxDecoration settingRowDecoration() => const BoxDecoration(border: Border(bottom: BorderSide(color: RfColors.lineSoft)));
