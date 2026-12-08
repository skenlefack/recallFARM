import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import 'access_strings.dart';
import 'trial_start.dart';

/// Purge notice of a free account (lot P1.4 ME-04, D-11 points 9, 10 and 13, EF-CON-04, purge-decouverte.criteria
/// `notice.app_message`): shown at each opening during the 30 days, with « Garder mes donnees : essai gratuit »
/// (ME-03) and the export. When it is ACTUALLY displayed on screen (not when it is received), the socle acknowledges
/// it once per run (`PurgeNoticeClient.markSeen`, queued offline with `X-RF-Replay: 1`).

/// A purge notice: run of the purge ([runId], UUID v4 to acknowledge) and the date of the deletion (YYYY-MM-DD,
/// country date given by the server).
@immutable
class PurgeNotice {
  const PurgeNotice({required this.runId, this.deleteOn});
  final String runId;
  final String? deleteOn;
}

/// Pending purge notice of the account, or null. No source exists yet in the contract nor in the socle
/// (Q-MOBFIN-E01, docs/plan/requests.md « mobile-ecrans -> mobile-socle », 2026-12-08): null until the socle
/// provides it, so nothing is shown and nothing is acknowledged. Never a made-up notice.
final pendingPurgeNoticeProvider = Provider<PurgeNotice?>((ref) => null);

/// Shows [pendingPurgeNoticeProvider] (nothing when null) and acknowledges it after its first frame on screen.
class PurgeNoticeBanner extends ConsumerWidget {
  const PurgeNoticeBanner({super.key, this.padding = EdgeInsets.zero});

  /// Space around the banner, only when it is shown.
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final notice = ref.watch(pendingPurgeNoticeProvider);
    if (notice == null) return const SizedBox.shrink();
    return Padding(padding: padding, child: _PurgeNoticeCard(key: ValueKey(notice.runId), notice: notice));
  }
}

class _PurgeNoticeCard extends ConsumerStatefulWidget {
  const _PurgeNoticeCard({super.key, required this.notice});
  final PurgeNotice notice;

  @override
  ConsumerState<_PurgeNoticeCard> createState() => _PurgeNoticeCardState();
}

class _PurgeNoticeCardState extends ConsumerState<_PurgeNoticeCard> {
  bool _acknowledged = false;

  @override
  void initState() {
    super.initState();
    SchedulerBinding.instance.addPostFrameCallback((_) => _acknowledgeIfShown());
  }

  /// Displayed = mounted, laid out with a size, in a route that is current and not offstage (TickerMode).
  bool get _shown {
    if (!mounted) return false;
    final box = context.findRenderObject();
    if (box is! RenderBox || !box.attached || !box.hasSize || box.size.isEmpty) return false;
    if (!TickerMode.of(context)) return false;
    return ModalRoute.of(context)?.isCurrent ?? true;
  }

  Future<void> _acknowledgeIfShown() async {
    if (_acknowledged) return;
    if (!_shown) {
      // Not on screen yet (route under another one): try again at the next frame it is built.
      return;
    }
    _acknowledged = true;
    final client = ref.read(purgeNoticeClientProvider);
    final runId = widget.notice.runId;
    try {
      if (await client.wasSeen(runId)) return;
      await client.markSeen(runId);
    } on Exception catch (e, st) {
      // The socle queues offline; anything else is logged, the notice stays visible and is acknowledged next time.
      _acknowledged = false;
      debugPrint('PurgeNoticeBanner.markSeen: $e\n$st');
    }
  }

  @override
  Widget build(BuildContext context) {
    if (!_acknowledged) SchedulerBinding.instance.addPostFrameCallback((_) => unawaited(_acknowledgeIfShown()));
    final date = Fmt.date(widget.notice.deleteOn, context.lang);
    return Semantics(
      container: true,
      child: Panel(
        color: RfColors.alertBg,
        borderColor: RfColors.coral,
        radius: RfRadii.input,
        padding: const EdgeInsets.fromLTRB(14, 8, 4, 2),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: Semantics(
                    header: true,
                    child: Text(
                      widget.notice.deleteOn == null
                          ? context.trM('purge_title_nodate')
                          : context.trM('purge_title', {'date': date}),
                      style: RfType.body(size: 15, weight: FontWeight.w600, color: RfColors.alertText),
                    ),
                  ),
                ),
              ],
            ),
            const SizedBox(height: 4),
            // Trial and export side by side: the notice stays short so that « C'est fait » is in view (revue fidelite).
            Padding(
              padding: const EdgeInsets.only(right: 8, bottom: 8),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Expanded(
                    flex: 3,
                    child: TrialStartAction(labelKey: 'trial_keep_data_cta', textColor: RfColors.alertText, fontSize: 12),
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    flex: 2,
                    child: OutlinedButton(
                      style: OutlinedButton.styleFrom(
                        minimumSize: const Size(RfSpace.minTouch, RfSpace.minTouch),
                        padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 6),
                        foregroundColor: RfColors.alertText,
                        side: const BorderSide(color: RfColors.alertLine),
                        shape: const StadiumBorder(),
                      ),
                      onPressed: () => GoRouter.maybeOf(context)?.push('/my-data'),
                      child: Text(context.trM('purge_export'),
                          textAlign: TextAlign.center,
                          style: RfType.body(size: 11.5, weight: FontWeight.w600, color: RfColors.alertText)),
                    ),
                  ),
                ],
              ),
            ),
          ],
        ),
      ),
    );
  }
}
