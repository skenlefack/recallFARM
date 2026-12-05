import { useQuery } from '@tanstack/react-query';
import { routingApi, type CountryMethods } from '../../api/aggregators';
import { useAuth } from '../auth';
import { aggregatorRights } from './common';

/** Cles react-query partagees par les ecrans de paiement (aucun ecran n'importe celle d'un autre). */
export const AGGREGATORS_KEY = ['admin-aggregators'] as const;
export const ROUTING_KEY = ['admin-payment-routing'] as const;

/**
 * Pays des packs publies et leurs moyens (`countries` du routage) : les libelles des moyens viennent des packs, jamais du code.
 * Meme requete que l'ecran de routage (cache partage). Vide tant que la liste charge ou si le role ne peut pas lire le routage.
 */
export function useCountries(): CountryMethods[] {
  const { me } = useAuth();
  const q = useQuery({ queryKey: ROUTING_KEY, queryFn: routingApi.get, select: (v) => v.countries ?? [], enabled: aggregatorRights(me).read });
  return q.data ?? [];
}
