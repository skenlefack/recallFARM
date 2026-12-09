import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/data/models.dart';
import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/util/dates.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import '../access/access.dart';
import '../access/access_strings.dart';
import '../home/home_screen.dart' show ReminderTexts;
import '../species_ui.dart';
import '../usage_events.dart';

/// E20 — health & vaccination: upcoming reminders (coloured) and recent history, filtered by subject and by disease
/// (dossier 02 E20). The filters only narrow the lists; labels come from the packs.
class HealthScreen extends ConsumerStatefulWidget {
  const HealthScreen({super.key});

  @override
  ConsumerState<HealthScreen> createState() => _HealthScreenState();
}

class _HealthScreenState extends ConsumerState<HealthScreen> {
  /// Selected subject id / disease code; null = all.
  String? _subject;
  String? _disease;

  Color _color(ReminderView r) {
    if (r.status == 'en_retard' || r.priority == 'critique') return RfColors.coral;
    final d = r.daysFromToday();
    if (d <= 1) return RfColors.amber;
    return RfColors.textMuted;
  }

  bool _keep(String? subjectId, String? disease) =>
      (_subject == null || subjectId == _subject) && (_disease == null || disease == _disease);

  Widget _filters(BuildContext context, List<Subject> subjects, List<String> diseases, String Function(String?) label) {
    Widget drop(String labelText, String? value, List<(String, String)> items, ValueChanged<String?> onChanged) =>
        DropdownButtonFormField<String?>(
          initialValue: value,
          isExpanded: true,
          dropdownColor: RfColors.panel,
          decoration: InputDecoration(labelText: labelText),
          items: [
            DropdownMenuItem<String?>(value: null, child: Text(context.trM('filter_all'))),
            for (final (v, l) in items) DropdownMenuItem<String?>(value: v, child: Text(l, overflow: TextOverflow.ellipsis)),
          ],
          onChanged: onChanged,
        );
    final subjectDrop = drop(context.tr('subject'), _subject, [for (final s in subjects) (s.id, s.name)],
        (v) => setState(() => _subject = v));
    final diseaseDrop = drop(context.trM('filter_disease'), _disease, [for (final d in diseases) (d, label(d))],
        (v) => setState(() => _disease = v));
    return LayoutBuilder(builder: (context, c) {
      // Large text or narrow screen: one filter per line.
      if (c.maxWidth < 340 || MediaQuery.textScalerOf(context).scale(14) > 16) {
        return Column(children: [subjectDrop, const SizedBox(height: 10), diseaseDrop]);
      }
      return Row(children: [Expanded(child: subjectDrop), const SizedBox(width: 10), Expanded(child: diseaseDrop)]);
    });
  }

  @override
  Widget build(BuildContext context) {
    final reminders = ref.watch(remindersProvider);
    final events = ref.watch(healthEventsProvider).valueOrNull ?? const <HealthEvent>[];
    final subjects = ref.watch(subjectsProvider).valueOrNull ?? const <Subject>[];
    final res = ref.watch(resolutionProvider).valueOrNull;
    final species = ref.watch(farmSpeciesProvider).valueOrNull;
    final lang = context.lang;
    final locked = ref.watch(writeLockedProvider);
    final names = {for (final s in subjects) s.id: s.name};
    String label(String? c) => c == null ? '' : (res?.label(c, lang) ?? c);
    // Certificate for an act of the disease of the subject's regulatory validity (`validity_rule` of its entity).
    bool certified(HealthEvent e) => e.disease != null && e.disease == validityDisease(species, e.subjectType);
    final diseases = <String>{
      for (final r in reminders.valueOrNull ?? const <ReminderView>[])
        if (r.disease != null) r.disease!,
      for (final e in events)
        if (e.disease != null) e.disease!,
    }.toList()
      ..sort((a, b) => label(a).compareTo(label(b)));
    // A selected option that no longer exists is dropped (never an empty list for an invisible filter).
    if (_subject != null && !subjects.any((s) => s.id == _subject)) _subject = null;
    if (_disease != null && !diseases.contains(_disease)) _disease = null;
    final shownEvents = events.where((e) => _keep(e.subjectId, e.disease)).toList();

    return TrackedScreen('E20', Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            ScreenHeader(title: context.tr('health'), subtitle: context.tr('health_subtitle')),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(RfSpace.gutter, 8, RfSpace.gutter, 24),
                children: [
                  const AccessBanner(padding: EdgeInsets.only(bottom: 12)),
                  PillButton(
                    label: context.tr('record_act_cta'),
                    expand: true,
                    onPressed: locked ? null : () => context.push('/health/new'),
                  ),
                  if (subjects.length > 1 || diseases.length > 1) ...[
                    const SizedBox(height: RfSpace.gap),
                    _filters(context, subjects, diseases, label),
                  ],
                  const SizedBox(height: RfSpace.gap),
                  SectionLabel(context.tr('upcoming_reminders')),
                  AsyncBuilder<List<ReminderView>>(
                    value: reminders,
                    builder: (all) {
                      final list = all.where((r) => _keep(r.subjectId, r.disease)).toList();
                      if (list.isEmpty) {
                        return EmptyState(
                            message: all.isEmpty ? context.tr('no_reminders') : context.trM('filter_no_match'));
                      }
                      final texts = res == null ? null : ReminderTexts(res, lang);
                      return Column(
                        children: [
                          for (final r in list.take(30))
                            ChevronRow(
                              leading: Fmt.dayOffset(r.daysFromToday()),
                              leadingColor: _color(r),
                              title: texts?.rowTitle(context, r) ?? r.step,
                              subtitle: '${Fmt.date(r.dueDate, lang)} · ${context.tr('status_${r.status}')}',
                              onTap: () => context.push('/health/reminder/${Uri.encodeComponent(r.key)}'),
                            ),
                        ],
                      );
                    },
                  ),
                  const SizedBox(height: RfSpace.gap),
                  SectionLabel(context.tr('recent_history')),
                  if (events.isEmpty) EmptyState(message: context.tr('no_health_yet')),
                  if (events.isNotEmpty && shownEvents.isEmpty) EmptyState(message: context.trM('filter_no_match')),
                  for (final e in shownEvents.take(30))
                    ChevronRow(
                      leading: Fmt.dayOffset(Dates.daysBetween(Dates.today(), e.eventDate)),
                      title: [
                        label(e.eventType),
                        if (e.disease != null) label(e.disease),
                        names[e.subjectId] ?? '',
                      ].where((x) => x.isNotEmpty).join(' · '),
                      subtitle: [
                        Fmt.date(e.eventDate, lang),
                        if (e.product != null) e.product!,
                        if (e.isDirty) context.tr('pending_sync_item'),
                      ].join(' · '),
                      trailing: certified(e) ? null : const SizedBox.shrink(),
                      onTap: certified(e) ? () => context.push('/health/certificate/${e.id}') : null,
                    ),
                ],
              ),
            ),
          ],
        ),
      ),
    ));
  }
}
