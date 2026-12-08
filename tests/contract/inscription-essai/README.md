# tests/contract/inscription-essai — contrat du lot P1.4 (ADR-018, D-11)

Lancer : `node --test "tests/contract/inscription-essai/*.test.mjs"` (Node >= 22, aucune dependance, aucun appel reseau).
Reutilise le validateur JSON Schema de `../payment-aggregators/lib/schema-validator.mjs`.

- `openapi-fragment.contract.test.mjs` : fragment `docs/contracts/inscription-essai.openapi.json` 0.4.0 (D-13) et schemas
  `pack-objet-essai` et `pack-objet-politique-droits` : structure, plus aucune route `/v1/auth/signup*` (ni ici, ni dans le fragment
  d'authentification, ni dans `apps/api/openapi.json`), une seule source par route (`x-signup-routes` renvoie a
  `auth-mot-de-passe.openapi.json` : register, email/verify, email/resend), limites SIG-L01 a L12 sur register et limites SMS sans objet,
  essai demarre a la confirmation par `startTrial` (`x-trial-start`), confirmation sans session (`trial`, `trial_last_day`), DTO stricts,
  pas d'oracle d'existence de compte, jeton par ferme (B-1), confirmation de rappel par tous les canaux, rejeu des actions en file
  (M-1, M-6), politique de lecture seule (exceptions reelles de `apps/api/openapi.json` ou des fragments, synchro non exemptee),
  `held[]`, statuts alignes sur les vecteurs, aucun prix ni duree en dur, page `/compte/confirmer`, `write_inventory` (chaque
  ecriture de `apps/api/openapi.json` classee une fois), empreintes des seuls identifiants prouves (C21), issue de chaque limite, numeros de questions
  (jamais Q-ESSAI-22/23 au sens SEC-01 : Q-SEC01-01 et 02).
- `purge-criteria.contract.test.mjs` : specification `docs/contracts/purge-decouverte.criteria.json` 1.2.0.
- `vectors.contract.test.mjs` : vecteurs `packages/params/vectors/entitlements.json` rejoues sur l'oracle
  `lib/entitlement-oracle.mjs` (ADR-018 annexes A, B et C), avec contre-epreuves : droits du compte appliques a la ferme d'autrui (B-1) et
  confirmation de rappel sans la politique du pack (Q-ESSAI-07) doivent changer le resultat.

## Portee exacte
L'oracle est ecrit par l'architecte a partir de la regle : il prouve que les vecteurs sont coherents avec ADR-018, **pas** que le
produit les respecte. Les moteurs TypeScript (P1.4 MP-01) et Dart (MP-02) devront passer les memes vecteurs dans le job CI
`parity`. Le fragment n'est pas encore fusionne dans `apps/api/openapi.json` (tache BB-05).
