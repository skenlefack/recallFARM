import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/api/api_client.dart';
import '../../core/entitlements/read_only_events.dart';
import '../../core/data/providers.dart';
import '../../core/entitlements/write_gate.dart';
import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import 'access_strings.dart';
import 'purge_notice.dart';
import 'trial_start.dart';

/// Trial and read-only on the screens (lot P1.4 ME-01, D-11 points 3, 4 and 6). No rule here: the decision is the one
/// of the socle write gate (`writeGateProvider`, MS-02) for the active farm; this file only shows it.

/// Decision of the write gate for an ordinary entry on the active farm (null farm: account rights). Recomputed when
/// the rights change (a trial that ends while the screen is open locks it at the next rebuild).
final farmWriteCheckProvider = Provider<WriteCheck>((ref) {
  ref.watch(entitlementsProvider);
  final farm = ref.watch(currentFarmProvider).valueOrNull;
  final userId = ref.watch(sessionProvider.select((s) => s.userId));
  ref.watch(resolutionProvider); // pack actions allowed in read-only
  return ref.watch(writeGateProvider).checkFarm(farm, userId: userId);
});

/// The ordinary entries of the active farm are refused (read-only). « Fait » on a reminder is decided apart
/// ([farmDoneCheckProvider]) and stays allowed by the policy.
final writeLockedProvider = Provider<bool>((ref) => !ref.watch(farmWriteCheckProvider).allowed);

/// Decision for « Fait » on a reminder of the active farm (action `rappel_fait`, D-11 point 6).
final farmDoneCheckProvider = Provider<WriteCheck>((ref) {
  ref.watch(entitlementsProvider);
  final farm = ref.watch(currentFarmProvider).valueOrNull;
  final userId = ref.watch(sessionProvider.select((s) => s.userId));
  ref.watch(resolutionProvider);
  return ref.watch(writeGateProvider).checkFarm(farm, userId: userId, action: WriteActions.reminderDone);
});

/// Runs [write] through the central read-only signal of the socle (`readOnlyEventsProvider.run`): a refusal of the
/// local gate ([ReadOnlyException], nothing written nor queued) or a 403 SUB-READ-ONLY of a direct call is announced
/// there and shown here as the read-only message instead of an uncaught error. Returns true when the write went
/// through. The snack bar replaces the current one: with the socle's `ReadOnlyListener` also mounted, one message
/// is visible.
Future<bool> guardWrite(BuildContext context, Future<void> Function() write) async {
  final messenger = ScaffoldMessenger.maybeOf(context);
  final events = ProviderScope.containerOf(context, listen: false).read(readOnlyEventsProvider);
  String? key;
  try {
    await write();
    return true;
  } on ReadOnlyException catch (e) {
    if (!e.reported) events.report(ReadOnlyEvent.fromCheck(e.check));
    key = e.messageKey;
  } on ApiException catch (e) {
    if (!e.isReadOnly) rethrow; // already announced by the API client
    key = 'read_only_blocked';
  }
  if (context.mounted) {
    messenger
      ?..hideCurrentSnackBar()
      ..showSnackBar(SnackBar(content: Text(context.tr(key))));
  }
  return false;
}

/// Trial banner (« Essai gratuit jusqu'au {last_day} inclus ») or read-only banner, for the active farm; nothing in
/// any other state. The read-only banner carries the trial start (ME-03) and the way to E50 unless [actions] is false
/// (E50 itself shows them in its cards).
class AccessBanner extends ConsumerWidget {
  const AccessBanner(
      {super.key, this.showTrial = true, this.actions = true, this.padding = EdgeInsets.zero, this.hideWithNotice = false});

  /// Home: nothing when the purge notice is shown (it already carries the trial; revue fidelite).
  final bool hideWithNotice;

  /// Show the trial banner (forms show only the read-only one).
  final bool showTrial;
  final bool actions;

  /// Space around the banner, only when a banner is shown.
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final check = ref.watch(farmWriteCheckProvider);
    if (check.readOnly && !check.allowed) {
      // The purge notice, when shown, already carries « Garder mes donnees : essai gratuit » (one button only).
      final notice = ref.watch(pendingPurgeNoticeProvider) != null;
      if (notice && hideWithNotice) return const SizedBox.shrink();
      return Padding(
        padding: padding,
        child: ReadOnlyBanner(showPlans: actions, showTrialAction: actions && !notice, compact: notice && actions),
      );
    }
    if (!showTrial) return const SizedBox.shrink();
    final ent = ref.watch(entitlementsProvider).state;
    final lastDay = ent.trial?.lastDay;
    if (ent.status != 'essai' || lastDay == null) return const SizedBox.shrink();
    return Padding(padding: padding, child: TrialBanner(lastDay: lastDay));
  }
}

/// « Essai gratuit jusqu'au {last_day} inclus » (country date of the token, never recomputed here). Opens E50.
class TrialBanner extends StatelessWidget {
  const TrialBanner({super.key, required this.lastDay});
  final String lastDay;

  @override
  Widget build(BuildContext context) {
    final text = context.trM('trial_banner', {'last_day': Fmt.date(lastDay, context.lang)});
    return Semantics(
      container: true,
      button: true,
      label: text,
      child: ExcludeSemantics(
        child: Panel(
          dashed: true,
          color: Colors.transparent,
          borderColor: RfColors.cyan,
          padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
          onTap: () => GoRouter.maybeOf(context)?.push('/subscription'),
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: RfSpace.minTouch - 24),
            child: Row(
              children: [
                const Icon(Icons.hourglass_bottom_rounded, size: 18, color: RfColors.cyan),
                const SizedBox(width: 10),
                Expanded(child: Text(text, style: RfType.body(size: 13, color: RfColors.textSoft))),
                const Icon(Icons.chevron_right, size: 20, color: RfColors.chevron),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// « Vos données restent visibles. Payez pour continuer à saisir. » with the way to E50, the reminder of the « Fait »
/// exception, the trial start (ME-03) and an optional [trailing] action.
class ReadOnlyBanner extends StatelessWidget {
  const ReadOnlyBanner(
      {super.key, this.trailing, this.showPlans = true, this.showTrialAction = true, this.compact = false});
  final Widget? trailing;
  final bool showPlans;
  final bool showTrialAction;

  /// One line (« Lecture seule · Voir les formules »), when another notice already takes the top of the screen.
  final bool compact;

  @override
  Widget build(BuildContext context) {
    if (compact) {
      return Panel(
        color: RfColors.amberPanel,
        borderColor: RfColors.amberBorder,
        radius: RfRadii.input,
        padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 6),
        onTap: () => GoRouter.maybeOf(context)?.push('/subscription'),
        child: Semantics(
          button: true,
          label: '${context.trM('read_only_title')}. ${context.tr('read_only_blocked')}',
          excludeSemantics: true,
          child: ConstrainedBox(
            constraints: const BoxConstraints(minHeight: RfSpace.minTouch - 12),
            child: Row(
              children: [
                const Icon(Icons.lock_outline, size: 18, color: RfColors.amber),
                const SizedBox(width: 8),
                Expanded(
                  child: Text('${context.trM('read_only_title')} · ${context.trM('read_only_see_plans')}',
                      style: RfType.body(size: 13, weight: FontWeight.w600, color: RfColors.amberStrong)),
                ),
                const Icon(Icons.chevron_right, size: 20, color: RfColors.amber),
              ],
            ),
          ),
        ),
      );
    }
    return Semantics(
      container: true,
      child: Panel(
        color: RfColors.amberPanel,
        borderColor: RfColors.amberBorder,
        radius: RfRadii.input,
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              children: [
                const Icon(Icons.lock_outline, size: 18, color: RfColors.amber),
                const SizedBox(width: 8),
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(context.trM('read_only_title'),
                        style: RfType.body(size: 14, weight: FontWeight.w600, color: RfColors.amberStrong)),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 6),
            Text(context.tr('read_only_blocked'), style: RfType.body(size: 13, color: RfColors.amberText)),
            const SizedBox(height: 4),
            Text(context.trM('read_only_done_ok'), style: RfType.body(size: 12, color: RfColors.amberMuted)),
            // ME-03: the trial in one tap when the account can still have one (nothing shown otherwise).
            if (showTrialAction) ...[
              const SizedBox(height: 10),
              const TrialStartAction(textColor: RfColors.amberText),
            ],
            if (showPlans) ...[
              const SizedBox(height: 10),
              PillButton(
                label: context.trM('read_only_see_plans'),
                kind: PillKind.outline,
                expand: true,
                onPressed: () => GoRouter.maybeOf(context)?.push('/subscription'),
              ),
            ],
            if (trailing != null) ...[const SizedBox(height: 8), trailing!],
          ],
        ),
      ),
    );
  }
}

/// Short line under a locked save button (forms): the reason the button is inactive.
class WriteLockedHint extends StatelessWidget {
  const WriteLockedHint({super.key});

  @override
  Widget build(BuildContext context) => Text(
        context.trM('read_only_locked_hint'),
        textAlign: TextAlign.center,
        style: RfType.body(size: 12, color: RfColors.amber),
      );
}
