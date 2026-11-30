/**
 * Filieres publiees, tirees des packs (R-SPEC-10, Q-PAR-SPEC-01) : aucune liste de speculations dans le code.
 * Source : `entities` de GET /v1/params/resolved (un pack filiere par entite fournie) ; l'alias canonique est la
 * premiere `speculations` du pack, a defaut l'espece de son entite ; le libelle vient de l'i18n du pack.
 */
import { useMemo } from 'react';
import { useQueries, useQuery } from '@tanstack/react-query';
import { api } from '../api/endpoints';
import type { PackContent, ResolvedParams } from '../api/types';
import { getLocale } from './i18n';

export interface FiliereOption {
  /** Alias canonique, valeur du filtre `speculation`. */
  value: string;
  label: string;
  /** `code@version` du pack filiere. */
  pack: string;
}

/** Packs filiere distincts de la resolution, dans l'ordre des entites. */
export function packsOf(resolved: ResolvedParams | undefined): { code: string; version: string; species: string }[] {
  const seen = new Set<string>();
  const out: { code: string; version: string; species: string }[] = [];
  for (const e of Object.values(resolved?.entities ?? {})) {
    if (seen.has(e.pack)) continue;
    seen.add(e.pack);
    const at = e.pack.lastIndexOf('@');
    if (at < 1) continue;
    out.push({ code: e.pack.slice(0, at), version: e.pack.slice(at + 1), species: e.species });
  }
  return out;
}

export function buildFilieres(resolved: ResolvedParams | undefined, contents: (PackContent | undefined)[], lang: 'fr' | 'en' = 'fr'): FiliereOption[] {
  const packs = packsOf(resolved);
  const labels = resolved?.i18n?.[lang] ?? resolved?.i18n?.fr ?? {};
  const out: FiliereOption[] = [];
  packs.forEach((p, i) => {
    const c = contents[i];
    const own = c?.i18n?.[lang] ?? c?.i18n?.fr ?? {};
    const alias = c?.speculations?.[0] ?? p.species;
    if (out.some((o) => o.value === alias)) return;
    out.push({ value: alias, label: own[alias] ?? labels[alias] ?? own[p.species] ?? labels[p.species] ?? alias, pack: `${p.code}@${p.version}` });
  });
  return out;
}

/**
 * `country` : le pays de l'organisation (comme le tableau de bord, qui lit les packs de ce pays) ; absent = pays du compte.
 * Le contenu d'une version publiee est immuable (RG-PAR-03) : il reste en cache pour la session.
 */
export function useFilieres(country?: string, enabled = true) {
  const lang = getLocale();
  const resolved = useQuery({ queryKey: ['params-resolved', country ?? null], queryFn: () => api.resolvedParams({ country }), staleTime: 5 * 60_000, enabled });
  const packs = packsOf(resolved.data);
  const contents = useQueries({
    queries: packs.map((p) => ({ queryKey: ['pack-content', p.code, p.version], queryFn: () => api.packContent(p.code, p.version), staleTime: Infinity })),
  });
  const stamp = contents.map((q) => q.dataUpdatedAt).join(',');
  const options = useMemo(
    () => buildFilieres(resolved.data, contents.map((q) => q.data?.content), lang),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [resolved.data, stamp, lang],
  );
  return {
    options,
    isLoading: resolved.isLoading || contents.some((q) => q.isLoading),
    isError: resolved.isError,
    error: resolved.error,
    refetch: () => resolved.refetch(),
  };
}
