import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuditService } from '../../audit/audit.service';
import { AccessService } from '../../common/access.service';
import { AuthUser } from '../../common/auth';
import { addDays, todayIn } from '../../common/dates';
import { AppError, Errors } from '../../common/errors';
import { KeysService } from '../../common/keys.service';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { dbOf } from '../../common/tx-context';
import { Farm } from '../../database/entities';
import { FUTURE_TOLERANCE_DAYS } from '../../health/date-tolerance';
import {
  AdjustContext,
  applyFarmAdjustments,
  compare,
  evolution,
  FarmAdjustments,
  firstRealisationAt,
  generateTasks,
  GenerateResult,
  Occurrence,
  ParcoursDoc,
  parcoursDay,
  remapEntries,
  startFromTarget,
  targetOn,
  taskLogId,
} from '../../params/engine/parcours';
import { objectsOfKind } from '../../params/engine/resolution';
import { compareSemver } from '../../params/engine/semver';
import { Resolved } from '../../params/engine/types';
import { ParamsService } from '../../params/params.service';
import { AdjustmentDto, BaselineDto, CloseDto, dtoErrors, EnrollmentDto, TaskEntryDto } from './parcours.dto';
import {
  adjustmentPayload,
  BaselineField,
  baselineErrors,
  catalogueEntry,
  CatalogueItem,
  CountryPrices,
  currentValue,
  docLabel,
  DEFAULT_TRACKING_POLICY,
  envelopeOf,
  envelopeText,
  FarmTrackingPolicy,
  flattenEntries,
  hasPendingMark,
  iso,
  journalEntry,
  judgingOverlay,
  logDateOf,
  mandatoryDiseases,
  MAX_BACKDATE_DAYS,
  MAX_PERSONAL_TASKS_CAP,
  occurrenceView,
  orderJournal,
  reportView,
  requalification,
  resolvedDoc,
  sameEntry,
  selectCatalogue,
  snapshotOf,
  subjectTypeOf,
  upgradeOffer,
  utcOffsetMinutes,
  VersionRow,
} from './parcours-rules';

type Row = Record<string, unknown>;
type Need = 'read' | 'write';

/** Table of each subject type of the code (ENGINES.md §4): the path names the type, never a species. */
const SUBJECT_TABLE: Record<string, string> = { batch: 'batches', dog: 'dogs', animal: 'animals' };

const VERSION_SELECT = `SELECT v.id, v.parcours_id, p.code, p.level, p.organisation_id, p.speculation, p.subject_type, p.mode, p.title, p.derived_from,
  v.version, v.status, v.suspended, v.content, v.content_hash, v.signature, v.attestation, v.upgrade
  FROM parcours_versions v JOIN parcours p ON p.id = v.parcours_id`;

/** Everything the engines need about one enrollment, computed once per request. */
export interface EnrollmentState {
  enr: Row;
  farm: Farm;
  doc: ParcoursDoc;
  top: VersionRow;
  global: VersionRow;
  overlay: VersionRow | null;
  /** Accepted journal in replay order (engine shape). */
  journal: Row[];
  /** Every entry of every task-log row of the batch, remapped after a version switch. */
  entries: Row[];
  adj: FarmAdjustments;
  gen: GenerateResult;
  today: string;
  tz: string;
  policy: FarmTrackingPolicy;
  mandatory: string[];
  currency: string;
}

const reject = (rule: string, message: string, details: Record<string, unknown> = {}): AppError => Errors.business(rule, message, details);

/**
 * Farm side of the breeding paths (BE-PARC-01, contract parcours.openapi.json 0.2.x). Role AND scope: the farm must be visible to
 * the caller (owner, member of its Structure, agent of its farmer_scope, designated vétérinaire), otherwise 404 as for an unknown
 * farm; a visible farm without the right for the action: 403 PARC-ROLE. The engine of ENGINES.md §9 judges everything at reception.
 */
@Injectable()
export class ParcoursFarmService {
  private readonly logger = new Logger('ParcoursFarm');
  private switchColumns: Promise<boolean> | null = null;

  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessService,
    private readonly params: ParamsService,
    private readonly keys: KeysService,
    private readonly audit: AuditService,
  ) {}

  private get db() {
    return dbOf(this.ds);
  }

  // ---- Access --------------------------------------------------------------------------------------------------------------

  /** Visible farm (404 otherwise, SEC-PARC-02); `write` = owner, org manager or agent in scope (403 PARC-ROLE for the vétérinaire). */
  async farmFor(user: AuthUser, farmId: string, need: Need): Promise<Farm> {
    const farm = await this.db.getRepository(Farm).findOne({ where: { id: farmId } });
    if (!farm || !(await this.access.canAccessFarm(user, farm, 'read'))) throw Errors.notFound('Exploitation');
    if (need === 'write' && !(await this.access.canAccessFarm(user, farm, 'write'))) {
      throw new AppError('FORBIDDEN', "Votre rôle ne permet pas cette action sur les parcours de cette exploitation", { details: { rule: 'PARC-ROLE' } });
    }
    return farm;
  }

  private async enrollmentRow(id: string): Promise<Row | null> {
    const rows: Row[] = await this.db.query(
      `SELECT e.*, e.start_date::text AS start_date, e.closed_on::text AS closed_on FROM parcours_enrollments e WHERE e.id = $1 AND e.deleted_at IS NULL`,
      [id],
    );
    return rows[0] ?? null;
  }

  async enrollmentFor(user: AuthUser, id: string, need: Need): Promise<{ enr: Row; farm: Farm }> {
    const enr = await this.enrollmentRow(id);
    if (!enr) throw Errors.notFound('Inscription');
    return { enr, farm: await this.farmFor(user, enr.farm_id as string, need) };
  }

  // ---- Versions, catalogue, manifest ------------------------------------------------------------------------------------------

  private async versionsWhere(where: string, args: unknown[]): Promise<VersionRow[]> {
    const rows: VersionRow[] = await this.db.query(`${VERSION_SELECT} WHERE ${where}`, args);
    return rows.map((r) => ({ ...r, suspended: !!r.suspended }));
  }

  private async versionsById(ids: string[]): Promise<Map<string, VersionRow>> {
    const list = ids.length ? await this.versionsWhere(`v.id = ANY($1::uuid[]) AND v.status IN ('publie', 'archive')`, [ids]) : [];
    return new Map(list.map((v) => [v.id, v]));
  }

  /** Structure of which the farm is an active member (SEC-PARC-06): its organisation, while its owner is an active member. */
  async activeOrg(farm: Farm): Promise<string | null> {
    if (!farm.organisation_id) return null;
    const rows: unknown[] = await this.db.query(
      `SELECT 1 FROM memberships WHERE user_id = $1 AND organisation_id = $2 AND status = 'actif' AND deleted_at IS NULL LIMIT 1`,
      [farm.owner_id, farm.organisation_id],
    );
    return rows.length ? farm.organisation_id : null;
  }

  private async publishedFor(activeOrg: string | null): Promise<VersionRow[]> {
    return this.versionsWhere(`v.status = 'publie' AND (p.level = 'global' OR p.organisation_id = $1)`, [activeOrg]);
  }

  async catalogueItems(farm: Farm, filter: { speculation?: string; subject_type?: 'batch' | 'dog' | 'animal' } = {}): Promise<CatalogueItem[]> {
    const org = await this.activeOrg(farm);
    return selectCatalogue(await this.publishedFor(org), { speculations: farm.speculations ?? [], activeOrg: org }, filter);
  }

  private async countryPrices(resolved: Resolved, code: string): Promise<CountryPrices | null> {
    const o = this.params.get<{ code: string; prices?: unknown }>(resolved, 'parcours_prices', code);
    if (!o || o.prices === null || typeof o.prices !== 'object') return null;
    return { code, prices: o.prices as Record<string, number> };
  }

  async catalogue(user: AuthUser, farmId: string, filter: { speculation?: string; subject_type?: 'batch' | 'dog' | 'animal' }, lang = 'fr') {
    const farm = await this.farmFor(user, farmId, 'write');
    const items = await this.catalogueItems(farm, filter);
    const resolved = await this.params.resolveFarm(farm);
    const countryCurrency = (await this.params.countryPack(farm.country))?.currency ?? null;
    const data = [];
    for (const it of items) data.push(catalogueEntry(it, { currency: farm.currency, countryPrices: await this.countryPrices(resolved, it.code), countryCurrency, lang }));
    return { data };
  }

  /** Versions served to a farm, each with the global version its overlay applies to (base of the envelope). */
  private async manifestVersions(farm: Farm): Promise<Map<string, { v: VersionRow; base: VersionRow | null; reason: 'catalogue' | 'lot_en_cours' }>> {
    const out = new Map<string, { v: VersionRow; base: VersionRow | null; reason: 'catalogue' | 'lot_en_cours' }>();
    for (const it of await this.catalogueItems(farm)) {
      if (it.org_version_id) {
        out.set(it.top.id, { v: it.top, base: it.global, reason: 'catalogue' });
        out.set(it.global!.id, { v: it.global!, base: null, reason: 'catalogue' });
      } else out.set(it.top.id, { v: it.top, base: null, reason: 'catalogue' });
    }
    const pins: Array<{ version_id: string; org_version_id: string | null }> = await this.db.query(
      `SELECT DISTINCT version_id, org_version_id FROM parcours_enrollments WHERE farm_id = $1 AND status = 'en_cours' AND deleted_at IS NULL`,
      [farm.id],
    );
    const byId = await this.versionsById([...new Set(pins.flatMap((p) => [p.version_id, p.org_version_id].filter((x): x is string => !!x)))]);
    for (const p of pins) {
      const g = byId.get(p.version_id);
      if (g && !out.has(g.id)) out.set(g.id, { v: g, base: null, reason: 'lot_en_cours' });
      const o = p.org_version_id ? byId.get(p.org_version_id) : undefined;
      if (o && !out.has(o.id) && !hasPendingMark(o.content)) out.set(o.id, { v: o, base: g ?? null, reason: 'lot_en_cours' });
    }
    return out;
  }

  async manifest(user: AuthUser, farmId: string) {
    const farm = await this.farmFor(user, farmId, 'write');
    const tz = await this.params.countryTimezone(farm.country);
    const entries = [...(await this.manifestVersions(farm)).values()]
      .map(({ v, base, reason }) => {
        const env = envelopeOf(v, base);
        return {
          version_id: v.id,
          stamp: env.stamp as string,
          content_hash: v.content_hash,
          signature: this.keys.sign(envelopeText(env)),
          status: v.status as 'publie' | 'archive',
          suspended: v.suspended,
          reason,
        };
      })
      .sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : a.version_id < b.version_id ? -1 : 1));
    // Q-PARC-19: the phone dates its entries with the country's offset received here (ENGINES.md §9.4).
    return { entries, utc_offset_minutes: utcOffsetMinutes(tz, new Date()), timezone: tz };
  }

  async document(user: AuthUser, farmId: string, versionId: string) {
    const farm = await this.farmFor(user, farmId, 'write');
    const found = (await this.manifestVersions(farm)).get(versionId);
    // A version outside the farm's manifest (another Structure, a draft, unknown): 404, never a hint (SEC-PARC-06).
    if (!found) throw Errors.notFound('Parcours');
    const envelope = envelopeOf(found.v, found.base);
    return { envelope, signature: this.keys.sign(envelopeText(envelope)) };
  }

  // ---- Farm context ---------------------------------------------------------------------------------------------------------

  private policyOf(resolved: Resolved): FarmTrackingPolicy {
    const p = objectsOfKind<Record<string, unknown>>(resolved, 'task_tracking_policy')[0];
    if (!p) return DEFAULT_TRACKING_POLICY;
    const limits = (p.limits ?? {}) as Record<string, unknown>;
    const max = Number.isInteger(limits.max_personal_tasks) ? (limits.max_personal_tasks as number) : DEFAULT_TRACKING_POLICY.max_personal_tasks;
    return {
      optional_statuses: Array.isArray(p.optional_statuses) ? (p.optional_statuses as string[]) : [],
      grave_delay_days: Number.isInteger(p.grave_delay_days) ? (p.grave_delay_days as number) : DEFAULT_TRACKING_POLICY.grave_delay_days,
      max_personal_tasks: Math.min(max, MAX_PERSONAL_TASKS_CAP),
    };
  }

  /** Columns of the version switch (ENGINES.md §9.6 bis), present once DI-PARC-01 adds them (Q-PARC-BE01-03). */
  private hasSwitchColumns(): Promise<boolean> {
    this.switchColumns ??= this.ds
      .query(
        `SELECT count(*)::int AS n FROM information_schema.columns
          WHERE table_name = 'parcours_enrollments' AND column_name IN ('switched_at', 'switched_from_version_id', 'switched_from_org_version_id')`,
      )
      .then((r: Array<{ n: number }>) => r[0].n === 3);
    return this.switchColumns;
  }

  /** Document in force for an enrollment: pinned versions, Structure locks judged at reception (SEC-PARC-27, 41). */
  async enrollmentDoc(enr: Row, farm: Farm, ids?: { version_id: string; org_version_id: string | null }): Promise<{ doc: ParcoursDoc; top: VersionRow; global: VersionRow; overlay: VersionRow | null; stamp: string }> {
    const vid = ids?.version_id ?? (enr.version_id as string);
    const oid = ids ? ids.org_version_id : ((enr.org_version_id as string | null) ?? null);
    const byId = await this.versionsById([vid, ...(oid ? [oid] : [])]);
    const global = byId.get(vid);
    const overlay = oid ? (byId.get(oid) ?? null) : null;
    if (!global || (oid && !overlay)) throw reject('PARC-INVALIDE', 'Version du parcours introuvable');
    const org = await this.activeOrg(farm);
    const member = org !== null && (overlay ? overlay.organisation_id === org : global.level === 'global');
    let current: Record<string, unknown> | null = null;
    if (member && global.level === 'global') {
      const cur = await this.versionsWhere(`v.status = 'publie' AND p.level = 'org' AND p.organisation_id = $1 AND p.code = $2 AND p.mode = 'surcharge'`, [org, global.code]);
      current = cur[0]?.content ?? null;
    }
    const r = resolvedDoc(global.content, global.level === 'global' ? judgingOverlay(overlay?.content ?? null, current, member) : null);
    if (!r) throw reject('PARC-INVALIDE', 'Document du parcours invalide');
    const stamp = resolvedDoc(global.content, overlay?.content ?? null)?.stamp ?? r.stamp;
    return { doc: r.doc, top: overlay ?? global, global, overlay, stamp };
  }

  private async taskRows(enrollmentId: string): Promise<Array<{ id: string; log_date: string; entries: Record<string, unknown> }>> {
    return this.db.query(`SELECT id, log_date::text AS log_date, entries FROM parcours_task_logs WHERE enrollment_id = $1 AND deleted_at IS NULL`, [enrollmentId]);
  }

  private async acceptedJournal(enrollmentId: string): Promise<Row[]> {
    const rows: Array<{ id: string; type: string; at: Date; received_at: Date; payload: Record<string, unknown> }> = await this.db.query(
      `SELECT id, type, at, received_at, payload FROM parcours_adjustments WHERE enrollment_id = $1 AND outcome = 'accepte' AND deleted_at IS NULL ORDER BY at, id`,
      [enrollmentId],
    );
    return orderJournal(rows.map((r) => journalEntry(r) as Row & { at: string | null; id: string }));
  }

  /** Engines' inputs and outputs for an enrollment (§9.4 then §9.6). [extra] = entries judged but not stored yet. */
  async state(enr: Row, farm: Farm, opts: { now?: Date; journal?: Row[]; extraEntries?: Row[]; docOverride?: Awaited<ReturnType<ParcoursFarmService['enrollmentDoc']>> } = {}): Promise<EnrollmentState> {
    const now = opts.now ?? new Date();
    const d = opts.docOverride ?? (await this.enrollmentDoc(enr, farm));
    const resolved = await this.params.resolveFarm(farm);
    const tz = await this.params.countryTimezone(farm.country);
    const today = todayIn(tz, now);
    const policy = this.policyOf(resolved);
    const species = (d.doc.subject as { species?: string } | undefined)?.species;
    const mandatory = species ? mandatoryDiseases(this.params.protocols(resolved, species, typeof d.doc.production_type === 'string' ? d.doc.production_type : null) as unknown as Row[]) : [];
    const remap = await this.remapped(enr, farm, d, flattenEntries(await this.taskRows(enr.id as string)));
    let entries: Row[] = remap.entries;
    entries = [...entries, ...(opts.extraEntries ?? [])];
    const journal = opts.journal ?? (await this.acceptedJournal(enr.id as string));
    const offset = utcOffsetMinutes(tz, now);
    const adj = applyFarmAdjustments(
      d.doc,
      {
        currency: farm.currency,
        start_date: enr.start_date as string,
        start_day: enr.start_day as number,
        first_realisation_at: firstRealisationAt(entries),
        utc_offset_minutes: offset,
        max_personal_tasks: policy.max_personal_tasks,
        max_backdate_days: MAX_BACKDATE_DAYS,
      } as AdjustContext,
      journal,
    );
    if (!adj.ok) throw reject('PARC-INVALIDE', `Parcours non calculable (${adj.error})`);
    const gen = generateTasks(d.doc, { start_date: adj.start_date, start_day: enr.start_day, closed_on: enr.closed_on ?? null }, adj, entries, {
      today,
      optional_statuses: policy.optional_statuses,
      suspended: d.top.suspended || d.global.suspended,
      utc_offset_minutes: offset,
      max_backdate_days: MAX_BACKDATE_DAYS,
      mandatory_diseases: mandatory,
    });
    if (!gen.ok) throw reject('PARC-INVALIDE', `Taches non calculables (${gen.error})`);
    // Entries left without an occurrence by a version switch: kept apart, named in `orphans`, never lost (§9.6 bis).
    for (const k of remap.orphans) if (!gen.orphans.includes(k)) gen.orphans.push(k);
    return { enr, farm, doc: d.doc, top: d.top, global: d.global, overlay: d.overlay, journal, entries, adj, gen, today, tz, policy, mandatory, currency: farm.currency };
  }

  /** §9.6 bis: entries entered before the last version switch are attached by code and day of the path. */
  private async remapped(enr: Row, farm: Farm, d: { doc: ParcoursDoc }, entries: Row[]): Promise<{ entries: Row[]; orphans: string[] }> {
    if (!enr.switched_at || !enr.switched_from_version_id || !(await this.hasSwitchColumns())) return { entries, orphans: [] };
    try {
      const old = await this.enrollmentDoc(enr, farm, { version_id: enr.switched_from_version_id as string, org_version_id: (enr.switched_from_org_version_id as string | null) ?? null });
      const r = remapEntries(old.doc, d.doc, { start_date: enr.start_date, start_day: enr.start_day }, null, null, entries, iso(enr.switched_at as Date)!);
      if (!r.ok) return { entries, orphans: [] };
      // Contract update (main 3df98c6c): orphans are returned apart in `orphan_entries`; the rows keep them (append only).
      const apart = (r as { orphan_entries?: unknown }).orphan_entries;
      const kept = (r.entries as Row[]).filter((e) => !Array.isArray(apart) || !apart.includes(e));
      return { entries: kept, orphans: r.orphans };
    } catch (e) {
      if (e instanceof AppError) return { entries, orphans: [] }; // previous version unreadable: entries stay as they are (never lost)
      throw e;
    }
  }

  // ---- Enrollments -----------------------------------------------------------------------------------------------------------

  async enrollmentView(enr: Row, farm: Farm, st?: EnrollmentState): Promise<Record<string, unknown>> {
    let effective: string | undefined;
    let offer: Record<string, unknown> | null = null;
    try {
      const s = st ?? (await this.state(enr, farm));
      effective = s.adj.start_date;
      if (enr.status === 'en_cours') {
        const siblings = await this.versionsWhere(`v.parcours_id = $1 AND v.status = 'publie'`, [s.global.parcours_id]);
        offer = upgradeOffer(s.global, siblings, compareSemver);
      }
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
    }
    return {
      id: enr.id,
      farm_id: enr.farm_id,
      subject_type: enr.subject_type,
      subject_id: enr.subject_id,
      stamp: enr.stamp,
      version_id: enr.version_id,
      org_version_id: enr.org_version_id ?? null,
      start_date: enr.start_date,
      start_day: enr.start_day,
      ...(effective ? { effective_start_date: effective } : {}),
      status: enr.status,
      closed_on: enr.closed_on ?? null,
      close_reason: enr.close_reason ?? null,
      upgrade_offer: offer,
      parent_enrollment_id: enr.parent_enrollment_id ?? null,
      switched_at: iso((enr.switched_at as Date | undefined) ?? null),
      first_realisation_at: iso(enr.first_realisation_at as Date | null),
      sync_version: Number(enr.sync_version),
      updated_at: iso(enr.updated_at as Date),
    };
  }

  async listEnrollments(user: AuthUser, farmId: string, q: { subject_type?: string; subject_id?: string; status?: string; limit?: number; cursor?: string }) {
    const farm = await this.farmFor(user, farmId, 'write');
    const limit = q.limit ?? 50;
    const offset = decodeCursor(q.cursor);
    const rows: Row[] = await this.db.query(
      `SELECT e.*, e.start_date::text AS start_date, e.closed_on::text AS closed_on FROM parcours_enrollments e
        WHERE e.farm_id = $1 AND e.deleted_at IS NULL AND ($2::text IS NULL OR e.subject_type = $2) AND ($3::uuid IS NULL OR e.subject_id = $3)
          AND ($4::text IS NULL OR e.status = $4)
        ORDER BY e.start_date DESC, e.id OFFSET $5 LIMIT $6`,
      [farmId, q.subject_type ?? null, q.subject_id ?? null, q.status ?? null, offset, limit + 1],
    );
    const data = [];
    for (const r of rows.slice(0, limit)) data.push(await this.enrollmentView(r, farm));
    return { data, next_cursor: rows.length > limit ? encodeCursor(offset + limit) : null };
  }

  async getEnrollment(user: AuthUser, id: string) {
    const { enr, farm } = await this.enrollmentFor(user, id, 'read');
    return this.enrollmentView(enr, farm);
  }

  /**
   * POST farms/{farmId}/parcours-enrollments, idempotent on the client id (200 for a replay). Rules (x-rules): a published version
   * of the farm's catalogue at reception, the subject type of the path, several active enrollments per subject allowed.
   */
  async createEnrollment(user: AuthUser, farmId: string, dto: EnrollmentDto, opts: { deviceId?: string } = {}): Promise<{ created: boolean; enr: Row; farm: Farm }> {
    const farm = await this.farmFor(user, farmId, 'write');
    const existing: Row[] = await this.db.query(`SELECT id, farm_id FROM parcours_enrollments WHERE id = $1`, [dto.id]);
    if (existing[0]) {
      if (existing[0].farm_id !== farmId) throw Errors.conflict('Identifiant déjà utilisé', { existing_id: dto.id });
      const enr = await this.enrollmentRow(dto.id);
      if (!enr) throw Errors.conflict('Cette inscription a été supprimée', { rule: 'DELETED' });
      return { created: false, enr, farm };
    }
    const subject: Row[] = await this.db.query(`SELECT farm_id FROM ${SUBJECT_TABLE[dto.subject_type]} WHERE id = $1 AND deleted_at IS NULL`, [dto.subject_id]);
    if (!subject[0] || subject[0].farm_id !== farmId) throw reject('PARC-SUJET', 'Sujet introuvable dans cette exploitation', { field: 'subject_id' });
    const item = (await this.catalogueItems(farm)).find((c) => c.version_id === dto.version_id && c.org_version_id === (dto.org_version_id ?? null));
    if (!item) throw reject('PARC-HORS-CATALOGUE', "Ce parcours n'est pas proposé à cette exploitation", { version_id: dto.version_id });
    if (subjectTypeOf(item.doc) !== dto.subject_type) throw reject('PARC-SUJET', `Ce parcours suit un sujet de type ${String(subjectTypeOf(item.doc))}`, { field: 'subject_type' });
    const startDay = dto.start_day ?? 0;
    if (startDay < -(item.doc.lead_days ?? 0) || startDay > item.doc.duration_days - 1) throw Errors.validation({ start_day: `entre ${-(item.doc.lead_days ?? 0)} et ${item.doc.duration_days - 1}` });
    if (dto.target_date !== undefined) {
      const t = startFromTarget(item.doc, dto.target_date);
      if (!t.ok) throw reject('PARC-ANCRE', "Ce parcours ne part pas d'une date cible", { reason: t.error });
      if (t.start_date !== dto.start_date || startDay !== 0) throw reject('PARC-ANCRE', 'La date de démarrage ne correspond pas à la date cible', { expected_start_date: t.start_date });
    }
    if (dto.parent_enrollment_id) {
      const parent = await this.enrollmentRow(dto.parent_enrollment_id);
      if (!parent || parent.farm_id !== farmId) throw Errors.validation({ parent_enrollment_id: 'inscription parente introuvable dans cette exploitation' });
    }
    const inserted: Row[] = await this.db.query(
      `INSERT INTO parcours_enrollments (id, farm_id, subject_type, subject_id, version_id, org_version_id, stamp, start_date, start_day, status,
         parent_enrollment_id, created_by, updated_by, client_rev, last_device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'en_cours', $10, $11, $11, $12, $13) ON CONFLICT (id) DO NOTHING RETURNING id`,
      [dto.id, farmId, dto.subject_type, dto.subject_id, item.version_id, item.org_version_id, item.stamp, dto.start_date, startDay, dto.parent_enrollment_id ?? null, user.id, dto.client_rev, opts.deviceId ?? null],
    );
    const enr = (await this.enrollmentRow(dto.id))!;
    if (inserted.length) await this.audit.recordWrite(user, farm, 'parcours_enrollments', dto.id, false);
    return { created: inserted.length > 0, enr, farm };
  }

  /** Close the batch on this path: open occurrences whose window ends on or after the closing date become `sans_objet` (engine). */
  async close(user: AuthUser, id: string, dto: CloseDto, opts: { deviceId?: string; clientRev?: number } = {}) {
    const { enr, farm } = await this.enrollmentFor(user, id, 'write');
    if (enr.status !== 'en_cours') {
      if (enr.closed_on === dto.closed_on && enr.close_reason === dto.reason) return this.enrollmentView(enr, farm);
      // Never requalify the occurrences of a closed batch (SEC-PARC-39).
      throw Errors.validation({ closed_on: 'ce lot est déjà clos' });
    }
    const tz = await this.params.countryTimezone(farm.country);
    if (dto.closed_on > addDays(todayIn(tz), FUTURE_TOLERANCE_DAYS)) throw Errors.validation({ closed_on: 'date dans le futur' });
    if ((parcoursDay(dto.closed_on) as number) < (parcoursDay(enr.start_date) as number) - (enr.start_day as number)) throw Errors.validation({ closed_on: 'avant le démarrage du lot' });
    await this.db.query(
      `UPDATE parcours_enrollments SET status = 'clos', closed_on = $2, close_reason = $3, updated_by = $4, updated_at = now(),
         client_rev = GREATEST(client_rev, $5), last_device_id = COALESCE($6, last_device_id) WHERE id = $1`,
      [id, dto.closed_on, dto.reason, user.id, opts.clientRev ?? 0, opts.deviceId ?? null],
    );
    await this.audit.recordWrite(user, farm, 'parcours_enrollments', id, true);
    return this.enrollmentView((await this.enrollmentRow(id))!, farm);
  }

  /** Accept the proposed version (ADR-023 point 11): the journal is replayed on it, refusals are returned (the journal is unchanged). */
  async upgrade(user: AuthUser, id: string, versionId: string) {
    const { enr, farm } = await this.enrollmentFor(user, id, 'write');
    const st = enr.status === 'en_cours' ? await this.state(enr, farm) : null;
    const siblings = st ? await this.versionsWhere(`v.parcours_id = $1 AND v.status = 'publie'`, [st.global.parcours_id]) : [];
    const offer = st ? upgradeOffer(st.global, siblings, compareSemver) : null;
    if (!st || !offer || offer.version_id !== versionId) throw reject('PARC-PAS-DE-PROPOSITION', 'Aucune nouvelle version proposée pour ce lot', { version_id: versionId });
    const next = siblings.find((v) => v.id === versionId)!;
    const keepOverlay = st.overlay && resolvedDoc(next.content, st.overlay.content)?.base_incompatible === false ? st.overlay.id : null;
    const target = await this.enrollmentDoc(enr, farm, { version_id: next.id, org_version_id: keepOverlay });
    const replay = applyFarmAdjustments(target.doc, { currency: farm.currency, start_date: enr.start_date as string, start_day: enr.start_day as number, first_realisation_at: firstRealisationAt(st.entries), utc_offset_minutes: utcOffsetMinutes(st.tz, new Date()), max_personal_tasks: st.policy.max_personal_tasks, max_backdate_days: MAX_BACKDATE_DAYS } as AdjustContext, st.journal);
    const rejected = replay.ok ? replay.rejected : [{ id: '*', reason: replay.error }];
    const sw = await this.hasSwitchColumns();
    await this.db.query(
      `UPDATE parcours_enrollments SET version_id = $2, org_version_id = $3, stamp = $4, updated_by = $5, updated_at = now()
         ${sw ? ', switched_at = now(), switched_from_version_id = $6, switched_from_org_version_id = $7' : ''} WHERE id = $1`,
      sw ? [id, next.id, keepOverlay, target.stamp, user.id, enr.version_id, enr.org_version_id ?? null] : [id, next.id, keepOverlay, target.stamp, user.id],
    );
    await this.audit.recordOnFarm(user, farm, { entity: 'parcours_enrollments', entity_id: id, action: 'update', diff: { from_version_id: enr.version_id, to_version_id: next.id, rejected: rejected.length } });
    return { enrollment: await this.enrollmentView((await this.enrollmentRow(id))!, farm), rejected };
  }

  // ---- Adjustments (SEC-PARC-27, 29, 40, 41) -----------------------------------------------------------------------------------

  adjustmentView(r: Row): Record<string, unknown> {
    return {
      id: r.id,
      enrollment_id: r.enrollment_id,
      type: r.type,
      at: iso(r.at as Date),
      received_at: iso(r.received_at as Date),
      actor_id: r.actor_id,
      payload: r.payload ?? {},
      outcome: r.outcome,
      reason: r.reason ?? null,
      ...(r.version_hash ? { version_hash: r.version_hash } : {}),
      sync_version: Number(r.sync_version),
    };
  }

  async listAdjustments(user: AuthUser, id: string, q: { limit?: number; cursor?: string }) {
    await this.enrollmentFor(user, id, 'write');
    const limit = q.limit ?? 50;
    const offset = decodeCursor(q.cursor);
    const rows: Row[] = await this.db.query(
      `SELECT * FROM parcours_adjustments WHERE enrollment_id = $1 AND deleted_at IS NULL ORDER BY at, id OFFSET $2 LIMIT $3`,
      [id, offset, limit + 1],
    );
    return { data: rows.slice(0, limit).map((r) => this.adjustmentView(r)), next_cursor: rows.length > limit ? encodeCursor(offset + limit) : null };
  }

  /**
   * Journal entry judged AT RECEPTION with the followed version and the locks in force (ENGINES.md §9.4, SEC-PARC-27, 41,
   * Q-PARC-SEC-13). A refused entry is kept (outcome `refuse`, SEC-PARC-29); the caller turns it into 422 PARC-AJUSTEMENT.
   */
  async appendAdjustment(user: AuthUser, enrollmentId: string, dto: AdjustmentDto, opts: { deviceId?: string; clientRev?: number } = {}) {
    const { enr, farm } = await this.enrollmentFor(user, enrollmentId, 'write');
    const payload = adjustmentPayload(dto as unknown as Row);
    const existing: Row[] = await this.db.query(`SELECT * FROM parcours_adjustments WHERE id = $1`, [dto.id]);
    if (existing[0]) {
      const e = existing[0];
      const same = e.enrollment_id === enrollmentId && e.type === dto.type && iso(e.at as Date) === iso(dto.at) && JSON.stringify(sortKeys(e.payload)) === JSON.stringify(sortKeys(payload));
      if (!same) throw Errors.conflict('Identifiant déjà utilisé pour un autre ajustement', { existing_id: dto.id });
      return { row: e, replay: true, refusal: e.outcome === 'refuse' ? { reason: e.reason as string, current_value: null } : null };
    }
    const d = await this.enrollmentDoc(enr, farm);
    const before = await this.state(enr, farm, { docOverride: d });
    // Judged AT RECEPTION: the reception instant is stored and replayed with the entry (effect instant = max(at, received_at),
    // refused `antidate` beyond max_backdate_days, ENGINES.md §9.4 as updated on main 3df98c6c).
    const receivedAt = new Date();
    const entry = { ...payload, id: dto.id, type: dto.type, at: iso(dto.at), received_at: receivedAt.toISOString() } as Row & { at: string | null; id: string };
    const journal = orderJournal([...(before.journal as Array<Row & { at: string | null; id: string }>), entry]);
    const after = applyFarmAdjustments(
      d.doc,
      {
        currency: farm.currency,
        start_date: enr.start_date as string,
        start_day: enr.start_day as number,
        first_realisation_at: firstRealisationAt(before.entries),
        utc_offset_minutes: utcOffsetMinutes(before.tz, new Date(dto.at)),
        max_personal_tasks: before.policy.max_personal_tasks,
        received_at: receivedAt.toISOString(),
        max_backdate_days: MAX_BACKDATE_DAYS,
      } as AdjustContext,
      journal,
    );
    if (!after.ok) throw reject('PARC-INVALIDE', `Parcours non calculable (${after.error})`);
    const refused = after.rejected.find((r) => r.id === dto.id);
    const rows: Row[] = await this.db.query(
      `INSERT INTO parcours_adjustments (id, farm_id, enrollment_id, type, payload, at, actor_id, device_id, outcome, reason, version_hash,
         created_by, updated_by, client_rev, last_device_id, received_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $7, $7, $12, $8, $13) RETURNING *`,
      [dto.id, farm.id, enrollmentId, dto.type, JSON.stringify(payload), dto.at, user.id, opts.deviceId ?? dto.device_id ?? null, refused ? 'refuse' : 'accepte', refused?.reason ?? null, d.top.content_hash, opts.clientRev ?? 0, receivedAt],
    );
    if (farm.owner_id !== user.id) await this.audit.recordWrite(user, farm, 'parcours_adjustments', dto.id, false);
    return { row: rows[0], replay: false, refusal: refused ? { reason: refused.reason, current_value: currentValue(before.adj, dto as unknown as Row, d.doc) } : null };
  }

  // ---- Tasks and task entries (P-10, SEC-PARC-38, 39) ---------------------------------------------------------------------------

  async tasks(user: AuthUser, id: string, q: { from?: string; to?: string; status?: string }) {
    if (q.from && q.to && q.from > q.to) throw Errors.validation({ to: 'avant from' });
    const { enr, farm } = await this.enrollmentFor(user, id, 'read');
    const st = await this.state(enr, farm);
    const occ = st.gen.occurrences.filter((o) => (!q.from || o.due_date >= q.from) && (!q.to || o.due_date <= q.to) && (!q.status || o.status === q.status));
    return { day0_date: st.gen.day0_date, occurrences: occ.map(occurrenceView), ignored_entries: st.gen.ignored_entries, orphans: st.gen.orphans };
  }

  /** Where an entry id already sits in the batch (B4: never replaced). */
  private async findEntry(enrollmentId: string, entryId: string): Promise<{ row_id: string; entry: Row } | null> {
    const rows: Array<{ id: string; e: Row }> = await this.db.query(`SELECT id, entries -> $2 AS e FROM parcours_task_logs WHERE enrollment_id = $1 AND entries ? $2 LIMIT 1`, [enrollmentId, entryId]);
    return rows[0] ? { row_id: rows[0].id, entry: rows[0].e } : null;
  }

  /**
   * Judges an entry as the engine will (point 11, SEC-PARC-38, 39): known key, closed task never requalified, window_snapshot
   * recomputed with the journal replayed up to `at`, then not ignored by the engine. Returns the stored entry or the refusal reason.
   */
  private async judgeEntry(enr: Row, farm: Farm, dto: Row, pending: Row[] = []): Promise<{ entry: Row; st: EnrollmentState } | { reason: string; st: EnrollmentState }> {
    const st = await this.state(enr, farm, { extraEntries: pending });
    const occ = st.gen.occurrences.find((o) => o.key === dto.key);
    if (!occ) return { reason: 'cle_inconnue', st };
    const closed = requalification(occ.status, dto.state);
    if (closed) return { reason: closed, st };
    const at = iso(dto.at as string)!;
    const upTo = st.journal.filter((j) => (j.at as string) <= at);
    const then = upTo.length === st.journal.length ? st : await this.state(enr, farm, { journal: upTo, extraEntries: pending, now: new Date() });
    const occAt = then.gen.occurrences.find((o) => o.key === dto.key) ?? occ;
    const { window_snapshot: _w, ...rest } = dto;
    const entry: Row = { ...rest, window_snapshot: snapshotOf(occAt) };
    const check = await this.state(enr, farm, { extraEntries: [...pending, entry] });
    const index = check.entries.length - 1;
    const ignored = check.gen.ignored_entries.find((x) => x.index === index);
    if (ignored) return { reason: ignored.reason, st };
    return { entry, st: check };
  }

  private async storeEntries(user: AuthUser, farm: Farm, enrollmentId: string, logDate: string, entries: Record<string, Row>, opts: { deviceId?: string; clientRev?: number; rowId?: string } = {}): Promise<string> {
    const id = opts.rowId ?? taskLogId(enrollmentId, logDate);
    await this.db.query(
      `INSERT INTO parcours_task_logs (id, farm_id, enrollment_id, log_date, entries, created_by, updated_by, client_rev, last_device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET entries = EXCLUDED.entries || parcours_task_logs.entries, updated_by = EXCLUDED.updated_by, updated_at = now(),
         client_rev = GREATEST(parcours_task_logs.client_rev, EXCLUDED.client_rev), last_device_id = COALESCE(EXCLUDED.last_device_id, parcours_task_logs.last_device_id)`,
      [id, farm.id, enrollmentId, logDate, JSON.stringify(entries), user.id, opts.clientRev ?? 0, opts.deviceId ?? null],
    );
    return id;
  }

  /** first_realisation_at derived from the entries (review v2 point 7): stored for the pull and the reports. */
  private async refreshFirstRealisation(enrollmentId: string): Promise<void> {
    const first = firstRealisationAt(flattenEntries(await this.taskRows(enrollmentId)));
    await this.db.query(`UPDATE parcours_enrollments SET first_realisation_at = $2 WHERE id = $1 AND first_realisation_at IS DISTINCT FROM $2::timestamptz`, [enrollmentId, first]);
  }

  /** received_at journalised with at (contract Tasks_record x-rules, SEC-PARC-39): ids and instants only, never a text. */
  private async traceReception(user: AuthUser, farm: Farm, rowId: string, entry: Row, receivedAt: Date): Promise<void> {
    const at = Date.parse(entry.at as string);
    await this.audit.recordOnFarm(user, farm, {
      entity: 'parcours_task_logs',
      entity_id: rowId,
      action: 'create',
      diff: { entry_id: entry.id, key: entry.key, state: entry.state, at: iso(entry.at as string), received_at: receivedAt.toISOString(), gap_s: Math.round((receivedAt.getTime() - at) / 1000) },
    });
  }

  /** POST parcours-enrollments/{id}/task-entries: idempotent on the entry id (200), 409 PARC-ENTREE-CONFLIT, 422 PARC-REALISATION. */
  async recordEntry(user: AuthUser, enrollmentId: string, dto: TaskEntryDto) {
    const { enr, farm } = await this.enrollmentFor(user, enrollmentId, 'write');
    const found = await this.findEntry(enrollmentId, dto.id);
    if (found) {
      if (!sameEntry(found.entry, dto as unknown as Row)) throw Errors.conflict('Cette saisie existe déjà avec un autre contenu', { rule: 'PARC-ENTREE-CONFLIT', entry_id: dto.id });
      const st = await this.state(enr, farm);
      return occurrenceView(st.gen.occurrences.find((o) => o.key === dto.key)!);
    }
    const judged = await this.judgeEntry(enr, farm, { ...(dto as unknown as Row) });
    if ('reason' in judged) throw reject('PARC-REALISATION', 'Saisie refusée', { reason: judged.reason, key: dto.key });
    const offset = utcOffsetMinutes(judged.st.tz, new Date(dto.at));
    const logDate = logDateOf(judged.entry, offset)!;
    const rowId = await this.storeEntries(user, farm, enrollmentId, logDate, { [dto.id]: judged.entry });
    await this.refreshFirstRealisation(enrollmentId);
    await this.traceReception(user, farm, rowId, judged.entry, new Date());
    return occurrenceView(judged.st.gen.occurrences.find((o) => o.key === dto.key)!);
  }

  // ---- Reports (P-10) -------------------------------------------------------------------------------------------------------------

  async enrollmentReport(user: AuthUser, id: string) {
    const { enr, farm } = await this.enrollmentFor(user, id, 'read');
    const st = await this.state(enr, farm);
    return reportView(st.gen.occurrences, st.policy.grave_delay_days);
  }

  private async farmEnrollments(farmId: string): Promise<Row[]> {
    return this.db.query(
      `SELECT e.*, e.start_date::text AS start_date, e.closed_on::text AS closed_on FROM parcours_enrollments e WHERE e.farm_id = $1 AND e.deleted_at IS NULL ORDER BY e.start_date, e.id`,
      [farmId],
    );
  }

  /** Occurrences of the farm's batches (optionally of one speculation), with the state of each batch. */
  private async farmStates(farm: Farm, speculation?: string): Promise<EnrollmentState[]> {
    const out: EnrollmentState[] = [];
    for (const enr of await this.farmEnrollments(farm.id)) {
      let st: EnrollmentState;
      try {
        st = await this.state(enr, farm);
      } catch (e) {
        if (e instanceof AppError) {
          this.logger.warn(`inscription ${String(enr.id)} ignoree du rapport : ${e.message}`);
          continue;
        }
        throw e;
      }
      if (!speculation || st.doc.speculation === speculation) out.push(st);
    }
    return out;
  }

  async farmReport(user: AuthUser, farmId: string, q: { from: string; to: string; speculation?: string }) {
    if (q.from > q.to) throw Errors.validation({ to: 'avant from' });
    const farm = await this.farmFor(user, farmId, 'write');
    const states = await this.farmStates(farm, q.speculation);
    const occ: Occurrence[] = states.flatMap((s) => s.gen.occurrences.filter((o) => o.due_date >= q.from && o.due_date <= q.to));
    const resolved = await this.params.resolveFarm(farm);
    return reportView(occ, this.policyOf(resolved).grave_delay_days);
  }

  // ---- Baseline and impact (P-8, SEC-PARC-30) ---------------------------------------------------------------------------------------

  baselineView(r: Row): Record<string, unknown> {
    return {
      id: r.id,
      farm_id: r.farm_id,
      speculation: r.speculation,
      production_type: r.production_type ?? null,
      attributes: r.attributes ?? {},
      period_months: r.period_months,
      param_version: r.param_version,
      sync_version: Number(r.sync_version),
    };
  }

  async listBaselines(user: AuthUser, farmId: string) {
    await this.farmFor(user, farmId, 'write');
    const rows: Row[] = await this.db.query(`SELECT * FROM farm_baselines WHERE farm_id = $1 AND deleted_at IS NULL ORDER BY speculation, updated_at DESC, id`, [farmId]);
    return { data: rows.map((r) => this.baselineView(r)) };
  }

  /** `farm_baseline` form of the filiere pack of [speculation] in the farm's stack, as resolved (x-baseline). */
  private async baselineForm(farm: Farm, speculation: string): Promise<{ fields: BaselineField[]; resolved: Resolved } | null> {
    const stack = await this.params.stackFor(farm);
    const resolved = await this.params.resolveFarm(farm);
    for (const p of stack) {
      const specs = Array.isArray(p.doc.speculations) ? (p.doc.speculations as string[]) : [];
      if (p.doc.level !== 'filiere' || !specs.includes(speculation)) continue;
      const own = p.doc.objects.find((o) => o.kind === 'form' && o.applies_to === 'farm_baseline');
      if (!own) continue;
      const form = this.params.get<{ fields?: BaselineField[] }>(resolved, 'form', own.code) ?? (own as { fields?: BaselineField[] });
      return { fields: Array.isArray(form.fields) ? form.fields : [], resolved };
    }
    return null;
  }

  async upsertBaseline(user: AuthUser, farmId: string, dto: BaselineDto, opts: { deviceId?: string } = {}) {
    const farm = await this.farmFor(user, farmId, 'write');
    if (!(farm.speculations ?? []).includes(dto.speculation)) throw Errors.validation({ speculation: "spéculation absente de l'exploitation" });
    const form = await this.baselineForm(farm, dto.speculation);
    if (!form) throw Errors.validation({ speculation: 'aucun formulaire de situation de départ pour cette spéculation' });
    const errors = baselineErrors(form.fields, dto.attributes as Row, farm.currency);
    if (Object.keys(errors).length) throw Errors.validation(errors);
    const existing: Row[] = await this.db.query(`SELECT farm_id FROM farm_baselines WHERE id = $1`, [dto.id]);
    if (existing[0] && existing[0].farm_id !== farmId) throw Errors.conflict('Identifiant déjà utilisé', { existing_id: dto.id });
    const rows: Row[] = await this.db.query(
      `INSERT INTO farm_baselines (id, farm_id, speculation, production_type, attributes, period_months, param_version, created_by, updated_by, client_rev, last_device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET speculation = EXCLUDED.speculation, production_type = EXCLUDED.production_type, attributes = EXCLUDED.attributes,
         period_months = EXCLUDED.period_months, param_version = EXCLUDED.param_version, updated_by = EXCLUDED.updated_by, updated_at = now(),
         client_rev = GREATEST(farm_baselines.client_rev, EXCLUDED.client_rev), last_device_id = COALESCE(EXCLUDED.last_device_id, farm_baselines.last_device_id), deleted_at = NULL
       RETURNING *`,
      [dto.id, farmId, dto.speculation, dto.production_type ?? null, JSON.stringify(dto.attributes), dto.period_months, form.resolved.param_version, user.id, dto.client_rev, opts.deviceId ?? null],
    );
    await this.audit.recordWrite(user, farm, 'farm_baselines', dto.id, !!existing[0]);
    return this.baselineView(rows[0]);
  }

  /**
   * Farm impact (FarmImpactView, P-8): before = the baseline field linked to each indicator of the path, target = the path, now =
   * not measured yet (Q-PARC-BE01-02: no `kpi` value source for a farm), execution = the farm's report for the speculation.
   */
  async farmImpact(user: AuthUser, farmId: string, speculation: string, lang = 'fr') {
    const farm = await this.farmFor(user, farmId, 'write');
    const base: Row[] = await this.db.query(
      `SELECT * FROM farm_baselines WHERE farm_id = $1 AND speculation = $2 AND deleted_at IS NULL ORDER BY updated_at DESC, id LIMIT 1`,
      [farmId, speculation],
    );
    const states = await this.farmStates(farm, speculation);
    const resolved = await this.params.resolveFarm(farm);
    const execution = reportView(states.flatMap((s) => s.gen.occurrences), this.policyOf(resolved).grave_delay_days);
    const doc = states[states.length - 1]?.doc ?? (await this.catalogueItems(farm, { speculation }))[0]?.doc ?? null;
    const form = base[0] ? await this.baselineForm(farm, speculation) : null;
    const attrs = (base[0]?.attributes ?? {}) as Row;
    const indicators = (doc?.kpis ?? []).map((k) => {
      const field = form?.fields.find((f) => f.kpi === k.kpi);
      const raw = field ? attrs[field.code] : undefined;
      const money = field?.type === 'money';
      const before = raw === undefined ? null : money ? raw : typeof raw === 'number' ? raw : null;
      const target = targetOn(k, (doc?.duration_days ?? 1) - 1);
      const now = null;
      return {
        kpi: k.kpi,
        // x-labels: i18n[kpi.code] of the path, else the label of the stack, else the code.
        label: docLabel(doc!, k.code, lang) ?? this.params.label(resolved, k.kpi, lang),
        kind: money ? 'montant' : 'nombre',
        direction: k.direction,
        before,
        now,
        target: money ? null : target,
        evolution: evolution(k.direction, k.tolerance_pct, typeof before === 'number' ? before : null, now).status,
        gap: compare(k.direction, k.tolerance_pct, target, now).status,
        provisional: true,
      };
    });
    return {
      farm_id: farmId,
      speculation,
      baseline_id: (base[0]?.id as string | undefined) ?? null,
      cycles_closed: states.filter((s) => s.enr.status === 'clos').length,
      indicators,
      execution,
      margin_per_subject: null,
    };
  }

  // ---- Synchronisation (x-sync, Q-PARC-11) -----------------------------------------------------------------------------------------

  /** parcours_enrollments by /sync/push: creation as by REST; afterwards only the closing (status, closed_on, close_reason) moves. */
  async enrollmentForSync(user: AuthUser, data: Row, opts: { deviceId: string; clientRev: number }): Promise<string> {
    const errors = dtoErrors(EnrollmentDto, { ...pick(data, ['id', 'subject_type', 'subject_id', 'version_id', 'org_version_id', 'start_date', 'start_day', 'target_date', 'parent_enrollment_id']), client_rev: opts.clientRev });
    if (Object.keys(errors).length) throw Errors.validation(errors);
    const farmId = data.farm_id as string | undefined;
    if (!farmId) throw Errors.validation({ farm_id: 'obligatoire' });
    const existing = await this.enrollmentRow(data.id as string);
    if (existing) {
      if (existing.farm_id !== farmId) throw Errors.conflict('Identifiant déjà utilisé', { existing_id: existing.id });
      for (const k of ['subject_type', 'subject_id', 'version_id', 'start_date', 'start_day'] as const) {
        if (data[k] !== undefined && String(data[k]) !== String(existing[k])) throw Errors.validation({ [k]: 'non modifiable (version : POST /upgrade)' });
      }
    } else {
      await this.createEnrollment(user, farmId, { ...(pick(data, ['id', 'subject_type', 'subject_id', 'version_id', 'org_version_id', 'start_date', 'start_day', 'target_date', 'parent_enrollment_id']) as unknown as EnrollmentDto), client_rev: opts.clientRev }, { deviceId: opts.deviceId });
    }
    if (data.status === 'clos' || data.status === 'abandonne') {
      const c = dtoErrors(CloseDto, { closed_on: data.closed_on, reason: data.close_reason });
      if (Object.keys(c).length) throw Errors.validation(c);
      await this.close(user, data.id as string, { closed_on: data.closed_on as string, reason: data.close_reason as CloseDto['reason'] }, opts);
    }
    return data.id as string;
  }

  /** parcours_adjustments by /sync/push: append only; a refused entry is stored (outcome `refuse`) and acknowledged with its outcome. */
  async adjustmentForSync(user: AuthUser, data: Row, opts: { deviceId: string; clientRev: number }): Promise<string> {
    const body = pick(data, ['id', 'type', 'at', 'device_id', ...['code', 'value', 'date', 'task', 'before_days', 'after_days', 'target']]);
    const payload = (data.payload ?? {}) as Row;
    const merged = { ...pick(payload, ['code', 'value', 'date', 'task', 'before_days', 'after_days', 'target']), ...body, at: iso(data.at as string) ?? data.at };
    const errors = dtoErrors(AdjustmentDto, merged);
    if (Object.keys(errors).length) throw Errors.validation(errors);
    if (!data.enrollment_id) throw Errors.validation({ enrollment_id: 'obligatoire' });
    const enr = await this.enrollmentRow(data.enrollment_id as string);
    if (!enr || (data.farm_id && data.farm_id !== enr.farm_id)) throw Errors.validation({ enrollment_id: 'inscription introuvable dans cette exploitation' });
    await this.appendAdjustment(user, enr.id as string, merged as unknown as AdjustmentDto, opts);
    return data.id as string;
  }

  /**
   * parcours_task_logs by /sync/push (B4): id recomputed and checked (422 PARC-ID-LIGNE); entries UNIONED by id, an entry already
   * stored keeps its content (conflict journalised), an entry the engine refuses is not stored (server state returned).
   */
  async taskLogForSync(user: AuthUser, data: Row, opts: { deviceId: string; clientRev: number }): Promise<string> {
    const enrollmentId = data.enrollment_id as string | undefined;
    const logDate = data.log_date as string | undefined;
    if (!enrollmentId || !logDate || parcoursDay(logDate) === null) throw Errors.validation({ log_date: 'obligatoire (AAAA-MM-JJ)', enrollment_id: 'obligatoire' });
    if (data.id !== taskLogId(enrollmentId, logDate)) throw reject('PARC-ID-LIGNE', "Identifiant de ligne différent de l'UUID v5 de (inscription, jour)", { expected_id: taskLogId(enrollmentId, logDate) });
    const { enr, farm } = await this.enrollmentFor(user, enrollmentId, 'write');
    if (data.farm_id && data.farm_id !== farm.id) throw Errors.validation({ farm_id: "différent de la ferme de l'inscription" });
    const incoming = data.entries && typeof data.entries === 'object' && !Array.isArray(data.entries) ? (data.entries as Record<string, unknown>) : {};
    if (Object.keys(incoming).length > 2000) throw Errors.validation({ entries: '2000 entrées au plus' });
    const keep: Record<string, Row> = {};
    const pending: Row[] = [];
    const ordered = Object.entries(incoming).sort(([a, x], [b, y]) => {
      const ax = String((x as Row)?.at ?? '');
      const by = String((y as Row)?.at ?? '');
      return ax < by ? -1 : ax > by ? 1 : a < b ? -1 : a > b ? 1 : 0;
    });
    for (const [key, raw] of ordered) {
      const e = raw as Row;
      if (Object.keys(dtoErrors(TaskEntryDto, e)).length || e.id !== key) {
        this.logger.warn(`entree ${key} de ${String(data.id)} ignoree : forme invalide`);
        continue;
      }
      const found = await this.findEntry(enrollmentId, key);
      if (found) {
        if (!sameEntry(found.entry, e)) await this.audit.recordOnFarm(user, farm, { entity: 'parcours_task_logs', entity_id: found.row_id, action: 'conflict_merge', diff: { entry_id: key } });
        continue;
      }
      const judged = await this.judgeEntry(enr, farm, e, pending);
      if ('reason' in judged) {
        this.logger.warn(`entree ${key} de ${String(data.id)} refusee : ${judged.reason}`);
        continue;
      }
      keep[key] = judged.entry;
      pending.push(judged.entry);
    }
    const rowId = await this.storeEntries(user, farm, enrollmentId, logDate, keep, { ...opts, rowId: data.id as string });
    if (Object.keys(keep).length) {
      await this.refreshFirstRealisation(enrollmentId);
      const now = new Date();
      for (const e of Object.values(keep)) await this.traceReception(user, farm, rowId, e, now);
    }
    return rowId;
  }

  /** farm_baselines by /sync/push: same checks as the REST route. */
  async baselineForSync(user: AuthUser, data: Row, opts: { deviceId: string; clientRev: number }): Promise<string> {
    const body: Row = { ...pick(data, ['id', 'speculation', 'production_type', 'attributes', 'period_months']), client_rev: opts.clientRev };
    if (body.production_type === null) delete body.production_type;
    const errors = dtoErrors(BaselineDto, body);
    if (Object.keys(errors).length) throw Errors.validation(errors);
    if (!data.farm_id) throw Errors.validation({ farm_id: 'obligatoire' });
    await this.upsertBaseline(user, data.farm_id as string, body as unknown as BaselineDto, { deviceId: opts.deviceId });
    return data.id as string;
  }
}

function pick(o: Row, keys: string[]): Row {
  const out: Row = {};
  for (const k of keys) if (o[k] !== undefined) out[k] = o[k];
  return out;
}

function sortKeys(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v === null || typeof v !== 'object') return v;
  return Object.fromEntries(Object.keys(v as Row).sort().map((k) => [k, sortKeys((v as Row)[k])]));
}
