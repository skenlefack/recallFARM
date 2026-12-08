import 'package:flutter/material.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/api/trial_client.dart';
import '../../core/data/providers.dart';
import '../../core/entitlements/entitlements.dart';
import '../../core/i18n/strings.dart';
import '../../core/theme/tokens.dart';
import '../../core/theme/typography.dart';
import '../../core/util/format.dart';
import '../../core/widgets/common.dart';
import '../subscription/plans.dart';
import 'access_strings.dart';
import 'account_profile.dart';

/// « Demarrer mon essai gratuit » (lot P1.4 ME-03, EF-ABO-01, D-11 point 10, Q-SEC01-01): on the E50 trial card, on
/// the read-only banner and in the purge notice. The start itself is the socle's ([TrialClient.startTrial], MS-07:
/// online only, never queued, v2 token applied); this file only decides what to show from the contract's answers.

/// What the trial action shows.
enum TrialOfferStatus {
  /// Nothing (no offer, provisional account, running or past subscription, trial already used).
  hidden,

  /// A trial is running: « Essai gratuit jusqu'au {last_day} inclus ».
  running,

  /// The button.
  available,

  /// Neither the number nor the address is proven: « Confirmez votre numero ou votre adresse e-mail... ».
  needsProof,
}

/// ME-03 conditions: offered only when the country has a trial offer and the account has neither a trial nor a
/// subscription (Q-MOBFIN-E02: a past trial or a past subscription does not see the button); replaced by the proof
/// text when both identifiers are known unproven. The server stays the authority (409, 422).
TrialOfferStatus trialOfferStatus({required EntitlementState ent, required TrialOffer? offer, AccountProfile? profile}) {
  if (ent.status == 'essai') return TrialOfferStatus.running;
  if (offer == null) return TrialOfferStatus.hidden;
  if (ent.token == TokenStatus.unsynced) return TrialOfferStatus.hidden; // no account on the server yet
  if (ent.status == 'actif' || ent.status == 'grace') return TrialOfferStatus.hidden;
  if (ent.trial != null) return TrialOfferStatus.hidden;
  if (ent.readOnlyReason == 'essai_termine' || ent.readOnlyReason == 'abonnement_termine') return TrialOfferStatus.hidden;
  if (profile?.noProvenIdentifier ?? false) return TrialOfferStatus.needsProof;
  return TrialOfferStatus.available;
}

/// Text of a 422 TRIAL-UNAVAILABLE by `details.reason` (the button is hidden).
String trialUnavailableText(BuildContext context, String reason) => switch (reason) {
      TrialUnavailable.noProvenIdentifier => context.trM('trial_needs_proof'),
      TrialUnavailable.countryWithoutTrial => context.trM('trial_unavailable_country'),
      TrialUnavailable.unknownAccount => context.trM('trial_unavailable_account'),
      TrialUnavailable.impossibleWindow => context.trM('trial_unavailable_window'),
      _ => context.trM('trial_unavailable_other'),
    };

/// The trial action: button, or the text that replaces it. [labelKey]: `trial_start_cta` (E50, read-only banner) or
/// `trial_keep_data_cta` (purge notice). [showRunning]: show the running trial line (E50 card) or nothing (banners).
class TrialStartAction extends ConsumerStatefulWidget {
  const TrialStartAction({
    super.key,
    this.labelKey = 'trial_start_cta',
    this.kind = PillKind.lime,
    this.showRunning = false,
    this.textColor = RfColors.textSoft,
  });

  final String labelKey;
  final PillKind kind;
  final bool showRunning;
  final Color textColor;

  @override
  ConsumerState<TrialStartAction> createState() => _TrialStartActionState();
}

class _TrialStartActionState extends ConsumerState<TrialStartAction> {
  bool _busy = false;
  TrialStartResult? _result;

  Future<void> _start() async {
    if (_busy) return; // double tap: one call
    setState(() => _busy = true);
    final r = await ref.read(trialClientProvider).startTrial();
    if (!mounted) return;
    setState(() {
      _busy = false;
      _result = r;
    });
  }

  Widget _text(String text, {Color? color}) => Semantics(
        liveRegion: true,
        container: true,
        child: Text(text, style: RfType.body(size: 13, color: color ?? widget.textColor)),
      );

  String _lastDayText(BuildContext context, String? lastDay) =>
      context.trM('trial_banner', {'last_day': Fmt.date(lastDay, context.lang)});

  @override
  Widget build(BuildContext context) {
    final ent = ref.watch(entitlementsProvider).state;
    final result = _result;
    // Final answers of the server replace the button.
    switch (result) {
      case TrialStarted(:final entitlements):
        final trial = entitlements['trial'];
        final sent = trial is Map ? trial['last_day'] : null;
        final lastDay = sent is String ? sent : ent.trial?.lastDay;
        return _text(_lastDayText(context, lastDay), color: RfColors.lime);
      case TrialAlreadyUsed():
        return _text(context.trM('trial_used'));
      case TrialUnavailable(:final reason):
        return _text(trialUnavailableText(context, reason));
      default:
        break;
    }
    final offer = ref.watch(plansProvider).valueOrNull?.trial;
    final profile = ref.watch(accountProfileProvider).valueOrNull;
    final online = ref.watch(connectivityProvider.select((c) => c.online));
    switch (trialOfferStatus(ent: ent, offer: offer, profile: profile)) {
      case TrialOfferStatus.hidden:
        return const SizedBox.shrink();
      case TrialOfferStatus.running:
        final lastDay = ent.trial?.lastDay;
        return widget.showRunning && lastDay != null ? _text(_lastDayText(context, lastDay)) : const SizedBox.shrink();
      case TrialOfferStatus.needsProof:
        return _text(context.trM('trial_needs_proof'));
      case TrialOfferStatus.available:
        break;
    }
    final transient = switch (result) {
      TrialNeedsNetwork() => context.trM('trial_needs_network'),
      TrialRateLimited(:final retryAfter) =>
        context.trM('trial_rate_limited', {'n': ((retryAfter?.inSeconds ?? 60) / 60).ceil().clamp(1, 60)}),
      TrialFailed() => context.trM('trial_failed'),
      _ => null,
    };
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        PillButton(
          label: context.trM(widget.labelKey),
          kind: widget.kind,
          expand: true,
          busy: _busy,
          onPressed: online ? _start : null,
        ),
        if (!online) ...[const SizedBox(height: 6), _text(context.trM('trial_needs_network'))],
        if (online && transient != null) ...[const SizedBox(height: 6), _text(transient, color: RfColors.coral)],
      ],
    );
  }
}
