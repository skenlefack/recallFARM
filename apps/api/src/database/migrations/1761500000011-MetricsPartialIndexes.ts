import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Partial indexes read by the gauges of GET /v1/metrics (ADR-010), at every scrape, without a time window:
 * - outbound_pending_idx: queued messages ("en_file") per channel, oldest first;
 * - payments_open_age_idx: open payments (initie, en_attente, a_verifier), oldest first.
 * Both stay tiny (the open rows are a handful among millions). The payment predicate must stay equal to
 * OPEN_PAYMENT_STATUSES (billing.constants.ts; compared with the base in test/migrations.e2e-spec.ts).
 * Additive only; down drops the two indexes. Plain CREATE INDEX in the migration transaction (short write lock while
 * building, deployment window, docs/DEPLOIEMENT.md §5: creation CONCURRENTLY a la main au-dela de quelques millions de lignes).
 */
export class MetricsPartialIndexes1761500000011 implements MigrationInterface {
  name = 'MetricsPartialIndexes1761500000011';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE INDEX outbound_pending_idx ON outbound_messages (channel, queued_at) WHERE status = 'en_file'`);
    await q.query(`CREATE INDEX payments_open_age_idx ON payments (created_at) WHERE status IN ('initie', 'en_attente', 'a_verifier')`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS payments_open_age_idx`);
    await q.query(`DROP INDEX IF EXISTS outbound_pending_idx`);
  }
}
