import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Latest consent per (user, scope, organisation) (03 §8): the correlated sub-query of `sharedWith` runs once per farm.
 * Additive and reversible: down drops the index only. 015 is taken by fix/P1-v7-audit-retention.
 */
export class ConsentsSharedIndex1761500000016 implements MigrationInterface {
  name = 'ConsentsSharedIndex1761500000016';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE INDEX consents_shared_idx ON consents (user_id, scope, organisation_id, created_at DESC, id DESC)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS consents_shared_idx`);
  }
}
