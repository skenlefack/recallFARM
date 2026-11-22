import { PackDoc } from '../params/engine/types';

/**
 * Stacks used by the studio to validate, test and simulate a draft (Q-PAR-PHONE-03).
 * Same composition as ParamsService.baseStack: every global pack, then EVERY filière pack (ordered by
 * pack code), then the country pack of `country`, then the draft itself if it is an organisation pack.
 * The draft replaces the published version of the same pack code. The code names no species, no country.
 */
export function draftStack(published: PackDoc[], draft: PackDoc, country: string | null): PackDoc[] {
  const docs = [...published.filter((p) => p.pack !== draft.pack && p.level !== 'org'), draft];
  const byCode = (a: PackDoc, b: PackDoc) => (a.pack < b.pack ? -1 : 1); // pack codes are unique
  const level = (l: string) => docs.filter((p) => p.level === l).sort(byCode);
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
