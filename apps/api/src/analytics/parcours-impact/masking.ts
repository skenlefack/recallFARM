/**
 * k-anonymity of the Structure aggregates (SEC-PARC-31, 32; RG-SUR-02). K counts DISTINCT OWNERS (one person may own several farms), never rows.
 * A cell backed by fewer than K owners is masked, and nothing masked may be deducible from a total that stays published (suppression complementaire).
 */
export const K_MIN = 5;

export interface MaskNode {
  id: string;
  /** Node whose owners are (a superset of) the union of its children (a total), or null for a root. */
  parent: string | null;
  /** The distinct consenting owners behind the cell (empty for an empty cell: it exists so that the set of rows never depends on the data). */
  owners: ReadonlySet<string>;
}

/**
 * Ids of the masked nodes. Rules, repeated until nothing changes:
 *  1. fewer than K owners: masked (an empty cell too);
 *  2. a child of a masked node is masked (the children would add up to the total);
 *  3. under a published total, the distinct owners hidden in masked children (the union of their sets) must reach K: while it is above 0 and below K, the
 *     smallest published sibling is masked as well (ties: smallest id); with no sibling left, the total itself is masked.
 *     Then "total - published siblings" is the union of at least K owners, never a cell of fewer.
 */
export function maskedNodes(nodes: readonly MaskNode[], k = K_MIN): Set<string> {
  const masked = new Set(nodes.filter((n) => n.owners.size < k).map((n) => n.id));
  const children = new Map<string, MaskNode[]>();
  for (const n of nodes) if (n.parent !== null) children.set(n.parent, [...(children.get(n.parent) ?? []), n]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of nodes) {
      if (n.parent !== null && masked.has(n.parent) && !masked.has(n.id)) {
        masked.add(n.id);
        changed = true;
      }
    }
    for (const [parent, kids] of children) {
      if (masked.has(parent)) continue;
      // the UNION of the owners of the masked children (one owner may sit in several of them), not the sum of their counts
      const hiddenOwners = new Set<string>();
      for (const c of kids) if (masked.has(c.id)) for (const o of c.owners) hiddenOwners.add(o);
      const hidden = hiddenOwners.size;
      if (hidden === 0 || hidden >= k) continue;
      const open = kids.filter((c) => !masked.has(c.id)).sort((a, b) => a.owners.size - b.owners.size || (a.id < b.id ? -1 : 1));
      masked.add(open.length ? open[0].id : parent);
      changed = true;
    }
  }
  return masked;
}
