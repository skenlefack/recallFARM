import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Subjects whose reminder recomputation failed unexpectedly while their act was being pushed (Q-PAR-WF-08 (3), RG-SYN-01):
 * the act is applied, the subject waits here (`recompute_pending`) and is recomputed by RemindersService.retryPendingRecomputes.
 * Ids and a short error type only, no personal data. Additive; return plan (down): drops the table (the rows only say « to recompute »,
 * the next act of the subject recomputes it anyway). The application role gets its rights from the grants loop (app-role.ts).
 */
export class ReminderRecomputePending1761500000019 implements MigrationInterface {
  name = 'ReminderRecomputePending1761500000019';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE reminder_recompute_pending (
      subject_type text NOT NULL,
      subject_id uuid NOT NULL,
      farm_id uuid,
      since timestamptz NOT NULL DEFAULT now(),
      attempts int NOT NULL DEFAULT 1,
      last_error text,
      PRIMARY KEY (subject_type, subject_id)
    )`);
    await q.query(`CREATE INDEX reminder_recompute_pending_since_idx ON reminder_recompute_pending (since)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP TABLE IF EXISTS reminder_recompute_pending`);
  }
}
