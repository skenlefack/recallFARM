// M06 / M07 — feuille du bas : reporter ou annuler avec motif obligatoire (D-17 P-10). Pour une tâche
// indispensable : AUCUN onglet ni bouton « Annuler » (SEC-PARC-38) et seulement des dates de la plage fournie par le
// moteur (fenêtre). Les actions permises (`canPostpone`, `canCancel`) et la plage viennent du dépôt.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:url_launcher/url_launcher.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/widgets/common.dart';
import 'parcours_models.dart';
import 'parcours_repository.dart';
import 'parcours_widgets.dart';

/// Longueur maximale de la précision libre (`TaskEntryDto.note`).
const int kNoteMaxLength = 280;

class PostponeSheet extends ConsumerStatefulWidget {
  const PostponeSheet({super.key, required this.batchId, required this.task, required this.today});
  final String batchId;
  final PlanTask task;
  final String today;

  @override
  ConsumerState<PostponeSheet> createState() => _PostponeState();
}

class _PostponeState extends ConsumerState<PostponeSheet> {
  late bool _cancelTab = !t.canPostpone && _canCancel;
  String? _date;
  String? _reason;
  final _note = TextEditingController();
  bool _busy = false;
  String? _error;

  PlanTask get t => widget.task;

  /// Annuler : jamais pour une tâche indispensable, quoi que dise le dépôt (ceinture et bretelles, SEC-PARC-38).
  bool get _canCancel => t.canCancel && !t.critical;

  @override
  void dispose() {
    _note.dispose();
    super.dispose();
  }

  List<String> get _dates => t.postponeFrom == null || t.postponeTo == null
      ? const []
      : postponeDates(from: t.postponeFrom!, to: t.postponeTo!, max: t.critical ? 4 : 2);

  List<ReasonOption> get _reasons {
    // `erreur_de_saisie` sert au retrait d'une réalisation, jamais au report ni à l'annulation.
    final base = (_cancelTab ? t.cancelReasons : t.postponeReasons).where((r) => r.code != 'erreur_de_saisie').toList();
    return [
      for (final r in base) ReasonOption(r.code, r.label.isNotEmpty ? r.label : context.tr('parcours_reason_${r.code}')),
      if (!base.any((r) => r.code == 'autre')) ReasonOption('autre', context.tr('parcours_reason_autre')),
    ];
  }

  Future<void> _otherDate() async {
    final first = t.postponeFrom ?? Dates.addDays(widget.today, 1);
    final last = t.postponeTo ?? first;
    final picked = await showDatePicker(
      context: context,
      initialDate: Dates.toLocal(_date ?? first)!,
      firstDate: Dates.toLocal(first)!,
      lastDate: Dates.toLocal(last)!,
    );
    if (picked != null) setState(() => _date = Dates.ymd(picked));
  }

  Future<void> _run(Future<void> Function() action, RefusalScreen screen) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await action();
      if (mounted) Navigator.of(context).pop();
    } catch (e) {
      if (mounted) setState(() => _error = refusalMessage(context, e, screen));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  String? get _noteValue => _reason == 'autre' && _note.text.trim().isNotEmpty ? _note.text.trim() : null;

  Future<void> _confirmCancel() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        title: Text(ctx.tr('parcours_sheet_cancel_confirm_title')),
        content: Text(ctx.tr('parcours_sheet_cancel_confirm_body')),
        actions: [
          TextButton(onPressed: () => Navigator.pop(ctx, false), child: Text(ctx.tr('parcours_sheet_keep'))),
          TextButton(onPressed: () => Navigator.pop(ctx, true), child: Text(ctx.tr('parcours_sheet_cancel_task'))),
        ],
      ),
    );
    if (ok != true || !mounted) return;
    await _run(
      () => ref
          .read(parcoursRepositoryProvider)
          .cancel(batchId: widget.batchId, taskKey: t.key, reason: _reason!, note: _noteValue),
      RefusalScreen.cancel,
    );
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    final dates = _dates;
    final canSubmit = !_busy && _reason != null && (_cancelTab || _date != null);
    final both = t.canPostpone && _canCancel;
    return Semantics(
      label: t.title,
      child: SafeArea(
        child: ConstrainedBox(
          constraints: BoxConstraints(maxHeight: MediaQuery.of(context).size.height * 0.92),
          child: SingleChildScrollView(
            padding: EdgeInsets.fromLTRB(kParcoursGutter, 0, kParcoursGutter, 16 + MediaQuery.of(context).viewInsets.bottom),
            child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
              Text(t.title, style: RfType.title(size: 20, color: RfColors.text)),
              const SizedBox(height: 8),
              if (t.critical) ...[
                const Wrap(spacing: 8, children: [TagChip.critical()]),
                const SizedBox(height: 8),
                Text(context.tr('parcours_sheet_critical', {'date': parcoursDay(t.windowEnd, lang)}),
                    style: RfType.body(size: 14, color: RfColors.textSoft, height: 1.4)),
              ] else if (both)
                Row(children: [
                  Expanded(child: _tab(context, 'parcours_sheet_postpone', !_cancelTab, () => setState(() { _cancelTab = false; _reason = null; }))),
                  const SizedBox(width: 8),
                  Expanded(child: _tab(context, 'parcours_sheet_cancel', _cancelTab, () => setState(() { _cancelTab = true; _reason = null; }))),
                ]),
              if (!_cancelTab) ...[
                const SizedBox(height: RfSpace.gap),
                SectionLabel(context.tr('parcours_sheet_new_date')),
                const SizedBox(height: 6),
                if (dates.isEmpty)
                  Text(context.tr('parcours_sheet_no_date'), style: RfType.body(size: 13, color: RfColors.errorText))
                else
                  Wrap(spacing: 8, runSpacing: 8, children: [
                    for (final d in dates)
                      _chip(
                        label: !t.critical && d == Dates.addDays(widget.today, 1) ? context.tr('parcours_sheet_tomorrow') : parcoursDay(d, lang),
                        selected: _date == d,
                        onTap: () => setState(() => _date = d),
                      ),
                    // Une tâche indispensable ne sort jamais de sa fenêtre : pas de « Autre date ».
                    if (!t.critical)
                      _chip(
                        label: _date != null && !dates.contains(_date) ? parcoursDay(_date!, lang) : context.tr('parcours_sheet_other_date'),
                        selected: _date != null && !dates.contains(_date),
                        onTap: _otherDate,
                      ),
                  ]),
              ],
              const SizedBox(height: RfSpace.gap),
              Text.rich(TextSpan(children: [
                TextSpan(text: '${context.tr('parcours_sheet_why')} ', style: RfType.body(size: 13, weight: FontWeight.w600, color: RfColors.text)),
                TextSpan(text: context.tr('parcours_sheet_required'), style: RfType.body(size: 13, color: RfColors.textMuted)),
              ])),
              const SizedBox(height: 4),
              Semantics(
                container: true,
                child: Column(children: [
                  for (final r in _reasons) _reasonRow(r),
                ]),
              ),
              if (_reason == 'autre') ...[
                const SizedBox(height: 8),
                TextField(
                  controller: _note,
                  maxLength: kNoteMaxLength,
                  minLines: 1,
                  maxLines: 3,
                  onChanged: (_) => setState(() {}),
                  style: RfType.body(size: 15, color: RfColors.text),
                  decoration: InputDecoration(labelText: context.tr('parcours_note_label')),
                ),
              ],
              if (_error != null) ...[
                const SizedBox(height: 8),
                Semantics(
                  liveRegion: true,
                  child: Row(children: [
                    const Icon(Icons.error_outline, size: 18, color: RfColors.errorText),
                    const SizedBox(width: 8),
                    Expanded(child: Text(_error!, style: RfType.body(size: 13, color: RfColors.errorText))),
                  ]),
                ),
              ],
              const SizedBox(height: 12),
              if (_cancelTab)
                PillButton(
                  label: context.tr('parcours_sheet_cancel_task'),
                  expand: true,
                  kind: PillKind.coral,
                  busy: _busy,
                  onPressed: canSubmit ? _confirmCancel : null,
                )
              else
                PillButton(
                  label: _date == null
                      ? context.tr('parcours_sheet_postpone')
                      : context.tr('parcours_sheet_postpone_to', {'date': parcoursDay(_date!, lang)}),
                  expand: true,
                  busy: _busy,
                  onPressed: canSubmit
                      ? () => _run(
                          () => ref.read(parcoursRepositoryProvider).postpone(
                              batchId: widget.batchId, taskKey: t.key, newDate: _date!, reason: _reason!, note: _noteValue),
                          RefusalScreen.postpone)
                      : null,
                ),
              if (t.critical && t.vetPhone != null) ...[
                const SizedBox(height: 8),
                PillButton(
                  label: context.tr('parcours_sheet_call', {'name': t.vetName ?? ''}),
                  expand: true,
                  kind: PillKind.outline,
                  onPressed: () => launchUrl(Uri(scheme: 'tel', path: t.vetPhone)),
                ),
              ],
            ]),
          ),
        ),
      ),
    );
  }

  Widget _tab(BuildContext context, String key, bool selected, VoidCallback onTap) {
    return Semantics(
      button: true,
      selected: selected,
      excludeSemantics: true,
      label: context.tr(key),
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(RfRadii.pill),
        child: Container(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          alignment: Alignment.center,
          decoration: BoxDecoration(
            color: selected ? RfColors.lime : null,
            borderRadius: BorderRadius.circular(RfRadii.pill),
            border: selected ? null : Border.all(color: RfColors.border),
          ),
          child: Text(context.tr(key),
              style: RfType.body(size: 14, weight: FontWeight.w600, color: selected ? RfColors.ink : RfColors.text)),
        ),
      ),
    );
  }

  /// Puce de date : à la largeur de son texte (pas d'`alignment` qui l'étirerait sur toute la ligne du Wrap).
  Widget _chip({required String label, required bool selected, required VoidCallback onTap}) {
    return Semantics(
      button: true,
      selected: selected,
      excludeSemantics: true,
      label: label,
      child: InkWell(
        onTap: onTap,
        borderRadius: BorderRadius.circular(RfRadii.pill),
        child: Container(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch, minWidth: RfSpace.minTouch),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 13),
          decoration: BoxDecoration(
            color: selected ? RfColors.lime : null,
            borderRadius: BorderRadius.circular(RfRadii.pill),
            border: selected ? null : Border.all(color: RfColors.border),
          ),
          child: Text(label, textAlign: TextAlign.center, style: RfType.body(size: 14, weight: FontWeight.w600, color: selected ? RfColors.ink : RfColors.text)),
        ),
      ),
    );
  }

  Widget _reasonRow(ReasonOption r) {
    final selected = _reason == r.code;
    return Semantics(
      inMutuallyExclusiveGroup: true,
      checked: selected,
      button: true,
      excludeSemantics: true,
      label: r.label,
      child: InkWell(
        onTap: () => setState(() => _reason = r.code),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          child: Row(children: [
            Icon(selected ? Icons.radio_button_checked : Icons.radio_button_unchecked,
                size: 22, color: selected ? RfColors.lime : RfColors.border),
            const SizedBox(width: 12),
            Expanded(child: Text(r.label, style: RfType.body(size: 14, color: RfColors.text))),
          ]),
        ),
      ),
    );
  }
}
