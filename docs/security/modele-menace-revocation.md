# Modèle de menace : purge des fermes révoquées sur les téléphones (`revoked_farm_ids`)

Constats couverts : m-7 (revue de sécurité finale), revue adverse v8 (MAJ-1 à MAJ-3, MIN-1 à MIN-8), contre-revue v8 (C-MAJ-1 à 3, C-MIN-1, 2, 4). Exigences : EF-CON-02, RG-CON-01.
Code : migration `1761500000018-MembershipScopeHistory.ts`, `SyncService.deliveredFarms` et `revokedFarmIds`, `common/security/scope-history-purge.ts`.

## Flux

1. Le téléphone d'un agent ou d'un vétérinaire fait `GET /v1/sync/pull`.
2. Première instruction du pull : `rf_sync_record_visible(compte)` (SECURITY DEFINER). Elle calcule les fermes d'autrui visibles, les
   enregistre dans `membership_scope_history` et les renvoie. Le pull livre ces fermes et celles que le compte possède. Tout ce qui est
   livré est donc enregistré.
3. Pull incrémental : `rf_sync_revoked_farm_ids(compte, livrées, since)` renvoie les fermes enregistrées qui ne sont plus visibles.
   Le téléphone efface ces fermes et tout ce qui porte leur `farm_id`.
4. Nuit : le compte propriétaire lance `make purge-scope-history`, qui appelle `rf_purge_membership_scope_history()`. La fonction :
   - retire les preuves dont l'état ne tient plus (compte rouvert, ferme restaurée) ;
   - pose une preuve datée de la nuit pour chaque compte clos ET anonymisé (ou absent), et chaque ferme supprimée (ou absente) ;
   - purge les lignes dont la preuve a plus de 35 jours (compte) ou de 5 ans (ferme) ;
   - journalise chaque couple purgé, puis supprime les preuves devenues inutiles.
   Les preuves (`scope_history_retention_proofs`) ne sont écrites que par cette fonction ; rf_app n'a que SELECT. Elles ne dépendent pas
   d'`audit_log`, que sa propre purge vide à 5 ans.

## Hypothèse d'attaquant

L'attaquant contrôle le rôle applicatif `rf_app` : injection SQL ou exécution de code dans l'API. Il lit déjà toutes les fermes.
Ce qu'on protège : une révocation déjà acquise ne doit pas disparaître, même après la correction de l'API. Un téléphone qui a reçu une
ferme dont le partage est retiré doit finir par l'effacer.

## STRIDE

| Menace | Scénario | Parade | Preuve (test) |
|---|---|---|---|
| Usurpation (S) | Faire enregistrer l'historique d'un autre compte | La fonction n'enregistre que ce que la base calcule pour ce compte, jamais une ferme fournie par l'appelant | parité, sec-scope-history |
| Falsification (T) | Insérer, modifier ou supprimer une ligne d'historique | rf_app n'a que SELECT (REVOKE dans la migration, READ_ONLY_TABLES, refus de démarrer en production s'il peut écrire) ; trigger d'ajout seul, même pour le propriétaire | « rf_app ne peut ni insérer… », app-role.spec |
| Falsification (T) | Ligne d'audit forgée (`removed_farm_ids`) | Le pull ne lit plus `audit_log` | « falsifier » |
| Falsification (T) | Basculer `users.deleted_at` ou antidater `farms.deleted_at`, purger, remettre (P1, P1b) ; planter une ligne d'audit et attendre (C-MIN-1) | Purge non exécutable par rf_app. Preuve datée par la purge du propriétaire la première nuit où elle observe l'état, retirée dès qu'elle ne l'observe plus, et aussi à chaque pull du compte (un pull prouve qu'il est actif, V-MIN-1). Imiter un compte clos seulement autour du passage du cron ne suffit donc plus tant que le compte synchronise : il faudrait que le compte, clos et anonymisé à chaque passage du cron, ne fasse aucun pull pendant 35 jours (ou garder la ferme supprimée 5 ans) | « effacer la trace (P1, C-MIN-1) », « (P1b) », « imiter un compte clos autour du cron (V-MIN-1) » |
| Falsification (T) | `DELETE FROM farms` par rf_app (Q2) | Une ferme absente reste nommée à chaque pull tant qu'elle est dans l'historique ; elle ne fuit rien, personne ne la voit | « effacer la ferme (Q2) » |
| Répudiation (R) | Purge abusive non tracée | Chaque couple purgé est écrit dans `audit_log` (`membership_scope_history` / `purge`) | « conservation et minimisation » |
| Divulgation (I) | Nommer une ferme jamais partagée avec l'appelant | Ne sont nommées que des fermes enregistrées par un pull ou par l'amorce ; l'amorce est restreinte à la même organisation et à un consentement en vigueur pendant l'adhésion | « falsifier », migrations.e2e (amorce) |
| Déni de service (D) | Plus de 1000 révocations : la liste est tronquée et une révocation n'est jamais nommée | Causes nommées une fois (supprimée, détachée) en tête, par version ; si certaines restent dehors, le pull retient le curseur juste avant la première et renvoie has_more : elles sont nommées au pull suivant. Causes nommées à chaque pull ensuite, dans un ordre qui change avec le curseur. Troncature journalisée | « borne de 1000 sans famine », « 1003 fermes détachées (Q4) » |
| Élévation (E) | Appeler les fonctions internes | EXECUTE retiré à PUBLIC ; rf_app n'a EXECUTE que sur les deux fonctions du pull | migrations.e2e, sec-scope-history |
| Course (T) | Partage retiré entre la livraison et l'enregistrement | Une seule instruction choisit les fermes livrées et les enregistre | « un partage retiré juste après l'enregistrement… » |

## Résidus acceptés (faible)

- rf_app écrit `memberships`, `consents` et `farms`. Il peut créer une visibilité réelle mais passagère, puis appeler les fonctions du pull
  pour n'importe quel compte. La ferme est alors enregistrée, puis nommée. La purge est sans effet pour un téléphone qui ne la détient pas,
  et rf_app lit déjà tout.
- Une compromission longue (35 jours, ou 5 ans pour une ferme) peut faire purger l'historique d'un compte qui ne synchronise pas pendant
  ce temps : il suffit de l'imiter clos et anonymisé à chaque passage du cron. Un compte qui fait un pull retire sa preuve, ce qui ferme le
  cas d'un téléphone en service. Chaque couple purgé reste dans `audit_log`.
- L'amorce de la migration se fie une dernière fois à `audit_log`, au moment de la migration, avec le compte propriétaire.
- Une ferme vue seulement par REST entre deux pulls n'est pas enregistrée. Le mobile ne stocke que ce qu'il reçoit par pull.
- Le pull écrit en base : incompatible avec un réplica en lecture ou une transaction en lecture seule.
- Au-delà de 1000 causes nommées à chaque pull, avec un curseur qui n'avance pas (aucun changement), l'ordre reste le même : les fermes
  au-delà attendent le prochain changement. Le cas est journalisé.

## Dette

- Nommer une ferme une seule fois par appareil (curseur de révocation par `device_id`), au lieu de la renommer à chaque pull tant que la
  cause demeure. Cela demande un accusé de purge du mobile, sans quoi une purge échouée ne serait jamais rejouée. Non fait dans ce lot.
- Durée de conservation : Q-RET-02 (décision du PO).
