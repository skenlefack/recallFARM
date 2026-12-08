import 'dart:convert';

import 'package:dio/dio.dart';
import 'package:flutter/foundation.dart' show debugPrint;
import 'package:flutter/services.dart' show rootBundle;

import '../api/api_client.dart';
import '../db/local_db.dart';
import 'resolution.dart';
import 'signature.dart';

/// Parameter packs on the device: bundled copies (assets/packs, trusted, used on
/// first launch and fully offline) + packs pulled from `/params/manifest`, whose
/// Ed25519 signature is verified against the cached platform public key.
class ParamsRepository {
  ParamsRepository(this.db, this.api);

  final LocalDb db;
  final ApiClient api;

  static const bundledPacks = [
    'global.core',
    'filiere.volaille',
    'filiere.canin',
    'pays.CM',
  ];

  List<ParamPack>? _cache;
  final Map<String, Resolution> _resolved = {};

  /// Inserts bundled packs when absent (idempotent).
  /// A bundled pack whose version is not MAJOR.MINOR.PATCH is skipped (and logged), Q-PAR-SEMVER-01.
  /// [load] reads `assets/packs/<code>.json` (overridable in tests).
  Future<void> ensureBundled({Future<String> Function(String code)? load}) async {
    final read = load ?? (String code) => rootBundle.loadString('assets/packs/$code.json');
    for (final code in bundledPacks) {
      final raw = await read(code);
      final pack = ParamPack.fromJson(jsonDecode(raw) as Map<String, dynamic>);
      if (!isPackVersion(pack.version)) {
        debugPrint('ParamsRepository: bundled pack $code ignored, invalid version "${pack.version}" (MAJOR.MINOR.PATCH expected)');
        continue;
      }
      if (!await db.hasPack(pack.code, pack.version)) {
        await db.savePack(
          code: pack.code,
          version: pack.version,
          level: pack.level,
          content: raw,
          source: 'bundled',
        );
      }
    }
    invalidate();
  }

  void invalidate() {
    _cache = null;
    _resolved.clear();
  }

  Future<List<ParamPack>> allPacks() async {
    final cached = _cache;
    if (cached != null) return cached;
    final rows = await db.packs();
    final list = <ParamPack>[];
    for (final r in rows) {
      try {
        list.add(ParamPack.fromJson(jsonDecode(r['content'] as String) as Map<String, dynamic>));
      } catch (_) {
        // corrupted row: ignore, the next manifest pull will replace it
      }
    }
    _cache = list;
    return list;
  }

  /// kv key of the last manifest received for [farmId] (`''` = manifest pulled without farm).
  static String manifestKey(String? farmId) => 'params_manifest:${farmId ?? ''}';

  /// Last manifest received for [farmId] (`[{pack, version}]`), or null when none was ever received.
  Future<List<({String pack, String version})>?> lastManifest(String? farmId) async {
    final raw = await db.getKv(manifestKey(farmId));
    if (raw == null) return null;
    try {
      final list = jsonDecode(raw);
      if (list is! List) return null;
      return [
        for (final e in list)
          if (e is Map && e['pack'] is String && isPackVersion(e['version']))
            (pack: e['pack'] as String, version: e['version'] as String)
      ];
    } on FormatException {
      return null; // unreadable: treated as never received, replaced at the next pull
    }
  }

  /// Packs the phone resolves with for [farmId] (ENGINES.md §4.6): the versions of the last manifest
  /// received for that farm (bundled packs only bootstrap the first launch). Versions not downloaded
  /// yet fall back to the highest installed one and are logged.
  Future<List<ParamPack>> availableFor(String? farmId) async {
    final eff = effectiveAvailable(await allPacks(), await lastManifest(farmId));
    if (eff.pending.isNotEmpty) {
      debugPrint('ParamsRepository: manifest versions not installed yet for $farmId: ${eff.pending.join(', ')}');
    }
    return eff.available;
  }

  /// Resolution for a farm (cached per farm/scope until packs or its manifest change): versions of the
  /// last manifest received for [farmId] (without farm: the one pulled without farm), else bootstrap.
  Future<Resolution> resolve({
    required String country,
    required List<String> speculations,
    String? organisationId,
    Map<String, dynamic>? farmSettings,
    String? farmId,
  }) async {
    final key = '${farmId ?? ''}|$country|${speculations.join(',')}|${organisationId ?? ''}|${jsonEncode(farmSettings)}';
    final hit = _resolved[key];
    if (hit != null) return hit;
    final packs = await availableFor(farmId);
    // Only the org pack of the farm's organisation, i.e. the one of its last manifest (none before any).
    final orgPacks = pinnedOrgPacks(packs, await lastManifest(farmId));
    final selected = Resolver.selectPacks(
      packs,
      FarmScope(country: country, speculations: speculations),
      orgPacks: orgPacks,
    );
    final res = Resolver.resolve(selected, farmSettings: farmSettings);
    _resolved[key] = res;
    return res;
  }

  static Object? _tryJson(String body) {
    try {
      return jsonDecode(body);
    } on FormatException {
      return null;
    }
  }

  /// `GET /params/public-key` with its key id (`kid`, written by the server in the header of the signed tokens): the
  /// entitlements service fetches the key again when a token carries another kid (rotation, B1).
  Future<({List<int> key, String? kid})?> fetchPublicKeyInfo() async {
    final body = await api.get('/params/public-key');
    final key = Ed25519Verifier.parsePublicKey(body);
    if (key == null) return null;
    final kid = body['kid'];
    return (key: key, kid: kid is String ? kid : null);
  }

  /// `GET /params/public-key` (cached at login, used for packs and entitlements).
  Future<List<int>?> fetchPublicKey() async {
    final body = await api.get('/params/public-key');
    return Ed25519Verifier.parsePublicKey(body);
  }

  /// Pulls the manifest and downloads missing pack versions. Returns the number
  /// of packs installed; packs whose signature fails, or whose version is not
  /// MAJOR.MINOR.PATCH (Q-PAR-SEMVER-01), are skipped (and counted in [rejected]).
  Future<({int installed, int rejected})> pullManifest({String? farmId, required List<int>? publicKey}) async {
    final res = await api.dio.get<dynamic>('/params/manifest',
        queryParameters: {if (farmId != null) 'farm_id': farmId});
    // Only a readable, non-empty JSON list replaces the farm's last manifest (revue v11 B2): a 200 that is not
    // the manifest (captive portal HTML, empty body) would otherwise unpin every pack. The old one is kept.
    final data = res.data is String ? _tryJson(res.data as String) : res.data;
    final list = data is Map && data['data'] is List ? data['data'] as List : data;
    if (list is! List || list.isEmpty || list.any((e) => e is! Map)) {
      throw const FormatException('params manifest: non-empty JSON list expected, previous manifest kept');
    }
    final entries = ApiClient.asList(list);
    var installed = 0;
    var rejected = 0;
    final pinned = <Map<String, String>>[];
    for (final e in entries) {
      final code = (e['pack'] ?? e['code'])?.toString();
      final version = e['version']?.toString();
      if (code == null || version == null) continue;
      if (!isPackVersion(version)) {
        debugPrint('ParamsRepository: manifest entry $code ignored, invalid version "$version" (MAJOR.MINOR.PATCH expected)');
        rejected++;
        continue;
      }
      pinned.add({'pack': code, 'version': version});
      if (await db.hasPack(code, version)) continue;
      if (publicKey == null) {
        rejected++;
        continue;
      }
      final r = await api.dio.get<List<int>>(
        '/params/packs/$code/versions/$version',
        options: Options(responseType: ResponseType.bytes),
      );
      final bytes = r.data ?? const <int>[];
      final decoded = jsonDecode(utf8.decode(bytes));
      if (decoded is! Map) {
        rejected++;
        continue;
      }
      final body = Map<String, dynamic>.from(decoded);
      Map<String, dynamic> pack;
      if (body['objects'] is List) {
        pack = body;
      } else if (body['content'] is Map) {
        pack = Map<String, dynamic>.from(body['content'] as Map);
      } else {
        rejected++;
        continue;
      }
      pack.putIfAbsent('pack', () => code);
      pack.putIfAbsent('version', () => version);
      final hash = (e['hash'] ?? body['hash'])?.toString();
      final signature = (e['signature'] ?? body['signature'])?.toString();
      final ok = await Ed25519Verifier.verifyPack(
        publicKey: publicKey,
        rawBody: body['objects'] is List ? bytes : utf8.encode(Ed25519Verifier.canonicalJson(body['content'])),
        content: body['objects'] is List ? body : body['content'],
        hash: hash,
        signature: signature,
      );
      if (!ok) {
        rejected++;
        continue;
      }
      await db.savePack(
        code: code,
        version: version,
        level: pack['level']?.toString(),
        content: jsonEncode(pack),
        hash: hash,
        signature: signature,
        source: 'server',
      );
      installed++;
    }
    // Last manifest of the farm, replaced at each successful pull: the phone resolves with these
    // versions from now on (ENGINES.md §4.6), so a server rollback or retired pack is followed.
    // Nothing retained (entries without pack, every version invalid, `[{"status":"ok"}]`): not a manifest either.
    if (pinned.isEmpty) throw const FormatException('params manifest: no valid entry, previous manifest kept');
    await db.setKv(manifestKey(farmId), jsonEncode(pinned));
    invalidate();
    return (installed: installed, rejected: rejected);
  }
}
