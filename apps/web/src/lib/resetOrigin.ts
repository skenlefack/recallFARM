/**
 * Origine de la demande « Mot de passe oublie » (site ou console) : le lien du message s'ouvre dans un autre onglet, il faut donc
 * un stockage local pour ramener la personne a la bonne connexion apres la reinitialisation. Ne contient AUCUN secret : un mot, « site ».
 */
const KEY = 'rf.reset.origin';

export type ResetOrigin = 'site' | 'admin';

export function rememberResetOrigin(o: ResetOrigin): void {
  try {
    if (o === 'site') localStorage.setItem(KEY, 'site');
    else localStorage.removeItem(KEY);
  } catch {
    /* stockage indisponible : retour a la console par defaut */
  }
}

export function resetOrigin(): ResetOrigin {
  try {
    return localStorage.getItem(KEY) === 'site' ? 'site' : 'admin';
  } catch {
    return 'admin';
  }
}
