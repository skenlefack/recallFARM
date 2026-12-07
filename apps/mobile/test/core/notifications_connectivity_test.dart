import 'dart:async';

import 'package:connectivity_plus/connectivity_plus.dart';
import 'package:flutter_local_notifications/flutter_local_notifications.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:recallfarm/core/data/models.dart';
import 'package:recallfarm/core/notifications/notification_service.dart';
import 'package:recallfarm/core/sync/connectivity_service.dart';
import 'package:recallfarm/core/util/dates.dart';
import 'package:timezone/timezone.dart' as tz;

/// EF-NOT (rappels locaux J-7, J-1, J, J+3 a 08:00, hors ligne) et reseau.
class _Plugin implements FlutterLocalNotificationsPlugin {
  bool failInit = false;
  bool failSchedule = false;
  NotificationAppLaunchDetails? launch;
  void Function(NotificationResponse)? onTap;
  final List<PendingNotificationRequest> pending = [];
  final List<int> cancelled = [];
  final List<({int id, String? title, String? body, tz.TZDateTime at, String? payload})> scheduled = [];
  final List<({int id, String? title, String? payload})> shown = [];

  @override
  Future<bool?> initialize(InitializationSettings s,
      {DidReceiveNotificationResponseCallback? onDidReceiveNotificationResponse,
      DidReceiveBackgroundNotificationResponseCallback? onDidReceiveBackgroundNotificationResponse}) async {
    if (failInit) throw StateError('no plugin');
    onTap = onDidReceiveNotificationResponse;
    return true;
  }

  @override
  Future<NotificationAppLaunchDetails?> getNotificationAppLaunchDetails() async => launch;

  @override
  Future<List<PendingNotificationRequest>> pendingNotificationRequests() async => pending;

  @override
  Future<void> cancel(int id, {String? tag}) async => cancelled.add(id);

  @override
  Future<void> show(int id, String? title, String? body, NotificationDetails? d, {String? payload}) async =>
      shown.add((id: id, title: title, payload: payload));

  @override
  dynamic noSuchMethod(Invocation i) {
    if (i.memberName == #zonedSchedule) {
      if (failSchedule) return Future<void>.error(StateError('boom'));
      final a = i.positionalArguments;
      scheduled.add((
        id: a[0] as int,
        title: a[1] as String?,
        body: a[2] as String?,
        at: a[3] as tz.TZDateTime,
        payload: i.namedArguments[#payload] as String?
      ));
      return Future<void>.value();
    }
    if (i.memberName == #resolvePlatformSpecificImplementation) return null;
    throw UnimplementedError('${i.memberName}');
  }
}

ReminderView _r(String key, String due, {String status = 'a_venir'}) => ReminderView(
    key: key, subjectType: 'batch', subjectId: 's', subjectName: 'n', step: 'st', disease: null, dueDate: due, status: status, priority: 'normale', kind: 'k');

class _Conn implements Connectivity {
  final ctrl = StreamController<List<ConnectivityResult>>.broadcast();
  List<ConnectivityResult> now = [ConnectivityResult.wifi];
  bool fail = false;
  @override
  Future<List<ConnectivityResult>> checkConnectivity() async {
    if (fail) throw StateError('no plugin');
    return now;
  }

  @override
  Stream<List<ConnectivityResult>> get onConnectivityChanged => ctrl.stream;
}

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();

  group('NotificationService', () {
    late _Plugin plugin;
    late NotificationService svc;
    setUp(() {
      plugin = _Plugin();
      svc = NotificationService(plugin);
    });

    test('before init: nothing is scheduled, shown or granted', () async {
      expect(await svc.scheduleReminders([_r('a', '2099-01-01')], title: (r, o) => 't', body: (r, o) => 'b'), 0);
      await svc.showCriticalAlert('a1', 't', 'b');
      expect(plugin.shown, isEmpty);
      expect(await svc.requestPermission(), isFalse);
    });

    test('init failure is swallowed (notifications unavailable), service stays inert', () async {
      plugin.failInit = true;
      await svc.init();
      expect(await svc.scheduleReminders([_r('a', '2099-01-01')], title: (r, o) => 't', body: (r, o) => 'b'), 0);
    });

    test('schedules J-7, J-1, J and J+3 at 08:00 for an open reminder, skipping past slots', () async {
      await svc.init();
      await svc.init();
      final n = await svc.scheduleReminders([_r('b1:marek', '2099-03-10'), _r('b1:old', '2020-01-01'), _r('closed', '2099-03-10', status: 'confirme')],
          title: (r, o) => 'Rappel ${r.key} $o', body: (r, o) => 'corps');
      expect(n, 4);
      // Phone clock time of the instant: TZDateTime.toLocal() would use the timezone package's `local`
      // location (UTC until set), not the phone zone; 08:00 is phone time (failed on a UTC+3 machine).
      DateTime phone(tz.TZDateTime t) => DateTime.fromMillisecondsSinceEpoch(t.millisecondsSinceEpoch);
      final days = plugin.scheduled.map((s) => Dates.ymd(phone(s.at))).toList()..sort();
      expect(days, ['2099-03-03', '2099-03-09', '2099-03-10', '2099-03-13']);
      expect(plugin.scheduled.every((s) => phone(s.at).hour == 8 && phone(s.at).minute == 0), isTrue, reason: 'at 08:00');
      final order = [for (final s in plugin.scheduled) s.at];
      expect([...order]..sort(), order, reason: 'soonest first');
      expect(plugin.scheduled.first.payload, '/health/reminder/${Uri.encodeComponent('b1:marek')}');
      expect(plugin.scheduled.map((s) => s.id).toSet(), hasLength(4), reason: 'distinct stable ids');
      expect(plugin.scheduled.every((s) => s.id >= 100000), isTrue);

      // same input, same ids (rescheduling replaces, never duplicates)
      final first = plugin.scheduled.map((s) => s.id).toSet();
      plugin.scheduled.clear();
      await svc.scheduleReminders([_r('b1:marek', '2099-03-10')], title: (r, o) => 't', body: (r, o) => 'b');
      expect(plugin.scheduled.map((s) => s.id).toSet(), first);
    });

    test('a reminder due in three days only keeps its slots that are not past yet', () async {
      await svc.init();
      final due = Dates.addDays(Dates.today(), 3);
      final n = await svc.scheduleReminders([_r('k', due)], title: (r, o) => 't', body: (r, o) => 'b');
      // J-7 is past; J-1 (and J, J+3) remain, except J-1 / J slots earlier today than 08:00
      expect(n, inInclusiveRange(2, 3));
    });

    test('previous reminder notifications are cancelled, alert notifications are kept', () async {
      await svc.init();
      plugin.pending
        ..add(const PendingNotificationRequest(100005, 't', 'b', null))
        ..add(const PendingNotificationRequest(42, 't', 'b', null));
      await svc.scheduleReminders(const [], title: (r, o) => '', body: (r, o) => '');
      expect(plugin.cancelled, [100005]);
    });

    test('at most 60 notifications are scheduled, the soonest first; a failing schedule is skipped', () async {
      await svc.init();
      final many = [for (var i = 0; i < 30; i++) _r('k$i', '2099-01-${(i % 28 + 1).toString().padLeft(2, '0')}')];
      expect(await svc.scheduleReminders(many, title: (r, o) => 't', body: (r, o) => 'b'), 60);
      plugin.failSchedule = true;
      expect(await svc.scheduleReminders(many, title: (r, o) => 't', body: (r, o) => 'b'), 0);
    });

    test('critical alert: immediate notification opening the alert screen', () async {
      await svc.init();
      await svc.showCriticalAlert('a1', 'Alerte', 'Temperature');
      expect(plugin.shown.single.payload, '/alerts/a1/critical');
      expect(plugin.shown.single.id, lessThan(100000), reason: 'never collides with reminder ids');
    });

    test('taps are forwarded as route payloads; empty payloads are ignored', () async {
      await svc.init();
      final got = <String>[];
      final sub = svc.taps.listen(got.add);
      plugin.onTap!(const NotificationResponse(notificationResponseType: NotificationResponseType.selectedNotification, payload: '/alerts/a1/critical'));
      plugin.onTap!(const NotificationResponse(notificationResponseType: NotificationResponseType.selectedNotification, payload: ''));
      plugin.onTap!(const NotificationResponse(notificationResponseType: NotificationResponseType.selectedNotification));
      await Future<void>.delayed(Duration.zero);
      expect(got, ['/alerts/a1/critical']);
      await sub.cancel();
    });

    test('app launched from a notification: the tap is replayed once ready', () async {
      plugin.launch = const NotificationAppLaunchDetails(true,
          notificationResponse: NotificationResponse(notificationResponseType: NotificationResponseType.selectedNotification, payload: '/health/reminder/x'));
      final got = <String>[];
      svc.taps.listen(got.add);
      await svc.init();
      await Future<void>.delayed(Duration.zero);
      expect(got, ['/health/reminder/x']);
    });
  });

  group('ConnectivityService', () {
    test('start reads the OS state; none means offline, a change notifies', () async {
      final c = _Conn()..now = [ConnectivityResult.none];
      final s = ConnectivityService(c);
      await s.start();
      expect(s.online, isFalse);
      expect(s.osOnline, isFalse);
      var n = 0;
      s.addListener(() => n++);
      c.ctrl.add([ConnectivityResult.mobile]);
      await Future<void>.delayed(Duration.zero);
      expect(s.online, isTrue);
      expect(s.kind, 'mobile');
      expect(n, 1);
      c.ctrl.add([ConnectivityResult.wifi]);
      await Future<void>.delayed(Duration.zero);
      expect(n, 1, reason: 'no notification when the online state is unchanged');
      c.ctrl.add(const []);
      await Future<void>.delayed(Duration.zero);
      expect(s.kind, '');
      expect(s.osOnline, isFalse);
      s.dispose();
    });

    test('a failing API flags the app offline until a success or a network change', () async {
      final c = _Conn();
      final s = ConnectivityService(c);
      await s.start();
      var n = 0;
      s.addListener(() => n++);
      s.reportFailure();
      s.reportFailure();
      expect(s.online, isFalse);
      expect(s.osOnline, isTrue);
      expect(n, 1);
      s.reportSuccess();
      s.reportSuccess();
      expect(s.online, isTrue);
      expect(n, 2);
      s.reportFailure();
      c.ctrl.add([ConnectivityResult.wifi]);
      await Future<void>.delayed(Duration.zero);
      expect(s.online, isTrue, reason: 'a network change gives the API another chance');
      s.dispose();
    });

    test('plugin unavailable at start: assumed online', () async {
      final c = _Conn()..fail = true;
      final s = ConnectivityService(c);
      await s.start();
      expect(s.online, isTrue);
      s.dispose();
    });
  });
}
