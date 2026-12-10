// M05 — réaliser une tâche, hors ligne : date, mesure demandée par le parcours, observation, photo facultative
// (≤ 300 Ko, envoyée au retour du réseau, jamais bloquante : D-17 P-13). Le statut « à temps / en retard » est figé par
// le moteur à la saisie ; l'écran ne le calcule pas.
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/widgets/common.dart';
import 'batch_plan_screen.dart' show showPostponeSheet;
import 'parcours_models.dart';
import 'postpone_sheet.dart' show kNoteMaxLength;
import 'parcours_repository.dart';
import 'parcours_widgets.dart';

class CompleteTaskScreen extends ConsumerStatefulWidget {
  const CompleteTaskScreen({super.key, required this.batchId, required this.taskKey});
  final String batchId;
  final String taskKey;

  @override
  ConsumerState<CompleteTaskScreen> createState() => _CompleteState();
}

class _CompleteState extends ConsumerState<CompleteTaskScreen> {
  String? _date;
  final _measure = TextEditingController();
  final _note = TextEditingController();
  ProofPhoto? _photo;
  String? _photoError;
  bool _busy = false;
  bool _tried = false;
  String? _error;
  bool _seeded = false;

  @override
  void dispose() {
    _measure.dispose();
    _note.dispose();
    super.dispose();
  }

  num? _parse(String s) => num.tryParse(s.trim().replaceAll(',', '.'));

  String? _measureError(BuildContext context, MeasureSpec? m) {
    if (m == null || !_tried) return null;
    final raw = _measure.text.trim();
    if (raw.isEmpty) return m.required ? context.tr('parcours_done_measure_required') : null;
    final v = _parse(raw);
    return v == null || v < 0 ? context.tr('parcours_done_measure_invalid') : null;
  }

  Future<void> _pickPhoto() async {
    final pick = ref.read(proofPhotoPickerProvider);
    if (pick == null) return;
    final photo = await pick();
    if (photo == null || !mounted) return;
    setState(() {
      if (photo.sizeBytes > kProofPhotoMaxBytes) {
        _photo = null;
        _photoError = context.tr('parcours_done_photo_big');
      } else {
        _photo = photo;
        _photoError = null;
      }
    });
  }

  Future<void> _pickDate() async {
    final today = ref.read(parcoursTodayProvider);
    final picked = await showDatePicker(
      context: context,
      initialDate: Dates.toLocal(_date ?? today)!,
      firstDate: Dates.toLocal(Dates.addDays(today, -60))!,
      lastDate: Dates.toLocal(today)!,
    );
    if (picked != null) setState(() => _date = Dates.ymd(picked));
  }

  Future<void> _submit(PlanTask t) async {
    setState(() => _tried = true);
    if (_measureError(context, t.measure) != null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final status = await ref.read(parcoursRepositoryProvider).complete(CompletionInput(
            batchId: widget.batchId,
            taskKey: widget.taskKey,
            doneDate: _date ?? ref.read(parcoursTodayProvider),
            measure: t.measure == null ? null : _parse(_measure.text),
            observation: _note.text.trim().isEmpty ? null : _note.text.trim(),
            photo: _photo,
          ));
      if (!mounted) return;
      showSnack(context, context.tr('parcours_done_saved', {'status': statusLabel(context, status)}));
      Navigator.of(context).pop();
    } catch (e) {
      if (mounted) setState(() => _error = refusalMessage(context, e, RefusalScreen.complete));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final task = ref.watch(parcoursTaskProvider((batchId: widget.batchId, taskKey: widget.taskKey)));
    return Scaffold(
      body: SafeArea(
        child: task.when(
          loading: () => const Padding(padding: EdgeInsets.all(kParcoursGutter), child: SkeletonList()),
          error: (_, __) => Column(children: [
            const ScreenHeader(title: ''),
            Padding(
              padding: const EdgeInsets.all(kParcoursGutter),
              child: Column(children: [
                Text(context.tr('parcours_plan_error'), style: RfType.body(size: 14, color: RfColors.errorText)),
                const SizedBox(height: 12),
                PillButton(
                    label: context.tr('retry'),
                    onPressed: () => ref.invalidate(parcoursTaskProvider((batchId: widget.batchId, taskKey: widget.taskKey)))),
              ]),
            ),
          ]),
          data: (t) {
            if (t == null) {
              return Column(children: [
                const ScreenHeader(title: ''),
                Padding(padding: const EdgeInsets.all(kParcoursGutter), child: Text(context.tr('parcours_plan_unknown'))),
              ]);
            }
            if (!_seeded) {
              _seeded = true;
              _measure.text = t.measure?.suggested ?? '';
            }
            return _form(context, t);
          },
        ),
      ),
    );
  }

  Widget _form(BuildContext context, PlanTask t) {
    final lang = context.lang;
    final today = ref.watch(parcoursTodayProvider);
    final date = _date ?? today;
    final m = t.measure;
    final canPhoto = ref.watch(proofPhotoPickerProvider) != null;
    final offline = ref.watch(parcoursOfflineProvider);
    return Column(children: [
      ScreenHeader(
        title: t.title,
        subtitle: context.tr('parcours_done_deadline', {'batch': t.batchLabel, 'date': parcoursDayShort(t.windowEnd, lang)}),
      ),
      Expanded(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(kParcoursGutter, 4, kParcoursGutter, 16),
          children: [
            const OfflineStrip(),
            Wrap(spacing: 8, runSpacing: 6, children: [
              StatusChip(t.status, reportedTo: t.reportedTo),
              if (t.critical) const TagChip.critical(),
            ]),
            if (t.instruction != null) ...[
              const SizedBox(height: 10),
              Text(t.instruction!, style: RfType.body(size: 14, color: RfColors.textSoft, height: 1.45)),
            ],
            if (!t.canComplete) ...[
              // Lecture seule (ouvert par un lien ou une notification) : le dépôt dit que rien n'est permis ici.
              const SizedBox(height: RfSpace.gap),
              if (!t.canPostpone)
              Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const Icon(Icons.lock_outline, size: 18, color: RfColors.textMuted),
                const SizedBox(width: 8),
                Expanded(child: Text(context.tr('parcours_readonly'), style: RfType.body(size: 14, color: RfColors.textSoft, height: 1.4))),
              ]),
              if (t.doneNote != null || t.reason != null) ...[
                const SizedBox(height: 8),
                Text(t.doneNote ?? context.tr('parcours_reason', {'reason': t.reason}),
                    style: RfType.body(size: 13, color: RfColors.textMuted)),
              ],
            ] else ...[
              const SizedBox(height: RfSpace.gap),
              SectionLabel(context.tr('parcours_done_on')),
              const SizedBox(height: 6),
              Semantics(
                button: true,
                label: '${context.tr('parcours_done_on')} ${parcoursDay(date, lang)}',
                excludeSemantics: true,
                child: Panel(
                  onTap: _pickDate,
                  radius: RfRadii.field,
                  color: RfColors.panel2,
                  borderColor: RfColors.border,
                  padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                  child: Row(children: [
                    Expanded(
                      child: Text(
                        date == today
                            ? context.tr('parcours_done_today', {'date': parcoursDayShort(date, lang)})
                            : parcoursDay(date, lang),
                        style: RfType.body(size: 16, weight: FontWeight.w600, color: RfColors.text),
                      ),
                    ),
                    const Icon(Icons.calendar_today_outlined, size: 20, color: RfColors.cyan),
                  ]),
                ),
              ),
              if (m != null) ...[
                const SizedBox(height: RfSpace.gap),
                TextField(
                  controller: _measure,
                  onChanged: (_) => setState(() {}),
                  keyboardType: const TextInputType.numberWithOptions(decimal: true),
                  inputFormatters: [FilteringTextInputFormatter.allow(RegExp(r'[0-9.,]'))],
                  style: RfType.body(size: 16, color: RfColors.text),
                  decoration: InputDecoration(
                    labelText: m.label,
                    suffixText: m.unit.isEmpty ? null : m.unit,
                    helperText: m.hint,
                    helperMaxLines: 3,
                    errorText: _measureError(context, m),
                  ),
                ),
                if (m.linkLabel != null)
                  Padding(
                    padding: const EdgeInsets.only(top: 6),
                    child: Row(children: [
                      const Icon(Icons.link, size: 16, color: RfColors.textMuted),
                      const SizedBox(width: 6),
                      Expanded(
                        child: Text(context.tr('parcours_done_linked', {'link': m.linkLabel}),
                            style: RfType.body(size: 12, color: RfColors.textMuted)),
                      ),
                    ]),
                  ),
              ],
              const SizedBox(height: RfSpace.gap),
              TextField(
                controller: _note,
                minLines: 2,
                maxLines: 4,
                maxLength: kNoteMaxLength,
                enabled: t.canComplete,
                style: RfType.body(size: 15, color: RfColors.text),
                decoration: InputDecoration(
                  labelText: '${context.tr('parcours_done_observation')} · ${context.tr('parcours_done_optional')}',
                  hintText: t.observationExample,
                ),
              ),
              if (canPhoto) ...[
                const SizedBox(height: RfSpace.gap),
                _photoRow(context),
              ],
            ],
            if (_error != null) ...[
              const SizedBox(height: 12),
              Semantics(
                liveRegion: true,
                child: Row(children: [
                  const Icon(Icons.error_outline, size: 18, color: RfColors.errorText),
                  const SizedBox(width: 8),
                  Expanded(child: Text(_error!, style: RfType.body(size: 13, color: RfColors.errorText))),
                ]),
              ),
            ],
            if (offline && t.canComplete) ...[
              const SizedBox(height: 12),
              Text(context.tr('parcours_done_saved_offline'), style: RfType.body(size: 13, color: RfColors.cyanText)),
            ],
          ],
        ),
      ),
      if (t.canComplete || t.canPostpone)
        Padding(
          padding: const EdgeInsets.fromLTRB(kParcoursGutter, 8, kParcoursGutter, 12),
          child: Column(mainAxisSize: MainAxisSize.min, children: [
            if (t.canComplete)
              PillButton(
                label: context.tr('parcours_done_button'),
                expand: true,
                busy: _busy,
                onPressed: () => _submit(t),
              ),
            if (t.canComplete && t.canPostpone) const SizedBox(height: 4),
            if (t.canPostpone)
              PillButton(
                label: context.tr('parcours_done_postpone'),
                expand: true,
                kind: PillKind.outline,
                bold: false,
                onPressed: () => showPostponeSheet(context, batchId: widget.batchId, task: t, today: today),
              ),
          ]),
        ),
    ]);
  }

  Widget _photoRow(BuildContext context) {
    final added = _photo != null;
    return Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
      Semantics(
        button: true,
        excludeSemantics: true,
        label: added ? context.tr('parcours_done_photo_remove') : context.tr('parcours_done_photo_add'),
        child: Panel(
          dashed: true,
          color: Colors.transparent,
          borderColor: RfColors.border,
          onTap: added ? () => setState(() => _photo = null) : _pickPhoto,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 10),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: RfSpace.minTouch - 20),
            child: Row(children: [
              Icon(added ? Icons.check_circle_outline : Icons.photo_camera_outlined, size: 22, color: RfColors.cyan),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(added ? context.tr('parcours_done_photo_added') : context.tr('parcours_done_photo_add'),
                      style: RfType.body(size: 15, weight: FontWeight.w600, color: RfColors.text)),
                  Text(added ? context.tr('parcours_done_photo_remove') : context.tr('parcours_done_photo_hint'),
                      style: RfType.body(size: 12, color: RfColors.textMuted)),
                ]),
              ),
            ]),
          ),
        ),
      ),
      if (_photoError != null)
        Padding(
          padding: const EdgeInsets.only(top: 6),
          child: Text(_photoError!, style: RfType.body(size: 12, color: RfColors.errorText)),
        ),
    ]);
  }
}
