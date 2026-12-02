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

    // Same steps, in the same order, as `mergeInto` of resolution.ts (reference, ENGINES.md §1; Q-PAR-WF-04).
    void merge(String key, Map<String, dynamic> incoming, String by) {
      final existing = objects[key]!;
      final policy = policies[key]!;
      final prov = provenance.putIfAbsent(key, () => <String, String>{});
      final kind = existing['kind'].toString();
      final code = existing['code'].toString();

      void reject(String property, String reason) {
        rejected.add(Rejection(
            kind: kind, code: code, property: property, byPack: by, reason: reason));
      }

      // Farm closed by default (Q-PAR-WF-06 point 2, ADR-015): at the farm level only, a property, a sub-key or a
      // field of an existing element is accepted only under a present policy (that policy then applies).
      final closed = by == 'ferme';

      for (final entry in incoming.entries) {
        final prop = entry.key;
        if (prop == 'kind' || prop == 'code') continue;
        if (kind == 'message_template' && (prop == 'channel' || prop == 'lang')) continue;
        final value = _copy(entry.value);

        // 0. A farm never declares policies: refused, nothing added (Q-PAR-WF-05 b, farm part; revue B1).
        // Otherwise a lower level may only add policies for keys not already governed (tightening).
        if (prop == 'override') {
          if (closed) {
            reject('override', 'verrouillee');
            continue;
          }
          if (value is Map) {
            value.forEach((k, p) {
              if (policy[k.toString()] == null) policy[k.toString()] = p;
            });
          }
          continue;
        }

        final old = existing[prop];
        final propPolicy = policy[prop];
        final dottedPrefix = '$prop.';
        final hasDotted = policy.keys.any((k) => k.startsWith(dottedPrefix));
        var accepted = false;

        if (prop == 'params' && value is Map && old is Map) {
          // 1. Alert-rule thresholds: params.<key> governed by override["params.<key>"], else override[<key>].
          final paramsLibre = propPolicy is Map && propPolicy['policy'] == 'libre';
          value.forEach((k, v) {
            final p = policy['params.$k'] ?? policy[k.toString()];
            // At the farm, a key without policy passes only under an explicit `libre` policy of `params` itself.
            if (closed && p == null && !paramsLibre) {
              reject('params.$k', 'verrouillee');
              return;
            }
            final reason = _check(p, old[k], v);
            if (reason == null) {
              old[k.toString()] = v;
              accepted = true;
            } else {
              reject('params.$k', reason);
            }
          });
        } else if (propPolicy is Map &&
            propPolicy['policy'] == 'ajout_seulement' &&
            _isCodedList(old) &&
            _isCodedList(value)) {
          // 2. Lists of objects with a text `code` under `ajout_seulement`: add, or merge the element of same code.
          final list = old as List;
          for (final item in value as List) {
            final itemMap = item as Map;
            final itemCode = itemMap['code'] as String;
            final idx = list.indexWhere((e) => (e as Map)['code'] == itemCode);
            if (idx < 0) {
              // New element at the farm (Q-PAR-WF-08): each field passes its policy with an absent old value, or the
              // whole element is refused (one rejection per refused field). Pack levels add it unchecked.
              var refused = false;
              if (closed) {
                itemMap.forEach((f, fv) {
                  final field = f.toString();
                  if (field == 'code') return;
                  final p = policy['$prop.$field'] ?? policy[field];
                  final reason = p == null ? 'verrouillee' : _check(p, null, fv);
                  if (reason != null) {
                    reject('$prop.$itemCode.$field', reason);
                    refused = true;
                  }
                });
              }
              if (!refused) {
                list.add(itemMap);
                accepted = true;
              }
              continue;
            }
            final current = list[idx] as Map;
            itemMap.forEach((f, fv) {
              final field = f.toString();
              if (field == 'code') return;
              final p = policy['$prop.$field'] ?? policy[field];
              // At the farm, changing a field of an existing element needs an explicit field policy.
              if (closed && p == null) {
                reject('$prop.$itemCode.$field', 'verrouillee');
                return;
              }
              final reason = _check(p, current[field], fv);
              if (reason == null) {
                current[field] = fv;
                accepted = true;
              } else {
                reject('$prop.$itemCode.$field', reason);
              }
            });
          }
        } else if (propPolicy != null) {
          // 3. Policy on the property itself: it applies to the whole value (dotted policies are not consulted).
          final reason = _check(propPolicy, old, value);
          if (reason == null) {
            existing[prop] = value;
            accepted = true;
          } else {
            reject(prop, reason);
          }
        } else if (hasDotted && value is Map && old is Map) {
          // 4. Dotted policies (e.g. `recurring.every_days`) → sub-property merge.
          value.forEach((k, v) {
            final p = policy['$prop.$k'];
            // At the farm, a sub-key without its own dotted policy is refused.
            if (closed && p == null) {
              reject('$prop.$k', 'verrouillee');
              return;
            }
            final reason = _check(p, old[k], v);
            if (reason == null) {
              old[k.toString()] = v;
              accepted = true;
            } else {
              reject('$prop.$k', reason);
            }
          });
        } else if (_governedShape(policy, prop, old, value)) {
          // 5. Old or new value not an object under a governed shape: whole property refused (Q-PAR-WF-05 f).
          reject(prop, 'verrouillee');
        } else if (closed) {
          // 6. No policy at all: closed at the farm (Q-PAR-WF-06 point 2).
          reject(prop, 'verrouillee');
        } else {
          // 7. No policy: replaced.
          existing[prop] = value;
          accepted = true;
        }

        if (accepted) prov[prop] = by;
      }
    }

    for (final pack in packs) {
      final by = pack.label;
      for (final obj in pack.objects) {
        final key = objectKey(obj);
        if (!objects.containsKey(key)) {
          final copy = _copy(obj) as Map<String, dynamic>;
          final ov = copy.remove('override');
          objects[key] = copy;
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

    // The resolved object carries the policies in force (those of the defining level plus the ones added by lower
    // levels), only when there is one, as resolution.ts does.
    objects.forEach((key, obj) {
      final p = policies[key]!;
      if (p.isNotEmpty) obj['override'] = p;
    });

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

  /// Returns null when [newValue] is accepted under [policy], else the reason. Same rules as `checkPolicy` of
  /// resolution.ts (ENGINES.md §1; Q-PAR-WF-04): `values` (allowed list) first; then, for a number, the delta
  /// variant alone when `min_delta`/`max_delta` is present (refused without a numeric old value), else min/max;
  /// `ajout_seulement` outside a list of coded objects behaves as locked.
  static String? _check(Object? policy, Object? oldValue, Object? newValue) {
    if (policy is! Map) return null; // libre by default
    switch (policy['policy']) {
      case 'verrouillee':
        return 'verrouillee';
      case 'bornee':
        final values = policy['values'];
        if (values is List) {
          return values.any((x) => _sameJson(x, newValue)) ? null : 'bornee';
        }
        if (newValue is! num) return 'bornee';
        final minDelta = policy['min_delta'];
        final maxDelta = policy['max_delta'];
        if (minDelta is num || maxDelta is num) {
          if (oldValue is! num) return 'bornee';
          final delta = newValue - oldValue;
          if (minDelta is num && delta < minDelta) return 'bornee';
          if (maxDelta is num && delta > maxDelta) return 'bornee';
          return null;
        }
        final min = policy['min'];
        final max = policy['max'];
        if (min is num && newValue < min) return 'bornee';
        if (max is num && newValue > max) return 'bornee';
        return null;
      case 'ajout_seulement':
        // Only meaningful for lists of coded objects (handled by the caller); otherwise locked.
        return 'ajout_seulement';
      default:
        return null; // libre, absent or unknown policy name
    }
  }

  /// A policy that can restrict a value: present (not null) and not `libre` (`restricts` of resolution.ts).
  static bool _restricts(Object? p) => p != null && !(p is Map && p['policy'] == 'libre');

  /// `governedShape` of resolution.ts (Q-PAR-WF-05 f): a restricting dotted policy `<prop>.<key>`, or, for `params`,
  /// a key of the old or of the new object whose policy (`params.<key>`, else `<key>`) restricts. Such a property only accepts an object
  /// over an object.
  static bool _governedShape(Map<String, dynamic> policies, String prop, Object? old, Object? value) {
    if (policies.entries.any((e) => e.key.startsWith('$prop.') && _restricts(e.value))) return true;
    if (prop != 'params') return false;
    // Keys of the old object and of the new one (revue m2: an absent old object must not hide a bare `<key>` policy).
    final keys = [if (old is Map) ...old.keys, if (value is Map) ...value.keys];
    return keys.any((k) => _restricts(policies['params.$k'] ?? policies[k.toString()]));
  }

  /// A list whose every element is an object with a text `code` (`isCodedList` of resolution.ts).
  static bool _isCodedList(Object? v) =>
      v is List && v.every((x) => x is Map && x['code'] is String);

  /// Equality of two JSON values as `JSON.stringify(a) === JSON.stringify(b)` in resolution.ts: numbers by value
  /// (7 and 7.0 are the same JSON number), lists in order, objects with the same keys in the same order.
  static bool _sameJson(Object? a, Object? b) {
    if (a is num && b is num) return a == b;
    if (a is List && b is List) {
      if (a.length != b.length) return false;
      for (var i = 0; i < a.length; i++) {
        if (!_sameJson(a[i], b[i])) return false;
      }
      return true;
    }
    if (a is Map && b is Map) {
      if (a.length != b.length) return false;
      final ka = a.keys.toList();
      final kb = b.keys.toList();
      for (var i = 0; i < ka.length; i++) {
        if (ka[i] != kb[i] || !_sameJson(a[ka[i]], b[kb[i]])) return false;
      }
      return true;
    }
    return a == b;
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
