# RecallFarm — Tableau d'avancement

Derniere mise a jour : 2026-12-07 (precedente : 2026-12-02). Etat de `main` a 75cbe63. Depuis le 02/12, les vagues 7 a 9
sont fusionnees sur `main` et la recette/production tourne (connexion de la console en cours de bascule).

> **Depuis le 2026-12-02 (fusionne sur `main`)**
> - 05/12 — **P1.3 SMS MboaSMS** (ADR-002, EF-NOT-02) : connecteur pret ; envois reels bloques (expediteur non valide).
> - 05/12 — **P1.2 paiement, vague 2** : agregateurs configurables (ADR-017), **NOKASH par defaut (D-07)**, contrat 0.6.5,
>   administration web (priorite, routage, essais payes, remboursements, notifications). Revue finale : INTEGRABLE.
> - 06/12 — **Budget des SMS d'OTP** (SEC-01 C01, BE-07) : plafond quotidien vers les numeros sans compte, limites par IP et
>   prefixe, alertes `OtpNewNumberBudget80/Exhausted`.
> - 06/12 — **Code de connexion par e-mail (D-12)** : connecteur e-mail generique, modele Postmark, `accounts:set-email`.
> - 07/12 — **Connexion par mot de passe (D-13, ADR-020, EF-AUT-01)** : telephone ou e-mail + mot de passe pour la console,
>   mot de passe oublie et reinitialisation par lien, `accounts:password-link --attest-phone`, migration 025 ; contre-relecture
>   (interblocage du pool au login corrige, e2e 12 connexions avec `DB_POOL_MAX=2`).

## Progression par phase

| Phase | Lots | Termines (DoD) | Termines hors DoD | En cours | Bloques | Non demarres | % |
|-------|------|----------------|-------------------|----------|---------|--------------|---|
| Phase 0 — Stabiliser le MVP | 4 | 0 | 4 (P0.1 a P0.4) | 0 | 0 | 0 | ~95 % |
| Phase 1 — Pilote Yaounde | 6 + P1.4 essai | 0 | 3 (P1.3 conformite, P1.4 analytique, P1.5 enrolement) | 2 (P1.4 inscription/essai, P1.1 canaux) | 2 (P1.2 reel, P1.6) | 0 | ~65 % |
| Phase 2 — V1 | 10 | 0 | 0 | 1 (P2.2) | 0 | 9 | ~15 % |
| Phase 3 — V2 | 6 | 0 | 0 | 0 | 0 | 6 | ~2 % |
| Phase 4 — V3 | 3 | 0 | 0 | 0 | 0 | 3 | 0 % |
| **Total** | **30** | **0** | **7** | **3** | **2** | **18** | **~32 %** |

« Hors DoD » : revue faite, criteres d'acceptation encore non prouves sur le terrain. Aucun lot n'a encore la DoD
complete : il manque les preuves terrain (telephones reels D-10, SMS/paiement reels, temps de CI).

## 1. Lots livres sur `main`

| Lot | Resume | Reste pour la DoD |
|-----|--------|-------------------|
| P0.1 Mobile | APK release signe, goldens stricts, synchro 2G (recul + gigue, Retry-After, abandon borne) | Demarrage a froid < 3 s ; 500 changements en 2G ; telephones reels (D-10) |
| P0.2 Livraison | Prometheus/Grafana/Loki/Alertmanager (42 regles), pgBackRest PITR chiffre, image PG16 + PostGIS sur Debian 12 | Exercice RB-05 complet ; depot S3 reel ; SMS d'alerte reel |
| P0.3 Dette MVP | PostGIS, rate limiting Redis, RG-NOT-02, recalcul a la publication | Deploiement progressif EF-PAR-09 de bout en bout |
| P0.4 Banc | Parite TS/Dart (7 fichiers de vecteurs), contrat, k6, recette MVP | Proprietes 10 000 expressions ; k6 300 VU ; temps de CI |
| P1.1/P1.2 Connecteurs | Connecteurs parametrables SMS, USSD (sessions, verrou, Redis obligatoire en production — N1 corrige 91a722b), paiement complet | Agregateur USSD et code court (D-03) |
| P1.2 Paiement v2 | Multi-agregateurs ADR-017, NOKASH par defaut, admin web | Sandbox reelle NOKASH ; garde de sortie I-09 (8 `it.failing`) avant tout appel reel (Q-PAY-21) |
| P1.3 SMS MboaSMS | Connecteur MboaSMS | Expediteur valide chez l'operateur ; aucun envoi reel sans accord |
| P1.3 Conformite | Registre, retention, export JSON/CSV, suppression de compte complete | AIPD, procedure de violation 72 h |
| P1.4 Analytique | 13 evenements, agregats, tableau admin, metriques Prometheus | Indicateurs recalcules a la main |
| P1.5 Enrolement | CSV/XLSX durci | Charge 5 000 lignes < 60 s |
| Auth console | Codes SMS/e-mail (D-12), budget OTP, **mot de passe (D-13)** | Phase 2 (site) et 3 (mobile) de D-13 ; OPS-MDP-01 |
| V7-V9 (P2) | Securite (prise de compte, roles, audit, 4 yeux), certificat PDF hors ligne, moteur de workflows TS/Dart, reglages de ferme fermes par defaut (ADR-015), react-router 7 | Voir requests.md |

## 2. Lots en cours

### Ce sur quoi on travaillait ces derniers jours (05 → 07/12)
1. **Connexion par mot de passe (D-13) — phase 1 console : TERMINEE et fusionnee le 07/12.**
   Reste juste apres : **OPS-MDP-01 a 03** (devops-sre, avec le PO) : generer les liens `accounts:password-link` pour les
   2 `platform_admin`, verifier la connexion, puis `OTP_EMAIL_ENABLED=false`. Le web et l'API se deploient ensemble
   (Q-WEB-MDP-03). Ensuite phase 2 (inscription site : BE-MDP-07, WEB-MDP-02) et phase 3 (mobile).
2. **Lot P1.4 « Inscription en libre service et essai de 5 jours » (D-11, ADR-018) — vague 1 faite, NON fusionnee.**
   50 taches. Branches pretes, sans revue `relecteur` ni integration :

| Branche | Taches | Etat |
|---------|--------|------|
| feat/P1.4-essai-architecte | A-01 (ADR-018, contrat 0.3.0, purge, vecteurs v2, 95 tests de contrat) | fait |
| feat/P1.4-moteurs | MP-01 (moteur TS), MP-02 (Dart), MP-03 (`global.core` 1.2.0, Decouverte retiree), MP-04 | fait, a relire |
| feat/P1.4-donnees | DI-01 migrations 023-024 | fait ; revue A-02 attendue ; 023 doit preceder BE-MDP-07 |
| feat/P1.4-mobile-socle | MS-05 version minimale (426, ecran « Mettez a jour ») | fait, a relire |
| feat/P1.4-web | WEB-01, WEB-02 (inscription 3 ecrans **par codes**) | **a refaire** : D-13 remplace les codes par mot de passe + lien e-mail |
| feat/P1.4-securite | SEC-01 modele de menaces (SIG-L01 a L31, C01 a C19) | fait |
| (main) | BE-07 budget OTP | fusionne |

   Restent vagues 2 a 4 : BB-01..05 (droits v2, `ReadOnlyGuard`, plans, messages), BE-01..06, BE-08, IN-01/02,
   MS-01..04/06, ME-01/02, WEB-03, UX-01, QA-01..05, SEC-02/03, OPS-01..05. Purge des comptes Decouverte : seulement apres
   QA-05, SEC-03, OPS-05, preavis de 30 jours et accord ecrit du PO.
3. **P1.1 canaux (ADR-016)** : feat/P1.1-architecte-canaux (WhatsApp Cloud Meta D-04, Telegram au pilote) — conception
   contre-revue deux fois, non fusionnee, 39,5 j de travail estime.

## 3. Lots bloques

| Lot | Raison | Decision attendue |
|-----|--------|-------------------|
| P1.1 SMS et USSD reels | MboaSMS : expediteur non valide ; pas de code court USSD | Validation operateur, **D-03** |
| P1.2 Mobile money reel | Code pret ; NOKASH choisi, sandbox reelle et garde I-09 a faire | Cles NOKASH, Q-PAY-21 |
| P1.6 Recette pilote | Exige P1.1 + P1.2 reels et des telephones | D-03, **D-10** |
| E-mails reels | Postmark n'envoie qu'a `@recallfarm.com` | Approbation Postmark (feu vert PO) |

## 4. Exigences par version (dossier 01 : 105 EF)

| Version | Total | Livrees | Partielles | Absentes |
|---------|-------|---------|------------|----------|
| MVP | 39 | **30** (tracees a un test) | **8** | **1** |
| V1 | 47 | 0 | ~20 | ~27 |
| V2 | 17 | 0 | ~3 | ~14 |
| V3 | 2 | 0 | 0 | 2 |

MVP ouvert : EF-NOT-05 (USSD reel), EF-ABO-01 (mobile money reel ; essai D-11 en cours), EF-CTN-01 (audio),
RG-ABO-01 (lecture seule apres essai : P1.4). EF-AUT-01 est modifie par D-11/D-13 (dossier v2.2 a mettre a jour).
Tracabilite : `docs/plan/tracabilite-mvp.md` (non remise a jour depuis D-11/D-13).

## 5. Decisions

Tranchees depuis le 02/12 : **D-07** (NOKASH par defaut, multi-agregateurs), **D-04** (Meta direct), **D-11** (inscription +
essai 5 j), **D-12** (code par e-mail), **D-13** (mot de passe), ADR-015 confirmee, Q-SEC-03 (react-router 7).

| ID | Sujet | Bloque |
|----|-------|--------|
| **D-03** | Code court USSD | P1.1, P1.6 |
| **D-10** | Tests sur appareils reels | P1.6, DoD de P0.1 |
| D-01 | Hebergement (provisoire Infomaniak) et depot S3 | production reelle, PITR |
| D-02, D-05, D-06, D-08, D-09 | sqflite_sqlcipher, IVR, analytique, auditeur ISO, polices | non bloquant a court terme |
| **Q-MDP-01, 02** | Numero non prouve a l'inscription ; sort des codes OTP | phase 2 de D-13 |
| **Q-ESSAI-16, 18, 19, 21-26** | Purge Decouverte, conservation des sauvegardes, essai en un geste | P1.4 vagues 2-3 et purge |
| **Q-SEC-02, Q-RET-01/02, Q-CERT-01, Q-PAR-WF-10** | Droits, durees de conservation, certificat, reglages de ferme | pilote |

## 6. Indicateurs de sante

| Indicateur | Cible | Mesure (derniere connue) | Etat |
|------------|-------|--------------------------|------|
| Lint / typage / build API et Web, flutter analyze | 0 | 0 (05/12, 9a24e96) | OK |
| Tests API unitaires | 100 % | **1929** verts (06/12) | OK |
| Tests API e2e | 100 % | **653/653**, 45 suites (0bbb10d, 05/12) + e2e mot de passe (07/12, nombre non consolide) | OK |
| Tests de contrat | 100 % | 51 + 88 (05/12) ; inscription-essai 95/95 (branche) | OK |
| Tests Web | 100 % | **701** + Playwright 14/14 (05/12) | OK |
| Tests Mobile | 100 % | 1011/1011 (02/12 ; non remesure apres MS-05, branche) | a remesurer |
| Tests instables | 0 | 0 connu ; 8 `it.failing` volontaires (garde I-09) | OK |
| Couverture du code nouveau | >= 80 % | 99,35 % (paiement v2) ; Web 92,8 % ; Mobile 94,1 % (29/11) | OK |
| Couverture moteurs | 100 % branches | TS 100 % ; Dart lignes (Q-QA-04) | a trancher |
| Parite TS/Dart | 100 % | OK (7 fichiers) ; `entitlements.json` en attente de fusion | OK |
| Alertes | — | promtool 42 regles OK | OK |
| Temps de CI | < 15 min | **Non mesure** dans ce rapport | ? |
| Anomalies BLOQUANT / MAJEUR ouvertes | 0 | 0 / 0 sur `main` | OK |

**Non remesure le 07/12** : suite complete sur 75cbe63 (e2e ~40 min). A lancer avant le prochain deploiement.

## Actions recommandees

1. **Maintenant** : OPS-MDP-01 avec le PO (liens de mot de passe des 2 administrateurs, puis couper le code e-mail).
2. Faire relire et integrer la vague 1 de P1.4 (moteurs, donnees 023/024, mobile MS-05, securite) ; **reprendre WEB-02**
   et le fragment d'inscription pour D-13 (mot de passe + lien) avant la vague 2.
3. Debloquer l'externe : validation de l'expediteur MboaSMS, approbation Postmark, cles sandbox NOKASH, D-03, D-10.
4. Remesurer la suite complete sur `main` et le temps de CI ; mettre a jour `tracabilite-mvp.md` et le dossier (EF-AUT-01).
5. Fichier non commite : `docs/plan/revues/P1.1-P1.2-integrations.md` (contre-revue du 10/11 ; N1 corrige depuis) — a commiter.
