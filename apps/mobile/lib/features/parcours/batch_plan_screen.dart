// M03 / M04 / M12 — plan du lot. Ordre fixe : messages, étape du jour, alertes, en retard, aujourd'hui, à venir
// (7 prochains jours puis « Voir tout »). Statuts calculés par le moteur, affichés avec icône + mot.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/widgets/common.dart';
import 'parcours_models.dart';
import 'parcours_repository.dart';
import 'parcours_tabs.dart';
import 'parcours_widgets.dart';
import 'postpone_sheet.dart';

class BatchPlanScreen extends ConsumerStatefulWidget {
  const BatchPlanScreen({super.key, required this.batchId});
  final String batchId;

  @override
  ConsumerState<BatchPlanScreen> createState() => _PlanState();
}

class _PlanState extends ConsumerState<BatchPlanScreen> {
  bool _all = false;

  @override
  Widget build(BuildContext context) {
    final plan = ref.watch(parcoursPlanProvider(widget.batchId));
    return Scaffold(
      body: SafeArea(
        child: plan.when(
          data: (p) => _content(context, p),
          loading: () => const Padding(padding: EdgeInsets.all(kParcoursGutter), child: SkeletonList(rows: 6)),
          error: (e, _) => Padding(
            padding: const EdgeInsets.all(kParcoursGutter),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              const OfflineStrip(),
              Text(context.tr('parcours_plan_error'), style: RfType.body(size: 14, color: RfColors.errorText)),
              const SizedBox(height: 12),
              PillButton(label: context.tr('retry'), onPressed: () => ref.invalidate(parcoursPlanProvider(widget.batchId))),
            ]),
          ),
        ),
      ),
    );
  }

  void _open(PlanTask t) {
    if (t.isOpen) context.push('/parcours/task/${widget.batchId}/${Uri.encodeComponent(t.key)}');
  }

  Widget _content(BuildContext context, PlanView p) {
    final limit = Dates.addDays(p.today, 7);
    final shown = _all ? p.upcoming : p.upcoming.where((t) => t.dueDate.compareTo(limit) <= 0).toList();
    final hidden = p.upcoming.length - shown.length;
    return Column(children: [
      ScreenHeader(title: p.batchTitle, subtitle: p.subtitle),
      if (ref.watch(parcoursAdjustRoutesProvider)) ParcoursTabs(batchId: widget.batchId, current: ParcoursTab.tasks),
      Expanded(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(kParcoursGutter, 4, kParcoursGutter, 24),
          children: [
            const OfflineStrip(),
            for (final n in p.notices) Padding(padding: const EdgeInsets.only(bottom: 10), child: _NoticeCard(notice: n, batchId: widget.batchId)),
            _PhaseCard(plan: p),
            for (final a in p.alerts) Padding(padding: const EdgeInsets.only(top: 10), child: _AlertTile(alert: a)),
            if (p.overdue.isNotEmpty) _section(context, 'parcours_section_overdue', p.overdue, RfColors.coral, p),
            if (p.todayTasks.isNotEmpty) _section(context, 'parcours_section_today', p.todayTasks, RfColors.amber, p),
            if (p.upcoming.isNotEmpty) ...[
              _section(context, 'parcours_section_upcoming', shown, RfColors.textMuted, p, count: p.upcoming.length),
              if (hidden > 0 || _all)
                _textButton(
                  context,
                  _all ? context.tr('parcours_see_less') : context.tr('parcours_see_all', {'n': p.upcoming.length}),
                  _all ? Icons.expand_less : Icons.expand_more,
                  () => setState(() => _all = !_all),
                ),
            ],
            if (p.overdue.isEmpty && p.todayTasks.isEmpty && p.upcoming.isEmpty)
              EmptyState(message: context.tr('parcours_plan_empty')),
            if (ref.watch(parcoursAdjustRoutesProvider))
              _textButton(context, context.tr('parcours_add_personal'), Icons.add, () => context.push('/parcours/personal/${widget.batchId}')),
          ],
        ),
      ),
    ]);
  }

  Widget _section(BuildContext context, String key, List<PlanTask> tasks, Color color, PlanView p, {int? count}) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      const SizedBox(height: RfSpace.gap),
      Semantics(
        header: true,
        child: Text.rich(TextSpan(children: [
          TextSpan(text: context.tr(key), style: RfType.body(size: 14, weight: FontWeight.w600, color: color)),
          TextSpan(text: ' · ${count ?? tasks.length}', style: RfType.body(size: 14, color: RfColors.textMuted)),
        ])),
      ),
      const SizedBox(height: 4),
      for (var i = 0; i < tasks.length; i++) ...[
        if (i > 0) const RowDivider(),
        TaskRow(task: tasks[i], today: p.today, onTap: tasks[i].isOpen ? () => _open(tasks[i]) : null),
      ],
    ]);
  }

  Widget _textButton(BuildContext context, String label, IconData icon, VoidCallback onTap) {
    return Semantics(
      button: true,
      excludeSemantics: true,
      label: label,
      child: InkWell(
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          child: Row(children: [
            Icon(icon, size: 20, color: RfColors.cyan),
            const SizedBox(width: 8),
            Expanded(child: Text(label, style: RfType.body(size: 14, weight: FontWeight.w600, color: RfColors.cyan))),
          ]),
        ),
      ),
    );
  }
}

class _PhaseCard extends StatelessWidget {
  const _PhaseCard({required this.plan});
  final PlanView plan;

  @override
  Widget build(BuildContext context) {
    return Panel(
      padding: const EdgeInsets.all(14),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Wrap(spacing: 10, runSpacing: 2, crossAxisAlignment: WrapCrossAlignment.center, children: [
          Text(plan.phaseName.toUpperCase(), style: RfType.body(size: 12, weight: FontWeight.w600, color: RfColors.lime)),
          Text(context.tr('parcours_plan_day', {'n': plan.dayNumber, 'total': plan.totalDays}),
              style: RfType.mono(size: 12, color: RfColors.textMuted)),
        ]),
        if (plan.phaseTip != null) ...[
          const SizedBox(height: 6),
          Text(plan.phaseTip!, style: RfType.title(size: 17, color: RfColors.text)),
        ],
        const SizedBox(height: 10),
        Wrap(spacing: 8, runSpacing: 6, children: [
          for (final ph in plan.phases)
            Container(
              padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 5),
              decoration: BoxDecoration(
                color: ph.state == PhaseState.current ? RfColors.lime : null,
                borderRadius: BorderRadius.circular(RfRadii.pill),
                border: ph.state == PhaseState.current ? null : Border.all(color: RfColors.border),
              ),
              child: Text(
                switch (ph.state) {
                  PhaseState.done => context.tr('parcours_plan_phase_done', {'name': ph.name}),
                  PhaseState.next when ph.startsInDays != null =>
                    context.tr('parcours_plan_phase_next', {'name': ph.name, 'n': ph.startsInDays}),
                  _ => ph.name,
                },
                style: RfType.body(
                    size: 12,
                    weight: FontWeight.w600,
                    color: ph.state == PhaseState.current ? RfColors.ink : RfColors.textSoft),
              ),
            ),
        ]),
      ]),
    );
  }
}

class _AlertTile extends StatelessWidget {
  const _AlertTile({required this.alert});
  final PlanAlert alert;

  @override
  Widget build(BuildContext context) {
    final critical = alert.severity == AlertSeverity.critical;
    return Semantics(
      liveRegion: true,
      container: true,
      label: '${alert.title}. ${alert.detail}',
      excludeSemantics: true,
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: critical ? RfColors.alertBg : RfColors.amberPanel,
          borderRadius: BorderRadius.circular(RfRadii.tile),
          border: Border.all(color: critical ? RfColors.alertLine : RfColors.amberBorder),
        ),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(Icons.warning_amber_rounded, size: 22, color: critical ? RfColors.coral : RfColors.amber),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(alert.title,
                  style: RfType.body(size: 15, weight: FontWeight.w600, color: critical ? RfColors.alertText : RfColors.amberStrong)),
              const SizedBox(height: 2),
              Text(alert.detail, style: RfType.body(size: 13, color: critical ? RfColors.alertMuted : RfColors.amberText)),
            ]),
          ),
        ]),
      ),
    );
  }
}

/// M12 — verrou posé entre-temps, nouvelle version, changement sanitaire, parcours en pause.
class _NoticeCard extends ConsumerWidget {
  const _NoticeCard({required this.notice, required this.batchId});
  final PlanNotice notice;
  final String batchId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final k = notice.kind;
    final (icon, key) = switch (k) {
      NoticeKind.settingRefused => (Icons.lock_outline, 'refused'),
      NoticeKind.newVersion => (Icons.system_update_alt, 'version'),
      NoticeKind.sanitaryChange => (Icons.medical_services_outlined, 'sanitary'),
      NoticeKind.paused => (Icons.pause_circle_outline, 'paused'),
    };
    final critical = k == NoticeKind.paused;
    final title = context.tr('parcours_notice_${key}_title');
    final body = context.tr('parcours_notice_${key}_body', notice.params);
    final repo = ref.read(parcoursRepositoryProvider);
    return Semantics(
      liveRegion: true,
      container: true,
      child: Container(
        padding: const EdgeInsets.all(14),
        decoration: BoxDecoration(
          color: critical ? RfColors.alertBg : RfColors.panel2,
          borderRadius: BorderRadius.circular(RfRadii.tile),
          border: Border.all(color: critical ? RfColors.alertLine : RfColors.border),
        ),
        child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Icon(icon, size: 22, color: critical ? RfColors.coral : RfColors.cyan),
            const SizedBox(width: 10),
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(title, style: RfType.body(size: 15, weight: FontWeight.w600, color: critical ? RfColors.alertText : RfColors.text)),
                const SizedBox(height: 2),
                Text(body, style: RfType.body(size: 13, color: critical ? RfColors.alertMuted : RfColors.textSoft, height: 1.4)),
              ]),
            ),
          ]),
          if (k == NoticeKind.newVersion) ...[
            const SizedBox(height: 10),
            Wrap(spacing: 8, runSpacing: 8, children: [
              PillButton(
                label: context.tr('parcours_notice_version_accept'),
                onPressed: () => repo.answerVersion(batchId: batchId, accept: true),
              ),
              PillButton(
                label: context.tr('parcours_notice_version_keep'),
                kind: PillKind.outline,
                bold: false,
                onPressed: () => repo.answerVersion(batchId: batchId, accept: false),
              ),
            ]),
          ],
          if (k == NoticeKind.paused && notice.params['phone'] != null) ...[
            const SizedBox(height: 10),
            PillButton(
              label: context.tr('parcours_sheet_call', {'name': notice.params['name'] ?? ''}),
              kind: PillKind.outlineCoral,
              onPressed: () => launchUrl(Uri(scheme: 'tel', path: notice.params['phone'])),
            ),
          ],
        ]),
      ),
    );
  }
}

/// Raccourci : ouvre la feuille de report depuis le plan (utilisé aussi par l'écran de réalisation).
Future<void> showPostponeSheet(BuildContext context, {required String batchId, required PlanTask task, required String today}) =>
    showModalBottomSheet<void>(
      context: context,
      isScrollControlled: true,
      backgroundColor: RfColors.panel,
      showDragHandle: true,
      shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(RfRadii.hero))),
      builder: (_) => PostponeSheet(batchId: batchId, task: task, today: today),
    );
