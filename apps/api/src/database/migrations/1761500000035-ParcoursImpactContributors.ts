import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * DI-PARC-02 (lot P2-parcours, F6): `parcours_impact_snapshots.on_time_contributors` = distinct farms behind `on_time_bp` (contract OrgImpactCell).
 * A rate is published only with at least 5 of its own farms: a row whose rate is set has `on_time_contributors >= 5` (CHECK).
 * Return plan (down): the column and its CHECK are dropped. The snapshots are DERIVED data, rebuilt in full by the next nightly run (DI-PARC-02),
 * so nothing that cannot be recomputed is lost; the up never touches another column.
 * Also: the column `farms` of both snapshot tables becomes `contributors` (renamed, no data lost; the down renames it back).
 * Also: two partial indexes on the subject of sales and expenses, read by the nightly margin per subject (sales minus expenses assigned to
 * a batch, DI-PARC-02; EXPLAIN in test/parcours-impact.e2e-spec.ts). Return plan: dropped by the down (an index holds no data).
 */
export class ParcoursImpactContributors1761500000035 implements MigrationInterface {
  name = 'ParcoursImpactContributors1761500000035';

  async up(q: QueryRunner): Promise<void> {
    // Contract x-impact.org_k: the count is of distinct OWNERS, and the field is `contributors` (not `farms`). The k CHECKs follow the column.
    for (const t of ['parcours_impact_snapshots', 'parcours_execution_stats']) {
      const has = await q.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'farms'`, [t]);
      if (has.length) await q.query(`ALTER TABLE ${t} RENAME COLUMN farms TO contributors`);
    }
    await q.query(`ALTER TABLE parcours_impact_snapshots ADD COLUMN IF NOT EXISTS on_time_contributors integer`);
    // Rows written before the column existed carry a rate without its count: the rate is dropped (the next run rewrites the row).
    await q.query(`UPDATE parcours_impact_snapshots SET on_time_bp = NULL WHERE on_time_bp IS NOT NULL AND on_time_contributors IS NULL`);
    await q.query(`ALTER TABLE parcours_impact_snapshots DROP CONSTRAINT IF EXISTS parcours_impact_snapshots_on_time_k_chk`);
    await q.query(`ALTER TABLE parcours_impact_snapshots ADD CONSTRAINT parcours_impact_snapshots_on_time_k_chk CHECK (
      (on_time_bp IS NULL AND on_time_contributors IS NULL) OR (on_time_bp IS NOT NULL AND on_time_contributors IS NOT NULL AND on_time_contributors >= 5 AND NOT masked))`);
    await q.query(`CREATE INDEX IF NOT EXISTS products_sales_subject_idx ON products_sales (subject_id) WHERE subject_id IS NOT NULL AND deleted_at IS NULL`);
    await q.query(`CREATE INDEX IF NOT EXISTS expenses_subject_idx ON expenses (subject_id) WHERE subject_id IS NOT NULL AND deleted_at IS NULL`);
  }

  async down(q: QueryRunner): Promise<void> {
    for (const t of ['parcours_impact_snapshots', 'parcours_execution_stats']) {
      const has = await q.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 AND column_name = 'contributors'`, [t]);
      if (has.length) await q.query(`ALTER TABLE ${t} RENAME COLUMN contributors TO farms`);
    }
    await q.query(`DROP INDEX IF EXISTS expenses_subject_idx`);
    await q.query(`DROP INDEX IF EXISTS products_sales_subject_idx`);
    await q.query(`ALTER TABLE parcours_impact_snapshots DROP CONSTRAINT IF EXISTS parcours_impact_snapshots_on_time_k_chk`);
    await q.query(`ALTER TABLE parcours_impact_snapshots DROP COLUMN IF EXISTS on_time_contributors`);
  }
}
