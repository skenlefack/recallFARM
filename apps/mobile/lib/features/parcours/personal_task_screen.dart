// Tâches personnelles (D-17 P-11.3, P-12) : la ferme ajoute ses propres tâches au plan, une fois à une date ou tous
// les N jours, avec une marge. Rappels dans l'application seulement. Le moteur refuse `doublon`, `limite`,
// `hors_bornes` ; l'écran montre la raison. Fonctionne hors ligne.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/widgets/common.dart';
import 'parcours_adjust_models.dart';
import 'parcours_adjust_repository.dart';
import 'parcours_adjust_widgets.dart';
import 'parcours_repository.dart';
import 'parcours_widgets.dart';

class PersonalTaskScreen extends ConsumerStatefulWidget {
  const PersonalTaskScreen({super.key, required this.batchId});
  final String batchId;

  @override
  ConsumerState<PersonalTaskScreen> createState() => _PersonalState();
}

enum _When { once, every }

class _PersonalState extends ConsumerState<PersonalTaskScreen> {
  final _label = TextEditingController();
  _When _when = _When.once;
  late String _date = ref.read(parcoursTodayProvider);
  int _every = 7;
  int _window = 0;
  bool _tried = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _label.dispose();
    super.dispose();
  }

  Future<void> _pickDate() async {
    final today = ref.read(parcoursTodayProvider);
    final picked = await showDatePicker(
      context: context,
      initialDate: Dates.toLocal(_date) ?? DateTime.now(),
      firstDate: Dates.toLocal(today)!,
      lastDate: Dates.toLocal(Dates.addDays(today, 365))!,
    );
    if (picked != null) setState(() => _date = Dates.ymd(picked));
  }

  Future<void> _add(PersonalTasksView rules) async {
    setState(() => _tried = true);
    final text = _label.text.trim();
    if (text.isEmpty || text.length > rules.maxLabel) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    AdjustOutcome out;
    try {
      out = await ref.read(parcoursAdjustRepositoryProvider).addPersonalTask(
            widget.batchId,
            PersonalTaskInput(
              label: text,
              date: _when == _When.once ? _date : null,
              everyDays: _when == _When.every ? _every : null,
              windowDays: _window,
            ),
          );
    } catch (_) {
      out = const AdjustOutcome.refused('generic');
    }
    if (!mounted) return;
    setState(() => _busy = false);
    if (out.accepted) {
      _label.clear();
      setState(() {
        _tried = false;
        _window = 0;
      });
      ref.invalidate(parcoursPersonalProvider(widget.batchId));
      showSnack(context, context.tr('parcours_pers_added'));
    } else {
      setState(() => _error = adjustRefusalMessage(context, out.reason, AdjustScreen.personal));
    }
  }

  Future<void> _remove(PersonalTaskItem t) async {
    AdjustOutcome out;
    try {
      out = await ref.read(parcoursAdjustRepositoryProvider).removePersonalTask(widget.batchId, t.code);
    } catch (_) {
      out = const AdjustOutcome.refused('generic');
    }
    if (!mounted) return;
    if (out.accepted) {
      ref.invalidate(parcoursPersonalProvider(widget.batchId));
    } else {
      setState(() => _error = adjustRefusalMessage(context, out.reason, AdjustScreen.personal));
    }
  }

  @override
  Widget build(BuildContext context) {
    final async = ref.watch(parcoursPersonalProvider(widget.batchId));
    final rules = async.valueOrNull ?? const PersonalTasksView();
    final lang = context.lang;
    final empty = _label.text.trim().isEmpty;
    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          ScreenHeader(title: context.tr('parcours_pers_title'), subtitle: context.tr('parcours_pers_sub')),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(kParcoursGutter, 4, kParcoursGutter, 24),
              children: [
                const OfflineStrip(),
                Text(context.tr('parcours_pers_intro'), style: RfType.body(size: 13, color: RfColors.textMuted, height: 1.45)),
                const SizedBox(height: RfSpace.gap),
                SectionLabel(context.tr('parcours_pers_label')),
                const SizedBox(height: 6),
                TextField(
                  controller: _label,
                  maxLength: rules.maxLabel,
                  maxLines: 2,
                  minLines: 1,
                  textCapitalization: TextCapitalization.sentences,
                  onChanged: (_) => setState(() {}),
                  style: RfType.body(size: 16, color: RfColors.text),
                  decoration: InputDecoration(
                    labelText: context.tr('parcours_pers_label'),
                    counterText: '',
                    errorText: _tried && empty ? context.tr('parcours_pers_label_error', {'max': rules.maxLabel}) : null,
                  ),
                ),
                const SizedBox(height: RfSpace.gap),
                SectionLabel(context.tr('parcours_pers_when')),
                const SizedBox(height: 8),
                Wrap(spacing: 8, runSpacing: 8, children: [
                  RfChip(label: context.tr('parcours_pers_once'), selected: _when == _When.once, onTap: () => setState(() => _when = _When.once)),
                  RfChip(label: context.tr('parcours_pers_every'), selected: _when == _When.every, onTap: () => setState(() => _when = _When.every)),
                ]),
                const SizedBox(height: 12),
                if (_when == _When.once)
                  Semantics(
                    button: true,
                    label: '${context.tr('parcours_pers_date')} ${parcoursDay(_date, lang)}',
                    excludeSemantics: true,
                    child: Panel(
                      onTap: _pickDate,
                      color: RfColors.panel2,
                      borderColor: RfColors.border,
                      radius: RfRadii.field,
                      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                      child: Row(children: [
                        Expanded(child: Text(parcoursDay(_date, lang), style: RfType.body(size: 16, weight: FontWeight.w600, color: RfColors.text))),
                        const Icon(Icons.calendar_today_outlined, size: 20, color: RfColors.cyan),
                      ]),
                    ),
                  )
                else
                  _stepper(
                    context.tr('parcours_pers_every_label'),
                    context.tr('parcours_pers_every_days', {'n': _every}),
                    onMinus: _every > 1 ? () => setState(() => _every--) : null,
                    onPlus: _every < 365 ? () => setState(() => _every++) : null,
                  ),
                const SizedBox(height: RfSpace.gap),
                _stepper(
                  context.tr('parcours_pers_window'),
                  context.tr('parcours_pers_window_days', {'n': _window}),
                  onMinus: _window > 0 ? () => setState(() => _window--) : null,
                  onPlus: _window < rules.maxWindow ? () => setState(() => _window++) : null,
                  hint: context.tr('parcours_pers_window_hint', {'max': rules.maxWindow}),
                ),
                const SizedBox(height: RfSpace.gap),
                Row(children: [
                  const Icon(Icons.notifications_none, size: 18, color: RfColors.cyanText),
                  const SizedBox(width: 8),
                  Expanded(child: hintText(context.tr('parcours_pers_reminder'))),
                ]),
                if (_error != null) ...[const SizedBox(height: 12), ErrorLine(_error!)],
                const SizedBox(height: RfSpace.gap),
                PillButton(label: context.tr('parcours_pers_add'), expand: true, busy: _busy, onPressed: () => _add(rules)),
                const SizedBox(height: RfSpace.gap),
                SectionLabel(context.tr('parcours_pers_list')),
                const SizedBox(height: 4),
                async.when(
                  data: (v) => v.tasks.isEmpty
                      ? Padding(
                          padding: const EdgeInsets.symmetric(vertical: 10),
                          child: Text(context.tr('parcours_pers_none'), style: RfType.body(size: 13, color: RfColors.textMuted)),
                        )
                      : Column(children: [
                          for (final t in v.tasks)
                            Container(
                              decoration: settingRowDecoration(),
                              constraints: const BoxConstraints(minHeight: 56),
                              child: Row(children: [
                                Expanded(
                                  child: Padding(
                                    padding: const EdgeInsets.symmetric(vertical: 8),
                                    child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                                      Text(t.label, style: RfType.body(size: 15, color: RfColors.text)),
                                      hintText(t.schedule),
                                    ]),
                                  ),
                                ),
                                Semantics(
                                  button: true,
                                  label: context.tr('parcours_pers_remove_label', {'label': t.label}),
                                  excludeSemantics: true,
                                  child: TextButton(
                                    onPressed: () => _remove(t),
                                    style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch), foregroundColor: RfColors.cyan),
                                    child: Text(context.tr('parcours_pers_remove'), style: RfType.body(size: 14, weight: FontWeight.w600, color: RfColors.cyan)),
                                  ),
                                ),
                              ]),
                            ),
                        ]),
                  loading: () => const SkeletonList(rows: 2),
                  error: (_, __) => Text(context.tr('parcours_pers_error'), style: RfType.body(size: 13, color: RfColors.errorText)),
                ),
              ],
            ),
          ),
        ]),
      ),
    );
  }

  Widget _stepper(String label, String value, {required VoidCallback? onMinus, required VoidCallback? onPlus, String? hint}) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      SectionLabel(label),
      const SizedBox(height: 6),
      Row(children: [
        StepButton(plus: false, label: context.tr('parcours_set_minus', {'label': label}), onPressed: onMinus),
        const SizedBox(width: 8),
        Expanded(
          child: Container(
            constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
            alignment: Alignment.center,
            padding: const EdgeInsets.symmetric(horizontal: 6),
            decoration: BoxDecoration(
              color: RfColors.panel2,
              borderRadius: BorderRadius.circular(RfRadii.field),
              border: Border.all(color: RfColors.border),
            ),
            child: Text(value, textAlign: TextAlign.center, style: RfType.body(size: 16, weight: FontWeight.w600, color: RfColors.text)),
          ),
        ),
        const SizedBox(width: 8),
        StepButton(plus: true, label: context.tr('parcours_set_plus', {'label': label}), onPressed: onPlus),
      ]),
      if (hint != null) ...[const SizedBox(height: 4), hintText(hint)],
    ]);
  }
}
