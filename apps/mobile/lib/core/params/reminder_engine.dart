// Pure Dart — no Flutter imports. Contract: packages/params/ENGINES.md §2
import 'entities.dart' show isIntegral, isIsoDate;
import 'expr/evaluator.dart' show formatDate, parseDateLoose;

class ComputedReminder {
  const ComputedReminder({
    required this.step,
    required this.disease,
    required this.dueDate,
    required this.status,
    required this.priority,
    required this.kind,
    this.route,
    this.certificate = false,
  });

  final String step;
  final String? disease;

  /// `YYYY-MM-DD`
  final String dueDate;

  /// `en_retard` | `aujourdhui` | `a_venir`
  final String status;

  /// `haute` | `normale`
  final String priority;

  /// `protocole` | `recurrent` | `manuel`
  final String kind;
  final String? route;
  final bool certificate;

  Map<String, dynamic> toJson() => {
        'step': step,
        'disease': disease,
        'due_date': dueDate,
        'status': status,
        'priority': priority,
        'kind': kind,
      };

  @override
  String toString() => toJson().toString();
}

class HealthEventInput {
  const HealthEventInput({
    required this.eventDate,
    this.protocolStep,
    this.disease,
    this.nextDue,
  });

  factory HealthEventInput.fromJson(Map<String, dynamic> j) => HealthEventInput(
        eventDate: j['event_date'].toString(),
        protocolStep: j['protocol_step']?.toString(),
        disease: j['disease']?.toString(),
        nextDue: j['next_due']?.toString(),
      );

  final String eventDate;
  final String? protocolStep;
  final String? disease;
  final String? nextDue;
}

class NotificationSlot {
  const NotificationSlot({
    required this.offset,
    required this.sendDate,
    required this.channels,
    this.fallback = const <String>[],
  });
  final int offset;
  final String sendDate;

  /// What leaves first: `app` always at the head, then the allowed channels (rule 6.e).
  final List<String> channels;

  /// Fallback channels in order, tried by the scheduler only after a failure or bounce (rule 6.e).
  final List<String> fallback;

  /// `fallback` only when not empty (rule 6.f).
  Map<String, dynamic> toJson() => {
        'offset': offset,
        'send_date': sendDate,
        'channels': channels,
        if (fallback.isNotEmpty) 'fallback': fallback,
      };
}

/// Contact of the recipient (rule 6.c): [emailVerified] = the address is usable (verified, no recent bounce).
class ReminderContact {
  const ReminderContact({this.emailVerified = false});

  /// Only a JSON `true` allows the e-mail (`contact.email_verified === true` in TS).
  factory ReminderContact.fromJson(Map<String, dynamic> json) =>
      ReminderContact(emailVerified: json['email_verified'] == true);

  final bool emailVerified;
}

/// Channels read by rule 6.b; any other value is ignored.
const List<String> _kKnownChannels = ['app', 'email', 'sms', 'whatsapp'];

/// Channels that may appear in `channel_priority` (rule 6.d).
const List<String> _kExternalChannels = ['email', 'sms', 'whatsapp'];

/// Keeps the first copy of each value, in order.
List<T> _uniq<T>(Iterable<T> xs) {
  final out = <T>[];
  for (final x in xs) {
    if (!out.contains(x)) out.add(x);
  }
  return out;
}

/// Bound of `offset_days` (absolute) and of `every_days` (rule 8, ENGINES.md §2).
const int kMaxEngineDays = 36500;

bool _isText(Object? v) => v is String && v.isNotEmpty;

bool _isDayCount(Object? v, int min, int max) => isIntegral(v) && (v as num) >= min && v <= max;

class ReminderEngine {
  ReminderEngine._();

  /// Invalid elements of [protocol] (rule 8, ENGINES.md §2), pure: steps in order (`offset_days`, `code`,
  /// `disease`), then the recurrence (`recurring.every_days`, `recurring.disease`, `recurring.after_step`).
  /// Twin of `protocolIssues` (reminders.ts). An element listed here produces no reminder.
  static List<Map<String, Object?>> protocolIssues(Object? protocol) {
    final p = protocol is Map ? protocol : const {};
    final code = p['code'] is String ? p['code'] as String : '';
    final out = <Map<String, Object?>>[];
    void add(String? step, String field) => out.add({'protocol': code, 'step': step, 'field': field, 'reason': 'invalide'});
    final steps = p['steps'];
    for (final raw in steps is List ? steps : const []) {
      final st = raw is Map ? raw : const {};
      final step = st['code'] is String ? st['code'] as String : null;
      if (!_isDayCount(st['offset_days'], -kMaxEngineDays, kMaxEngineDays)) add(step, 'offset_days');
      if (!_isText(st['code'])) add(step, 'code');
      if (!_isText(st['disease'])) add(step, 'disease');
    }
    final rec = p['recurring'];
    if (rec != null) {
      final r = rec is Map ? rec : const {};
      if (!_isDayCount(r['every_days'], 1, kMaxEngineDays)) add(null, 'recurring.every_days');
      if (!_isText(r['disease'])) add(null, 'recurring.disease');
      if (r.containsKey('after_step') && r['after_step'] is! String) add(null, 'recurring.after_step');
    }
    return out;
  }

  static const int ignoreAfterDays = 30;

  static DateTime _d(String s) {
    final d = parseDateLoose(s);
    if (d == null) throw FormatException('Invalid date: $s');
    return d;
  }

  static DateTime _add(DateTime d, int days) => DateTime.utc(d.year, d.month, d.day + days);

  static String statusFor(String dueDate, String today) {
    final due = _d(dueDate);
    final t = _d(today);
    if (t.isAfter(due)) return 'en_retard';
    if (t.isAtSameMomentAs(due)) return 'aujourdhui';
    return 'a_venir';
  }

  /// Computes open reminders for one subject.
  ///
  /// [protocol] is a resolved `vaccination_protocol` object; [diseases] maps a
  /// disease code to its resolved `disease` object (for `notifiable`);
  /// [subject] carries `start_date` / `birth_date` and `created_at`.
  static List<ComputedReminder> compute({
    required Map<String, dynamic> protocol,
    required Map<String, Map<String, dynamic>> diseases,
    required Map<String, dynamic> subject,
    required List<HealthEventInput> events,
    required String today,
  }) {
    // Rule 8: an act whose event_date is not a valid `YYYY-MM-DD` is ignored; an invalid step or recurrence is
    // ignored, never preventing the others; a reference date that is not a valid date -> no protocol reminder.
    events = [for (final e in events) if (isIsoDate(e.eventDate)) e];
    final issues = protocolIssues(protocol);
    final invalidSteps = {for (final i in issues) i['step']};
    final recurringOk = !issues.any((i) => i['step'] == null && (i['field'] as String).startsWith('recurring.'));
    final out = <ComputedReminder>[];
    final mandatory = protocol['mandatory'] == true;
    String priorityFor(String? disease) {
      final notifiable = disease != null && diseases[disease]?['notifiable'] == true;
      return (notifiable || mandatory) ? 'haute' : 'normale';
    }

    final refKey = (protocol['reference'] ?? 'start_date').toString();
    final refRaw = subject[refKey];
    final doneSteps = <String>{
      for (final e in events)
        if (e.protocolStep != null) e.protocolStep!
    };

    final createdRaw = subject['created_at']?.toString();
    final created = createdRaw != null ? parseDateLoose(createdRaw) : null;
    final ignoreBefore = created != null ? _add(created, -ignoreAfterDays) : null;

    final refInvalid = refRaw != null && !isIsoDate(refRaw);
    if (refRaw != null && !refInvalid) {
      final ref = _d(refRaw.toString());
      final steps = protocol['steps'];
      if (steps is List) {
        for (final s in steps) {
          if (s is! Map) continue;
          final code = s['code'];
          if (!_isText(code) || invalidSteps.contains(code) || doneSteps.contains(code)) continue;
          final offset = (s['offset_days'] as num).toInt();
          final due = _add(ref, offset);
          if (ignoreBefore != null && due.isBefore(ignoreBefore)) continue; // `ignore`
          final dueStr = formatDate(due);
          final disease = s['disease']?.toString();
          out.add(ComputedReminder(
            step: code as String,
            disease: disease,
            dueDate: dueStr,
            status: statusFor(dueStr, today),
            priority: priorityFor(disease),
            kind: 'protocole',
            route: s['route']?.toString(),
            certificate: s['certificate'] == true,
          ));
        }
      }
    }

    // Recurrence: only the next occurrence is materialised.
    final rec = protocol['recurring'];
    if (rec is Map && recurringOk && !refInvalid) {
      final afterStep = rec['after_step']?.toString();
      final disease = rec['disease']?.toString();
      final every = (rec['every_days'] as num?)?.toInt();
      if (afterStep != null && every != null && every > 0 && doneSteps.contains(afterStep)) {
        DateTime? last;
        for (final e in events) {
          if (e.protocolStep == afterStep) {
            final d = _d(e.eventDate);
            if (last == null || d.isAfter(last)) last = d;
          }
        }
        if (last != null && disease != null) {
          final recurrentStep = '${disease}_recurrent';
          DateTime latest = last;
          for (final e in events) {
            final sameDisease = e.disease == disease || e.protocolStep == recurrentStep;
            if (!sameDisease) continue;
            final d = _d(e.eventDate);
            if (d.isAfter(latest)) latest = d;
          }
          final dueStr = formatDate(_add(latest, every));
          out.add(ComputedReminder(
            step: recurrentStep,
            disease: disease,
            dueDate: dueStr,
            status: statusFor(dueStr, today),
            priority: priorityFor(disease),
            kind: 'recurrent',
            route: rec['route']?.toString(),
            certificate: rec['certificate'] == true,
          ));
        }
      }
    }

    // Manual reminders: off-protocol act with `next_due`, unless superseded by a later act.
    for (final e in events) {
      if (e.protocolStep != null || !isIsoDate(e.nextDue)) continue;
      final at = _d(e.eventDate);
      final superseded = events.any((o) =>
          !identical(o, e) &&
          o.disease != null &&
          o.disease == e.disease &&
          _d(o.eventDate).isAfter(at));
      if (superseded) continue;
      final dueStr = formatDate(_d(e.nextDue!));
      out.add(ComputedReminder(
        step: 'manuel_${e.disease ?? 'acte'}',
        disease: e.disease,
        dueDate: dueStr,
        status: statusFor(dueStr, today),
        priority: priorityFor(e.disease),
        kind: 'manuel',
      ));
    }

    // Stable sort by due date.
    final indexed = [for (var i = 0; i < out.length; i++) MapEntry(i, out[i])];
    indexed.sort((a, b) {
      final c = a.value.dueDate.compareTo(b.value.dueDate);
      return c != 0 ? c : a.key.compareTo(b.key);
    });
    return [for (final e in indexed) e.value];
  }

  /// Rule 6 revised (ENGINES.md §2, D-14): notification plan of an open reminder. Pure; twin of `notificationPlan`
  /// (apps/api/src/params/engine/reminders.ts), vectors `reminders.json` groups `notification_plan` and `delivery_plan`.
  /// `email` needs [contact] with a verified address (no entitlement), `sms` needs `rappels_sms`, `whatsapp` needs
  /// `rappels_whatsapp` (`*` grants both, never the e-mail). Without `channel_priority` every allowed channel leaves
  /// together; with it, `channels` carries the first allowed channel of the priority and `fallback` the rest.
  static List<NotificationSlot> notificationPlan({
    required String dueDate,
    required Map<String, dynamic> reminderPlan,
    required Iterable<String> entitlements,
    ReminderContact? contact,
  }) {
    final features = entitlements.toSet();
    final allowAll = features.contains('*');
    bool allowed(String c) =>
        c == 'app' ||
        (c == 'email' && contact != null && contact.emailVerified) ||
        (c == 'sms' && (allowAll || features.contains('rappels_sms'))) ||
        (c == 'whatsapp' && (allowAll || features.contains('rappels_whatsapp')));
    final rawOffsets = reminderPlan['offsets_days'];
    final offsets = _uniq([
      if (rawOffsets is List)
        for (final o in rawOffsets)
          if (isIntegral(o)) (o as num).toInt(),
    ])
      ..sort();
    final rawPrio = reminderPlan['channel_priority'];
    final priority = _uniq<String>([
      if (rawPrio is List)
        for (final c in rawPrio)
          if (c is String && _kExternalChannels.contains(c)) c,
    ]);
    final byOffset = reminderPlan['channels'];
    final due = _d(dueDate);
    final out = <NotificationSlot>[];
    for (final off in offsets) {
      final raw = byOffset is Map ? byOffset[off.toString()] : null;
      final declared = _uniq<String>([
        for (final c in (raw is List ? raw : const ['app']))
          if (c is String && _kKnownChannels.contains(c)) c,
      ]);
      final ok = [for (final c in declared) if (c != 'app' && allowed(c)) c];
      final sendDate = formatDate(_add(due, off));
      if (priority.isEmpty) {
        out.add(NotificationSlot(offset: off, sendDate: sendDate, channels: ['app', ...ok]));
        continue;
      }
      // Chain = allowed declared channels of the priority, in the order of the priority (values are distinct).
      final chain = [for (final c in priority) if (ok.contains(c)) c];
      out.add(NotificationSlot(
        offset: off,
        sendDate: sendDate,
        channels: ['app', for (final c in ok) if (!priority.contains(c)) c, ...chain.take(1)],
        fallback: chain.skip(1).toList(),
      ));
    }
    return out;
  }
}
