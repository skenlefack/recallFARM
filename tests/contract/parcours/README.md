# tests/contract/parcours — contrat du programme Parcours (D-17, ADR-023)

Lancer : `node --test tests/contract/parcours/*.test.mjs` (Node >= 22, aucune dependance, aucun reseau).

- `schemas.contract.test.mjs` : `packages/params/schemas/parcours.schema.json` et
  `docs/contracts/schemas/pack-objet-suivi-taches.schema.json` bien formes ; exemple
  `packages/params/examples/parcours.poulet_chair_45j.json` conforme (schema ET structure du moteur, sources citees
  connues, budget entier) ; cas negatifs lies a SEC-PARC-19, 20, 22, 26, 37, 40, 41 et D-17 P-12.
- `vectors.contract.test.mjs` : `packages/params/vectors/parcours.json` (110 cas, attentes ecrites a la main) rejoue sur
  l'oracle ; idempotence de la generation (deux appels identiques), cles uniques, garde de mutation.
- `openapi.contract.test.mjs` : `docs/contracts/parcours.openapi.json` 0.1.0 (34 operations) : 401/403/404/422/429 partout,
  404 uniforme entre Structures, registre des codes `PARC-*`, machine de statuts de D-17, matrice role x portee complete,
  DTO stricts, argent entier, ordre de synchro et index, charges utiles valides et invalides.
- `corpus.contract.test.mjs` : corpus croise `packages/params/vectors/parcours-corpus.json` (600 cas, generateur `tools/make-corpus.mjs`, mulberry32) : determinisme et rejeu sur l oracle ; TS et Dart rejouent le meme fichier.
- `lib/parcours-oracle.mjs` : implementation de reference de l'architecte de `packages/params/ENGINES.md` §9. **Ce n'est
  pas le produit** : les moteurs TS (`apps/api/src/params/engine/parcours.ts`) et Dart
  (`apps/mobile/lib/core/params/parcours_engine.dart`) rejouent les memes vecteurs (lot P2-parcours, MP-PARC-01 et 02).

Le validateur de schemas est celui de `tests/contract/payment-aggregators/lib/schema-validator.mjs` (sous-ensemble 2020-12,
un mot-cle inconnu leve une erreur).
