import { DataSource } from 'typeorm';
import { sharedWith } from '../../common/access.service';
import { parseDateMs, zoneStartUtc } from '../../common/dates';
import { resolveParcours, type ParcoursDoc } from '../../params/engine/parcours';
import { objectsOfKind } from '../../params/engine/resolution';
import type { ParamsService } from '../../params/params.service';
import { flattenEntries, journalEntry, orderJournal } from '../../livestock/parcours/parcours-rules';
import type { CycleInput, FarmInput, JournalRow, SpeculationCatalog } from './types';

interface FarmRow {
  id: string;
  owner_id: string;
  organisation_id: string;
  country: string;
  currency: string;
}

interface EnrollmentRow {
  id: string;
  farm_id: string;
  subject_type: string;
  subject_id: string;
  start_date: string;
  start_day: number;
  status: string;
  closed_on: string | null;
  kpi_finals: Record<string, number | null> | null;
  speculation: string | null;
  parcours_code: string;
  content: ParcoursDoc;
  org_content: ParcoursDoc | null;
}

/** Fixed UTC offset (minutes) of a business date in a zone: what the engines expect (Q-PAR-SPEC-04). */
export function offsetMinutes(date: string, tz: string): number {
  return Math.round((parseDateMs(date) - zoneStartUtc(date, tz).getTime()) / 60_000);
}

/**
 * Farms whose owner shares them with their Structure AT THIS MOMENT (latest consent record granted and not revoked, member still active):
 * the same rule as every other read of the shared data (SEC-PARC-32), and the owner has not refused the platform's measure
 * (`analytics_opt_out`, SEC-PARC-33). Never cached: each run reads it again.
 */
export async function consentingFarms(ds: DataSource): Promise<FarmRow[]> {
  return ds.query(
    `SELECT f.id, f.owner_id, f.organisation_id, f.country, f.currency FROM farms f
      WHERE f.deleted_at IS NULL AND f.organisation_id IS NOT NULL AND ${sharedWith('f', "'partage_organisation'")}
        AND NOT EXISTS (SELECT 1 FROM users u WHERE u.id = f.owner_id AND u.analytics_opt_out)
      ORDER BY f.organisation_id, f.id`,
  );
}

/** Everything the pure computation needs for the given consenting farms (all of ONE organisation). */
export async function loadFarmInputs(ds: DataSource, params: ParamsService, farms: FarmRow[], opts: { from: string; todayOf: (country: string) => Promise<{ today: string; tz: string }> }): Promise<FarmInput[]> {
  if (farms.length === 0) return [];
  const farmIds = farms.map((f) => f.id);
  const enrollments: EnrollmentRow[] = await ds.query(
    `SELECT e.id, e.farm_id, e.subject_type, e.subject_id, e.start_date, e.start_day, e.status, e.closed_on, e.kpi_finals,
            p.speculation, p.code AS parcours_code, v.content, ov.content AS org_content
       FROM parcours_enrollments e
       JOIN parcours_versions v ON v.id = e.version_id
       JOIN parcours p ON p.id = v.parcours_id
       LEFT JOIN parcours_versions ov ON ov.id = e.org_version_id
      WHERE e.farm_id = ANY($1::uuid[]) AND e.deleted_at IS NULL AND (e.status = 'en_cours' OR e.closed_on >= $2::date)`,
    [farmIds, opts.from],
  );
  const ids = enrollments.map((e) => e.id);
  // The accepted journal as the farm view replays it (BE-PARC-01): the payload UNFOLDED next to id, type and at, with the reception instant.
  // Passing the raw row ({payload: {...}}) made every parameter adjustment invisible to the engine (R-BB01-02).
  const journalRows: Array<{ enrollment_id: string; id: string; type: string; at: Date; received_at: Date; payload: Record<string, unknown> }> = ids.length
    ? await ds.query(
        `SELECT enrollment_id, id, type, at, received_at, payload FROM parcours_adjustments
          WHERE enrollment_id = ANY($1::uuid[]) AND outcome = 'accepte' AND deleted_at IS NULL ORDER BY at, id`,
        [ids],
      )
    : [];
  const journals = new Map<string, JournalRow[]>();
  for (const r of journalRows) journals.set(r.enrollment_id, [...(journals.get(r.enrollment_id) ?? []), journalEntry(r) as JournalRow]);
  const logs: Array<{ enrollment_id: string; log_date: string; entries: Record<string, unknown> }> = ids.length
    ? await ds.query(`SELECT enrollment_id, log_date::text AS log_date, entries FROM parcours_task_logs WHERE enrollment_id = ANY($1::uuid[]) AND deleted_at IS NULL`, [ids])
    : [];
  const subjectIds = [...new Set(enrollments.map((e) => e.subject_id))];
  const facts = new Map<string, { facts: Record<string, unknown>; count: number }>();
  if (subjectIds.length) {
    const batches: Array<Record<string, unknown>> = await ds.query(`SELECT * FROM batches WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [subjectIds]);
    for (const b of batches) {
      const count = (b.current_count as number | null) ?? (b.initial_count as number);
      facts.set(b.id as string, { facts: { ...((b.attributes as object) ?? {}), ...b, count, cumulative_mortality: b.mortality_total }, count: b.initial_count as number });
    }
    for (const table of ['dogs', 'animals']) {
      const rows: Array<Record<string, unknown>> = await ds.query(`SELECT * FROM ${table} WHERE id = ANY($1::uuid[]) AND deleted_at IS NULL`, [subjectIds]);
      for (const r of rows) facts.set(r.id as string, { facts: { ...((r.attributes as object) ?? {}), ...r }, count: 1 });
    }
  }
  // Sales minus expenses assigned to each subject, in the currency of the farm (amounts of another currency are left out, never converted).
  const net = new Map<string, number>();
  if (subjectIds.length) {
    const rows: Array<{ subject_id: string; net: number }> = await ds.query(
      `SELECT t.subject_id, sum(t.amount) AS net FROM (
         SELECT s.subject_id, s.amount_minor AS amount FROM products_sales s JOIN farms f ON f.id = s.farm_id
          WHERE s.subject_id = ANY($1::uuid[]) AND s.deleted_at IS NULL AND s.currency = f.currency
         UNION ALL
         SELECT x.subject_id, -x.amount_minor FROM expenses x JOIN farms f ON f.id = x.farm_id
          WHERE x.subject_id = ANY($1::uuid[]) AND x.deleted_at IS NULL AND x.currency = f.currency) t
        GROUP BY t.subject_id`,
      [subjectIds],
    );
    for (const r of rows) net.set(r.subject_id, Number(r.net));
  }
  const baselineRows: Array<{ farm_id: string; speculation: string; attributes: Record<string, unknown> }> = await ds.query(
    `SELECT DISTINCT ON (farm_id, speculation) farm_id, speculation, attributes FROM farm_baselines
      WHERE farm_id = ANY($1::uuid[]) AND deleted_at IS NULL ORDER BY farm_id, speculation, updated_at DESC, id`,
    [farmIds],
  );

  const docs = new Map<string, ParcoursDoc | null>();
  const docOf = (e: EnrollmentRow): ParcoursDoc | null => {
    const k = `${e.id}`;
    if (docs.has(k)) return docs.get(k) ?? null;
    let doc: ParcoursDoc | null = e.content;
    if (e.org_content) doc = resolveParcours(e.content, e.org_content as unknown as Record<string, unknown>).doc;
    docs.set(k, doc);
    return doc;
  };

  const out: FarmInput[] = [];
  for (const farm of farms) {
    const { today, tz } = await opts.todayOf(farm.country);
    const mine = enrollments.filter((e) => e.farm_id === farm.id && e.speculation);
    const speculations = [...new Set(mine.map((e) => e.speculation as string))].sort();
    const resolved = await params.resolve({ country: farm.country, organisation_id: farm.organisation_id, speculations });
    const kpis = Object.fromEntries(objectsOfKind<{ code: string; expr?: string }>(resolved, 'kpi').map((k) => [k.code, k.expr ?? '']));
    const policy = objectsOfKind<{ grave_delay_days?: number; optional_statuses?: string[] }>(resolved, 'task_tracking_policy')[0];
    const speciesOf = new Map<string, string | null>();
    const cycles: CycleInput[] = [];
    for (const e of mine) {
      const doc = docOf(e);
      if (!doc) continue;
      speciesOf.set(e.speculation as string, doc.subject?.species ?? speciesOf.get(e.speculation as string) ?? null);
      const subject = facts.get(e.subject_id);
      cycles.push({
        enrollment_id: e.id,
        speculation: e.speculation as string,
        parcours: e.parcours_code,
        doc,
        start_date: e.start_date,
        start_day: e.start_day,
        status: e.status,
        closed_on: e.closed_on,
        kpi_finals: e.kpi_finals,
        journal: orderJournal(journals.get(e.id) ?? []),
        entries: flattenEntries(logs.filter((l) => l.enrollment_id === e.id)),
        facts: subject?.facts ?? null,
        net_minor: net.has(e.subject_id) ? (net.get(e.subject_id) as number) : null,
        count: subject?.count ?? 1,
      });
    }
    const catalog = (speculation: string): SpeculationCatalog => {
      const form = params.form(resolved, 'farm_baseline', speciesOf.get(speculation) ?? null);
      return { kpi_exprs: kpis, baseline_fields: (form?.fields ?? []) as SpeculationCatalog['baseline_fields'] };
    };
    out.push({
      farm_id: farm.id,
      owner_id: farm.owner_id,
      organisation_id: farm.organisation_id,
      currency: farm.currency,
      utc_offset_minutes: offsetMinutes(today, tz),
      today,
      grave_delay_days: Number.isInteger(policy?.grave_delay_days) ? (policy.grave_delay_days as number) : null,
      optional_statuses: policy?.optional_statuses ?? [],
      cycles,
      baselines: Object.fromEntries(baselineRows.filter((b) => b.farm_id === farm.id).map((b) => [b.speculation, b.attributes])),
      catalog,
    });
  }
  return out;
}
