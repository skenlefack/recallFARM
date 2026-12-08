import '../util/dates.dart';

/// Provisional account window (lot P1.4 MS-04, EF-AUT-02, ADR-018 « Consequences »). An account created offline and
/// never synced may write until midnight, in the DEVICE time zone, at the end of the day « local creation date +
/// duration_days » of the `trial` pack object (bundled packs included); the server decides at the first sync. The
/// window is local only and never extends what the server grants: once synced, the signed rights decide.

/// Instant (device local time) from which a provisional account created on [createdOn] (YYYY-MM-DD, device date) can
/// no longer write: 00:00 of the day after « [createdOn] + [durationDays] ». Null when [createdOn] is unreadable.
DateTime? provisionalDeadline(String createdOn, int durationDays) {
  final d = parseDateLoose(createdOn);
  if (d == null) return null;
  return DateTime(d.year, d.month, d.day + durationDays + 1);
}

/// `duration_days` of the first `trial` object of [trials] (`Resolution.ofKind('trial')`): a whole number of days,
/// zero or more; null when there is no usable object.
int? trialDurationDays(Iterable<Map<String, dynamic>> trials) {
  for (final t in trials) {
    final v = t['duration_days'];
    if (v is num && v >= 0 && v == v.roundToDouble()) return v.toInt();
  }
  return null;
}
