import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/analytics/analytics_catalogue.dart';
import '../core/data/providers.dart';

/// Usage events emitted by the screens (EF-ANA-01, ME-05), through the existing [AnalyticsService] of the socle: it is
/// OFF until the farmer opts in and it refuses any prop outside the closed catalogue, so a screen never decides whether
/// an event is sent. Props are only short scalars of the catalogue: never an identifier, a name, a number or a place.
/// An event never blocks nor breaks the action it describes.
class UsageEvents {
  const UsageEvents._();

  /// Records [event]; failures are logged, never thrown (measurement must not break a farmer's action). Everything
  /// that reads [ref] (connectivity included) happens inside the `try`: a disposed screen never throws.
  static Future<void> emit(WidgetRef ref, AnalyticsEvent event,
      [Map<String, Object?> props = const {}, bool withOffline = false]) async {
    try {
      final all = withOffline ? {...props, 'offline': !ref.read(connectivityProvider).online} : props;
      await ref.read(analyticsProvider).track(event, all);
    } catch (e, st) {
      debugPrint('UsageEvents: ${event.wireName} not recorded: $e\n$st');
    }
  }

  static Future<void> screenView(WidgetRef ref, String screen) =>
      emit(ref, AnalyticsEvent.screenView, {'screen': screen});

  static Future<void> reminderConfirmed(WidgetRef ref,
          {String channel = 'app'}) =>
      emit(ref, AnalyticsEvent.reminderConfirmed,
          {'channel': channel}, true);

  static Future<void> reminderSnoozed(WidgetRef ref, {required int days}) =>
      emit(ref, AnalyticsEvent.reminderSnoozed, {'days': days.clamp(0, 60)});

  static Future<void> animalAdded(WidgetRef ref) =>
      emit(ref, AnalyticsEvent.animalAdded, const {}, true);
  static Future<void> batchCreated(WidgetRef ref) =>
      emit(ref, AnalyticsEvent.batchCreated, const {}, true);
  static Future<void> healthEventCreated(WidgetRef ref) =>
      emit(ref, AnalyticsEvent.healthEventCreated, const {}, true);
  static Future<void> saleRecorded(WidgetRef ref) =>
      emit(ref, AnalyticsEvent.saleRecorded, const {}, true);
  static Future<void> subscriptionStarted(WidgetRef ref,
          {bool trial = false}) =>
      emit(ref, AnalyticsEvent.subscriptionStarted, {'trial': trial});
  static Future<void> signup(WidgetRef ref) => emit(ref, AnalyticsEvent.signup);
}

/// Emits `screen_view` once when the screen appears (code `E..` of the screen sheet, dossier 02).
class TrackedScreen extends ConsumerStatefulWidget {
  const TrackedScreen(this.screen, this.child, {super.key});
  final String screen;
  final Widget child;

  @override
  ConsumerState<TrackedScreen> createState() => _TrackedScreenState();
}

class _TrackedScreenState extends ConsumerState<TrackedScreen> {
  @override
  void initState() {
    super.initState();
    WidgetsBinding.instance.addPostFrameCallback((_) {
      if (mounted) UsageEvents.screenView(ref, widget.screen);
    });
  }

  @override
  Widget build(BuildContext context) => widget.child;
}
