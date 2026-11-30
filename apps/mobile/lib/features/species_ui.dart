import 'package:flutter/widgets.dart';
import 'package:flutter_riverpod/flutter_riverpod.dart';

import '../core/data/providers.dart';
import '../core/data/species.dart';
import '../core/i18n/strings.dart';
import '../core/params/entities.dart';
import '../core/widgets/common.dart';

/// Strings of the species screens (R-SPEC-9). Kept next to the screens until they are merged into
/// core/i18n (same pattern as `subscription_strings.dart`). French is the source; English falls back to
/// French, then to the core catalogue.
const Map<String, String> kSpeciesStringsFr = {
  'species_error': 'Les règles de votre élevage n\'ont pas pu être chargées.',
  'err_species_unknown': 'Espèce inconnue pour cet élevage : enregistrement impossible.',
  // `count_<species code>`: wording of a count per species (data of the catalogue, not a branch of the code).
  'count_volaille': '{n} poulets',
};

const Map<String, String> kSpeciesStringsEn = {
  'species_error': 'Your farm rules could not be loaded.',
  'err_species_unknown': 'Unknown species for this farm: cannot save.',
  'count_volaille': '{n} birds',
};

extension SpeciesTr on BuildContext {
  /// Looks in the species catalogue first, then in the core catalogue.
  String trSp(String key, [Map<String, Object?> params = const {}]) {
    final own = (lang == 'en' ? kSpeciesStringsEn[key] : null) ?? kSpeciesStringsFr[key];
    if (own == null) return tr(key, params);
    var s = own;
    params.forEach((k, v) => s = s.replaceAll('{$k}', '${v ?? ''}'));
    return s;
  }
}

class _Settled {
  String? farmId;
}

final _settledProvider = Provider<_Settled>((_) => _Settled());

/// `subjectSpeciesProvider` for the CURRENT farm only: right after a farm change, the provider still holds
/// the previous farm's `SubjectSpecies` until it has rebuilt; this one is loading until then (revue
/// R-SPEC-8 m2). Any other rebuild (database write) keeps the previous value, so forms do not flash.
final farmSpeciesProvider = Provider<AsyncValue<SubjectSpecies>>((ref) {
  final v = ref.watch(subjectSpeciesProvider);
  final farmId = ref.watch(sessionProvider.select((s) => s.farmId));
  final settled = ref.read(_settledProvider);
  // Riverpod keeps the previous value on an error and on a reload: only a settled AsyncData proves the value
  // belongs to the current farm.
  if (v is AsyncData<SubjectSpecies>) settled.farmId = farmId;
  final stale = settled.farmId != farmId;
  if (stale && v.isLoading) return const AsyncLoading<SubjectSpecies>();
  // An error never exposes a value (the previous farm's, or a stale one): the screens show the error and a retry.
  if (v.hasError) return AsyncError<SubjectSpecies>(v.error!, v.stackTrace ?? StackTrace.empty);
  return v;
});

/// Species of the farm, fresh, for a write: waits for the rebuild when there is one. Null when the
/// provider fails (the caller shows `species_error`, it never writes an unknown species).
Future<SubjectSpecies?> freshSpecies(WidgetRef ref) async {
  try {
    return await ref.read(subjectSpeciesProvider.future);
  } on Object catch (e) {
    debugPrint('freshSpecies: $e');
    return null;
  }
}

/// Disease of the regulatory validity of the effective entity [type] (`validity_rule.disease`), or null.
String? validityDisease(SubjectSpecies? species, String type) {
  final d = species?.entity(type)?.validityRule?['disease'];
  return d is String && d.isNotEmpty ? d : null;
}

/// True when the farm's resolution declares the entity [type] (onboarding choices, tabs, menus).
bool farmHasEntity(SubjectSpecies? species, String type) => species?.resolution.entities.containsKey(type) ?? false;

/// Count label of a subject group: `count_<species>` when the catalogue has it, else the neutral `n_heads`.
String countLabel(BuildContext context, String? species, String formatted) {
  final key = species == null ? null : 'count_$species';
  final own = key == null ? null : (context.lang == 'en' ? kSpeciesStringsEn[key] : null) ?? kSpeciesStringsFr[key];
  return own == null ? context.tr('n_heads', {'n': formatted}) : context.trSp(key!, {'n': formatted});
}

/// Clear error with a retry (species provider failed): never an endless skeleton.
class SpeciesErrorView extends ConsumerWidget {
  const SpeciesErrorView({super.key});

  @override
  Widget build(BuildContext context, WidgetRef ref) => Semantics(
        liveRegion: true,
        child: EmptyState(
          message: context.trSp('species_error'),
          actionLabel: context.tr('retry'),
          onAction: () {
            // The failure usually comes from the resolution (packs missing or unreadable), cached in error.
            ref.invalidate(resolutionProvider);
            ref.invalidate(subjectSpeciesProvider);
          },
        ),
      );
}

/// Builds with the species of the current farm: skeleton while loading, `SpeciesErrorView` on error.
class SpeciesGate extends ConsumerWidget {
  const SpeciesGate({super.key, required this.builder, this.loading});
  final Widget Function(SubjectSpecies species) builder;
  final Widget? loading;

  @override
  Widget build(BuildContext context, WidgetRef ref) {
    final v = ref.watch(farmSpeciesProvider);
    if (v.hasValue) return builder(v.requireValue);
    if (v.hasError) return const SpeciesErrorView();
    return loading ?? const SkeletonList();
  }
}

/// Validity of the dog entity helper: `entityValidity` with the resolved protocols (ENGINES.md §5).
Validity? dogValidity(SubjectSpecies species, Iterable<Map<String, dynamic>> events, String today) =>
    entityValidity(species.entity('dog'), species.resolution.ofKind('vaccination_protocol'), events, today);

/// Protocol step after which the recurrence of [disease] runs for entity [type] (`recurring.after_step`), or
/// null: the first act of that disease fulfils it.
String? primoStep(SubjectSpecies species, String type, String disease) {
  final sp = species.entity(type)?.species;
  for (final p in species.resolution.ofKind('vaccination_protocol')) {
    final r = p['recurring'];
    if (p['species'] == sp && r is Map && r['disease'] == disease && r['after_step'] is String) {
      return r['after_step'] as String;
    }
  }
  return null;
}
