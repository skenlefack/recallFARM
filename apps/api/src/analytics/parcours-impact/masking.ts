/**
 * k-anonymity of the Structure aggregates (SEC-PARC-31, 32; RG-SUR-02): a cell backed by fewer than K distinct consenting farms is masked,
 * and a masked cell must not be deducible from a total that stays published (suppression complementaire).
 */
export const K_MIN = 5;

export interface MaskNode {
  id: string;
  /** Node whose farms are the union of its children (a total), or null for a root. */
  parent: string | null;
  /** Distinct consenting farms behind the cell. */
  farms: number;
}

/**
 * Ids of the masked nodes. Rules, repeated until nothing changes:
 *  1. fewer than K farms: masked;
 *  2. a child of a masked node is masked (the total would give the sum of its children);
 *  3. a published total with exactly one masked child: the smallest published sibling is masked too (ties: smallest id),
 *     so that the masked cell is never total minus the others.
 */
export function maskedNodes(nodes: readonly MaskNode[], k = K_MIN): Set<string> {
  const masked = new Set(nodes.filter((n) => n.farms < k).map((n) => n.id));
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
      const hidden = kids.filter((c) => masked.has(c.id));
      if (hidden.length !== 1) continue;
      const open = kids.filter((c) => !masked.has(c.id)).sort((a, b) => a.farms - b.farms || (a.id < b.id ? -1 : 1));
      if (open.length === 0) continue;
      masked.add(open[0].id);
      changed = true;
    }
  }
  return masked;
}
