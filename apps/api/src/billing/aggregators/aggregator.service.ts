import { randomUUID } from 'crypto';
import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuthUser, hasPlatformRole } from '../../common/auth';
import { AppError, Errors } from '../../common/errors';
import { SecretBoxError } from '../../common/security/secret-box';
import { config } from '../../config';
import {
  AggregatorMode, PaymentAggregator, PaymentAggregatorSecret, PaymentAggregatorTest, PaymentAggregatorVersion, PaymentRoute,
} from '../../database/entities';
import { PaymentSecretVault } from './aggregator.vault';
import { PaymentRegistry } from './aggregator.registry';
import { AdminNotificationsService } from './admin-notifications.service';
import { PaymentBreaker } from './payment-breaker';
import {
  AGGREGATOR_WORKFLOW, runTransition, VERSION_WORKFLOW, workflowDefinitionErrors,
} from './aggregator.workflows';
import {
  DESCRIPTOR_VALIDATOR, DescriptorIssue, DescriptorValidatorPort, IntegrityPort, KeyringUnavailableError, PAYMENT_INTEGRITY, PAYMENT_TEMPLATES,
  secretRefs, TemplateSourcePort, ValidationContext, VersionContent, versionFingerprint, versionIntegrityPayload,
} from './aggregator.types';

/** Entity name of every line of the journal of an aggregator (`audit_log.entity`). */
export const AGGREGATOR_AUDIT_ENTITY = 'payment_aggregator';

/** Actions of the journal (contract AggregatorJournalEntryView). The diff never carries a secret value nor a descriptor. */
export type AggregatorAuditAction =
  | 'creation' | 'brouillon_modifie' | 'soumission' | 'approbation' | 'renvoi' | 'activation' | 'retrait' | 'suspension' | 'reprise' | 'test';

const MODES: readonly string[] = ['integration', 'production'];
/** A version in one of these states is "the open one" (one per aggregator, unique index `payment_aggregator_versions_open_uq`). */
const OPEN_VERSION_STATES = ['brouillon', 'soumise', 'approuvee'] as const;
/** TypeORM's deep-partial typing cannot express a jsonb document; the value is stored as JSON, unchanged. */
const json = (v: Record<string, unknown>): never => v as never;
const PARAM_NAME = /^[a-z0-9_]{1,40}$/;

export interface CreateAggregatorInput {
  id: string;
  code: string;
  label: string;
  source: 'modele' | 'fichier' | 'vide';
  template_code?: string;
  file_connector?: string;
  params?: Record<string, string>;
  mask_file_connector?: boolean;
}
export interface CreateVersionInput {
  id: string;
  based_on?: number;
  descriptor?: Record<string, unknown>;
  mode?: AggregatorMode;
  params?: Record<string, string>;
}
export interface UpdateVersionInput {
  descriptor: Record<string, unknown>;
  mode?: AggregatorMode;
  params?: Record<string, string>;
}

type Rule = { rule: string; message: string; details?: Record<string, unknown> };

/**
 * Lifecycle of the aggregators (ADR-017 D1, D5; EF-ABO-01, RG-PAR-04): creation, versions (brouillon, soumise, approuvee, active,
 * retiree), four eyes, mode carried by the version, integrity (HMAC, `integrity_kid`), suspension, journal.
 *
 * Every state change goes through the workflow engine (`aggregator.workflows.ts`); every write runs in ONE transaction together
 * with its `audit_log` line and, when it changes the execution, the increment of `payment_config_state.generation` (the other
 * instances reload on it, ADR-017 D5). The aggregator row is locked (`FOR UPDATE`) for the whole operation: two admins acting at
 * once are serialised. Secrets are never read here beyond their metadata (S-04 owns their routes).
 */
@Injectable()
export class AggregatorService {
  private readonly log = new Logger(AggregatorService.name);
  private readonly warnedKeyring = new Set<string>();

  constructor(
    private readonly ds: DataSource,
    @Inject(PAYMENT_INTEGRITY) private readonly integrity: IntegrityPort,
    @Inject(DESCRIPTOR_VALIDATOR) private readonly validator: DescriptorValidatorPort,
    @Inject(PAYMENT_TEMPLATES) private readonly templates: TemplateSourcePort,
    private readonly vault: PaymentSecretVault,
    @Optional() private readonly registry?: PaymentRegistry,
    @Optional() private readonly breaker?: PaymentBreaker,
    @Optional() private readonly notifications?: AdminNotificationsService,
  ) {
    const bad = workflowDefinitionErrors();
    if (bad.length) throw new Error(`machines a etats des agregateurs invalides : ${bad.join(', ')}`);
  }

  /* ------------------------------ rights ------------------------------ */

  /** Writes: one `platform_admin` (Q-PAY-06). */
  private admin(user: AuthUser): void {
    if (!hasPlatformRole(user)) throw Errors.forbidden();
  }
  /** Reads: `platform_admin` or `ops`. */
  private reader(user: AuthUser): void {
    if (!hasPlatformRole(user, 'ops')) throw Errors.forbidden();
  }

  /* ------------------------------ errors ------------------------------ */

  private refuse({ rule, message, details }: Rule): AppError {
    return Errors.business(rule, message, details);
  }
  private stateConflict(message: string, details: Record<string, unknown> = {}): AppError {
    return Errors.conflict(message, { rule: 'PAY-AGG-STATE', ...details });
  }
  private issues(issues: DescriptorIssue[]): AppError {
    const fields: Record<string, string> = {};
    for (const i of issues) fields[i.path || 'descriptor'] = i.message;
    return new AppError('BUSINESS_RULE', 'Descripteur invalide', { fields, details: { rule: issues[0].rule } });
  }

  /* ------------------------------ reads ------------------------------ */

  async list(user: AuthUser) {
    this.reader(user);
    await this.registry?.current();
    const rows = await this.ds.getRepository(PaymentAggregator).find({ where: {}, order: { code: 'ASC' } });
    const db = await Promise.all(rows.map((a) => this.summary(this.ds.manager, a)));
    return { data: [...db, ...(await this.fileRows())] };
  }

  /**
   * Payment connectors of the providers file that no database code masks, read-only (contract AggregatorSummaryView, source `fichier`): state
   * `actif`, no version, the methods `routing.payment` gives them, routed `*:method` and default only while the file is the routing in force.
   */
  private async fileRows() {
    const s = this.registry?.last();
    if (!s) return [];
    const fileInForce = !(await this.hasDatabaseRoute());
    const out = [];
    for (const c of [...s.current.values()].filter((x) => x.source === 'fichier').sort((x, y) => x.code.localeCompare(y.code))) {
      const methods = c.methods;
      out.push({
        code: c.code, label: c.code, source: 'fichier' as const, state: 'actif' as const, mode: null, active_version: null, pending_version: null, methods,
        routed_for: fileInForce ? methods.map((m) => `*:${m}`).sort() : [], is_default: fileInForce && methods.length > 0, health: await this.healthOf(c.code), unavailable: null,
      });
    }
    return out;
  }

  private async hasDatabaseRoute(): Promise<boolean> {
    const [r]: Array<{ n: number }> = await this.ds.query(`SELECT count(*)::int AS n FROM payment_routes WHERE deleted_at IS NULL AND enabled`);
    return r.n > 0;
  }

  async get(user: AuthUser, code: string) {
    this.reader(user);
    await this.registry?.current();
    const a = await this.byCode(this.ds.manager, code);
    return this.fullView(this.ds.manager, a);
  }

  async versions(user: AuthUser, code: string) {
    this.reader(user);
    const a = await this.byCode(this.ds.manager, code);
    const rows = await this.ds.getRepository(PaymentAggregatorVersion).find({ where: { aggregator_id: a.id }, order: { version: 'DESC' } });
    return { data: await Promise.all(rows.map((v) => this.versionSummary(this.ds.manager, a, v))) };
  }

  async version(user: AuthUser, code: string, n: number) {
    this.reader(user);
    const m = this.ds.manager;
    const a = await this.byCode(m, code);
    return this.versionView(m, a, await this.versionOf(m, a, n));
  }

  async journal(user: AuthUser, code: string, limit: number, offset: number) {
    this.reader(user);
    const a = await this.byCode(this.ds.manager, code);
    const rows: Array<{ at: Date; action: string; actor_id: string | null; actor_role: string | null; diff: Record<string, unknown> | null }> = await this.ds.query(
      `SELECT at, action, actor_id, actor_role, diff FROM audit_log WHERE entity = $1 AND entity_id = $2 ORDER BY at DESC, id DESC LIMIT $3 OFFSET $4`,
      [AGGREGATOR_AUDIT_ENTITY, a.id, limit + 1, offset],
    );
    const page = rows.slice(0, limit).map((r) => ({
      at: r.at.toISOString(),
      action: r.action,
      actor_id: r.actor_id,
      actor_role: r.actor_role,
      version: typeof r.diff?.version === 'number' ? r.diff.version : null,
      reason: typeof r.diff?.reason === 'string' ? r.diff.reason : null,
      diff: r.diff,
    }));
    return { data: page, hasMore: rows.length > limit };
  }

  /* ------------------------------ aggregator ------------------------------ */

  /** Creates the aggregator and its draft version 1. Idempotent by `id` (the same call again answers the stored aggregator). */
  async create(user: AuthUser, input: CreateAggregatorInput): Promise<{ created: boolean; view: Awaited<ReturnType<AggregatorService['fullView']>> }> {
    this.admin(user);
    const params = this.cleanParams(input.params);
    const label = input.label.trim();
    try {
      return await this.createOnce(user, input, params, label);
    } catch (e) {
      // Two requests with the same id at once: the loser answers like a replay (idempotent POST).
      if ((e as { code?: string }).code === '23505' && (e as { constraint?: string }).constraint === 'payment_aggregators_pkey') {
        return this.tx(async (m) => {
          const same = await m.findOneOrFail(PaymentAggregator, { where: { id: input.id } });
          if (same.code !== input.code) throw Errors.conflict('Identifiant deja utilise par un autre agregateur', { rule: 'PAY-AGG-ID' });
          return { created: false, view: await this.fullView(m, same) };
        });
      }
      throw e;
    }
  }

  private async createOnce(user: AuthUser, input: CreateAggregatorInput, params: Record<string, string>, label: string) {
    return this.tx(async (m) => {
      const same = await m.findOne(PaymentAggregator, { where: { id: input.id } });
      if (same) {
        if (same.code !== input.code) throw Errors.conflict('Identifiant deja utilise par un autre agregateur', { rule: 'PAY-AGG-ID' });
        return { created: false, view: await this.fullView(m, same) };
      }
      if (await m.findOne(PaymentAggregator, { where: { code: input.code }, withDeleted: true })) {
        throw Errors.conflict('Ce code est deja utilise', { rule: 'PAY-AGG-CODE', reason: 'base' });
      }
      // A code a file connector carries: created in the database it MASKS that connector from the creation (even as a draft), so it is explicit.
      const masks = this.registry?.fileConnectorCodes().includes(input.code) ?? false;
      if (masks && input.mask_file_connector !== true) {
        throw Errors.conflict('Un connecteur du fichier porte deja ce code', { rule: 'PAY-AGG-CODE', reason: 'fichier' });
      }
      let descriptor: Record<string, unknown> = {};
      let templateVersion: string | null = null;
      let templateCode: string | null = null;
      if (input.source === 'modele') {
        const t = input.template_code ? this.templates.template(input.template_code) : null;
        if (!t) throw Errors.validation({ template_code: 'modele inconnu' });
        const unknown = Object.keys(params).filter((k) => !t.paramNames.includes(k));
        if (unknown.length) throw Errors.validation({ params: `parametres inconnus du modele : ${unknown.join(', ')}` });
        descriptor = t.descriptor;
        templateCode = t.code;
        templateVersion = t.version;
      } else if (input.source === 'fichier') {
        // Import of a connector of the providers file: the registry binding is task B-02 (registre fichier + base).
        throw this.refuse({ rule: 'PAY-AGG-INVALID', message: 'Import d’un connecteur du fichier : pas encore disponible' });
      }
      await m.insert(PaymentAggregator, {
        id: input.id, code: input.code, label, source: input.source, template_code: templateCode, template_version: templateVersion,
        file_connector: null, params, state: 'brouillon', created_by: user.id, updated_by: user.id,
      });
      const a = await m.findOneOrFail(PaymentAggregator, { where: { id: input.id } });
      await m.insert(PaymentAggregatorVersion, this.newVersionRow(a.id, 1, user, descriptor, null, params));
      await this.audit(m, a, user, 'creation', { version: 1, source: input.source, template: templateCode, masks_file_connector: masks });
      // The file connector stops being served at once: the other instances reload on the generation.
      if (masks) await this.bump(m);
      return { created: true, view: await this.fullView(m, a) };
    });
  }

  /** The label has no effect on execution: no generation increment. */
  async rename(user: AuthUser, code: string, label: string) {
    this.admin(user);
    return this.tx(async (m) => {
      const a = await this.lock(m, code);
      await m.update(PaymentAggregator, { id: a.id }, { label: label.trim(), updated_by: user.id });
      await this.audit(m, a, user, 'brouillon_modifie', { field: 'label' });
      return this.fullView(m, await this.byCode(m, code));
    });
  }

  /** Emergency stop: no NEW payment through this aggregator; callbacks, statuses and refunds go on (ADR-017 D4). Idempotent. */
  async suspend(user: AuthUser, code: string, reason: string) {
    this.admin(user);
    const out = await this.tx(async (m) => {
      const a = await this.lock(m, code);
      // Already suspended: a no-op, nobody notified and nothing counted (m-3).
      if (a.state === 'suspendu') return { view: await this.fullView(m, a), changed: false };
      const t = runTransition(AGGREGATOR_WORKFLOW, a.state, 'suspend', {});
      if (!t.ok) throw this.stateConflict('Seul un agregateur actif se suspend', { state: a.state });
      await m.update(PaymentAggregator, { id: a.id }, { state: 'suspendu', suspended_at: new Date(), suspended_by: user.id, suspended_reason: reason.trim(), updated_by: user.id });
      await this.bump(m);
      await this.audit(m, a, user, 'suspension', { version: a.active_version, reason: reason.trim() });
      await this.notifications?.notify(m, user, { action: 'suspension', entity: 'payment_aggregator', entityId: a.id, aggregatorCode: a.code, version: a.active_version, reason: reason.trim() });
      return { view: await this.fullView(m, await this.byCode(m, code)), changed: true };
    });
    if (out.changed) this.notifications?.changed('suspension');
    return out.view;
  }

  /** Back on the active version, already approved: no new approval (contract). */
  async resume(user: AuthUser, code: string, reason: string) {
    this.admin(user);
    return this.tx(async (m) => {
      const a = await this.lock(m, code);
      const t = runTransition(AGGREGATOR_WORKFLOW, a.state, 'resume', { has_active_version: a.active_version !== null });
      if (!t.ok) throw this.stateConflict('Aucune version active a reprendre', { state: a.state });
      await m.update(PaymentAggregator, { id: a.id }, { state: 'actif', suspended_at: null, suspended_by: null, suspended_reason: null, updated_by: user.id });
      await this.bump(m);
      // Back in service with a clean slate: the counters that opened the breaker must not shut it again at the first failure.
      await this.breaker?.reset(a.code);
      await this.audit(m, a, user, 'reprise', { version: a.active_version, reason: reason.trim() });
      await this.notifications?.notify(m, user, { action: 'reprise', entity: 'payment_aggregator', entityId: a.id, aggregatorCode: a.code, version: a.active_version, reason: reason.trim() });
      return this.fullView(m, await this.byCode(m, code));
    }).then((v) => (this.notifications?.changed('reprise'), v));
  }

  /* ------------------------------ versions ------------------------------ */

  /** New draft: copy of `based_on` (default: the active version) or the descriptor given. One open version per aggregator. Idempotent by `id`. */
  async createVersion(user: AuthUser, code: string, input: CreateVersionInput) {
    this.admin(user);
    return this.tx(async (m) => {
      const a = await this.lock(m, code);
      const same = await m.findOne(PaymentAggregatorVersion, { where: { id: input.id } });
      if (same) {
        if (same.aggregator_id !== a.id) throw Errors.conflict('Identifiant deja utilise', { rule: 'PAY-AGG-ID' });
        return this.versionView(m, a, same);
      }
      const open = await m.findOne(PaymentAggregatorVersion, { where: { aggregator_id: a.id, state: In(OPEN_VERSION_STATES) } });
      if (open) throw Errors.conflict('Une version est deja ouverte pour cet agregateur', { rule: 'PAY-AGG-DRAFT-OPEN', version: open.version, state: open.state });
      let base: PaymentAggregatorVersion | null = null;
      if (input.based_on !== undefined) base = await this.versionOf(m, a, input.based_on);
      else if (a.active_version !== null) base = await m.findOne(PaymentAggregatorVersion, { where: { aggregator_id: a.id, version: a.active_version } });
      const descriptor = input.descriptor ?? base?.descriptor;
      if (!descriptor) throw this.refuse({ rule: 'PAY-AGG-INVALID', message: 'Descripteur requis (aucune version a copier)' });
      const mode = input.mode ?? base?.mode ?? null;
      const params = input.params === undefined ? { ...(base?.params ?? a.params) } : this.cleanParams(input.params);
      this.checkMode(mode);
      await this.checkDescriptor(m, a, descriptor, mode, params);
      const next = ((await m.maximum(PaymentAggregatorVersion, 'version', { aggregator_id: a.id })) ?? 0) + 1;
      await m.insert(PaymentAggregatorVersion, this.newVersionRow(a.id, next, user, descriptor, mode, params, input.id));
      await this.audit(m, a, user, 'brouillon_modifie', { version: next, based_on: base?.version ?? null });
      return this.versionView(m, a, await m.findOneOrFail(PaymentAggregatorVersion, { where: { id: input.id } }));
    });
  }

  /** Edits a draft. Refused once submitted (the trigger refuses it as well). The editor joins `editors` (four eyes). */
  async updateVersion(user: AuthUser, code: string, n: number, input: UpdateVersionInput) {
    this.admin(user);
    return this.tx(async (m) => {
      const a = await this.lock(m, code);
      const v = await this.versionOf(m, a, n);
      if (v.state !== 'brouillon') throw this.stateConflict('Seul un brouillon se modifie', { state: v.state, version: v.version });
      const mode = input.mode ?? v.mode;
      const params = input.params === undefined ? v.params : this.cleanParams(input.params);
      this.checkMode(mode);
      await this.checkDescriptor(m, a, input.descriptor, mode, params);
      const editors = v.editors.includes(user.id) ? v.editors : [...v.editors, user.id];
      // Whatever a previous submission left (fingerprint, integrity, frozen generations) no longer matches the new content.
      await m.update(PaymentAggregatorVersion, { id: v.id }, {
        descriptor: json(input.descriptor), mode, params, editors, sha256: null, integrity: null, integrity_kid: null, secret_generations: {}, updated_by: user.id,
      });
      await this.audit(m, a, user, 'brouillon_modifie', { version: v.version });
      return this.versionView(m, a, await this.versionOf(m, a, n));
    });
  }

  /**
   * brouillon -> soumise: complete validation, mode chosen, every referenced secret defined, test `connexion` passed ON THIS
   * FINGERPRINT; then the content is frozen with its fingerprint and its HMAC (kid recorded).
   */
  async submit(user: AuthUser, code: string, n: number) {
    this.admin(user);
    return this.tx(async (m) => {
      const a = await this.lock(m, code);
      const v = await this.versionOf(m, a, n);
      this.move(VERSION_WORKFLOW, v, 'submit', {});
      this.requireCompleteValidator();
      if (v.mode === null) throw this.refuse({ rule: 'PAY-AGG-INVALID', message: 'Mode requis (integration ou production)', details: { field: 'mode' } });
      await this.checkDescriptor(m, a, v.descriptor, v.mode, v.params);
      const generations = await this.currentGenerations(m, a.id, v);
      const missing = secretRefs(v.descriptor).filter((s) => generations[s] === undefined);
      if (missing.length) throw this.refuse({ rule: 'PAY-AGG-SECRET-MISSING', message: `Secrets a definir : ${missing.join(', ')}`, details: { missing } });
      const content: VersionContent = { descriptor: v.descriptor, mode: v.mode, params: v.params, secret_generations: generations };
      const sha256 = versionFingerprint(content);
      const passed = await m.findOne(PaymentAggregatorTest, { where: { aggregator_id: a.id, version_id: v.id, kind: 'connexion', passed: true, sha256 } });
      if (!passed) throw this.refuse({ rule: 'PAY-AGG-TEST-REQUIRED', message: 'Test « connexion » reussi requis sur le contenu actuel', details: { sha256 } });
      const signed = this.sign(versionIntegrityPayload(a.id, v.version, content));
      // The submitter answers for the content too: he can no more approve it (four eyes).
      const editors = v.editors.includes(user.id) ? v.editors : [...v.editors, user.id];
      await m.update(PaymentAggregatorVersion, { id: v.id }, {
        editors, state: 'soumise', secret_generations: generations, sha256, integrity: signed.integrity, integrity_kid: signed.integrity_kid, submitted_at: new Date(), updated_by: user.id,
      });
      await this.audit(m, a, user, 'soumission', { version: v.version, sha256, kid: signed.integrity_kid, mode: v.mode });
      return this.versionView(m, a, await this.versionOf(m, a, n));
    });
  }

  /** soumise -> approuvee (or retiree -> approuvee: rollback), by someone who neither wrote the version nor set one of its secrets. */
  async approve(user: AuthUser, code: string, n: number, comment?: string) {
    this.admin(user);
    return this.tx(async (m) => {
      const a = await this.lock(m, code);
      const v = await this.versionOf(m, a, n);
      const transition = v.state === 'retiree' ? 'reapprove' : 'approve';
      // A rollback needs a NEW approval: not the one who approved this version before (the trigger says the same).
      const independent = !(await this.authors(m, a, v)).has(user.id) && !(transition === 'reapprove' && v.approved_by === user.id);
      this.move(VERSION_WORKFLOW, v, transition, { independent }, { guard: { rule: 'PAY-AGG-4YEUX', message: 'Quatre yeux : l’approbation doit venir d’une autre personne que celles qui ont ecrit la version ou defini ses secrets' } });
      const reviews = [...v.reviews, { reviewer_id: user.id, decision: 'approuve' as const, ...(comment ? { comment } : {}), at: new Date().toISOString() }];
      await this.stillOpenElsewhere(m, a, v);
      await m.update(PaymentAggregatorVersion, { id: v.id }, { state: 'approuvee', approved_by: user.id, approved_at: new Date(), reviews, updated_by: user.id });
      await this.audit(m, a, user, 'approbation', { version: v.version, from: v.state, ...(comment ? { reason: comment } : {}) });
      return this.versionView(m, a, await this.versionOf(m, a, n));
    });
  }

  /** soumise -> brouillon with a comment; the author edits again. */
  async reject(user: AuthUser, code: string, n: number, comment: string) {
    this.admin(user);
    return this.tx(async (m) => {
      const a = await this.lock(m, code);
      const v = await this.versionOf(m, a, n);
      this.move(VERSION_WORKFLOW, v, 'reject', {});
      const reviews = [...v.reviews, { reviewer_id: user.id, decision: 'renvoye' as const, comment, at: new Date().toISOString() }];
      await m.update(PaymentAggregatorVersion, { id: v.id }, { state: 'brouillon', reviews, approved_by: null, approved_at: null, updated_by: user.id });
      await this.audit(m, a, user, 'renvoi', { version: v.version, reason: comment });
      return this.versionView(m, a, await this.versionOf(m, a, n));
    });
  }

  /**
   * approuvee -> active; the previous active version -> retiree; `payment_config_state.generation` + 1 in the same transaction.
   * The integrity is verified again and every frozen secret generation must exist (PAY-AGG-KEYRING, PAY-AGG-SECRET-MISSING).
   */
  async activate(user: AuthUser, code: string, n: number, reason: string) {
    this.admin(user);
    return this.tx(async (m) => {
      const a = await this.lock(m, code);
      const v = await this.versionOf(m, a, n);
      this.move(VERSION_WORKFLOW, v, 'activate', {});
      this.requireCompleteValidator();
      // R6 (Q-PAY-19): a version in force never falls back on the environment. Re-checked here, with the secrets stored by now.
      await this.checkDescriptor(m, a, v.descriptor, v.mode, v.params, { forbidEnv: true });
      const verdict = this.integrityVerdict(a, v);
      if (verdict === 'keyring') throw this.refuse({ rule: 'PAY-AGG-KEYRING', message: 'Cle maitresse absente ou inutilisable : activation refusee' });
      if (verdict === 'integrity') throw this.refuse({ rule: 'PAY-AGG-INTEGRITY', message: 'Empreinte d’integrite invalide (version alteree) : activation refusee' });
      const rows = await m.find(PaymentAggregatorSecret, { where: { aggregator_id: a.id }, select: { name: true, generation: true } });
      const missing = Object.entries(v.secret_generations).filter(([name, g]) => !rows.some((r) => r.name === name && r.generation === g)).map(([name]) => name);
      if (missing.length) throw this.refuse({ rule: 'PAY-AGG-SECRET-MISSING', message: `Secrets manquants : ${missing.join(', ')}`, details: { missing } });

      if (a.active_version !== null) {
        const old = await m.findOneOrFail(PaymentAggregatorVersion, { where: { aggregator_id: a.id, version: a.active_version } });
        this.move(VERSION_WORKFLOW, old, 'retire', {});
        await m.update(PaymentAggregatorVersion, { id: old.id }, { state: 'retiree', retired_at: new Date(), updated_by: user.id });
        await this.audit(m, a, user, 'retrait', { version: old.version, replaced_by: v.version });
      }
      await m.update(PaymentAggregatorVersion, { id: v.id }, { state: 'active', activated_at: new Date(), retired_at: null, updated_by: user.id });
      const first = runTransition(AGGREGATOR_WORKFLOW, a.state, 'first_activation', {});
      await m.update(PaymentAggregator, { id: a.id }, { active_version: v.version, updated_by: user.id, ...(first.ok ? { state: 'actif' as const } : {}) });
      await this.bump(m);
      await this.audit(m, a, user, 'activation', { version: v.version, reason: reason.trim(), mode: v.mode, sha256: v.sha256, kid: v.integrity_kid });
      await this.notifications?.notify(m, user, { action: 'activation', entity: 'payment_aggregator', entityId: a.id, aggregatorCode: a.code, version: v.version, reason: reason.trim() });
      return this.versionView(m, await this.byCode(m, code), await this.versionOf(m, a, n));
    }).then((view) => (this.notifications?.changed('activation'), view));
  }

  /* ------------------------------ internals ------------------------------ */

  private async tx<T>(fn: (m: EntityManager) => Promise<T>): Promise<T> {
    try {
      const out = await this.ds.transaction(fn);
      // This instance sees its own change at once (the others within 2 s, by the generation).
      this.registry?.invalidate();
      return out;
    } catch (e) {
      // The unique index "one open version per aggregator" is the last word under a race.
      const err = e as { code?: string; constraint?: string };
      if (err.code === '23505' && err.constraint === 'payment_aggregator_versions_open_uq') {
        throw Errors.conflict('Une version est deja ouverte pour cet agregateur', { rule: 'PAY-AGG-DRAFT-OPEN' });
      }
      if (err.code === '23505' && err.constraint === 'payment_aggregators_code_key') throw Errors.conflict('Ce code est deja utilise', { rule: 'PAY-AGG-CODE', reason: 'base' });
      throw e;
    }
  }

  /** The aggregator by code, locked until the end of the transaction. */
  private async lock(m: EntityManager, code: string): Promise<PaymentAggregator> {
    const rows: Array<{ id: string }> = await m.query(`SELECT id FROM payment_aggregators WHERE code = $1 AND deleted_at IS NULL FOR UPDATE`, [code]);
    if (!rows[0]) throw Errors.notFound('Agregateur');
    return m.findOneOrFail(PaymentAggregator, { where: { id: rows[0].id } });
  }

  private async byCode(m: EntityManager, code: string): Promise<PaymentAggregator> {
    const a = await m.findOne(PaymentAggregator, { where: { code } });
    if (!a) throw Errors.notFound('Agregateur');
    return a;
  }

  private async versionOf(m: EntityManager, a: PaymentAggregator, n: number): Promise<PaymentAggregatorVersion> {
    const v = await m.findOne(PaymentAggregatorVersion, { where: { aggregator_id: a.id, version: n } });
    if (!v) throw Errors.notFound('Version');
    return v;
  }

  private newVersionRow(aggregatorId: string, version: number, user: AuthUser, descriptor: Record<string, unknown>, mode: string | null, params: Record<string, string>, id?: string) {
    return {
      id: id ?? randomUUID(), aggregator_id: aggregatorId, version, state: 'brouillon' as const, descriptor: json(descriptor), mode: mode as AggregatorMode | null, params,
      secret_generations: {}, editors: [user.id], reviews: [], created_by: user.id, updated_by: user.id,
    };
  }

  /** Runs a transition of the engine and turns a refusal into the documented answer (409 PAY-AGG-STATE, or the guard's rule). */
  private move(def: unknown, v: { state: string; version: number }, transition: string, subject: Record<string, unknown>, onGuard?: { guard: Rule }): void {
    const r = runTransition(def, v.state, transition, subject);
    if (r.ok) return;
    if (r.error === 'guard' && onGuard) throw this.refuse(onGuard.guard);
    if (r.error === 'internal') throw new Error(`machine a etats invalide (${transition})`);
    throw this.stateConflict(`Transition « ${transition} » impossible depuis l’etat « ${v.state} »`, { state: v.state, version: v.version, transition });
  }

  /** Who wrote the version: creator, editors, and whoever set a secret generation it freezes (or, before submission, would freeze). */
  private async authors(m: EntityManager, a: PaymentAggregator, v: PaymentAggregatorVersion): Promise<Set<string>> {
    const out = new Set<string>([...v.editors]);
    if (v.created_by) out.add(v.created_by);
    const rows = await m.find(PaymentAggregatorSecret, { where: { aggregator_id: a.id }, select: { name: true, generation: true, set_by: true, version_id: true } });
    for (const r of rows) {
      const frozen = v.secret_generations[r.name] === r.generation;
      if ((frozen || r.version_id === v.id) && r.set_by) out.add(r.set_by);
    }
    return out;
  }

  /**
   * Generation of each secret the descriptor refers to, as the version would freeze it now: the newest generation attached to
   * this draft, else the newest of those already in force (not attached to another version still pending).
   */
  private async currentGenerations(m: EntityManager, aggregatorId: string, v: PaymentAggregatorVersion): Promise<Record<string, number>> {
    const versions = await m.find(PaymentAggregatorVersion, { where: { aggregator_id: aggregatorId }, select: { id: true, state: true } });
    const inForce = new Set(versions.filter((x) => x.state === 'active' || x.state === 'retiree').map((x) => x.id));
    const rows = await m.find(PaymentAggregatorSecret, { where: { aggregator_id: aggregatorId }, select: { name: true, generation: true, version_id: true } });
    const out: Record<string, number> = {};
    for (const name of secretRefs(v.descriptor)) {
      const gens = rows.filter((r) => r.name === name && (r.version_id === null || r.version_id === v.id || inForce.has(r.version_id))).map((r) => r.generation);
      if (gens.length) out[name] = Math.max(...gens);
    }
    return out;
  }

  /** `retiree -> approuvee` must not collide with another open version (the unique index would refuse it with a 500). */
  private async stillOpenElsewhere(m: EntityManager, a: PaymentAggregator, v: PaymentAggregatorVersion): Promise<void> {
    if (v.state !== 'retiree') return;
    const open: Array<{ version: number }> = await m.query(
      `SELECT version FROM payment_aggregator_versions WHERE aggregator_id = $1 AND id <> $2 AND state IN ('brouillon', 'soumise', 'approuvee') AND deleted_at IS NULL`,
      [a.id, v.id],
    );
    if (open[0]) throw Errors.conflict('Une version est deja ouverte pour cet agregateur', { rule: 'PAY-AGG-DRAFT-OPEN', version: open[0].version });
  }

  private sign(payload: unknown): { integrity: string; integrity_kid: string } {
    try {
      return this.integrity.sign(payload);
    } catch (e) {
      if (e instanceof KeyringUnavailableError || (e as { rule?: string }).rule === 'PAY-AGG-KEYRING') throw this.refuse({ rule: 'PAY-AGG-KEYRING', message: 'Cle maitresse absente : soumission impossible' });
      throw e;
    }
  }

  /** `keyring`: the key cannot be used (absent, not loaded); `integrity`: the key works and the HMAC does not match (altered row). */
  private integrityVerdict(a: PaymentAggregator, v: PaymentAggregatorVersion): 'ok' | 'keyring' | 'integrity' {
    if (!v.integrity || !v.integrity_kid) return 'integrity';
    const content: VersionContent = { descriptor: v.descriptor, mode: v.mode, params: v.params, secret_generations: v.secret_generations };
    try {
      return this.integrity.verify(versionIntegrityPayload(a.id, v.version, content), v.integrity, v.integrity_kid) ? 'ok' : 'integrity';
    } catch (e) {
      // The key is there and the content cannot be signed (a payload the signer refuses): an altered row, not a missing key.
      if (e instanceof SecretBoxError && (e.code === 'PAYLOAD_INVALID' || e.code === 'REF_INVALID')) return 'integrity';
      // Key not usable (no keyring bound yet, key not loaded): a state, not an incident per read. One warning per version and process.
      const key = `${a.id}:${v.version}`;
      if (!this.warnedKeyring.has(key)) {
        this.warnedKeyring.add(key);
        this.log.warn(`cle d'integrite inutilisable (${a.code} v${v.version}) : ${(e as Error).message}`);
      }
      return 'keyring';
    }
  }

  private integrityOk(a: PaymentAggregator, v: PaymentAggregatorVersion): boolean {
    return this.integrityVerdict(a, v) === 'ok';
  }

  /** Fail-closed lock (revue S-04, M1): no submission nor activation while the bound validator is not the complete one (I-06). */
  private requireCompleteValidator(): void {
    if (this.validator.isComplete !== true) {
      throw this.refuse({ rule: 'PAY-AGG-VALIDATOR-INCOMPLETE', message: 'Validation complete des descripteurs non branchee : soumission et activation refusees' });
    }
  }

  private checkMode(mode: string | null): void {
    if (mode !== null && !MODES.includes(mode)) throw Errors.validation({ mode: 'integration ou production' });
  }

  /**
   * Context the validator needs (R3, R6, R9): the template of the aggregator, the names of the secrets already stored and, when a keyring
   * is loaded, their values (for R3 only; they never leave this call).
   */
  private async validationContext(m: EntityManager, a: PaymentAggregator, mode: string | null, params: Record<string, string>, forbidEnv = false): Promise<ValidationContext> {
    const t = a.template_code ? this.templates.template(a.template_code) : null;
    const rows = await m.find(PaymentAggregatorSecret, { where: { aggregator_id: a.id } });
    return {
      mode,
      params,
      ...(t ? { template: { fields: t.fields, secret_paths: t.secret_paths } } : {}),
      importedSecrets: [...new Set(rows.map((r) => r.name))],
      secretValues: this.vault.newestValues(a.id, rows),
      ...(forbidEnv ? { forbidEnv } : {}),
    };
  }

  private async checkDescriptor(m: EntityManager, a: PaymentAggregator, descriptor: unknown, mode: string | null, params: Record<string, string>, opts: { forbidEnv?: boolean } = {}): Promise<void> {
    if (descriptor === null || typeof descriptor !== 'object' || Array.isArray(descriptor)) {
      throw this.refuse({ rule: 'PAY-AGG-INVALID', message: 'Le descripteur doit etre un objet' });
    }
    const issues = this.validator.validate(descriptor, await this.validationContext(m, a, mode, params, opts.forbidEnv));
    if (issues.length) throw this.issues(issues);
  }

  private cleanParams(params: Record<string, string> | undefined): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, val] of Object.entries(params ?? {})) {
      if (!PARAM_NAME.test(k)) throw Errors.validation({ params: `nom de parametre invalide : ${k}` });
      if (typeof val !== 'string' || val.length > 500) throw Errors.validation({ params: `valeur invalide pour ${k} (texte de 500 caracteres au plus)` });
      out[k] = val;
    }
    return out;
  }

  /** `generation` + 1: every write that changes what the execution loads (ADR-017 D5). */
  private async bump(m: EntityManager): Promise<void> {
    await m.query(`UPDATE payment_config_state SET generation = generation + 1`);
  }

  private async audit(m: EntityManager, a: PaymentAggregator, user: AuthUser, action: AggregatorAuditAction, diff: Record<string, unknown>): Promise<void> {
    await m.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, diff) VALUES ($1, $2, $3, $4, $5, $6)`, [
      AGGREGATOR_AUDIT_ENTITY, a.id, action, user.id, user.platform_roles.join(',') || 'utilisateur', JSON.stringify({ code: a.code, ...diff }),
    ]);
  }

  /* ------------------------------ views ------------------------------ */

  /**
   * What an admin test (I-07) runs against: the aggregator, the version, the fingerprint a `connexion` test must record for it and the secret
   * generations it uses (a draft: the ones it would freeze now; any other state: the frozen ones). 404 for an unknown code or version.
   */
  async testTarget(code: string, n: number): Promise<{ aggregator: PaymentAggregator; version: PaymentAggregatorVersion; sha256: string; generations: Record<string, number> }> {
    const m = this.ds.manager;
    const aggregator = await this.byCode(m, code);
    const version = await this.versionOf(m, aggregator, n);
    const generations = version.state === 'brouillon' ? await this.currentGenerations(m, aggregator.id, version) : version.secret_generations;
    return { aggregator, version, sha256: await this.fingerprintOf(m, aggregator, version), generations };
  }

  /** Frozen fingerprint once submitted; for a draft, the fingerprint of its content NOW (the one a `connexion` test must record). */
  private async fingerprintOf(m: EntityManager, a: PaymentAggregator, v: PaymentAggregatorVersion): Promise<string> {
    if (v.state !== 'brouillon' && v.sha256) return v.sha256;
    return versionFingerprint({ descriptor: v.descriptor, mode: v.mode, params: v.params, secret_generations: await this.currentGenerations(m, a.id, v) });
  }

  private async versionSummary(m: EntityManager, a: PaymentAggregator, v: PaymentAggregatorVersion) {
    return {
      version: v.version,
      state: v.state,
      sha256: await this.fingerprintOf(m, a, v),
      ...(v.mode ? { mode: v.mode } : {}),
      created_at: v.created_at.toISOString(),
      created_by: v.created_by,
      approved_by: v.approved_by,
      activated_at: v.activated_at?.toISOString() ?? null,
      retired_at: v.retired_at?.toISOString() ?? null,
      ...(v.integrity_kid ? { integrity_kid: v.integrity_kid } : {}),
      integrity_ok: v.state === 'brouillon' ? false : this.integrityOk(a, v),
    };
  }

  private async versionView(m: EntityManager, a: PaymentAggregator, v: PaymentAggregatorVersion) {
    const tests = await m.find(PaymentAggregatorTest, { where: { aggregator_id: a.id, version_id: v.id }, order: { ran_at: 'DESC' }, take: 20 });
    const active = a.active_version !== null && a.active_version !== v.version ? await m.findOne(PaymentAggregatorVersion, { where: { aggregator_id: a.id, version: a.active_version } }) : null;
    const issues = v.state === 'brouillon' ? this.validator.validate(v.descriptor, await this.validationContext(m, a, v.mode, v.params)) : [];
    return {
      ...(await this.versionSummary(m, a, v)),
      descriptor: v.descriptor,
      params: v.params,
      secret_generations: v.secret_generations,
      editors: v.editors,
      reviews: v.reviews,
      tests: tests.map((t) => ({
        id: t.request_id, kind: t.kind, version: v.version, sha256: t.sha256, passed: t.passed, ran_at: t.ran_at.toISOString(), ran_by: t.ran_by, payment_id: t.payment_id, steps: t.steps,
      })),
      diff_from_active: active ? diffPaths(active.descriptor, v.descriptor) : null,
      validation_errors: issues.map((i) => `${i.path}: ${i.message}`),
    };
  }

  private async summary(m: EntityManager, a: PaymentAggregator) {
    const versions = await m.find(PaymentAggregatorVersion, { where: { aggregator_id: a.id }, order: { version: 'DESC' } });
    const shown = versions.find((v) => v.version === a.active_version) ?? versions[0];
    const pending = versions.find((v) => v.state === 'brouillon' || v.state === 'soumise' || v.state === 'approuvee');
    const routes = await m.find(PaymentRoute, { where: { aggregator_id: a.id, enabled: true } });
    const methods = Object.keys(((shown?.descriptor?.payment as { methods?: Record<string, unknown> } | undefined)?.methods) ?? {}).sort();
    return {
      code: a.code,
      label: a.label,
      source: 'admin' as const,
      state: a.state,
      ...(a.active_version !== null && shown?.mode ? { mode: shown.mode } : {}),
      active_version: a.active_version,
      pending_version: pending?.version ?? null,
      methods,
      routed_for: routes.map((r) => `${r.country ?? '*'}:${r.method}`).sort(),
      is_default: routes.some((r) => r.country === null && r.priority === 1),
      health: await this.healthOf(a.code),
      unavailable: this.unavailableOf(a.code),
      ...(this.registry?.fileConnectorCodes().includes(a.code) ? { masks_file_connector: true } : {}),
    };
  }

  /** Live health from the breaker; "inconnu" without one (no Redis nor memory facade bound, tests of the lifecycle alone). */
  private async healthOf(code: string) {
    if (!this.breaker) return { breaker: 'inconnu' as const };
    const h = await this.breaker.health(code);
    return { breaker: h.breaker, failures_window: h.failures_window, calls_window: h.calls_window, last_failure_at: null, last_success_at: null, opened_until: h.opened_until };
  }

  /**
   * From the registry as last read: a view is built inside a transaction in the write paths, and a registry REBUILD (reads, decryption)
   * must not run there. The read paths (`list`, `get`) refresh the registry before, outside any transaction.
   */
  private unavailableOf(code: string): { reason: string; since: string } | null {
    const u = this.registry?.last()?.aggregators.get(code)?.unavailable;
    return u ? { reason: u.reason, since: u.since.toISOString() } : null;
  }

  private async fullView(m: EntityManager, a: PaymentAggregator) {
    const base = await this.summary(m, a);
    const versions = await m.find(PaymentAggregatorVersion, { where: { aggregator_id: a.id }, order: { version: 'DESC' } });
    const shown = versions.find((v) => v.version === a.active_version) ?? versions[0];
    const pendingVersion = versions.find((v) => v.state === 'brouillon' || v.state === 'soumise' || v.state === 'approuvee');
    const rows = await m.find(PaymentAggregatorSecret, { where: { aggregator_id: a.id }, order: { generation: 'DESC' } });
    const names = [...new Set([...secretRefs(shown?.descriptor), ...secretRefs(pendingVersion?.descriptor)])].sort();
    const inForce = new Set(versions.filter((v) => v.state === 'active' || v.state === 'retiree').map((v) => v.id));
    const secrets = names.map((name) => {
      const mine = rows.filter((r) => r.name === name);
      const current = mine.find((r) => r.version_id === null || inForce.has(r.version_id));
      const pending = mine.find((r) => r.version_id !== null && !inForce.has(r.version_id));
      const shownRow = current ?? pending;
      return {
        name, defined: !!shownRow, source: shownRow ? shownRow.source : ('absent' as const), required: true,
        generation: current?.generation ?? null, pending_generation: pending?.generation ?? null, kid: shownRow?.kid ?? null,
        set_at: shownRow?.set_at.toISOString() ?? null, set_by: shownRow?.set_by ?? null, hint: shownRow?.hint ?? null,
      };
    });
    const allowed = (process.env.PAYMENT_ALLOWED_HOSTS ?? '').split(',').map((h) => h.trim().toLowerCase()).filter(Boolean);
    const baseUrl = typeof shown?.descriptor?.base_url === 'string' ? shown.descriptor.base_url : '';
    const host = /^https:\/\/([^/:?#]+)/i.exec(baseUrl)?.[1]?.toLowerCase();
    return {
      ...base,
      id: a.id,
      template: a.template_code ? { code: a.template_code, version: a.template_version ?? '' } : null,
      callback_urls: { payment: `${config().publicApiUrl.replace(/\/$/, '')}/v1/connectors/${a.code}/payment` },
      hosts: host ? [{ host, allowed: allowed.includes(host) }] : [],
      egress_ips: (process.env.PAYMENT_EGRESS_IPS ?? '').split(',').map((s) => s.trim()).filter(Boolean),
      secrets,
      params: a.params,
      suspended: a.suspended_at ? { at: a.suspended_at.toISOString(), by: a.suspended_by, reason: a.suspended_reason } : null,
      balance: a.balance,
    };
  }
}

/** Differences between two descriptors, by path (`payment.initiate.url`); arrays count as values. Strings are references, never secret values. */
export function diffPaths(before: unknown, after: unknown): Array<{ path: string; op: 'ajout' | 'retrait' | 'modif'; before?: unknown; after?: unknown }> {
  const flat = (v: unknown, p: string, out: Map<string, unknown>): Map<string, unknown> => {
    if (v !== null && typeof v === 'object' && !Array.isArray(v)) {
      for (const [k, x] of Object.entries(v as Record<string, unknown>)) flat(x, p ? `${p}.${k}` : k, out);
    } else out.set(p, v);
    return out;
  };
  const a = flat(before, '', new Map());
  const b = flat(after, '', new Map());
  const out: Array<{ path: string; op: 'ajout' | 'retrait' | 'modif'; before?: unknown; after?: unknown }> = [];
  for (const [p, x] of b) {
    if (!a.has(p)) out.push({ path: p, op: 'ajout', after: x });
    else if (JSON.stringify(a.get(p)) !== JSON.stringify(x)) out.push({ path: p, op: 'modif', before: a.get(p), after: x });
  }
  for (const [p, x] of a) if (!b.has(p)) out.push({ path: p, op: 'retrait', before: x });
  return out.sort((x, y) => x.path.localeCompare(y.path));
}
