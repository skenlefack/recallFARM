# Agregateurs de paiement configurables (ADR-017, B-01 et B-03)

Stockage et cycle de vie des agregateurs de paiement ecrits dans l'administration. Contrat :
`docs/contracts/paiement-agregateurs.openapi.json` (fusion dans `apps/api/openapi.json` : tache A-02).

## Contenu
| Fichier | Role |
|---|---|
| `database/migrations/1761500000021-PaymentAggregators.ts` | 7 tables, index, declencheurs d'immuabilite, colonnes et index de `payments` (reversible, `down` sans perte) |
| `database/entities/payment-aggregator.ts` | entites des 7 tables |
| `aggregator.service.ts` | cycle des versions, quatre yeux, integrite, suspension, journal |
| `aggregator.workflows.ts` | machines a etats (version, agregateur) executees par le moteur de workflows (`params/engine/workflows.ts`) |
| `aggregator.controller.ts` | routes `/v1/admin/payment-aggregators/**` (liste, fiche, versions, submit, approve, reject, activate, suspend, resume, journal) |
| `aggregator.types.ts` | ports (`PAYMENT_INTEGRITY`, `DESCRIPTOR_VALIDATOR`, `PAYMENT_TEMPLATES`), JSON canonique, empreinte, charge utile d'integrite |
| `aggregator.defaults.ts` | liaisons par defaut (voir ci-dessous) |

## Regles
- Une version est immuable des la soumission (declencheur `rf_payment_version_guard`) ; le graphe d'etats du declencheur est celui du moteur
  (test `aggregator.spec.ts`). Approbation : ni l'auteur, ni un editeur, ni l'auteur d'un secret de la version (RG-PAR-04), controle par le moteur
  (garde `subject.independent`) ET par le declencheur.
- Le mode appartient a la version. L'empreinte (`sha256`) = SHA-256 du contenu canonique ; `integrity` = HMAC de l'identite de la ligne
  (id de l agregateur, numero) et du contenu, forme `descriptorIntegrityPayload` de S-01, cle `integrity_kid`, verifie a l'activation.
- Chaque ecriture est dans UNE transaction avec sa ligne `audit_log` (entity `payment_aggregator`, diff sans descripteur ni secret) ; celles qui
  changent l'execution (activation, suspension, reprise) incrementent `payment_config_state.generation`.
- Droits : lecture `platform_admin` ou `ops` ; ecriture `platform_admin`.

## Liaisons en attente d'autres taches (ports)
- `PAYMENT_INTEGRITY` : **S-01** (coffre `common/security/secret-box.ts`), lie par S-04 au coffre charge (`PAYMENT_SECRET_BOX`). Sans trousseau
  utilisable : `NoKeyringIntegrity`, rien n'est signe, la soumission repond 422 `PAY-AGG-KEYRING`. Interface = celle de `SecretBox` (`sign(payload) -> {integrity, integrity_kid}`, `verify(payload, integrity, kid)`) : un `SecretBox` se lie tel quel.
- `DESCRIPTOR_VALIDATOR` : **I-06**. Par defaut `StructuralDescriptorValidator` (racine du descripteur seulement).
- Tests admin (**I-07**) : ecrivent `payment_aggregator_tests` avec `sha256 = versionFingerprint(contenu)` (meme fonction) ; `submit` exige un test
  `connexion` reussi sur cette empreinte.
- Routes de secrets (**S-04**) : ecrivent `payment_aggregator_secrets` ; colonnes `envelope` (texte `rfsb1.<kid>...`, format S-01) et `kid`, seules
  modifiables (rewrap, comme lit `scripts/secrets-rewrap.ts` de S-01) ; le reste de la ligne est immuable.

## Routes de secrets (S-04, securite-conformite)
`secrets.{rules,box,service,controller}.ts` : `PUT {code}/secrets/{name}` (ecriture seule, generation rattachee au brouillon, la personne
rejoint `editors`), `POST {code}/secrets/import-env` (variables declarees par le modele seulement, R6 : le brouillon passe a `${secret:}`),
`GET {code}/secrets` (etat sans valeur), `GET /admin/payment-secrets/keyring`. Le coffre S-01 est charge au demarrage (`PAYMENT_SECRET_BOX`)
et lie a `PAYMENT_INTEGRITY`. Audit `secret_defini` / `secret_importe` `{nom, generation, kid}`. Menaces et tests :
`docs/security/modele-menace-paiement.md` (section « Vague 2 »).

## Retour arriere de la migration
`down` recopie `connector_version` et `country` dans `payments.raw`, supprime colonnes et index, puis DEPLACE les 7 tables dans le schema
`rf_backup_payment` (aucun secret perdu) ; le `up` suivant les reprend. Le harnais e2e (`test/db-harness.ts`) ne connait que `rf_backup` : voir
`docs/plan/requests.md`.

## Notes
- L'etat `abandonnee` du workflow de version n'existe que parce que le moteur exige un etat final : aucune transition n'y mene.
- Decision de revue `renvoye` (contrat) ; l'action de journal est `renvoi` (enum du journal du contrat).
- Refus d'activation : `PAY-AGG-KEYRING` (cle absente ou inutilisable) ou `PAY-AGG-INTEGRITY` (HMAC altere).
- Droits de `rf_app` (app-role.ts) : pas de DELETE sur versions et secrets, pas d'UPDATE de `kid`/`envelope` (rewrap sous le proprietaire),
  `payment_aggregator_tests` en ajout seul (INSERT sans `id` ni `created_at`).
- Remplissage de `payments` : sur une grosse base, creer les deux index a la main avec CONCURRENTLY (comme pour la 011).
