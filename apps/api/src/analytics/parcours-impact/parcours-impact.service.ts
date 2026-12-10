import { Injectable, Logger } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { todayIn } from '../../common/dates';
import { ParamsService } from '../../params/params.service';
import { uuidV5 } from '../../params/engine/parcours';
import { executionRows, impactRows, type ExecutionRow, type ImpactRow } from './aggregate';
import { computeFarmCells } from './farm-impact';
import { consentingFarms, loadFarmInputs } from './loader';
import { lastQuarters, quarterBounds, yearBefore } from './periods';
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
  ) {}

  /** Contributions of the consenting farms of one Structure, before aggregation. Exposed for the farm view and the tests. */
  async farmCells(organisationId: string, now: Date = new Date()): Promise<FarmCell[]> {
    const farms = (await consentingFarms(this.ds)).filter((f) => f.organisation_id === organisationId);
    return this.cellsOf(farms, now);
  }

  private async cellsOf(farms: ConsentingFarm[], now: Date): Promise<FarmCell[]> {
    if (farms.length === 0) return [];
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
    const periods = lastQuarters((await todayOf(farms[0].country)).today, SNAPSHOT_QUARTERS);
    const inputs = await loadFarmInputs(this.ds, this.params, farms, { from: yearBefore(quarterBounds(periods[0]).start), todayOf });
    return inputs.flatMap((f) => computeFarmCells(f, periods));
  }

  /** One full run for every Structure. Idempotent. */
  async run(now: Date = new Date()): Promise<RunSummary> {
    const all = await consentingFarms(this.ds); // read now: the consent of the moment is the one that counts
    const byOrg = new Map<string, ConsentingFarm[]>();
    for (const f of all) byOrg.set(f.organisation_id, [...(byOrg.get(f.organisation_id) ?? []), f]);
    const summary: RunSummary = { organisations: byOrg.size, consenting_farms: all.length, impact_rows: 0, execution_rows: 0, masked_impact_rows: 0 };
    for (const [orgId, farms] of byOrg) {
      const cells = await this.cellsOf(farms, now);
      const impact = impactRows(cells);
      const exec = executionRows(cells);
      await this.persist(orgId, impact, exec);
      summary.impact_rows += impact.length;
      summary.execution_rows += exec.length;
      summary.masked_impact_rows += impact.filter((r) => r.masked).length;
    }
    // Structures that no longer have any consenting farm: nothing of theirs may remain.
    const orgIds = [...byOrg.keys()];
    for (const t of ['parcours_impact_snapshots', 'parcours_execution_stats']) {
      await this.ds.query(`DELETE FROM ${t} WHERE organisation_id <> ALL($1::uuid[])`, [orgIds]);
    }
    this.logger.log(`instantanes de l'apport : ${JSON.stringify(summary)}`);
    return summary;
  }

  private async persist(orgId: string, impact: ImpactRow[], exec: ExecutionRow[]): Promise<void> {
    await this.ds.transaction(async (m) => {
      const iIds = impact.map((r) => uuidV5(SNAPSHOT_NAMESPACE, impactKey(r)));
      await m.query(`DELETE FROM parcours_impact_snapshots WHERE organisation_id = $1 AND id <> ALL($2::uuid[])`, [orgId, iIds]);
      for (const [i, r] of impact.entries()) {
        await m.query(
          `INSERT INTO parcours_impact_snapshots (id, organisation_id, period, speculation, parcours, observance_class, masked, farms, indicators, on_time_bp, on_time_contributors)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $11)
           ON CONFLICT (id) DO UPDATE SET masked = EXCLUDED.masked, farms = EXCLUDED.farms, indicators = EXCLUDED.indicators,
             on_time_bp = EXCLUDED.on_time_bp, on_time_contributors = EXCLUDED.on_time_contributors, computed_at = now()
           WHERE (parcours_impact_snapshots.masked, parcours_impact_snapshots.farms, parcours_impact_snapshots.indicators, parcours_impact_snapshots.on_time_bp, parcours_impact_snapshots.on_time_contributors)
             IS DISTINCT FROM (EXCLUDED.masked, EXCLUDED.farms, EXCLUDED.indicators, EXCLUDED.on_time_bp, EXCLUDED.on_time_contributors)`,
          [iIds[i], r.organisation_id, r.period, r.speculation, r.parcours, r.observance_class, r.masked, r.farms, r.indicators === null ? null : JSON.stringify(r.indicators), r.on_time_bp, r.on_time_contributors],
        );
      }
      const eIds = exec.map((r) => uuidV5(SNAPSHOT_NAMESPACE, execKey(r)));
      await m.query(`DELETE FROM parcours_execution_stats WHERE organisation_id = $1 AND id <> ALL($2::uuid[])`, [orgId, eIds]);
      for (const [i, r] of exec.entries()) {
        await m.query(
          `INSERT INTO parcours_execution_stats (id, organisation_id, period, speculation, parcours, masked, farms, stats)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
           ON CONFLICT (id) DO UPDATE SET masked = EXCLUDED.masked, farms = EXCLUDED.farms, stats = EXCLUDED.stats, computed_at = now()
           WHERE (parcours_execution_stats.masked, parcours_execution_stats.farms, parcours_execution_stats.stats)
             IS DISTINCT FROM (EXCLUDED.masked, EXCLUDED.farms, EXCLUDED.stats)`,
          [eIds[i], r.organisation_id, r.period, r.speculation, r.parcours, r.masked, r.farms, r.stats === null ? null : JSON.stringify(r.stats)],
        );
      }
    });
  }
}
