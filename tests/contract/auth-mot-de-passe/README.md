# tests/contract/auth-mot-de-passe — contrat de la connexion par mot de passe (D-13, ADR-020)

Lancer : `node --test "tests/contract/auth-mot-de-passe/*.test.mjs"` (Node >= 22, aucune dependance, aucun appel reseau).
Reutilise le validateur JSON Schema de `../payment-aggregators/lib/schema-validator.mjs`.

- `openapi-fragment.contract.test.mjs` : fragment `docs/contracts/auth-mot-de-passe.openapi.json` 0.1.0 : structure, `$ref` internes
  (fusionnables par `apps/api/src/scripts/openapi-fragments.ts`), coherence avec `apps/api/openapi.json` (operations existantes
  `Auth_request`/`Auth_verify`, codes d'erreur identiques ; une route nouvelle, une fois implementee, doit porter le meme operationId
  et tous les statuts), `AuthTokensView` = champs reels de `AuthService.issue`, routes publiques bornees (429 + `retry_after_s`),
  aucun oracle d'existence (202 uniques et fixes, 401 unique a la connexion, 403 seulement apres un mot de passe juste), DTO stricts,
  politique, hachage, jetons de lien (fragment d'URL, usage unique, durees), sessions revoquees, limites AUTH-L01 a L09 (verrou <= 60 min),
  commande `accounts:password-link`, deprecation des codes OTP, e-mails sans code ni donnee personnelle, aucun pays en dur, migration.
- `politique-hachage.contract.test.mjs` : liste `docs/contracts/mots-de-passe-courants.json`, oracle `lib/password-policy.mjs`,
  et preuve que les parametres scrypt du contrat tournent sous Node (`maxmem` explicite obligatoire : le defaut de 32 Mio echoue)
  avec le format versionne de `lib/scrypt-format.mjs`.

## Portee exacte
Les oracles sont ecrits par l'architecte a partir d'ADR-020 : ils documentent l'attendu, ils ne prouvent pas le produit. BE-MDP-02
rejoue les memes cas contre `apps/api` (politique, format, liste copiee avec test d'egalite). Le fragment n'est pas dans
`apps/api/openapi.json` tant que les routes n'existent pas : le controle CI « Contrat OpenAPI a jour » regenere ce fichier depuis le
code, et `mergeFragment` refuse un fragment dont une operation manque au document genere (BE-MDP-03 branche le fragment dans
`export-openapi.ts`). Mutations verifiees a la redaction : 11 alterations du fragment (longueur minimale, champ oracle, verrou de 240 min,
OTP non deprecie, 401 a deux formes, jeton en requete, cout scrypt, route `/me` publique, code dans un e-mail, 200 en plus sur l'oubli,
indicatif en dur) font toutes echouer le test.
