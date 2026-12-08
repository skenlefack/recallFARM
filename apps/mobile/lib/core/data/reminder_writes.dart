import '../db/local_db.dart';
import '../entitlements/write_gate.dart';
import '../util/dates.dart';
import 'models.dart';
import 'repository.dart';

/// Offline writes of a reminder (confirm « Fait », snooze, cancel) behind the local write gate of the farm (lot P1.4
/// MS-02, D-11 point 6). Used by `ReminderActions` (features/health).
class ReminderWrites {
  ReminderWrites(this.repo, this.db);
  final FarmRepository repo;
  final LocalDb db;

  /// « Fait »: records [event] (the act that closes the step) with the action `rappel_fait`, always allowed in read-only
  /// by the policy, and for a server-known reminder queues `POST /reminders/:id/confirm`. [stockMovement] (consumption
  /// from the stock, an ordinary entry) is saved first when the gate allows a write on the farm, and skipped otherwise:
  /// the confirmation never fails because of it (M2).
  Future<HealthEvent> confirm(String farmId, ReminderView r, Map<String, dynamic> event,
      {Map<String, dynamic>? stockMovement}) async {
    var data = event;
    if (stockMovement != null) {
      final check = await repo.gate?.check(farmId: farmId);
      if (check == null || check.allowed) {
        final m = await repo.saveStockMovement(stockMovement);
        data = {...data, 'stock_movement_id': m['id'].toString()};
      }
    }
    final saved = await repo.saveHealthEvent(farmId, data, action: WriteActions.reminderDone);
    if (r.serverId != null) {
      final payload = Map<String, dynamic>.from(saved.data)
        ..remove('_local')
        ..remove('_dirty')
        ..remove('sync_version')
        ..remove('client_rev');
      await db.queueAction('POST', '/reminders/${r.serverId}/confirm', {'health_event': payload});
      await repo.setReminderOverride(r.key, {'confirmed_on': Dates.today()});
    } else if (r.kind == 'manuel') {
      await repo.setReminderOverride(r.key, {'confirmed_on': Dates.today()});
    }
    return saved;
  }

  /// Snooze (≤ +14 d): an ordinary write, refused in read-only ([ReadOnlyException], nothing written nor queued).
  Future<void> snooze(String? farmId, ReminderView r, String until) async {
    await repo.gate?.ensure(farmId: farmId);
    await repo.setReminderOverride(r.key, {'snoozed_until': until});
    if (r.serverId != null) {
      await db.queueAction('POST', '/reminders/${r.serverId}/snooze', {'until': until});
    }
  }

  /// Cancel: an ordinary write, refused in read-only ([ReadOnlyException], nothing written nor queued).
  Future<void> cancel(String? farmId, ReminderView r, String reason) async {
    await repo.gate?.ensure(farmId: farmId);
    await repo.setReminderOverride(r.key, {'cancelled': true, 'reason': reason});
    if (r.serverId != null) {
      await db.queueAction('POST', '/reminders/${r.serverId}/cancel', {'reason': reason});
    }
  }
}
