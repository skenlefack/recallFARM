import type { Me } from '../api/types';

type Access = Partial<Pick<Me, 'platform_roles' | 'memberships'>>;

/**
 * Regle d'acces a la console d'administration (/admin) : au moins un role de plateforme (administration, parametrage, exploitation...)
 * ou au moins une adhesion a une organisation. Une seule definition, partagee par la connexion de la console et celle du site.
 * Le serveur reste l'autorite : cette regle ne fait que choisir l'ecran d'arrivee.
 */
export function hasConsoleAccess(u: Access | null | undefined): boolean {
  return !!u && ((u.platform_roles?.length ?? 0) > 0 || (u.memberships?.length ?? 0) > 0);
}

/** Vrai si l'objet utilisateur d'une reponse de connexion porte deja les roles et adhesions (sinon il faut lire GET /me). */
export function carriesAccessFields(u: object | null | undefined): u is Access {
  return !!u && 'platform_roles' in u && 'memberships' in u;
}
