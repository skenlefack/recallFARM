import { Column, CreateDateColumn, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';
import { SyncedEntity } from './base';

/*
 * Breeding journeys ("parcours", migration 1761500000034, DI-PARC-01, ADR-023, D-17).
 * Server-only tables: parcours, parcours_versions, parcours_transitions, parcours_reviews, expert_attestations, parcours_impact_snapshots,
 * parcours_execution_stats (no sync fields). Synchronised tables (03 section 0.1, client UUID v4): parcours_enrollments,
 * parcours_adjustments (append only), parcours_task_logs, farm_baselines. Business dates are 'YYYY-MM-DD' strings, instants are UTC.
 * No foreign key to `users` (traces survive the erasure of an account, EF-CON-04).
 */

export type ParcoursLevel = 'global' | 'org';
export type ParcoursSubjectType = 'batch' | 'dog' | 'animal';
export type ParcoursMode = 'nouveau' | 'surcharge' | 'copie' | 'duplication';
export type ParcoursVersionStatus = 'brouillon' | 'en_revision' | 'valide' | 'publie' | 'archive';
export type ParcoursUpgrade = 'nouveaux_lots' | 'proposee' | 'imposee_sanitaire';
export type ParcoursAction =
  | 'soumettre' | 'valider' | 'refuser' | 'renvoyer' | 'publier' | 'archiver' | 'suspendre' | 'lever_suspension' | 'retour_arriere'
  | 'creer' | 'editer' | 'importer';
export type EnrollmentStatus = 'en_cours' | 'clos' | 'abandonne';
export type AdjustmentOutcome = 'accepte' | 'refuse';
export type AttestationStatus = 'active' | 'expiree' | 'retiree';

/** A journey: one code per level (global, or one Structure). The content lives in its versions. */
@Entity('parcours')
export class Parcours {
  @PrimaryColumn('uuid') id: string;
  @Column('text') code: string;
  @Column('text') level: ParcoursLevel;
  @Column('uuid', { nullable: true }) organisation_id: string | null;
  @Column('text', { nullable: true }) speculation: string | null;
  @Column('text') subject_type: ParcoursSubjectType;
  @Column('text') mode: ParcoursMode;
  @Column('text') title: string;
  @Column('jsonb', { nullable: true }) derived_from: Record<string, unknown> | null;
  @Column('uuid', { nullable: true }) created_by: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at: Date;
}

/** A version: content, hash, signature and attestation are immutable once it leaves `brouillon` (trigger, SEC-PARC-13). */
@Entity('parcours_versions')
export class ParcoursVersion {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') parcours_id: string;
  /** Semver `x.y.z`, strictly increasing per journey. */
  @Column('text') version: string;
  @Column('text', { default: 'brouillon' }) status: ParcoursVersionStatus;
  @Column('boolean', { default: false }) suspended: boolean;
  @Column('jsonb') content: Record<string, unknown>;
  /** Set when the version is validated (never changed afterwards). */
  @Column('text', { nullable: true }) content_hash: string | null;
  @Column('text', { nullable: true }) signature: string | null;
  @Column('jsonb', { nullable: true }) attestation: Record<string, unknown> | null;
  /** Complete signed envelope served to the farms, written once at publication (M1: a surcharge depends on the base resolved at that moment). */
  @Column('jsonb', { nullable: true }) envelope: Record<string, unknown> | null;
  /** Stamp of the base (global) version an org surcharge was resolved against at publication; written once. */
  @Column('text', { nullable: true }) base_stamp: string | null;
  @Column('text', { default: 'nouveaux_lots' }) upgrade: ParcoursUpgrade;
  @Column('text', { nullable: true }) changelog: string | null;
  @Column('uuid', { nullable: true }) source_version_id: string | null;
  @Column('uuid', { nullable: true }) author_id: string | null;
  @Column('uuid', { array: true, default: () => "'{}'" }) editors: string[];
  @Column('timestamptz', { nullable: true }) published_at: Date | null;
  @Column('uuid', { nullable: true }) published_by: string | null;
  @Column('timestamptz', { nullable: true }) archived_at: Date | null;
  /** Logical deletion of a draft only (trigger: never reset, never on a version that left `brouillon`). */
  @Column('timestamptz', { nullable: true }) deleted_at: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at: Date;
}

/** Journal of the status changes of a version (append only, trigger). */
@Entity('parcours_transitions')
export class ParcoursTransition {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') parcours_id: string;
  @Column('uuid') version_id: string;
  @Column('text') action: ParcoursAction;
  @Column('text', { nullable: true }) from_status: ParcoursVersionStatus | null;
  @Column('text') to_status: ParcoursVersionStatus;
  @Column('uuid') actor_id: string;
  @Column('text', { array: true, default: () => "'{}'" }) actor_roles: string[];
  @Column('uuid', { nullable: true }) organisation_id: string | null;
  @Column('text', { nullable: true }) reason: string | null;
  @Column('text', { nullable: true }) content_hash_before: string | null;
  @Column('text') content_hash_after: string;
  /** RFC 6902, 64 KiB at most; null beyond (the content is read back from the version). */
  @Column('jsonb', { nullable: true }) diff: unknown[] | null;
  @Column('timestamptz', { default: () => 'now()' }) at: Date;
}

@Entity('parcours_reviews')
export class ParcoursReview {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') version_id: string;
  @Column('uuid') reviewer_id: string;
  @Column('text') decision: 'valider' | 'refuser' | 'renvoyer';
  @Column('text') content_hash: string;
  @Column('uuid', { nullable: true }) attestation_id: string | null;
  @Column('text', { nullable: true }) comment: string | null;
  @Column('jsonb', { default: () => "'[]'::jsonb" }) markers_cleared: unknown[];
  @Column('timestamptz', { default: () => 'now()' }) at: Date;
}

/** Proof that a reviewer is a veterinarian or an animal-production technician (D-17 P-12); the proof reference is never served. */
@Entity('expert_attestations')
export class ExpertAttestation {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') user_id: string;
  @Column('text') quality: 'veterinaire' | 'zootechnicien';
  @Column('text') country: string;
  @Column('text') scope: 'plateforme' | 'organisation';
  @Column('uuid', { nullable: true }) organisation_id: string | null;
  @Column('text') proof_ref: string;
  @Column('uuid') verified_by: string;
  @Column('timestamptz') verified_at: Date;
  @Column('date') expires_on: string;
  @Column('text', { default: 'active' }) status: AttestationStatus;
  @Column('text', { nullable: true }) revoked_reason: string | null;
  /** The expert agrees that the name and quality are shown to farms. */
  @Column('boolean', { default: false }) display_consent: boolean;
  @Column('boolean', { default: false }) revoked_fraud: boolean;
  @Column('timestamptz', { nullable: true }) revoked_at: Date | null;
  @Column('uuid', { nullable: true }) revoked_by: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at: Date;
}

/** Nightly aggregate per Structure (k >= 5 enforced by a CHECK: a row is masked and empty, or backed by at least 5 farms). */
@Entity('parcours_impact_snapshots')
export class ParcoursImpactSnapshot {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') organisation_id: string;
  @Column('text') period: string;
  @Column('text') speculation: string;
  @Column('text', { nullable: true }) parcours: string | null;
  @Column('text', { nullable: true }) observance_class: 'faible' | 'moyenne' | 'forte' | null;
  @Column('boolean') masked: boolean;
  /** Distinct owners behind the cell (k >= 5 by CHECK). */
  @Column('int', { nullable: true }) contributors: number | null;
  @Column('jsonb', { nullable: true }) indicators: unknown[] | null;
  @Column('int', { nullable: true }) on_time_bp: number | null;
  /** Distinct farms behind `on_time_bp` (F6): at least 5 whenever the rate is set. */
  @Column('int', { nullable: true }) on_time_contributors: number | null;
  @Column('timestamptz', { default: () => 'now()' }) computed_at: Date;
}

@Entity('parcours_execution_stats')
export class ParcoursExecutionStat {
  @PrimaryColumn('uuid') id: string;
  @Column('uuid') organisation_id: string;
  @Column('text') period: string;
  @Column('text') speculation: string;
  @Column('text', { nullable: true }) parcours: string | null;
  @Column('boolean') masked: boolean;
  /** Distinct owners behind the cell (k >= 5 by CHECK). */
  @Column('int', { nullable: true }) contributors: number | null;
  @Column('jsonb', { nullable: true }) stats: Record<string, unknown> | null;
  @Column('timestamptz', { default: () => 'now()' }) computed_at: Date;
}

/** A farm follows a journey for a subject (batch, dog or animal). The version is pinned (RG-PAR-03). */
@Entity('parcours_enrollments')
export class ParcoursEnrollment extends SyncedEntity {
  @Column('uuid') farm_id: string;
  @Column('text') subject_type: ParcoursSubjectType;
  @Column('uuid') subject_id: string;
  @Column('uuid') version_id: string;
  @Column('uuid', { nullable: true }) org_version_id: string | null;
  /** `global:<code>@<v>[+org:<code>@<v>]`. */
  @Column('text') stamp: string;
  @Column('date') start_date: string;
  @Column('int', { default: 0 }) start_day: number;
  @Column('text', { default: 'en_cours' }) status: EnrollmentStatus;
  @Column('date', { nullable: true }) closed_on: string | null;
  @Column('text', { nullable: true }) close_reason: string | null;
  @Column('uuid', { nullable: true }) parent_enrollment_id: string | null;
  @Column('jsonb', { nullable: true }) upgrade_offer: Record<string, unknown> | null;
  @Column('timestamptz', { nullable: true }) first_realisation_at: Date | null;
  @Column('uuid', { nullable: true }) switched_from_version_id: string | null;
  @Column('uuid', { nullable: true }) switched_from_org_version_id: string | null;
  @Column('timestamptz', { nullable: true }) switched_at: Date | null;
  /** Final value of each indicator, written at closure (code -> value). */
  @Column('jsonb', { nullable: true }) kpi_finals: Record<string, number | null> | null;
}

/** Append-only journal of the changes a farm makes to its plan (SEC-PARC-29): UPDATE, DELETE and TRUNCATE are refused by trigger. */
@Entity('parcours_adjustments')
export class ParcoursAdjustment extends SyncedEntity {
  @Column('uuid') farm_id: string;
  @Column('uuid') enrollment_id: string;
  @Column('text') type: string;
  @Column('jsonb', { default: () => "'{}'::jsonb" }) payload: Record<string, unknown>;
  @Column('timestamptz') at: Date;
  @Column({ type: 'timestamptz', insert: false, update: false, default: () => 'now()' }) received_at: Date;
  @Column('uuid') actor_id: string;
  @Column('text', { nullable: true }) device_id: string | null;
  @Column('text') outcome: AdjustmentOutcome;
  @Column('text', { nullable: true }) reason: string | null;
  @Column('text', { nullable: true }) version_hash: string | null;
}

/** One row per enrollment and business day; `entries` is `{entry id (UUID v4 of the client): entry}`; entries are immutable and merged by UNION of ids at synchronisation (B4, trigger). */
@Entity('parcours_task_logs')
export class ParcoursTaskLog extends SyncedEntity {
  @Column('uuid') farm_id: string;
  @Column('uuid') enrollment_id: string;
  @Column('date') log_date: string;
  @Column('jsonb', { default: () => "'{}'::jsonb" }) entries: Record<string, unknown>;
}

/** Declared usual situation of a farm before the journey (P-8). */
@Entity('farm_baselines')
export class FarmBaseline extends SyncedEntity {
  @Column('uuid') farm_id: string;
  @Column('text') speculation: string;
  @Column('text', { nullable: true }) production_type: string | null;
  @Column('jsonb', { default: () => "'{}'::jsonb" }) attributes: Record<string, unknown>;
  @Column('int', { default: 12 }) period_months: number;
  @Column('text') param_version: string;
}
