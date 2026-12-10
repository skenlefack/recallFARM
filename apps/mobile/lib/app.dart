import 'dart:async';

import 'package:flutter/material.dart';
import 'package:flutter_localizations/flutter_localizations.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';
import 'package:go_router/go_router.dart';

import 'core/data/providers.dart';
import 'core/data/models.dart';
import 'core/i18n/strings.dart';
import 'core/router/app_router.dart';
import 'core/sync/sync_engine.dart';
import 'core/theme/app_theme.dart';
import 'core/util/format.dart';
import 'features/shell/top_bar_frame.dart';

class RecallFarmApp extends ConsumerStatefulWidget {
  const RecallFarmApp({super.key});

  @override
  ConsumerState<RecallFarmApp> createState() => _RecallFarmAppState();
}

class _RecallFarmAppState extends ConsumerState<RecallFarmApp> {
  final _rootKey = GlobalKey<NavigatorState>(debugLabel: 'root');
  final _messengerKey = GlobalKey<ScaffoldMessengerState>(debugLabel: 'messenger');
  int _shownRevocation = 0;
  final _modals = RfModalObserver();
  late final GoRouter _router;
  StreamSubscription<String>? _tapSub;
  Timer? _debounce;

  @override
  void initState() {
    super.initState();
    final session = ref.read(sessionProvider);
    _router = buildRouter(session, _rootKey, observers: [_modals]);
    _tapSub = ref.read(notificationServiceProvider).taps.listen((route) {
      if (session.farmId != null) _router.push(route);
    });
  }

  @override
  void dispose() {
    _tapSub?.cancel();
    _debounce?.cancel();
    _router.dispose();
    super.dispose();
  }

  /// Reschedules local reminder notifications whenever the merged reminders change.
  void _reschedule(List<ReminderView> reminders, String lang) {
    _debounce?.cancel();
    _debounce = Timer(const Duration(seconds: 2), () {
      final s = S(lang);
      ref.read(notificationServiceProvider).scheduleReminders(
            reminders,
            title: (r, offset) => s.t('notif_title', {
              'disease': r.disease == null ? s.t('reminder') : _label(r.disease!),
              'subject': r.subjectName,
            }),
            body: (r, offset) => s.t(offset < 0 ? 'notif_body_before' : (offset == 0 ? 'notif_body_today' : 'notif_body_late'), {
              'date': Fmt.date(r.dueDate, lang),
              'n': offset.abs(),
            }),
          );
    });
  }

  String _label(String code) {
    final res = ref.read(resolutionProvider).valueOrNull;
    final lang = ref.read(sessionProvider).language;
    return res?.label(code, lang) ?? code;
  }

  /// The active farm was no longer shared and was purged (EF-CON-02): say so; with no farm left, the reminder
  /// notifications of the purged farm are cancelled (no reminders provider runs any more to reschedule them).
  void _onRevocation(FarmRevocation r, String lang) {
    if (r.seq <= _shownRevocation) return;
    _shownRevocation = r.seq;
    final s = S(lang);
    final named = r.farmName.isNotEmpty;
    final text = r.switchedTo == null
        ? s.t(named ? 'farm_revoked_none' : 'farm_revoked_gone_none', {'name': r.farmName})
        : s.t(named ? 'farm_revoked_switched' : 'farm_revoked_gone_switched', {'name': r.farmName, 'other': r.switchedToName ?? ''});
    _messengerKey.currentState?.showSnackBar(SnackBar(content: Text(text), duration: const Duration(seconds: 8)));
    if (r.switchedTo == null) {
      unawaited(ref.read(notificationServiceProvider).scheduleReminders(const [], title: (_, __) => '', body: (_, __) => ''));
    }
  }

  @override
  Widget build(BuildContext context) {
    final lang = ref.watch(sessionProvider.select((s) => s.language));
    ref.listen<SyncEngine>(syncEngineProvider, (_, sync) {
      final r = sync.lastRevocation;
      if (r != null) _onRevocation(r, lang);
    });
    final hasFarm = ref.watch(sessionProvider.select((s) => s.farmId != null));
    if (hasFarm) {
      ref.listen<AsyncValue<List<ReminderView>>>(remindersProvider, (prev, next) {
        final v = next.valueOrNull;
        if (v != null) _reschedule(v, lang);
      });
    }
    return MaterialApp.router(
      title: 'RecallFarm',
      debugShowCheckedModeBanner: false,
      theme: AppTheme.dark(),
      locale: Locale(lang),
      supportedLocales: const [Locale('fr'), Locale('en')],
      localizationsDelegates: GlobalMaterialLocalizations.delegates,
      routerConfig: _router,
      scaffoldMessengerKey: _messengerKey,
      builder: (context, child) {
        // Accessibility: honour text scaling up to 1.3 (layouts are tested at 360×640).
        final mq = MediaQuery.of(context);
        final scaler = mq.textScaler.clamp(minScaleFactor: 1.0, maxScaleFactor: 1.3);
        return MediaQuery(
          data: mq.copyWith(textScaler: scaler),
          child: RfTopBarFrame(
            router: _router,
            navigatorKey: _rootKey,
            modalObserver: _modals,
            child: child ?? const SizedBox.shrink(),
          ),
        );
      },
    );
  }
}
