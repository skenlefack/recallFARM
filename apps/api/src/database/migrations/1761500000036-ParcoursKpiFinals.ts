import { MigrationInterface, QueryRunner } from 'typeorm';

/** Schema (distinct from the one of migration 034, which the down of 034 empties) that receives the closing values when the migration is undone (the down never drops a value: DI-PARC-02, ADR-023). */
export const KPI_FINALS_BACKUP_TABLE = 'rf_backup_parcours_kpi.enrollment_kpi_finals';

/**
 * DI-PARC-02 (Q-PARC-BE01-02, contract x-impact): `parcours_enrollments.kpi_finals` = final value of each indicator of the parcours
 * ({indicator code: number | null}), written by the server when the enrollment is closed (BE-PARC-01) and read by the nightly Structure
 * snapshots (the SAME values as the farm view). Additive and nullable: a row without it keeps working.
 * Return plan (down): the values are COPIED to rf_backup_parcours_kpi.enrollment_kpi_finals before the column is dropped; the next up puts them
 * back and drops the copy. Nothing computed at closing time is lost.
 */
export class ParcoursKpiFinals1761500000036 implements MigrationInterface {
  name = 'ParcoursKpiFinals1761500000036';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`ALTER TABLE parcours_enrollments ADD COLUMN IF NOT EXISTS kpi_finals jsonb CHECK (kpi_finals IS NULL OR jsonb_typeof(kpi_finals) = 'object')`);
    const saved = (await q.query(`SELECT to_regclass($1) AS t`, [KPI_FINALS_BACKUP_TABLE]))[0].t;
    if (saved) {
      await q.query(`UPDATE parcours_enrollments e SET kpi_finals = b.kpi_finals FROM ${KPI_FINALS_BACKUP_TABLE} b WHERE b.enrollment_id = e.id`);
      await q.query(`DROP SCHEMA rf_backup_parcours_kpi CASCADE`);
    }
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`CREATE SCHEMA IF NOT EXISTS rf_backup_parcours_kpi`);
    await q.query(`DROP TABLE IF EXISTS ${KPI_FINALS_BACKUP_TABLE}`);
    await q.query(`CREATE TABLE ${KPI_FINALS_BACKUP_TABLE} AS SELECT id AS enrollment_id, kpi_finals FROM parcours_enrollments WHERE kpi_finals IS NOT NULL`);
    await q.query(`ALTER TABLE parcours_enrollments DROP COLUMN IF EXISTS kpi_finals`);
  }
}
