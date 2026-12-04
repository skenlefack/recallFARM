# Moteur d'execution des agregateurs de paiement en base (ADR-017, vague 2)

Execute les descripteurs d'agregateurs stockes en base (schema `docs/contracts/schemas/agregateur-descripteur.schema.json`),
une fois valides par `../aggregator-validation.ts` (I-06). Aucun code propre a un agregateur : NOKASH est un modele
(`infra/providers/modeles/nokash.json`).

| Fichier | Tache | Role |
|---|---|---|
| `outcome.ts` | I-04 (X3, N3) | Classe une reponse : `accepte`, `refus_sur`, `indisponible`, `inconnu`. Notre erreur (delai, reseau) = `inconnu`. Aucun repli (Q-PAY-18). |
| `strict-json.ts` | I-03 (X2) | L'analyseur unique des rappels : valeur et litteral, cle en double (apres decodage) refusee, profondeur bornee, `keep_fields`. |
| `hmac-fields.ts` | I-03 (X2) | Signature en chaine de champs, en-tete a paires, toutes les variantes en temps constant, couverture du moyen, cle de `dedupe`. |
| `callback.ts` | I-03 | Lecture d'un rappel : version active puis versions retirees, toute lecture sur la sortie de l'analyseur. |
| `sign.ts` | I-02 (X1) | Signature sortante sur le corps rendu (`missing`, `empty`). |
| `aggregator-http.ts` | I-02, I-05, I-09 | Requetes d'une version : resolveur restreint (R1, R9), en-tetes de mode (X10) et optionnels (X9), `pre` (X5), garde de sortie, masqueur unique (`createRedactor` de S-02). |
| `amount.ts` | X12 | Montants en unite mineure entiere, sans flottant (`amount_unit`). |
| `admin-tests.ts` | I-07 | Tests admin `connexion`, `solde`, `paiement_plafonne` ; rapports sans message de l'agregateur ; 5 par minute et par admin. |
| `source.ts` | port | `AGGREGATOR_SOURCE` (lie par B-02) et `createAggregatorClient`. |

## Branchements attendus (autres agents)
- **B-02** lie `AGGREGATOR_SOURCE` : `client(code, version?)`, `inboundCandidates(code)` (version active puis retirees
  referencees par un paiement ouvert), `codes()`. Chaque version chargee = `createAggregatorClient({ ..., secrets, envAllowlist,
  envSource: process.env })` ; sans `fetch`, la garde de sortie `createEgressFetch` (PAYMENT_ALLOWED_HOSTS) est utilisee.
- **billing.service** (backend) appelle `provider.initiate(payment, { connector, version }, { payer_name, payer_email })` avec le
  connecteur ecrit a l'insertion (N10) ; `PaymentInitResult.connector_version` est rendu.
- **B-06** lie le port `testCheckout` de `AdminTestRunner` a son checkout `purpose = test` ; l'etape de rapport se construit avec
  `initiationStep` (`billing/payment.providers.ts`).
- **B-08** : `applyResult` doit lire `payments.connector` (aujourd'hui `raw->>'connector'`).

## Garanties
- Aucune requete sortante sans la garde de sortie dans l'application ; aucune URL sortante journalisee ; aucun message ni corps
  d'agregateur dans un rapport ; erreurs typees sans texte libre (`delai`, `reseau`, `garde_sortie`, `reference_absente`,
  `cle_maitresse_absente`).
- Erreur avant tout envoi (garde, reference absente, cle maitresse absente) = `indisponible` : rien n'a pu etre debite.
- Rappel : corps reduit a `keep_fields` avant stockage et journal (N13) ; un evenement (`dedupe`) traite une fois (7 jours).

## Changement de comportement des connecteurs fichier (N3, revue m5)
Un connecteur fichier (ADR-002) SANS `payment.initiate.outcome` ne lit plus un 2xx dont le controle `success.path` echoue comme un refus :
l'issue est inconnue, le paiement reste `en_attente` (PAY-PENDING) jusqu'au rappel, au statut ou a l'expiration. Seul un 4xx reste un refus.
Pour qu'un refus metier en 2xx libere le payeur tout de suite, ajouter `outcome` (classes `refus_sur`/`indisponible`) au connecteur.

## La base l'emporte (ADR-017 D1, revue M2)
Un code connu en base (`AggregatorSource.knows`), quel que soit son etat, n'est JAMAIS servi par le connecteur fichier du meme nom : agregateur
suspendu ou indisponible = refus definitif sans appel (`suspended`) a l'initiation, au statut et au remboursement, 401 au rappel.

## Tests
`npm test -- src/connectors/aggregator src/billing/payment.providers` ; e2e (serveur NOKASH simule, garde reelle, base) :
`TEST_DATABASE_URL=... npm run test:e2e -- test/aggregator-nokash`. Aides de test : `src/testing/nokash-kit.ts` (cles fictives, exclu du build).
