import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * P0.1 sync-perf (revue) :
 * - sync_push_locks : bail par (user, device) qui serialise les pushes sans garder de connexion (SYNC-BUSY) ;
 * - sync_receipts : la cle devient (entity_id, client_rev, user_id, device_id) pour que deux appareils qui poussent
 *   le meme (id, client_rev) ne se masquent pas l'un l'autre. user_id / device_id deviennent NOT NULL
 *   (valeurs sentinelles pour d'eventuelles anciennes lignes sans valeur).
 * Reversible : down remet la cle (entity_id, client_rev) en gardant un seul recu par couple (ce sont des recus de rejeu,
 * pas des donnees metier : le rejeu d'un changement supprime se traitera comme un nouveau changement), rend les colonnes
 * nullables et supprime la table de baux.
 */
export class SyncPushLocks1761500000006 implements MigrationInterface {
  name = 'SyncPushLocks1761500000006';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`CREATE TABLE sync_push_locks (
      user_id uuid NOT NULL,
      device_id text NOT NULL,
      owner uuid NOT NULL,
      expires_at timestamptz NOT NULL,
      PRIMARY KEY (user_id, device_id)
    )`);
    await q.query(`UPDATE sync_receipts SET device_id = '' WHERE device_id IS NULL`);
    await q.query(`UPDATE sync_receipts SET user_id = '00000000-0000-0000-0000-000000000000' WHERE user_id IS NULL`);
    await q.query(`ALTER TABLE sync_receipts ALTER COLUMN device_id SET NOT NULL, ALTER COLUMN user_id SET NOT NULL`);
    await q.query(`ALTER TABLE sync_receipts DROP CONSTRAINT sync_receipts_pkey`);
    await q.query(`ALTER TABLE sync_receipts ADD CONSTRAINT sync_receipts_pkey PRIMARY KEY (entity_id, client_rev, user_id, device_id)`);
  }

  public async down(q: QueryRunner): Promise<void> {
    // A CTE: an unqualified DELETE ... RETURNING resolves to [rows, rowCount] through TypeORM, a SELECT resolves to the rows.
    const removed: Array<{ n: number }> = await q.query(
      `WITH d AS (DELETE FROM sync_receipts a USING sync_receipts b WHERE a.entity_id = b.entity_id AND a.client_rev = b.client_rev AND a.ctid > b.ctid RETURNING 1)
       SELECT count(*)::int AS n FROM d`,
    );
    // Runbook (apps/api/README.md, "Sync performance"): the count below is the number of duplicate replay receipts dropped.
    // eslint-disable-next-line no-console
    console.warn(`[SyncPushLocks.down] ${removed[0].n} duplicate sync_receipts removed (one receipt kept per entity_id + client_rev)`);
    await q.query(`ALTER TABLE sync_receipts DROP CONSTRAINT sync_receipts_pkey`);
    await q.query(`ALTER TABLE sync_receipts ADD CONSTRAINT sync_receipts_pkey PRIMARY KEY (entity_id, client_rev)`);
    await q.query(`ALTER TABLE sync_receipts ALTER COLUMN device_id DROP NOT NULL, ALTER COLUMN user_id DROP NOT NULL`);
    await q.query(`UPDATE sync_receipts SET device_id = NULL WHERE device_id = ''`);
    await q.query(`UPDATE sync_receipts SET user_id = NULL WHERE user_id = '00000000-0000-0000-0000-000000000000'`);
    await q.query(`DROP TABLE IF EXISTS sync_push_locks`);
  }
}
