import 'package:flutter/foundation.dart';

import '../params/resolution.dart';
import 'models.dart';

/// Species of the subjects of ONE farm (ENGINES.md §4.3, R-SPEC-8, Q-PAR-SPEC-01).
///
/// Built from the farm's resolution, its speculations and the packs it resolves with
/// (`ParamsRepository.availableFor(farmId)`, ENGINES.md §4.6). The code knows no species:
/// - a type with a species column (`batch`, `animal`): the column when it is filled, else `entityOf`;
/// - a type without column (`dog`): `entityOf`, fallback filiere included (`from: base`);
/// - nothing found: `null` (no protocol, logged), never a silent default.
///
/// Read it with `ref.watch(subjectSpeciesProvider)` (see `providers.dart`).
class SubjectSpecies {
  SubjectSpecies({
    required this.resolution,
    required List<String> speculations,
    required Iterable<ParamPack> available,
  })  : speculations = List.unmodifiable(speculations),
        _available = List.unmodifiable(available);

  final Resolution resolution;
  final List<String> speculations;
  final List<ParamPack> _available;
  final Map<String, EntityDecl?> _entities = {};

  /// Effective entity of [type] for the farm (`entityOf`, memoised), or null.
  EntityDecl? entity(String type) => _entities.putIfAbsent(type, () {
        final e = entityOf(type, speculations, resolution, _available);
        if (e == null) debugPrint('SubjectSpecies: no species for entity "$type" (no protocol)');
        return e;
      });

  /// Species of a subject to create (or of a stored row) of [type]: the filled [column] first for a type
  /// with a species column (ignored otherwise), else the entity's; null when unknown.
  String? forType(String type, {String? column}) => _column(type, column) ?? entity(type)?.species;

  /// Column of a type that has one, normalised as on the server (ENGINES.md §1 `normalise`: the four ASCII
  /// spaces at both ends, A-Z -> a-z, nothing else); empty after normalisation = absent.
  static String? _column(String type, String? column) {
    if (!kSpeciesColumnTypes.contains(type) || column == null) return null;
    final n = normaliseSpeculation(column);
    return n.isEmpty ? null : n;
  }

  /// Species of a stored subject (its column, else the farm's entity), or null.
  String? of(Subject s) => forType(s.subjectType, column: s.speciesColumn);

  /// `param_version` recorded for a new subject of [type] (RG-PAR-03): the farm's, plus the fallback pack
  /// when the entity comes from it. A filled [column] does not use the entity.
  String paramVersionFor(String type, {String? column}) {
    if (_column(type, column) != null) return resolution.paramVersion;
    return subjectParamVersion(resolution.paramVersion, entity(type));
  }
}
