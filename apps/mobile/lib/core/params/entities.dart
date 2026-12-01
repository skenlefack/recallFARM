// Pure Dart — no Flutter imports. Contract: packages/params/ENGINES.md §4-§5 (ADR-011, Q-PAR-SPEC-01).
// Twin of apps/api/src/params/engine/{entities,validity}.ts (RG-PAR-02), proved by
// packages/params/vectors/speculations.json. The code knows no species: aliases, entity species and
// validity rules come from the filiere packs. Text rules are coded by hand (no trim(), toLowerCase()).
import 'resolution.dart';

/// Entity types of the data model (neutral), in processing order.
const List<String> kEntityTypes = ['batch', 'dog', 'animal'];

/// Entity types whose species is stored in a column (`dog` has none).
const List<String> kSpeciesColumnTypes = ['batch', 'animal'];

const List<int> _spaces = [0x20, 0x09, 0x0a, 0x0d];

/// `^[a-z0-9_]{1,50}$`, coded by hand.
bool isSnake(Object? v) {
  if (v is! String || v.isEmpty || v.length > 50) return false;
  for (var i = 0; i < v.length; i++) {
    final c = v.codeUnitAt(i);
    if (!((c >= 0x61 && c <= 0x7a) || (c >= 0x30 && c <= 0x39) || c == 0x5f)) return false;
  }
  return true;
}

/// Strips U+0020, U+0009, U+000A, U+000D at both ends, then A-Z -> a-z; nothing else changes.
String normaliseSpeculation(String s) {
  var start = 0;
  var end = s.length;
  while (start < end && _spaces.contains(s.codeUnitAt(start))) {
    start++;
  }
  while (end > start && _spaces.contains(s.codeUnitAt(end - 1))) {
    end--;
  }
  final out = StringBuffer();
  for (var i = start; i < end; i++) {
    final c = s.codeUnitAt(i);
    out.writeCharCode(c >= 0x41 && c <= 0x5a ? c + 0x20 : c);
  }
  return out.toString();
}

/// Code-unit order, never a locale.
int compareCode(String a, String b) => a.compareTo(b);

/// Integer in JSON terms (365 and 365.0 alike, as in TypeScript).
bool isIntegral(Object? v) => v is int || (v is double && v.isFinite && v == v.truncateToDouble());

final RegExp _isoDateRe = RegExp(r'^(\d{4})-(\d{2})-(\d{2})$');

/// A valid calendar date written `YYYY-MM-DD` (same rule as `isDateString` of the API, rule 8 of ENGINES.md §2).
bool isIsoDate(Object? v) {
  if (v is! String) return false;
  final m = _isoDateRe.firstMatch(v);
  if (m == null) return false;
  final y = int.parse(m.group(1)!), mo = int.parse(m.group(2)!), d = int.parse(m.group(3)!);
  final dt = DateTime.utc(y, mo, d);
  return dt.year == y && dt.month == mo && dt.day == d;
}

/// Highest semver version per code, sorted by code; [level] filters first.
List<ParamPack> latestByCode(Iterable<ParamPack> available, [String? level]) {
  final best = <String, ParamPack>{};
  for (final p in available) {
    if (level != null && p.level != level) continue;
    final cur = best[p.code];
    if (cur == null || compareSemver(p.version, cur.version) > 0) best[p.code] = p;
  }
  return best.values.toList()..sort((a, b) => compareCode(a.code, b.code));
}

class SpeculationConflict {
  SpeculationConflict(this.alias, this.packs);
  final String alias;
  final List<String> packs;
  Map<String, dynamic> toJson() => {'alias': alias, 'packs': packs};
}

/// Alias index of the filiere packs (ENGINES.md §4.1).
class SpeculationIndex {
  SpeculationIndex({
    required this.aliases,
    required this.canonical,
    required this.conflicts,
    required this.invalidLists,
    required this.effective,
  });

  /// Normalised alias -> filiere pack code.
  final Map<String, String> aliases;

  /// Pack code -> canonical alias (first effective one).
  final Map<String, String> canonical;
  final List<SpeculationConflict> conflicts;
  final List<String> invalidLists;

  /// Pack code -> effective aliases, in the order of its list.
  final Map<String, List<String>> effective;
}

List<String>? _explicitList(ParamPack p, List<String> invalid) {
  final s = p.raw['speculations'];
  if (s == null) return null;
  if (s is! List || s.isEmpty || s.length > 50 || !s.every(isSnake) || s.toSet().length != s.length) {
    invalid.add(p.code);
    return null;
  }
  return s.cast<String>();
}

List<String> _implicitList(ParamPack p) {
  final out = <String>[];
  for (final o in p.objects) {
    final s = o['species'];
    if (isSnake(s) && !out.contains(s)) out.add(s as String);
  }
  final code = normaliseSpeculation(p.code);
  final dot = code.indexOf('.');
  final suffix = dot < 0 ? code : code.substring(dot + 1);
  if (isSnake(suffix) && !out.contains(suffix)) out.add(suffix);
  return out;
}

/// Alias index of the filiere packs among [available]: two passes, explicit lists first.
SpeculationIndex speculationIndex(Iterable<ParamPack> available) {
  final packs = latestByCode(available, 'filiere');
  final aliases = <String, String>{};
  final canonical = <String, String>{};
  final effective = <String, List<String>>{};
  final conflicts = <SpeculationConflict>[];
  final invalid = <String>[];
  final lists = <({String code, bool explicit, List<String> list})>[];
  for (final p in packs) {
    final e = _explicitList(p, invalid);
    lists.add((code: p.code, explicit: e != null, list: e ?? _implicitList(p)));
  }
  for (final pass in const [true, false]) {
    for (final l in lists.where((x) => x.explicit == pass)) {
      final mine = <String>[];
      for (final alias in l.list) {
        final owner = aliases[alias];
        if (owner == null) {
          aliases[alias] = l.code;
          mine.add(alias);
          continue;
        }
        final c = conflicts.where((x) => x.alias == alias).firstOrNull;
        if (c != null) {
          c.packs.add(l.code);
        } else {
          conflicts.add(SpeculationConflict(alias, [owner, l.code]));
        }
      }
      effective[l.code] = mine;
      if (mine.isNotEmpty) canonical[l.code] = mine.first;
    }
  }
  return SpeculationIndex(
    aliases: aliases,
    canonical: canonical,
    conflicts: conflicts,
    invalidLists: invalid,
    effective: effective,
  );
}

/// Filiere pack selected by a farm speculation, or null (activity, unknown value).
String? filierePackFor(String speculation, SpeculationIndex index) =>
    index.aliases[normaliseSpeculation(speculation)];

/// Entity provided by a filiere pack (ENGINES.md §4.2).
class EntityDecl {
  const EntityDecl({required this.species, this.validityRule, this.pack, this.source, this.from});

  final String species;

  /// `{disease, default_every_days}`.
  final Map<String, Object>? validityRule;

  /// `code@version` of the providing pack (null for `from: speculation`).
  final String? pack;

  /// `declaree` | `implicite` (null for `from: speculation`).
  final String? source;

  /// `ferme` | `base` | `speculation` (entityOf only).
  final String? from;

  EntityDecl withFrom(String f) =>
      EntityDecl(species: species, validityRule: validityRule, pack: pack, source: source, from: f);

  Map<String, dynamic> toJson() => {
        'species': species,
        if (validityRule != null) 'validity_rule': validityRule,
        if (pack != null) 'pack': pack,
        if (source != null) 'source': source,
        if (from != null) 'from': from,
      };
}

class EntityIgnored {
  const EntityIgnored(this.entity, this.pack, this.reason);
  final String entity;
  final String pack;

  /// `invalide` | `deja_declaree` | `type_inconnu`.
  final String reason;
  Map<String, dynamic> toJson() => {'entity': entity, 'pack': pack, 'reason': reason};
}

class EntitiesOutcome {
  const EntitiesOutcome(this.entities, this.ignored, this.invalid);
  final Map<String, EntityDecl> entities;
  final List<EntityIgnored> ignored;
  final List<String> invalid;
}

bool _validDeclaration(Object? d) {
  if (d is! Map || !isSnake(d['species'])) return false;
  if (d.keys.any((k) => k != 'species' && k != 'validity_rule')) return false;
  if (!d.containsKey('validity_rule')) return true;
  final r = d['validity_rule'];
  if (r is! Map || r.keys.any((k) => k != 'disease' && k != 'default_every_days')) return false;
  final every = r['default_every_days'];
  return isSnake(r['disease']) && isIntegral(every) && (every as num) >= 1 && every <= 3650;
}

Map<String, Object>? _implicitRule(String species, Map<String, Map<String, dynamic>>? objects) {
  for (final o in (objects ?? const <String, Map<String, dynamic>>{}).values) {
    final r = o['recurring'];
    if (o['kind'] != 'vaccination_protocol' || o['species'] != species || r is! Map) continue;
    final every = r['every_days'];
    if (r['certificate'] == true && isSnake(r['disease']) && isIntegral(every) && (every as num) >= 1 && every <= 3650) {
      return {'disease': r['disease'] as String, 'default_every_days': every.toInt()};
    }
  }
  return null;
}

List<String> _keyOrder(Iterable<String> keys) {
  final others = keys.where((k) => !kEntityTypes.contains(k)).toList()..sort(compareCode);
  return [...kEntityTypes.where(keys.contains), ...others];
}

/// Entities provided by the filiere packs of [packs], in their order (ENGINES.md §4.2); implicit
/// validity rules read from the resolved [objects].
EntitiesOutcome computeEntities(Iterable<ParamPack> packs, Map<String, Map<String, dynamic>>? objects) {
  final entities = <String, EntityDecl>{};
  final ignored = <EntityIgnored>[];
  final invalid = <String>[];
  for (final p in packs) {
    if (p.level != 'filiere') continue;
    final label = p.label;
    final e = p.raw['entities'];
    if (e is Map) {
      for (final type in _keyOrder(e.keys.map((k) => k.toString()))) {
        final d = e[type];
        if (!kEntityTypes.contains(type)) {
          ignored.add(EntityIgnored(type, label, 'type_inconnu'));
        } else if (!_validDeclaration(d)) {
          ignored.add(EntityIgnored(type, label, 'invalide'));
        } else if (entities.containsKey(type)) {
          ignored.add(EntityIgnored(type, label, 'deja_declaree'));
        } else {
          final r = (d as Map)['validity_rule'];
          entities[type] = EntityDecl(
            species: d['species'] as String,
            validityRule: r is Map
                ? {'disease': r['disease'] as String, 'default_every_days': (r['default_every_days'] as num).toInt()}
                : null,
            pack: label,
            source: 'declaree',
          );
        }
      }
      continue;
    }
    if (e != null) invalid.add(label);
    for (final type in kEntityTypes) {
      final form = p.objects
          .where((o) => o['kind'] == 'form' && o['applies_to'] == type && isSnake(o['species']))
          .firstOrNull;
      if (form == null) continue;
      if (entities.containsKey(type)) {
        ignored.add(EntityIgnored(type, label, 'deja_declaree'));
        continue;
      }
      final species = form['species'] as String;
      entities[type] = EntityDecl(
        species: species,
        validityRule: _implicitRule(species, objects),
        pack: label,
        source: 'implicite',
      );
    }
  }
  return EntitiesOutcome(entities, ignored, invalid);
}

/// Species of an entity [type] for a farm (ENGINES.md §4.3): the farm's resolution, the fallback
/// filieres of [available] (type without species column), the first normalised speculation that is a
/// resolved species_profile (type with a column); else null. A provided species column comes first (caller).
EntityDecl? entityOf(String type, List<String>? speculations, Resolution resolved, Iterable<ParamPack> available) {
  final own = resolved.entities[type];
  if (own != null) return own.withFrom('ferme');
  if (!kEntityTypes.contains(type)) return null;
  if (!kSpeciesColumnTypes.contains(type)) {
    final fallback = computeEntities(latestByCode(available, 'filiere'), resolved.objects).entities[type];
    return fallback?.withFrom('base');
  }
  for (final s in speculations ?? const <String>[]) {
    final n = normaliseSpeculation(s);
    if (resolved.objects.containsKey('species_profile:$n')) return EntityDecl(species: n, from: 'speculation');
  }
  return null;
}

/// param_version recorded for a subject (RG-PAR-03): the farm's, plus `+pack@version` of a fallback pack
/// that is not in its stack.
String subjectParamVersion(String paramVersion, EntityDecl? entity) {
  final pack = entity?.pack;
  if (entity == null || entity.from != 'base' || pack == null) return paramVersion;
  final parts = paramVersion.isEmpty ? <String>[] : paramVersion.split('+');
  if (parts.contains(pack)) return paramVersion;
  return [...parts, pack].join('+');
}

/// Regulatory validity (ENGINES.md §5): `{status, valid_until, last_date, every_days}`, or null without rule.
class Validity {
  const Validity({required this.status, required this.validUntil, required this.lastDate, required this.everyDays});
  final String status;
  final String? validUntil;
  final String? lastDate;
  final int everyDays;
  Map<String, dynamic> toJson() =>
      {'status': status, 'valid_until': validUntil, 'last_date': lastDate, 'every_days': everyDays};
}

String addDaysIso(String date, int days) {
  final p = date.split('-').map(int.parse).toList();
  final d = DateTime.utc(p[0], p[1], p[2] + days);
  String two(int v) => v.toString().padLeft(2, '0');
  return '${d.year.toString().padLeft(4, '0')}-${two(d.month)}-${two(d.day)}';
}

/// [protocols]: resolved vaccination protocols in resolution order; [events]: acts of the subject
/// (`{disease, event_date}`, deleted ones excluded by the caller); [today]: `YYYY-MM-DD`.
Validity? entityValidity(
  EntityDecl? entity,
  Iterable<Map<String, dynamic>> protocols,
  Iterable<Map<String, dynamic>> events,
  String today,
) {
  final rule = entity?.validityRule;
  if (entity == null || rule == null) return null;
  var every = rule['default_every_days'] as int;
  for (final p in protocols) {
    final r = p['recurring'];
    if (p['species'] == entity.species && r is Map && r['disease'] == rule['disease']) {
      final e = r['every_days'];
      if (isIntegral(e) && (e as num) > 0 && e <= 36500) {
        every = e.toInt();
        break;
      }
    }
  }
  String? last;
  for (final e in events) {
    final date = e['event_date'];
    // Rule 8 (ENGINES.md §2): an event_date that is not a valid `YYYY-MM-DD` is ignored.
    if (e['disease'] != rule['disease'] || !isIsoDate(date) || (date as String).compareTo(today) > 0) continue;
    if (last == null || date.compareTo(last) > 0) last = date;
  }
  if (last == null) return Validity(status: 'inconnu', validUntil: null, lastDate: null, everyDays: every);
  final until = addDaysIso(last, every);
  return Validity(
    status: until.compareTo(today) >= 0 ? 'a_jour' : 'expire',
    validUntil: until,
    lastDate: last,
    everyDays: every,
  );
}

/// Versions resolved on the phone (ENGINES.md §4.6): without a manifest, the highest installed version
/// per code (bootstrap); with the last manifest received for the farm, its exact versions when
/// installed, else the highest installed of that code meanwhile (code listed in [pending]); an installed
/// pack absent from the manifest is excluded. Sorted by code.
({List<ParamPack> available, List<String> pending}) effectiveAvailable(
  Iterable<ParamPack> installed,
  List<({String pack, String version})>? manifest,
) {
  if (manifest == null) return (available: latestByCode(installed), pending: <String>[]);
  final out = <ParamPack>[];
  final pending = <String>[];
  final seen = <String>{};
  for (final m in manifest) {
    if (!seen.add(m.pack)) continue;
    final exact = installed.where((p) => p.code == m.pack && p.version == m.version).firstOrNull;
    if (exact != null) {
      out.add(exact);
      continue;
    }
    pending.add(m.pack);
    final best = latestByCode(installed.where((p) => p.code == m.pack));
    if (best.isNotEmpty) out.add(best.first);
  }
  out.sort((a, b) => compareCode(a.code, b.code));
  pending.sort(compareCode);
  return (available: out, pending: pending);
}

/// Organisation packs applied to a farm on the phone (ENGINES.md §4.6, vectors `pinning`): the content of
/// an org pack does not name its organisation (only the server's `param_packs.scope_ref` does), so only
/// the org packs of the farm's last manifest (composed by the server with the pack of its organisation)
/// apply; none before any manifest. Never every org pack installed on the phone.
/// They come after the country pack, in the order of the manifest.
List<ParamPack> pinnedOrgPacks(List<ParamPack> available, List<({String pack, String version})>? manifest) {
  if (manifest == null) return const [];
  final seen = <String>{};
  return [
    for (final m in manifest)
      if (seen.add(m.pack))
        for (final p in available)
          if (p.level == 'org' && p.code == m.pack) p
  ];
}
