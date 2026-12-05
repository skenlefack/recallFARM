# tests/contract/inscription-essai — contrat du lot P1.4 (ADR-018, D-11)

Lancer : `node --test "tests/contract/inscription-essai/*.test.mjs"` (Node >= 22, aucune dependance, aucun appel reseau).
Reutilise le validateur JSON Schema de `../payment-aggregators/lib/schema-validator.mjs`.

- `openapi-fragment.contract.test.mjs` : fragment `docs/contracts/inscription-essai.openapi.json` 0.1.0 et schema
  `docs/contracts/schemas/pack-objet-essai.schema.json` : structure, routes publiques limitees et bornees (429), DTO stricts,
  pas d'oracle d'existence de compte dans la reponse 202, deux codes exiges, regles SIGNUP-* et SUB-READ-ONLY documentees,
  politique de lecture seule (exceptions reelles de `apps/api/openapi.json`, synchro non exemptee), `held[]`, statuts alignes
  sur les vecteurs, aucun prix ni duree en dur pour la page publique, objet de pack `trial` borne.
- `vectors.contract.test.mjs` : vecteurs `packages/params/vectors/entitlements.json` rejoues sur l'oracle
  `lib/entitlement-oracle.mjs` (ADR-018 annexes A et B).

## Portee exacte
L'oracle est ecrit par l'architecte a partir de la regle : il prouve que les vecteurs sont coherents avec ADR-018, **pas** que le
produit les respecte. Les moteurs TypeScript (P1.4 MP-01) et Dart (MP-02) devront passer les memes vecteurs dans le job CI
`parity`. Le fragment n'est pas encore fusionne dans `apps/api/openapi.json` (tache BB-05).
