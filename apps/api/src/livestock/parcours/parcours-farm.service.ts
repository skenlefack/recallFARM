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
import { evaluate } from '../../params/expr';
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
  parcoursDate,
  parcoursDay,
  previewStartDate,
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
  DEFAULT_TRACKING_POLICY,
  docLabel,
  envelopeOf,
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
type JRow = Row & { at: string | null; id: string };
type Need = 'read' | 'write';
type DocInfo = { doc: ParcoursDoc; top: VersionRow; global: VersionRow; overlay: VersionRow | null; stamp: string };

/** Table of each subject type of the code (ENGINES.md §4): the path names the type, never a species. */
const SUBJECT_TABLE: Record<string, string> = { batch: 'batches', dog: 'dogs', animal: 'animals' };

const VERSION_SELECT = `SELECT v.id, v.parcours_id, p.code, p.level, p.organisation_id, p.speculation, p.subject_type, p.mode, p.title, p.derived_from,
  v.version, v.status, v.suspended, v.content, v.content_hash, v.signature, v.attestation, v.upgrade
  FROM parcours_versions v JOIN parcours p ON p.id = v.parcours_id`;

const ENROLLMENT_SELECT = `SELECT e.*, e.start_date::text AS start_date, e.closed_on::text AS closed_on FROM parcours_enrollments e`;

/** Advisory lock space of the breeding paths (ADR-013 R2, two int4 form; registration asked to the architect in requests.md). */
export const ADVISORY_SPACE_PARCOURS = 4;
/** An entry dated later than its reception plus this margin (phone clock ahead) is refused (review point 5). */
export const FUTURE_AT_MARGIN_MS = 10 * 60 * 1000;
/** Entries of one pushed task-log row judged at once (review A1: the judgement is per entry, bounded; contract alignment asked). */
export const MAX_ENTRIES_PER_ROW = 200;
/** Window of the closed enrollments whose kpi_finals make FarmImpactView.now (x-impact). */
const IMPACT_MONTHS = 12;

/** What is read from the database once per enrollment and request; everything after is computed in memory. */
export interface EnrollmentCtx {
  enr: Row;
  farm: Farm;
  d: DocInfo;
  tz: string;
  policy: FarmTrackingPolicy;
  mandatory: string[];
  /** Rows of parcours_task_logs, and where each stored entry sits (one read per request, review point 7). */
  rows: Array<{ id: string; log_date: string; entries: Record<string, unknown> }>;
  stored: Map<string, { row_id: string; entry: Row }>;
  /** Stored entries, flat, remapped after a version switch (orphans apart, §9.6 bis). */
  entries: Row[];
  orphans: string[];
  /** Accepted journal in replay order, each entry with its own reception instant (A6). */
  journal: JRow[];
}

/** Engines' inputs and outputs for an enrollment. */
export interface EnrollmentState extends EnrollmentCtx {
  doc: ParcoursDoc;
  top: VersionRow;
  global: VersionRow;
  overlay: VersionRow | null;
  adj: FarmAdjustments;
  gen: GenerateResult;
  today: string;
  currency: string;
}

const reject = (rule: string, message: string, details: Record<string, unknown> = {}): AppError => Errors.business(rule, message, details);

/**
 * Farm side of the breeding paths (BE-PARC-01, contract parcours.openapi.json 0.2.x). Role AND scope: the farm must be visible to
 * the caller (owner, member of its Structure, agent of its farmer_scope, designated vétérinaire), otherwise 404 as for an unknown
 * farm; a visible farm without the right for the action: 403 PARC-ROLE. The engine of ENGINES.md §9 judges everything at reception;
 * the adjusted state is NEVER stored nor taken from a client: it is always recomputed by replaying the journal (security rule).
 */
@Injectable()
export class ParcoursFarmService {
  private readonly logger = new Logger('ParcoursFarm');
  /** Columns found present (cached once true: a migration adds columns, never removes them while the process runs). */
  private readonly columns = new Set<string>();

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

  /** One transaction, serialised per enrollment (concurrent replays of the same entry: one write, the other reads it back). */
  private locked<T>(enrollmentId: string, fn: () => Promise<T>): Promise<T> {
    return this.audit.atomic(async () => {
      await this.db.query(`SELECT pg_advisory_xact_lock($1, hashtext($2))`, [ADVISORY_SPACE_PARCOURS, `enrollment:${enrollmentId}`]);
      return fn();
    });
  }

  // ---- Access --------------------------------------------------------------------------------------------------------------

  /** Visible farm (404 otherwise, SEC-PARC-02); `write` = owner, org manager or agent in scope (403 PARC-ROLE for the vétérinaire). */
  async farmFor(user: AuthUser, farmId: string, need: Need): Promise<Farm> {
    const farm = await this.db.getRepository(Farm).findOne({ where: { id: farmId } });
    if (!farm || !(await this.access.canAccessFarm(user, farm, 'read'))) throw Errors.notFound('Exploitation');
    if (need === 'write' && !(await this.access.canAccessFarm(user, farm, 'write'))) {
      throw new AppError('FORBIDDEN', 'Votre rôle ne permet pas cette action sur les parcours de cette exploitation', { details: { rule: 'PARC-ROLE' } });
    }
    return farm;
  }

  private async enrollmentRow(id: string): Promise<Row | null> {
    const rows: Row[] = await this.db.query(`${ENROLLMENT_SELECT} WHERE e.id = $1 AND e.deleted_at IS NULL`, [id]);
    return rows[0] ?? null;
  }

  async enrollmentFor(user: AuthUser, id: string, need: Need): Promise<{ enr: Row; farm: Farm }> {
    const enr = await this.enrollmentRow(id);
    if (!enr) throw Errors.notFound('Inscription');
    return { enr, farm: await this.farmFor(user, enr.farm_id as string, need) };
  }

  /** Are these columns of parcours_enrollments present (DI-PARC-01 adds them; review point 3: schema of the connection only)? */
  async hasColumns(...names: string[]): Promise<boolean> {
    const key = names.join(',');
    if (this.columns.has(key)) return true;
    const r: Array<{ n: number }> = await this.db.query(
      `SELECT count(*)::int AS n FROM information_schema.columns
        WHERE table_schema = current_schema() AND table_name = 'parcours_enrollments' AND column_name = ANY($1)`,
      [names],
    );
    const ok = r[0].n === names.length;
    if (ok) this.columns.add(key);
    return ok;
  }
  private hasSwitchColumns(): Promise<boolean> {
    return this.hasColumns('switched_at', 'switched_from_version_id', 'switched_from_org_version_id');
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

  private countryPrices(resolved: Resolved, code: string): CountryPrices | null {
    const o = this.params.get<{ code: string; prices?: unknown }>(resolved, 'parcours_prices', code);
    if (!o || o.prices === null || typeof o.prices !== 'object') return null;
    return { code, prices: o.prices as Record<string, number> };
  }

  async catalogue(user: AuthUser, farmId: string, filter: { speculation?: string; subject_type?: 'batch' | 'dog' | 'animal' }, lang = 'fr') {
    const farm = await this.farmFor(user, farmId, 'write');
    const items = await this.catalogueItems(farm, filter);
    const resolved = await this.params.resolveFarm(farm);
    const countryCurrency = (await this.params.countryPack(farm.country))?.currency ?? null;
    return { data: items.map((it) => catalogueEntry(it, { currency: farm.currency, countryPrices: this.countryPrices(resolved, it.code), countryCurrency, lang })) };
  }

  /** Versions served to a farm, each with the global version its overlay applies to (base of the envelope, x-signature.surcharge). */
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
      if (g && !out.has(g.id) && !hasPendingMark(g.content)) out.set(g.id, { v: g, base: null, reason: 'lot_en_cours' });
      const o = p.org_version_id ? byId.get(p.org_version_id) : undefined;
      if (o && !out.has(o.id) && !hasPendingMark(o.content)) out.set(o.id, { v: o, base: g ?? null, reason: 'lot_en_cours' });
    }
    return out;
  }

  /**
   * x-signature: Ed25519 (KeysService.signPack) of the canonical JSON of the COMPLETE envelope. The column set at publication
   * (MP-PARC-04) is served when present; otherwise it is recomputed, identical (Ed25519 is deterministic).
   */
  envelopeSignature(v: VersionRow, envelope: Record<string, unknown>): string {
    return v.signature ?? this.keys.signPack(envelope).signature;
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
          signature: this.envelopeSignature(v, env),
          status: v.status as 'publie' | 'archive',
          suspended: v.suspended,
          reason,
        };
      })
      .sort((a, b) => (a.stamp < b.stamp ? -1 : a.stamp > b.stamp ? 1 : a.version_id < b.version_id ? -1 : 1));
    // Q-PARC-19, Q-PARC-BE01-05: the phone dates its entries with the country's offset received here (ENGINES.md §9.4).
    return { entries, utc_offset_minutes: utcOffsetMinutes(tz, new Date()), timezone: tz };
  }

  async document(user: AuthUser, farmId: string, versionId: string) {
    const farm = await this.farmFor(user, farmId, 'write');
    const found = (await this.manifestVersions(farm)).get(versionId);
    // A version outside the farm's manifest (another Structure, a draft, unknown): 404, never a hint (SEC-PARC-06).
    if (!found) throw Errors.notFound('Parcours');
    const envelope = envelopeOf(found.v, found.base);
    return { envelope, signature: this.envelopeSignature(found.v, envelope) };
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

  /** Document in force for an enrollment: pinned versions, Structure locks judged at reception (SEC-PARC-27, 41). */
  async enrollmentDoc(enr: Row, farm: Farm, ids?: { version_id: string; org_version_id: string | null }, org?: string | null): Promise<DocInfo> {
    const vid = ids?.version_id ?? (enr.version_id as string);
    const oid = ids ? ids.org_version_id : ((enr.org_version_id as string | null) ?? null);
    const byId = await this.versionsById([vid, ...(oid ? [oid] : [])]);
    const global = byId.get(vid);
    const overlay = oid ? (byId.get(oid) ?? null) : null;
    if (!global || (oid && !overlay)) throw reject('PARC-INVALIDE', 'Version du parcours introuvable');
    const active = org === undefined ? await this.activeOrg(farm) : org;
    const member = active !== null && (overlay ? overlay.organisation_id === active : global.level === 'global');
    let current: Record<string, unknown> | null = null;
    if (member && global.level === 'global') {
      const cur = await this.versionsWhere(`v.status = 'publie' AND p.level = 'org' AND p.organisation_id = $1 AND p.code = $2 AND p.mode = 'surcharge'`, [active, global.code]);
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

  /** Accepted journals of several enrollments, each entry with its stored reception instant (replayed: R1, A6). */
  private async acceptedJournals(ids: string[]): Promise<Map<string, JRow[]>> {
    const rows: Array<{ enrollment_id: string; id: string; type: string; at: Date; received_at: Date; payload: Record<string, unknown> }> = ids.length
      ? await this.db.query(
          `SELECT enrollment_id, id, type, at, received_at, payload FROM parcours_adjustments
            WHERE enrollment_id = ANY($1::uuid[]) AND outcome = 'accepte' AND deleted_at IS NULL ORDER BY at, id`,
          [ids],
        )
      : [];
    const out = new Map<string, JRow[]>(ids.map((i) => [i, []]));
    for (const r of rows) out.get(r.enrollment_id)!.push(journalEntry(r) as JRow);
    for (const [k, v] of out) out.set(k, orderJournal(v));
    return out;
  }

  private adjustCtx(c: { enr: Row; farm: Farm; tz: string; policy: FarmTrackingPolicy }, entries: Row[] | null, now: Date, receivedAt?: string): AdjustContext {
    return {
      currency: c.farm.currency,
      start_date: c.enr.start_date as string,
      start_day: c.enr.start_day as number,
      // Without the entries (list views), the stored first realisation (derived from them at each write).
      first_realisation_at: entries ? firstRealisationAt(entries) : iso((c.enr.first_realisation_at as Date | null) ?? null),
      utc_offset_minutes: utcOffsetMinutes(c.tz, now),
      max_personal_tasks: c.policy.max_personal_tasks,
      max_backdate_days: MAX_BACKDATE_DAYS,
      ...(receivedAt ? { received_at: receivedAt } : {}),
    };
  }

  /** Loads everything an enrollment needs (database), once per request. */
  async loadCtx(enr: Row, farm: Farm, opts: { d?: DocInfo } = {}): Promise<EnrollmentCtx> {
    const d = opts.d ?? (await this.enrollmentDoc(enr, farm));
    const resolved = await this.params.resolveFarm(farm);
    const tz = await this.params.countryTimezone(farm.country);
    const policy = this.policyOf(resolved);
    const species = (d.doc.subject as { species?: string } | undefined)?.species;
    const mandatory = species ? mandatoryDiseases(this.params.protocols(resolved, species, typeof d.doc.production_type === 'string' ? d.doc.production_type : null) as unknown as Row[]) : [];
    const rows = await this.taskRows(enr.id as string);
    const stored = new Map<string, { row_id: string; entry: Row }>();
    for (const r of rows) for (const [k, e] of Object.entries(r.entries ?? {})) stored.set(k, { row_id: r.id, entry: e as Row });
    const remap = await this.remapped(enr, farm, d, flattenEntries(rows));
    const journal = (await this.acceptedJournals([enr.id as string])).get(enr.id as string)!;
    return { enr, farm, d, tz, policy, mandatory, rows, stored, entries: remap.entries, orphans: remap.orphans, journal };
  }

  /** Pure: replays the journal (§9.4) and generates the occurrences (§9.6). [extraEntries]: judged, not stored yet. */
  compute(c: EnrollmentCtx, opts: { now?: Date; journal?: JRow[]; extraEntries?: Row[]; receivedAt?: string } = {}): EnrollmentState {
    const now = opts.now ?? new Date();
    const today = todayIn(c.tz, now);
    const entries = [...c.entries, ...(opts.extraEntries ?? [])];
    // canonicalJournal before every call to the engine (at to the millisecond, then id).
    const journal = orderJournal(opts.journal ?? c.journal);
    const adj = applyFarmAdjustments(c.d.doc, this.adjustCtx(c, entries, now, opts.receivedAt), journal);
    if (!adj.ok) throw reject('PARC-INVALIDE', `Parcours non calculable (${adj.error})`);
    const gen = generateTasks(c.d.doc, { start_date: adj.start_date, start_day: c.enr.start_day, closed_on: c.enr.closed_on ?? null }, adj, entries, {
      today,
      optional_statuses: c.policy.optional_statuses,
      suspended: c.d.top.suspended || c.d.global.suspended,
      utc_offset_minutes: utcOffsetMinutes(c.tz, now),
      max_backdate_days: MAX_BACKDATE_DAYS,
      mandatory_diseases: c.mandatory,
    });
    if (!gen.ok) throw reject('PARC-INVALIDE', `Taches non calculables (${gen.error})`);
    // Entries left without an occurrence by a version switch: kept apart, named in `orphans`, never lost (§9.6 bis).
    for (const k of c.orphans) if (!gen.orphans.includes(k)) gen.orphans.push(k);
    return { ...c, entries, journal, doc: c.d.doc, top: c.d.top, global: c.d.global, overlay: c.d.overlay, adj, gen, today, currency: c.farm.currency };
  }

  async state(enr: Row, farm: Farm): Promise<EnrollmentState> {
    return this.compute(await this.loadCtx(enr, farm));
  }

  /** §9.6 bis: entries entered before the last version switch are attached by code and day of the path; orphans apart. */
  private async remapped(enr: Row, farm: Farm, d: DocInfo, entries: Row[]): Promise<{ entries: Row[]; orphans: string[] }> {
    if (!enr.switched_at || !enr.switched_from_version_id) return { entries, orphans: [] };
    try {
      const old = await this.enrollmentDoc(enr, farm, { version_id: enr.switched_from_version_id as string, org_version_id: (enr.switched_from_org_version_id as string | null) ?? null });
      const r = remapEntries(old.doc, d.doc, { start_date: enr.start_date, start_day: enr.start_day }, null, null, entries, iso(enr.switched_at as Date)!);
      if (!r.ok) return { entries, orphans: [] };
      return { entries: r.entries as Row[], orphans: r.orphans };
    } catch (e) {
      if (e instanceof AppError) return { entries, orphans: [] }; // previous version unreadable: entries stay as they are (never lost)
      throw e;
    }
  }

  // ---- Enrollments -----------------------------------------------------------------------------------------------------------

  /** Offer of a newer version (review point 9): never a suspended or marked version, nor the path of a Structure the farm left. */
  private offerFor(global: VersionRow, siblings: VersionRow[], activeOrg: string | null) {
    if (global.level === 'org' && global.organisation_id !== activeOrg) return null;
    return upgradeOffer(global, siblings.filter((v) => !v.suspended && !hasPendingMark(v.content)), compareSemver);
  }

  view(enr: Row, extra: { effective?: string; offer?: Record<string, unknown> | null } = {}): Record<string, unknown> {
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
      ...(extra.effective ? { effective_start_date: extra.effective } : {}),
      status: enr.status,
      closed_on: enr.closed_on ?? null,
      close_reason: enr.close_reason ?? null,
      upgrade_offer: extra.offer ?? null,
      parent_enrollment_id: enr.parent_enrollment_id ?? null,
      switched_from_version_id: (enr.switched_from_version_id as string | undefined) ?? null,
      switched_from_org_version_id: (enr.switched_from_org_version_id as string | undefined) ?? null,
      kpi_finals: (enr.kpi_finals as Record<string, number | null> | undefined) ?? null,
      switched_at: iso((enr.switched_at as Date | undefined) ?? null),
      first_realisation_at: iso(enr.first_realisation_at as Date | null),
      sync_version: Number(enr.sync_version),
      updated_at: iso(enr.updated_at as Date),
    };
  }

  /**
   * Views of several enrollments WITHOUT their task state (review point 7): effective start date by replaying the journal only
   * (stored first realisation), offers from the published siblings; documents, journals and siblings read once per call.
   */
  async views(enrs: Row[], farm: Farm): Promise<Record<string, unknown>[]> {
    const org = await this.activeOrg(farm);
    const resolved = await this.params.resolveFarm(farm);
    const tz = await this.params.countryTimezone(farm.country);
    const policy = this.policyOf(resolved);
    const journals = await this.acceptedJournals(enrs.map((e) => e.id as string));
    const docs = new Map<string, DocInfo | null>();
    const siblings = new Map<string, VersionRow[]>();
    const out: Record<string, unknown>[] = [];
    for (const enr of enrs) {
      const k = `${String(enr.version_id)}|${String(enr.org_version_id ?? '')}`;
      if (!docs.has(k)) {
        try {
          docs.set(k, await this.enrollmentDoc(enr, farm, undefined, org));
        } catch (e) {
          if (!(e instanceof AppError)) throw e;
          docs.set(k, null);
        }
      }
      const d = docs.get(k);
      if (!d) {
        out.push(this.view(enr));
        continue;
      }
      const adj = applyFarmAdjustments(d.doc, this.adjustCtx({ enr, farm, tz, policy }, null, new Date()), journals.get(enr.id as string));
      let offer: Record<string, unknown> | null = null;
      if (enr.status === 'en_cours') {
        if (!siblings.has(d.global.parcours_id)) siblings.set(d.global.parcours_id, await this.versionsWhere(`v.parcours_id = $1 AND v.status = 'publie'`, [d.global.parcours_id]));
        offer = this.offerFor(d.global, siblings.get(d.global.parcours_id)!, org);
      }
      out.push(this.view(enr, { effective: adj.ok ? adj.start_date : undefined, offer }));
    }
    return out;
  }

  async enrollmentView(enr: Row, farm: Farm): Promise<Record<string, unknown>> {
    return (await this.views([enr], farm))[0];
  }

  async listEnrollments(user: AuthUser, farmId: string, q: { subject_type?: string; subject_id?: string; status?: string; limit?: number; cursor?: string }) {
    const farm = await this.farmFor(user, farmId, 'write');
    const limit = q.limit ?? 50;
    const offset = decodeCursor(q.cursor);
    const rows: Row[] = await this.db.query(
      `${ENROLLMENT_SELECT}
        WHERE e.farm_id = $1 AND e.deleted_at IS NULL AND ($2::text IS NULL OR e.subject_type = $2) AND ($3::uuid IS NULL OR e.subject_id = $3)
          AND ($4::text IS NULL OR e.status = $4)
        ORDER BY e.start_date DESC, e.id OFFSET $5 LIMIT $6`,
      [farmId, q.subject_type ?? null, q.subject_id ?? null, q.status ?? null, offset, limit + 1],
    );
    return { data: await this.views(rows.slice(0, limit), farm), next_cursor: rows.length > limit ? encodeCursor(offset + limit) : null };
  }

  async getEnrollment(user: AuthUser, id: string) {
    const { enr, farm } = await this.enrollmentFor(user, id, 'read');
    return this.enrollmentView(enr, farm);
  }

  /**
   * POST farms/{farmId}/parcours-enrollments, idempotent on the client id (200 for a replay, also a concurrent one). Rules
   * (x-rules): a published version of the farm's catalogue at reception, the subject type of the path, several active
   * enrollments per subject allowed.
   */
  async createEnrollment(user: AuthUser, farmId: string, dto: EnrollmentDto, opts: { deviceId?: string } = {}): Promise<{ created: boolean; enr: Row; farm: Farm }> {
    const farm = await this.farmFor(user, farmId, 'write');
    const replay = async (): Promise<{ created: boolean; enr: Row; farm: Farm } | null> => {
      const existing: Row[] = await this.db.query(`SELECT id, farm_id, deleted_at FROM parcours_enrollments WHERE id = $1`, [dto.id]);
      if (!existing[0]) return null;
      if (existing[0].farm_id !== farmId) throw Errors.conflict('Identifiant déjà utilisé', { existing_id: dto.id });
      if (existing[0].deleted_at) throw Errors.conflict('Cette inscription a été supprimée', { rule: 'DELETED' });
      return { created: false, enr: (await this.enrollmentRow(dto.id))!, farm };
    };
    const first = await replay();
    if (first) return first;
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
    // Inserted meanwhile by a concurrent request: the same checks as a replay (another farm: 409).
    if (!inserted.length) return (await replay())!;
    await this.audit.recordWrite(user, farm, 'parcours_enrollments', dto.id, false);
    return { created: true, enr: (await this.enrollmentRow(dto.id))!, farm };
  }

  /**
   * Final value of each indicator of the path at closing (x-impact, Q-PARC-BE01-02): the `kpi` object of the stack named by the
   * path's indicator, evaluated by the expression engine on the subject as it stands; null when the object or a value is missing.
   * Keyed by the indicator of the stack (`kpi`), comparable across paths.
   */
  async kpiFinals(enr: Row, farm: Farm, doc: ParcoursDoc, closedOn: string): Promise<Record<string, number | null> | null> {
    const kpis = doc.kpis ?? [];
    if (!kpis.length) return null;
    const table = SUBJECT_TABLE[enr.subject_type as string];
    const rows: Row[] = await this.db.query(`SELECT * FROM ${table} WHERE id = $1`, [enr.subject_id]);
    const s = rows[0];
    if (!s) return null;
    const subject: Row = { ...((s.attributes as Row | null) ?? {}), ...s };
    if (enr.subject_type === 'batch') {
      const feed: Array<{ feed: number | null }> = await this.db.query(
        `SELECT sum(feed_kg)::float AS feed FROM daily_logs WHERE subject_type = 'batch' AND subject_id = $1 AND deleted_at IS NULL`,
        [enr.subject_id],
      );
      Object.assign(subject, { cumulative_mortality: s.mortality_total, cumulative_feed_kg: feed[0]?.feed ?? 0 });
    }
    const resolved = await this.params.resolveFarm(farm);
    const out: Record<string, number | null> = {};
    for (const k of kpis) {
      const obj = this.params.get<{ expr?: string }>(resolved, 'kpi', k.kpi);
      // A period indicator (`log.`) has no final value on a closed subject.
      if (!obj?.expr || obj.expr.includes('log.')) {
        out[k.kpi] = null;
        continue;
      }
      const r = evaluate(obj.expr, { subject, now: closedOn });
      out[k.kpi] = r.ok && typeof r.value === 'number' && Number.isFinite(r.value) ? r.value : null;
    }
    return out;
  }

  /**
   * Close the batch on this path: open occurrences whose window ends on or after the closing date become `sans_objet` (engine).
   * [status]: `abandonne` when the farm says so (synchronisation, review point 10), else `clos`. kpi_finals written at closing.
   */
  async close(user: AuthUser, id: string, dto: CloseDto, opts: { deviceId?: string; clientRev?: number; status?: 'clos' | 'abandonne' } = {}) {
    const { enr, farm } = await this.enrollmentFor(user, id, 'write');
    const status = opts.status ?? 'clos';
    if (enr.status !== 'en_cours') {
      if (enr.closed_on === dto.closed_on && enr.close_reason === dto.reason) return this.enrollmentView(enr, farm);
      // Never requalify the occurrences of a closed batch (SEC-PARC-39).
      throw Errors.validation({ closed_on: 'ce lot est déjà clos' });
    }
    const tz = await this.params.countryTimezone(farm.country);
    if (dto.closed_on > addDays(todayIn(tz), FUTURE_TOLERANCE_DAYS)) throw Errors.validation({ closed_on: 'date dans le futur' });
    if ((parcoursDay(dto.closed_on) as number) < (parcoursDay(enr.start_date) as number) - (enr.start_day as number)) throw Errors.validation({ closed_on: 'avant le démarrage du lot' });
    const withKpi = await this.hasColumns('kpi_finals');
    let finals: Record<string, number | null> | null = null;
    if (withKpi) {
      try {
        finals = await this.kpiFinals(enr, farm, (await this.enrollmentDoc(enr, farm)).doc, dto.closed_on);
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
      }
    }
    await this.db.query(
      `UPDATE parcours_enrollments SET status = $7, closed_on = $2, close_reason = $3, updated_by = $4, updated_at = now(),
         last_device_id = CASE WHEN $5::int >= client_rev THEN COALESCE($6, last_device_id) ELSE last_device_id END,
         client_rev = GREATEST(client_rev, $5)${withKpi ? ', kpi_finals = $8' : ''} WHERE id = $1`,
      [id, dto.closed_on, dto.reason, user.id, opts.clientRev ?? 0, opts.deviceId ?? null, status, ...(withKpi ? [finals === null ? null : JSON.stringify(finals)] : [])],
    );
    await this.audit.recordWrite(user, farm, 'parcours_enrollments', id, true);
    return this.enrollmentView((await this.enrollmentRow(id))!, farm);
  }

  /** Switches an enrollment to [next] (journal replayed, refusals returned, journal unchanged). Needs the switch columns. */
  private async switchTo(actor: AuthUser | null, farm: Farm, enr: Row, c: EnrollmentCtx, next: VersionRow): Promise<{ id: string; reason: string }[]> {
    const keepOverlay = c.d.overlay && resolvedDoc(next.content, c.d.overlay.content)?.base_incompatible === false ? c.d.overlay.id : null;
    const target = await this.enrollmentDoc(enr, farm, { version_id: next.id, org_version_id: keepOverlay });
    const replay = applyFarmAdjustments(target.doc, this.adjustCtx(c, c.entries, new Date()), orderJournal(c.journal));
    const rejected = replay.ok ? replay.rejected : [{ id: '*', reason: replay.error }];
    await this.db.query(
      `UPDATE parcours_enrollments SET version_id = $2, org_version_id = $3, stamp = $4, updated_by = $5, updated_at = now(),
         switched_at = now(), switched_from_version_id = $6, switched_from_org_version_id = $7 WHERE id = $1`,
      [enr.id, next.id, keepOverlay, target.stamp, actor?.id ?? null, enr.version_id, enr.org_version_id ?? null],
    );
    const diff = { from_version_id: enr.version_id, to_version_id: next.id, rejected: rejected.length };
    if (actor) await this.audit.recordOnFarm(actor, farm, { entity: 'parcours_enrollments', entity_id: enr.id as string, action: 'update', diff });
    else await this.audit.record({ entity: 'parcours_enrollments', entity_id: enr.id as string, action: 'update', actor: null, diff });
    return rejected;
  }

  /** Accept the proposed version (ADR-023 point 11). Idempotent (already on it: 200). 409 while the switch columns are missing. */
  async upgrade(user: AuthUser, id: string, versionId: string) {
    const { enr, farm } = await this.enrollmentFor(user, id, 'write');
    // Review point 3: without switched_* the realisations could not be attached again (§9.6 bis): no switch at all.
    if (!(await this.hasSwitchColumns())) throw Errors.conflict('La bascule de version arrive bientôt', { rule: 'PARC-BASCULE-INDISPONIBLE' });
    if (enr.version_id === versionId) return { enrollment: await this.enrollmentView(enr, farm), rejected: [] };
    return this.locked(id, async () => {
      // Review A5: the enrollment is read again under the lock (a concurrent switch or closing).
      const enr = (await this.enrollmentRow(id)) ?? (() => { throw Errors.notFound('Inscription'); })();
      if (enr.version_id === versionId) return { enrollment: await this.enrollmentView(enr, farm), rejected: [] };
      const c = enr.status === 'en_cours' ? await this.loadCtx(enr, farm) : null;
      const siblings = c ? await this.versionsWhere(`v.parcours_id = $1 AND v.status = 'publie'`, [c.d.global.parcours_id]) : [];
      const offer = c ? this.offerFor(c.d.global, siblings, await this.activeOrg(farm)) : null;
      if (!c || !offer || offer.version_id !== versionId) throw reject('PARC-PAS-DE-PROPOSITION', 'Aucune nouvelle version proposée pour ce lot', { version_id: versionId });
      const rejected = await this.switchTo(user, farm, enr, c, siblings.find((v) => v.id === versionId)!);
      return { enrollment: await this.enrollmentView((await this.enrollmentRow(id))!, farm), rejected };
    });
  }

  /**
   * `imposee_sanitaire` (Q-PARC-BE01-07, decided): SERVER processing just after the publication of [versionId]: every open
   * enrollment of an earlier version of the same path switches (switched_at = now, journal replayed). Called by the publication
   * (MP-PARC-04, requests.md). Returns the number of enrollments switched; 0 while the switch columns are missing.
   */
  async imposeSanitaryUpgrade(versionId: string): Promise<number> {
    const [next] = await this.versionsWhere(`v.id = $1 AND v.status = 'publie'`, [versionId]);
    if (!next || next.upgrade !== 'imposee_sanitaire' || next.suspended || hasPendingMark(next.content)) return 0;
    if (!(await this.hasSwitchColumns())) {
      this.logger.error(`bascule imposee de ${versionId} impossible : colonnes switched_* absentes (DI-PARC-01)`);
      return 0;
    }
    const enrs: Row[] = await this.db.query(
      `${ENROLLMENT_SELECT} JOIN parcours_versions v ON v.id = e.version_id
        WHERE v.parcours_id = $1 AND e.version_id <> $2 AND e.status = 'en_cours' AND e.deleted_at IS NULL`,
      [next.parcours_id, next.id],
    );
    let n = 0;
    for (const enr of enrs) {
      const farm = await this.db.getRepository(Farm).findOne({ where: { id: enr.farm_id as string } });
      if (!farm) continue;
      await this.locked(enr.id as string, async () => {
        const fresh = await this.enrollmentRow(enr.id as string);
        if (!fresh || fresh.status !== 'en_cours' || fresh.version_id === next.id) return;
        const c = await this.loadCtx(fresh, farm);
        if (compareSemver(next.version, c.d.global.version) <= 0) return;
        await this.switchTo(null, farm, fresh, c, next);
        n++;
      });
    }
    return n;
  }

  /** POST start-date-preview (D-17 P-14, ENGINES.md §9.4 bis): what a move of the start date would close, or its refusal; no write. */
  async startDatePreview(user: AuthUser, id: string, body: { date: string; at?: string }) {
    const { enr, farm } = await this.enrollmentFor(user, id, 'write');
    const c = await this.loadCtx(enr, farm);
    const now = new Date();
    const at = body.at ?? now.toISOString();
    const p = previewStartDate(c.d.doc, this.adjustCtx(c, c.entries, now, now.toISOString()), orderJournal(c.journal), { date: body.date, at });
    if (!p.ok) throw reject('PARC-INVALIDE', `Apercu non calculable (${p.error})`);
    return p.accepted ? { accepted: true, reason: null, closing: p.closing } : { accepted: false, reason: p.reason, closing: [] };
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

  private sameAdjustment(e: Row, enrollmentId: string, dto: AdjustmentDto, payload: Row): boolean {
    return e.enrollment_id === enrollmentId && e.type === dto.type && iso(e.at as Date) === iso(dto.at) && JSON.stringify(sortKeys(e.payload)) === JSON.stringify(sortKeys(payload));
  }

  /**
   * Journal entry judged AT RECEPTION with the followed version and the locks in force (ENGINES.md §9.4, SEC-PARC-27, 41,
   * Q-PARC-SEC-13), its reception instant stored and replayed (A6). A refused entry is kept (outcome `refuse`, SEC-PARC-29); the
   * caller turns it into 422 PARC-AJUSTEMENT. An entry that would make an accepted one refused is refused (`conflit_journal`).
   */
  async appendAdjustment(user: AuthUser, enrollmentId: string, dto: AdjustmentDto, opts: { deviceId?: string; clientRev?: number } = {}) {
    const { enr, farm } = await this.enrollmentFor(user, enrollmentId, 'write');
    const payload = adjustmentPayload(dto as unknown as Row);
    return this.locked(enrollmentId, async () => {
      const existing: Row[] = await this.db.query(`SELECT * FROM parcours_adjustments WHERE id = $1`, [dto.id]);
      if (existing[0]) {
        if (!this.sameAdjustment(existing[0], enrollmentId, dto, payload)) throw Errors.conflict('Identifiant déjà utilisé pour un autre ajustement', { existing_id: dto.id });
        return { row: existing[0], replay: true, refusal: existing[0].outcome === 'refuse' ? { reason: existing[0].reason as string, current_value: null } : null };
      }
      const fresh = (await this.enrollmentRow(enrollmentId)) ?? enr;
      const c = await this.loadCtx(fresh, farm);
      const now = new Date();
      const receivedAt = now.toISOString();
      const before = this.compute(c, { now });
      const entry = { ...payload, id: dto.id, type: dto.type, at: iso(dto.at), received_at: receivedAt } as JRow;
      const after = applyFarmAdjustments(c.d.doc, this.adjustCtx(c, c.entries, now, receivedAt), orderJournal([...c.journal, entry]));
      if (!after.ok) throw reject('PARC-INVALIDE', `Parcours non calculable (${after.error})`);
      let reason: string | null = after.rejected.find((r) => r.id === dto.id)?.reason ?? null;
      // Review point 6: an entry inserted earlier in the journal must not turn an accepted entry into a refused one.
      // Compared with the replay BEFORE the new entry (review N1), never with the stored outcomes: a Structure lock, a switch or a lower
      // limit may already refuse an old entry; that must not block every new entry of the farm.
      if (!reason && before.adj.accepted.some((id) => !after.accepted.includes(id))) reason = 'conflit_journal';
      const rows: Row[] = await this.db.query(
        `INSERT INTO parcours_adjustments (id, farm_id, enrollment_id, type, payload, at, actor_id, device_id, outcome, reason, version_hash,
           created_by, updated_by, client_rev, last_device_id, received_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $7, $7, $12, $8, $13) ON CONFLICT (id) DO NOTHING RETURNING *`,
        [dto.id, farm.id, enrollmentId, dto.type, JSON.stringify(payload), dto.at, user.id, opts.deviceId ?? dto.device_id ?? null, reason ? 'refuse' : 'accepte', reason, c.d.top.content_hash, opts.clientRev ?? 0, now],
      );
      if (!rows.length) {
        const again: Row[] = await this.db.query(`SELECT * FROM parcours_adjustments WHERE id = $1`, [dto.id]);
        if (!this.sameAdjustment(again[0], enrollmentId, dto, payload)) throw Errors.conflict('Identifiant déjà utilisé pour un autre ajustement', { existing_id: dto.id });
        return { row: again[0], replay: true, refusal: again[0].outcome === 'refuse' ? { reason: again[0].reason as string, current_value: null } : null };
      }
      if (farm.owner_id !== user.id) await this.audit.recordWrite(user, farm, 'parcours_adjustments', dto.id, false);
      return { row: rows[0], replay: false, refusal: reason ? { reason, current_value: currentValue(before.adj, dto as unknown as Row, c.d.doc) } : null };
    });
  }

  // ---- Tasks and task entries (P-10, SEC-PARC-38, 39) ---------------------------------------------------------------------------

  async tasks(user: AuthUser, id: string, q: { from?: string; to?: string; status?: string }) {
    if (q.from && q.to && q.from > q.to) throw Errors.validation({ to: 'avant from' });
    const { enr, farm } = await this.enrollmentFor(user, id, 'read');
    const st = await this.state(enr, farm);
    const occ = st.gen.occurrences.filter((o) => (!q.from || o.due_date >= q.from) && (!q.to || o.due_date <= q.to) && (!q.status || o.status === q.status));
    return { day0_date: st.gen.day0_date, occurrences: occ.map(occurrenceView), ignored_entries: st.gen.ignored_entries, orphans: st.gen.orphans };
  }

  /**
   * Judges an entry IN MEMORY as the engine will (point 11, SEC-PARC-38, 39): instant not in the future of the reception, known
   * key, closed task never requalified, window_snapshot recomputed with the journal whose EFFECTIVE instant (max(at, received_at))
   * is not after the entry, then not ignored by the engine and not making another entry ignored. [unknownAsOrphan]: synchronisation.
   */
  judgeEntry(c: EnrollmentCtx, dto: Row, pending: Row[], now: Date, unknownAsOrphan = false): { entry: Row; st: EnrollmentState | null } | { reason: string } {
    const at = iso(dto.at as string);
    if (at === null) return { reason: 'horodatage_invalide' };
    if (Date.parse(at) > now.getTime() + FUTURE_AT_MARGIN_MS) return { reason: 'date_future' };
    const st = this.compute(c, { extraEntries: pending, now });
    const occ = st.gen.occurrences.find((o) => o.key === dto.key);
    const { window_snapshot: _w, ...rest } = dto;
    if (!occ) return unknownAsOrphan ? { entry: { ...rest }, st: null } : { reason: 'cle_inconnue' };
    const closed = requalification(occ.status, dto.state);
    if (closed) return { reason: closed };
    const effect = (j: JRow): string => {
      const r = typeof j.received_at === 'string' ? j.received_at : '';
      return r > (j.at ?? '') ? r : (j.at ?? '');
    };
    const upTo = c.journal.filter((j) => effect(j) <= at);
    const then = upTo.length === c.journal.length ? st : this.compute(c, { journal: upTo, extraEntries: pending, now });
    const occAt = then.gen.occurrences.find((o) => o.key === dto.key) ?? occ;
    const entry: Row = { ...rest, window_snapshot: snapshotOf(occAt) };
    const check = this.compute(c, { extraEntries: [...pending, entry], now });
    const index = check.entries.length - 1;
    const ignored = check.gen.ignored_entries.find((x) => x.index === index);
    if (ignored) return { reason: ignored.reason };
    if (check.gen.ignored_entries.length > st.gen.ignored_entries.length) return { reason: 'conflit_entrees' };
    return { entry, st: check };
  }

  private async storeEntries(user: AuthUser, farm: Farm, enrollmentId: string, logDate: string, entries: Record<string, Row>, opts: { deviceId?: string; clientRev?: number; rowId?: string } = {}): Promise<string> {
    const id = opts.rowId ?? taskLogId(enrollmentId, logDate);
    await this.db.query(
      `INSERT INTO parcours_task_logs (id, farm_id, enrollment_id, log_date, entries, created_by, updated_by, client_rev, last_device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $6, $7, $8)
       ON CONFLICT (id) DO UPDATE SET entries = EXCLUDED.entries || parcours_task_logs.entries, updated_by = EXCLUDED.updated_by, updated_at = now(),
         last_device_id = CASE WHEN EXCLUDED.client_rev >= parcours_task_logs.client_rev THEN COALESCE(EXCLUDED.last_device_id, parcours_task_logs.last_device_id)
                               ELSE parcours_task_logs.last_device_id END,
         client_rev = GREATEST(parcours_task_logs.client_rev, EXCLUDED.client_rev)`,
      [id, farm.id, enrollmentId, logDate, JSON.stringify(entries), user.id, opts.clientRev ?? 0, opts.deviceId ?? null],
    );
    return id;
  }

  /** first_realisation_at derived from the entries (review v2 point 7): stored for the pull, the reports and the list views. */
  private async refreshFirstRealisation(enrollmentId: string, entries: Row[]): Promise<void> {
    await this.db.query(`UPDATE parcours_enrollments SET first_realisation_at = $2 WHERE id = $1 AND first_realisation_at IS DISTINCT FROM $2::timestamptz`, [enrollmentId, firstRealisationAt(entries)]);
  }

  /** One audit line per row written (review point 7): received_at with each entry's at, refusals, never a text (SEC-PARC-39). */
  private async traceReception(user: AuthUser, farm: Farm, rowId: string, stored: Row[], refused: Array<{ entry_id: string; reason: string }>, receivedAt: Date): Promise<void> {
    if (!stored.length && !refused.length) return;
    await this.audit.recordOnFarm(user, farm, {
      entity: 'parcours_task_logs',
      entity_id: rowId,
      action: 'create',
      diff: {
        received_at: receivedAt.toISOString(),
        entries: stored.map((e) => ({ entry_id: e.id, key: e.key, state: e.state, at: iso(e.at as string), gap_s: Math.round((receivedAt.getTime() - Date.parse(e.at as string)) / 1000) })),
        ...(refused.length ? { refused } : {}),
      },
    });
  }

  /** POST parcours-enrollments/{id}/task-entries: idempotent on the entry id (200), 409 PARC-ENTREE-CONFLIT, 422 PARC-REALISATION. */
  async recordEntry(user: AuthUser, enrollmentId: string, dto: TaskEntryDto) {
    const { enr, farm } = await this.enrollmentFor(user, enrollmentId, 'write');
    return this.locked(enrollmentId, async () => {
      const c = await this.loadCtx((await this.enrollmentRow(enrollmentId)) ?? enr, farm);
      const now = new Date();
      const found = c.stored.get(dto.id);
      if (found) {
        if (!sameEntry(found.entry, dto as unknown as Row)) throw Errors.conflict('Cette saisie existe déjà avec un autre contenu', { rule: 'PARC-ENTREE-CONFLIT', entry_id: dto.id });
        const occ = this.compute(c, { now }).gen.occurrences.find((o) => o.key === dto.key);
        // Review point 8: a replay whose occurrence no longer exists (version switch) answers, never a 500.
        if (!occ) throw reject('PARC-REALISATION', 'Saisie enregistrée, sans tâche correspondante', { reason: 'cle_inconnue', key: dto.key });
        return occurrenceView(occ);
      }
      const judged = this.judgeEntry(c, { ...(dto as unknown as Row) }, [], now);
      if ('reason' in judged) throw reject('PARC-REALISATION', 'Saisie refusée', { reason: judged.reason, key: dto.key });
      const logDate = logDateOf(judged.entry, utcOffsetMinutes(c.tz, new Date(dto.at)))!;
      const rowId = await this.storeEntries(user, farm, enrollmentId, logDate, { [dto.id]: judged.entry });
      await this.refreshFirstRealisation(enrollmentId, judged.st!.entries);
      await this.traceReception(user, farm, rowId, [judged.entry], [], now);
      return occurrenceView(judged.st!.gen.occurrences.find((o) => o.key === dto.key)!);
    });
  }

  // ---- Reports (P-10) -------------------------------------------------------------------------------------------------------------

  async enrollmentReport(user: AuthUser, id: string) {
    const { enr, farm } = await this.enrollmentFor(user, id, 'read');
    const st = await this.state(enr, farm);
    return reportView(st.gen.occurrences, st.policy.grave_delay_days);
  }

  /** Enrollments of a farm that may have occurrences due in [from, to] (review point 7): start before to + preparation, not closed before from. */
  private async farmEnrollments(farmId: string, range?: { from: string; to: string }, closedSince?: string): Promise<Row[]> {
    return this.db.query(
      `${ENROLLMENT_SELECT} WHERE e.farm_id = $1 AND e.deleted_at IS NULL
         AND ($2::date IS NULL OR e.start_date <= $2::date + 90) AND ($3::date IS NULL OR e.closed_on IS NULL OR e.closed_on >= $3::date)
         AND ($4::date IS NULL OR e.status = 'en_cours' OR e.closed_on >= $4::date)
       ORDER BY e.start_date, e.id`,
      [farmId, range?.to ?? null, range?.from ?? null, closedSince ?? null],
    );
  }

  /** States of the farm's batches (optionally of one speculation and one period). */
  private async farmStates(farm: Farm, speculation?: string, range?: { from: string; to: string }, closedSince?: string): Promise<EnrollmentState[]> {
    const out: EnrollmentState[] = [];
    for (const enr of await this.farmEnrollments(farm.id, range, closedSince)) {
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
    const states = await this.farmStates(farm, q.speculation, q);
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
  private async baselineForm(farm: Farm, speculation: string): Promise<{ fields: Array<BaselineField & { baseline?: string }>; resolved: Resolved } | null> {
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
    const existing: Row[] = await this.db.query(`SELECT farm_id, deleted_at FROM farm_baselines WHERE id = $1`, [dto.id]);
    if (existing[0] && existing[0].farm_id !== farmId) throw Errors.conflict('Identifiant déjà utilisé', { existing_id: dto.id });
    // A baseline deleted by the owner is not brought back by a role without the right to delete (D2).
    await this.access.assertMayRestore(user, farm, (existing[0] as { deleted_at?: Date | null } | undefined) ?? null);
    const rows: Row[] = await this.db.query(
      `INSERT INTO farm_baselines (id, farm_id, speculation, production_type, attributes, period_months, param_version, created_by, updated_by, client_rev, last_device_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $8, $9, $10)
       ON CONFLICT (id) DO UPDATE SET speculation = EXCLUDED.speculation, production_type = EXCLUDED.production_type, attributes = EXCLUDED.attributes,
         period_months = EXCLUDED.period_months, param_version = EXCLUDED.param_version, updated_by = EXCLUDED.updated_by, updated_at = now(),
         last_device_id = CASE WHEN EXCLUDED.client_rev >= farm_baselines.client_rev THEN COALESCE(EXCLUDED.last_device_id, farm_baselines.last_device_id) ELSE farm_baselines.last_device_id END,
         client_rev = GREATEST(farm_baselines.client_rev, EXCLUDED.client_rev), deleted_at = NULL
       WHERE farm_baselines.farm_id = EXCLUDED.farm_id
       RETURNING *`,
      [dto.id, farmId, dto.speculation, dto.production_type ?? null, JSON.stringify(dto.attributes), dto.period_months, form.resolved.param_version, user.id, dto.client_rev, opts.deviceId ?? null],
    );
    if (!rows.length) throw Errors.conflict('Identifiant déjà utilisé', { existing_id: dto.id });
    await this.audit.recordWrite(user, farm, 'farm_baselines', dto.id, !!existing[0]);
    return this.baselineView(rows[0]);
  }

  /**
   * Farm impact (FarmImpactView, x-impact): before = the baseline field linked to each indicator (`kpi` or `baseline`), target =
   * the path, now = mean of the `kpi_finals` of the enrollments of the speculation closed in the last 12 months (null excluded),
   * execution = the farm's report for the speculation.
   */
  async farmImpact(user: AuthUser, farmId: string, speculation: string, lang = 'fr') {
    const farm = await this.farmFor(user, farmId, 'write');
    const base: Row[] = await this.db.query(
      `SELECT * FROM farm_baselines WHERE farm_id = $1 AND speculation = $2 AND deleted_at IS NULL ORDER BY updated_at DESC, id LIMIT 1`,
      [farmId, speculation],
    );
    const tz = await this.params.countryTimezone(farm.country);
    const since = parcoursDate((parcoursDay(todayIn(tz)) as number) - Math.round(IMPACT_MONTHS * 30.44));
    // Review A4: batches in progress and those closed in the last IMPACT_MONTHS only.
    const states = await this.farmStates(farm, speculation, undefined, since);
    const resolved = await this.params.resolveFarm(farm);
    const execution = reportView(states.flatMap((s) => s.gen.occurrences), this.policyOf(resolved).grave_delay_days);
    const doc = states[states.length - 1]?.doc ?? (await this.catalogueItems(farm, { speculation }))[0]?.doc ?? null;
    const form = base[0] ? await this.baselineForm(farm, speculation) : null;
    const attrs = (base[0]?.attributes ?? {}) as Row;
    const closed = states.filter((s) => s.enr.status !== 'en_cours' && typeof s.enr.closed_on === 'string' && (s.enr.closed_on as string) >= since);
    const indicators = (doc?.kpis ?? []).map((k) => {
      const field = form?.fields.find((f) => f.kpi === k.kpi || f.baseline === k.kpi);
      const raw = field ? attrs[field.code] : undefined;
      const money = field?.type === 'money';
      const before = raw === undefined ? null : money ? raw : typeof raw === 'number' ? raw : null;
      const target = targetOn(k, (doc?.duration_days ?? 1) - 1);
      const values = closed.map((s) => (s.enr.kpi_finals as Record<string, unknown> | null | undefined)?.[k.kpi]).filter((v): v is number => typeof v === 'number' && Number.isFinite(v));
      const now = values.length ? Math.round((values.reduce((a, b) => a + b, 0) / values.length) * 1000) / 1000 : null;
      return {
        kpi: k.kpi,
        // x-labels: i18n[kpi.code] of the path, else the label of the stack, else the code.
        label: docLabel(doc!, k.code, lang) ?? this.params.label(resolved, k.kpi, lang),
        kind: money ? 'montant' : 'nombre',
        direction: k.direction,
        before,
        now: money ? null : now,
        target: money ? null : target,
        evolution: evolution(k.direction, k.tolerance_pct, typeof before === 'number' ? before : null, money ? null : now).status,
        gap: compare(k.direction, k.tolerance_pct, target, money ? null : now).status,
        provisional: closed.length === 0,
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

  /** farm_id is mandatory in a pushed row and must be the farm of the enrollment (review point 1: the read-only gate reads it). */
  private requireFarm(data: Row, enr?: Row | null): string {
    const farmId = data.farm_id;
    if (typeof farmId !== 'string' || !farmId) throw Errors.validation({ farm_id: 'obligatoire' });
    if (enr && enr.farm_id !== farmId) throw Errors.validation({ farm_id: "différent de la ferme de l'inscription" });
    return farmId;
  }

  /**
   * parcours_enrollments by /sync/push: creation as by REST; afterwards the server is master (review point 11): only the closing
   * (status clos or abandonne, closed_on, close_reason) moves, a stale version_id is ignored. Never a derived or adjusted state.
   */
  async enrollmentForSync(user: AuthUser, data: Row, opts: { deviceId: string; clientRev: number }): Promise<string> {
    const fields = ['id', 'subject_type', 'subject_id', 'version_id', 'org_version_id', 'start_date', 'start_day', 'target_date', 'parent_enrollment_id'];
    const errors = dtoErrors(EnrollmentDto, { ...pick(data, fields), client_rev: opts.clientRev });
    if (Object.keys(errors).length) throw Errors.validation(errors);
    const farmId = this.requireFarm(data);
    const existing = await this.enrollmentRow(data.id as string);
    if (existing) {
      if (existing.farm_id !== farmId) throw Errors.conflict('Identifiant déjà utilisé', { existing_id: existing.id });
      for (const k of ['subject_type', 'subject_id', 'start_date', 'start_day'] as const) {
        if (data[k] !== undefined && String(data[k]) !== String(existing[k])) throw Errors.validation({ [k]: 'non modifiable' });
      }
    } else {
      await this.createEnrollment(user, farmId, { ...(pick(data, fields) as unknown as EnrollmentDto), client_rev: opts.clientRev }, { deviceId: opts.deviceId });
    }
    if (data.status === 'clos' || data.status === 'abandonne') {
      const c = dtoErrors(CloseDto, { closed_on: data.closed_on, reason: data.close_reason });
      if (Object.keys(c).length) throw Errors.validation(c);
      await this.close(user, data.id as string, { closed_on: data.closed_on as string, reason: data.close_reason as CloseDto['reason'] }, { ...opts, status: data.status });
    }
    return data.id as string;
  }

  /** parcours_adjustments by /sync/push: append only; a refused entry is stored (outcome `refuse`) and acknowledged with its outcome. */
  async adjustmentForSync(user: AuthUser, data: Row, opts: { deviceId: string; clientRev: number }): Promise<string> {
    const keys = ['code', 'value', 'date', 'task', 'before_days', 'after_days', 'target'];
    const payload = (data.payload ?? {}) as Row;
    const merged = { ...pick(payload, keys), ...pick(data, ['id', 'type', 'at', 'device_id', ...keys]), at: iso(data.at as string) ?? data.at };
    const errors = dtoErrors(AdjustmentDto, merged);
    if (Object.keys(errors).length) throw Errors.validation(errors);
    if (!data.enrollment_id) throw Errors.validation({ enrollment_id: 'obligatoire' });
    const enr = await this.enrollmentRow(data.enrollment_id as string);
    if (!enr) throw Errors.validation({ enrollment_id: 'inscription introuvable' });
    this.requireFarm(data, enr);
    const r = await this.appendAdjustment(user, enr.id as string, merged as unknown as AdjustmentDto, opts);
    return r.row.id as string;
  }

  /**
   * parcours_task_logs by /sync/push (B4): id recomputed and checked (422 PARC-ID-LIGNE); entries UNIONED by id and judged in
   * memory (one load per row, review point 7); an entry already stored keeps its content (conflict journalised); an unknown key is
   * kept as an orphan (Q-PARC-BE01-06); an entry the engine refuses is not stored (traced, server state returned); a `fait` entry
   * belongs to the row of its done_date; no empty row is created.
   */
  async taskLogForSync(user: AuthUser, data: Row, opts: { deviceId: string; clientRev: number }): Promise<string> {
    const enrollmentId = data.enrollment_id as string | undefined;
    const logDate = data.log_date as string | undefined;
    if (!enrollmentId || !logDate || parcoursDay(logDate) === null) throw Errors.validation({ log_date: 'obligatoire (AAAA-MM-JJ)', enrollment_id: 'obligatoire' });
    if (data.id !== taskLogId(enrollmentId, logDate)) throw reject('PARC-ID-LIGNE', "Identifiant de ligne différent de l'UUID v5 de (inscription, jour)", { expected_id: taskLogId(enrollmentId, logDate) });
    const { enr, farm } = await this.enrollmentFor(user, enrollmentId, 'write');
    this.requireFarm(data, enr);
    const incoming = data.entries && typeof data.entries === 'object' && !Array.isArray(data.entries) ? (data.entries as Record<string, unknown>) : {};
    if (Object.keys(incoming).length > MAX_ENTRIES_PER_ROW) throw Errors.validation({ entries: `${MAX_ENTRIES_PER_ROW} entrées au plus par ligne envoyée` });
    return this.locked(enrollmentId, async () => {
      const c = await this.loadCtx((await this.enrollmentRow(enrollmentId)) ?? enr, farm);
      const now = new Date();
      const keep: Record<string, Row> = {};
      const pending: Row[] = [];
      const refused: Array<{ entry_id: string; reason: string }> = [];
      const ordered = Object.entries(incoming).sort(([a, x], [b, y]) => {
        const ax = String((x as Row)?.at ?? '');
        const by = String((y as Row)?.at ?? '');
        return ax < by ? -1 : ax > by ? 1 : a < b ? -1 : a > b ? 1 : 0;
      });
      let conflicts = 0;
      for (const [key, raw] of ordered) {
        const e = raw as Row;
        if (Object.keys(dtoErrors(TaskEntryDto, e)).length || e.id !== key) {
          refused.push({ entry_id: key, reason: 'forme_invalide' });
          continue;
        }
        const found = c.stored.get(key);
        if (found) {
          if (!sameEntry(found.entry, e)) conflicts++;
          continue;
        }
        if (e.state === 'fait' && e.done_date !== logDate) {
          refused.push({ entry_id: key, reason: 'log_date' });
          continue;
        }
        const judged = this.judgeEntry(c, e, pending, now, true);
        if ('reason' in judged) {
          refused.push({ entry_id: key, reason: judged.reason });
          continue;
        }
        keep[key] = judged.entry;
        pending.push(judged.entry);
      }
      if (conflicts) await this.audit.recordOnFarm(user, farm, { entity: 'parcours_task_logs', entity_id: data.id as string, action: 'conflict_merge', diff: { entries: conflicts } });
      // Nothing new (a replay, entries already stored, or all refused): no write at all. The union of entries already present is an
      // idempotent success, never a conflict; the result of an UPDATE (a no-op one is skipped by the trigger, rowCount 0) is never read.
      if (!Object.keys(keep).length) {
        // Review A2: a row whose entries are ALL refused and that does not exist is an explicit refusal (never `applied` without state).
        if (refused.length && !c.rows.some((r) => r.id === data.id)) throw reject('PARC-REALISATION', 'Aucune saisie retenue', { refused });
        await this.traceReception(user, farm, data.id as string, [], refused, now);
        return data.id as string;
      }
      const rowId = await this.storeEntries(user, farm, enrollmentId, logDate, keep, { ...opts, rowId: data.id as string });
      if (pending.length) await this.refreshFirstRealisation(enrollmentId, [...c.entries, ...pending]);
      await this.traceReception(user, farm, rowId, Object.values(keep), refused, now);
      return rowId;
    });
  }

  /** farm_baselines by /sync/push: same checks as the REST route. */
  async baselineForSync(user: AuthUser, data: Row, opts: { deviceId: string; clientRev: number }): Promise<string> {
    const body: Row = { ...pick(data, ['id', 'speculation', 'production_type', 'attributes', 'period_months']), client_rev: opts.clientRev };
    if (body.production_type === null) delete body.production_type;
    const errors = dtoErrors(BaselineDto, body);
    if (Object.keys(errors).length) throw Errors.validation(errors);
    await this.upsertBaseline(user, this.requireFarm(data), body as unknown as BaselineDto, { deviceId: opts.deviceId });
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

