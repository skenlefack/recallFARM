import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/data/providers.dart';
import '../../core/db/local_db.dart';
import '../../core/sync/held_entries.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/widgets/common.dart';
import 'access_strings.dart';

/// « Saisies en attente de paiement » (lot P1.4 ME-02, D-11 point 4, MS-03, MS-06): the writes the server held
/// because the farm is read-only. They are kept on the phone (never lost, never retried) and leave after a payment
/// or a trial (`SyncEngine.rightsChanged`, called by the socle). Nothing shown when there are none.
class HeldEntriesPanel extends ConsumerWidget {
  const HeldEntriesPanel({super.key, this.maxRows = 5, this.padding = EdgeInsets.zero});

  /// Space around the panel, only when it is shown.
  final EdgeInsets padding;

  /// Rows listed; the rest is counted (« et {n} autres »).
  final int maxRows;

  static const _known = {
    'batches',
    'dogs',
    'animals',
    'daily_logs',
    'health_events',
    'tasks',
    'sales',
    'expenses',
    'stock_movements',
    'farms',
  };

  static String entityKey(HeldEntry e) {
    if (e.isAction) return 'held_entity_action';
    return _known.contains(e.entity) ? 'held_entity_${e.entity}' : 'held_entity_other';
  }

  static String? reasonKey(HeldEntry e) => switch (e.reason) {
        'essai_termine' || 'abonnement_termine' || 'aucun_droit' => 'held_reason_${e.reason}',
        _ => null,
      };

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final held = ref.watch(heldEntriesProvider).valueOrNull ?? const <HeldEntry>[];
    if (held.isEmpty) return const SizedBox.shrink();
    final n = held.length;
    return Padding(
      padding: padding,
      child: Semantics(
        container: true,
        child: Panel(
          color: RfColors.amberPanel,
          borderColor: RfColors.amberBorder,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Semantics(
                header: true,
                child: Text(context.trM('held_title'),
                    style: RfType.body(size: 14, weight: FontWeight.w600, color: RfColors.amberStrong)),
              ),
              const SizedBox(height: 4),
              Text(
                n == 1 ? context.trM('held_n_one') : context.trM('held_n_many', {'n': n}),
                style: RfType.body(size: 13, color: RfColors.amberText),
              ),
              const SizedBox(height: 4),
              Text(context.trM('held_hint'), style: RfType.body(size: 12, color: RfColors.amberMuted)),
              const SizedBox(height: 8),
              for (final e in held.take(maxRows))
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 3),
                  child: Row(
                    children: [
                      const Icon(Icons.schedule, size: 16, color: RfColors.amber),
                      const SizedBox(width: 8),
                      Expanded(
                        child: Text(
                          [context.trM(entityKey(e)), if (reasonKey(e) != null) context.trM(reasonKey(e)!)].join(' · '),
                          style: RfType.body(size: 13, color: RfColors.amberText),
                        ),
                      ),
                    ],
                  ),
                ),
              if (n > maxRows)
                Text(context.trM('held_more', {'n': n - maxRows}),
                    style: RfType.body(size: 12, color: RfColors.amberMuted)),
              const SizedBox(height: 10),
              PillButton(
                label: context.trM('read_only_see_plans'),
                kind: PillKind.amber,
                expand: true,
                onPressed: () => GoRouter.maybeOf(context)?.push('/subscription'),
              ),
            ],
          ),
        ),
      ),
    );
  }
}

/// Actions the server keeps refusing for more than 24 h (socle `stuckActionsProvider`, revue C2): still queued and
/// sent again on their own; shown so that the farmer knows they have not left. Nothing shown when there are none.
class StuckActionsPanel extends ConsumerWidget {
  const StuckActionsPanel({super.key, this.padding = EdgeInsets.zero});
  final EdgeInsets padding;

  static String entityKey(OutboxEntry e) => HeldEntriesPanel.entityKey(HeldEntry.fromOutbox(e));

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final stuck = ref.watch(stuckActionsProvider).valueOrNull ?? const <OutboxEntry>[];
    if (stuck.isEmpty) return const SizedBox.shrink();
    final n = stuck.length;
    return Padding(
      padding: padding,
      child: Semantics(
        container: true,
        child: Panel(
          borderColor: RfColors.coral,
          child: Column(
            crossAxisAlignment: CrossAxisAlignment.stretch,
            children: [
              Text(
                n == 1 ? context.trM('stuck_one') : context.trM('stuck_many', {'n': n}),
                style: RfType.body(size: 14, weight: FontWeight.w600, color: RfColors.text),
              ),
              const SizedBox(height: 6),
              for (final e in stuck.take(5))
                Padding(
                  padding: const EdgeInsets.symmetric(vertical: 2),
                  child: Text('• ${context.trM(entityKey(e))}', style: RfType.body(size: 13, color: RfColors.textSoft)),
                ),
              if (n > 5)
                Text(context.trM('held_more', {'n': n - 5}), style: RfType.body(size: 12, color: RfColors.textMuted)),
            ],
          ),
        ),
      ),
    );
  }
}
