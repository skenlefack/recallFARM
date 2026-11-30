import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Keyset pagination of GET /me/consents (created_at DESC, id DESC per account, revue contrats v6 m1): the existing
 * consents_user_idx is ordered by scope first. Additive and reversible: down drops the index only.
 */
export class ConsentsKeysetIndex1761500000014 implements MigrationInterface {
  name = 'ConsentsKeysetIndex1761500000014';

  async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE INDEX consents_user_created_id_idx ON consents (user_id, created_at DESC, id DESC)`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP INDEX IF EXISTS consents_user_created_id_idx`);
  }
}
