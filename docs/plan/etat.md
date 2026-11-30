# RecallFarm — Tableau d'avancement

Derniere mise a jour : 2026-11-30, soir (precedente : 2026-11-30 matin, 2026-11-22). Mesures sur la branche
d'integration `int/phase1-vague7` (c3865a6), **pas encore fusionnee sur `main` ni poussee** (accord du PO attendu).

> Vague 5 : couverture Web et Mobile, observabilite et sauvegardes (PITR), metriques, synchro 2G, especes dans les
> packs (R-SPEC-0 a 10). Vague 6 : synchro des actes de sante et taches (6,4 allers-retours par changement), contrats
> openapi (validate, consentements, tableau de bord), grammaire stricte des dates dans les trois moteurs (TS, Dart,
> web). Vague 7 (revue de securite) : prise de controle de compte, fuite des telephones, elevation de role, droits
> alignes sur le dossier 01 §3.2 (Q-SEC-02), consentement par organisation verifie partout (RG-CON-01), studio a quatre
> yeux, journal d'audit en ajout seul, suppression de compte complete (loi 2024/017), role applicatif PostgreSQL sans
> superutilisateur, service de migration separe, configuration de production durcie, verrouillage OTP, purge mobile
> des fermes revoquees. Revue de securite finale : aucun BLOQUANT ni MAJEUR ouvert dans le code.

## Progression par phase

| Phase | Lots | Termines (DoD) | Termines hors DoD | En cours | Bloques | Non demarres | % |
|-------|------|----------------|-------------------|----------|---------|--------------|---|
| Phase 0 — Stabiliser le MVP | 4 | 0 | 4 (P0.1 a P0.4) | 1 (P0.1 synchro) | 0 | 0 | ~95 % |
| Phase 1 — Pilote Yaounde | 6 | 0 | 3 (P1.3, P1.4, P1.5) | 0 | 3 (P1.1, P1.2, P1.6) | 0 | ~60 % |
| Phase 2 — V1 | 10 | 0 | 0 | 1 (P2.2 quatre filieres) | 0 | 9 | ~15 % |
| Phase 3 — V2 | 6 | 0 | 0 | 0 | 0 | 6 | ~2 % |
| Phase 4 — V3 | 3 | 0 | 0 | 0 | 0 | 3 | 0 % |
| **Total** | **29** | **0** | **7** | **2** | **3** | **18** | **~30 %** |

« Hors DoD » : revue faite, mais criteres d'acceptation encore non prouves sur le terrain (colonne « reste »).
La porte « socle sain » est franchie cote code (couverture, observabilite, sauvegardes) ; reste le temps de CI,
mesurable seulement apres le premier push. « Go pilote » attend D-07, D-03, D-10.

## 1. Lots livres (sur la branche d'integration)

| Lot | Resume | Reste pour la DoD |
|-----|--------|-------------------|
| P0.1 Mobile | APK release signe, goldens Linux stricts ; synchro 2G : recul 5/10/20 s + gigue, Retry-After, abandon borne (503 jamais abandonne), relance depuis les reglages | Demarrage a froid < 3 s ; 500 changements en 2G : cible 10 s (EDGE) / 20 s (GPRS) sur la file videe, bornes basses au banc ; essais sur telephones reels (D-10) |
| P0.2 Livraison | Prometheus, Grafana, Loki, Alertmanager (canaux configurables dans `.env`, Q-OBS-01) ; 32 alertes testees ; pgBackRest PITR chiffre hors VM (RPO 57 s, RTO 17-40 s mesures, Q-OBS-04) ; dump chiffre quotidien ; image postgis 16-3.5 epinglee (Q-OBS-05) | Exercice RB-05 complet sur la recette ; depot S3 reel (D-01) ; SMS d'alerte reel (D-07) ; image Debian 12 avant toute donnee reelle |
| P0.3 Dette MVP | PostGIS, rate limiting Redis, RG-NOT-02, recalcul a la publication | Deploiement progressif EF-PAR-09 de bout en bout |
| P0.4 Banc | Parite TS/Dart (6 fichiers de vecteurs, dont `speculations.json` v3), contrat, k6, recette MVP | Proprietes 10 000 expressions ; k6 300 VU ; temps de CI |
| P1.3 Conformite | Registre, retention, export JSON + CSV, annulation de suppression ; consentements mobiles lus depuis le serveur | AIPD, procedure de violation 72 h |
| P1.4 Analytique | 13 evenements, agregats, tableau admin ; metriques Prometheus de l'API (ADR-010) | Indicateurs recalcules a la main |
| P1.5 Enrolement | CSV/XLSX durci ; speculations controlees par les packs (valeurs ajoutees seulement) | Charge 5 000 lignes < 60 s |

**Vague 5 (2026-11-30)**
- Synchro serveur : 7,99 allers-retours SQL par changement (11,04 avant) ; curseur de pull qui ne saute plus une
  ecriture validee tard (migration 013, ADR-013, jauges `rf_sync_cursor_lag` et `rf_sync_cursor_hold_age_seconds`).
- Especes dans les packs (ADR-011) : alias de speculations et entites declares par les packs filiere, repli du chien,
  validite reglementaire par `validity_rule`, packs d'organisation epingles au manifeste de la ferme, studio avec
  editeur de metadonnees et forcage a quatre yeux, fuseau du pays dans `pays.CM@1.2.0` (TZ obligatoire en production).
- Tableau de bord d'organisation : population de la carte fixee par la maladie seule (plus de fuite du k-anonymat par
  difference entre filtres, RG-SUR-02).

## 2. Lots en cours

| Lot | Agent | Travail |
|-----|-------|---------|
| EF-VAC-06 | backend-elevage, mobile-ecrans | Certificat de vaccination en PDF, partageable et lisible hors ligne (T-35) |
| P2.1 | moteurs-parametrage | Moteur de workflows configurables en TS et Dart (EF-PAR-08), vecteurs communs |
| Securite m-7 | securite-conformite | Historique de portee hors de `audit_log` pour `revoked_farm_ids` |
| ADR-012 | devops-sre | Image PostgreSQL/PostGIS sur Debian 12, pgBackRest compris |

(Vague 6 terminee : synchro sante et taches, contrats `/validate` et `/me/consents`. Selecteurs de date au jour metier :
attendent Q-PAR-SPEC-04.)

## 3. Lots bloques

| Lot | Raison | Decision attendue |
|-----|--------|-------------------|
| P1.1 SMS et USSD reels | Code pret (connecteurs parametrables). Manque l'agregateur, 3 operateurs, 100 SMS > 95 % | **D-07**, **D-03** |
| P1.2 Mobile money reel | Code pret et durci. Manque la sandbox reelle | **D-07**, Q-INT-01 |
| P1.6 Recette pilote | Exige P1.1 + P1.2 reels et des telephones | D-07, D-03, **D-10** |

## 4. Exigences par version (dossier 01 : 105 EF)

| Version | Total | Livrees | Partielles | Absentes |
|---------|-------|---------|------------|----------|
| MVP | 39 | **29** (tracees a un test) | **9** | **1** |
| V1 | 47 | 0 | ~20 | ~27 |
| V2 | 17 | 0 | ~3 | ~14 |
| V3 | 2 | 0 | 0 | 2 |

MVP ouvert : EF-NOT-05 (USSD reel), EF-ABO-01 (mobile money reel), EF-VAC-06 (PDF du certificat), EF-CTN-01 (audio),
RG-ABO-01 (lecture seule, Q-QA-03). Le dossier v2.2 est dans `doc-projets/RecallFarm-dossier-v2.2/` (CLAUDE.md dit
`docs/dossier/`, a corriger) ; tracabilite dans `docs/plan/tracabilite-mvp.md`.

## 5. Decisions en attente

| ID | Sujet | Bloque |
|----|-------|--------|
| **D-07** | Agregateur SMS / paiement (aussi : SMS d'alerte, connexion OTP de recette sans echo) | P1.1, P1.2, P1.6 |
| **D-03** | Code court USSD | P1.1, P1.6 |
| **D-10** | Tests sur appareils reels | P1.6, demarrage a froid, synchro 2G reelle |
| D-01 | Hebergement et depot S3 (provisoire : Infomaniak) | production reelle, PITR en recette |
| **Q-SEC-02** | Matrice des droits : support et imports/exports, lignee entre elevages, lecture par support (R2-f), designation individuelle du veterinaire (RG-VTR-01), role `proprietaire` d'organisation | pilote |
| **Q-RET-01** | Durees de conservation non fixees par le dossier (exports, prospects, evenements, purge des fermes d'un compte supprime) | pilote |
| **Q-PAR-SPEC-03** | Fermes porcines, bovines, cunicoles | P2.2 |
| **Q-SUR-01** | Tableau de bord d'organisation montre hors de l'organisation ? | P2.x |
| Q-PAR-SPEC-02, 04 a 07, Q-EXPR-02, Q-SYNC-04, Q-SYNC-05 | Libelles et maladies des packs, fuseau du telephone, lectures de dates hors moteur, tolerance J+1 | architecte |

## 6. Indicateurs de sante (2026-11-30, `int/phase1-vague7` c3865a6)

| Indicateur | Cible | Mesure | Etat |
|------------|-------|--------|------|
| Lint / typage / build API | 0 | 0 / 0 / OK | OK |
| Lint / typage / build Web | 0 | 0 / 0 / OK | OK |
| flutter analyze | 0 | 0 | OK |
| Tests API unitaires | 100 % | **736/736** | OK |
| Tests API e2e | 100 % | **379/379** (21 suites, role applicatif `rf_app`) | OK |
| Tests Web | 100 % | **485/485** | OK |
| Tests Mobile (Linux, goldens stricts) | 100 % | **846/846** (+2 bancs sans API, ignores) | OK |
| Tests instables | 0 | 0 connu (params-upgrade m-5 rendu deterministe) | OK |
| Couverture Web (lignes / branches) | >= 80 % | **92,8 % / 82,9 %** (seuils 91 / 80) | OK |
| Couverture Mobile (lignes) | >= 80 % | **94,1 %** (mesure du 29/11, avant R-SPEC-8/9) | OK |
| Couverture API (lignes) | >= 80 % | e2e 88,2 % (mesure du 22/11) | a remesurer |
| Couverture moteurs | 100 % branches | TS 100 % ; Dart lignes (Q-QA-04) | OK / a trancher |
| Parite TS/Dart | 100 % | OK, 6 fichiers de vecteurs | OK |
| Temps de CI | < 15 min | Non mesurable (rien de pousse) | ? |
| CVE critiques / elevees | 0 | API 0 / 0 (13 moderees) ; Web 0 / 0 (2 moderees react-router 6, correctif en v7) | OK |
| Anomalies BLOQUANT / MAJEUR ouvertes | 0 | 0 / 0 (revue de securite finale du 30/11) ; mineurs suivis : m-4 verrou OTP d'un tiers, m-7 audit falsifiable par rf_app | OK |
| Dette suivie | — | Multi-instance (ADR-007) ; image Debian 11 (ADR-012) ; budget synchro 10,6 ms/changement non prouve sur Linux au calme | suivie |

## Actions recommandees

1. **PO : autoriser la fusion de `int/phase1-vague7` sur `main` et le premier push** (CI, temps de CI mesure).
2. **PO : trancher D-07, D-03, D-10**, puis Q-SEC-02 et Q-RET-01 (necessaires avant toute donnee reelle).
3. Avant tout deploiement : lire docs/DEPLOIEMENT.md (service `migrate`, roles `rf_owner`/`rf_app` §6.6, ordre
   « API v5 avant appli v5 », TZ, secrets generes par check-env.sh, pas d'echo OTP en production).
4. Ensuite : image PostgreSQL Debian 12 (ADR-012), m-7 (historique de portee hors de audit_log), mesure de la synchro
   sur Linux au calme.
