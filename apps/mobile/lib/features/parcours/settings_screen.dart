// M08 — réglages du lot (D-17 P-3, P-11.3, P-11.4, P-12). Pas à pas dans les bornes du parcours, saisie hors bornes
// refusée avec la borne en clair, réglage verrouillé par la coopérative, date de démarrage figée expliquée, fenêtres
// de tâche, rappels (jamais coupables pour une tâche indispensable), journal « ajusté par la ferme » réversible.
// Le moteur Dart (via le dépôt) décide et journalise ; l'écran ne fait qu'afficher et relayer.
import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/widgets/common.dart';
import 'parcours_adjust_models.dart';
import 'parcours_adjust_repository.dart';
import 'parcours_adjust_widgets.dart';
import 'parcours_repository.dart';
import 'parcours_tabs.dart';
import 'parcours_widgets.dart';
import 'start_date_rule.dart';

class SettingsScreen extends ConsumerWidget {
  const SettingsScreen({super.key, required this.batchId});
  final String batchId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final settings = ref.watch(parcoursSettingsProvider(batchId));
    final v = settings.valueOrNull;
    return Scaffold(
      body: SafeArea(
        child: Column(children: [
          ScreenHeader(title: v?.batchTitle ?? context.tr('parcours_set_title'), subtitle: v?.subtitle),
          ParcoursTabs(batchId: batchId, current: ParcoursTab.settings),
          Expanded(
            child: settings.when(
              data: (s) => _Body(batchId: batchId, view: s),
              loading: () => const Padding(padding: EdgeInsets.all(kParcoursGutter), child: SkeletonList(rows: 5)),
              error: (e, _) => Padding(
                padding: const EdgeInsets.all(kParcoursGutter),
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const OfflineStrip(),
                  Text(context.tr('parcours_set_error'), style: RfType.body(size: 14, color: RfColors.errorText)),
                  const SizedBox(height: 12),
                  PillButton(label: context.tr('retry'), onPressed: () => ref.invalidate(parcoursSettingsProvider(batchId))),
                ]),
              ),
            ),
          ),
        ]),
      ),
    );
  }
}

class _Body extends ConsumerStatefulWidget {
  const _Body({required this.batchId, required this.view});
  final String batchId;
  final SettingsView view;

  @override
  ConsumerState<_Body> createState() => _BodyState();
}

class _BodyState extends ConsumerState<_Body> {
  bool _journalOpen = false;
  bool _resetting = false;

  SettingsView get v => widget.view;

  Future<void> _reset() async {
    final ok = await showDialog<bool>(
      context: context,
      builder: (ctx) => AlertDialog(
        backgroundColor: RfColors.panel,
        title: Text(ctx.tr('parcours_reset_title'), style: RfType.title(size: 18, color: RfColors.text)),
        content: Text(ctx.tr('parcours_reset_body'), style: RfType.body(size: 14, color: RfColors.textMuted, height: 1.4)),
        actionsOverflowDirection: VerticalDirection.down,
        actions: [
          PillButton(label: ctx.tr('parcours_reset_confirm'), expand: true, onPressed: () => Navigator.of(ctx).pop(true)),
          PillButton(label: ctx.tr('cancel'), kind: PillKind.outline, bold: false, expand: true, onPressed: () => Navigator.of(ctx).pop(false)),
        ],
      ),
    );
    if (ok != true || !mounted || _resetting) return;
    setState(() => _resetting = true);
    String message;
    try {
      final r = await ref.read(parcoursAdjustRepositoryProvider).resetToParcours(widget.batchId);
      if (!mounted) return;
      message = r.refused == 0
          ? (r.reverted == 1
              ? context.tr('parcours_reset_done_one')
              : context.tr('parcours_reset_done', {'n': r.reverted}))
          : context.tr('parcours_reset_partial', {'n': r.reverted, 'm': r.refused});
    } catch (_) {
      if (!mounted) return;
      message = adjustRefusalMessage(context, 'generic', AdjustScreen.settings);
    }
    if (!mounted) return;
    setState(() => _resetting = false);
    showSnack(context, message);
  }

  @override
  Widget build(BuildContext context) {
    final nothing = v.items.isEmpty && v.windows.isEmpty && v.reminders.isEmpty;
    final adjustableWindows = v.windows;
    return ListView(
      padding: const EdgeInsets.fromLTRB(kParcoursGutter, 4, kParcoursGutter, 24),
      children: [
        const OfflineStrip(),
        Text(context.tr('parcours_set_intro'), style: RfType.body(size: 13, color: RfColors.textMuted, height: 1.45)),
        const SizedBox(height: 8),
        if (nothing) EmptyState(message: context.tr('parcours_set_empty')),
        for (final item in v.items) _ParamRow(key: ValueKey('p-${item.code}'), batchId: widget.batchId, item: item),
        if (adjustableWindows.isNotEmpty) ...[
          const SizedBox(height: RfSpace.gap),
          SectionLabel(context.tr('parcours_win_title')),
          const SizedBox(height: 2),
          hintText(context.tr('parcours_win_intro')),
          for (final w in adjustableWindows) _WindowRow(key: ValueKey('w-${w.code}'), batchId: widget.batchId, item: w),
        ],
        if (v.reminders.isNotEmpty) ...[
          const SizedBox(height: RfSpace.gap),
          SectionLabel(context.tr('parcours_rem_title')),
          for (final r in v.reminders) _ReminderRow(key: ValueKey('r-${r.code}'), batchId: widget.batchId, item: r),
        ],
        const SizedBox(height: 8),
        _LinkRow(
          icon: Icons.add_task,
          title: context.tr('parcours_set_personal'),
          sub: v.personalCount > 0
              ? context.tr('parcours_set_personal_count', {'n': v.personalCount})
              : context.tr('parcours_set_personal_sub'),
          onTap: () => context.push('/parcours/personal/${widget.batchId}'),
        ),
        _journal(context),
        if (v.acceptedChanges > 0)
          Padding(
            padding: const EdgeInsets.only(top: 8),
            child: _LinkRow(
              icon: Icons.restart_alt,
              title: context.tr('parcours_reset'),
              onTap: _resetting ? null : _reset,
            ),
          ),
      ],
    );
  }

  Widget _journal(BuildContext context) {
    final title = context.tr('parcours_journal_title', {'n': v.journal.where((e) => e.accepted).length});
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      _LinkRow(
        icon: Icons.history,
        title: title,
        trailing: Icon(_journalOpen ? Icons.expand_less : Icons.expand_more, size: 22, color: RfColors.chevron),
        expanded: _journalOpen,
        onTap: () => setState(() => _journalOpen = !_journalOpen),
      ),
      if (_journalOpen) ...[
        Padding(padding: const EdgeInsets.only(bottom: 6), child: hintText(context.tr('parcours_journal_sub'))),
        if (v.journal.isEmpty)
          Padding(
            padding: const EdgeInsets.symmetric(vertical: 8),
            child: Text(context.tr('parcours_journal_empty'), style: RfType.body(size: 13, color: RfColors.textMuted)),
          ),
        for (final e in v.journal) _JournalRow(key: ValueKey('j-${e.id}'), batchId: widget.batchId, entry: e),
      ],
    ]);
  }
}

// ---------------------------------------------------------------------------------------------------------------

class _LinkRow extends StatelessWidget {
  const _LinkRow({required this.icon, required this.title, this.sub, this.onTap, this.trailing, this.expanded});
  final IconData icon;
  final String title;
  final String? sub;
  final VoidCallback? onTap;
  final Widget? trailing;
  final bool? expanded;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      button: true,
      expanded: expanded,
      label: sub == null ? title : '$title, $sub',
      excludeSemantics: true,
      child: InkWell(
        onTap: onTap,
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          child: Padding(
            padding: const EdgeInsets.symmetric(vertical: 6),
            child: Row(children: [
              Icon(icon, size: 22, color: RfColors.cyan),
              const SizedBox(width: 12),
              Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text(title, style: RfType.body(size: 14, color: RfColors.text)),
                  if (sub != null) Text(sub!, style: RfType.body(size: 12, color: RfColors.textMuted)),
                ]),
              ),
              trailing ?? const Icon(Icons.chevron_right, size: 22, color: RfColors.chevron),
            ]),
          ),
        ),
      ),
    );
  }
}

/// Valeur non modifiable : contour en pointillés, cadenas, et la raison en clair.
class _StaticValue extends StatelessWidget {
  const _StaticValue({required this.text, required this.icon});
  final String text;
  final IconData icon;

  @override
  Widget build(BuildContext context) {
    return Panel(
      dashed: true,
      color: RfColors.panel2,
      borderColor: RfColors.border,
      radius: RfRadii.field,
      padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
      child: Row(children: [
        Icon(icon, size: 20, color: RfColors.cyanText),
        const SizedBox(width: 10),
        Expanded(child: Text(text, style: RfType.body(size: 16, color: RfColors.text))),
      ]),
    );
  }
}

class _ParamRow extends ConsumerStatefulWidget {
  const _ParamRow({super.key, required this.batchId, required this.item});
  final String batchId;
  final SettingItem item;

  @override
  ConsumerState<_ParamRow> createState() => _ParamRowState();
}

class _ParamRowState extends ConsumerState<_ParamRow> {
  late final TextEditingController _c = TextEditingController();
  late final FocusNode _focus = FocusNode()..addListener(_onFocus);
  String? _error;
  bool _dirty = false;
  bool _busy = false;
  bool _inited = false;
  late ParcoursAdjustRepository _repo;

  SettingItem get item => widget.item;
  bool get _money => item.kind == SettingKind.money;

  String _fmt(num v) => qtyNumber(v, context.lang, minorUnit: item.minorUnit, money: _money);
  String _unit() => _money ? (item.currency ?? '') : item.unit;
  String _text(num v) => qtyText(v, context.lang, unit: item.unit, currency: _money ? item.currency : null, minorUnit: item.minorUnit);

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    _repo = ref.read(parcoursAdjustRepositoryProvider);
    if (!_inited && item.value != null) {
      _c.text = _fmt(item.value!);
      _inited = true;
    }
  }

  @override
  void didUpdateWidget(_ParamRow old) {
    super.didUpdateWidget(old);
    if (old.item.value != item.value && item.value != null && _error == null && !_focus.hasFocus) {
      _c.text = _fmt(item.value!);
    }
  }

  @override
  void dispose() {
    _focus.removeListener(_onFocus);
    // Saisie non validée quittée par la navigation : elle part quand même au moteur, rien ne se perd en silence.
    if (_dirty) {
      final v = parseQuantity(_c.text, money: _money, minorUnit: item.minorUnit);
      if (v != null && v != item.value) {
        unawaited(_repo.setParam(widget.batchId, item.code, v).catchError((_) => const AdjustOutcome.refused('generic')));
      }
    }
    _focus.dispose();
    _c.dispose();
    super.dispose();
  }

  void _onFocus() {
    if (!_focus.hasFocus && _dirty) _submitText(_c.text);
  }

  Future<void> _submitText(String raw) async {
    _dirty = false;
    final v = parseQuantity(raw, money: _money, minorUnit: item.minorUnit);
    if (v == null) {
      setState(() => _error = context.tr('parcours_set_not_number'));
      return;
    }
    await _commit(v);
  }

  Future<void> _step(int dir) async {
    final cur = parseQuantity(_c.text, money: _money, minorUnit: item.minorUnit) ?? item.value;
    if (cur == null) return;
    await _commit(cur + dir * item.step);
  }

  Future<void> _commit(num value) async {
    if (_busy) return;
    setState(() => _busy = true);
    AdjustOutcome out;
    try {
      out = await ref.read(parcoursAdjustRepositoryProvider).setParam(widget.batchId, item.code, value);
    } catch (_) {
      out = const AdjustOutcome.refused('generic');
    }
    if (!mounted) return;
    setState(() {
      _busy = false;
      _c.text = _fmt(value);
      _error = out.accepted ? null : _refusal(value, out.reason);
    });
  }

  String _refusal(num v, String? reason) {
    if (reason == 'hors_bornes') {
      final lang = context.lang;
      if (item.max != null && v > item.max!) {
        return context.tr('parcours_set_too_high', {'max': qtyText(item.max!, lang, unit: item.unit, currency: _money ? item.currency : null, minorUnit: item.minorUnit)});
      }
      if (item.min != null && v < item.min!) {
        return context.tr('parcours_set_too_low', {'min': qtyText(item.min!, lang, unit: item.unit, currency: _money ? item.currency : null, minorUnit: item.minorUnit)});
      }
    }
    return adjustRefusalMessage(context, reason, AdjustScreen.settings);
  }

  Future<void> _pickDate() async {
    final today = ref.read(parcoursTodayProvider);
    final cur = item.dateValue ?? today;
    final first = Dates.toLocal(item.minDate ?? Dates.addDays(cur, -30))!;
    final last = Dates.toLocal(item.maxDate ?? Dates.addDays(cur, 90))!;
    final initial = Dates.toLocal(cur)!;
    final picked = await showDatePicker(
      context: context,
      initialDate: initial.isBefore(first) ? first : (initial.isAfter(last) ? last : initial),
      firstDate: first,
      lastDate: last,
    );
    if (picked == null || !mounted) return;
    final date = Dates.ymd(picked);
    if (date == item.dateValue) return;
    AdjustOutcome out;
    try {
      // Avancer la date peut fermer des fenêtres ouvertes : on l'annonce AVANT de valider (Q-PARC-21).
      final preview = await ref.read(parcoursAdjustRepositoryProvider).previewStartDate(widget.batchId, date);
      if (!mounted) return;
      if (preview.closingTasks.isNotEmpty) {
        final ok = await showDialog<bool>(
          context: context,
          builder: (ctx) => AlertDialog(
            backgroundColor: RfColors.panel,
            title: Text(ctx.tr('parcours_date_confirm_title'), style: RfType.title(size: 18, color: RfColors.text)),
            content: SingleChildScrollView(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                Text(ctx.tr('parcours_date_confirm_body', {'date': parcoursDay(date, ctx.lang)}),
                    style: RfType.body(size: 14, color: RfColors.textMuted, height: 1.4)),
                const SizedBox(height: 8),
                for (final t in preview.closingTasks)
                  Padding(padding: const EdgeInsets.only(bottom: 4), child: Text('• $t', style: RfType.body(size: 14, color: RfColors.text))),
              ]),
            ),
            actionsOverflowDirection: VerticalDirection.down,
            actions: [
              PillButton(label: ctx.tr('parcours_date_confirm_ok'), expand: true, onPressed: () => Navigator.of(ctx).pop(true)),
              PillButton(label: ctx.tr('cancel'), kind: PillKind.outline, bold: false, expand: true, onPressed: () => Navigator.of(ctx).pop(false)),
            ],
          ),
        );
        if (ok != true || !mounted) return;
      }
      out = await ref.read(parcoursAdjustRepositoryProvider).setStartDate(widget.batchId, date);
    } catch (_) {
      out = const AdjustOutcome.refused('generic');
    }
    if (!mounted) return;
    setState(() => _error = out.accepted
        ? null
        : (out.reason == 'hors_bornes' && item.minDate != null && item.maxDate != null
            ? context.tr('parcours_set_date_out', {
                'min': parcoursDayShort(item.minDate!, context.lang),
                'max': parcoursDayShort(item.maxDate!, context.lang),
              })
            : adjustRefusalMessage(context, out.reason, AdjustScreen.settings)));
  }

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    var access = item.access;
    var freeze = StartDateFreeze.none;
    if (item.kind == SettingKind.date) {
      freeze = startDateFreeze(hasRealisation: item.hasRealisation);
      if (freeze != StartDateFreeze.none) access = SettingAccess.frozen;
    }
    final valueText = item.kind == SettingKind.date
        ? (item.dateValue == null ? '—' : parcoursDay(item.dateValue!, lang))
        : (item.value == null ? '—' : _text(item.value!));
    final Widget control;
    final String note;
    switch (access) {
      case SettingAccess.lockedByOrg:
        control = _StaticValue(text: valueText, icon: Icons.lock_outline);
        note = item.lockedBy == null
            ? context.tr('parcours_set_locked')
            : context.tr('parcours_set_locked_by', {'name': item.lockedBy});
      case SettingAccess.frozen:
        control = _StaticValue(text: valueText, icon: Icons.lock_clock);
        note = context.tr('parcours_set_frozen_realisation');
      case SettingAccess.fixed:
        control = _StaticValue(text: valueText, icon: Icons.lock_outline);
        note = context.tr('parcours_set_fixed');
      case SettingAccess.adjustable:
        if (item.kind == SettingKind.date) {
          control = Semantics(
            button: true,
            label: '${item.label} $valueText',
            excludeSemantics: true,
            child: Panel(
              onTap: _pickDate,
              color: RfColors.panel,
              borderColor: _error != null ? RfColors.errorText : RfColors.border,
              radius: RfRadii.field,
              padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
              child: Row(children: [
                Expanded(child: Text(valueText, style: RfType.body(size: 16, weight: FontWeight.w600, color: RfColors.text))),
                const Icon(Icons.calendar_today_outlined, size: 20, color: RfColors.cyan),
              ]),
            ),
          );
          note = item.minDate != null && item.maxDate != null
              ? context.tr('parcours_set_date_between', {
                  'min': parcoursDayShort(item.minDate!, lang),
                  'max': parcoursDayShort(item.maxDate!, lang),
                })
              : '';
        } else {
          control = Row(children: [
            StepButton(plus: false, label: context.tr('parcours_set_minus', {'label': item.label}), onPressed: _busy ? null : () => _step(-1)),
            const SizedBox(width: 8),
            Expanded(
              child: Semantics(
                label: item.label,
                textField: true,
                child: QuantityField(
                  controller: _c,
                  focusNode: _focus,
                  unit: _unit(),
                  label: item.label,
                  error: _error != null,
                  decimal: _money ? item.minorUnit > 0 : item.step is! int,
                  onChanged: (_) => _dirty = true,
                  onSubmitted: _submitText,
                ),
              ),
            ),
            const SizedBox(width: 8),
            StepButton(plus: true, label: context.tr('parcours_set_plus', {'label': item.label}), onPressed: _busy ? null : () => _step(1)),
          ]);
          note = _range(context);
        }
    }
    return Container(
      decoration: settingRowDecoration(),
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(item.label, style: RfType.body(size: 15, weight: FontWeight.w500, color: RfColors.text)),
        if (item.adjusted && access == SettingAccess.adjustable)
          const Padding(padding: EdgeInsets.only(top: 6), child: Align(alignment: Alignment.centerLeft, child: AdjustedTag())),
        const SizedBox(height: 6),
        control,
        if (_error != null) ...[const SizedBox(height: 6), ErrorLine(_error!)],
        if (note.isNotEmpty) ...[const SizedBox(height: 6), hintText(note)],
      ]),
    );
  }

  String _range(BuildContext context) {
    if (item.min == null || item.max == null) return '';
    final lang = context.lang;
    final cur = _money ? item.currency : null;
    final min = _money ? qtyNumber(item.min!, lang, minorUnit: item.minorUnit, money: true) : qtyNumber(item.min!, lang);
    final max = qtyText(item.max!, lang, unit: item.unit, currency: cur, minorUnit: item.minorUnit);
    if (item.adjusted && item.defaultValue != null && !_money) {
      return context.tr('parcours_set_between_default', {
        'min': min,
        'max': max,
        'default': qtyNumber(item.defaultValue!, lang),
      });
    }
    return context.tr('parcours_set_between', {'min': min, 'max': max});
  }
}

// ---------------------------------------------------------------------------------------------------------------

class _WindowRow extends ConsumerWidget {
  const _WindowRow({super.key, required this.batchId, required this.item});
  final String batchId;
  final TaskWindowItem item;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final value = context.tr('parcours_win_value', {'before': item.beforeDays, 'after': item.afterDays});
    final fixed = !item.adjustable || item.critical;
    final note = fixed
        ? context.tr(item.critical ? 'parcours_win_fixed_critical' : 'parcours_win_fixed')
        : null;
    return Semantics(
      button: !fixed,
      label: [item.title, value, if (note != null) note].join(', '),
      excludeSemantics: true,
      child: InkWell(
        onTap: fixed
            ? null
            : () => showModalBottomSheet<void>(
                  context: context,
                  isScrollControlled: true,
                  backgroundColor: RfColors.panel,
                  showDragHandle: true,
                  shape: const RoundedRectangleBorder(borderRadius: BorderRadius.vertical(top: Radius.circular(RfRadii.hero))),
                  builder: (_) => _WindowSheet(batchId: batchId, item: item),
                ),
        child: Container(
          decoration: settingRowDecoration(),
          constraints: const BoxConstraints(minHeight: 56),
          padding: const EdgeInsets.symmetric(vertical: 8),
          child: Row(children: [
            Expanded(
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                Text(item.title, style: RfType.body(size: 15, color: RfColors.text)),
                hintText(value),
                if (note != null) hintText(note),
                if (item.adjusted && !fixed)
                  const Padding(padding: EdgeInsets.only(top: 4), child: AdjustedTag()),
              ]),
            ),
            Icon(fixed ? Icons.lock_outline : Icons.edit_outlined, size: 20, color: fixed ? RfColors.cyanText : RfColors.cyan),
          ]),
        ),
      ),
    );
  }
}

class _WindowSheet extends ConsumerStatefulWidget {
  const _WindowSheet({required this.batchId, required this.item});
  final String batchId;
  final TaskWindowItem item;

  @override
  ConsumerState<_WindowSheet> createState() => _WindowSheetState();
}

class _WindowSheetState extends ConsumerState<_WindowSheet> {
  late int _before = widget.item.beforeDays;
  late int _after = widget.item.afterDays;
  String? _error;
  bool _busy = false;

  Future<void> _save() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    AdjustOutcome out;
    try {
      out = await ref
          .read(parcoursAdjustRepositoryProvider)
          .setWindow(widget.batchId, widget.item.code, beforeDays: _before, afterDays: _after);
    } catch (_) {
      out = const AdjustOutcome.refused('generic');
    }
    if (!mounted) return;
    if (out.accepted) {
      Navigator.of(context).pop();
    } else {
      setState(() {
        _busy = false;
        _error = adjustRefusalMessage(context, out.reason, AdjustScreen.settings);
      });
    }
  }

  Widget _stepper(String label, int value, int max, ValueChanged<int> onChanged) {
    return Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
      Text(label, style: RfType.body(size: 14, weight: FontWeight.w500, color: RfColors.text)),
      const SizedBox(height: 6),
      Row(children: [
        StepButton(plus: false, label: context.tr('parcours_set_minus', {'label': label}), onPressed: value > 0 ? () => onChanged(value - 1) : null),
        const SizedBox(width: 8),
        Expanded(
          child: Container(
            constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
            alignment: Alignment.center,
            decoration: BoxDecoration(
              color: RfColors.panel2,
              borderRadius: BorderRadius.circular(RfRadii.field),
              border: Border.all(color: RfColors.border),
            ),
            child: Text(context.tr('parcours_win_days', {'n': value}), style: RfType.body(size: 17, weight: FontWeight.w600, color: RfColors.text)),
          ),
        ),
        const SizedBox(width: 8),
        StepButton(plus: true, label: context.tr('parcours_set_plus', {'label': label}), onPressed: value < max ? () => onChanged(value + 1) : null),
      ]),
      const SizedBox(height: 4),
      hintText(context.tr('parcours_win_max', {'max': max})),
    ]);
  }

  @override
  Widget build(BuildContext context) {
    final it = widget.item;
    return SafeArea(
      child: SingleChildScrollView(
        padding: EdgeInsets.fromLTRB(kParcoursGutter, 0, kParcoursGutter, 16 + MediaQuery.of(context).viewInsets.bottom),
        child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, mainAxisSize: MainAxisSize.min, children: [
          Semantics(header: true, child: Text(context.tr('parcours_win_sheet_title', {'title': it.title}), style: RfType.title(size: 18, color: RfColors.text))),
          const SizedBox(height: 14),
          _stepper(context.tr('parcours_win_before'), _before, it.maxBefore, (v) => setState(() => _before = v)),
          const SizedBox(height: 14),
          _stepper(context.tr('parcours_win_after'), _after, it.maxAfter, (v) => setState(() => _after = v)),
          if (_error != null) ...[const SizedBox(height: 10), ErrorLine(_error!)],
          const SizedBox(height: 16),
          PillButton(label: context.tr('save'), expand: true, busy: _busy, onPressed: _save),
        ]),
      ),
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------

class _ReminderRow extends ConsumerStatefulWidget {
  const _ReminderRow({super.key, required this.batchId, required this.item});
  final String batchId;
  final ReminderItem item;

  @override
  ConsumerState<_ReminderRow> createState() => _ReminderRowState();
}

class _ReminderRowState extends ConsumerState<_ReminderRow> {
  String? _error;

  Future<void> _toggle(bool on) async {
    AdjustOutcome out;
    try {
      out = await ref.read(parcoursAdjustRepositoryProvider).setReminder(widget.batchId, widget.item.code, on);
    } catch (_) {
      out = const AdjustOutcome.refused('generic');
    }
    if (!mounted) return;
    setState(() => _error = out.accepted ? null : adjustRefusalMessage(context, out.reason, AdjustScreen.settings));
  }

  @override
  Widget build(BuildContext context) {
    final it = widget.item;
    final detail = it.canDisable ? it.detail : context.tr('parcours_rem_always');
    return Container(
      decoration: settingRowDecoration(),
      padding: const EdgeInsets.symmetric(vertical: 6),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        ConstrainedBox(
          constraints: const BoxConstraints(minHeight: 56),
          child: Semantics(
            container: true,
            toggled: it.enabled,
            enabled: it.canDisable,
            label: '${it.title}, $detail',
            excludeSemantics: true,
            onTap: it.canDisable ? () => _toggle(!it.enabled) : null,
            child: InkWell(
              onTap: it.canDisable ? () => _toggle(!it.enabled) : null,
              child: Row(children: [
                Expanded(
                  child: Column(crossAxisAlignment: CrossAxisAlignment.start, mainAxisSize: MainAxisSize.min, children: [
                    Text(it.title, style: RfType.body(size: 15, color: RfColors.text)),
                    hintText(detail),
                  ]),
                ),
                const SizedBox(width: 12),
                if (!it.canDisable) const Padding(padding: EdgeInsets.only(right: 8), child: Icon(Icons.lock_outline, size: 18, color: RfColors.cyanText)),
                ExcludeSemantics(
                  child: Opacity(
                    opacity: it.canDisable ? 1 : 0.55,
                    child: Switch(
                      value: it.enabled,
                      onChanged: it.canDisable ? _toggle : null,
                      trackColor: WidgetStateProperty.resolveWith(
                          (st) => st.contains(WidgetState.selected) ? RfColors.lime : RfColors.panel2),
                      thumbColor: WidgetStateProperty.resolveWith(
                          (st) => st.contains(WidgetState.selected) ? RfColors.ink : RfColors.textMuted),
                      materialTapTargetSize: MaterialTapTargetSize.padded,
                    ),
                  ),
                ),
              ]),
            ),
          ),
        ),
        if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 6), child: ErrorLine(_error!)),
      ]),
    );
  }
}

// ---------------------------------------------------------------------------------------------------------------

class _JournalRow extends ConsumerStatefulWidget {
  const _JournalRow({super.key, required this.batchId, required this.entry});
  final String batchId;
  final JournalEntryView entry;

  @override
  ConsumerState<_JournalRow> createState() => _JournalRowState();
}

class _JournalRowState extends ConsumerState<_JournalRow> {
  String? _error;
  bool _busy = false;

  static String _typeKey(AdjustType t) => switch (t) {
        AdjustType.param => 'param',
        AdjustType.startDate => 'start_date',
        AdjustType.taskWindow => 'task_window',
        AdjustType.taskAdd => 'task_add',
        AdjustType.taskRemove => 'task_remove',
        AdjustType.reminderOff => 'reminder_off',
        AdjustType.reminderOn => 'reminder_on',
        AdjustType.milestone => 'milestone',
        AdjustType.revert => 'revert',
      };

  Future<void> _undo() async {
    setState(() => _busy = true);
    AdjustOutcome out;
    try {
      out = await ref.read(parcoursAdjustRepositoryProvider).revert(widget.batchId, widget.entry.id);
    } catch (_) {
      out = const AdjustOutcome.refused('generic');
    }
    if (!mounted) return;
    setState(() {
      _busy = false;
      _error = out.accepted ? null : adjustRefusalMessage(context, out.reason, AdjustScreen.settings);
    });
  }

  @override
  Widget build(BuildContext context) {
    final e = widget.entry;
    final summary = context.tr('parcours_journal_${_typeKey(e.type)}', {
      'label': e.label,
      'from': e.fromText ?? '—',
      'to': e.toText ?? '—',
    });
    final status = !e.accepted
        ? context.tr('parcours_journal_refused')
        : (e.reverted ? context.tr('parcours_journal_reverted') : null);
    return Container(
      decoration: settingRowDecoration(),
      padding: const EdgeInsets.symmetric(vertical: 8),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          Icon(e.accepted ? Icons.edit_outlined : Icons.block, size: 18, color: e.accepted ? RfColors.cyan : RfColors.errorText),
          const SizedBox(width: 10),
          Expanded(
            child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Text(summary, style: RfType.body(size: 14, color: RfColors.text, height: 1.35)),
              hintText([parcoursDay(e.date, context.lang), if (status != null) status].join(' · ')),
              if (!e.accepted && e.reason != null) hintText(adjustRefusalMessage(context, e.reason, AdjustScreen.settings)),
            ]),
          ),
        ]),
        if (e.canRevert && e.accepted && !e.reverted)
          Align(
            alignment: Alignment.centerLeft,
            child: TextButton.icon(
              onPressed: _busy ? null : _undo,
              style: TextButton.styleFrom(minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch), foregroundColor: RfColors.cyan),
              icon: const Icon(Icons.undo, size: 18),
              label: Text(context.tr('parcours_journal_undo'), style: RfType.body(size: 14, weight: FontWeight.w600, color: RfColors.cyan)),
            ),
          ),
        if (_error != null) Padding(padding: const EdgeInsets.only(bottom: 4), child: ErrorLine(_error!)),
      ]),
    );
  }
}
