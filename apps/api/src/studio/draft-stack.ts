import { PackDoc } from '../params/engine/types';
import { compareSemver, compareText as text } from '../params/engine/semver';

// Single source of the version order, shared with ParamsService (pickVersions, ensureSourcePacks).
export { compareSemver };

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
