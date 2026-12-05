# tests/contract/payment-aggregators — contrat du lot P1.2 (Q-02)

Lancer : `node --test "tests/contract/payment-aggregators/*.test.mjs"` (Node >= 22, aucune dependance ; aucun appel reseau).

- `schemas.contract.test.mjs` : schemas `agregateur-descripteur` et `agregateur-modele` : bien formes, modele NOKASH conforme, cas negatifs du schema.
- `model-rules.contract.test.mjs` : regles R1-R9 d'ADR-017 que le schema ne peut pas exprimer, sur le modele NOKASH et des mutations.
- `openapi-fragment.contract.test.mjs` : fragment 0.6.5 (structure, roles, secrets en ecriture seule, argent entier, codes PAY-*, DTO ; A-02 : routage du fichier, avertissements structures, PAY-ROUTE-COVERAGE, PAY-AGG-CODE, PAY-REFUND-REF-USED, journaux, tests ; 0.6.1 : notifications des administrateurs, droits retires au remboursement, capacites du client ; 0.6.2 : Q-WEB-PAY-07 a 09 ; 0.6.3 : relance qui garde keep_subscription ; 0.6.4 : 409 PAY-AGG-TEST-IN-PROGRESS sur un essai paye en cours ; 0.6.5 : 409 tant que le rapport n est pas enregistre, rapport relu, anyOf).
- `scenarios.contract.test.mjs` : garde des scenarios e2e (Q-01).
- `lib/schema-validator.mjs` : validateur JSON Schema 2020-12 (sous-ensemble) sans dependance ; leve sur un mot-cle inconnu.
- `lib/model-rules.mjs` : oracle R1-R9 ; en vague 2, rejouer les memes cas contre `connector.validation.ts` (I-06 : « test de contrat schema = validateur »).

Pourquoi un validateur maison : aucun validateur 2020-12 dans le depot (ajv 6 dans apps/api ne gere ni `$defs` ni `unevaluatedProperties`) ;
ajouter ajv 8 demande une ADR (CLAUDE.md). Voir docs/plan/requests.md.

## Portee exacte (a lire)

- **R1 a R9 ne sont PAS une couverture du produit.** Ils sont verifies sur `lib/model-rules.mjs`, un oracle ecrit par QA. Tant que les memes cas ne sont pas rejoues contre le vrai validateur (`aggregator-validation.ts`, branche `feat/P1.2-integrations`), ils documentent l'attendu sans prouver le code. Rejeu prevu en vague 2.
- `format` (date, uuid, email...) est une annotation : le validateur de test ne le verifie pas.
- Le garde `unknownKeywords` parcourt statiquement tous les schemas et composants et echoue sur tout mot-cle inconnu.
