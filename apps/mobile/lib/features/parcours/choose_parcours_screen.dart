// M01 / M11 — choix du parcours à l'ouverture d'un lot (D-17 P-2, P-13). Catalogue, difficulté, marge « ≈ » aux
// prix moyens du pays, « Validé par ». États : chargement, aucun parcours, pas encore reçus, erreur.
import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/widgets/common.dart';
import 'parcours_models.dart';
import 'parcours_repository.dart';
import 'parcours_widgets.dart';

class ChooseParcoursScreen extends ConsumerStatefulWidget {
  const ChooseParcoursScreen({super.key, required this.batchId});
  final String batchId;

  @override
  ConsumerState<ChooseParcoursScreen> createState() => _ChooseState();
}

class _ChooseState extends ConsumerState<ChooseParcoursScreen> {
  String? _selected;
  bool _busy = false;
  String? _error;

  Future<void> _withoutParcours() async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await ref.read(parcoursRepositoryProvider).skip(widget.batchId);
      if (mounted) context.go('/livestock/batch/${widget.batchId}');
    } catch (e) {
      if (mounted) setState(() => _error = refusalMessage(context, e, RefusalScreen.choose));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Widget _errorLine(BuildContext context) => _error == null
      ? const SizedBox.shrink()
      : Padding(
          padding: const EdgeInsets.only(bottom: 8),
          child: Semantics(
            liveRegion: true,
            child: Row(children: [
              const Icon(Icons.error_outline, size: 18, color: RfColors.errorText),
              const SizedBox(width: 8),
              Expanded(child: Text(_error!, style: RfType.body(size: 13, color: RfColors.errorText))),
            ]),
          ),
        );

  @override
  Widget build(BuildContext context) {
    final catalogue = ref.watch(parcoursCatalogueProvider(widget.batchId));
    return Scaffold(
      body: SafeArea(
        child: catalogue.when(
          data: (view) => _body(context, view),
          loading: () => const Padding(padding: EdgeInsets.all(kParcoursGutter), child: SkeletonList()),
          // Jamais l'exception brute : un message humain et « Réessayer ».
          error: (_, __) => _stateView(
            ScreenHeader(title: context.tr('parcours_choose_title')),
            Icons.error_outline,
            context.tr('parcours_choose_title'),
            context.tr('parcours_choose_error'),
            PillButton(
                label: context.tr('retry'),
                expand: true,
                onPressed: () => ref.invalidate(parcoursCatalogueProvider(widget.batchId))),
          ),
        ),
      ),
    );
  }

  Widget _body(BuildContext context, CatalogueView view) {
    final header = ScreenHeader(title: context.tr('parcours_choose_title'), subtitle: view.batchLabel.isEmpty ? null : view.batchLabel);
    switch (view.status) {
      case CatalogueStatus.empty:
        return _stateView(
          header,
          Icons.info_outline,
          context.tr('parcours_empty_title'),
          context.tr('parcours_empty_body'),
          PillButton(
              label: context.tr('parcours_choose_without_lot'), expand: true, kind: PillKind.lime, busy: _busy, onPressed: _withoutParcours),
        );
      case CatalogueStatus.notReceived:
        return _stateView(
          header,
          Icons.cloud_download_outlined,
          context.tr('parcours_notreceived_title'),
          context.tr('parcours_notreceived_body'),
          Column(children: [
            PillButton(
                label: context.tr('retry'),
                expand: true,
                kind: PillKind.lime,
                onPressed: () => ref.invalidate(parcoursCatalogueProvider(widget.batchId))),
            const SizedBox(height: 8),
            PillButton(
                label: context.tr('parcours_choose_without_lot'), expand: true, kind: PillKind.outline, onPressed: _withoutParcours),
          ]),
        );
      case CatalogueStatus.ok:
        final selected = _selected ?? (view.options.isEmpty ? null : view.options.first.ref);
        return Column(children: [
          header,
          Expanded(
            child: ListView(
              padding: const EdgeInsets.fromLTRB(kParcoursGutter, 4, kParcoursGutter, 16),
              children: [
                const OfflineStrip(),
                Text(context.tr('parcours_choose_intro'), style: RfType.body(size: 14, color: RfColors.textMuted, height: 1.4)),
                const SizedBox(height: RfSpace.gap),
                SectionLabel(context.tr('parcours_choose_offered')),
                const SizedBox(height: 8),
                RadioGroupLike(
                  children: [
                    for (final o in view.options)
                      Padding(
                        padding: const EdgeInsets.only(bottom: 10),
                        child: _OptionCard(option: o, selected: o.ref == selected, onTap: () => setState(() => _selected = o.ref)),
                      ),
                  ],
                ),
                if (view.options.any((o) => o.marginMinor != null && o.marginBasisCountryAverage))
                  Padding(
                    padding: const EdgeInsets.only(top: 4),
                    child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                      const Icon(Icons.info_outline, size: 16, color: RfColors.textMuted),
                      const SizedBox(width: 8),
                      Expanded(child: Text(context.tr('parcours_margin_note', {'basis': context.tr('parcours_marge_prix_moyens_pays')}), style: RfType.body(size: 12, color: RfColors.textMuted, height: 1.4))),
                    ]),
                  ),
              ],
            ),
          ),
          Padding(
            padding: const EdgeInsets.fromLTRB(kParcoursGutter, 8, kParcoursGutter, 12),
            child: Column(mainAxisSize: MainAxisSize.min, children: [
              PillButton(
                label: context.tr('parcours_choose_continue'),
                expand: true,
                onPressed: selected == null
                    ? null
                    : () {
                        final o = view.options.firstWhere((o) => o.ref == selected);
                        context.push('/parcours/start/${widget.batchId}'
                            '?ref=${Uri.encodeQueryComponent(selected)}&anchor=${o.anchor.name}');
                      },
              ),
              const SizedBox(height: 4),
              _errorLine(context),
              PillButton(
                label: context.tr('parcours_choose_without'),
                expand: true,
                kind: PillKind.outline,
                bold: false,
                busy: _busy,
                onPressed: _withoutParcours,
              ),
            ]),
          ),
        ]);
    }
  }

  Widget _stateView(Widget header, IconData icon, String title, String body, Widget action) {
    return Column(children: [
      header,
      Expanded(
        child: ListView(
          padding: const EdgeInsets.fromLTRB(kParcoursGutter, 16, kParcoursGutter, 16),
          children: [
            const OfflineStrip(),
            Panel(
              dashed: true,
              color: Colors.transparent,
              borderColor: RfColors.border,
              padding: const EdgeInsets.all(16),
              child: Column(children: [
                Icon(icon, size: 28, color: RfColors.cyan),
                const SizedBox(height: 10),
                Semantics(header: true, child: Text(title, textAlign: TextAlign.center, style: RfType.title(size: 18, color: RfColors.text))),
                const SizedBox(height: 8),
                Text(body, textAlign: TextAlign.center, style: RfType.body(size: 14, color: RfColors.textMuted, height: 1.4)),
                const SizedBox(height: 16),
                _errorLine(context),
                action,
              ]),
            ),
          ],
        ),
      ),
    ]);
  }
}

/// Groupe pour lecteurs d'écran : une seule option choisie à la fois.
class RadioGroupLike extends StatelessWidget {
  const RadioGroupLike({super.key, required this.children});
  final List<Widget> children;

  @override
  Widget build(BuildContext context) => Semantics(container: true, child: Column(children: children));
}

class _OptionCard extends StatelessWidget {
  const _OptionCard({required this.option, required this.selected, required this.onTap});
  final ParcoursOption option;
  final bool selected;
  final VoidCallback onTap;

  String _validated(BuildContext context, ValidatedBy v) {
    final q = context.tr('parcours_quality_${v.quality.name}');
    if (v.name != null) return context.tr('parcours_validated_by', {'name': v.name, 'quality': q});
    // Sans accord de diffusion : la qualité seule (P-13).
    return context.tr('parcours_validated_by_quality', {'quality': context.tr('parcours_quality_${v.quality.name}_a')});
  }

  Widget _line(BuildContext context, String label, String value) => Padding(
        padding: const EdgeInsets.only(top: 4),
        child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
          SizedBox(width: 96, child: Text(label, style: RfType.body(size: 13, color: RfColors.textMuted))),
          Expanded(child: Text(value, style: RfType.body(size: 14, weight: FontWeight.w600, color: RfColors.text))),
        ]),
      );

  @override
  Widget build(BuildContext context) {
    final lang = context.lang;
    final o = option;
    final amount = o.marginMinor == null || o.currency == null
        ? null
        : parcoursMoney(o.marginMinor!, o.currency!, o.currencyMinorUnit ?? 0, lang);
    final margin = amount == null
        ? null
        : o.subjectNoun.isEmpty
            ? context.tr('parcours_margin_value_plain', {'amount': amount})
            : context.tr('parcours_margin_value', {'amount': amount, 'noun': o.subjectNoun});
    final source = o.isOrg ? o.orgName! : context.tr('parcours_source_recallfarm');
    final orgTag = o.isOrg ? context.tr(o.orgAdapted ? 'parcours_source_org_adapted' : 'parcours_source_org') : null;
    final semanticsLabel = [
      o.title,
      source,
      if (orgTag != null) orgTag,
      '${context.tr('parcours_duration')} ${context.tr('parcours_duration_days', {'n': o.durationDays})}',
      if (margin != null) '${context.tr('parcours_margin')} $margin',
      if (o.difficulty != null) '${context.tr('parcours_difficulty')} ${context.tr('parcours_difficulty_${o.difficulty!.name}')}',
      if (o.validatedBy != null) _validated(context, o.validatedBy!),
    ].join(', ');
    return Semantics(
      inMutuallyExclusiveGroup: true,
      checked: selected,
      button: true,
      label: semanticsLabel,
      excludeSemantics: true,
      child: Panel(
        onTap: onTap,
        color: selected ? RfColors.panel2 : RfColors.panel,
        borderColor: selected ? RfColors.lime : RfColors.line,
        padding: const EdgeInsets.all(14),
        child: ConstrainedBox(
          constraints: const BoxConstraints(minHeight: RfSpace.minTouch),
          child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
            Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
              Expanded(child: Text(o.title, style: RfType.title(size: 17, color: RfColors.text))),
              const SizedBox(width: 8),
              Icon(selected ? Icons.radio_button_checked : Icons.radio_button_unchecked,
                  size: 24, color: selected ? RfColors.lime : RfColors.border),
            ]),
            const SizedBox(height: 4),
            Row(children: [
              if (o.isOrg) ...[
                const Icon(Icons.groups_outlined, size: 16, color: RfColors.cyan),
                const SizedBox(width: 6),
              ],
              Expanded(child: Text(source, style: RfType.body(size: 13, color: o.isOrg ? RfColors.cyan : RfColors.textMuted))),
            ]),
            if (orgTag != null)
              Padding(
                padding: const EdgeInsets.only(top: 6),
                child: Wrap(children: [
                  Container(
                    padding: const EdgeInsets.symmetric(horizontal: 10, vertical: 4),
                    decoration: BoxDecoration(
                        borderRadius: BorderRadius.circular(RfRadii.pill), border: Border.all(color: RfColors.cyan)),
                    child: Text(orgTag, style: RfType.body(size: 12, weight: FontWeight.w600, color: RfColors.cyan)),
                  ),
                ]),
              ),
            const SizedBox(height: 6),
            _line(context, context.tr('parcours_duration'), context.tr('parcours_duration_days', {'n': o.durationDays})),
            if (margin != null) _line(context, context.tr('parcours_margin'), margin),
            if (o.difficulty != null)
              _line(context, context.tr('parcours_difficulty'), context.tr('parcours_difficulty_${o.difficulty!.name}')),
            if (o.validatedBy != null)
              Padding(
                padding: const EdgeInsets.only(top: 8),
                child: Row(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  const Icon(Icons.verified_outlined, size: 16, color: RfColors.lime),
                  const SizedBox(width: 6),
                  Expanded(child: Text(_validated(context, o.validatedBy!), style: RfType.body(size: 13, color: RfColors.textSoft))),
                ]),
              ),
          ]),
        ),
      ),
    );
  }
}
