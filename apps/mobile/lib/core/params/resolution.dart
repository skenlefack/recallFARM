// Pure Dart — no Flutter imports. Contract: packages/params/ENGINES.md §1
import 'dart:convert';

import 'entities.dart';

export 'entities.dart';

/// A parameter pack as published (`packages/params/packs/*.json`).
class ParamPack {
  ParamPack({
    required this.code,
    required this.version,
    required this.level,
    required this.objects,
    this.country,
    this.currency,
    Map<String, Map<String, String>>? i18n,
    Map<String, dynamic>? raw,
  })  : i18n = i18n ?? const {},
        raw = raw ?? const {};

  factory ParamPack.fromJson(Map<String, dynamic> j) {
    final i18n = <String, Map<String, String>>{};
    final rawI18n = j['i18n'];
    if (rawI18n is Map) {
      rawI18n.forEach((lang, entries) {
        if (entries is Map) {
          i18n[lang.toString()] = {
            for (final e in entries.entries) e.key.toString(): e.value.toString()
          };
        }
      });
    }
    return ParamPack(
      code: j['pack'] as String,
      version: j['version'] as String,
      // No level: never selected (no default level), as the API ignores such a pack (revue v11 m7).
      level: (j['level'] as String?) ?? '',
      country: j['country'] as String?,
      currency: j['currency'] as String?,
      objects: [
        for (final o in (j['objects'] as List? ?? const []))
          if (o is Map) Map<String, dynamic>.from(o)
      ],
      i18n: i18n,
      raw: j,
    );
  }

  final String code;
  final String version;
  final String level;
  final String? country;
  final String? currency;
  final List<Map<String, dynamic>> objects;
  final Map<String, Map<String, String>> i18n;
  final Map<String, dynamic> raw;

  String get label => '$code@$version';
}

class Rejection {
  const Rejection({
    required this.kind,
    required this.code,
    required this.property,
    required this.byPack,
    required this.reason,
  });

  final String kind;
  final String code;
  final String property;
  final String byPack;
  final String reason;

  Map<String, dynamic> toJson() => {
        'kind': kind,
        'code': code,
        'property': property,
        'by_pack': byPack,
        'reason': reason,
      };

  @override
  String toString() => jsonEncode(toJson());
}

class Resolution {
  Resolution({
    required this.objects,
    required this.provenance,
    required this.rejected,
    required this.paramVersion,
    required this.i18n,
    this.entities = const {},
    this.entitiesIgnored = const [],
    this.entitiesInvalid = const [],
  });

  /// Entities provided by the filiere packs of the stack (ENGINES.md §4.2, Q-PAR-SPEC-01).
  final Map<String, EntityDecl> entities;
  final List<EntityIgnored> entitiesIgnored;

  /// Filiere packs (`code@version`) whose `entities` is present but not an object.
  final List<String> entitiesInvalid;

  /// `"<kind>:<code>"` → resolved object.
  final Map<String, Map<String, dynamic>> objects;

  /// `"<kind>:<code>"` → `{prop: "pack@version"}`.
  final Map<String, Map<String, String>> provenance;
  final List<Rejection> rejected;
  final String paramVersion;

  /// Merged labels, lang → key → text (lower levels override upper ones).
  final Map<String, Map<String, String>> i18n;

  Map<String, dynamic>? get(String kind, String code) => objects['$kind:$code'];

  Iterable<Map<String, dynamic>> ofKind(String kind) =>
      objects.values.where((o) => o['kind'] == kind);

  /// Label lookup with fallback: [lang] → fr → key itself.
  String label(String key, String lang) =>
      i18n[lang]?[key] ?? i18n['fr']?[key] ?? key;

  static Resolution empty() => Resolution(
        objects: const {},
        provenance: const {},
        rejected: const [],
        paramVersion: '',
        i18n: const {},
      );
}

/// Farm context used to select packs (`country` or `speculations` null: none).
class FarmScope {
  const FarmScope({required this.country, required this.speculations});
  final String? country;
  final List<String>? speculations;
}

class Resolver {
  Resolver._();

  /// Selects and orders packs (ENGINES.md §1): every global pack (by code), the filiere packs of the
  /// farm speculations through the alias index of [available] (farm order, once each), the country
  /// pack, then [orgPacks]. Highest semver per code. No correspondence is written in the code.
  static List<ParamPack> selectPacks(
    Iterable<ParamPack> available,
    FarmScope farm, {
    List<ParamPack> orgPacks = const [],
    SpeculationIndex? index,
  }) {
    final latest = {for (final p in latestByCode(available)) p.code: p};
    final idx = index ?? speculationIndex(available);
    final out = <ParamPack>[];
    void push(ParamPack? p) {
      if (p != null && !out.contains(p)) out.add(p);
    }

    latestByCode(available, 'global').forEach(push);
    for (final s in farm.speculations ?? const <String>[]) {
      final code = filierePackFor(s, idx);
      if (code != null) push(latest[code]);
    }
    if (farm.country != null) push(latest['pays.${farm.country}']);
    orgPacks.forEach(push);
    return out;
  }

  static String objectKey(Map<String, dynamic> o) {
    final kind = o['kind'];
    final code = o['code'];
    if (kind == 'message_template') {
      return '$kind:$code:${o['channel']}:${o['lang']}';
    }
    return '$kind:$code';
  }

  /// Resolves [packs] (already ordered) plus farm overrides
  /// (`{"<kind>:<code>": {partial object}}`, attributed to `ferme`).
  static Resolution resolve(
    List<ParamPack> packs, {
    Map<String, dynamic>? farmSettings,
  }) {
    final objects = <String, Map<String, dynamic>>{};
    final policies = <String, Map<String, dynamic>>{};
    final provenance = <String, Map<String, String>>{};
    final rejected = <Rejection>[];
    final i18n = <String, Map<String, String>>{};

    void merge(String key, Map<String, dynamic> incoming, String by) {
      final existing = objects[key]!;
      final policy = policies[key] ?? const <String, dynamic>{};
      final prov = provenance.putIfAbsent(key, () => <String, String>{});
      final kind = existing['kind'].toString();
      final code = existing['code'].toString();

      void reject(String property, String reason) {
        rejected.add(Rejection(
            kind: kind, code: code, property: property, byPack: by, reason: reason));
      }

      for (final entry in incoming.entries) {
        final prop = entry.key;
        final value = entry.value;
        if (prop == 'kind' || prop == 'code' || prop == 'override') continue;
        if (kind == 'message_template' && (prop == 'channel' || prop == 'lang')) continue;
        final old = existing[prop];

        // 1. Threshold params: policy declared under `override.<key>`.
        if (prop == 'params' && value is Map && old is Map) {
          final mergedParams = Map<String, dynamic>.from(old);
          var changed = false;
          value.forEach((k, v) {
            final reason = _check(policy[k.toString()], mergedParams[k], v);
            if (reason == null) {
              mergedParams[k.toString()] = _copy(v);
              changed = true;
            } else {
              reject('params.$k', reason);
            }
          });
          existing['params'] = mergedParams;
          if (changed) prov['params'] = by;
          continue;
        }

        // 2. Dotted policies (e.g. `recurring.every_days`) → sub-property merge.
        final dottedPrefix = '$prop.';
        final hasDotted = policy.keys.any((k) => k.startsWith(dottedPrefix));
        if (hasDotted && value is Map && old is Map) {
          final mergedSub = Map<String, dynamic>.from(old);
          var changed = false;
          value.forEach((k, v) {
            final reason = _check(policy['$prop.$k'], mergedSub[k], v);
            if (reason == null) {
              mergedSub[k.toString()] = _copy(v);
              changed = true;
            } else {
              reject('$prop.$k', reason);
            }
          });
          existing[prop] = mergedSub;
          if (changed) prov[prop] = by;
          continue;
        }

        final propPolicy = policy[prop];
        final policyName = propPolicy is Map ? propPolicy['policy'] : null;

        // 3. Lists of coded objects under `ajout_seulement`: add or replace by code.
        if (policyName == 'ajout_seulement' && value is List && old is List) {
          final result = [for (final e in old) _copy(e)];
          var changed = false;
          for (final item in value) {
            if (item is! Map || item['code'] == null) continue;
            final itemCode = item['code'].toString();
            final idx = result.indexWhere((e) => e is Map && e['code'].toString() == itemCode);
            if (idx < 0) {
              result.add(_copy(item));
              changed = true;
              continue;
            }
            final mergedItem = Map<String, dynamic>.from(result[idx] as Map);
            item.forEach((f, fv) {
              final field = f.toString();
              if (field == 'code') return;
              // Same lookup as the TS engine: '<list>.<field>' first, then '<field>' (ENGINES.md §1, vectors/workflows.json).
              final reason = _check(policy['$prop.$field'] ?? policy[field], mergedItem[field], fv);
              if (reason == null) {
                mergedItem[field] = _copy(fv);
                changed = true;
              } else {
                reject('$prop.$itemCode.$field', reason);
              }
            });
            result[idx] = mergedItem;
          }
          existing[prop] = result;
          if (changed) prov[prop] = by;
          continue;
        }

        // 4. Plain property.
        final reason = _check(propPolicy, old, value);
        if (reason == null) {
          existing[prop] = _copy(value);
          prov[prop] = by;
        } else {
          reject(prop, reason);
        }
      }
    }

    for (final pack in packs) {
      final by = pack.label;
      for (final obj in pack.objects) {
        final key = objectKey(obj);
        if (!objects.containsKey(key)) {
          final copy = _copy(obj) as Map<String, dynamic>;
          objects[key] = copy;
          final ov = obj['override'];
          policies[key] = ov is Map ? Map<String, dynamic>.from(ov) : <String, dynamic>{};
          provenance[key] = {
            for (final k in obj.keys)
              if (k != 'kind' && k != 'code' && k != 'override') k: by
          };
        } else {
          merge(key, obj, by);
        }
      }
      pack.i18n.forEach((lang, entries) {
        i18n.putIfAbsent(lang, () => <String, String>{}).addAll(entries);
      });
    }

    if (farmSettings != null) {
      farmSettings.forEach((key, value) {
        if (value is! Map || !objects.containsKey(key)) return;
        merge(key, Map<String, dynamic>.from(value), 'ferme');
      });
    }

    // Entities of the filiere packs of the stack, implicit validity read from this resolution (§4.2).
    final ent = computeEntities(packs, objects);
    return Resolution(
      objects: objects,
      provenance: provenance,
      rejected: rejected,
      paramVersion: packs.map((p) => p.label).join('+'),
      i18n: i18n,
      entities: ent.entities,
      entitiesIgnored: ent.ignored,
      entitiesInvalid: ent.invalid,
    );
  }

  /// Returns null when [newValue] is accepted under [policy], else the reason.
  static String? _check(Object? policy, Object? oldValue, Object? newValue) {
    if (policy is! Map) return null; // libre by default
    final name = policy['policy'];
    switch (name) {
      case null:
      case 'libre':
      case 'ajout_seulement':
        return null;
      case 'verrouillee':
        return 'verrouillee';
      case 'bornee':
        if (newValue is! num) return 'bornee';
        final v = newValue.toDouble();
        final min = policy['min'];
        final max = policy['max'];
        if (min is num && v < min.toDouble()) return 'bornee';
        if (max is num && v > max.toDouble()) return 'bornee';
        final minDelta = policy['min_delta'];
        final maxDelta = policy['max_delta'];
        if (minDelta is num || maxDelta is num) {
          if (oldValue is! num) return null; // new element: nothing to bound against
          final delta = v - oldValue.toDouble();
          if (minDelta is num && delta < minDelta.toDouble()) return 'bornee';
          if (maxDelta is num && delta > maxDelta.toDouble()) return 'bornee';
        }
        return null;
      default:
        return null;
    }
  }

  static Object? _copy(Object? v) {
    if (v is Map) {
      return <String, dynamic>{for (final e in v.entries) e.key.toString(): _copy(e.value)};
    }
    if (v is List) return [for (final e in v) _copy(e)];
    return v;
  }
}

/// Only accepted form of a pack version: numeric MAJOR.MINOR.PATCH, no leading zero, no suffix
/// (ADR-007, Q-PAR-SEMVER-01, packages/params/vectors/semver.json; same rule as the API
/// `PACK_VERSION`). Bundled packs and manifest entries outside it are ignored, so [compareSemver]
/// only orders versions on which it agrees with the API.
final RegExp kPackVersion = RegExp(r'^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$');

bool isPackVersion(Object? v) => v is String && kPackVersion.hasMatch(v);

/// Compares `a.b.c` semantic versions (pre-release suffixes ignored).
int compareSemver(String a, String b) {
  List<int> parts(String v) => v
      .split('-')
      .first
      .split('.')
      .map((p) => int.tryParse(p) ?? 0)
      .toList();
  final pa = parts(a);
  final pb = parts(b);
  for (var i = 0; i < 3; i++) {
    final x = i < pa.length ? pa[i] : 0;
    final y = i < pb.length ? pb[i] : 0;
    if (x != y) return x.compareTo(y);
  }
  return 0;
}

/// Latest published country pack of [country] (highest semver), or null.
ParamPack? latestCountryPack(Iterable<ParamPack> packs, String country) {
  ParamPack? best;
  for (final p in packs) {
    if (p.level != 'pays' || p.country != country) continue;
    if (best == null || compareSemver(p.version, best.version) > 0) best = p;
  }
  return best;
}

/// ISO 4217 currency of the latest country pack; null when absent or blank.
String? countryCurrency(Iterable<ParamPack> packs, String country) {
  final c = latestCountryPack(packs, country)?.currency;
  return c == null || c.isEmpty ? null : c;
}
