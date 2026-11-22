/** Plain code-unit order (deterministic tie-breaker). */
export const compareText = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);
const text = compareText;

function identifiers(a: string[], b: string[], numericOnly: boolean): number {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const na = /^\d+$/.test(a[i]);
    const nb = /^\d+$/.test(b[i]);
    let c: number;
    if (na && nb) c = Number(a[i]) - Number(b[i]);
    else if (numericOnly || na !== nb) c = na ? -1 : nb ? 1 : text(a[i], b[i]); // numeric identifiers sort first
    else c = text(a[i], b[i]);
    if (c) return c;
  }
  return a.length - b.length;
}

/**
 * Total, deterministic order of pack versions: numeric `major.minor.patch` parts, a pre-release
 * (`-rc.1`) before its release, pre-release identifiers per semver, then plain text as last resort.
 * Single rule for the API: studio draft stacks, served version (pickVersions) and source import
 * (ensureSourcePacks). Mobile `compareSemver` (resolution.dart) agrees on `x.y.z` versions, see ADR-007.
 */
export function compareSemver(a: string, b: string): number {
  const [coreA, ...preA] = a.split('-');
  const [coreB, ...preB] = b.split('-');
  const core = identifiers(coreA.split('.'), coreB.split('.'), true);
  if (core) return core;
  const pa = preA.join('-');
  const pb = preB.join('-');
  if (!pa !== !pb) return pa ? -1 : 1;
  return (pa && identifiers(pa.split('.'), pb.split('.'), false)) || text(a, b);
}
