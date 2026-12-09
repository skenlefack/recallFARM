import 'dart:async';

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
import '../usage_events.dart';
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

/// ME-03 exclusions that the rights alone decide (revue C4): no call to `/plans` nor `/me` when one applies.
/// Returns null when the button may still be offered.
TrialOfferStatus? trialStatusFromRights(EntitlementState ent) {
  if (ent.status == 'essai') return TrialOfferStatus.running;
  if (ent.token == TokenStatus.unsynced) return TrialOfferStatus.hidden; // no account on the server yet
  if (ent.status == 'actif' || ent.status == 'grace') return TrialOfferStatus.hidden;
  if (ent.trial != null) return TrialOfferStatus.hidden;
  if (ent.readOnlyReason == 'essai_termine' || ent.readOnlyReason == 'abonnement_termine') {
    return TrialOfferStatus.hidden;
  }
  return null;
}

/// ME-03 conditions: offered only when the country has a trial offer and the account has neither a trial nor a
/// subscription (Q-MOBFIN-E02: a past trial or a past subscription does not see the button); replaced by the proof
/// text when both identifiers are known unproven. The server stays the authority (409, 422).
TrialOfferStatus trialOfferStatus(
    {required EntitlementState ent, required TrialOffer? offer, AccountProfile? profile}) {
  final byRights = trialStatusFromRights(ent);
  if (byRights != null) return byRights;
  if (offer == null) return TrialOfferStatus.hidden;
  if (profile?.noProvenIdentifier ?? false) return TrialOfferStatus.needsProof;
  return TrialOfferStatus.available;
}

/// Trial offer of the country, kept 10 minutes (revue C4: one `GET /plans` for all the trial buttons of a visit).
final trialOfferProvider = FutureProvider.autoDispose<TrialOffer?>((ref) async {
  ref.watch(sessionProvider.select((s) => s.userId)); // per account (revue N-B1)
  keepFor(ref, const Duration(minutes: 10));
  return (await ref.watch(plansProvider.future)).trial;
});

/// Keeps an autoDispose provider alive for [d] after its last listener.
void keepFor(Ref ref, Duration d) {
  final link = ref.keepAlive();
  final timer = Timer(d, link.close);
  ref.onDispose(timer.cancel);
}

/// One trial start in flight for the whole app, and the end of a 429 wait (f-1): every trial button reads them.
class TrialStartGate extends Notifier<({bool inFlight, DateTime? retryUntil})> {
  @override
  ({bool inFlight, DateTime? retryUntil}) build() {
    ref.watch(sessionProvider.select((s) => s.userId)); // a 429 wait belongs to the account that got it
    return (inFlight: false, retryUntil: null);
  }

  bool get blocked {
    final until = state.retryUntil;
    return state.inFlight || (until != null && DateTime.now().isBefore(until));
  }

  void start() => state = (inFlight: true, retryUntil: state.retryUntil);

  void done({Duration? retryAfter}) =>
      state = (inFlight: false, retryUntil: retryAfter == null ? state.retryUntil : DateTime.now().add(retryAfter));
}

final trialStartGateProvider =
    NotifierProvider<TrialStartGate, ({bool inFlight, DateTime? retryUntil})>(TrialStartGate.new);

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
    this.fontSize = 14,
    this.offlineAsText = false,
    this.onStarted,
  });

  /// Offline: the reason alone replaces the button (purge notice, mock-up MobilePreavis) instead of a readable inactive
  /// button with the reason under it (read-only banner and E50, mock-up MobileBandeaux, opacity 0.6).
  final bool offlineAsText;

  /// Called once when the trial is started by this button (201 or 200), e.g. to close a sheet.
  final VoidCallback? onStarted;

  /// Label size (the purge notice uses a smaller one to stay short).
  final double fontSize;

  final String labelKey;
  final PillKind kind;
  final bool showRunning;
  final Color textColor;

  @override
  ConsumerState<TrialStartAction> createState() => _TrialStartActionState();
}

class _TrialStartActionState extends ConsumerState<TrialStartAction> {
  TrialStartResult? _result;
  Timer? _retryTimer;

  @override
  void dispose() {
    _retryTimer?.cancel();
    super.dispose();
  }

  Future<void> _start() async {
    final gate = ref.read(trialStartGateProvider.notifier);
    if (gate.blocked) return; // one call in flight for the whole app; nothing during a 429 wait
    gate.start();
    TrialStartResult r;
    try {
      r = await ref.read(trialClientProvider).startTrial();
    } finally {
      gate.done();
    }
    if (r case TrialRateLimited(:final retryAfter)) {
      final wait = retryAfter ?? const Duration(minutes: 1);
      gate.done(retryAfter: wait);
      _retryTimer?.cancel();
      _retryTimer = Timer(wait, () {
        if (mounted) setState(() {});
      });
    }
    if (!mounted) return;
    if (r is TrialStarted && r.created) unawaited(UsageEvents.subscriptionStarted(ref, trial: true)); // ME-05: 201 only
    if (r is TrialStarted) widget.onStarted?.call();
    setState(() => _result = r);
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
    final byRights = trialStatusFromRights(ent);
    if (byRights == TrialOfferStatus.hidden) return const SizedBox.shrink();
    if (byRights == TrialOfferStatus.running) {
      final lastDay = ent.trial?.lastDay;
      return widget.showRunning && lastDay != null ? _text(_lastDayText(context, lastDay)) : const SizedBox.shrink();
    }
    // Only now: the offer of the country and the proof of the identifiers (cached, revue C4).
    final offer = ref.watch(trialOfferProvider).valueOrNull;
    final profile = ref.watch(accountProfileProvider).valueOrNull;
    final online = ref.watch(connectivityProvider.select((c) => c.online));
    switch (trialOfferStatus(ent: ent, offer: offer, profile: profile)) {
      case TrialOfferStatus.hidden:
      case TrialOfferStatus.running:
        return const SizedBox.shrink();
      case TrialOfferStatus.needsProof:
        return _text(context.trM('trial_needs_proof'));
      case TrialOfferStatus.available:
        break;
    }
    final gate = ref.watch(trialStartGateProvider);
    final waiting = gate.retryUntil != null && DateTime.now().isBefore(gate.retryUntil!);
    final transient = switch (result) {
      TrialNeedsNetwork() => context.trM('trial_needs_network'),
      TrialRateLimited(:final retryAfter) when waiting =>
        context.trM('trial_rate_limited', {'n': ((retryAfter?.inSeconds ?? 60) / 60).ceil().clamp(1, 60)}),
      TrialFailed() => context.trM('trial_failed'),
      _ => null,
    };
    final label = context.trM(widget.labelKey);
    return Column(
      crossAxisAlignment: CrossAxisAlignment.stretch,
      mainAxisSize: MainAxisSize.min,
      children: [
        if (!online && widget.offlineAsText)
          _text(context.trM('trial_needs_network'))
        else if (!online)
          Semantics(
            button: true,
            enabled: false,
            label: label,
            excludeSemantics: true,
            child: IgnorePointer(
              child: Opacity(
                opacity: 0.6,
                child: PillButton(
                  label: label,
                  kind: widget.kind,
                  expand: true,
                  fontSize: widget.fontSize,
                  padding: EdgeInsets.symmetric(
                      horizontal: widget.fontSize < 14 ? 10 : 16, vertical: widget.fontSize < 14 ? 8 : 12),
                  onPressed: () {},
                ),
              ),
            ),
          )
        else
          PillButton(
            label: label,
            kind: widget.kind,
            expand: true,
            fontSize: widget.fontSize,
            padding: EdgeInsets.symmetric(
                horizontal: widget.fontSize < 14 ? 10 : 16, vertical: widget.fontSize < 14 ? 8 : 12),
            busy: gate.inFlight,
            onPressed: gate.inFlight || waiting ? null : _start,
            semanticsHint: waiting ? transient : null,
          ),
        if (!online && !widget.offlineAsText) ...[const SizedBox(height: 6), _text(context.trM('trial_needs_network'))],
        if (online && transient != null) ...[const SizedBox(height: 6), _text(transient, color: RfColors.coral)],
      ],
    );
  }
}

/// True when [TrialStartAction] would show its button (the same conditions as ME-03): the notice texts must not promise
/// a trial that is not offered. Watches the same providers.
bool trialButtonOffered(WidgetRef ref) {
  final ent = ref.watch(entitlementsProvider).state;
  final byRights = trialStatusFromRights(ent);
  if (byRights != null) return false;
  final offer = ref.watch(trialOfferProvider).valueOrNull;
  final profile = ref.watch(accountProfileProvider).valueOrNull;
  return trialOfferStatus(ent: ent, offer: offer, profile: profile) == TrialOfferStatus.available;
}
