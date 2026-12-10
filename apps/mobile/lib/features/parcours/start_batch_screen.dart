// M02 — démarrer la bande : date d'arrivée (bornes P-12 : -30 / +90 jours), effectif, aperçu du plan calculé par le
// moteur hors ligne, accès aux réglages et à la situation de départ (ME-PARC-02).
import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/widgets/common.dart';
import 'parcours_models.dart';
import 'parcours_repository.dart';
import 'parcours_widgets.dart';

class StartBatchScreen extends ConsumerStatefulWidget {
  const StartBatchScreen({super.key, required this.batchId, required this.parcoursRef});
  final String batchId;
  final String parcoursRef;

  @override
  ConsumerState<StartBatchScreen> createState() => _StartState();
}

class _StartState extends ConsumerState<StartBatchScreen> {
  late String _date = Dates.today();
  final _count = TextEditingController();
  bool _busy = false;
  bool _tried = false;
  String? _error;

  @override
  void dispose() {
    _count.dispose();
    super.dispose();
  }

  int? get _countValue {
    final n = int.tryParse(_count.text.trim());
    return n != null && n > 0 ? n : null;
  }

  Future<void> _pickDate(StartPreview? p) async {
    final today = Dates.today();
    final min = Dates.addDays(today, p?.minStartOffsetDays ?? -30);
    final max = Dates.addDays(today, p?.maxStartOffsetDays ?? 90);
    final picked = await showDatePicker(
      context: context,
      initialDate: Dates.toLocal(_date) ?? DateTime.now(),
      firstDate: Dates.toLocal(min)!,
      lastDate: Dates.toLocal(max)!,
    );
    if (picked != null) setState(() => _date = Dates.ymd(picked));
  }

  Future<void> _start() async {
    setState(() => _tried = true);
    final n = _countValue;
    if (n == null) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref
          .read(parcoursRepositoryProvider)
          .start(batchId: widget.batchId, ref: widget.parcoursRef, startDate: _date, count: n);
      if (mounted) context.go('/parcours/plan/${widget.batchId}');
    } catch (e) {
      if (mounted) setState(() => _error = refusalMessage(context, e));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) {
    final preview = ref.watch(parcoursPreviewProvider((batchId: widget.batchId, ref: widget.parcoursRef, startDate: _date)));
    final p = preview.valueOrNull;
    final lang = context.lang;
    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          ScreenHeader(
            title: context.tr('parcours_start_title'),
            subtitle: [if (p != null) p.batchLabel, if (p != null) p.parcoursTitle].join(' · '),
          ),
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(kParcoursGutter, 8, kParcoursGutter, 16),
              children: [
                const OfflineStrip(),
                SectionLabel(context.tr('parcours_start_arrival')),
                const SizedBox(height: 6),
                Semantics(
                  button: true,
                  label: '${context.tr('parcours_start_arrival')} ${parcoursDay(_date, lang)}',
                  excludeSemantics: true,
                  child: Panel(
                    onTap: () => _pickDate(p),
                    radius: RfRadii.field,
                    color: RfColors.panel2,
                    borderColor: RfColors.border,
                    padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
                    child: ConstrainedBox(
                      constraints: const BoxConstraints(minHeight: 24),
                      child: Row(children: [
                        Expanded(child: Text(parcoursDay(_date, lang), style: RfType.body(size: 16, weight: FontWeight.w600, color: RfColors.text))),
                        const Icon(Icons.calendar_today_outlined, size: 20, color: RfColors.cyan),
                      ]),
                    ),
                  ),
                ),
                const SizedBox(height: 6),
                Text(context.tr('parcours_start_date_hint'), style: RfType.body(size: 12, color: RfColors.textMuted)),
                const SizedBox(height: RfSpace.gap),
                SectionLabel(context.tr('parcours_start_count')),
                const SizedBox(height: 6),
                TextField(
                  controller: _count,
                  keyboardType: TextInputType.number,
                  inputFormatters: [FilteringTextInputFormatter.digitsOnly],
                  onChanged: (_) => setState(() {}),
                  style: RfType.body(size: 16, color: RfColors.text),
                  decoration: InputDecoration(
                    labelText: context.tr('parcours_start_count'),
                    suffixText: p?.subjectNoun,
                    errorText: _tried && _countValue == null ? context.tr('parcours_start_count_error') : null,
                  ),
                ),
                const SizedBox(height: RfSpace.gap),
                SectionLabel(context.tr('parcours_start_ahead')),
                const SizedBox(height: 8),
                _preview(context, preview, p),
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
                const SizedBox(height: RfSpace.gap),
                PillButton(label: context.tr('parcours_start_go'), expand: true, busy: _busy, onPressed: _start),
                const SizedBox(height: 12),
                if (ref.watch(parcoursAdjustRoutesProvider)) ...[
                  _link(context, Icons.tune, context.tr('parcours_start_settings'), context.tr('parcours_start_settings_sub'),
                    () => context.push('/parcours/settings/${widget.batchId}?tabs=0')),
                  _link(context, Icons.history, context.tr('parcours_start_baseline'), context.tr('parcours_start_baseline_sub'),
                    () => context.push('/parcours/baseline/${widget.batchId}')),
                ],
              ],
            ),
          ),
        ]),
      ),
    );
  }

  Widget _preview(BuildContext context, AsyncValue<StartPreview> value, StartPreview? p) {
    if (p == null) {
      if (value.hasError) {
        return Text(refusalMessage(context, value.error!), style: RfType.body(size: 13, color: RfColors.errorText));
      }
      return const SkeletonList(rows: 2);
    }
    final lang = context.lang;
    final first = p.firstTaskTitle == null
        ? null
        : context.tr('parcours_start_first', {
            'when': p.firstTaskDate == null || p.firstTaskDate == Dates.today()
                ? context.tr('parcours_start_first_today')
                : context.tr('parcours_start_first_on', {'date': parcoursDayShort(p.firstTaskDate!, lang)}),
            'title': p.firstTaskTitle,
          });
    return Panel(
      color: RfColors.panel,
      padding: const EdgeInsets.all(14),
      child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
        Text(context.tr('parcours_start_phases', {'n': p.phaseNames.length, 'names': p.phaseNames.join(', ')}),
            style: RfType.body(size: 14, color: RfColors.text, height: 1.4)),
        const SizedBox(height: 4),
        Text(
          '${context.tr('parcours_start_tasks', {'n': p.taskCount})} ${context.tr('parcours_start_critical', {'n': p.criticalCount})}',
          style: RfType.body(size: 14, weight: FontWeight.w600, color: RfColors.text, height: 1.4),
        ),
        if (first != null) ...[
          const SizedBox(height: 4),
          Text(first, style: RfType.body(size: 13, color: RfColors.textMuted, height: 1.4)),
        ],
      ]),
    );
  }

  Widget _link(BuildContext context, IconData icon, String title, String sub, VoidCallback onTap) {
    return Semantics(
      button: true,
      label: '$title, $sub',
      excludeSemantics: true,
      child: InkWell(
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Row(children: [
              Icon(icon, size: 22, color: RfColors.cyan),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(title, style: RfType.body(size: 15, weight: FontWeight.w600, color: RfColors.text)),
                  Text(sub, style: RfType.body(size: 12, color: RfColors.textMuted)),
                ]),
              ),
              const Icon(Icons.chevron_right, size: 22, color: RfColors.chevron),
            ]),
          ),
        ),
      ),
    );
  }
}
