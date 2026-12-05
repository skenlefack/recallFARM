import { useQuery } from '@tanstack/react-query';
import { routingApi, type CountryMethods } from '../../api/aggregators';
import { useAuth } from '../auth';
import { aggregatorRights, methodLabel } from './common';

/** Cles react-query partagees par les ecrans de paiement (aucun ecran n'importe celle d'un autre). */
export const AGGREGATORS_KEY = ['admin-aggregators'] as const;
export const ROUTING_KEY = ['admin-payment-routing'] as const;

/**
 * Pays des packs publies et leurs moyens (`countries` du routage) : les libelles des moyens viennent des packs, jamais du code.
 * Meme requete que l'ecran de routage (cache partage). Vide tant que la liste charge ou si le role ne peut pas lire le routage.
 */
export function usePacks(): { countries: CountryMethods[]; loading: boolean } {
  const { me } = useAuth();
  const readable = aggregatorRights(me).read;
  const q = useQuery({ queryKey: ROUTING_KEY, queryFn: routingApi.get, select: (v) => v.countries ?? [], enabled: readable });
  // role sans droit de lecture du routage (support) : pas de pack, jamais d'attente ; en chargement, l'ecran montre « — », jamais le code
  return { countries: q.data ?? [], loading: readable && q.isLoading };
}

export const useCountries = (): CountryMethods[] => usePacks().countries;

/** Libelle d'un moyen pour une cellule : « — » pendant le chargement des packs, puis le libelle du pack, a defaut le code rendu lisible. */
export const methodCell = (packs: { countries: CountryMethods[]; loading: boolean }, code: string): string => (packs.loading ? '—' : methodLabel(packs.countries, code));
