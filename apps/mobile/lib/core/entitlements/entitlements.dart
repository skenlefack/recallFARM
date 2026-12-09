import 'dart:convert';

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

  /// A v2 view with `enforcement` = "on" was received but its token is absent or its signature invalid (with the right
  /// key, after a refresh of the key when the kid differed): read-only, no paid feature.
  absent,

  /// Nothing verifiable yet: nothing received (fresh install, provisional account, after logout), public key not
  /// cached, or the key is being fetched again (kid of the token different from the cached one). Writes allowed
  /// locally (the server decides), no paid feature. MS-04 bounds the provisional account (EF-AUT-02).
  unsynced,
}

/// Status values outside the shared rule: `gratuit` from a server without the trial (TRIAL_ENFORCEMENT=off,
/// deprecated in EntitlementsView, or enforcement off) and `provisoire` for [TokenStatus.unsynced] (local only).
const String kStatusFreeLegacy = 'gratuit';
const String kStatusUnsynced = 'provisoire';

/// Sending quotas, set to 0 in read-only (EntitlementsView.quotas: « en lecture seule : quotas d'envoi a 0 »); the
/// other quotas are kept. Quota keys of the packs (`plan.quotas`, `trial.quotas`), not plan names.
const Set<String> kSendingQuotas = {'sms_per_month'};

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
    this.enforced = true,
    this.rights,
    this.allowedActions = const [],
    this.serverFreePlan,
  });

  /// Plan code of the deciding grant (read-only: the last one); the free plan last returned by the server when the
  /// rights are those of a server without the trial; null when nothing is known.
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

  /// Rights of a server without the trial (v1 claims, status `gratuit`, or a former view not verified): never read-only.
  final bool legacy;

  /// Signed claim `enforcement` = "on" (TRIAL_ENFORCEMENT=on). Off or absent: never read-only (M3).
  final bool enforced;

  /// Signed v2 rights (per-farm decisions); null for a legacy, absent or constructed state.
  final EntitlementRights? rights;

  /// Actions allowed in read-only according to the token (`entitlement_policy.read_only_allowed_actions`).
  final List<String> allowedActions;

  /// Free plan last returned by the server (status `gratuit`), shown when the rights fall back to it.
  final String? serverFreePlan;

  bool has(String feature) => features.contains('*') || features.contains(feature);

  /// i18n key of the plan label (`plan_<code>`, `plan_none` without any plan).
  String get planKey => 'plan_${plan ?? 'none'}';

  /// Absent or invalid token in a v2 view: read-only, no feature (m-7).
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

  /// Nothing verifiable yet: no feature, writes allowed locally (the server decides).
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
    return fromRule(st, rights: r, token: token, trial: trial, enforced: enforced, serverFreePlan: serverFreePlan);
  }

  /// Builds the state from an output of the shared rule (grant = index in the reserve of [rights]). Not [enforced]
  /// and read-only by the rule: the free state of a server without the trial (never read-only, no paid feature).
  static EntitlementState fromRule(
    engine.EntitlementState st, {
    required EntitlementRights rights,
    required TokenStatus token,
    required TrialInfo? trial,
    bool enforced = true,
    String? serverFreePlan,
  }) {
    if (!enforced && st.readOnly) {
      return EntitlementState(
        plan: serverFreePlan,
        features: const {},
        quotas: const {},
        status: kStatusFreeLegacy,
        verified: true,
        trial: trial,
        token: token,
        enforced: false,
        rights: rights,
        allowedActions: rights.allowedActions,
        serverFreePlan: serverFreePlan,
      );
    }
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
          if (e.key is String && e.value is num)
            e.key as String: st.readOnly && kSendingQuotas.contains(e.key) ? 0 : (e.value as num).toInt(),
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
      enforced: enforced,
      rights: rights,
      allowedActions: rights.allowedActions,
      serverFreePlan: serverFreePlan,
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

/// Protected header of a compact JWS (NOT verified: only to read `kid`); null when malformed.
Map<String, dynamic>? _jwsHeader(String token) {
  final parts = token.split('.');
  if (parts.length != 3) return null;
  try {
    final h = jsonDecode(utf8.decode(Ed25519Verifier.b64(parts[0])));
    return h is Map ? Map<String, dynamic>.from(h) : null;
  } on FormatException {
    return null;
  }
}

class EntitlementsService extends ChangeNotifier {
  EntitlementsService(this._db);

  final LocalDb _db;
  Map<String, dynamic>? _raw;

  /// Verified payload of the token; null when absent or invalid.
  Map<String, dynamic>? _claims;
  List<int>? _publicKey;
  String? _keyId;
  DateTime? _lastServerTime;

  /// Token for which the public key was fetched again after a failed verification (B1: conclude only after it).
  String? _refreshTriedFor;
  String? _freePlan;

  static const _kEnt = 'entitlements';
  static const _kKey = 'params.public_key';
  static const _kKeyId = 'params.public_key_kid';
  static const _kServerTime = 'last_server_time';
  static const _kFreePlan = 'entitlements.server_free_plan';

  /// State at [effectiveNow], evaluated at each read: a trial that ends while the app is open is read-only at once.
  EntitlementState get state => _compute(effectiveNow());
  bool has(String feature) => state.has(feature);
  List<int>? get publicKey => _publicKey;

  /// The token cannot be verified yet and fetching the public key again may change that: key not cached, or the kid of
  /// the token differs from the cached key (rotation) and no refresh was tried for this token. The sync engine then
  /// calls `GET /params/public-key` and [setPublicKey]; until then the state is [TokenStatus.unsynced], never absent.
  bool get needsKeyRefresh {
    final token = _raw?['token'];
    if (token is! String || _claims != null) return false;
    if (_publicKey == null) return true;
    if (_refreshTriedFor == token) return false;
    final header = _jwsHeader(token);
    if (header == null) return false;
    final kid = header['kid'];
    return kid is! String || kid != _keyId;
  }

  Future<void> load() async {
    final key = await _db.getKv(_kKey);
    if (key != null) _publicKey = Ed25519Verifier.b64(key);
    _keyId = await _db.getKv(_kKeyId);
    final st = await _db.getKv(_kServerTime);
    if (st != null) _lastServerTime = DateTime.tryParse(st)?.toUtc();
    _freePlan = await _db.getKv(_kFreePlan);
    _raw = await _db.getKvJson(_kEnt);
    await _recompute();
  }

  /// Caches the platform public key and its [kid] (`GET /params/public-key`; null when unknown). Counts as the key
  /// refresh of a token that failed to verify.
  Future<void> setPublicKey(List<int> key, {String? kid}) async {
    final token = _raw?['token'];
    if (token is String && _claims == null) _refreshTriedFor = token;
    _publicKey = key;
    _keyId = kid;
    await _db.setKv(_kKey, Ed25519Verifier.b64UrlNoPad(key));
    await _db.setKv(_kKeyId, kid);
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
    final plan = entitlements?['plan'];
    if (entitlements?['status'] == kStatusFreeLegacy && plan is String && plan != _freePlan) {
      _freePlan = plan;
      await _db.setKv(_kFreePlan, plan);
    }
    await _recompute();
  }

  /// Logout: the rights of the account are erased (the free plan name of the server is kept: not personal).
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

  EntitlementState _unsyncedState([Object? plan]) => EntitlementState(
        plan: plan is String ? plan : _freePlan,
        features: const {},
        quotas: const {},
        status: kStatusUnsynced,
        verified: false,
        token: TokenStatus.unsynced,
        serverFreePlan: _freePlan,
      );

  EntitlementState _compute(DateTime now) {
    final raw = _raw;
    if (raw == null) return _unsyncedState();
    final c = _claims;
    if (c == null) {
      // B1: a view without the v2 markers comes from a server without the trial: never read-only, nothing unlocked.
      final rawV2 = raw.containsKey('read_only') || raw.containsKey('grants');
      if (!rawV2) return _legacyUnverified(raw);
      if (needsKeyRefresh) return _unsyncedState(raw['plan']);
      // R1: « expired_vs_absent » applies with enforcement = on only (token is optional in EntitlementsView). The field is
      // not signed but it can only open local writes; the server stays the authority (held, 403).
      if (raw['enforcement'] != 'on') return _legacyUnverified(raw);
      return EntitlementState.none;
    }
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
    // M3: absent claim = off (the version gate MS-05 makes every client read it before TRIAL_ENFORCEMENT=on).
    final enforced = c['enforcement'] == 'on';
    return EntitlementState.fromRule(st, rights: rights, token: token, trial: trial, enforced: enforced, serverFreePlan: _freePlan);
  }

  /// A former view whose token is missing or not verifiable (B1): rights of a server without the trial, never
  /// read-only, no feature unlocked (unsigned), plan and status as the server returned them (display only).
  EntitlementState _legacyUnverified(Map<String, dynamic> raw) {
    final plan = raw['plan'];
    final status = raw['status'];
    return EntitlementState(
      plan: plan is String ? plan : _freePlan,
      features: const {},
      quotas: const {},
      status: status is String ? status : kStatusFreeLegacy,
      verified: false,
      token: needsKeyRefresh ? TokenStatus.unsynced : TokenStatus.absent,
      legacy: true,
      serverFreePlan: _freePlan,
    );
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
      plan: over ? _freePlan : ent['plan']?.toString(),
      features: over ? const {} : _strings(ent['features']).toSet(),
      quotas: !over && quotas is Map ? Map<String, dynamic>.from(quotas) : const {},
      status: status,
      verified: true,
      expiresAt: expires,
      graceUntil: grace,
      token: token,
      legacy: true,
      enforced: false,
      serverFreePlan: _freePlan,
    );
  }
}
