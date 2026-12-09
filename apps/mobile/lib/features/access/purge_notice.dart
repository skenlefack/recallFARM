import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/session/purge_notice_source.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/widgets/common.dart';
import 'access_strings.dart';
import 'trial_start.dart';

/// Purge notice of a free account (lot P1.4 ME-04, D-11 points 9, 10 and 13, EF-CON-04, purge-decouverte.criteria
/// `notice.app_message`): shown at each opening during the 30 days, with « Garder mes donnees : essai gratuit »
/// (ME-03) and the export. When it is ACTUALLY displayed on screen (not when it is received), the socle acknowledges
/// it once per run (`PurgeNoticeClient.markSeen`, queued offline with `X-RF-Replay: 1`).

/// Shows [purgeNoticeProvider] (MS-09; nothing when null) and acknowledges it after its first frame on screen.
class PurgeNoticeBanner extends ConsumerWidget {
  const PurgeNoticeBanner({super.key, this.padding = EdgeInsets.zero});

  /// Space around the banner, only when it is shown.
  final EdgeInsets padding;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final notice = ref.watch(purgeNoticeProvider).valueOrNull;
    if (notice == null) return const SizedBox.shrink();
    return Padding(padding: padding, child: _PurgeNoticeCard(key: ValueKey(notice.runId), notice: notice));
  }
}

class _PurgeNoticeCard extends ConsumerStatefulWidget {
  const _PurgeNoticeCard({super.key, required this.notice});
  final PurgeNoticeView notice;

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

  void _openFull() => showModalBottomSheet<void>(
        context: context,
        isScrollControlled: true,
        backgroundColor: Colors.transparent,
        builder: (_) => _PurgeNoticeSheet(notice: widget.notice, router: GoRouter.maybeOf(context)),
      );

  /// Compact version for the home (E10): the first task of the day stays in view without scrolling. It carries the
  /// message and BOTH actions (contract `notice.app_message`: shown with « Garder mes donnees : essai gratuit »), so it
  /// is the one that is acknowledged. « En savoir plus » opens the full mock-up version (body, stacked buttons).
  @override
  Widget build(BuildContext context) {
    if (!_acknowledged) SchedulerBinding.instance.addPostFrameCallback((_) => unawaited(_acknowledgeIfShown()));
    final title = context.trM('purge_title');
    return Semantics(
      container: true,
      label: title,
      child: Panel(
        color: RfColors.alertBg,
        borderColor: RfColors.coral,
        radius: RfRadii.tile,
        padding: const EdgeInsets.fromLTRB(14, 4, 4, 4),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
          children: [
            Row(
              crossAxisAlignment: CrossAxisAlignment.start,
              children: [
                Expanded(
                  child: ExcludeSemantics(
                    child: Padding(
                      padding: const EdgeInsets.only(top: 4),
                      child: Text(title,
                          style: RfType.body(size: 17, weight: FontWeight.w600, height: 1.15, color: RfColors.alertText)),
                    ),
                  ),
                ),
                IconButton(
                  tooltip: context.trM('purge_more'),
                  constraints: const BoxConstraints(minWidth: RfSpace.minTouch, minHeight: RfSpace.minTouch),
                  padding: EdgeInsets.zero,
                  icon: const Icon(Icons.info_outline, color: RfColors.alertText, size: 22),
                  onPressed: _openFull,
                ),
              ],
            ),
            Padding(
              padding: const EdgeInsets.only(right: 10),
              child: Text(_notBefore(context, widget.notice), style: RfType.body(size: 14, color: RfColors.alertMuted)),
            ),
            const SizedBox(height: 1),
            // Trial and export side by side: the notice stays short so that « C'est fait » is in view (revue fidelite).
            Padding(
              padding: const EdgeInsets.only(right: 10),
              child: Row(
                crossAxisAlignment: CrossAxisAlignment.start,
                children: [
                  const Expanded(
                    flex: 3,
                    child: TrialStartAction(
                        labelKey: 'trial_keep_data_cta',
                        textColor: RfColors.alertMuted,
                        fontSize: 12,
                        offlineAsText: true),
                  ),
                  const SizedBox(width: 6),
                  Expanded(
                    flex: 2,
                    child: PillButton(
                      label: context.trM('purge_export'),
                      kind: PillKind.outlineCoral,
                      expand: true,
                      bold: false,
                      fontSize: 12,
                      padding: const EdgeInsets.symmetric(horizontal: 6, vertical: 8),
                      onPressed: () => GoRouter.maybeOf(context)?.push('/my-data'),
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

/// Never a certain date: « Pas avant le ... » (purge-decouverte criteria).
String _notBefore(BuildContext context, PurgeNoticeView n) =>
    context.trM('purge_not_before', {'date': _longDate(n.deleteNotBefore, context.lang)});

/// The full notice of the mock-up (MobilePreavis): label, title, « Pas avant le », body, two stacked full-width buttons
/// (trial first, then export), and a close button. The body only promises the trial when the button is offered.
class _PurgeNoticeSheet extends ConsumerWidget {
  const _PurgeNoticeSheet({required this.notice, required this.router});
  final PurgeNoticeView notice;

  /// Captured before the sheet opens: the sheet's own context is gone after `pop`.
  final GoRouter? router;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final offered = trialButtonOffered(ref);
    return Semantics(
      scopesRoute: true,
      namesRoute: true,
      explicitChildNodes: true,
      label: context.trM('purge_title'),
      child: SafeArea(
        child: SingleChildScrollView(
          padding: const EdgeInsets.all(12),
          child: Panel(
            color: RfColors.alertBg,
            borderColor: RfColors.coral,
            radius: RfRadii.tile,
            padding: const EdgeInsets.all(16),
            child: Column(
              crossAxisAlignment: CrossAxisAlignment.stretch,
              mainAxisSize: MainAxisSize.min,
              children: [
                ExcludeSemantics(
                  child: Text(context.trM('purge_label'),
                      style: RfType.mono(size: 11, color: RfColors.coral, letterSpacing: 0.88)),
                ),
                const SizedBox(height: 8),
                Semantics(
                  header: true,
                  child: Text(context.trM('purge_title'),
                      style: RfType.body(size: 17, weight: FontWeight.w600, height: 1.3, color: RfColors.alertText)),
                ),
                const SizedBox(height: 8),
                Text(_notBefore(context, notice), style: RfType.body(size: 14, color: RfColors.alertMuted)),
                const SizedBox(height: 8),
                Text(context.trM(offered ? 'purge_body' : 'purge_body_export'),
                    style: RfType.body(size: 14, height: 1.45, color: RfColors.alertMuted)),
                const SizedBox(height: 14),
                TrialStartAction(
                  labelKey: 'trial_keep_data_cta',
                  textColor: RfColors.alertMuted,
                  fontSize: 15,
                  offlineAsText: true,
                  onStarted: () => Navigator.of(context).maybePop(),
                ),
                const SizedBox(height: 10),
                PillButton(
                  label: context.trM('purge_export'),
                  kind: PillKind.outlineCoral,
                  expand: true,
                  bold: false,
                  fontSize: 15,
                  onPressed: () {
                    Navigator.of(context).pop();
                    router?.push('/my-data');
                  },
                ),
                const SizedBox(height: 10),
                PillButton(
                  label: context.trM('purge_close'),
                  kind: PillKind.outline,
                  expand: true,
                  bold: false,
                  fontSize: 15,
                  onPressed: () => Navigator.of(context).pop(),
                ),
              ],
            ),
          ),
        ),
      ),
    );
  }
}

/// « 8 janvier 2027 » (long month, as in the mock-up).
String _longDate(String ymd, String lang) {
  final d = DateTime.tryParse(ymd); // YYYY-MM-DD, checked by PurgeNoticeView
  if (d == null) return ymd;
  return DateFormat.yMMMMd(lang == 'en' ? 'en' : 'fr').format(DateTime(d.year, d.month, d.day));
}
