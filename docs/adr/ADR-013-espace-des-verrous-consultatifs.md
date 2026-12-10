# ADR-013 — Espace des cles de verrous consultatifs PostgreSQL

Statut : ACCEPTE (architecte, 2026-11-30, demande m2 de docs/plan/requests.md, revue eb1ffc0)

## Contexte
Tous les verrous consultatifs (advisory) d'un cluster partagent un seul espace de cles. Depuis la migration 013
(`SyncCursorSafe`), cet espace porte aussi une donnee : `rf_bump_sync_version()` prend un verrou PARTAGE de
transaction a cle bigint unique `k` (derniere version distribuee), et `rf_sync_safe_cursor()` calcule le curseur de pull
comme `min(L, plus petite cle des verrous ShareLock accordes de la base courante, objsubid = 1)`. Un verrou partage a cle
bigint unique pris par un autre module serait donc lu comme une transaction de synchro en vol : il retiendrait le curseur
de tous les appareils (jamais de perte de donnees, mais un curseur bloque ; alerte `SyncCursorStalled`).

Usages au 2026-11-30 (`grep pg_advisory apps/api`) :

| Module | Appel | Forme | Mode |
|---|---|---|---|
| sync (migration 013) | `pg_advisory_xact_lock_shared(k)`, k = version >= 0 | bigint unique, objsubid = 1 | partage |
| billing (checkout) | `pg_advisory_xact_lock(hashtextextended('checkout:...', 0))` | bigint unique, objsubid = 1 | exclusif |
| notifications (USSD) | `pg_advisory_xact_lock(hashtextextended(cle, 0))` | bigint unique, objsubid = 1 | exclusif |
| params (recalcul) | `pg_try_advisory_xact_lock(hashtext('rf:param-recompute'))` (= -1614630682) | int4 promu bigint, objsubid = 1 | exclusif |

Mesure (PostgreSQL 16.9) : `pg_advisory_xact_lock_shared(5)` -> `classid=0, objid=5, objsubid=1, ShareLock` ;
`pg_advisory_xact_lock(1,2)` -> `classid=1, objid=2, objsubid=2` ; la reconstruction `(classid::bigint << 32) | objid::bigint`
redonne la cle signee exacte, y compris negative.

## Options
1. Statu quo implicite : chaque module choisit sa cle. Rejete : le prochain verrou partage casse le curseur sans erreur.
2. Un registre de cles bigint reserve (plages). Rejete : un hachage tombe n'importe ou dans 2^64, les plages ne protegent rien.
3. **Partitionner par forme et par mode** (retenu) : la forme bigint unique en mode partage est reservee a la synchro ;
   tout le reste est exclusif, ou utilise la forme a deux int4 (lock tag distinct, aucune collision possible).

## Decision
- R1. La forme **bigint unique en mode partage** (`pg_advisory_[xact_]lock_shared(bigint)`) est **reservee a
  `rf_bump_sync_version()`**. Aucun autre code ne l'utilise.
- R2. Tout nouvel usage prend la **forme a deux int4** `pg_advisory_xact_lock(<espace>, hashtext(<cle>))` (objsubid = 2), avec
  un numero d'espace enregistre ci-dessous. Exclusif ou partage au choix : cette forme est invisible pour le curseur et ne
  peut pas collisionner avec une cle de version.
- R3. Les usages existants (billing, USSD, params) sont conformes (exclusifs) et restent tels quels. Collision residuelle
  possible seulement si un hachage exclusif egale une version en vol : `hashtext('rf:param-recompute')` est negatif (jamais
  une version) ; `hashtextextended` tombe dans [0, 10^8] avec une probabilite ~ 10^-11 par cle, et l'effet serait une
  attente breve, jamais un curseur faux (le curseur ne lit que ShareLock). Migration vers R2 a l'occasion d'une modification
  du module, pas d'urgence.
- R4. Toujours des verrous **de transaction** (`_xact_`) : rien ne survit a une requete annulee, compatible avec un futur
  PgBouncer en mode transaction. Verrou de session interdit sauf ADR.
- R5. Hypotheses a garder : `sync_version_seq` en `CACHE 1` (teste par test/migrations.e2e-spec.ts) ; aucune ecriture
  synchronisee sous `session_replication_role = replica` (le trigger serait contourne ; non teste, regle de revue, y compris
  pour les scripts de restauration et de seed) ; filtre `database = current_database()` conserve (pg_locks liste tout le cluster).

Registre des espaces (forme a deux int4, premier argument) :

| Espace | Proprietaire | Usage |
|---|---|---|
| 0 | — | interdit (lisibilite) |
| 1 | billing | plafonds journaliers des agregateurs de paiement (ADR-017 D4) : `pg_advisory_xact_lock(1, hashtext('limit:<connecteur>:<jour>'))` ; le checkout garde sa forme actuelle (migration future) |
| 2 | notifications | reserve (migration future USSD) |
| 3 | params | reserve (migration future du recalcul) |
| 4 | parcours (backend-elevage) | ecritures d une inscription a un parcours (ajustements, realisations, bascule) : `pg_advisory_xact_lock(4, hashtext('enrollment:<id>'))`, exclusif, dans la transaction de l ecriture (`ADVISORY_SPACE_PARCOURS`, `livestock/parcours/parcours-farm.service.ts`, BE-PARC-01 ; exception accordee par l orchestrateur) |
| 5+ | demande a l'architecte | ajouter une ligne ici dans le meme commit que le code |

## Consequences
- Revue : tout `pg_advisory` dans un diff est confronte a R1-R4 (relecteur, architecte).
- Test conseille (api) : un test qui parcourt `apps/api/src` et refuse `advisory_.*lock_shared(` hors migration 013.
- Le partage de l'espace de cles avec une autre base du meme cluster est neutralise par le filtre `database`.
- `rf_sync_safe_cursor()` refuse de s'executer sur un replica (`pg_is_in_recovery()`, erreur 55000) : les verrous d'un primaire n'y sont pas visibles, le curseur n'y serait pas sur. Lecture du curseur et des lignes : toujours sur le primaire.
- Changer le mecanisme du curseur (autre source que pg_locks) rendrait R1 caduque : nouvelle ADR qui remplace celle-ci.
