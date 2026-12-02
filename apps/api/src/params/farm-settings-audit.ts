import { compareSemver } from './engine/semver';
import { selectPacks } from './engine/resolution';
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
 * The stack with the repository sources that would be imported at the next start (strictly higher version than the served
 * one of the same code: ADR-007, ENGINES.md §4.5), so the audit sees the packs about to be deployed: a source replaces the
 * served version of its pack, and a source of a pack the stack does not hold yet (a new filiere or country pack, the organisation
 * packs already served) joins it when it applies to [farm] (same selection as the stack: selectPacks). Same order as [stack].
 * Limit: every source is assumed published; a source the start only PROPOSES to the studio (failed controls, studio publication
 * behind it: ADR-007) is not told apart here, the script lists the sources it applied so that they can be read against the start logs.
 */
export function withSources(stack: PackDoc[], sources: PackDoc[], farm?: FarmLike): PackDoc[] {
  const replaced = stack.map((doc) => {
    const src = sources.find((s) => s.pack === doc.pack && compareSemver(s.version, doc.version) > 0);
    return src ?? doc;
  });
  if (!farm) return replaced;
  const held = new Set(stack.map((d) => d.pack));
  const fresh = sources.filter((s) => !held.has(s.pack) && s.level !== 'org');
  if (!fresh.length) return replaced;
  const orgCodes = stack.filter((d) => d.level === 'org').map((d) => d.pack);
  return selectPacks([...replaced, ...fresh], farm, orgCodes);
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
    const served = withSources(await stackFor(farm), sources, farm);
    const key = served.map((d) => `${d.pack}@${d.version}`).join('+');
    const stack = stacks.get(key) ?? served;
    stacks.set(key, stack);
    for (const r of farmSettingsRejections(farm.overrides, stack)) {
      rows.push({ farm_id: farm.id, object: r.kind === null ? null : `${r.kind}:${r.code}`, property: r.property, reason: r.reason });
    }
  }
  return rows;
}

/** The connection URL of the audit: read-only session, the `options` already in the URL kept (statement_timeout, search_path...). */
export function readOnlyUrl(databaseUrl: string): string {
  const url = new URL(databaseUrl);
  url.searchParams.set('options', [url.searchParams.get('options'), '-c default_transaction_read_only=on'].filter(Boolean).join(' '));
  return url.toString();
}
