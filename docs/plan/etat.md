# RecallFarm — Tableau d'avancement

Derniere mise a jour : 2026-12-09 soir (precedente : 2026-12-07). Etat de `main` a 4047b971, **deploye en production (071b9b40)**.
Depuis le 07/12 : **P1.4 vagues 1, 2 et 3 fusionnees sur `main` et deployees** (08/12, 09/12 matin, 09/12 soir) ; `int/P1.4-email`
est entree avec la vague 3 (sans IN-EM-01bis, image B de 030, a livrer seule plus tard).

> **Depuis le 2026-12-07**
> - 07-08/12 — **P1.4 vague 1 sur `main`** (`int/P1.4-essai`, ae66f4a) : migrations 026 TrialAccountColumns et
>   027 SignupTrialTables (ex-023/024 renumerotees, A-02 point 10), moteur de droits TS et Dart (MP-01 a MP-04),
>   `global.core` 1.2.0, porte de version mobile (MS-05, 426 « Mettez a jour »), controles prealables de `deploy.sh`
>   (test-preflight 20 cas), runbook §6.7 et rattrapage des bases ayant execute l'ancienne 023/024. Revue + contre-revue INTEGRABLE.
> - 08/12 — **OPS-TAG-01** (incident du 08/12) : `deploy.sh` ecrit TAG et COMPOSE_FILE dans le `.env` du serveur ;
>   `pin-deployed-tag` ne peut plus vider le `.env`.
> - 08/12 — **rf_build** : valeurs factices des variables obligatoires du compose, job CI `deploy-scripts` a chaque PR.
> - 08/12 — Q-ESSAI-22 tranchee (journal `outbound_emails` 90 jours, preavis de purge 12 mois) ; Q-MS05-04 tranchee.
> - 08/12 — **D-14 « rappels par e-mail prioritaires »** (ADR-021, regle 6, vecteurs `delivery_plan`) ; **Postmark approuve**.
> - 09/12 — **P1.4 vague 2 sur `main`** (f0eb088, 196 commits) : inscription par mot de passe et lien e-mail, essai de 5 jours,
>   droits v2, ReadOnlyGuard, migration 028, ecrans web et mobile, OPS-V2-01. Revue globale securite + relecteur INTEGRABLE,
>   correctifs (SIG-L28 et mineurs) contre-relus INTEGRABLE, suite complete verte. Deploye (c31d41f).
> - 09/12 — **P1.4 vague 3 sur `main` et en production** (2c21ffcd + 071b9b40 + 4047b971, deploye 071b9b40) : lecture seule sur tous les canaux
>   (sync `held[]`, SMS/USSD, imports, `/reminders/confirm`), preavis de purge (envoi code mais jamais declenche, accuse `purge-notice/seen`,
>   `purge_notice` de `GET /v1/me`, ecran mobile), avis de fin d'essai par e-mail, origine du compte ADR-022 (BE-MDP-04bis), conservation
>   90 j / 12 mois / 24 mois, purge en essai a blanc (DI-02), analytique EF-ANA-01 (serveur + mobile), rappels e-mail IN-EM-01, migrations
>   029 a 033, `global.core` 1.4.0, maquettes UX-01, runbook §6.10-6.11. Revues relecteur, securite, ux + contre-revues : 0 BLOQUANT,
>   0 MAJEUR ouvert. Arbitrages delegues par le PO : **D-15**. `TRIAL_ENFORCEMENT` reste off (check-env.sh refuse on sans accord date du PO).

## Progression par phase

| Phase | Lots | Termines (DoD) | Termines hors DoD | En cours | Bloques | Non demarres | % |
|-------|------|----------------|-------------------|----------|---------|--------------|---|
| Phase 0 — Stabiliser le MVP | 4 | 0 | 4 (P0.1 a P0.4) | 0 | 0 | 0 | ~95 % |
| Phase 1 — Pilote Yaounde | 6 + P1.4 essai | 0 | 3 (P1.3 conformite, P1.4 analytique, P1.5 enrolement) | 2 (P1.4 inscription/essai, P1.1 canaux) | 2 (P1.2 reel, P1.6) | 0 | ~72 % |
| Phase 2 — V1 | 10 | 0 | 0 | 1 (P2.2) | 0 | 9 | ~15 % |
| Phase 3 — V2 | 6 | 0 | 0 | 0 | 0 | 6 | ~2 % |
| Phase 4 — V3 | 3 | 0 | 0 | 0 | 0 | 3 | 0 % |
| **Total** | **30** | **0** | **7** | **3** | **2** | **18** | **~34 %** |

« Hors DoD » : revue faite, criteres d'acceptation encore non prouves sur le terrain. Aucun lot n'a la DoD complete :
il manque les preuves terrain (telephones reels D-10, SMS/paiement/e-mail reels, temps de CI).

## 1. Lots livres sur `main`

| Lot | Resume | Reste pour la DoD |
|-----|--------|-------------------|
| P0.1 Mobile | APK release signe, goldens stricts, synchro 2G | Demarrage a froid < 3 s ; 500 changements en 2G ; telephones reels (D-10) |
| P0.2 Livraison | Prometheus/Grafana/Loki/Alertmanager (42 regles), pgBackRest PITR chiffre, PG16 + PostGIS ; controles de `deploy.sh` (OPS-TAG-01, rf_build) | Exercice RB-05 complet ; depot S3 reel ; SMS d'alerte reel |
| P0.3 Dette MVP | PostGIS, rate limiting Redis, RG-NOT-02, recalcul a la publication | EF-PAR-09 de bout en bout |
| P0.4 Banc | Parite TS/Dart (vecteurs + `entitlements`), contrat, k6, recette MVP | Proprietes 10 000 expressions ; k6 300 VU ; temps de CI |
| P1.1/P1.2 Connecteurs | SMS, USSD, paiement parametrables | Agregateur USSD et code court (D-03) |
| P1.2 Paiement v2 | Multi-agregateurs ADR-017, NOKASH par defaut, admin web | Sandbox reelle NOKASH ; garde I-09 (Q-PAY-21) |
| P1.3 SMS MboaSMS / Conformite | Connecteur MboaSMS ; registre, retention, export, suppression | Expediteur valide ; AIPD, procedure 72 h |
| P1.4 Analytique | 13 evenements, agregats, tableau admin | Indicateurs recalcules a la main |
| P1.5 Enrolement | CSV/XLSX durci | Charge 5 000 lignes < 60 s |
| Auth console | Codes SMS/e-mail (D-12), budget OTP, mot de passe (D-13, migration 025) | Phases 2-3 de D-13 (en cours sur `int/P1.4-v2`) ; OPS-MDP-01 |
| **P1.4 essai — vague 1** | Migrations 026/027, moteur de droits TS/Dart, `global.core` 1.2.0, MS-05, controles de deploiement | Vagues 2 a 4 |
| V7-V9 (P2) | Securite, certificat PDF hors ligne, workflows TS/Dart, ADR-015, react-router 7 | Voir requests.md |

## 2. Lots en cours

### P1.4 « Inscription en libre service et essai de 5 jours » (D-11, D-13, D-14, ADR-018/020/021)
Vagues 1, 2 et 3 sur `main` et en production. Reste la vague 4 (ci-dessous). Historique des branches d'integration :

| Branche d'integration | Contenu | Etat |
|-----------------------|---------|------|
| `int/P1.4-v2` — **fusionnee le 09/12 (f0eb088)** | **Serveur** : BB-01 a BB-03 (droits v2 par ferme, `startTrial` transactionnel, garde de lecture seule, poivre obligatoire en production), inscription BE-02/04/08, BE-MDP-07/08a/04ter, BE-09 `POST /v1/me/trial` ; migration 028 (DI-03). **Web** : site public (connexion, mot de passe oublie, `/compte/confirmer`, `/conditions`, `/confidentialite`, inscription fermee). **Mobile** : MS-01, MS-03/04/06, ME-01 a ME-03, MOB-MDP-01, saisies retenues/bloquees dans Reglages, deconnexion protegee. **Architecte** : D-14 (ADR-021, vecteurs `delivery_plan`), preavis de purge | **Sur `main`.** Restent : BE-MDP-04bis (MAJEUR relecteur, decision architecte : marqueur d'origine du compte), BB-04 `POST /v1/me/purge-notice/seen`, EF-ANA-01 mobile, maquettes UX-01, S-16/C18, `Subscriptions.tsx` `api.plans('CM')`, purge 24 mois de `trial_grants`, canal de consentement 'web', double source des textes juridiques, vecteurs `delivery_plan` non lus par les moteurs, remboursement pendant l'essai, preuve du telephone d'un compte site |
| `int/P1.4-email` | Rappels par e-mail (IN-EM-01, MP-EM-01, DI-EM-03 migration 030 en deux images, SEC-EM-01), textes juridiques SEC-02 (projet) | **Fusionnee avec la vague 3** ; image A de 030 en production le 09/12 : **IN-EM-01bis peut maintenant etre livree seule** (image B) |
| `int/P1.4-v3` — **fusionnee le 09/12 (2c21ffcd), deployee (071b9b40)** | Vague 3 complete : voir le resume en tete | Sur `main` |
| `feat/P1.4-v2-devops` | OPS-V2-01 (poivre des essais, NODE_ENV fail-closed) | Fusionne (via `int/P1.4-v2`) |

Restent (vague 4) : QA-01 a QA-05, SEC-02 final (aligner `docs/legal` : e-mails 90 j, duree des passes de purge), SEC-03, OPS-02/03, REL-01 ;
IN-EM-01bis (image B de 030) ; BE-16 `accounts:release-phone` + OPS-06 (prealable a l'ouverture publique) ; Q-OPS-V3-01 (plafonds du preavis) ;
mineurs reportes (F-2, F-4, F-5, F-6, C23, C27, cas rare de rappel ouvert apres sync). Puis la bascule `TRIAL_ENFORCEMENT=on` (accord ecrit du PO). Purge des comptes Decouverte : seulement apres QA-05, SEC-03, OPS-05, preavis de 30 jours et accord ecrit du PO.

### P1.1 canaux (ADR-016)
`feat/P1.1-architecte-canaux` : WhatsApp Cloud Meta (D-04), Telegram au pilote ; conception contre-revue deux fois,
non fusionnee, inchangee depuis le 02/12 ; 39,5 j estimes.

### OPS-MDP-01 a 03
Liens de mot de passe des 2 `platform_admin`, verification, puis `OTP_EMAIL_ENABLED=false` : **pas de trace d'execution**
dans le depot depuis le 07/12. A confirmer avec le PO.

## 3. Lots bloques

| Lot | Raison | Decision attendue |
|-----|--------|-------------------|
| P1.1 SMS et USSD reels | MboaSMS : expediteur non valide (Q-SMS-01) ; pas de code court USSD | Validation operateur, **D-03** |
| P1.2 Mobile money reel | Code pret ; sandbox reelle NOKASH et garde I-09 a faire | Cles NOKASH, **Q-PAY-21** |
| P1.6 Recette pilote | Exige P1.1 + P1.2 reels et des telephones | D-03, **D-10** |
| Publication des CGU / confidentialite | Projets SEC-02 « provisoires » | Relecture juridique et accord du PO |

## 4. Exigences par version (dossier 01 : 105 EF)

| Version | Total | Livrees | Partielles | Absentes |
|---------|-------|---------|------------|----------|
| MVP | 39 | **30** (tracees a un test) | **8** | **1** |
| V1 | 47 | 0 | ~20 | ~27 |
| V2 | 17 | 0 | ~3 | ~14 |
| V3 | 2 | 0 | 0 | 2 |

Inchange sur `main` depuis le 07/12. MVP ouvert : EF-NOT-05 (USSD reel), EF-ABO-01 (mobile money reel), EF-CTN-01 (audio),
RG-ABO-01 (lecture seule apres essai : code sur `int/P1.4-v2`, non fusionne). EF-ABO-02 avance (moteur de droits sur `main`).
EF-AUT-01 modifie par D-11/D-13 : dossier v2.2 et `tracabilite-mvp.md` toujours pas mis a jour.

## 5. Decisions

Tranchees depuis le 07/12 : **D-14** (rappels par e-mail prioritaires, ADR-021), Q-ESSAI-22, Q-MS05-04, Q-ESSAI-23 (voie a),
publication des textes juridiques avec bandeau provisoire.

| ID | Sujet | Bloque |
|----|-------|--------|
| **D-03** | Code court USSD | P1.1, P1.6 |
| **D-10** | Tests sur appareils reels | P1.6, DoD de P0.1 |
| D-01 | Hebergement (provisoire Infomaniak) et depot S3 | production reelle, PITR |
| D-02, D-05, D-06, D-08, D-09 | sqflite_sqlcipher, IVR, analytique, auditeur ISO, polices | non bloquant a court terme |
| **Q-PAY-21** | Accord ecrit pour un payin reel en mode integration | P1.2 reel |
| **Q-SMS-01 a 07** | Expediteur, prix, DLR MboaSMS | SMS reels |
| **Q-ESSAI-16, 18, 19, 21, 24-26** | Purge Decouverte, sauvegardes, essai en un geste | P1.4 vagues 3-4 et purge |
| Q-SEC-02, Q-RET-01/02, Q-CERT-01, Q-PAR-WF-10, Q-SYNC-04 | Droits, conservation, certificat, reglages, `created_at` hors ligne | pilote |

## 6. Indicateurs de sante

| Indicateur | Cible | Mesure | Etat |
|------------|-------|--------|------|
| Tests API unitaires (`main` 071b9b40) | 100 % | **2902 verts, 2 ignores, 0 echec**, 165 suites (09/12 soir) | OK |
| Tests Web (vague 3) | 100 % | **914/914**, lint et build OK (09/12 soir) | OK |
| Tests API e2e (vague 3) | 100 % | Suite complete : **77/79 suites, 1078 verts, 8 ignores** (73 min) ; les 2 echecs etaient des tests a aligner (corriges, 4047b971 : 10/10). **Jest rend la main** (QA-06 : KvService ferme). Fusion faite avant la fin de la suite a la demande du PO | OK |
| Tests de contrat | 100 % | **272/272** (09/12 soir) | OK |
| Tests Mobile (vague 3) | 100 % | **1500 verts, 3 ignores** ; `flutter analyze` 0 ; goldens Linux 280/280 strict (09/12 soir) | OK |
| Lint / typage / build, flutter analyze | 0 | 0 (09/12, 64abc0d) | OK |
| Tests instables | 0 | `sync.e2e` N1 rendu deterministe (QA-06) ; e2e d'`auth-password` sensibles a une base Redis partagee (utiliser un index reserve) ; 8 `it.failing` volontaires (garde I-09) ; 2 tests ignores a justifier | OK |
| Couverture du code nouveau | >= 80 % | 99,35 % paiement v2 ; Web 92,8 % ; Mobile 94,1 % (29/11) | OK (ancien) |
| Couverture moteurs | 100 % branches | TS 100 % ; Dart lignes (Q-QA-04) | a trancher |
| Parite TS/Dart | 100 % | OK, `entitlements` inclus (vague 1) | OK |
| Temps de CI | < 15 min | **Non mesure** (`gh` non authentifie sur ce poste) | ? |
| Anomalies BLOQUANT / MAJEUR ouvertes | 0 | 0 / 0 (vague 3 : revues et contre-revues) | OK |

## Actions recommandees

1. **Vague 4 de P1.4** (voir § 2) ; IN-EM-01bis (image B de 030) peut partir seule maintenant.
2. PO : valider les maquettes UX-01 (`docs/design/Web*.dc.html`, `Mobile*.dc.html`) et la variante compacte du preavis ; decider la bascule `TRIAL_ENFORCEMENT=on` (accord date).
3. Confirmer OPS-MDP-01 avec le PO (liens des 2 administrateurs, coupure du code e-mail).
4. Debloquer l'externe : expediteur MboaSMS, cles NOKASH + Q-PAY-21, D-03, D-10.
5. Mesurer le temps de CI (`gh auth login` sur ce poste) ; mettre a jour `tracabilite-mvp.md` et EF-AUT-01 du dossier.
6. Non commites : `docs/recette/Cahier-des-charges-test-fonctionnel.docx` (05/12) et 3 fichiers `.claude/agents/*.md` modifies.
