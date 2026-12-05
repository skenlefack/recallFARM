# tests/e2e/payment-aggregators — scenarios e2e des agregateurs (P1.2)

Etat : **specs rangees a part, hors de la suite qui tourne**, car elles dependent de code ecrit en vague 1 et 2 (routes B-03/B-04/S-04,
validation I-06, faux agregateur I-09). Aucune n'est desactivee ni affaiblie : ce sont des tests complets, type-checkes et lintes
contre `apps/api` (verifie en les copiant temporairement dans `apps/api/test/`), qui seront rouges tant que le code manque.

- `SCENARIOS.md` : recette PA-01 a PA-12 ; `scenarios.json` : index (scenario -> spec -> taches qui le rendent vert).
- `harness.ts` : demarrage de N instances, faux NOKASH (`Sim`, aucun appel reseau reel), comptes, cycle de version, rappels signes.
- `pa-*.e2e-spec.ts` : une spec par famille.
- Garde active des maintenant : `tests/contract/payment-aggregators/scenarios.contract.test.mjs`.

## A brancher en vague 2

1. Copier `harness.ts` et `pa-*.e2e-spec.ts` a plat dans `apps/api/test/` (`jest-e2e.config.js` : `rootDir: ..`, `testRegex test/.*\.e2e-spec\.ts$`) ;
   les imports `./db-harness` et `../src/...` sont ceux de cet emplacement. (Le depot impose `apps/api/test/` pour jest : demande dans docs/plan/requests.md.)
2. Brancher le faux agregateur : `ConnectorHttp.useFetch(sim.fetch)` dans `startApps` (nom a confirmer avec integrations, I-09).
3. Ajuster les points de couplage listes dans le rapport (format du trousseau, colonnes `error_code`, `state`, `integrity_kid`, nom de la metrique).
4. Lancer chaque spec pour voir le rouge attendu, puis la tache qui les rend vertes ; une spec passe au vert avec sa tache (`green_with`).

Alignement fragment 0.4.0 / securite : listes `{data, next_cursor}`, action de journal `secret_defini` (diff `{nom, generation, kid}`), `unavailable.reason` (`cle_maitresse_absente`, `integrite_invalide`), trousseau `rf-keyring-v1` (tableau `keys`), `secrets-rewrap --apply` et `--retire <kid> --out`. PA-06 passe par le vrai checkout (POST .../tests est limite a 5/min/administrateur).
