# Modèle de menace : purge des fermes révoquées sur les téléphones (`revoked_farm_ids`)

Constats couverts : m-7 (revue de sécurité finale), revue adverse v8 (MAJ-1 à MAJ-3, MIN-1 à MIN-8). Exigences : EF-CON-02, RG-CON-01.
Code : migration `1761500000018-MembershipScopeHistory.ts`, `SyncService.deliveredFarms` et `revokedFarmIds`, `common/security/scope-history-purge.ts`.

## Flux

1. Le téléphone d'un agent ou d'un vétérinaire fait `GET /v1/sync/pull`.
2. Première instruction du pull : `rf_sync_record_visible(compte)` (SECURITY DEFINER). Elle calcule les fermes d'autrui visibles, les
   enregistre dans `membership_scope_history` et les renvoie. Le pull livre ces fermes et celles que le compte possède. Tout ce qui est
   livré est donc enregistré.
3. Pull incrémental : `rf_sync_revoked_farm_ids(compte, livrées, since)` renvoie les fermes enregistrées qui ne sont plus visibles.
   Le téléphone efface ces fermes et tout ce qui porte leur `farm_id`.
4. Nuit : le compte propriétaire lance `make purge-scope-history`, qui appelle `rf_purge_membership_scope_history()`.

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
| Falsification (T) | Basculer `users.deleted_at` ou antidater `farms.deleted_at`, purger, remettre (P1, P1b) | Purge non exécutable par rf_app ; condition prouvée par la date d'`audit_log`, que rf_app ne peut pas fournir (INSERT par colonnes sans `at`) ; 35 jours pour un compte, 5 ans pour une ferme | « effacer la trace (P1) », « (P1b) » |
| Répudiation (R) | Purge abusive non tracée | Chaque couple purgé est écrit dans `audit_log` (`membership_scope_history` / `purge`) | « conservation et minimisation » |
| Divulgation (I) | Nommer une ferme jamais partagée avec l'appelant | Ne sont nommées que des fermes enregistrées par un pull ou par l'amorce ; l'amorce est restreinte à la même organisation et à un consentement en vigueur pendant l'adhésion | « falsifier », migrations.e2e (amorce) |
| Déni de service (D) | Plus de 1000 révocations : la liste est tronquée et une révocation récente n'est jamais nommée | Les fermes changées depuis le dernier pull passent en tête, les autres tournent avec le curseur ; la troncature est journalisée | « borne de 1000 sans famine » |
| Élévation (E) | Appeler les fonctions internes | EXECUTE retiré à PUBLIC ; rf_app n'a EXECUTE que sur les deux fonctions du pull | migrations.e2e, sec-scope-history |
| Course (T) | Partage retiré entre la livraison et l'enregistrement | Une seule instruction choisit les fermes livrées et les enregistre | « un partage retiré juste après l'enregistrement… » |

## Résidus acceptés (faible)

- rf_app écrit `memberships`, `consents` et `farms`. Il peut créer une visibilité réelle mais passagère, puis appeler les fonctions du pull
  pour n'importe quel compte. La ferme est alors enregistrée, puis nommée. La purge est sans effet pour un téléphone qui ne la détient pas,
  et rf_app lit déjà tout.
- rf_app peut supprimer physiquement une ferme (DELETE sur `farms`). Une ferme absente ne peut plus être nommée : le téléphone la garde.
  C'était déjà vrai avec la requête d'avant.
- L'amorce de la migration se fie une dernière fois à `audit_log`, au moment de la migration, avec le compte propriétaire.
- Une ferme vue seulement par REST entre deux pulls n'est pas enregistrée. Le mobile ne stocke que ce qu'il reçoit par pull.
- Le pull écrit en base : incompatible avec un réplica en lecture ou une transaction en lecture seule.

## Dette

- Nommer une ferme une seule fois par appareil (curseur de révocation par `device_id`), au lieu de la renommer à chaque pull tant que la
  cause demeure. Cela demande un accusé de purge du mobile, sans quoi une purge échouée ne serait jamais rejouée. Non fait dans ce lot.
- Durée de conservation : Q-RET-02 (décision du PO).
