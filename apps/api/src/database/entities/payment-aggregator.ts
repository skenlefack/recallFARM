import { Column, Entity } from 'typeorm';
import { SyncedEntity } from './base';

/** Aggregator states (contract AggregatorState). */
export const AGGREGATOR_STATES = ['brouillon', 'actif', 'suspendu', 'archive'] as const;
export type AggregatorState = (typeof AGGREGATOR_STATES)[number];

/** Version states (contract VersionState). The legal transitions are enforced by the database trigger `rf_payment_version_guard`. */
export const VERSION_STATES = ['brouillon', 'soumise', 'approuvee', 'active', 'retiree'] as const;
export type VersionState = (typeof VERSION_STATES)[number];

export type AggregatorMode = 'integration' | 'production';

export interface VersionReview {
  reviewer_id: string;
  decision: 'approuve' | 'renvoye';
  comment?: string;
  at: string;
}

/** An aggregator (ADR-017 D1). The mode belongs to the version, never to this sheet. */
@Entity('payment_aggregators')
export class PaymentAggregator extends SyncedEntity {
  @Column('text') code: string;
  @Column('text') label: string;
  @Column('text') source: 'modele' | 'fichier' | 'vide';
  @Column('text', { nullable: true }) template_code: string | null;
  @Column('text', { nullable: true }) template_version: string | null;
  @Column('text', { nullable: true }) file_connector: string | null;
  @Column('jsonb', { default: () => "'{}'::jsonb" }) params: Record<string, string>;
  @Column('text', { default: 'brouillon' }) state: AggregatorState;
  @Column('int', { nullable: true }) active_version: number | null;
  @Column('timestamptz', { nullable: true }) suspended_at: Date | null;
  @Column('uuid', { nullable: true }) suspended_by: string | null;
  @Column('text', { nullable: true }) suspended_reason: string | null;
  @Column('jsonb', { nullable: true }) balance: { amount_minor: number; currency: string; at: string } | null;
}

/** A version of the descriptor: immutable from submission (trigger). `integrity` = HMAC(descriptor + mode + params + secret generations). */
@Entity('payment_aggregator_versions')
export class PaymentAggregatorVersion extends SyncedEntity {
  @Column('uuid') aggregator_id: string;
  @Column('int') version: number;
  @Column('text', { default: 'brouillon' }) state: VersionState;
  @Column('jsonb') descriptor: Record<string, unknown>;
  @Column('text', { nullable: true }) mode: AggregatorMode | null;
  @Column('jsonb', { default: () => "'{}'::jsonb" }) params: Record<string, string>;
  @Column('jsonb', { default: () => "'{}'::jsonb" }) secret_generations: Record<string, number>;
  @Column('text', { nullable: true }) sha256: string | null;
  @Column('text', { nullable: true }) integrity: string | null;
  @Column('text', { nullable: true }) integrity_kid: string | null;
  @Column('uuid', { array: true, default: () => "'{}'" }) editors: string[];
  @Column('jsonb', { default: () => "'[]'::jsonb" }) reviews: VersionReview[];
  @Column('timestamptz', { nullable: true }) submitted_at: Date | null;
  @Column('uuid', { nullable: true }) approved_by: string | null;
  @Column('timestamptz', { nullable: true }) approved_at: Date | null;
  @Column('timestamptz', { nullable: true }) activated_at: Date | null;
  @Column('timestamptz', { nullable: true }) retired_at: Date | null;
}

/** Envelope-encrypted secret, one row per generation (ADR-017 D2). Never selected into a view. */
@Entity('payment_aggregator_secrets')
export class PaymentAggregatorSecret extends SyncedEntity {
  @Column('uuid') aggregator_id: string;
  @Column('text') name: string;
  @Column('int') generation: number;
  @Column('uuid', { nullable: true }) version_id: string | null;
  @Column('text', { default: 'magasin' }) source: 'magasin' | 'env';
  /** `rfsb1.<kid>.<iv DEK>.<DEK enveloppee>.<iv>.<chiffre>` (common/security/secret-box.ts, S-01). */
  @Column('text') envelope: string;
  @Column('text') kid: string;
  @Column('text', { nullable: true }) hint: string | null;
  @Column('uuid', { nullable: true }) set_by: string | null;
  @Column('timestamptz', { default: () => 'now()' }) set_at: Date;
}

@Entity('payment_routes')
export class PaymentRoute extends SyncedEntity {
  @Column('text', { nullable: true }) country: string | null;
  @Column('text') method: string;
  @Column('uuid') aggregator_id: string;
  @Column('int') priority: number;
  @Column('int', { default: 100 }) weight: number;
  @Column('boolean', { default: true }) enabled: boolean;
}

/** Single row: breaker bounds, initiation budget and the global halt. */
@Entity('payment_routing_settings')
export class PaymentRoutingSettings extends SyncedEntity {
  @Column('boolean', { default: true }) singleton: boolean;
  @Column('int', { default: 300 }) breaker_window_s: number;
  @Column('int', { default: 5 }) breaker_min_calls: number;
  @Column('int', { default: 50 }) breaker_failure_ratio_pct: number;
  @Column('int', { default: 120 }) breaker_open_s: number;
  @Column('int', { default: 25 }) initiate_budget_s: number;
  @Column('timestamptz', { nullable: true }) halted_at: Date | null;
  @Column('uuid', { nullable: true }) halted_by: string | null;
  @Column('text', { nullable: true }) halted_reason: string | null;
}

/**
 * Append-only report of an admin test (contract AggregatorTestView). `steps` carries, per step, the status, the outcome class, the
 * index of the matching rule and OUR error code: never the message nor the body of the aggregator (ADR-017 D2).
 */
@Entity('payment_aggregator_tests')
export class PaymentAggregatorTest extends SyncedEntity {
  /** Idempotency key of the request that ran the test (the `id` of the report); `id` itself is the server's. */
  @Column('uuid') request_id: string;
  @Column('uuid') aggregator_id: string;
  @Column('uuid') version_id: string;
  @Column('text') kind: 'connexion' | 'solde' | 'paiement_plafonne';
  @Column('boolean') passed: boolean;
  /** Fingerprint (`versionFingerprint`) of the content that was tested: `submit` requires a passed `connexion` on its own fingerprint. */
  @Column('text') sha256: string;
  @Column('uuid', { nullable: true }) payment_id: string | null;
  @Column('jsonb', { default: () => "'[]'::jsonb" }) steps: Array<Record<string, unknown>>;
  @Column('uuid') ran_by: string;
  @Column('timestamptz', { default: () => 'now()' }) ran_at: Date;
}

/** Single row: `generation` is incremented by every write that changes execution (ADR-017 D5). */
@Entity('payment_config_state')
export class PaymentConfigState extends SyncedEntity {
  @Column('boolean', { default: true }) singleton: boolean;
  @Column('bigint', { default: 0 }) generation: number;
}
