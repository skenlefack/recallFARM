/**
 * Purge de conservation de `membership_scope_history` (migration 018, registre T-12, revue v8 MAJ-1). Lancee par le PROPRIETAIRE, jamais par
 * l'API : le role applicatif n'a pas EXECUTE sur `rf_purge_membership_scope_history`, sinon il pourrait effacer une revocation (basculer
 * users.deleted_at ou farms.deleted_at, purger, remettre). La fonction n'efface que les lignes d'un compte clos depuis plus de 35 jours ou d'une
 * ferme supprimee depuis plus de 5 ans (preuve par la date d'audit_log, non antidatable) et journalise chaque couple purge dans audit_log.
 */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

/** Nombre de lignes purgees (et autant de lignes d'audit `membership_scope_history` / `purge`). */
export async function purgeScopeHistory(db: Queryable): Promise<number> {
  const res = (await db.query(`SELECT rf_purge_membership_scope_history() AS n`)) as Array<{ n: number | string }> | { rows: Array<{ n: number | string }> };
  const rows = Array.isArray(res) ? res : res.rows;
  return Number(rows[0]?.n ?? 0);
}
