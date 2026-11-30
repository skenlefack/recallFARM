// Synthetic packs (species esp_d / esp_v, disease mal_x, 200 days, step mal_x_s1): no value equals a constant of
// the real packs, so a screen that still wrote `rage`, `rage_m3`, 365, `chien` or `volaille` would fail.
import 'package:recallfarm/core/params/resolution.dart';

const kSynthEntityDog = 'esp_d';
const kSynthEntityBatch = 'esp_v';
const kSynthDisease = 'mal_x';
const kSynthEvery = 200;
const kSynthStep = 'mal_x_s1';

/// `global.core` (forms, disease, protocol of the synthetic dog species) and `filiere.synth`, which declares the
/// dog entity: for a farm that does not select it, the dog comes from the fallback (`from: base`, RG-PAR-03).
List<ParamPack> syntheticPacks({bool withFiliere = true}) => [
      ParamPack.fromJson({
        'pack': 'global.core',
        'version': '1.0.0',
        'level': 'global',
        'requires': <String, dynamic>{},
        'objects': [
          {'kind': 'species_profile', 'code': kSynthEntityDog, 'management': 'individuel'},
          {'kind': 'species_profile', 'code': kSynthEntityBatch, 'management': 'lot'},
          {'kind': 'disease', 'code': kSynthDisease, 'species': [kSynthEntityDog]},
          {
            'kind': 'form',
            'code': 'dog_synth',
            'applies_to': 'dog',
            'species': kSynthEntityDog,
            'fields': [
              {'code': 'name', 'type': 'text', 'label': 'nom', 'required': true, 'maps_to': 'name'},
              {'code': 'sex', 'type': 'select', 'label': 'sexe', 'options': ['M', 'F'], 'required': true, 'maps_to': 'sex'},
            ],
          },
          {
            'kind': 'form',
            'code': 'batch_synth',
            'applies_to': 'batch',
            'species': kSynthEntityBatch,
            'fields': [
              {'code': 'name', 'type': 'text', 'label': 'nom_lot', 'required': true, 'maps_to': 'name'},
              {'code': 'initial_count', 'type': 'integer', 'label': 'effectif_initial', 'required': true, 'maps_to': 'initial_count'},
            ],
          },
          {
            'kind': 'vaccination_protocol',
            'code': 'proto_synth',
            'species': kSynthEntityDog,
            'reference': 'birth_date',
            'steps': [
              {'code': kSynthStep, 'disease': kSynthDisease, 'offset_days': 30, 'route': 'injection'},
            ],
            'recurring': {'disease': kSynthDisease, 'every_days': kSynthEvery, 'after_step': kSynthStep, 'route': 'injection'},
          },
        ],
      }),
      if (withFiliere)
        ParamPack.fromJson({
          'pack': 'filiere.synth',
          'version': '1.0.0',
          'level': 'filiere',
          'requires': {'global.core': '^1.0.0'},
          'speculations': ['synth'],
          'entities': {
            'dog': {
              'species': kSynthEntityDog,
              'validity_rule': {'disease': kSynthDisease, 'default_every_days': kSynthEvery},
            },
          },
          'objects': <Map<String, dynamic>>[],
        }),
    ];
