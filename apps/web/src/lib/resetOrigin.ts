/**
 * Origine de la demande « Mot de passe oublie » (site ou console) : le lien du message s'ouvre dans un autre onglet, il faut donc
 * un stockage local pour ramener la personne a la bonne connexion apres la reinitialisation. Ne contient AUCUN secret : un mot, « site » ou « admin ».
 */
const KEY = 'rf.reset.origin';

export type ResetOrigin = 'site' | 'admin';

export function rememberResetOrigin(o: ResetOrigin): void {
  try {
    localStorage.setItem(KEY, o);
  } catch {
    /* stockage indisponible : retour au site par defaut */
  }
}

export function clearResetOrigin(): void {
  try {
    localStorage.removeItem(KEY);
  } catch {
    /* rien a effacer */
  }
}

/** Defaut « site » : un lien ouvert dans un autre navigateur n'a pas de stockage, et /connexion renvoie deja vers la console. */
export function resetOrigin(): ResetOrigin {
  try {
    return localStorage.getItem(KEY) === 'admin' ? 'admin' : 'site';
  } catch {
    return 'site';
  }
}
