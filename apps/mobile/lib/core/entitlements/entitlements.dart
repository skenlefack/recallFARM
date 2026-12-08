import 'package:flutter/foundation.dart';

import '../db/local_db.dart';
import '../params/entitlement_engine.dart' as engine;
import '../params/signature.dart';

/// Rights of the account, offline (dossier 04 §4.8, ADR-018, lot P1.4 MS-01). The signed `entitlements.token` (JWS
/// Ed25519, claims v2 `x-entitlement-token` of docs/contracts/inscription-essai.openapi.json) is verified locally with
/// the cached platform public key, then the shared rule MP-02 ([engine.entitlementState], [engine.writeDecisions])
/// decides per farm. No plan, feature list, country or species is written here (ecart E5): features and quotas come
/// from the signed grants.

/// Reading of the token (revue m-7: an expired token is never confused with an absent one).
enum TokenStatus {
  /// Signature valid, `exp` not passed.
  valid,

  /// Signature valid, `exp` passed: its rights are still read (the rule gives read-only), feature screens stay readable.
  expired,

  /// Rights were received but the token is absent, its signature invalid, or the public key unknown: read-only,
  /// no paid feature.
  absent,

  /// Nothing ever received on this phone (fresh install, provisional account, after logout): the server decides at
  /// the first sync. MS-04 bounds the provisional account (EF-AUT-02).
  unsynced,
}

/// Status values outside the shared rule: `gratuit` from a server without the trial (TRIAL_ENFORCEMENT=off,
/// deprecated in EntitlementsView) and `provisoire` for [TokenStatus.unsynced] (local only, never sent).
const String kStatusFreeLegacy = 'gratuit';
const String kStatusUnsynced = 'provisoire';

/// `trial` of the token: end, last day included (country date, to display) and time zone of the country pack.
@immutable
class TrialInfo {
  const TrialInfo({this.expiresAt, this.lastDay, this.timezone});
  final DateTime? expiresAt;

  /// YYYY-MM-DD, last day included, in the country time zone (« Essai gratuit jusqu'au {last_day} inclus »).
  final String? lastDay;
  final String? timezone;
}

/// Signed rights of a v2 token, kept to decide per farm (annexe C): reserve of grants (JSON maps with `features` and
/// `quotas`), indices of the account, farms, actions allowed in read-only, and the instant of the evaluation.
@immutable
class EntitlementRights {
  const EntitlementRights({
    required this.grants,
    required this.account,
    required this.farms,
    required this.allowedActions,
    required this.now,
  });
  final List<Object?> grants;
  final List<Object?> account;
  final List<engine.FarmGrants> farms;
  final List<String> allowedActions;

  /// Effective now ([EntitlementsService.effectiveNow]) of the evaluation.
  final DateTime now;
}

/// State of the rights shown by the screens and used by the write gate (MS-02).
@immutable
class EntitlementState {
  const EntitlementState({
    required this.plan,
    required this.features,
    required this.quotas,
    required this.status,
    required this.verified,
    this.expiresAt,
    this.graceUntil,
    this.readOnly = false,
    this.readOnlyReason,
    this.readOnlySince,
    this.endsAt,
    this.trial,
    this.token = TokenStatus.valid,
    this.legacy = false,
    this.rights,
    this.allowedActions = const [],
  });

  /// Plan code of the deciding grant (read-only: the last one); null without any right.
  final String? plan;
  final Set<String> features;
  final Map<String, dynamic> quotas;

  /// `essai` | `actif` | `grace` | `lecture_seule` (shared rule), [kStatusFreeLegacy], [kStatusUnsynced].
  final String status;

  /// The token signature was verified.
  final bool verified;
  final DateTime? expiresAt;
  final DateTime? graceUntil;

  /// Writes are refused (except [allowedActions]); see the write gate for a farm.
  final bool readOnly;

  /// `essai_termine` | `abonnement_termine` | `aucun_droit` when [readOnly].
  final String? readOnlyReason;
  final DateTime? readOnlySince;

  /// End of the current phase (trial, paid, grace); null in read-only or without end.
  final DateTime? endsAt;
  final TrialInfo? trial;
  final TokenStatus token;

  /// Token of a server without the trial (v1 claims, or status `gratuit`): never read-only.
  final bool legacy;

  /// Signed v2 rights (per-farm decisions); null for a legacy, absent or constructed state.
  final EntitlementRights? rights;

  /// Actions allowed in read-only according to the token (`entitlement_policy.read_only_allowed_actions`).
  final List<String> allowedActions;

  bool has(String feature) => features.contains('*') || features.contains(feature);

  /// i18n key of the plan label (`plan_<code>`, `plan_none` without any plan).
  String get planKey => 'plan_${plan ?? 'none'}';

  /// Absent or invalid token after rights were received: read-only, no feature (m-7).
  static const none = EntitlementState(
    plan: null,
    features: {},
    quotas: {},
    status: engine.kStatusReadOnly,
    verified: false,
    readOnly: true,
    readOnlyReason: 'aucun_droit',
    token: TokenStatus.absent,
  );

  /// Nothing received yet: no feature, writes allowed locally (the server decides).
  static const unsynced = EntitlementState(
    plan: null,
    features: {},
    quotas: {},
    status: kStatusUnsynced,
    verified: false,
    token: TokenStatus.unsynced,
  );

  /// State of the rights governing [farmId] (annexe C): the farm's grants when the token lists it, otherwise the
  /// account's (farm owned by the account, created offline included). A farm the token does not list and the account
  /// does not own is decided by the server: the account state is shown. Without signed rights: this state.
  EntitlementState forFarm(String? farmId, {bool owned = false}) {
    final r = rights;
    if (r == null) return this;
    final st = engine.writeDecisions(
      now: r.now,
      grants: r.grants,
      account: r.account,
      farms: r.farms,
      targets: [engine.WriteTarget(farmId, owned: owned, action: '')],
      allowedActions: r.allowedActions,
    ).single.state;
    if (st == null) return this;
    return fromRule(st, rights: r, token: token, trial: trial);
  }

  /// Builds the state from an output of the shared rule (grant = index in the reserve of [rights]).
  static EntitlementState fromRule(
    engine.EntitlementState st, {
    required EntitlementRights rights,
    required TokenStatus token,
    required TrialInfo? trial,
  }) {
    final g = st.grant == null ? null : rights.grants[st.grant!];
    final m = g is Map ? g : const {};
    final rawFeatures = m['features'];
    final rawQuotas = m['quotas'];
    final features = <String>{
      if (rawFeatures is List)
        for (final f in rawFeatures)
          if (f is String) f,
    };
    final quotas = <String, dynamic>{
      if (rawQuotas is Map)
        for (final e in rawQuotas.entries)
          if (e.key is String && e.value is num) e.key as String: st.readOnly ? 0 : (e.value as num).toInt(),
    };
    return EntitlementState(
      plan: st.plan,
      features: features,
      quotas: quotas,
      status: st.status,
      verified: true,
      expiresAt: _instant(m['expires_at']),
      graceUntil: _instant(m['grace_until']),
      readOnly: st.readOnly,
      readOnlyReason: st.readOnlyReason,
      readOnlySince: _instant(st.readOnlySince),
      endsAt: _instant(st.endsAt),
      trial: trial,
      token: token,
      rights: rights,
      allowedActions: rights.allowedActions,
    );
  }
}

/// A strict ISO 8601 instant with offset (same grammar as the engine), as a UTC DateTime; null otherwise.
DateTime? _instant(Object? v) {
  final ms = engine.parseInstant(v);
  return ms == null ? null : DateTime.fromMillisecondsSinceEpoch(ms, isUtc: true);
}

/// `exp`, `iat`: seconds since the epoch (JWT), or an ISO instant.
DateTime? _claimTime(Object? v) {
  if (v is num && v.isFinite) return DateTime.fromMillisecondsSinceEpoch((v * 1000).toInt(), isUtc: true);
  return _instant(v);
}

List<String> _strings(Object? v) => [
      if (v is List)
        for (final x in v)
          if (x is String) x,
    ];

class EntitlementsService extends ChangeNotifier {
  EntitlementsService(this._db);

  final LocalDb _db;
  Map<String, dynamic>? _raw;

  /// Verified payload of the token; null when absent or invalid.
  Map<String, dynamic>? _claims;
  List<int>? _publicKey;
  DateTime? _lastServerTime;

  static const _kEnt = 'entitlements';
  static const _kKey = 'params.public_key';
  static const _kServerTime = 'last_server_time';

  /// State at [effectiveNow], evaluated at each read: a trial that ends while the app is open is read-only at once.
  EntitlementState get state => _compute(effectiveNow());
  bool has(String feature) => state.has(feature);
  List<int>? get publicKey => _publicKey;

  Future<void> load() async {
    final key = await _db.getKv(_kKey);
    if (key != null) _publicKey = Ed25519Verifier.b64(key);
    final st = await _db.getKv(_kServerTime);
    if (st != null) _lastServerTime = DateTime.tryParse(st)?.toUtc();
    _raw = await _db.getKvJson(_kEnt);
    await _recompute();
  }

  Future<void> setPublicKey(List<int> key) async {
    _publicKey = key;
    await _db.setKv(_kKey, Ed25519Verifier.b64UrlNoPad(key));
    await _recompute();
  }

  /// Records the latest server time seen (HTTP `Date`, signed `server_time`), for clock tampering detection.
  Future<void> recordServerTime(DateTime t) async {
    if (_lastServerTime != null && !t.isAfter(_lastServerTime!)) return;
    _lastServerTime = t.toUtc();
    await _db.setKv(_kServerTime, _lastServerTime!.toIso8601String());
  }

  /// Effective "now": never earlier than the last known server time.
  DateTime effectiveNow() {
    final device = DateTime.now().toUtc();
    final server = _lastServerTime;
    if (server != null && device.isBefore(server)) return server;
    return device;
  }

  /// Stores `entitlements` from `GET /me` or `GET /subscriptions/current` (EntitlementsView, or the former shape).
  Future<void> update(Map<String, dynamic>? entitlements) async {
    _raw = entitlements;
    await _db.setKvJson(_kEnt, entitlements);
    await _recompute();
  }

  Future<void> clear() async {
    _raw = null;
    _claims = null;
    await _db.setKv(_kEnt, null);
    notifyListeners();
  }

  Future<void> _recompute() async {
    Map<String, dynamic>? claims;
    final token = _raw?['token'];
    if (token is String && _publicKey != null) claims = await Ed25519Verifier.verifyJws(token, _publicKey!);
    _claims = claims;
    final serverTime = claims == null ? null : _instant(claims['server_time']);
    if (serverTime != null) await recordServerTime(serverTime);
    notifyListeners();
  }

  EntitlementState _compute(DateTime now) {
    if (_raw == null) return EntitlementState.unsynced;
    final c = _claims;
    if (c == null) return EntitlementState.none;
    final exp = _claimTime(c['exp']);
    final token = exp != null && !now.isBefore(exp) ? TokenStatus.expired : TokenStatus.valid;
    final isV2 = c['v']?.toString() == '2' || c.containsKey('grants');
    if (!isV2 || c['status'] == kStatusFreeLegacy) return _legacy(c, now, token);

    final grants = c['grants'];
    final account = c['account'];
    final farms = c['farms'];
    final rights = EntitlementRights(
      grants: grants is List ? List<Object?>.from(grants) : const [],
      account: account is List ? List<Object?>.from(account) : const [],
      farms: [
        if (farms is List)
          for (final f in farms)
            if (f is Map) engine.FarmGrants.fromJson(f),
      ],
      allowedActions: _strings(c['allowed_actions']),
      now: now,
    );
    final t = c['trial'];
    final trial = t is Map
        ? TrialInfo(
            expiresAt: _instant(t['expires_at']),
            lastDay: t['last_day'] is String ? t['last_day'] as String : null,
            timezone: t['timezone'] is String ? t['timezone'] as String : null,
          )
        : null;
    // The account's own rights (annexe C3): a target without farm.
    final st = engine.writeDecisions(
      now: now,
      grants: rights.grants,
      account: rights.account,
      farms: const [],
      targets: const [engine.WriteTarget(null, owned: true, action: '')],
      allowedActions: rights.allowedActions,
    ).single.state!;
    return EntitlementState.fromRule(st, rights: rights, token: token, trial: trial);
  }

  /// Former shape (claims v1 `plan`, `features`, `quotas`, `expires_at`, `grace_until`, possibly nested under
  /// `entitlements`), or a signed status `gratuit`: a server without the trial (TRIAL_ENFORCEMENT=off). Never read-only
  /// (that server gives the free plan back); paid features only while the paid phase lasts.
  EntitlementState _legacy(Map<String, dynamic> c, DateTime now, TokenStatus token) {
    final ent = c['entitlements'] is Map ? Map<String, dynamic>.from(c['entitlements'] as Map) : c;
    final expires = _claimTime(ent['expires_at']);
    final grace = _claimTime(ent['grace_until']);
    final free = (ent['status'] ?? _raw?['status']) == kStatusFreeLegacy;
    final String status;
    if (expires == null || now.isBefore(expires)) {
      status = free ? kStatusFreeLegacy : engine.kStatusActive;
    } else if (grace != null && now.isBefore(grace)) {
      status = engine.kStatusGrace;
    } else {
      status = kStatusFreeLegacy;
    }
    final over = status == kStatusFreeLegacy && !free;
    final quotas = ent['quotas'];
    return EntitlementState(
      plan: over ? null : ent['plan']?.toString(),
      features: over ? const {} : _strings(ent['features']).toSet(),
      quotas: !over && quotas is Map ? Map<String, dynamic>.from(quotas) : const {},
      status: status,
      verified: true,
      expiresAt: expires,
      graceUntil: grace,
      token: token,
      legacy: true,
    );
  }
}
