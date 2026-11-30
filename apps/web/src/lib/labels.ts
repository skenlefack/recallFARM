/** Libelles des codes de maladie, tires de l'i18n des packs servis (GET /params/resolved), jamais d'une table du code. */
import { useQuery } from '@tanstack/react-query';
import { api } from '../api/endpoints';
import { getLocale } from './i18n';

/** Lisible sans dictionnaire : `variole_aviaire` -> « Variole aviaire ». */
export function humanize(code: string): string {
  const s = code.replace(/_/g, ' ');
  return s.charAt(0).toUpperCase() + s.slice(1);
}

export function useLabels(): (code: string | null | undefined) => string {
  const q = useQuery({ queryKey: ['params-resolved', null], queryFn: () => api.resolvedParams(), staleTime: 5 * 60_000 });
  const lang = getLocale();
  const map = q.data?.i18n?.[lang] ?? q.data?.i18n?.fr ?? {};
  return (code) => (code ? (map[code] ?? humanize(code)) : '—');
}
