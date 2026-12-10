import { Injectable, Logger, Optional } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { todayIn } from '../../common/dates';
import { MetricsService } from '../../metrics/metrics.service';
import { ParamsService } from '../../params/params.service';
import { uuidV5 } from '../../params/engine/parcours';
import { executionRows, impactRows, type ExecutionRow, type ImpactRow } from './aggregate';
import { computeFarmCells } from './farm-impact';
import { consentingFarms, loadFarmInputs } from './loader';
import { freezeEligible, lastQuarters, quarterBounds, yearBefore } from './periods';
import type { FarmCell } from './types';

/** Quarters kept up to date: the current one and the seven before it. Anything older is dropped (it would keep a consent that was withdrawn). */
export const SNAPSHOT_QUARTERS = 8;
/** Namespace of the deterministic ids of the snapshot rows (a rerun rewrites the same rows). */
export const SNAPSHOT_NAMESPACE = '3b9f0f6e-5d0a-5c2e-8a43-7a1f2d9c4b10';

export interface RunSummary {
  organisations: number;
  consenting_farms: number;
  impact_rows: number;
  execution_rows: number;
  masked_impact_rows: number;
  /** Structures whose calculation failed: their rows were removed (never left stale). */
  failed_organisations: number;
}

interface Plan {
  recompute: Set<string>;
  withdraw: string[];
  freeze: Array<{ period: string; farm_ids: string[] }>;
  window: string[];
}

type ConsentingFarm = Awaited<ReturnType<typeof consentingFarms>>[number];

const impactKey = (r: ImpactRow): string => ['impact', r.organisation_id, r.period, r.speculation, r.parcours ?? '', r.observance_class ?? ''].join('/');
const execKey = (r: ExecutionRow): string => ['exec', r.organisation_id, r.period, r.speculation, r.parcours ?? ''].join('/');

/**
 * DI-PARC-02 (lot P2-parcours, P-8, P-10, SEC-PARC-31, 32): nightly snapshots of the contribution (apport) and the execution of the parcours,
 * per Structure x period x speculation x parcours x observance class. The consent `partage_organisation` is read AT THE CALCULATION; a cell
 * and each of its values need at least 5 distinct consenting farms; a masked cell is never the difference of a published total and its
 * siblings. A run rewrites the whole state of every Structure (same rows when nothing changed: ids are deterministic, a row is touched only
 * when its content changes) and removes what the run no longer produces (a farm that withdrew its consent leaves every period at once).
 */
@Injectable()
export class ParcoursImpactService {
  private readonly logger = new Logger(ParcoursImpactService.name);

  constructor(
    private readonly ds: DataSource,
    private readonly params: ParamsService,
    @Optional() private readonly metrics?: MetricsService,
  ) {}

  private async cellsOf(farms: ConsentingFarm[], now: Date): Promise<{ cells: FarmCell[]; periods: string[]; today: string }> {
    const zones = new Map<string, { today: string; tz: string }>();
    const todayOf = async (country: string) => {
      let z = zones.get(country);
      if (!z) {
        const tz = await this.params.countryTimezone(country);
        z = { tz, today: todayIn(tz, now) };
        zones.set(country, z);
      }
      return z;
    };
    const today = (await todayOf(farms[0].country)).today;
    const periods = lastQuarters(today, SNAPSHOT_QUARTERS);
    const inputs = await loadFarmInputs(this.ds, this.params, farms, { from: yearBefore(quarterBounds(periods[0]).start), todayOf });
    return { cells: inputs.flatMap((f) => computeFarmCells(f, periods)), periods, today };
  }

  /**
   * What to do with each period of the window (x-impact.org_frozen_periods): an open period, or one closed for less than 30 days, is recomputed every
   * night; a closed period is frozen once the grace period has passed (and only if somebody contributed) (a farm that enters is never added to the past); when a farm that contributed to a frozen period is no longer
   * consenting (withdrawal, farm detached or deleted, refusal of the measure), the whole period is masked, without recomputing on the owners left.
   */
  private async planOf(orgId: string, farms: ConsentingFarm[], cells: FarmCell[], periods: string[], today: string): Promise<Plan> {
    const freezes: Array<{ period: string; farm_ids: string[]; withdrawn: boolean }> = await this.ds.query(
      `SELECT period, farm_ids, withdrawn FROM parcours_impact_freezes WHERE organisation_id = $1`,
      [orgId],
    );
    const known = new Map(freezes.map((f) => [f.period, f]));
    const consenting = new Set(farms.map((f) => f.id));
    const plan: Plan = { recompute: new Set(), withdraw: [], freeze: [], window: periods };
    for (const p of periods) {
      const frozen = known.get(p);
      if (frozen) {
        if (frozen.withdrawn || frozen.farm_ids.some((id) => !consenting.has(id))) plan.withdraw.push(p);
        continue;
      }
      plan.recompute.add(p);
      // Frozen only after the grace period (late syncs still enter), and never while nobody contributes: an empty period stays open.
      const ids = [...new Set(cells.filter((c) => c.period === p).map((c) => c.farm_id))].sort();
      if (freezeEligible(p, today) && ids.length > 0) plan.freeze.push({ period: p, farm_ids: ids });
    }
    return plan;
  }

  /** One full run for every Structure. Idempotent. A Structure that fails loses its rows (an old state could keep a withdrawn consent). */
  async run(now: Date = new Date()): Promise<RunSummary> {
    const passAt: Date = (await this.ds.query(`SELECT clock_timestamp() AS t`))[0].t; // the database clock, not the process one
    const all = await consentingFarms(this.ds); // read now: the consent of the moment is the one that counts
    const byOrg = new Map<string, ConsentingFarm[]>();
    for (const f of all) byOrg.set(f.organisation_id, [...(byOrg.get(f.organisation_id) ?? []), f]);
    const summary: RunSummary = { organisations: byOrg.size, consenting_farms: all.length, impact_rows: 0, execution_rows: 0, masked_impact_rows: 0, failed_organisations: 0 };
    // Structures with no consenting farm left: nothing of theirs may remain. Always done, whatever happens to the others.
    await this.purgeOthers([...byOrg.keys()]);
    for (const [orgId, farms] of byOrg) {
      try {
        const { cells, periods, today } = await this.cellsOf(farms, now);
        const plan = await this.planOf(orgId, farms, cells, periods, today);
        const computed = cells.filter((c) => plan.recompute.has(c.period));
        const impact = impactRows(computed);
        const exec = executionRows(computed);
        await this.persist(orgId, impact, exec, plan, passAt);
        summary.impact_rows += impact.length;
        summary.execution_rows += exec.length;
        summary.masked_impact_rows += impact.filter((r) => r.masked).length;
      } catch (e) {
        summary.failed_organisations++;
        this.metrics?.parcoursImpactFailures.inc();
        this.logger.error(JSON.stringify({ event: 'parcours_impact_failed', organisation_id: orgId, error: (e as Error).message }));
        await this.purgeOrg(orgId);
      }
    }
    this.logger.log(`instantanes de l'apport : ${JSON.stringify(summary)}`);
    return summary;
  }

  private async purgeOthers(orgIds: string[]): Promise<void> {
    for (const t of ['parcours_impact_snapshots', 'parcours_execution_stats']) {
      await this.ds.query(`DELETE FROM ${t} WHERE organisation_id <> ALL($1::uuid[])`, [orgIds]);
    }
    // The freezes are KEPT and withdrawn: a Structure that comes back must find its closed periods masked, never recomputed on the farms that return.
    await this.ds.query(`UPDATE parcours_impact_freezes SET withdrawn = true, farm_ids = '{}' WHERE organisation_id <> ALL($1::uuid[]) AND NOT withdrawn`, [orgIds]);
  }

  private async purgeOrg(orgId: string): Promise<void> {
    for (const t of ['parcours_impact_snapshots', 'parcours_execution_stats']) await this.ds.query(`DELETE FROM ${t} WHERE organisation_id = $1`, [orgId]);
    await this.ds.query(`UPDATE parcours_impact_freezes SET withdrawn = true, farm_ids = '{}' WHERE organisation_id = $1 AND NOT withdrawn`, [orgId]);
  }

  /**
   * Writes the state of one Structure. Serialised per Structure (advisory lock); a pass that started BEFORE the last change of these rows does not
   * overwrite it (its view of the consents is older than the one already written).
   */
  private async persist(orgId: string, impact: ImpactRow[], exec: ExecutionRow[], plan: Plan, passAt: Date): Promise<void> {
    await this.ds.transaction(async (m) => {
      await m.query(`SELECT pg_advisory_xact_lock(hashtext($1))`, [`parcours-impact:${orgId}`]);
      const newer: Array<{ n: number }> = await m.query(
        `SELECT (SELECT count(*) FROM parcours_impact_snapshots WHERE organisation_id = $1 AND computed_at > $2)
              + (SELECT count(*) FROM parcours_execution_stats WHERE organisation_id = $1 AND computed_at > $2) AS n`,
        [orgId, passAt],
      );
      if (Number(newer[0].n) > 0) {
        this.logger.warn(JSON.stringify({ event: 'parcours_impact_stale_pass_skipped', organisation_id: orgId }));
        return;
      }
      const iIds = impact.map((r) => uuidV5(SNAPSHOT_NAMESPACE, impactKey(r)));
      const recompute = [...plan.recompute];
      await m.query(`DELETE FROM parcours_impact_snapshots WHERE organisation_id = $1 AND ((period = ANY($3::text[]) AND id <> ALL($2::uuid[])) OR period <> ALL($4::text[]))`, [orgId, iIds, recompute, plan.window]);
      for (const [i, r] of impact.entries()) {
        await m.query(
          `INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, parcours, observance_class, masked, contributors, indicators, on_time_bp, on_time_contributors)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
           ON CONFLICT (id) DO UPDATE SET masked = EXCLUDED.masked, contributors = EXCLUDED.contributors, indicators = EXCLUDED.indicators,
             on_time_bp = EXCLUDED.on_time_bp, on_time_contributors = EXCLUDED.on_time_contributors, computed_at = now()
           WHERE (parcours_impact_snapshots.masked, parcours_impact_snapshots.contributors, parcours_impact_snapshots.indicators, parcours_impact_snapshots.on_time_bp, parcours_impact_snapshots.on_time_contributors)
             IS DISTINCT FROM (EXCLUDED.masked, EXCLUDED.contributors, EXCLUDED.indicators, EXCLUDED.on_time_bp, EXCLUDED.on_time_contributors)`,
          [iIds[i], r.organisation_id, r.period, r.speculation, r.parcours, r.observance_class, r.masked, r.contributors, r.indicators === null ? null : JSON.stringify(r.indicators), r.on_time_bp, r.on_time_contributors],
        );
      }
      const eIds = exec.map((r) => uuidV5(SNAPSHOT_NAMESPACE, execKey(r)));
      await m.query(`DELETE FROM parcours_execution_stats WHERE organisation_id = $1 AND ((period = ANY($3::text[]) AND id <> ALL($2::uuid[])) OR period <> ALL($4::text[]))`, [orgId, eIds, recompute, plan.window]);
      for (const [i, r] of exec.entries()) {
        await m.query(
          `INSERT INTO parcours_execution_stats (id, organisation_id, period, speculation, parcours, masked, contributors, stats)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
           ON CONFLICT (id) DO UPDATE SET masked = EXCLUDED.masked, contributors = EXCLUDED.contributors, stats = EXCLUDED.stats, computed_at = now()
           WHERE (parcours_execution_stats.masked, parcours_execution_stats.contributors, parcours_execution_stats.stats)
             IS DISTINCT FROM (EXCLUDED.masked, EXCLUDED.contributors, EXCLUDED.stats)`,
          [eIds[i], r.organisation_id, r.period, r.speculation, r.parcours, r.masked, r.contributors, r.stats === null ? null : JSON.stringify(r.stats)],
        );
      }
      // A frozen period whose contributors are no longer all consenting: every cell and row of the period is emptied (masked), for good.
      for (const p of plan.withdraw) {
        await m.query(
          `UPDATE parcours_impact_snapshots SET masked = true, contributors = NULL, indicators = NULL, on_time_bp = NULL, on_time_contributors = NULL, computed_at = now()
            WHERE organisation_id = $1 AND period = $2 AND NOT masked`,
          [orgId, p],
        );
        await m.query(`UPDATE parcours_execution_stats SET masked = true, contributors = NULL, stats = NULL, computed_at = now() WHERE organisation_id = $1 AND period = $2 AND NOT masked`, [orgId, p]);
        await m.query(`UPDATE parcours_impact_freezes SET withdrawn = true, farm_ids = '{}' WHERE organisation_id = $1 AND period = $2`, [orgId, p]);
      }
      for (const f of plan.freeze) {
        await m.query(`INSERT INTO parcours_impact_freezes (organisation_id, period, farm_ids) VALUES ($1, $2, $3::uuid[]) ON CONFLICT (organisation_id, period) DO NOTHING`, [orgId, f.period, f.farm_ids]);
      }
      await m.query(`DELETE FROM parcours_impact_freezes WHERE organisation_id = $1 AND period <> ALL($2::text[])`, [orgId, plan.window]);
    });
  }
}
