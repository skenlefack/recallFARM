import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Pull cursor that never skips a write (RG-SYN-01). sync_version comes from a sequence, but versions do not follow the commit
 * order: a transaction A that took version 10 and commits after a transaction B (version 11) must not be passed over by a device whose
 * cursor already reached 11. The cursor sent by pull is therefore bounded by the lowest version still held by a transaction in flight.
 *
 * How: the first write of a transaction takes a shared advisory lock whose key IS its version (the lowest one of that transaction:
 * the next ones are higher; one lock per transaction, never per row). Locks are released when the transaction ends, after the commit is
 * visible. `rf_sync_safe_cursor()` reads, under a short session mutex that the trigger also takes around "nextval + lock" (so that
 * no version exists without its lock being visible), the last version handed out and the lowest version locked in pg_locks:
 * cursor = min(last version, lowest locked version - 1).
 * Additive: only replaces rf_bump_sync_version() and adds a function. down restores the previous trigger function.
 * The mutex key is -1 (never a version: versions start at 1); version locks are the ShareLock advisory locks.
 */
export class SyncCursorSafe1761500000013 implements MigrationInterface {
  name = 'SyncCursorSafe1761500000013';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE OR REPLACE FUNCTION rf_bump_sync_version() RETURNS trigger AS $$
      DECLARE v bigint;
      BEGIN
        IF coalesce(current_setting('rf.sync_locked', true), '') <> 'on' THEN
          PERFORM pg_advisory_lock(-1);
          BEGIN
            v := nextval('sync_version_seq');
            PERFORM pg_advisory_xact_lock_shared(v);
          EXCEPTION WHEN OTHERS THEN
            PERFORM pg_advisory_unlock(-1);
            RAISE;
          END;
          PERFORM pg_advisory_unlock(-1);
          PERFORM set_config('rf.sync_locked', 'on', true);
        ELSE
          v := nextval('sync_version_seq');
        END IF;
        NEW.sync_version := v;
        IF TG_OP = 'UPDATE' THEN NEW.updated_at := now(); END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await q.query(`
      CREATE OR REPLACE FUNCTION rf_sync_safe_cursor() RETURNS bigint AS $$
      DECLARE l bigint; m bigint;
      BEGIN
        PERFORM pg_advisory_lock(-1);
        BEGIN
          SELECT CASE WHEN is_called THEN last_value ELSE 0 END INTO l FROM sync_version_seq;
          SELECT min((classid::bigint << 32) | objid::bigint) INTO m
            FROM pg_locks WHERE locktype = 'advisory' AND mode = 'ShareLock' AND granted AND objsubid = 1;
        EXCEPTION WHEN OTHERS THEN
          PERFORM pg_advisory_unlock(-1);
          RAISE;
        END;
        PERFORM pg_advisory_unlock(-1);
        RETURN LEAST(l, coalesce(m - 1, l));
      END $$ LANGUAGE plpgsql`);
  }

  public async down(q: QueryRunner): Promise<void> {
    await q.query(`DROP FUNCTION IF EXISTS rf_sync_safe_cursor()`);
    await q.query(`
      CREATE OR REPLACE FUNCTION rf_bump_sync_version() RETURNS trigger AS $$
      BEGIN
        NEW.sync_version := nextval('sync_version_seq');
        IF TG_OP = 'UPDATE' THEN NEW.updated_at := now(); END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
  }
}
