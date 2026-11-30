import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Audit log, append only (03 section 8, revue securite v5 M11, loi 2024/017). The table itself comes from InitSchema
 * (entity, entity_id, action, actor_id, actor_role, on_behalf_of_farm_id, at, diff); this migration adds what makes it a trail:
 *  - a trigger that refuses UPDATE and TRUNCATE, and DELETE except for a line older than 5 years (GOV-07, dossier 08 section 7),
 *    which is the only purge the nightly retention job may do;
 *  - the indexes of the three reads (history of an entity, actions of an actor, writes made on behalf of a farm) and of the purge.
 * Data cleanup: old `conflict_merge` lines lose their values (irreversible by design: `down` cannot give them back, and must not).
 * Otherwise additive. Return plan (down): drops the trigger, its function and the indexes. The table and its lines are kept, so a rollback
 * never loses evidence; the guard is then to be restored by the next `up`.
 */
export class AuditLogAppendOnly1761500000015 implements MigrationInterface {
  name = 'AuditLogAppendOnly1761500000015';

  async up(q: QueryRunner): Promise<void> {
    // Lines written before this migration by the sync merge copied the whole server row and the whole incoming row (names, places, notes):
    // once the trigger is in place they could never be anonymised. Keep the names of the fields in conflict, drop every value.
    await q.query(`UPDATE audit_log SET diff = jsonb_strip_nulls(jsonb_build_object(
        'incoming_id', diff->'incoming_id',
        'fields', COALESCE((SELECT jsonb_agg(k ORDER BY k) FROM jsonb_object_keys(diff->'incoming') k
                             WHERE diff->'incoming'->k IS DISTINCT FROM diff->'server'->k), '[]'::jsonb)))
      WHERE action = 'conflict_merge' AND jsonb_typeof(diff->'incoming') = 'object'`);
    await q.query(`CREATE INDEX audit_log_entity_idx ON audit_log (entity, entity_id)`);
    await q.query(`CREATE INDEX audit_log_actor_at_idx ON audit_log (actor_id, at)`);
    await q.query(`CREATE INDEX audit_log_farm_at_idx ON audit_log (on_behalf_of_farm_id, at) WHERE on_behalf_of_farm_id IS NOT NULL`);
    await q.query(`CREATE INDEX audit_log_at_idx ON audit_log (at)`);
    await q.query(`CREATE FUNCTION rf_audit_log_guard() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        IF TG_OP = 'DELETE' AND OLD.at < now() - interval '5 years' THEN
          RETURN OLD;
        END IF;
        RAISE EXCEPTION 'audit_log est en ajout seul : % refuse', TG_OP USING ERRCODE = 'insufficient_privilege';
      END
      $$`);
    // The nightly purge runs as the application role, which has no DELETE on audit_log (rf:append-only): it calls this function, owned by
    // the migration account (SECURITY DEFINER). It can only delete what the trigger lets through: lines older than 5 years.
    await q.query(`CREATE FUNCTION rf_purge_audit_log() RETURNS bigint LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
      DECLARE n bigint;
      BEGIN
        DELETE FROM audit_log WHERE at < now() - interval '5 years';
        GET DIAGNOSTICS n = ROW_COUNT;
        RETURN n;
      END
      $$`);
    await q.query(`CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log FOR EACH ROW EXECUTE FUNCTION rf_audit_log_guard()`);
    await q.query(`CREATE TRIGGER audit_log_no_truncate BEFORE TRUNCATE ON audit_log FOR EACH STATEMENT EXECUTE FUNCTION rf_audit_log_guard()`);
    // Marker read by the grants of the application role (rf_app: INSERT and SELECT only on a table tagged this way). The trigger stays as a complement.
    await q.query(`COMMENT ON TABLE audit_log IS 'rf:append-only'`);
  }

  async down(q: QueryRunner): Promise<void> {
    await q.query(`COMMENT ON TABLE audit_log IS NULL`);
    await q.query(`DROP TRIGGER IF EXISTS audit_log_no_truncate ON audit_log`);
    await q.query(`DROP TRIGGER IF EXISTS audit_log_append_only ON audit_log`);
    await q.query(`DROP FUNCTION IF EXISTS rf_purge_audit_log()`);
    await q.query(`DROP FUNCTION IF EXISTS rf_audit_log_guard()`);
    await q.query(`DROP INDEX IF EXISTS audit_log_at_idx`);
    await q.query(`DROP INDEX IF EXISTS audit_log_farm_at_idx`);
    await q.query(`DROP INDEX IF EXISTS audit_log_actor_at_idx`);
    await q.query(`DROP INDEX IF EXISTS audit_log_entity_idx`);
  }
}
