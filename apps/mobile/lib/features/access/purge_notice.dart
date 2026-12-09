import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter/scheduler.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';
import 'package:intl/intl.dart';

import '../../core/data/providers.dart';
import '../../core/i18n/strings.dart';
import '../../core/params/expr/expression.dart' show parseDateLoose;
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

  @override
  Widget build(BuildContext context) {
    if (!_acknowledged) SchedulerBinding.instance.addPostFrameCallback((_) => unawaited(_acknowledgeIfShown()));
    return Semantics(
      container: true,
      child: Panel(
        color: RfColors.alertBg,
        borderColor: RfColors.coral,
        radius: RfRadii.tile,
        padding: const EdgeInsets.all(16),
        child: Column(
          crossAxisAlignment: CrossAxisAlignment.stretch,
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
            // Never a certain date: « Pas avant le ... » (purge-decouverte criteria).
            Text(context.trM('purge_not_before', {'date': _longDate(widget.notice.deleteNotBefore, context.lang)}),
                style: RfType.body(size: 14, color: RfColors.alertMuted)),
            const SizedBox(height: 8),
            Text(context.trM('purge_body'),
                style: RfType.body(size: 14, height: 1.45, color: RfColors.alertMuted)),
            const SizedBox(height: 14),
            const TrialStartAction(labelKey: 'trial_keep_data_cta', textColor: RfColors.alertMuted, fontSize: 15),
            const SizedBox(height: 10),
            PillButton(
              label: context.trM('purge_export'),
              kind: PillKind.outlineCoral,
              expand: true,
              bold: false,
              fontSize: 15,
              onPressed: () => GoRouter.maybeOf(context)?.push('/my-data'),
            ),
          ],
        ),
      ),
    );
  }
}

/// « 8 janvier 2027 » (long month, as in the mock-up).
String _longDate(String ymd, String lang) {
  final d = parseDateLoose(ymd);
  if (d == null) return ymd;
  return DateFormat.yMMMMd(lang == 'en' ? 'en' : 'fr').format(DateTime(d.year, d.month, d.day));
}
