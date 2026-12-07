import type { QueryRunner } from 'typeorm';

/**
 * Control of the duplicates of `lower(email)` among the live accounts (D-11, ADR-018, E6, review m-13). The unique index
 * `users_email_lower_uq` of migration 026 cannot be built while two live accounts differ only by the case of their address
 * ("A@x.cm", "a@x.cm"): the migration runs this control first and stops with a message listing the IDENTIFIERS only (never an
 * address, never a phone number: the message ends up in logs).
 *
 * Run it by hand, before the deployment, with the owner account: paste EMAIL_DUPLICATES_SQL into psql (it is also printed by
 * `node -e "console.log(require('./dist/database/email-duplicates').EMAIL_DUPLICATES_SQL)"` from apps/api after a build).
 * Resolution = the support, with the written agreement of the product owner (never an automatic merge or delete): keep one
 * address per group, correct or clear the others through the normal profile route.
 */
export const EMAIL_DUPLICATES_SQL = `SELECT lower(email) AS email_key, count(*)::int AS n, array_agg(id ORDER BY created_at, id) AS user_ids
  FROM users
 WHERE email IS NOT NULL AND deleted_at IS NULL
 GROUP BY lower(email)
HAVING count(*) > 1
 ORDER BY count(*) DESC, lower(email)`;

export interface EmailDuplicateGroup {
  n: number;
  user_ids: string[];
}

/** The groups of live accounts sharing a `lower(email)` (the address itself is not returned). */
export async function findEmailDuplicates(q: QueryRunner): Promise<EmailDuplicateGroup[]> {
  const rows: Array<{ n: number; user_ids: string[] }> = await q.query(EMAIL_DUPLICATES_SQL);
  return rows.map((r) => ({ n: r.n, user_ids: r.user_ids }));
}

/** Message of the failure: counts and identifiers only (at most 20 groups shown). */
export function emailDuplicatesMessage(groups: readonly EmailDuplicateGroup[]): string {
  const shown = groups.slice(0, 20).map((g) => `[${g.user_ids.join(', ')}]`).join(' ');
  return (
    `Migration 1761500000026 arretee : ${groups.length} groupe(s) de comptes actifs partagent la meme adresse e-mail a la casse pres ` +
    `(index unique lower(email)). Identifiants par groupe : ${shown}${groups.length > 20 ? ' ...' : ''}. ` +
    `Aucune donnee n'a ete modifiee. Resolution par le support avec l'accord du proprietaire du produit (une adresse par compte), puis relancer. ` +
    `Requete de controle : EMAIL_DUPLICATES_SQL dans src/database/email-duplicates.ts.`
  );
}
