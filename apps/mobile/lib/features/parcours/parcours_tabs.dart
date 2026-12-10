// ME-PARC-02 — barre d'onglets du lot : Tâches / Réglages / Résultats (maquette M03, nav « Sections du lot »).
// Pilule sur panel2, onglet courant lime, cibles de 48 dp, icône absente mais mot toujours écrit.
import 'package:flutter/material.dart';
import 'package:go_router/go_router.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import 'parcours_widgets.dart';

enum ParcoursTab { tasks, settings, results }

extension ParcoursTabPath on ParcoursTab {
  String path(String batchId) => switch (this) {
        ParcoursTab.tasks => '/parcours/plan/$batchId',
        ParcoursTab.settings => '/parcours/settings/$batchId',
        ParcoursTab.results => '/parcours/results/$batchId',
      };

  String get labelKey => switch (this) {
        ParcoursTab.tasks => 'parcours_tab_tasks',
        ParcoursTab.settings => 'parcours_tab_settings',
        ParcoursTab.results => 'parcours_tab_results',
      };
}

class ParcoursTabs extends StatelessWidget {
  const ParcoursTabs({super.key, required this.batchId, required this.current});
  final String batchId;
  final ParcoursTab current;

  @override
  Widget build(BuildContext context) {
    return Padding(
      padding: const EdgeInsets.fromLTRB(kParcoursGutter, 4, kParcoursGutter, 8),
      child: Semantics(
        container: true,
        label: context.tr('parcours_tabs_label'),
        child: Container(
          padding: const EdgeInsets.all(4),
          decoration: BoxDecoration(
            color: RfColors.panel2,
            borderRadius: BorderRadius.circular(RfRadii.pill),
            border: Border.all(color: RfColors.line),
          ),
          child: Row(children: [
            for (final t in ParcoursTab.values)
              Expanded(
                child: _Tab(
                  label: context.tr(t.labelKey),
                  selected: t == current,
                  onTap: t == current ? null : () => context.pushReplacement(t.path(batchId)),
                ),
              ),
          ]),
        ),
      ),
    );
  }
}

class _Tab extends StatelessWidget {
  const _Tab({required this.label, required this.selected, required this.onTap});
  final String label;
  final bool selected;
  final VoidCallback? onTap;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      selected: selected,
      label: label,
      excludeSemantics: true,
      child: Material(
        color: selected ? RfColors.lime : Colors.transparent,
        borderRadius: BorderRadius.circular(RfRadii.pill),
        child: InkWell(
          borderRadius: BorderRadius.circular(RfRadii.pill),
          onTap: onTap,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
            child: Center(
              child: Padding(
                padding: const EdgeInsets.symmetric(horizontal: 4, vertical: 6),
                child: Row(mainAxisSize: MainAxisSize.min, mainAxisAlignment: MainAxisAlignment.center, children: [
                  // l'onglet courant se repère aussi sans la couleur : coche + gras
                  if (selected) const Padding(padding: EdgeInsets.only(right: 4), child: Icon(Icons.check, size: 16, color: RfColors.ink)),
                  Flexible(
                    child: Text(
                      label,
                      textAlign: TextAlign.center,
                      style: RfType.body(
                        size: 14,
                        weight: selected ? FontWeight.w600 : FontWeight.w500,
                        color: selected ? RfColors.ink : RfColors.text,
                      ),
                    ),
                  ),
                ]),
              ),
            ),
          ),
        ),
      ),
    );
  }
}
