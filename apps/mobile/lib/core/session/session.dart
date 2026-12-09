import 'dart:convert';

import 'package:flutter/foundation.dart';

import '../api/token_store.dart';
import '../db/local_db.dart';
import '../util/dates.dart';
import '../util/ids.dart';

/// Onboarding stages (E01 → E02 → E03 → E04 → E10). `noSharedFarm`: an agent or a vétérinaire with no farm
/// shared with them (yet, or any more): an empty state, never « create a farm » (D3, revue v7 m4).
enum OnboardingStage { speculation, account, consents, noSharedFarm, farm, ready }

/// Organisation roles that work on the farms of others and do not create their own (dossier 01 §3.2).
const Set<String> kRolesOnSharedFarms = {'agent', 'veterinaire'};

/// Persistent app session: onboarding progress, user, active farm, language.
class AppSession extends ChangeNotifier {
  AppSession(this._db, this._tokens);

  final LocalDb _db;
  final TokenStore _tokens;

  static const _kSession = 'session';

  List<String> speculations = const [];
  String? userId;
  String? phone;
  String? name;

  /// True when the account was created offline (dossier 05 §1 `provisional_user_id`).
  bool provisional = false;

  /// Device date (YYYY-MM-DD) the provisional account was created: start of its write window (MS-04). Null when the
  /// account is not provisional.
  String? provisionalCreatedOn;
  bool consentsDone = false;
  String? farmId;
  String language = 'fr';
  String deviceId = '';
  List<String> platformRoles = const [];
  List<Map<String, dynamic>> memberships = const [];

  bool get isAuthenticated => _tokens.hasSession && !provisional;

  OnboardingStage get stage {
    if (speculations.isEmpty) return OnboardingStage.speculation;
    if (userId == null) return OnboardingStage.account;
    if (!consentsDone) return OnboardingStage.consents;
    if (farmId == null) {
      final onShared = memberships.any((m) => kRolesOnSharedFarms.contains(m['role']?.toString()));
      return onShared ? OnboardingStage.noSharedFarm : OnboardingStage.farm;
    }
    return OnboardingStage.ready;
  }

  Future<void> load() async {
    await _tokens.load();
    final j = await _db.getKvJson(_kSession);
    if (j != null) {
      speculations = [for (final s in (j['speculations'] as List? ?? const [])) s.toString()];
      userId = j['user_id'] as String?;
      phone = j['phone'] as String?;
      name = j['name'] as String?;
      provisional = j['provisional'] == true;
      provisionalCreatedOn = j['provisional_created_on'] as String?;
      consentsDone = j['consents_done'] == true;
      farmId = j['farm_id'] as String?;
      language = (j['language'] as String?) ?? 'fr';
      deviceId = (j['device_id'] as String?) ?? '';
      platformRoles = [for (final r in (j['platform_roles'] as List? ?? const [])) r.toString()];
      memberships = [
        for (final m in (j['memberships'] as List? ?? const []))
          if (m is Map) Map<String, dynamic>.from(m)
      ];
    }
    var changed = false;
    if (deviceId.isEmpty) {
      deviceId = Ids.newId();
      changed = true;
    }
    if (provisional && provisionalCreatedOn == null) {
      // Saved before MS-04: the creation date is unknown, the window starts now (never earlier than the truth).
      provisionalCreatedOn = Dates.today();
      changed = true;
    }
    if (changed) await _persist();
    notifyListeners();
  }

  /// Session kv, and the [clearKv] keys erased in the SAME transaction.
  Future<void> _persist({List<String> clearKv = const []}) => _db.setKvAll({
        _kSession: jsonEncode(_json()),
        for (final k in clearKv) k: null,
      });

  Map<String, Object?> _json() => {
        'speculations': speculations,
        'user_id': userId,
        'phone': phone,
        'name': name,
        'provisional': provisional,
        'provisional_created_on': provisionalCreatedOn,
        'consents_done': consentsDone,
        'farm_id': farmId,
        'language': language,
        'device_id': deviceId,
        'platform_roles': platformRoles,
        'memberships': memberships,
      };

  Future<void> _update(void Function() change) async {
    change();
    await _persist();
    notifyListeners();
  }

  Future<void> setSpeculations(List<String> value) => _update(() => speculations = value);

  /// Online account (after OTP verification).
  Future<void> signedIn({
    required String userId,
    required String phone,
    String? name,
    String? language,
  }) =>
      _update(() {
        this.userId = userId;
        this.phone = phone;
        this.name = name ?? this.name;
        if (language != null) this.language = language;
        provisional = false;
        provisionalCreatedOn = null;
      });

  /// Offline provisional account (attached at the next OTP verification).
  Future<void> createProvisional({required String phone, String? name}) => _update(() {
        userId ??= Ids.newId();
        this.phone = phone;
        this.name = name;
        provisional = true;
        provisionalCreatedOn ??= Dates.today(); // device date: the window starts once (MS-04)
      });

  Future<void> applyMe(Map<String, dynamic> me) => _update(() {
        userId = (me['id'] ?? userId)?.toString();
        phone = (me['phone'] ?? phone)?.toString();
        name = (me['name'] as String?) ?? name;
        final lang = me['language'];
        if (lang is String && lang.isNotEmpty) language = lang;
        platformRoles = [for (final r in (me['platform_roles'] as List? ?? const [])) r.toString()];
        memberships = [
          for (final m in (me['memberships'] as List? ?? const []))
            if (m is Map) Map<String, dynamic>.from(m)
        ];
        final farms = me['farms'];
        if (farmId == null && farms is List && farms.isNotEmpty && farms.first is Map) {
          farmId = (farms.first as Map)['id']?.toString();
          if (farmId != null) consentsDone = true;
        }
      });

  Future<void> setConsentsDone() => _update(() => consentsDone = true);
  /// Active farm. [clearKv] (e.g. the onboarding draft) is erased in the same transaction as the session:
  /// a kill never leaves the farm set with its draft still there, nor the draft erased without the farm.
  Future<void> setFarm(String id, {List<String> clearKv = const []}) async {
    final previous = farmId;
    farmId = id;
    try {
      await _persist(clearKv: clearKv);
    } catch (_) {
      farmId = previous; // nothing was written
      rethrow;
    }
    notifyListeners();
  }
  /// No active farm any more (the last one was no longer shared, EF-CON-02): back to the screen without farm.
  Future<void> clearFarm() => _update(() => farmId = null);
  Future<void> setLanguage(String lang) => _update(() => language = lang);
  Future<void> setName(String value) => _update(() => name = value);

  /// Logout: tokens and local data are wiped (encrypted DB stays, emptied). Throws [HeldEntriesNotDiscarded] (nothing
  /// erased, still signed in) when entries held while read-only exist: see [signOutDiscardingHeld].
  Future<void> signOut() => _signOut(discardHeld: false);

  /// Logout after the farmer confirmed that the entries held while read-only (never accepted by the server) are lost.
  /// [confirmed]: how many held entries the dialog showed; if more are held now, [HeldEntriesNotDiscarded] is thrown
  /// (nothing erased) and the dialog asks again with the new count.
  Future<void> signOutDiscardingHeld({int? confirmed}) => _signOut(discardHeld: true, discardAtMost: confirmed);

  Future<void> _signOut({required bool discardHeld, int? discardAtMost}) async {
    // first: a refusal leaves the session untouched
    await _db.wipeUserData(discardHeld: discardHeld, discardAtMost: discardAtMost);
    await _tokens.clear();
    final keepDevice = deviceId;
    speculations = const [];
    userId = null;
    phone = null;
    name = null;
    provisional = false;
    provisionalCreatedOn = null;
    consentsDone = false;
    farmId = null;
    platformRoles = const [];
    memberships = const [];
    deviceId = keepDevice;
    await _persist();
    notifyListeners();
  }
}
