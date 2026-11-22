import { PackDoc } from '../params/engine/types';

const text = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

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

/**
 * Stacks used by the studio to validate, test and simulate a draft (Q-PAR-PHONE-03).
 * Same composition as ParamsService.baseStack: every global pack, then EVERY filière pack (ordered by
 * pack code), then the country pack of `country`, then the draft itself if it is an organisation pack.
 * One version per pack code: the highest published one (compareSemver; callers exclude progressive
 * rollouts), the draft replacing every published version of its own pack. No species, no country in code.
 */
export function draftStack(published: PackDoc[], draft: PackDoc, country: string | null): PackDoc[] {
  const latest = new Map<string, PackDoc>();
  for (const p of published) {
    if (p.pack === draft.pack || p.level === 'org') continue;
    const cur = latest.get(p.pack);
    if (!cur || compareSemver(p.version, cur.version) > 0) latest.set(p.pack, p);
  }
  const docs = [...latest.values(), draft];
  const level = (l: string) => docs.filter((p) => p.level === l).sort((a, b) => text(a.pack, b.pack)); // codes unique here
  const countryOf = (p: PackDoc) => p.country ?? p.pack.slice('pays.'.length);
  return [
    ...level('global'),
    ...level('filiere'),
    ...(country ? docs.filter((p) => p.level === 'pays' && countryOf(p) === country) : []),
    ...(draft.level === 'org' ? [draft] : []),
  ];
}

/**
 * Countries a draft is checked against (documented rule, packages/params/ENGINES.md §1):
 * - country pack: its own country (`country` of the document, else the pack's scope);
 * - organisation pack: the organisation's country;
 * - global or filière pack (or an organisation without country): DEFAULT_COUNTRY of the deployment
 *   when configured, else EVERY published country pack; with no country pack at all, one stack
 *   without country (global + filières).
 */
export function draftCountries(
  draft: PackDoc,
  ctx: { scopeRef?: string | null; orgCountry?: string | null; published: PackDoc[]; defaultCountry: string },
): Array<string | null> {
  if (draft.level === 'pays') {
    const own = draft.country ?? ctx.scopeRef ?? null;
    if (own) return [own];
  }
  if (draft.level === 'org' && ctx.orgCountry) return [ctx.orgCountry];
  if (ctx.defaultCountry) return [ctx.defaultCountry];
  const all = [...new Set(ctx.published.filter((p) => p.level === 'pays').map((p) => p.country ?? p.pack.slice('pays.'.length)))].sort();
  return all.length ? all : [null];
}
