import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Filter keys of the reminder recomputation after a pack publication (ADR-007, revues v8 M-2, v9 N-1):
 * - reminders.protocol_code among OPEN reminders (StudioService.recomputeAffectedReminders), partial like the
 *   other open-reminder indexes (1 M reminders / year, mostly closed);
 * - param_publications (version_id, action, at): pending / done / claimed markers (runPendingRecomputes).
 * Additive only; down drops the two indexes. Plain CREATE INDEX (inside the migration transaction): a short
 * write lock on reminders while it builds, applied during the deployment window (docs/DEPLOIEMENT.md §5).
 */
export class RecomputeIndexes1761500000010 implements MigrationInterface {
  name = 'RecomputeIndexes1761500000010';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(
      `CREATE INDEX reminders_protocol_open_idx ON reminders (protocol_code) WHERE status IN ('a_venir','envoye') AND deleted_at IS NULL`,
    );
    await q.query(`CREATE INDEX param_publications_version_action_idx ON param_publications (version_id, action, at)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS param_publications_version_action_idx`);
    await q.query(`DROP INDEX IF EXISTS reminders_protocol_open_idx`);
  }
}
