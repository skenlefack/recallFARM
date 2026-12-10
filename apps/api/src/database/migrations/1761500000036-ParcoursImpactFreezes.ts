import { MigrationInterface, QueryRunner } from 'typeorm';

/** Schema that receives the table when the migration is undone (the down never drops a row). */
export const FREEZES_BACKUP_TABLE = 'rf_backup_parcours_freeze.parcours_impact_freezes';

/**
 * DI-PARC-02 (2nd security review, contract x-impact.org_frozen_periods): the snapshot of a CLOSED period is frozen. This table remembers, per
 * Structure and period, which farms contributed when it was frozen: a farm that enters is never added to the past, and when one of them is no
 * longer consenting the whole period is masked (`withdrawn`, for good). Internal: never served to a Structure.
 * Return plan (down): the rows are COPIED to rf_backup_parcours_freeze before the table is dropped; the next up puts them back. Without them a
 * frozen period would be recomputed on the owners left, which is exactly what the freeze forbids.
 */
export class ParcoursImpactFreezes1761500000036 implements MigrationInterface {
  name = 'ParcoursImpactFreezes1761500000036';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE IF NOT EXISTS parcours_impact_freezes (
      organisation_id uuid NOT NULL CONSTRAINT parcours_impact_freezes_organisation_id_fk REFERENCES organisations(id),
      period text NOT NULL CHECK (period ~ '^[0-9]{4}-(Q[1-4]|S[12])$'),
      farm_ids uuid[] NOT NULL DEFAULT '{}',
      withdrawn boolean NOT NULL DEFAULT false,
      frozen_at timestamptz NOT NULL DEFAULT now(),
      PRIMARY KEY (organisation_id, period)
    )`);
    const saved = (await q.query(`SELECT to_regclass($1) AS t`, [FREEZES_BACKUP_TABLE]))[0].t;
    if (saved) {
      await q.query(
        `INSERT INTO parcours_impact_freezes (organisation_id, period, farm_ids, withdrawn, frozen_at)
         SELECT b.organisation_id, b.period, b.farm_ids, b.withdrawn, b.frozen_at FROM ${FREEZES_BACKUP_TABLE} b
          WHERE EXISTS (SELECT 1 FROM organisations o WHERE o.id = b.organisation_id) ON CONFLICT DO NOTHING`,
      );
      await q.query(`DROP SCHEMA rf_backup_parcours_freeze CASCADE`);
    }
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`CREATE SCHEMA IF NOT EXISTS rf_backup_parcours_freeze`);
    await q.query(`DROP TABLE IF EXISTS ${FREEZES_BACKUP_TABLE}`);
    await q.query(`CREATE TABLE ${FREEZES_BACKUP_TABLE} AS SELECT * FROM parcours_impact_freezes`);
    await q.query(`DROP TABLE parcours_impact_freezes`);
  }
}
