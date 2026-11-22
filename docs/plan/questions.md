# RecallFarm — Questions en attente

Les agents ecrivent ici les questions qui bloquent ou ralentissent leur travail.
L'orchestrateur ou le proprietaire du produit repond et deplace la reponse dans le lot concerne.

## Decisions ouvertes (D-01 a D-10 du dossier)

| ID | Sujet | Statut | Reponse |
|----|-------|--------|---------|
| D-01 | Hebergement (pays, fournisseur) | **Decide 2026-11-10 (provisoire)** | Serveur RecallVet chez Infomaniak (Suisse) pour la recette, domaine recallfarm.com ; demenagement au Cameroun au passage en production reelle |
| D-02 | Drift vs sqflite_sqlcipher (mobile) | En attente | — |
| D-03 | Code court USSD (operateur, pays) | En attente (ne bloque plus le code) | Connecteur parametrable pret (ADR-002) : il suffira de decrire l'agregateur retenu |
| D-04 | Fournisseur WhatsApp Business | En attente | — |
| D-05 | Fournisseur vocal (IVR) | En attente | — |
| D-06 | Analytique : ClickHouse ou tables PG | En attente | — |
| D-07 | Agregateur SMS/paiement (Orange, MTN, agregateur unique) | En attente (ne bloque plus le code) | Connecteur parametrable pret (ADR-002) : n'importe quel agregateur se branche par fichier JSON |
| D-08 | Certification ISO 27001 : auditeur | En attente | — |
| D-09 | Polices embarquees ou Google Fonts | En attente | — |
| D-10 | Strategie de test sur appareils reels | En attente | — |

## Questions QA (2026-11-10, lot P0.4)

- **Q-QA-01** — Le dossier cite docs/dossier/ ; le depot contient doc-projets/RecallFarm-dossier-v2.2/. La matrice T-01..T-55 est suivie dans docs/plan/tracabilite-mvp.md sans modifier le dossier. Faut-il deplacer ou renommer le dossier ?
- **Q-QA-02** — EF-CON-03 demande « JSON + CSV » : seul le JSON existe. Livrer le CSV ou amender l exigence (decision PO) ? **Repondu 2026-11-22 (orchestrateur)** : le dossier fait foi, CSV livre (`GET /me/export?format=csv&table=...`, un fichier par table dans `POST /me/export`).
- **Q-QA-03** — RG-ABO-01 prevoit une « lecture seule » des modules payants apres la grace ; le code retire les modules (retour a la formule Decouverte). Comportement voulu ?
- **Q-QA-04** — Cible de couverture des moteurs Dart : `flutter test --coverage` ne mesure que les lignes (pas les branches). Accepter 100 % des lignes comme equivalent de 100 % des branches, ou ajouter un outil de couverture de branches (ADR) ?


## Questions ouvertes — P1.1 / P1.2 integrations (agent integrations, 2026-11-10)

| ID | Question | Hypothese retenue en attendant |
|----|----------|--------------------------------|
| Q-INT-01 | Un remboursement (`POST /admin/payments/:id/refund`) doit-il retrograder ou raccourcir l'abonnement paye ? | Non : le paiement passe `rembourse`, l'abonnement n'est pas touche ; l'administrateur ajuste a la main. A trancher par le PO. |
| Q-INT-02 | « Parcours <= 3 ecrans » (P1.1, 02 E80) : l'ecran de fin compte-t-il ? E80 decrit lui-meme 4 affichages pour « confirmer un acte ». | 3 ecrans de saisie au plus (menu compris), le message de fin en plus ; les pages « 0. Suite » prolongent un meme ecran. |
| Q-INT-03 | Declaration de mortalite par USSD sur un lot de ponte : le formulaire du pack exige les oeufs du jour, la saisie echoue (« completez le journal dans l'application ») si aucun journal du jour n'existe. Faut-il un ecran « oeufs » ou rendre le champ facultatif pour le canal USSD ? | Comportement inchange (hors perimetre integrations) : a router vers moteurs-parametrage / backend-elevage. |
| Q-INT-04 | Qui peut rembourser ? | Administrateur plateforme seulement (`platform_admin`) ; lecture des paiements et rapports : `ops`, `support`. |
| Q-INT-05 | Pages officielles de l'agregateur (D-07) a citer dans l'ADR : aucun agregateur retenu. | Descripteur generique ; les pages seront citees avec le premier fichier de connecteur reel. |
| Q-INT-06 | Libelle « Suite » et textes du menu USSD : en dur en francais dans l'API (comme avant). Les passer en `message_template` du pack pays ? | `more.label` configurable par connecteur ; les textes du menu restent a migrer vers le pack. |
| Q-INT-07 | **Ouverte — reponse attendue du proprietaire du produit.** PAY-OPEN (EF-ABO-01) : un paiement bloque en `a_verifier` empeche le payeur de payer un abonnement (toutes formules) jusqu'a ce qu'un operateur le tranche. Faut-il un delai au-dela duquel un `a_verifier` sans reponse du fournisseur ne bloque plus (risque : double prelevement si la 1re demande est validee tardivement) ? Et quel delai de traitement viser pour les decisions operateur ? | Proposition de l'auteur (non validee) : bloque tant que non tranche ; l'operateur suit `GET /v1/admin/payments?status=a_verifier` et tranche avec `POST /v1/admin/payments/:id/resolve` (platform_admin, motif journalise). |
| Q-INT-08 | Pays du checkout : `POST /subscriptions/checkout` prend toujours le catalogue de `plans()` par defaut (`'CM'`), pas le pays du payeur ; de meme `users.default_currency` et `organisations.currency` ont `'XAF'` comme valeur par defaut en base. | Hors perimetre de fix/P1.2-pay-open (meme famille que Q-WEB-01) : la devise vient desormais du pack pays ; le choix du pays du payeur reste a trancher avec le PO. |


## Questions web (V1 paiements, 2026-11-13)

| ID | Question | Contexte | Proposition |
|----|----------|----------|-------------|
| Q-WEB-01 | Pays « CM » ecrit en dur : `api.plans('CM')` (Abonnements, site public) et `PlansResponse` | Regle « le code ne connait aucun pays ». Hors du perimetre de ce lot (devises) mais meme famille. | Le pays vient du profil (`/me`) pour la console, d'un parametre de build ou de la locale pour le site public. A decider avec le proprietaire du produit. |
| Q-WEB-02 | Tarifs de repli du site public | `FALLBACK_PRICES` (2 500 / 25 000 / 15 000 + « FCFA ») supprime : un montant sans devise recue de l'API est une devise en dur de fait. Si `/plans` est injoignable, le site affiche « Tarif indisponible ». | Si le PO veut des tarifs de repli, les servir par un fichier statique genere depuis le pack pays (devise incluse) au build, pas dans le code. |
| Q-WEB-03 | Detail d'un paiement avec journal d'evenements | Aucun endpoint de detail : l'historique affiche est reconstitue des champs de la liste. | Voir docs/plan/requests.md (2026-11-13). |

## Questions mobile-socle (P0.1, 2026-11-10)

| ID | Question | Contexte | Proposition |
|----|----------|----------|-------------|
| Q-MOB-01 | Accepter Android 7 (API 24) comme minimum au lieu d'Android 6 (API 23) ? | Mesure 2026-11-10 : avec minSdk 23 le build release echoue (« minSdkVersion 23 cannot be smaller than version 24 declared in library [:url_launcher_android] ») et Flutter 3.38 avertit que l'API 23 sera abandonnee. Forcer (`tools:overrideLibrary`) exposerait a des plantages. | **TRANCHE le 10/11/2026 par le proprietaire du produit : Android 7 minimum, minSdk 24 accepte** (`flutter.minSdkVersion`, deja applique). **TRANCHE 2026-11-10 par le proprietaire du produit : Android 7 (API 24) minimum.** |
| Q-MOB-02 | D-09 (polices embarquees ou Google Fonts) : tranche par le lot P0.1 ? | Le lot P0.1 §1 demande « embarque les polices (pas de telechargement a l'execution) » alors que D-09 est « En attente ». `GoogleFonts.getFont(nom)` conservait toute la table des ~1 500 familles dans libapp.so. | Polices embarquees (sous-ensemble latin, OFL) appliquees dans ce lot, ADR-003. A confirmer par le proprietaire du produit (D-09). |
| Q-MOB-03 | Dossier v2.2 absent du depot | `docs/dossier/` n'existe pas dans le depot : les ID ENF de performance/taille ne peuvent pas etre cites exactement (seul ENF-PER-04 « APK <= 25 Mo » apparait dans apps/mobile/README.md). | Ajouter le dossier au depot ou fournir les ID ENF de demarrage a froid et de synchro 2G. |


## Questions securite-conformite (CVE image API, 2026-11-12, branche fix/api-cve-high)

| ID | Question | Contexte | Hypothese / risque accepte temporaire |
|----|----------|----------|---------------------------------------|
| Q-SEC-01 | xlsx 0.18.5 (CVE-2023-30533 pollution de prototype, CVE-2024-22363 ReDoS, HIGH) : quelle remediation ? | Aucune version corrigee sur le registre npm (0.18.5 = derniere). Correctif officiel : `xlsx` 0.20.3 depuis `https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` (source hors registre : installation refusee par la politique de l'outil, decision humaine requise). Alternatives : retirer l'import `.xlsx` (CSV seul, deja supporte), ou remplacer la bibliotheque (nouvelle dependance = ADR). Atteignable : `POST /v1/imports` avec un fichier `.xlsx` -> `XLSX.read` sur contenu non fiable ; reserve aux gestionnaires d'organisation authentifies (`assertOrgManager` est appele en tete du handler, avant `XLSX.read`), 5 Mo max. | **TRANCHE 2026-11-13 par le proprietaire du produit : xlsx 0.20.3 depuis le CDN officiel SheetJS, empreinte figee (ADR-006), le fichier recu n est jamais lu tel quel : decompression verifiee (zlib natif, 16 Mo max) puis copie non compressee donnee a SheetJS, lecture bornee a 20 000 lignes.** |

## Questions api (P0.1 sync-perf, 2026-11-13)

| ID | Question | Contexte | Proposition |
|----|----------|----------|-------------|
| Q-SYNC-01 | ~~Fusion de journal rejouee apres une panne d'infrastructure : la mortalite peut etre comptee deux fois.~~ **TRANCHE (2026-11-22, orchestrateur, option (a))** | Une panne (503) entre la fusion et le recu laissait la fusion ecrite sans recu : au renvoi la fusion etait refaite (mortalite 3 + 2 + 2 = 7 au lieu de 5). | **Decision : une transaction par changement, recu inclus.** Implementee (branche `feat/P1-v4-sync-tx`) : le push ouvre une transaction par changement (`DataSource.transaction` + `TxContext`, `common/tx-context.ts`, AsyncLocalStorage) ; les services `farms`, `livestock`, `health`, `stock-sales`, `journal`, `alerts`, `subjects`, `access` lisent et ecrivent via `dbOf(this.ds)` (manager de la transaction dans un changement de synchro, manager par defaut ailleurs : signatures et comportement REST inchanges). Fusion, audit `conflict_merge`, recomptage, alertes et recu se valident ou s'annulent ensemble. Le bail reste hors transaction. Test e2e `Q-SYNC-01` (ex `it.failing`) : vert (5), rouge (7) si la transaction est retiree. |
| Q-SYNC-02 | Quel plafond d'allers-retours SQL par changement pour le push (bench `apps/api/test/perf`) ? | Mesure sur 200 changements, hors requetes de bail : 15,0 sur main, 9,97 avec des recus groupes par segment (retires pour la surete, decision orchestrateur), **10,84** avec un recu et une relecture par changement (8,8 depense, 13 journal, 17 acte sanitaire) ; plus ~2,3 requetes de bail par changement (verification avant chaque changement). Le plafond bloquant de 10 n'est plus tenu ; le bench ne bloque plus par defaut (`SYNC_BENCH_MAX_RT` optionnel). | Proposition : plafond 11 (mesure + marge de 1,5 %) a activer en CI via `SYNC_BENCH_MAX_RT=11`, ou 12 si le bail par changement doit rester a chaque changement. A trancher par l'architecte ; toute requete ajoutee dans un service appele par le push devra etre compensee ou justifiee. | **Mise a jour 2026-11-22 (Q-SYNC-01)** : la transaction par changement ajoute BEGIN/COMMIT ; mesure du bench dans le rapport de `feat/P1-v4-sync-tx` (voir README api, section synchro).
| Q-MOB-CTRY-01 | E02 (account_screen.dart) garde `kDialCodes` (table pays -> indicatif) et `CM` preselectionne ; E04 n'a plus de pays par defaut. Faut-il deriver les indicatifs des packs pays (champ `dial_code`) et retirer la preselection de E02 ? | « Le code ne connait aucun pays » : l'indicatif est une donnee de pays. Retirer la preselection modifie le golden E02 (a regenerer sous Linux). E04 : le golden `E04_farm_setup` change legitimement (plus de pays/devise preselectionnes), a regenerer sous Linux. | Ajouter `dial_code` aux packs pays (architecte/params), puis E02 liste les packs publies sans valeur par defaut. **TRANCHEE (2026-11-22, branche `feat/P1-v4-indicatif`)** : bloc `phone` du pack pays (`calling_code`, `national_pattern`, `national_example`, packages/params/ENGINES.md §3) ; E02 liste les pays des packs pays installes portant ce bloc (derniere version, comme `latestCountryPack`), sans preselection codee (un seul pack installe : preselectionne parce qu'il est le seul) ; API `normalisePhone(raw, countryPhone)` complete un numero national seulement avec le pays de l'organisation (import, membres), E.164 seul sinon. Golden E02 inchange (rendu Windows avant/apres identique octet pour octet ; le pack `pays.CM` embarque est le seul installe dans le cas golden). Reste : Q-PAR-PHONE-01. |

## Questions moteurs-parametrage (indicatif telephonique, 2026-11-22, branche feat/P1-v4-indicatif)

| ID | Question | Contexte | Proposition |
|----|----------|----------|-------------|
| Q-PAR-PHONE-01 | **Contradiction** : le bloc `phone` devait arriver dans une NOUVELLE version mineure de `pays.CM` (1.1.0), sans modifier aucun vecteur. Or le vecteur `packages/params/vectors/resolution.json`, cas « param_version reflete la pile », fige `pays.CM@1.0.0` et lit les packs de `packages/params/packs` : passer a 1.1.0 le rend rouge en TS et en Dart (RG-PAR-02). | Livre en attendant : bloc `phone` ajoute a `pays.CM` **en restant 1.0.0** (vecteurs verts). Consequence : `ParamsService.ensureSourcePacks` et `ParamsRepository.ensureBundled` n'installent pas une version deja presente, donc une base ou une appli qui a deja `pays.CM@1.0.0` ne recoit pas le bloc (l'API retombe alors sur l'E.164 seul avec un message clair ; E02 n'affiche aucun pays mais accepte un numero `+...`). Les bases neuves (e2e, recette reinitialisee) et les installations neuves l'ont. Le contenu publie de 1.0.0 differe aussi du fichier (empreinte). | Accord architecte + entree au CHANGELOG des vecteurs pour : `pays.CM` -> `1.1.0` ; vecteur `param_version` -> `...+pays.CM@1.1.0` ; `engines.spec.ts` et `resolution_test.dart` (provenance `steps` de `chien_cm` -> `pays.CM@1.1.0`) ; `seed.ts` (`param_version` des bandes) ; `pilot.e2e-spec.ts` (studio : diff `base_version` et rollback `to_version` de `pays.CM` sur 1.0.0, a revoir car seule 1.1.0 serait installee). Mieux a terme : que ce vecteur ne fige pas les versions des packs du depot (packs de base embarques dans le vecteur). |
| Q-PAR-PHONE-02 | Faut-il des vecteurs communs `vectors/phone.json` (motifs acceptes/refuses, normalisation) ? | Les deux tables de cas sont recopiees a l'identique dans `apps/api/src/params/phone.spec.ts` et `apps/mobile/test/core/params/country_phone_test.dart` (aucun fichier de vecteurs ajoute : consigne « aucun vecteur modifie »). Une divergence entre les tables ne serait pas detectee automatiquement. | Creer `vectors/phone.json` a partir de ces tables (accord architecte + CHANGELOG des vecteurs) et le lire des deux cotes. |
| Q-PAR-PHONE-03 | Autres pays codes en dur reperes, hors perimetre de cette tache | `ParamsService.resolveBase(country = 'CM')` et `manifest()` (pile par defaut `CM`), `studio.service.ts` (`?? 'CM'`), colonnes `DEFAULT 'CM'` de `users` (voir Q-PAR-PHONE-04), textes web `+237` (Login, Users, Exports, `format.ts`). | Traiter avec la demande « Pays par defaut 'CM' en dur » (requests.md) et une demande web-frontend. |
| Q-PAR-PHONE-04 | Numero E.164 dont aucun pack pays publie ne porte l'indicatif (ex. +33...) : que faire du compte ? | `users.country` est `NOT NULL DEFAULT 'CM'` : laisser la colonne vide reviendrait a inventer le Cameroun. **Applique** (`auth.service.ts`, `accountCountry`) : un compte existant garde son pays ; un nouveau numero prend le pays du pack dont l'indicatif (le plus long) prefixe le numero ; aucun -> `POST /auth/otp/request` et `/auth/otp/verify` refusent en 422 `fields.phone` = « aucun pays publié ne correspond à l'indicatif de ce numéro », sans OTP cree ni SMS envoye. Tests e2e `recette-mvp` (+221 -> SN, +33 -> 422). | A confirmer par le proprietaire du produit (alternative : compte sans pays, colonne rendue nullable par migration reversible, choix du pays a l'ecran E04). |
