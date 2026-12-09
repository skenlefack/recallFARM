import { Column, CreateDateColumn, Entity, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/*
 * Server-only tables of the free sign-up, the trial, the e-mail journal and the purge (migration 1761500000027, DI-01, ADR-018).
 * Not synchronised: no sync fields. No foreign key to `users` (traces survive the erasure of the account).
 */

/** One trial given: HMAC-SHA256 fingerprints (pepper outside the repository), never a number or an address in clear. */
@Entity('trial_grants')
export class TrialGrant {
  @PrimaryGeneratedColumn('uuid') id: string;
  /** NULL while the number is not proven (S-16, migration 028); at least one fingerprint is set, never a sentinel. */
  @Column('text', { nullable: true }) phone_hmac: string | null;
  /** NULL while the address is not proven (migration 028). */
  @Column('text', { nullable: true }) email_hmac: string | null;
  /** Identifier of the pepper key that computed both fingerprints (rotation). */
  @Column('text') hash_key_id: string;
  @Column('uuid', { nullable: true }) user_id: string | null;
  @Column('text') trial_code: string;
  @Column('text') source: string;
  @Column('timestamptz', { default: () => 'now()' }) granted_at: Date;
  @CreateDateColumn({ type: 'timestamptz' }) created_at: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at: Date;
}

/** Sign-up request identified by the client UUID (idempotence key); purged at `expires_at` (24 h). */
@Entity('signup_requests')
export class SignupRequest {
  @PrimaryColumn('uuid') id: string;
  @Column('text') body_hash: string;
  @Column('text') phone: string;
  /** E.164 without its last 3 digits (anti-pumping limit per range of numbers). */
  @Column('text') phone_range: string;
  @Column('text') email: string;
  /** Normalised address (trimmed, lowercase, NFC, `+tag` removed). */
  @Column('text') email_norm: string;
  @Column('text', { nullable: true }) full_name: string | null;
  @Column('text', { default: 'fr' }) locale: string;
  @Column('text', { nullable: true }) country: string | null;
  @Column('jsonb', { default: () => "'{}'::jsonb" }) consents: Record<string, unknown>;
  @Column('text', { nullable: true }) ip_hash: string | null;
  @Column('text', { nullable: true }) ip_prefix_hash: string | null;
  @Column('text', { default: 'email' }) step: string;
  /**
   * Hash of the password chosen at sign-up (migration 028), kept for the life of the request (24 h). Never selected by default (like
   * `users.password_hash`): the sign-up service reads it with an explicit `addSelect('r.password_hash')` and never serialises it.
   */
  @Column('text', { nullable: true, select: false }) password_hash: string | null;
  @Column('text', { nullable: true }) email_code_hash: string | null;
  @Column('timestamptz', { nullable: true }) email_code_expires_at: Date | null;
  @Column('int', { default: 0 }) email_attempts: number;
  @Column('int', { default: 0 }) email_sends: number;
  @Column('timestamptz', { nullable: true }) email_verified_at: Date | null;
  @Column('text', { nullable: true }) sms_code_hash: string | null;
  @Column('timestamptz', { nullable: true }) sms_code_expires_at: Date | null;
  @Column('int', { default: 0 }) sms_attempts: number;
  @Column('int', { default: 0 }) sms_sends: number;
  @Column('timestamptz', { nullable: true }) sms_verified_at: Date | null;
  @Column('timestamptz', { nullable: true }) last_sent_at: Date | null;
  @Column('text', { nullable: true }) outcome: string | null;
  @Column('uuid', { nullable: true }) user_id: string | null;
  @Column('timestamptz', { nullable: true }) completed_at: Date | null;
  @Column('timestamptz') expires_at: Date;
  @CreateDateColumn({ type: 'timestamptz' }) created_at: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at: Date;
}

/** Journal of the e-mails sent (IN-01): the e-mail counterpart of `outbound_messages` (no phone number). */
@Entity('outbound_emails')
export class OutboundEmail {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid', { nullable: true }) recipient_user_id: string | null;
  @Column('uuid', { nullable: true }) organisation_id: string | null;
  @Column('uuid', { nullable: true }) signup_request_id: string | null;
  @Column('text') recipient_email: string;
  @Column('text') template_code: string;
  @Column('text', { default: 'fr' }) lang: string;
  @Column('text', { nullable: true }) subject: string | null;
  @Column('text', { nullable: true }) body: string | null;
  @Column('text', { default: 'en_file' }) status: string;
  @Column('text', { nullable: true }) provider: string | null;
  @Column('text', { nullable: true }) provider_ref: string | null;
  @Column('int', { default: 0 }) attempts: number;
  @Column('text', { nullable: true }) error_code: string | null;
  @Column('timestamptz', { default: () => 'now()' }) queued_at: Date;
  @Column('timestamptz', { nullable: true }) sent_at: Date | null;
  @Column('timestamptz', { nullable: true }) delivered_at: Date | null;
  @Column('timestamptz', { nullable: true }) bounced_at: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at: Date;
}

/** A pass of `accounts:purge-decouverte` (DI-02). Identifiers and reasons only. */
@Entity('account_purge_runs')
export class AccountPurgeRun {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('text', { default: 'dry_run' }) status: string;
  @Column('text') criteria_version: string;
  @Column('text', { nullable: true }) po_approval_ref: string | null;
  @Column('text', { nullable: true }) backup_label: string | null;
  @Column('timestamptz', { nullable: true }) backup_at: Date | null;
  @Column('jsonb', { default: () => "'{}'::jsonb" }) report: Record<string, unknown>;
  @Column('timestamptz', { nullable: true }) notice_sent_at: Date | null;
  @Column('timestamptz', { nullable: true }) executed_at: Date | null;
  @Column('timestamptz', { nullable: true }) finished_at: Date | null;
  @Column('uuid', { nullable: true }) created_by: string | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at: Date;
}

/** One account of a purge run: status a_traiter, efface, exclu or reporte, with the reason (no personal data). */
@Entity('account_purge_items')
export class AccountPurgeItem {
  @PrimaryGeneratedColumn('uuid') id: string;
  @Column('uuid') run_id: string;
  @Column('uuid') user_id: string;
  @Column('text', { default: 'a_traiter' }) status: string;
  @Column('text', { nullable: true }) reason: string | null;
  @Column('timestamptz', { nullable: true }) notice_sent_at: Date | null;
  /** Per-channel notice timestamps (migration 031, DI-04): a resumed pass sends only the eligible channels without one. */
  @Column('timestamptz', { nullable: true }) notice_sms_at: Date | null;
  @Column('timestamptz', { nullable: true }) notice_email_at: Date | null;
  @Column('timestamptz', { nullable: true }) notice_app_at: Date | null;
  @Column('timestamptz', { nullable: true }) processed_at: Date | null;
  @CreateDateColumn({ type: 'timestamptz' }) created_at: Date;
  @UpdateDateColumn({ type: 'timestamptz' }) updated_at: Date;
}
