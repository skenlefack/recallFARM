// ME-PARC-01 — éléments communs : pastille de statut (icône + mot + couleur), étiquettes, bandeau hors ligne, ligne
// de tâche, légende (M00).
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:intl/intl.dart';


import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import 'parcours_models.dart';
import 'parcours_repository.dart';

/// Marge latérale mobile des écrans parcours : 16 dp (D-17 P-13 ; deux boutons côte à côte à 1,3x).
const double kParcoursGutter = 16;

final Map<String, DateFormat> _formats = {};

DateFormat _fmt(String kind, String lang) => _formats.putIfAbsent('$kind/$lang', () {
      final l = lang == 'en' ? 'en' : 'fr';
      return kind == 'full' ? DateFormat.MMMEd(l) : DateFormat.MMMd(l);
    });

/// Date métier lisible, sans code : « lun. 14 déc. ».
String parcoursDay(String ymd, String lang) {
  final d = parseDateLoose(ymd);
  if (d == null) return ymd;
  return _fmt('full', lang).format(DateTime(d.year, d.month, d.day));
}

/// « 14 déc. »
String parcoursDayShort(String ymd, String lang) {
  final d = parseDateLoose(ymd);
  if (d == null) return ymd;
  return _fmt('short', lang).format(DateTime(d.year, d.month, d.day));
}

/// Écran qui affiche le refus : un texte par raison et par écran.
enum RefusalScreen { start, complete, postpone, cancel, choose, plan }

/// Codes de refus connus par écran (ENGINES.md §9.4 / §9.6 et contrat). Autre code : texte « other » de l'écran.
const Map<RefusalScreen, Set<String>> kRefusalCodes = {
  RefusalScreen.start: {'hors_bornes', 'limite', 'avant_demarrage', 'verrouille_structure', 'date_invalide'},
  RefusalScreen.complete: {'date_future', 'antidate', 'avant_demarrage', 'statut_inactif', 'fige', 'date_invalide'},
  RefusalScreen.postpone: {'report_hors_bornes', 'critique', 'statut_inactif', 'motif_requis', 'date_invalide'},
  RefusalScreen.cancel: {'critique', 'statut_inactif', 'motif_requis'},
  RefusalScreen.choose: {},
  RefusalScreen.plan: {},
};

String refusalMessage(BuildContext context, Object error, RefusalScreen screen) {
  if (error is ParcoursRefused) {
    if (error.code == 'indisponible') return context.tr('parcours_refused_indisponible');
    if (kRefusalCodes[screen]!.contains(error.code)) return context.tr('parcours_refused_${screen.name}_${error.code}');
  }
  return context.tr('parcours_refused_${screen.name}_other');
}

class _StatusStyle {
  const _StatusStyle(this.icon, this.bg, this.fg, {this.border, this.dashed = false});
  final IconData icon;
  final Color? bg;
  final Color fg;
  final Color? border;
  final bool dashed;
}

_StatusStyle _style(TaskStatusKind k) {
  switch (k) {
    case TaskStatusKind.aVenir:
      return const _StatusStyle(Icons.radio_button_unchecked, null, RfColors.textMuted, border: RfColors.border);
    case TaskStatusKind.aFaire:
      return const _StatusStyle(Icons.schedule, RfColors.lime, RfColors.ink);
    case TaskStatusKind.enRetard:
      return const _StatusStyle(Icons.warning_amber_rounded, RfColors.coral, RfColors.ink);
    case TaskStatusKind.reportee:
      return const _StatusStyle(Icons.arrow_forward, RfColors.amber, RfColors.ink);
    case TaskStatusKind.faiteATemps:
      return const _StatusStyle(Icons.check, RfColors.cyan, RfColors.ink);
    case TaskStatusKind.faiteEnRetard:
      return const _StatusStyle(Icons.check, null, RfColors.cyanText, border: RfColors.cyan);
    case TaskStatusKind.pasFaite:
      return const _StatusStyle(Icons.close, null, RfColors.errorText, border: RfColors.coral);
    case TaskStatusKind.annulee:
      return const _StatusStyle(Icons.do_not_disturb_alt, null, RfColors.textMuted, border: RfColors.border, dashed: true);
    case TaskStatusKind.sansObjet:
      return const _StatusStyle(Icons.remove, null, RfColors.textMuted, border: RfColors.border, dashed: true);
  }
}

String statusLabel(BuildContext context, TaskStatusKind k, {String? reportedTo}) {
  switch (k) {
    case TaskStatusKind.aVenir:
      return context.tr('parcours_status_a_venir');
    case TaskStatusKind.aFaire:
      return context.tr('parcours_status_a_faire');
    case TaskStatusKind.enRetard:
      return context.tr('parcours_status_en_retard');
    case TaskStatusKind.reportee:
      return reportedTo == null
          ? context.tr('parcours_status_reportee')
          : context.tr('parcours_status_reportee_au', {'date': parcoursDayShort(reportedTo, context.lang)});
    case TaskStatusKind.faiteATemps:
      return context.tr('parcours_status_faite_a_temps');
    case TaskStatusKind.faiteEnRetard:
      return context.tr('parcours_status_faite_en_retard');
    case TaskStatusKind.pasFaite:
      return context.tr('parcours_status_pas_faite');
    case TaskStatusKind.annulee:
      return context.tr('parcours_status_annulee');
    case TaskStatusKind.sansObjet:
      return context.tr('parcours_status_sans_objet');
  }
}

/// Pastille de statut : toujours une icône ET un mot (jamais la couleur seule).
class StatusChip extends StatelessWidget {
  const StatusChip(this.kind, {super.key, this.reportedTo});
  final TaskStatusKind kind;
  final String? reportedTo;

  @override
  Widget build(BuildContext context) {
    final s = _style(kind);
    final chip = Container(
      padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
      decoration: BoxDecoration(
        color: s.bg,
        borderRadius: BorderRadius.circular(RfRadii.pill),
        border: s.border != null && !s.dashed ? Border.all(color: s.border!) : null,
      ),
      child: Row(
        mainAxisSize: MainAxisSize.min,
        children: [
          Icon(s.icon, size: 16, color: s.fg),
          const SizedBox(width: 5),
          Flexible(
            child: Text(statusLabel(context, kind, reportedTo: reportedTo),
                style: RfType.body(size: 12, weight: FontWeight.w600, color: s.fg)),
          ),
        ],
      ),
    );
    final wrapped = s.dashed
        ? CustomPaint(painter: DashedBorderPainter(color: s.border!, radius: RfRadii.pill), child: chip)
        : chip;
    return Semantics(container: true, label: statusLabel(context, kind, reportedTo: reportedTo), child: ExcludeSemantics(child: wrapped));
  }
}

/// « Indispensable » (bouclier) ou « Ajustée par vous » (crayon).
class TagChip extends StatelessWidget {
  const TagChip.critical({super.key}) : critical = true;
  const TagChip.adjusted({super.key}) : critical = false;
  final bool critical;

  @override
  Widget build(BuildContext context) {
    final label = context.tr(critical ? 'parcours_tag_critical' : 'parcours_tag_adjusted');
    final fg = critical ? RfColors.ink : RfColors.textSoft;
    return Semantics(
      container: true,
      label: label,
      child: ExcludeSemantics(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
          decoration: BoxDecoration(
            color: critical ? RfColors.amberStrong : null,
            borderRadius: BorderRadius.circular(RfRadii.pill),
            border: critical ? null : Border.all(color: RfColors.border),
          ),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(critical ? Icons.shield_outlined : Icons.edit_outlined, size: 14, color: fg),
            const SizedBox(width: 5),
            Flexible(child: Text(label, style: RfType.body(size: 12, weight: FontWeight.w600, color: fg))),
          ]),
        ),
      ),
    );
  }
}

/// « Pas de réseau » : bandeau en tête, lecture seule, jamais bloquant.
class OfflineStrip extends ConsumerWidget {
  const OfflineStrip({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    if (!ref.watch(parcoursOfflineProvider)) return const SizedBox.shrink();
    return Semantics(
      liveRegion: true,
      container: true,
      child: Container(
        margin: const EdgeInsets.only(bottom: 12),
        padding: const EdgeInsets.symmetric(horizontal: 12, vertical: 10),
        decoration: BoxDecoration(
          color: RfColors.panel2,
          borderRadius: BorderRadius.circular(RfRadii.input),
          border: Border.all(color: RfColors.border),
        ),
        child: Row(children: [
          const Icon(Icons.cloud_off, size: 18, color: RfColors.cyanText),
          const SizedBox(width: 10),
          Expanded(child: Text(context.tr('parcours_offline'), style: RfType.body(size: 13, color: RfColors.cyanText))),
        ]),
      ),
    );
  }
}

/// Ligne de tâche : ≥ 48 dp, titre, détail, statut en icône + mot, étiquettes. `onTap` seulement si le dépôt dit que
/// la tâche est ouvrable (`PlanTask.isActionable`) ; `onMore` ouvre la feuille de report depuis le plan.
class TaskRow extends StatelessWidget {
  const TaskRow({super.key, required this.task, required this.today, this.onTap, this.onMore});
  final PlanTask task;
  final String today;
  final VoidCallback? onTap;
  final VoidCallback? onMore;

  String _detail(BuildContext context) {
    final lang = context.lang;
    final parts = <String>[];
    switch (task.status) {
      case TaskStatusKind.enRetard:
        parts.addAll([
          context.tr('parcours_planned_on', {'date': parcoursDayShort(task.dueDate, lang)}),
          context.tr('parcours_still_possible'),
        ]);
      case TaskStatusKind.aFaire:
        parts.addAll([
          context.tr('parcours_until', {'date': parcoursDayShort(task.windowEnd, lang)}),
          if (task.hint != null) task.hint!,
        ]);
      case TaskStatusKind.aVenir:
        final n = Dates.daysBetween(today, task.dueDate);
        parts.addAll([
          parcoursDay(task.dueDate, lang),
          if (n == 1) context.tr('parcours_in_one_day') else if (n > 1) context.tr('parcours_in_days', {'n': n}),
        ]);
      case TaskStatusKind.reportee:
        parts.addAll([
          if (task.reportedTo != null) parcoursDay(task.reportedTo!, lang),
          if (task.reason != null) context.tr('parcours_reason', {'reason': task.reason!}),
        ]);
      case TaskStatusKind.faiteATemps:
      case TaskStatusKind.faiteEnRetard:
        parts.add(task.doneNote ?? parcoursDay(task.dueDate, lang));
        final e = task.ecartDays;
        if (e != null && e != 0) {
          parts.add(context.tr(e > 0 ? 'parcours_gap_after' : 'parcours_gap_before', {'n': e.abs()}));
        }
      case TaskStatusKind.pasFaite:
      case TaskStatusKind.annulee:
      case TaskStatusKind.sansObjet:
        parts.addAll([
          parcoursDay(task.dueDate, lang),
          if (task.reason != null) context.tr('parcours_reason', {'reason': task.reason!}),
        ]);
    }
    // Une tâche reportée qui est redevenue « À faire » garde la mention de son report.
    if (task.postponed && task.status != TaskStatusKind.reportee && task.reportedTo != null) {
      parts.add(context.tr('parcours_postponed_to', {'date': parcoursDayShort(task.reportedTo!, lang)}));
    }
    return parts.join(' · ');
  }

  @override
  Widget build(BuildContext context) {
    final detail = _detail(context);
    final status = statusLabel(context, task.status, reportedTo: task.reportedTo);
    final main = Semantics(
      button: onTap != null,
      label: [
        task.title,
        status,
        if (task.critical) context.tr('parcours_tag_critical'),
        if (task.adjusted) context.tr('parcours_tag_adjusted'),
        detail,
      ].join(', '),
      excludeSemantics: true,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(RfRadii.input),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 10, horizontal: 2),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Text(task.title, style: RfType.body(size: 15, weight: FontWeight.w600, color: RfColors.text)),
                if (detail.isNotEmpty) ...[
                  const SizedBox(height: 2),
                  Text(detail, style: RfType.body(size: 12, color: RfColors.textMuted)),
                ],
                const SizedBox(height: 8),
                Wrap(spacing: 6, runSpacing: 6, children: [
                  StatusChip(task.status, reportedTo: task.reportedTo),
                  if (task.critical) const TagChip.critical(),
                  if (task.adjusted) const TagChip.adjusted(),
                ]),
              ],
            ),
          ),
        ),
      ),
    );
    if (onMore == null) return main;
    return Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Expanded(child: main),
      IconButton(
        tooltip: context.tr(task.canCancel && !task.critical ? 'parcours_task_options' : 'parcours_sheet_postpone'),
        onPressed: onMore,
        icon: const Icon(Icons.more_vert, color: RfColors.chevron),
      ),
    ]);
  }
}

/// Séparateur de ligne.
class RowDivider extends StatelessWidget {
  const RowDivider({super.key});
  @override
  Widget build(BuildContext context) => const Divider(height: 1, thickness: 1, color: RfColors.lineSoft);
}

/// M00 — légende des statuts. Servie depuis l'aide du plan.
class StatusLegendScreen extends StatelessWidget {
  const StatusLegendScreen({super.key});

  @override
  Widget build(BuildContext context) {
    const kinds = TaskStatusKind.values;
    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          ScreenHeader(title: context.tr('parcours_legend_title'), subtitle: context.tr('parcours_legend_sub')),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(kParcoursGutter, 8, kParcoursGutter, 24),
              children: [
                for (final k in kinds)
                  Padding(
                    padding: const EdgeInsets.symmetric(vertical: 8),
                    child: Align(alignment: Alignment.centerLeft, child: StatusChip(k)),
                  ),
                const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Align(alignment: Alignment.centerLeft, child: TagChip.critical())),
                const Padding(padding: EdgeInsets.symmetric(vertical: 8), child: Align(alignment: Alignment.centerLeft, child: TagChip.adjusted())),
              ],
            ),
          ),
        ]),
      ),
    );
  }
}

/// Montant « ≈ 259 XAF » : code devise du pack, jamais « FCFA » en dur.
String parcoursMoney(int minor, String currency, int minorUnit, String lang) =>
    Fmt.money(minor, currency, lang, minorUnit: minorUnit);
