import { compareSemver } from './engine/semver';
import { PackDoc } from './engine/types';
import { farmSettingsRejections } from './farm-settings-check';
import { FarmLike } from './params.service';

/** One line of the audit (DEPLOIEMENT.md §5, Q-PAR-WF-06): a stored farm setting the stack rejects. */
export interface FarmSettingsAuditRow {
  farm_id: string;
  object: string | null;
  property: string | null;
  reason: string;
}

export interface StoredFarmSettings extends FarmLike {
  id: string;
  overrides: unknown;
}

/**
 * The stack with the repository sources that would be imported at the next start (same pack code, strictly higher
 * version: ADR-007, ENGINES.md §4.5), so the audit sees the packs about to be deployed. Same order as [stack].
 */
export function withSources(stack: PackDoc[], sources: PackDoc[]): PackDoc[] {
  return stack.map((doc) => {
    const src = sources.find((s) => s.pack === doc.pack && compareSemver(s.version, doc.version) > 0);
    return src ?? doc;
  });
}

/**
 * Read-only audit of the stored farm settings (Q-PAR-WF-06 points 1-3, revue v9-resolution-f M3 and n1): for each farm,
 * its real stack ([stackFor], rollouts and organisation pack included), the sources about to be imported, then the
 * same function as the route (farmSettingsRejections: route checks, then the engine at the farm level). The engine
 * resolution is memoised per stack. Writes nothing.
 */
export async function auditFarmSettings(
  farms: StoredFarmSettings[],
  stackFor: (farm: FarmLike) => Promise<PackDoc[]>,
  sources: PackDoc[] = [],
): Promise<FarmSettingsAuditRow[]> {
  const rows: FarmSettingsAuditRow[] = [];
  const stacks = new Map<string, PackDoc[]>();
  for (const farm of farms) {
    const served = withSources(await stackFor(farm), sources);
    const key = served.map((d) => `${d.pack}@${d.version}`).join('+');
    const stack = stacks.get(key) ?? served;
    stacks.set(key, stack);
    for (const r of farmSettingsRejections(farm.overrides, stack)) {
      rows.push({ farm_id: farm.id, object: r.kind === null ? null : `${r.kind}:${r.code}`, property: r.property, reason: r.reason });
    }
  }
  return rows;
}
