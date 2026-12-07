// Pure Dart — no Flutter imports. Contract: packages/params/ENGINES.md §8 (ADR-018 annexes A and C; D-11, EF-ABO-02,
// RG-ABO-01). Twin of apps/api/src/params/engine/entitlements.ts: both pass packages/params/vectors/entitlements.json
// groups `state` and `per_farm` (RG-PAR-02). The server is the authority; this engine decides offline, per farm, from
// the signed token v2 (reserve of grants, account indices, farms[]) and the `entitlement_policy` of the packs.
// The trial window (annexe B) is computed by the server only (no IANA database here, Q-PAR-SPEC-04).
// No clock (the caller gives `now`), no plan, country or species written here.

/// Status of the rights (`entitlementState`).
const String kStatusTrial = 'essai';
const String kStatusActive = 'actif';
const String kStatusGrace = 'grace';
const String kStatusReadOnly = 'lecture_seule';

/// State of the rights at an instant (annexe A). Output instants are UTC with milliseconds.
class EntitlementState {
  const EntitlementState({
    required this.status,
    required this.plan,
    required this.readOnly,
    required this.readOnlyReason,
    required this.endsAt,
    required this.readOnlySince,
    required this.grant,
  });

  /// `essai` | `actif` | `grace` | `lecture_seule`.
  final String status;
  final String? plan;
  final bool readOnly;

  /// `essai_termine` | `abonnement_termine` | `aucun_droit` when [readOnly].
  final String? readOnlyReason;

  /// End of the current phase; null = no end, or read-only.
  final String? endsAt;

  /// Instant the read-only mode started when known and past.
  final String? readOnlySince;

  /// Index in the given grants of the right that decides the state; null without any right.
  final int? grant;

  EntitlementState withGrant(int? g) => EntitlementState(
      status: status, plan: plan, readOnly: readOnly, readOnlyReason: readOnlyReason, endsAt: endsAt, readOnlySince: readOnlySince, grant: g);

  Map<String, Object?> toJson() => {
        'status': status,
        'plan': plan,
        'read_only': readOnly,
        'read_only_reason': readOnlyReason,
        'ends_at': endsAt,
        'read_only_since': readOnlySince,
        'grant': grant,
      };
}

final RegExp _instant =
    RegExp(r'^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?(?:Z|([+-])(\d{2}):(\d{2}))$');

/// Days since 1970-01-01 of a proleptic Gregorian date (year >= 1).
int _daysFromCivil(int y, int m, int d) {
  final yy = m <= 2 ? y - 1 : y;
  final era = yy ~/ 400;
  final yoe = yy - era * 400;
  final doy = (153 * (m > 2 ? m - 3 : m + 9) + 2) ~/ 5 + d - 1;
  return era * 146097 + yoe * 365 + yoe ~/ 4 - yoe ~/ 100 + doy - 719468;
}

int _daysInMonth(int y, int m) {
  if (m == 2) return y % 4 == 0 && (y % 100 != 0 || y % 400 == 0) ? 29 : 28;
  return const [4, 6, 9, 11].contains(m) ? 30 : 31;
}

final int _minMs = _daysFromCivil(1, 1, 1) * 86400000;
final int _maxMs = _daysFromCivil(10000, 1, 1) * 86400000 - 1;

/// Milliseconds since the epoch of a strict ISO 8601 instant WITH offset (`Z` or `±HH:MM`), seconds and fraction
/// optional, fraction truncated to the millisecond; null when unreadable (not a string, no offset, impossible date or
/// time, outside years 0001-9999). Same grammar as the TypeScript twin: never the lenient DateTime.parse.
int? parseInstant(Object? v) {
  final m = v is String ? _instant.firstMatch(v) : null;
  if (m == null) return null;
  final y = int.parse(m[1]!), mo = int.parse(m[2]!), d = int.parse(m[3]!), h = int.parse(m[4]!), mi = int.parse(m[5]!);
  final s = m[6] == null ? 0 : int.parse(m[6]!);
  final frac = m[7] == null ? 0 : int.parse(m[7]!.padRight(3, '0').substring(0, 3));
  final off = m[8] == null ? 0 : (m[8] == '-' ? -1 : 1) * (int.parse(m[9]!) * 60 + int.parse(m[10]!));
  if (y < 1 || mo < 1 || mo > 12 || d < 1 || d > _daysInMonth(y, mo) || h > 23 || mi > 59 || s > 59) return null;
  if (m[8] != null && (int.parse(m[9]!) > 23 || int.parse(m[10]!) > 59)) return null;
  final ms = (((_daysFromCivil(y, mo, d) * 24 + h) * 60 + mi) * 60 + s) * 1000 + frac - off * 60000;
  return ms < _minMs || ms > _maxMs ? null : ms;
}

String? _iso(int? ms) => ms == null ? null : DateTime.fromMillisecondsSinceEpoch(ms, isUtc: true).toIso8601String();

/// An integer as JSON gives it (JavaScript's Number.isInteger: 1 and 1.0 alike); null otherwise.
num? _integral(Object? v) {
  if (v is int) return v;
  if (v is double && v.isFinite && v == v.truncateToDouble()) return v;
  return null;
}

/// A field read as an instant: absent (null), unreadable ([_Instant.invalid]) or milliseconds.
class _Instant {
  const _Instant(this.ms, {this.invalid = false});
  final int? ms;
  final bool invalid;
}

_Instant _instantField(Object? v) {
  if (v == null) return const _Instant(null);
  final ms = parseInstant(v);
  return ms == null ? const _Instant(null, invalid: true) : _Instant(ms);
}

class _Grant {
  _Grant(this.kind, this.plan, this.rank, this.state, this.expiresAt, this.graceUntil);
  final String kind;
  final String plan;
  final num rank;
  final Object? state;
  final Object? expiresAt;
  final Object? graceUntil;
}

/// A grant the engine can read: known kind, integer rank, plan code. Any other entry is ignored (never a right).
_Grant? _wellFormed(Object? g) {
  if (g is! Map) return null;
  final kind = g['kind'];
  final rank = _integral(g['rank']);
  final plan = g['plan'];
  if ((kind != 'essai' && kind != 'paye') || rank == null || plan is! String) return null;
  return _Grant(kind as String, plan, rank, g['state'], g['expires_at'], g['grace_until']);
}

class _Evaluated {
  _Evaluated(this.g, this.i, {required this.alive, this.phase, this.end, this.boundary});
  final _Grant g;
  final int i;
  final bool alive;
  final String? phase;

  /// End of the current phase (alive only); null = no end.
  final int? end;

  /// End of the rights (not alive); null = unknown.
  final int? boundary;

  /// The same evaluation at position [pos] of another list (tie-break and output index).
  _Evaluated at(int pos) => _Evaluated(g, pos, alive: alive, phase: phase, end: end, boundary: boundary);
}

_Evaluated _evaluate(_Grant g, int i, int now) {
  final exp = _instantField(g.expiresAt);
  _Evaluated dead(int? boundary) => _Evaluated(g, i, alive: false, boundary: boundary);
  if (g.kind == 'essai') {
    // A1: a trial never has a grace; without a readable end it is over (end unknown).
    final boundary = exp.ms;
    if (g.state != 'en_cours' || boundary == null || now >= boundary) return dead(boundary);
    return _Evaluated(g, i, alive: true, phase: kStatusTrial, end: boundary, boundary: boundary);
  }
  // A2: paid right. One unreadable instant: over, end unknown (never "without end").
  final grace = _instantField(g.graceUntil);
  if (exp.invalid || grace.invalid) return dead(null);
  final boundary = grace.ms ?? exp.ms;
  if (g.state != 'en_cours') return dead(boundary);
  if (exp.ms == null || now < exp.ms!) return _Evaluated(g, i, alive: true, phase: kStatusActive, end: exp.ms, boundary: boundary);
  if (grace.ms != null && now < grace.ms!) return _Evaluated(g, i, alive: true, phase: kStatusGrace, end: grace.ms, boundary: boundary);
  return dead(boundary);
}

/// Order of two ends where null means "no end" (latest): negative when [a] ends later.
int _laterFirst(int? a, int? b) {
  if (a == b) return 0;
  if (a == null) return -1;
  if (b == null) return 1;
  return b.compareTo(a);
}

/// Order of two boundaries where null means "unknown" (after any known one): negative when [a] comes first.
int _knownLatestFirst(int? a, int? b) {
  if (a == b) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return b.compareTo(a);
}

int _nowMs(Object now) {
  final t = now is DateTime ? now.millisecondsSinceEpoch : parseInstant(now);
  if (t == null) throw ArgumentError.value(now, 'now', 'not a readable instant');
  return t;
}

/// Annexe A on evaluated grants ([_Evaluated.i] = position in the list given by the caller).
EntitlementState _decide(List<_Evaluated> ev, int t) {
  final alive = ev.where((e) => e.alive).toList();
  if (alive.isNotEmpty) {
    alive.sort((a, b) {
      var c = b.g.rank.compareTo(a.g.rank);
      if (c != 0) return c;
      c = (a.g.kind == 'paye' ? 0 : 1) - (b.g.kind == 'paye' ? 0 : 1);
      if (c != 0) return c;
      c = (a.phase == kStatusGrace ? 1 : 0) - (b.phase == kStatusGrace ? 1 : 0);
      if (c != 0) return c;
      c = _laterFirst(a.end, b.end);
      return c != 0 ? c : a.i - b.i;
    });
    final best = alive.first;
    return EntitlementState(
        status: best.phase!, plan: best.g.plan, readOnly: false, readOnlyReason: null, endsAt: _iso(best.end), readOnlySince: null, grant: best.i);
  }
  if (ev.isEmpty) {
    return const EntitlementState(
        status: kStatusReadOnly, plan: null, readOnly: true, readOnlyReason: 'aucun_droit', endsAt: null, readOnlySince: null, grant: null);
  }
  final sorted = List<_Evaluated>.of(ev)
    ..sort((a, b) {
      final k = _knownLatestFirst(a.boundary, b.boundary);
      if (k != 0) return k;
      final r = b.g.rank.compareTo(a.g.rank);
      return r != 0 ? r : a.i - b.i;
    });
  final last = sorted.first;
  final since = last.boundary != null && last.boundary! <= t ? last.boundary : null;
  return EntitlementState(
    status: kStatusReadOnly,
    plan: last.g.plan,
    readOnly: true,
    readOnlyReason: last.g.kind == 'essai' ? 'essai_termine' : 'abonnement_termine',
    endsAt: null,
    readOnlySince: _iso(since),
    grant: last.i,
  );
}

/// Annexe A: state of the rights at [now] (an ISO 8601 instant with offset, or a DateTime) from [grants] (JSON maps,
/// half-open intervals). A3 among the live rights: highest rank, then paid before trial, then active before grace, then
/// latest end (null = no end), then first index. A4 none alive: read-only, plan of the right with the latest known end
/// (unknown after, then rank, then index), readOnlySince = that end when past. A5 no right: `aucun_droit`.
/// Throws ArgumentError when [now] is not a readable instant (a caller error, never a data error).
EntitlementState entitlementState({required Object now, required List<Object?> grants}) {
  final t = _nowMs(now);
  final ev = <_Evaluated>[];
  for (var i = 0; i < grants.length; i++) {
    final g = _wellFormed(grants[i]);
    if (g != null) ev.add(_evaluate(g, i, t));
  }
  return _decide(ev, t);
}

/// A write the caller wants to make: on a farm (or none), owned by the account or not, and its business action
/// (`ecriture`, or an action of `entitlement_policy.read_only_allowed_actions` such as `rappel_fait`).
class WriteTarget {
  const WriteTarget(this.farmId, {required this.owned, required this.action});
  factory WriteTarget.fromJson(Map<dynamic, dynamic> j) {
    final farm = j['farm_id'];
    // Same reading as the TypeScript twin (RG-PAR-02): farm_id not a string -> null, owned only when exactly true,
    // action not a string -> '' (never converted).
    final action = j['action'];
    return WriteTarget(farm is String ? farm : null, owned: j['owned'] == true, action: action is String ? action : '');
  }

  final String? farmId;

  /// The account owns the farm (created offline included).
  final bool owned;
  final String action;

  @override
  String toString() => 'WriteTarget($farmId, owned: $owned, action: $action)';
}

/// A farm of the token with the indices (in the reserve) of its rights: owner and organisation of the farm.
/// A farm whose farm_id is not a string is read with [farmId] null and ignored by [writeDecisions].
class FarmGrants {
  const FarmGrants(this.farmId, this.grants);
  factory FarmGrants.fromJson(Map<dynamic, dynamic> j) {
    final id = j['farm_id'];
    final g = j['grants'];
    return FarmGrants(id is String ? id : null, g is List ? List<Object?>.from(g) : const []);
  }

  final String? farmId;
  final List<Object?> grants;
}

/// Decision for one target (annexe C).
class WriteDecision {
  const WriteDecision({required this.scope, required this.status, required this.plan, required this.readOnly, required this.allowed, this.state});

  /// `ferme` | `compte` | `serveur`.
  final String scope;
  final String? status;
  final String? plan;
  final bool readOnly;
  final bool allowed;

  /// Full state of the scope (grant = index in the reserve); null for scope `serveur`.
  final EntitlementState? state;

  Map<String, Object?> toJson() =>
      {'scope': scope, 'status': status, 'plan': plan, 'read_only': readOnly, 'allowed': allowed, 'state': state?.toJson()};
}

/// Annexe C: decision per target. C1 farm in the token: annexe A on its rights. C2 farm absent: owned by the account
/// (created offline) -> the account's rights; otherwise the server decides (allowed locally; held or 403 possible).
/// C3 no farm: the account's rights. C4 allowed when not read-only, or when the action is in [allowedActions].
/// An index outside the reserve is ignored (it never gives a right). Each farm and the account are evaluated once.
List<WriteDecision> writeDecisions({
  required Object now,
  required List<Object?> grants,
  required List<Object?> account,
  required List<FarmGrants> farms,
  required List<WriteTarget> targets,
  required List<String> allowedActions,
}) {
  // Each grant of the reserve is read and evaluated once (it depends on the grant and [now] only); a farm only sorts.
  final t = _nowMs(now);
  final evaluated = <_Evaluated?>[
    for (var i = 0; i < grants.length; i++)
      if (_wellFormed(grants[i]) case final g?) _evaluate(g, i, t) else null,
  ];
  EntitlementState evalOf(List<Object?> idx) {
    final valid = <int>[];
    for (final x in idx) {
      final i = _integral(x);
      if (i != null && i >= 0 && i < grants.length) valid.add(i.toInt());
    }
    final subset = <_Evaluated>[];
    for (var pos = 0; pos < valid.length; pos++) {
      final e = evaluated[valid[pos]];
      if (e != null) subset.add(e.at(pos));
    }
    final st = _decide(subset, t);
    return st.withGrant(st.grant == null ? null : valid[st.grant!]);
  }

  final farmGrants = <String, List<Object?>>{};
  for (final f in farms) {
    final id = f.farmId;
    if (id != null) farmGrants.putIfAbsent(id, () => f.grants);
  }
  final cache = <String, EntitlementState>{};
  EntitlementState? accountState;
  return [
    for (final target in targets)
      () {
        final id = target.farmId;
        final fg = id == null ? null : farmGrants[id];
        final String scope;
        final EntitlementState st;
        if (fg != null) {
          scope = 'ferme';
          st = cache.putIfAbsent(id!, () => evalOf(fg));
        } else if (id == null || target.owned) {
          scope = 'compte';
          st = accountState ??= evalOf(account);
        } else {
          return const WriteDecision(scope: 'serveur', status: null, plan: null, readOnly: false, allowed: true);
        }
        final allowed = !st.readOnly || allowedActions.contains(target.action);
        return WriteDecision(scope: scope, status: st.status, plan: st.plan, readOnly: st.readOnly, allowed: allowed, state: st);
      }(),
  ];
}
