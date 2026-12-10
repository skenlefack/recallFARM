// M09 — situation de départ « Vos bandes d'avant » (D-17 P-8). Les questions, unités et bornes viennent du formulaire
// `farm_baseline` du pack de la filière : AUCUNE question n'est écrite ici. Réponses de mémoire, facultatives,
// « Je ne sais pas » possible ; les montants sont saisis dans la devise du pack et envoyés en unité mineure.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/widgets/common.dart';
import 'parcours_adjust_models.dart';
import 'parcours_adjust_repository.dart';
import 'parcours_adjust_widgets.dart';
import 'parcours_widgets.dart';

class BaselineScreen extends ConsumerWidget {
  const BaselineScreen({super.key, required this.batchId});
  final String batchId;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final form = ref.watch(parcoursBaselineProvider(batchId));
    return Scaffold(
      body: SafeArea(
        child: form.when(
          data: (f) => _BaselineForm(batchId: batchId, form: f),
          loading: () => Column(children: [
            ScreenHeader(title: context.tr('parcours_base_title')),
            const Padding(padding: EdgeInsets.all(kParcoursGutter), child: SkeletonList(rows: 4)),
          ]),
          error: (e, _) => Column(children: [
            ScreenHeader(title: context.tr('parcours_base_title')),
            Padding(
              padding: const EdgeInsets.all(kParcoursGutter),
              child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                const OfflineStrip(),
                Text(context.tr('parcours_base_error'), style: RfType.body(size: 14, color: RfColors.errorText)),
                const SizedBox(height: 12),
                PillButton(label: context.tr('retry'), onPressed: () => ref.invalidate(parcoursBaselineProvider(batchId))),
              ]),
            ),
          ]),
        ),
      ),
    );
  }
}

class _BaselineForm extends ConsumerStatefulWidget {
  const _BaselineForm({required this.batchId, required this.form});
  final String batchId;
  final BaselineForm form;

  @override
  ConsumerState<_BaselineForm> createState() => _BaselineFormState();
}

class _BaselineFormState extends ConsumerState<_BaselineForm> {
  final _controllers = <String, TextEditingController>{};
  final _unknown = <String, bool>{};
  final _errors = <String, String>{};
  bool _busy = false;
  bool _inited = false;
  String? _error;

  @override
  void didChangeDependencies() {
    super.didChangeDependencies();
    if (_inited) return;
    _inited = true;
    for (final f in widget.form.fields) {
      final money = f.kind == BaselineFieldKind.money;
      _controllers[f.code] = TextEditingController(
        text: f.value == null ? '' : qtyNumber(f.value!, context.lang, minorUnit: f.minorUnit, money: money),
      );
      _unknown[f.code] = f.unknown;
    }
  }

  @override
  void dispose() {
    for (final c in _controllers.values) {
      c.dispose();
    }
    for (final n in _focus.values) {
      n.dispose();
    }
    super.dispose();
  }

  Future<void> _save() async {
    final answers = <String, num?>{};
    final errors = <String, String>{};
    for (final f in widget.form.fields) {
      if (_unknown[f.code] == true) {
        answers[f.code] = null;
        continue;
      }
      final text = _controllers[f.code]!.text.trim();
      if (text.isEmpty) continue;
      final v = parseQuantity(text, money: f.kind == BaselineFieldKind.money, minorUnit: f.minorUnit);
      if (v == null) {
        errors[f.code] = context.tr('parcours_base_not_number');
      } else {
        answers[f.code] = v;
      }
    }
    setState(() {
      _errors
        ..clear()
        ..addAll(errors);
      _error = null;
    });
    if (errors.isNotEmpty) return;
    setState(() => _busy = true);
    BaselineSaveResult res;
    try {
      res = await ref.read(parcoursAdjustRepositoryProvider).saveBaseline(widget.batchId, answers);
    } catch (_) {
      res = const BaselineSaveResult.refused({});
    }
    if (!mounted) return;
    if (res.accepted) {
      ref.invalidate(parcoursBaselineProvider(widget.batchId));
      ref.invalidate(parcoursImpactProvider(widget.batchId));
      showSnack(context, context.tr('parcours_base_saved'));
      _leave();
      return;
    }
    setState(() {
      _busy = false;
      var unknownField = false;
      for (final e in res.fieldErrors.entries) {
        final f = widget.form.fields.where((x) => x.code == e.key).firstOrNull;
        if (f != null) {
          _errors[e.key] = _rangeMessage(f);
        } else {
          unknownField = true;
        }
      }
      // un refus sur un champ que l'écran ne connaît pas ne passe jamais sous silence
      _error = res.fieldErrors.isEmpty || unknownField ? context.tr('parcours_base_not_saved') : null;
    });
  }

  String _rangeMessage(BaselineField f) {
    final money = f.kind == BaselineFieldKind.money;
    if (f.min != null && f.max != null) {
      final lang = context.lang;
      return context.tr('parcours_base_invalid', {
        'min': qtyNumber(f.min!, lang, minorUnit: f.minorUnit, money: money),
        'max': qtyText(f.max!, lang, unit: f.unit, currency: money ? f.currency : null, minorUnit: f.minorUnit),
      });
    }
    return context.tr('parcours_base_out_of_range');
  }

  void _leave() {
    if (context.canPop()) {
      context.pop();
    } else {
      context.go('/parcours/plan/${widget.batchId}');
    }
  }

  @override
  Widget build(BuildContext context) {
    final form = widget.form;
    return Column(children: [
      ScreenHeader(title: context.tr('parcours_base_title'), subtitle: form.subtitle),
      Expanded(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(kParcoursGutter, 4, kParcoursGutter, 16),
          children: [
            const OfflineStrip(),
            Text(context.tr('parcours_base_intro'), style: RfType.body(size: 13, color: RfColors.textMuted, height: 1.45)),
            const SizedBox(height: 8),
            if (form.fields.isEmpty) EmptyState(message: context.tr('parcours_base_empty')),
            for (final f in form.fields) _field(context, f),
            const SizedBox(height: 12),
            Row(children: [
              const Icon(Icons.wifi_off, size: 16, color: RfColors.cyanText),
              const SizedBox(width: 8),
              Expanded(child: hintText(context.tr('parcours_base_offline'))),
            ]),
            if (_error != null) ...[const SizedBox(height: 10), ErrorLine(_error!)],
            const SizedBox(height: RfSpace.gap),
            PillButton(label: context.tr('parcours_base_save'), expand: true, busy: _busy, onPressed: form.fields.isEmpty ? null : _save),
            const SizedBox(height: 8),
            PillButton(label: context.tr('parcours_base_later'), kind: PillKind.outline, bold: false, expand: true, onPressed: _leave),
          ],
        ),
      ),
    ]);
  }

  Widget _field(BuildContext context, BaselineField f) {
    final unknown = _unknown[f.code] == true;
    final money = f.kind == BaselineFieldKind.money;
    final unit = money ? (f.currency ?? '') : f.unit;
    final err = _errors[f.code];
    return Container(
      decoration: settingRowDecoration(),
      padding: const EdgeInsets.symmetric(vertical: 12),
      child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
        Text(f.label, style: RfType.body(size: 15, weight: FontWeight.w500, color: RfColors.text)),
        const SizedBox(height: 8),
        Opacity(
          opacity: unknown ? 0.55 : 1,
          child: QuantityField(
            key: ValueKey('base-${f.code}'),
            controller: _controllers[f.code]!,
            focusNode: _focusFor(f.code),
            unit: unit,
            label: f.label,
            error: err != null,
            decimal: !money || f.minorUnit > 0,
            enabled: !unknown,
          ),
        ),
        if (err != null) ...[const SizedBox(height: 6), ErrorLine(err)],
        if (f.hint != null) ...[const SizedBox(height: 6), hintText(f.hint!)],
        CheckboxRow(
          label: context.tr('parcours_base_unknown'),
          value: unknown,
          onChanged: (v) => setState(() {
            _unknown[f.code] = v;
            if (v) _errors.remove(f.code);
          }),
        ),
      ]),
    );
  }

  final _focus = <String, FocusNode>{};
  FocusNode _focusFor(String code) => _focus.putIfAbsent(code, FocusNode.new);
}

/// « Je ne sais pas » : case à cocher de 48 dp de haut, libellé cliquable.
class CheckboxRow extends StatelessWidget {
  const CheckboxRow({super.key, required this.label, required this.value, required this.onChanged});
  final String label;
  final bool value;
  final ValueChanged<bool> onChanged;

  @override
  Widget build(BuildContext context) {
    return Semantics(
      checked: value,
      inMutuallyExclusiveGroup: false,
      label: label,
      excludeSemantics: true,
      onTap: () => onChanged(!value),
      child: InkWell(
        onTap: () => onChanged(!value),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          child: Row(children: [
            ExcludeSemantics(
              child: SizedBox(
                width: RfSpace.minTouch,
                height: RfSpace.minTouch,
                child: Checkbox(
                  value: value,
                  onChanged: (v) => onChanged(v ?? false),
                  side: const BorderSide(color: RfColors.border, width: 1.5),
                  activeColor: RfColors.lime,
                  checkColor: RfColors.ink,
                ),
              ),
            ),
            Expanded(child: Text(label, style: RfType.body(size: 14, color: RfColors.text))),
          ]),
        ),
      ),
    );
  }
}
