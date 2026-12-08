import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/dates.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import '../access/access.dart';
import '../business_day.dart';

const kPaymentMethods = ['orange_money', 'mtn_momo', 'especes', 'credit'];

/// List page layout: header, CTA, rows. In read-only (ME-01) the banner is shown and the CTA (an entry) is inactive.
class SimpleListPage extends ConsumerWidget {
  const SimpleListPage({
    super.key,
    required this.title,
    this.subtitle,
    required this.ctaLabel,
    required this.onCta,
    required this.children,
    this.summary,
  });

  final String title;
  final String? subtitle;
  final String ctaLabel;
  final VoidCallback onCta;
  final List<Widget> children;
  final Widget? summary;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final locked = ref.watch(writeLockedProvider);
    return Scaffold(
      body: SafeArea(
        child: Column(
          children: [
            ScreenHeader(title: title, subtitle: subtitle),
            Expanded(
              child: ListView(
                padding: const EdgeInsets.fromLTRB(RfSpace.gutter, 8, RfSpace.gutter, 24),
                children: [
                  const AccessBanner(padding: EdgeInsets.only(bottom: 12)),
                  PillButton(label: ctaLabel, expand: true, onPressed: locked ? null : onCta),
                  if (summary != null) ...[const SizedBox(height: RfSpace.gap), summary!],
                  const SizedBox(height: RfSpace.gap),
                  ...children,
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}

/// Form page layout: header, scrollable fields, save button + offline hint. In read-only (ME-01) the read-only banner
/// is shown on top and the save button is inactive.
class SimpleFormPage extends ConsumerWidget {
  const SimpleFormPage({
    super.key,
    required this.title,
    required this.children,
    required this.onSave,
    this.busy = false,
    this.formKey,
  });

  final String title;
  final List<Widget> children;
  final VoidCallback? onSave;
  final bool busy;
  final GlobalKey<FormState>? formKey;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final locked = ref.watch(writeLockedProvider);
    return Scaffold(
      body: SafeArea(
        child: Form(
          key: formKey,
          child: Column(
            children: [
              ScreenHeader(title: title, close: true),
              Expanded(
                child: ListView(
                  padding: const EdgeInsets.fromLTRB(RfSpace.gutter, 12, RfSpace.gutter, 24),
                  children: [
                    const AccessBanner(showTrial: false, padding: EdgeInsets.only(bottom: 14)),
                    for (var i = 0; i < children.length; i++) ...[
                      if (i > 0) const SizedBox(height: 14),
                      children[i],
                    ],
                  ],
                ),
              ),
              Padding(
                padding: const EdgeInsets.fromLTRB(RfSpace.gutter, 8, RfSpace.gutter, 20),
                child: Column(
                  crossAxisAlignment: CrossAxisAlignment.stretch,
                  children: [
                    PillButton(
                      label: context.tr('save'),
                      fontSize: 16,
                      padding: const EdgeInsets.all(16),
                      busy: busy,
                      onPressed: locked ? null : onSave,
                    ),
                    const SizedBox(height: 8),
                    if (locked)
                      const WriteLockedHint()
                    else
                      Text(context.tr('saved_offline_hint'),
                          textAlign: TextAlign.center, style: RfType.body(size: 12, color: RfColors.textMuted)),
                  ],
                ),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Date picker field returning `YYYY-MM-DD`.
class DateFieldTile extends StatelessWidget {
  const DateFieldTile({super.key, required this.label, required this.value, required this.onChanged, this.future = false});
  final String label;
  final String? value;
  final ValueChanged<String> onChanged;
  final bool future;

  @override
  Widget build(BuildContext context) {
    return InkWell(
      borderRadius: BorderRadius.circular(RfRadii.field),
      onTap: () async {
        final first = DateTime(2000);
        final last = future ? businessDay().add(const Duration(days: 365 * 5)) : businessDay();
        final picked = await showDatePicker(
          context: context,
          initialDate: inBounds(Dates.toLocal(value) ?? businessDay(), first, last),
          firstDate: first,
          lastDate: last,
        );
        if (picked != null) onChanged(Dates.ymd(picked));
      },
      child: InputDecorator(
        decoration: InputDecoration(labelText: label),
        child: Text(value == null ? context.tr('choose_date') : Fmt.date(value, context.lang),
            style: RfType.mono(size: 15, color: value == null ? RfColors.textMuted : RfColors.text)),
      ),
    );
  }
}

/// Simple dropdown with i18n labels.
class LabeledDropdown extends StatelessWidget {
  const LabeledDropdown({
    super.key,
    required this.label,
    required this.value,
    required this.options,
    required this.optionLabel,
    required this.onChanged,
  });

  final String label;
  final String? value;
  final List<String> options;
  final String Function(String) optionLabel;
  final ValueChanged<String?>? onChanged; // null: locked

  @override
  Widget build(BuildContext context) {
    return DropdownButtonFormField<String>(
      initialValue: options.contains(value) ? value : null,
      isExpanded: true,
      dropdownColor: RfColors.panel,
      decoration: InputDecoration(labelText: label),
      items: [for (final o in options) DropdownMenuItem(value: o, child: Text(optionLabel(o)))],
      onChanged: onChanged,
    );
  }
}

double? parseAmount(String s) {
  final t = s.replaceAll(RegExp(r'[\s  ]'), '').replaceAll(',', '.');
  return t.isEmpty ? null : double.tryParse(t);
}
