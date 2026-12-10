import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { quarterBounds } from '../analytics/parcours-impact/periods';
import { offsetMinutes } from '../analytics/parcours-impact/loader';
import { AuditService } from '../audit/audit.service';
import { AccessService, orgSharedFarm } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { addDays, todayIn, zoneStartUtc } from '../common/dates';
import { Errors } from '../common/errors';
import { dbOf } from '../common/tx-context';
import { Membership, Organisation } from '../database/entities';
import { resolveParcours, type ParcoursDoc } from '../params/engine/parcours';
import { objectsOfKind, resolvePacks, selectBaseStack } from '../params/engine/resolution';
import type { PackDoc } from '../params/engine/types';
import { ParamsService } from '../params/params.service';
import { draftStack } from '../studio/draft-stack';
import { StudioService } from '../studio/studio.service';
import { aggregateOut, farmDetail, journalEntry, type AggregateOut, type FarmCycle, type FarmDetail } from './parcours-adjustments-view';
import { ORG_NOT_FOUND, OrgParcError } from './parcours-errors';
import { executionRowOut, type ExecutionRowSnapshot, type OrgExecutionRowOut } from './parcours-execution-view';
import { cellsOut, type Money, type OrgImpactCellOut, type SnapshotRow } from './parcours-impact-view';
import type { LabelDoc } from './parcours-labels';
import { ceilingsOf, dtoOfPolicy, messagingIssues, partialOfDto, policyOfDto, rejectionIssues, usageOf, type Ceilings, type MessagingDto, type Usage, type UsageRow } from './parcours-messaging-policy';

/** Key of `organisations.settings` holding the monthly budget of the external messages (Money), Q-PARC-BB01-02. */
export const BUDGET_SETTING = 'parcours_messaging_budget';
const OPEN_STATUSES = ['brouillon', 'en_revue', 'teste'];
/** Farms of `by_farm` per request (security review M1): a page, then `cursor` = `next_cursor` of the previous page (R-BB01-05). */
export const BY_FARM_PAGE = 500;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function groupBy<T>(list: readonly T[], key: (t: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of list) {
    const k = key(x);
    const l = m.get(k);
    if (l) l.push(x);
    else m.set(k, [x]);
  }
  return m;
}

export interface OrgImpactView {
  organisation_id: string;
  k_min: 5;
  generated_at: string;
  cells: OrgImpactCellOut[];
}

export interface OrgExecutionView {
  organisation_id: string;
  k_min: 5;
  generated_at: string;
  rows: OrgExecutionRowOut[];
}

/**
 * Roles of the aggregated views (impact, execution). Second security review (coordinator, 2026-12-10): the ADMIN of the Structure only,
 * the vétérinaire no longer reads them.
 */
export const AGGREGATE_ROLES: readonly string[] = ['admin'];

export interface OrgAdjustmentsView {
  organisation_id: string;
  k_min: 5;
  aggregate: AggregateOut[];
  by_farm: Array<{ farm_id: string } & FarmDetail>;
  /** Cursor of the next page of by_farm (the last farm id of this page), null when none remains (R-BB01-05). */
  next_cursor: string | null;
}

export interface OrgMessagingView {
  organisation_id: string;
  effective: MessagingDto;
  ceilings: Ceilings;
  source: { level: 'pays' | 'org'; pack_version: string | null; status: string | null; draft_version_id: string | null };
  usage: Usage;
}

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const policyIn = (doc: PackDoc | null | undefined): Obj | null => (doc?.objects ?? []).find((o) => o.kind === 'task_tracking_policy') ?? null;

/** Business dates [start, end] of a fixed period `YYYY-Qn` or `YYYY-S1|S2`. */
export function periodBounds(period: string): { start: string; end: string } {
  if (/^\d{4}-Q[1-4]$/.test(period)) return quarterBounds(period);
  const y = period.slice(0, 4);
  return period.endsWith('S1') ? { start: `${y}-01-01`, end: `${y}-06-30` } : { start: `${y}-07-01`, end: `${y}-12-31` };
}

function budgetOf(settings: unknown): Money | null {
  const b = isObj(settings) ? settings[BUDGET_SETTING] : null;
  return isObj(b) && Number.isInteger(b.amount_minor) && typeof b.currency === 'string' ? { amount_minor: b.amount_minor as number, currency: b.currency } : null;
}

interface OrgPackState {
  pack: { id: string; code: string } | null;
  open: { id: string; version: string; status: string; content: PackDoc } | null;
  published: { version: string; content: PackDoc } | null;
}

/**
 * Structure views of the breeding paths (BB-PARC-01, contract parcours.openapi.json: Impact_org, Adjustments_org, OrgMessaging_get/put).
 * Role AND scope on every route: an account that is not an active member of the organisation (another Structure, unknown id, platform
 * role) gets the 404 of an unknown organisation (SEC-PARC-02); a member without the role of the route gets 403 PARC-ROLE.
 */
@Injectable()
export class ParcoursOrgService {
  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessService,
    private readonly params: ParamsService,
    private readonly studio: StudioService,
    private readonly audit: AuditService,
  ) {}

  private get db() {
    return dbOf(this.ds);
  }

  async gate(user: AuthUser, orgId: string, roles: readonly string[]): Promise<{ org: Organisation; membership: Membership }> {
    const org = await this.db.getRepository(Organisation).findOne({ where: { id: orgId } });
    const membership = org ? await this.access.membership(user, orgId) : null;
    if (!org || !membership) throw Errors.notFound(ORG_NOT_FOUND);
    if (!roles.includes(membership.role)) throw new OrgParcError('PARC-ROLE', 'Role insuffisant pour cette vue de la Structure', { rule: 'SEC-PARC-01', roles });
    return { org, membership };
  }

  private async zoneOf(country: string): Promise<string | undefined> {
    const tz = (await this.params.countryPack(country))?.timezone;
    return typeof tz === 'string' ? tz : undefined;
  }

  /** Published document of each parcours code visible to the organisation (its own level first): labels only, never a draft (review F3). */
  private async labelDocs(orgId: string, codes: string[]): Promise<Map<string, LabelDoc>> {
    if (!codes.length) return new Map();
    const rows: Array<{ code: string; content: LabelDoc }> = await this.db.query(
      `SELECT DISTINCT ON (p.code) p.code, v.content FROM parcours p JOIN parcours_versions v ON v.parcours_id = p.id
        WHERE p.code = ANY($1::text[]) AND (p.level = 'global' OR p.organisation_id = $2) AND v.status = 'publie'
        ORDER BY p.code, (p.level = 'org') DESC, v.published_at DESC NULLS LAST, v.id`,
      [codes, orgId],
    );
    return new Map(rows.map((r) => [r.code, r.content]));
  }

  // ---- Impact ---------------------------------------------------------------------------------------------------------

  async impact(user: AuthUser, orgId: string, period: string, speculation: string | undefined, lang: string): Promise<OrgImpactView> {
    const { org } = await this.gate(user, orgId, AGGREGATE_ROLES);
    // Read as JSON: the columns of the snapshot follow DI-PARC-02 (`contributors` of distinct owners, contract 0.3; `farms` before).
    const rows: Array<SnapshotRow & { computed_at: string }> = (
      await this.db.query(
        `SELECT to_jsonb(s) AS r FROM parcours_impact_snapshots s
          WHERE s.organisation_id = $1 AND s.period = $2 AND ($3::text IS NULL OR s.speculation = $3)
          ORDER BY s.speculation, s.parcours NULLS FIRST, s.observance_class NULLS FIRST, s.id`,
        [orgId, period, speculation ?? null],
      )
    ).map((x: { r: SnapshotRow & { computed_at: string } }) => x.r);
    const docs = await this.labelDocs(orgId, [...new Set(rows.map((r) => r.parcours).filter((c): c is string => !!c))]);
    const speculations = [...new Set(rows.map((r) => r.speculation))];
    const packI18n = speculations.length ? (await this.params.resolve({ country: org.country, organisation_id: org.id, speculations })).i18n : {};
    const cells: OrgImpactCellOut[] = cellsOut(rows, (r) => ({ doc: r.parcours ? (docs.get(r.parcours) ?? null) : null, packI18n, lang }));
    return { organisation_id: org.id, k_min: 5, generated_at: await this.generatedAt('parcours_impact_snapshots', orgId, rows), cells };
  }

  /** Latest calculation behind the rows, else the latest of the organisation, else now. */
  private async generatedAt(table: 'parcours_impact_snapshots' | 'parcours_execution_stats', orgId: string, rows: ReadonlyArray<{ computed_at: string }>): Promise<string> {
    let at: Date | null = rows.reduce<Date | null>((m, r) => (!m || new Date(r.computed_at) > m ? new Date(r.computed_at) : m), null);
    if (!at) {
      const last: Array<{ at: Date | null }> = await this.db.query(`SELECT max(computed_at) AS at FROM ${table} WHERE organisation_id = $1`, [orgId]);
      at = last[0]?.at ?? new Date();
    }
    return new Date(at).toISOString();
  }

  // ---- Execution ------------------------------------------------------------------------------------------------------

  /** Rows of parcours_execution_stats (speculation and parcours, no class), served as stored by DI-PARC-02 (Execution_org). */
  async execution(user: AuthUser, orgId: string, period: string, speculation: string | undefined, lang: string): Promise<OrgExecutionView> {
    const { org } = await this.gate(user, orgId, AGGREGATE_ROLES);
    const rows: Array<ExecutionRowSnapshot & { computed_at: string }> = (
      await this.db.query(
        `SELECT to_jsonb(s) AS r FROM parcours_execution_stats s
          WHERE s.organisation_id = $1 AND s.period = $2 AND ($3::text IS NULL OR s.speculation = $3)
          ORDER BY s.speculation, s.parcours NULLS FIRST, s.id`,
        [orgId, period, speculation ?? null],
      )
    ).map((x: { r: ExecutionRowSnapshot & { computed_at: string } }) => x.r);
    const docs = await this.labelDocs(orgId, [...new Set(rows.map((r) => r.parcours).filter((c): c is string => !!c))]);
    return {
      organisation_id: org.id,
      k_min: 5,
      generated_at: await this.generatedAt('parcours_execution_stats', orgId, rows),
      rows: rows.map((r) => executionRowOut(r, r.parcours ? (docs.get(r.parcours) ?? null) : null, lang)),
    };
  }

  // ---- Adjustments ----------------------------------------------------------------------------------------------------

  /**
   * Members' adjustments (SEC-PARC-43). `by_farm`: consenting farms only (the consent read now), inside the farmer_scope of an agent, at most
   * BY_FARM_PAGE farms per request in the order of their id (`cursor` = last farm id of the previous page, `next_cursor` = the one of this page
   * when more remain). `aggregate`: snapshot only (none yet, DI-PARC-03), never for an agent: the difference aggregate - by_farm would
   * describe the farms outside his scope (security review F1). One line of audit_log per request, not per farm (F5).
   */
  async adjustments(user: AuthUser, orgId: string, period: string, parcours: string | undefined, lang: string, cursor?: string): Promise<OrgAdjustmentsView> {
    const { org, membership } = await this.gate(user, orgId, ['admin', 'agent']);
    const agent = membership.role === 'agent';
    const scope = agent ? (Array.isArray(membership.farmer_scope) ? membership.farmer_scope : []).filter((id) => typeof id === 'string' && UUID.test(id)) : null;
    const { start, end } = periodBounds(period);
    const page: Array<{ id: string; currency: string; country: string }> = await this.db.query(
      `SELECT f.id, f.currency, f.country FROM farms f
        WHERE f.organisation_id = $1 AND f.deleted_at IS NULL AND ${orgSharedFarm('f')} AND ($2::uuid[] IS NULL OR f.id = ANY($2::uuid[]))
          AND ($3::uuid IS NULL OR f.id > $3::uuid)
        ORDER BY f.id LIMIT $4`,
      [orgId, scope, cursor ?? null, BY_FARM_PAGE + 1],
    );
    const farms = page.slice(0, BY_FARM_PAGE);
    const next_cursor = page.length > BY_FARM_PAGE ? farms[farms.length - 1].id : null;
    const by_farm: OrgAdjustmentsView['by_farm'] = [];
    if (farms.length) {
      const enrollments: Array<{ id: string; farm_id: string; start_date: string; start_day: number; content: ParcoursDoc; org_content: Obj | null }> = await this.db.query(
        `SELECT e.id, e.farm_id, to_char(e.start_date, 'YYYY-MM-DD') AS start_date, e.start_day, v.content, ov.content AS org_content
           FROM parcours_enrollments e
           JOIN parcours_versions v ON v.id = e.version_id
           JOIN parcours p ON p.id = v.parcours_id
           LEFT JOIN parcours_versions ov ON ov.id = e.org_version_id
          WHERE e.farm_id = ANY($1::uuid[]) AND e.deleted_at IS NULL AND ($2::text IS NULL OR p.code = $2)
            AND e.start_date <= $4::date AND (e.closed_on IS NULL OR e.closed_on >= $3::date)
          ORDER BY e.farm_id, e.start_date, e.id`,
        [farms.map((f) => f.id), parcours ?? null, start, end],
      );
      const zones = new Map<string, string | undefined>();
      const zone = async (country: string) => {
        if (!zones.has(country)) zones.set(country, await this.zoneOf(country));
        return zones.get(country);
      };
      const ids = enrollments.map((e) => e.id);
      const journal: Array<{ enrollment_id: string; id: string; type: string; at: string; received_at: string | null; payload: unknown }> = ids.length
        ? await this.db.query(
            `SELECT enrollment_id, id, type, payload,
                    to_char(at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS at,
                    to_char(received_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS received_at
               FROM parcours_adjustments
              WHERE enrollment_id = ANY($1::uuid[]) AND deleted_at IS NULL AND at < $2
              ORDER BY at, id`,
            [ids, zoneStartUtc(addDays(end, 1), await zone(org.country))],
          )
        : [];
      const byEnrollment = groupBy(journal, (j) => j.enrollment_id);
      const byFarm = groupBy(enrollments, (e) => e.farm_id);
      for (const f of farms) {
        const mine = byFarm.get(f.id);
        if (!mine) continue;
        const tz = await zone(f.country);
        const cycles: FarmCycle[] = mine.map((e) => ({
          doc: e.org_content ? resolveParcours(e.content, e.org_content).doc : e.content,
          currency: f.currency,
          start_date: e.start_date,
          start_day: e.start_day,
          utc_offset_minutes: tz ? offsetMinutes(e.start_date, tz) : 0,
          journal: (byEnrollment.get(e.id) ?? []).map(journalEntry),
        }));
        by_farm.push({ farm_id: f.id, ...farmDetail(cycles) });
      }
    }
    // No snapshot of the adjustments yet (DI-PARC-03): never computed at the request (SEC-PARC-31). The rows of a future snapshot pass
    // through aggregateOut (masking re-applied, counts coarsened, labels resolved); an agent never receives them (F1).
    const snapshot: unknown[] = [];
    const docs = parcours && !agent ? [...(await this.labelDocs(orgId, [parcours])).values()] : [];
    const aggregate = agent ? [] : snapshot.map((r) => aggregateOut(r, docs, lang)).filter((a): a is AggregateOut => a !== null);
    await this.audit.record({
      entity: 'organisation',
      entity_id: org.id,
      action: 'access',
      actor: user,
      actor_role: `${membership.role}_structure`,
      diff: { view: 'parcours-adjustments', period, parcours: parcours ?? null, farms: by_farm.length, next_page: next_cursor !== null },
    });
    return { organisation_id: org.id, k_min: 5, aggregate, by_farm, next_cursor };
  }

  // ---- Messaging ------------------------------------------------------------------------------------------------------

  private async publishedDocs(): Promise<PackDoc[]> {
    return (await this.params.publishedPacks()).filter((p) => !p.rollout).map((p) => p.doc);
  }

  /** The organisation pack that carries (or will carry) the policy: the one whose open or published version holds it, else the first. */
  private async orgPackState(orgId: string): Promise<OrgPackState> {
    const packs: Array<{ id: string; code: string }> = await this.db.query(`SELECT id, code FROM param_packs WHERE level = 'org' AND scope_ref = $1 ORDER BY code`, [orgId]);
    let first: OrgPackState | null = null;
    for (const pack of packs) {
      const versions: Array<{ id: string; version: string; status: string; content: PackDoc; rollout: unknown }> = await this.db.query(
        `SELECT id, version, status, content, rollout FROM param_pack_versions WHERE pack_id = $1 ORDER BY created_at DESC, id`,
        [pack.id],
      );
      const open = versions.find((v) => OPEN_STATUSES.includes(v.status)) ?? null;
      const published = versions.find((v) => v.status === 'publie' && !v.rollout) ?? null;
      const state: OrgPackState = { pack, open, published };
      if (policyIn(open?.content) || policyIn(published?.content)) return state;
      first ??= state;
    }
    return first ?? { pack: null, open: null, published: null };
  }

  private async messagingState(org: Organisation) {
    const published = await this.publishedDocs();
    const upperResolved = resolvePacks(selectBaseStack(published.filter((d) => d.level !== 'org'), org.country));
    const upper = objectsOfKind<Obj>(upperResolved, 'task_tracking_policy')[0] ?? null;
    const state = await this.orgPackState(org.id);
    const country = published.find((d) => d.level === 'pays' && (d.country ?? d.pack.slice('pays.'.length)) === org.country) ?? null;
    return { published, upper, state, country };
  }

  async messaging(user: AuthUser, orgId: string, month: string | undefined): Promise<OrgMessagingView> {
    const { org } = await this.gate(user, orgId, ['admin']);
    return this.messagingView(org, month);
  }

  private async messagingView(org: Organisation, month: string | undefined): Promise<OrgMessagingView> {
    const { published, upper, state, country } = await this.messagingState(org);
    let effective: unknown = upper;
    let source: OrgMessagingView['source'] = { level: 'pays', pack_version: country?.version ?? null, status: country ? 'publie' : null, draft_version_id: null };
    if (state.open && policyIn(state.open.content)) {
      effective = objectsOfKind<Obj>(resolvePacks(draftStack(published, state.open.content, org.country)), 'task_tracking_policy')[0] ?? upper;
      source = { level: 'org', pack_version: state.open.version, status: state.open.status, draft_version_id: state.open.id };
    } else if (state.published && policyIn(state.published.content)) {
      effective = objectsOfKind<Obj>(resolvePacks(draftStack(published, state.published.content, org.country)), 'task_tracking_policy')[0] ?? upper;
      source = { level: 'org', pack_version: state.published.version, status: 'publie', draft_version_id: null };
    }
    const budget = budgetOf(org.settings);
    const tz = await this.zoneOf(org.country);
    const m = month ?? todayIn(tz).slice(0, 7);
    const next = Number(m.slice(5, 7)) === 12 ? `${Number(m.slice(0, 4)) + 1}-01` : `${m.slice(0, 4)}-${String(Number(m.slice(5, 7)) + 1).padStart(2, '0')}`;
    const rows: UsageRow[] = (
      await this.db.query(
        `SELECT channel, status, currency, count(*)::int AS messages, sum(cost_minor)::text AS cost_minor FROM outbound_messages
          WHERE organisation_id = $1 AND queued_at >= $2 AND queued_at < $3 GROUP BY channel, status, currency`,
        [org.id, zoneStartUtc(`${m}-01`, tz), zoneStartUtc(`${next}-01`, tz)],
      )
    ).map((r: { channel: string; status: string; currency: string | null; messages: number; cost_minor: string | null }) => ({ ...r, cost_minor: r.cost_minor === null ? null : Number(r.cost_minor) }));
    return { organisation_id: org.id, effective: dtoOfPolicy(effective, budget), ceilings: ceilingsOf(upper), source, usage: usageOf(rows, m, org.currency, budget) };
  }

  /**
   * Writes the rules into the DRAFT of the organisation pack through the pack studio (createDraft, patch: editor journal, audit, four eyes
   * kept for the publication). Nothing is published here. 422 PARC-QUOTA-PLAFOND with details.issues when a value exceeds a P-12 ceiling,
   * weakens the upper policy (SEC-PARC-37) or is refused by its override policies.
   */
  async putMessaging(user: AuthUser, orgId: string, dto: MessagingDto): Promise<OrgMessagingView> {
    const { org } = await this.gate(user, orgId, ['admin']);
    if (dto.monthly_budget && dto.monthly_budget.currency !== org.currency) {
      throw Errors.validation({ 'monthly_budget.currency': `devise de la Structure attendue (${org.currency})` });
    }
    const { published, upper, state } = await this.messagingState(org);
    // Rules checked on the COMPLETE intended policy (upper + DTO); the pack receives only the differences (partialOfDto).
    const candidate = policyOfDto(dto, upper);
    const issues = messagingIssues(dto, candidate, upper, ceilingsOf(upper));
    const written = partialOfDto(dto, upper);
    const packCode = state.pack?.code ?? `org.${org.id}`;
    const baseDoc: PackDoc = state.open?.content ?? state.published?.content ?? { pack: packCode, version: '0.1.0', level: 'org', requires: {}, objects: [], i18n: { fr: {} } };
    const content: PackDoc = { ...baseDoc, objects: [...(baseDoc.objects ?? []).filter((o) => o.kind !== 'task_tracking_policy'), written as PackDoc['objects'][number]] };
    if (!issues.length) issues.push(...rejectionIssues(resolvePacks(draftStack(published, content, org.country)).rejected, String(written.code)));
    if (issues.length) throw new OrgParcError('PARC-QUOTA-PLAFOND', 'Regles de messages au-dela des plafonds ou plus laches que le pays', { rule: 'D-17 P-12', issues });

    // Atomicity (review F4): the studio writes the draft in its own transactions (one connection each), so the two writes cannot share one.
    // Safe order with compensation: the budget first (one transaction with its audit line), then the draft; if the draft fails, the
    // previous budget is put back (with its audit line) before the error is rendered. Nothing is published either way.
    const before = budgetOf(org.settings);
    const after = dto.monthly_budget === undefined ? before : dto.monthly_budget;
    const budgetChanged = JSON.stringify(before) !== JSON.stringify(after);
    if (budgetChanged) await this.writeBudget(user, org, before, after);
    try {
      let draftId = state.open?.id ?? null;
      if (!draftId && state.pack) draftId = ((await this.studio.createDraft(user, state.pack.code, { changelog: 'Regles de messages de la Structure' })) as { id: string }).id;
      if (!draftId) draftId = await this.firstOrgPack(user, org, packCode, baseDoc);
      await this.studio.patch(user, draftId, { content: content as unknown as Record<string, unknown>, changelog: 'Regles de messages de la Structure (task_tracking_policy)' });
    } catch (e) {
      if (budgetChanged) await this.writeBudget(user, org, after, before);
      throw e;
    }
    return this.messagingView(org, undefined);
  }

  /** Monthly budget of the Structure and its audit line, in one transaction. */
  private async writeBudget(user: AuthUser, org: Organisation, before: Money | null, after: Money | null): Promise<void> {
    await this.ds.transaction(async (m) => {
      await m.query(`UPDATE organisations SET settings = jsonb_set(settings, $2, $3::jsonb, true), updated_at = now() WHERE id = $1`, [org.id, `{${BUDGET_SETTING}}`, JSON.stringify(after)]);
      await this.audit.record({ entity: 'organisation', entity_id: org.id, action: 'update', actor: user, diff: { [BUDGET_SETTING]: { before, after } } }, m);
    });
    org.settings = { ...(org.settings ?? {}), [BUDGET_SETTING]: after };
  }

  /**
   * First pack of a Structure that has none (studio createDraft needs a published base): an empty draft 0.1.0 of level org, its
   * Structure as scope_ref, review required; the content is then written by StudioService.patch like any edit.
   */
  private async firstOrgPack(user: AuthUser, org: Organisation, code: string, doc: PackDoc): Promise<string> {
    return this.ds.transaction(async (m) => {
      const [pack] = await m.query(
        `INSERT INTO param_packs (code, level, scope_ref, title, owner_user_id, review_required) VALUES ($1, 'org', $2, $3, $4, true) RETURNING id`,
        [code, org.id, org.name.slice(0, 200), user.id],
      );
      const content = { ...doc, objects: [], pack: code, version: '0.1.0', level: 'org', scope_ref: org.id };
      const [v] = await m.query(
        `INSERT INTO param_pack_versions (pack_id, version, status, content, requires, author_id, changelog) VALUES ($1, '0.1.0', 'brouillon', $2, '{}'::jsonb, $3, $4) RETURNING id`,
        [pack.id, JSON.stringify(content), user.id, 'Premier pack de la Structure (regles de messages)'],
      );
      await this.audit.record({ entity: 'param_pack_version', entity_id: v.id, action: 'create', actor: user, diff: { pack: code, level: 'org', scope_ref: org.id, version: '0.1.0', studio_action: 'create' } }, m);
      return v.id as string;
    });
  }
}
