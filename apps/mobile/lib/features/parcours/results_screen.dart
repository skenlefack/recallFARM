// M10 — résultats : « avant / maintenant » (situation de départ), « réel / objectif » (provisoire tant que la bande
// est en cours) et rapport d'exécution par statut (icône + mot + nombre, jamais la couleur seule). Montants en
// Money avec la devise du pack. Sans situation de départ : seulement « réel / objectif » et une invitation.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import 'parcours_adjust_models.dart';
import 'parcours_adjust_repository.dart';
import 'parcours_adjust_widgets.dart';
import 'parcours_models.dart';
import 'parcours_tabs.dart';
import 'parcours_widgets.dart';

class ResultsScreen extends ConsumerWidget {
  const ResultsScreen({super.key, required this.batchId});
  final String batchId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final impact = ref.watch(parcoursImpactProvider(batchId));
    final v = impact.valueOrNull;
    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          ScreenHeader(
            title: v == null || v.batchTitle.isEmpty ? context.tr('parcours_res_title') : v.batchTitle,
            subtitle: v == null || v.subtitle.isEmpty ? null : v.subtitle,
          ),
          ParcoursTabs(batchId: batchId, current: ParcoursTab.results),
          Expanded(
            child: impact.when(
              data: (i) => _Body(batchId: batchId, view: i),
              loading: () => const Padding(padding: EdgeInsets.all(kParcoursGutter), child: SkeletonList(rows: 5)),
              error: (e, _) => Padding(
                padding: const EdgeInsets.all(kParcoursGutter),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const OfflineStrip(),
                  Text(context.tr('parcours_res_error'), style: RfType.body(size: 14, color: RfColors.errorText)),
                  const SizedBox(height: 12),
                  PillButton(label: context.tr('retry'), onPressed: () => ref.invalidate(parcoursImpactProvider(batchId))),
                ]),
              ),
            ),
          ),
        ]),
      ),
    );
  }
}

class _Body extends StatelessWidget {
  const _Body({required this.batchId, required this.view});
  final String batchId;
  final ImpactView view;

  @override
  Widget build(BuildContext context) {
    final v = view;
    return ListView(
      padding: const EdgeInsets.fromLTRB(kParcoursGutter, 4, kParcoursGutter, 24),
      children: [
        const OfflineStrip(),
        if (!v.hasBaseline) ...[_Invite(batchId: batchId), const SizedBox(height: RfSpace.gap)] else ..._since(context, v),
        if (v.batchVsTarget.isNotEmpty) ..._vsTarget(context, v),
        ..._execution(context, v.execution),
      ],
    );
  }

  List<Widget> _since(BuildContext context, ImpactView v) {
    return [
      _title(context.tr('parcours_res_since')),
      const SizedBox(height: 2),
      if (v.cyclesClosed == 0)
        Text(context.tr('parcours_res_no_cycle'), style: RfType.body(size: 13, color: RfColors.textMuted, height: 1.4))
      else ...[
        Text(
          context.tr(v.cyclesClosed == 1 ? 'parcours_res_since_one' : 'parcours_res_since_n', {'n': v.cyclesClosed}),
          style: RfType.body(size: 13, color: RfColors.textMuted),
        ),
        for (final r in v.sinceStart) Padding(padding: const EdgeInsets.only(top: 10), child: _BeforeNowCard(row: r)),
      ],
      const SizedBox(height: RfSpace.gap),
    ];
  }

  List<Widget> _vsTarget(BuildContext context, ImpactView v) {
    return [
      _title(context.tr('parcours_res_vs')),
      if (v.provisionalDay != null) ...[
        const SizedBox(height: 4),
        Row(children: [
          const Icon(Icons.hourglass_empty, size: 16, color: RfColors.amber),
          const SizedBox(width: 6),
          Expanded(
              child: Text(context.tr('parcours_res_provisional', {'n': v.provisionalDay}),
                  style: RfType.body(size: 13, color: RfColors.amberStrong))),
        ]),
      ],
      for (final r in v.batchVsTarget) Padding(padding: const EdgeInsets.only(top: 10), child: _TargetCard(row: r)),
      const SizedBox(height: 8),
      hintText(context.tr('parcours_res_marker')),
      const SizedBox(height: RfSpace.gap),
    ];
  }

  List<Widget> _execution(BuildContext context, ExecutionSummary e) {
    final lang = context.lang;
    const order = [
      TaskStatusKind.aVenir,
      TaskStatusKind.aFaire,
      TaskStatusKind.enRetard,
      TaskStatusKind.faiteATemps,
      TaskStatusKind.faiteEnRetard,
      TaskStatusKind.pasFaite,
      TaskStatusKind.annulee,
      TaskStatusKind.reportee,
      TaskStatusKind.sansObjet,
    ];
    final total = e.total;
    final maxCount = e.byStatus.values.fold<int>(0, (a, b) => a > b ? a : b);
    final onTime = e.onTimeBp == null ? '—' : Fmt.pct(e.onTimeBp! / 100, lang, digits: 0);
    final late = e.lateMeanTenths == null
        ? '—'
        : context.tr('parcours_res_days_short', {'n': Fmt.number(e.lateMeanTenths! / 10, lang, maxDigits: 1)});
    return [
      _title(context.tr('parcours_res_tasks')),
      const SizedBox(height: 8),
      Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Expanded(child: _Stat(label: context.tr('parcours_res_on_time'), value: onTime)),
        const SizedBox(width: 10),
        Expanded(child: _Stat(label: context.tr('parcours_res_late_mean'), value: late)),
      ]),
      const SizedBox(height: 8),
      if (total == 0)
        Padding(
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Text(context.tr('parcours_res_no_tasks'), style: RfType.body(size: 13, color: RfColors.textMuted)),
        ),
      for (final k in order)
        if (total > 0 && (k != TaskStatusKind.enRetard || (e.byStatus[k] ?? 0) > 0))
          _StatusBarRow(
            kind: k,
            count: e.byStatus[k] ?? 0,
            max: maxCount,
            note: k == TaskStatusKind.pasFaite && e.criticalMissed.isNotEmpty
                ? context.tr(e.criticalMissed.length == 1 ? 'parcours_res_of_critical_one' : 'parcours_res_of_critical_n',
                    {'n': e.criticalMissed.length})
                : null,
          ),
      if (e.adjusted > 0) ...[
        const SizedBox(height: 8),
        Row(children: [
          const Icon(Icons.edit_outlined, size: 16, color: RfColors.cyanText),
          const SizedBox(width: 6),
          Expanded(child: hintText(context.tr(e.adjusted == 1 ? 'parcours_res_adjusted_one' : 'parcours_res_adjusted_n', {'n': e.adjusted}))),
        ]),
      ],
      if (e.criticalMissed.isNotEmpty) ...[
        const SizedBox(height: 12),
        _CriticalAlert(titles: e.criticalMissed),
      ],
    ];
  }

  Widget _title(String s) => Semantics(header: true, child: Text(s, style: RfType.title(size: 17, color: RfColors.text)));
}

class _Invite extends StatelessWidget {
  const _Invite({required this.batchId});
  final String batchId;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      label: '${context.tr('parcours_res_invite_title')}. ${context.tr('parcours_res_invite_body')}',
      excludeSemantics: true,
      child: Panel(
        dashed: true,
        color: RfColors.panel2,
        borderColor: RfColors.cyan,
        padding: const EdgeInsets.all(14),
        onTap: () => context.push('/parcours/baseline/$batchId'),
        child: Row(children: [
          const Icon(Icons.history, size: 24, color: RfColors.cyan),
          const SizedBox(width: 12),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(context.tr('parcours_res_invite_title'), style: RfType.body(size: 15, weight: FontWeight.w600, color: RfColors.text)),
              const SizedBox(height: 2),
              Text(context.tr('parcours_res_invite_body'), style: RfType.body(size: 13, color: RfColors.textMuted, height: 1.4)),
            ]),
          ),
          const Icon(Icons.chevron_right, size: 22, color: RfColors.chevron),
        ]),
      ),
    );
  }
}

String _value(BuildContext context, ImpactRow r, num? v) =>
    v == null ? '—' : qtyText(v, context.lang, unit: r.unit, currency: r.currency, minorUnit: r.minorUnit, maxDigits: r.digits);

/// Pastille « icône + mot » commune aux comparaisons.
class _Badge extends StatelessWidget {
  const _Badge({required this.icon, required this.label, required this.color});
  final IconData icon;
  final String label;
  final Color color;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      label: label,
      child: ExcludeSemantics(
        child: Container(
          padding: const EdgeInsets.symmetric(horizontal: 9, vertical: 4),
          decoration: BoxDecoration(borderRadius: BorderRadius.circular(RfRadii.pill), border: Border.all(color: color)),
          child: Row(mainAxisSize: MainAxisSize.min, children: [
            Icon(icon, size: 15, color: color),
            const SizedBox(width: 4),
            Flexible(child: Text(label, style: RfType.body(size: 12, weight: FontWeight.w600, color: color))),
          ]),
        ),
      ),
    );
  }
}

class _BeforeNowCard extends StatelessWidget {
  const _BeforeNowCard({required this.row});
  final ImpactRow row;

  @override
  Widget build(BuildContext context) {
    final (icon, color) = switch (row.evolution) {
      ImpactEvolution.amelioration => (Icons.trending_up, RfColors.lime),
      ImpactEvolution.stable => (Icons.trending_flat, RfColors.cyan),
      ImpactEvolution.degradation => (Icons.trending_down, RfColors.coral),
      ImpactEvolution.inconnu => (Icons.help_outline, RfColors.textMuted),
    };
    final badge = context.tr('parcours_res_evo_${row.evolution.name}');
    final scale = [row.before, row.now].whereType<num>().fold<num>(0, (a, b) => b.abs() > a ? b.abs() : a);
    return Panel(
      padding: const EdgeInsets.all(14),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Wrap(spacing: 8, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
          Text(row.label, style: RfType.body(size: 15, weight: FontWeight.w600, color: RfColors.text)),
          _Badge(icon: icon, label: badge, color: color),
        ]),
        const SizedBox(height: 10),
        _BarLine(
            label: context.tr('parcours_res_before'),
            valueText: _value(context, row, row.before),
            fraction: _frac(row.before, scale),
            color: RfColors.border),
        const SizedBox(height: 8),
        _BarLine(
            label: context.tr('parcours_res_now'),
            valueText: _value(context, row, row.now),
            fraction: _frac(row.now, scale),
            color: RfColors.lime),
      ]),
    );
  }
}

double _frac(num? v, num scale) => v == null || scale == 0 ? 0 : (v.abs() / scale).clamp(0, 1).toDouble();

class _BarLine extends StatelessWidget {
  const _BarLine({required this.label, required this.valueText, required this.fraction, required this.color, this.marker});
  final String label;
  final String valueText;
  final double fraction;
  final Color color;

  /// Position (0..1) du trait blanc de l'objectif.
  final double? marker;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      label: '$label : $valueText',
      child: ExcludeSemantics(
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
          Row(mainAxisAlignment: MainAxisAlignment.spaceBetween, crossAxisAlignment: CrossAxisAlignment.start, children: [
            Flexible(child: Text(label, style: RfType.body(size: 13, color: RfColors.textMuted))),
            const SizedBox(width: 8),
            Flexible(child: Text(valueText, textAlign: TextAlign.end, style: RfType.mono(size: 14, weight: FontWeight.w500, color: RfColors.text))),
          ]),
          const SizedBox(height: 4),
          LayoutBuilder(builder: (context, c) {
            final w = c.maxWidth;
            return SizedBox(
              height: 10,
              child: Stack(clipBehavior: Clip.none, children: [
                Container(decoration: BoxDecoration(color: RfColors.panel2, borderRadius: BorderRadius.circular(5))),
                Container(width: w * fraction, decoration: BoxDecoration(color: color, borderRadius: BorderRadius.circular(5))),
                if (marker != null)
                  Positioned(
                      left: (w * marker!).clamp(0, w - 2).toDouble(),
                      top: -3,
                      bottom: -3,
                      child: Container(width: 2, color: RfColors.text)),
              ]),
            );
          }),
        ]),
      ),
    );
  }
}

class _TargetCard extends StatelessWidget {
  const _TargetCard({required this.row});
  final ImpactRow row;

  @override
  Widget build(BuildContext context) {
    final (icon, color) = switch (row.gap) {
      ImpactGap.atteint => (Icons.check_circle_outline, RfColors.lime),
      ImpactGap.proche => (Icons.timelapse, RfColors.cyan),
      ImpactGap.ecart => (Icons.warning_amber_rounded, RfColors.coral),
      ImpactGap.inconnu => (Icons.help_outline, RfColors.textMuted),
    };
    final badge = context.tr('parcours_res_gap_${row.gap.name}');
    final real = _value(context, row, row.now);
    final target = row.target == null
        ? null
        : context.tr(row.higherIsBetter ? 'parcours_res_target_min' : 'parcours_res_target_max', {'v': _value(context, row, row.target)});
    final scale = [row.now, row.target].whereType<num>().fold<num>(0, (a, b) => b.abs() > a ? b.abs() : a) * 1.1;
    final text = target == null
        ? context.tr('parcours_res_real', {'v': real})
        : context.tr('parcours_res_real_target', {'real': real, 'target': target});
    return Panel(
      padding: const EdgeInsets.all(14),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Wrap(spacing: 8, runSpacing: 6, crossAxisAlignment: WrapCrossAlignment.center, children: [
          Text(row.label, style: RfType.body(size: 15, weight: FontWeight.w600, color: RfColors.text)),
          _Badge(icon: icon, label: badge, color: color),
        ]),
        const SizedBox(height: 8),
        Semantics(
          container: true,
          label: text,
          child: ExcludeSemantics(child: Text(text, style: RfType.body(size: 13, color: RfColors.textMuted, height: 1.4))),
        ),
        const SizedBox(height: 8),
        _BarLine(
          label: context.tr('parcours_res_now'),
          valueText: real,
          fraction: _frac(row.now, scale),
          color: color == RfColors.textMuted ? RfColors.border : color,
          marker: row.target == null ? null : _frac(row.target, scale),
        ),
      ]),
    );
  }
}

class _Stat extends StatelessWidget {
  const _Stat({required this.label, required this.value});
  final String label;
  final String value;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      container: true,
      label: '$label : $value',
      child: ExcludeSemantics(
        child: Panel(
          padding: const EdgeInsets.all(12),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Text(label, style: RfType.body(size: 13, color: RfColors.textMuted)),
            const SizedBox(height: 2),
            Text(value, style: RfType.title(size: 24, color: RfColors.text)),
          ]),
        ),
      ),
    );
  }
}

class _StatusBarRow extends StatelessWidget {
  const _StatusBarRow({required this.kind, required this.count, required this.max, this.note});
  final TaskStatusKind kind;
  final int count;
  final int max;
  final String? note;

  @override
  Widget build(BuildContext context) {
    final label = statusLabel(context, kind);
    return Semantics(
      container: true,
      label: '$label : $count${note == null ? '' : ', $note'}',
      child: ExcludeSemantics(
        child: Container(
          decoration: settingRowDecoration(),
          padding: const EdgeInsets.symmetric(vertical: 8),
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
            Row(children: [
              Flexible(child: Align(alignment: Alignment.centerLeft, child: StatusChip(kind))),
              const SizedBox(width: 8),
              Text('$count', style: RfType.mono(size: 15, weight: FontWeight.w600, color: RfColors.text)),
            ]),
            if (note != null) Padding(padding: const EdgeInsets.only(top: 4), child: hintText(note!)),
            const SizedBox(height: 6),
            LayoutBuilder(builder: (context, c) {
              final f = max == 0 ? 0.0 : count / max;
              return Container(
                height: 6,
                alignment: Alignment.centerLeft,
                decoration: BoxDecoration(color: RfColors.panel2, borderRadius: BorderRadius.circular(3)),
                child: Container(width: c.maxWidth * f, decoration: BoxDecoration(color: RfColors.border, borderRadius: BorderRadius.circular(3))),
              );
            }),
          ]),
        ),
      ),
    );
  }
}

class _CriticalAlert extends StatelessWidget {
  const _CriticalAlert({required this.titles});
  final List<String> titles;

  @override
  Widget build(BuildContext context) {
    final head = context.tr(titles.length == 1 ? 'parcours_res_critical_one' : 'parcours_res_critical_n', {'n': titles.length});
    return Semantics(
      liveRegion: true,
      container: true,
      label: '$head. ${titles.join(', ')}',
      excludeSemantics: true,
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: RfColors.alertBg,
          borderRadius: BorderRadius.circular(RfRadii.tile),
          border: Border.all(color: RfColors.alertLine),
        ),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          const Icon(Icons.shield_outlined, size: 22, color: RfColors.coral),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(head, style: RfType.body(size: 15, weight: FontWeight.w600, color: RfColors.alertText)),
              for (final t in titles) Text(t, style: RfType.body(size: 13, color: RfColors.alertMuted, height: 1.4)),
            ]),
          ),
        ]),
      ),
    );
  }
}
