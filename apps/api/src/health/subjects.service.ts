import { Injectable, Logger } from '@nestjs/common';
import { dbOf } from '../common/tx-context';
import { DataSource } from 'typeorm';
import { dateIn } from '../common/dates';
import { Errors } from '../common/errors';
import { Animal, Batch, Dog, Farm } from '../database/entities';
import { ParamsService } from '../params/params.service';

export type SubjectType = 'batch' | 'dog' | 'animal';
export const SUBJECT_TYPES: SubjectType[] = ['batch', 'dog', 'animal'];

export interface SubjectInfo {
  type: SubjectType;
  id: string;
  farm_id: string;
  species: string;
  production_type: string | null;
  label: string;
  created_date: string;
  start_date: string | null;
  birth_date: string | null;
  entity: Batch | Dog | Animal;
  /** Expression context for `subject` (form conditions, alert rules, KPIs). */
  ctx: Record<string, unknown>;
}

/** Polymorphic subject lookup (03 §0.3, RG-MDD-04). */
@Injectable()
export class SubjectsService {
  private get db() {
    return dbOf(this.ds);
  }

  private readonly logger = new Logger(SubjectsService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly params: ParamsService,
  ) {}

  /**
   * Species of the dog entity of a farm (ENGINES.md §4.3), null when no filiere defines it. [cache] (farm id -> species)
   * lets a loop over many subjects resolve each farm once.
   */
  async dogSpecies(farmId: string, cache?: Map<string, string | null>): Promise<string | null> {
    if (cache?.has(farmId)) return cache.get(farmId) ?? null;
    const farm = await this.db.getRepository(Farm).findOne({ where: { id: farmId }, withDeleted: true });
    const species = farm ? ((await this.params.entityOf('dog', farm))?.species ?? null) : null;
    if (!species) this.logger.warn(`Aucune espèce de chien résolue pour la ferme ${farmId} : aucun protocole appliqué`);
    cache?.set(farmId, species);
    return species;
  }

  async load(type: string, id: string, opts: { withDeleted?: boolean; speciesCache?: Map<string, string | null> } = {}): Promise<SubjectInfo> {
    if (type === 'batch') {
      const b = await this.db.getRepository(Batch).findOne({ where: { id }, withDeleted: opts.withDeleted });
      if (!b) throw Errors.notFound('Lot');
      return this.fromBatch(b);
    }
    if (type === 'dog') {
      const d = await this.db.getRepository(Dog).findOne({ where: { id }, withDeleted: opts.withDeleted });
      if (!d) throw Errors.notFound('Chien');
      return this.fromDog(d, await this.dogSpecies(d.farm_id, opts.speciesCache));
    }
    if (type === 'animal') {
      const a = await this.db.getRepository(Animal).findOne({ where: { id }, withDeleted: opts.withDeleted });
      if (!a) throw Errors.notFound('Animal');
      return {
        type: 'animal', id: a.id, farm_id: a.farm_id, species: a.species, production_type: null,
        label: a.name ? `${a.tag} « ${a.name} »` : a.tag, created_date: dateIn(a.created_at ?? new Date()),
        start_date: null, birth_date: a.birth_date, entity: a,
        ctx: { ...a, ...(a.attributes ?? {}), sexe: a.sex },
      };
    }
    throw Errors.validation({ subject_type: 'batch, dog ou animal attendu' });
  }

  fromBatch(b: Batch): SubjectInfo {
    const count = b.current_count ?? b.initial_count;
    return {
      type: 'batch', id: b.id, farm_id: b.farm_id, species: b.species, production_type: b.production_type,
      label: `Bande ${b.name} · ${count} sujets`, created_date: dateIn(b.created_at ?? new Date()),
      start_date: b.start_date, birth_date: null, entity: b,
      ctx: {
        ...(b.attributes ?? {}), ...b, count, cumulative_mortality: b.mortality_total,
      },
    };
  }

  /** [species] = species of the farm's dog entity; null: no protocol can apply (empty species). */
  fromDog(d: Dog, species: string | null): SubjectInfo {
    const sp = species ?? '';
    return {
      type: 'dog', id: d.id, farm_id: d.farm_id, species: sp, production_type: null,
      label: d.name, created_date: dateIn(d.created_at ?? new Date()),
      start_date: null, birth_date: d.birth_date, entity: d,
      ctx: { ...(d.attributes ?? {}), ...d, species: sp, sexe: d.sex },
    };
  }
}
