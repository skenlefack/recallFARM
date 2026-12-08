import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../../core/data/models.dart';
import '../../core/data/providers.dart';
import '../../core/data/reminder_writes.dart';
import '../../core/util/dates.dart';
import '../../core/util/ids.dart';

/// Reminder actions, all offline-capable, behind the local write gate of the farm (MS-02, `ReminderWrites`):
/// - confirm (« Fait », always allowed in read-only): records the act locally (the engine closes the step) and, for a
///   server-known reminder, queues `POST /reminders/:id/confirm`; a stock consumption is skipped in read-only;
/// - snooze (≤ +14 d) / cancel: local override + queued call; refused in read-only (`ReadOnlyException`).
class ReminderActions {
  ReminderActions(this.ref);
  final WidgetRef ref;

  static String eventTypeFor(String? disease) => disease == 'vermifugation' ? 'deparasitage' : 'vaccination';

  ReminderWrites get _writes => ReminderWrites(ref.read(repositoryProvider), ref.read(localDbProvider));

  Future<HealthEvent> confirm(ReminderView r, {Map<String, dynamic> extra = const {}, Map<String, dynamic>? stockMovement}) {
    final farmId = ref.read(sessionProvider).farmId!;
    final event = <String, dynamic>{
      'id': Ids.newId(),
      'subject_type': r.subjectType,
      'subject_id': r.subjectId,
      'event_type': eventTypeFor(r.disease),
      if (r.disease != null) 'disease': r.disease,
      'event_date': Dates.today(),
      if (r.kind != 'manuel') 'protocol_step': r.step,
      if (r.route != null) 'dose_route': r.route,
      ...extra,
    };
    return _writes.confirm(farmId, r, event, stockMovement: stockMovement);
  }

  Future<void> snooze(ReminderView r, String until) => _writes.snooze(ref.read(sessionProvider).farmId, r, until);

  Future<void> cancel(ReminderView r, String reason) => _writes.cancel(ref.read(sessionProvider).farmId, r, reason);
}
