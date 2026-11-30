import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Pull cursor that never skips a write (RG-SYN-01). sync_version comes from a sequence, but versions do not follow the commit
 * order: a transaction A that took version 10 and commits after a transaction B (version 11) must not be passed over by a device whose
 * cursor already reached 11. The cursor sent by pull is therefore bounded by the versions still held by transactions in flight.
 *
 * Mechanism (no session lock, no mutex: nothing survives a cancelled statement, a pull never blocks a writer):
 * - the first write of a transaction reads k = last version handed out (none yet: start - 1, at least 0), takes the SHARED transaction advisory lock whose
 *   bigint key is k, THEN calls nextval. So every version v of that transaction is > k, and the lock exists before v does.
 *   One lock per transaction (guc rf.sync_locked, local to the transaction and to its savepoints), never one per row.
 * - rf_sync_safe_cursor() reads L = last version handed out, THEN m = lowest key among the granted ShareLock advisory locks of THIS
 *   database (pg_locks lists the whole cluster), and returns min(L, m).
 *
 * Invariant: every version of a transaction still in flight is > the returned cursor.
 *   Let T be in flight when m is read, v one of its versions, and k_T its lock key (v > k_T, lock held until T ends).
 *   (a) v > L: the cursor is <= L < v.
 *   (b) v <= L: nextval(v) ran before L was read, the lock of T (taken before nextval) was granted before, and T is still in flight, so
 *       the lock is in pg_locks when m is read: m <= k_T < v, the cursor is <= m < v.
 *   A transaction that ended before m was read has committed (visible to every later statement: the commit is visible before its locks
 *   are released) or rolled back. The rows of a pull are read AFTER the cursor, with the condition sync_version <= cursor.
 * Assumption: sync_version_seq has CACHE 1 (the default, InitSchema): with a cache, a backend would serve values below last_value that
 * another backend already published. Checked by test/migrations.e2e-spec.ts (pg_sequences.cache_size = 1); do not change it.
 *
 * Advisory key space (README, docs/plan/requests.md): the version locks are SHARED locks with a single bigint key (pg_locks.objsubid = 1).
 * The other uses (billing and USSD: hashtextextended, params: hashtext) take EXCLUSIVE locks, which the cursor ignores (mode = ShareLock).
 * A new use must take an exclusive lock or the two-int4 form (objsubid = 2).
 * Additive: only replaces rf_bump_sync_version() and adds a function. down restores the function of InitSchema.
 */
export class SyncCursorSafe1761500000013 implements MigrationInterface {
  name = 'SyncCursorSafe1761500000013';

  public async up(q: QueryRunner): Promise<void> {
    await q.query(`
      CREATE OR REPLACE FUNCTION rf_bump_sync_version() RETURNS trigger AS $$
      DECLARE k bigint;
      BEGIN
        IF coalesce(current_setting('rf.sync_locked', true), '') <> 'on' THEN
          SELECT CASE WHEN is_called THEN last_value ELSE greatest(last_value - 1, 0) END INTO k FROM sync_version_seq;
          PERFORM pg_advisory_xact_lock_shared(k);
          PERFORM set_config('rf.sync_locked', 'on', true);
        END IF;
        NEW.sync_version := nextval('sync_version_seq');
        IF TG_OP = 'UPDATE' THEN NEW.updated_at := now(); END IF;
        RETURN NEW;
      END $$ LANGUAGE plpgsql`);
    await q.query(`
      CREATE OR REPLACE FUNCTION rf_sync_safe_cursor() RETURNS bigint AS $$
      DECLARE l bigint; m bigint;
      BEGIN
        IF pg_is_in_recovery() THEN
          RAISE EXCEPTION 'rf_sync_safe_cursor: curseur non sur sur un replica (les verrous ne sont pas visibles)' USING ERRCODE = '55000';
        END IF;
        SELECT CASE WHEN is_called THEN last_value ELSE greatest(last_value - 1, 0) END INTO l FROM sync_version_seq;
        SELECT min((classid::bigint << 32) | objid::bigint) INTO m
          FROM pg_locks
         WHERE locktype = 'advisory' AND mode = 'ShareLock' AND granted AND objsubid = 1
           AND database = (SELECT oid FROM pg_database WHERE datname = current_database());
        RETURN LEAST(l, coalesce(m, l));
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
