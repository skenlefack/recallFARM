# RecallFarm — Tableau d'avancement

Derniere mise a jour : 2026-11-22 (precedente : 2026-11-10). Mesures sur la branche d'integration
`int/phase1-vague3` (9bf0e9c), **pas encore fusionnee sur `main` ni poussee** (accord du PO attendu).

> Vagues 3 et 4 integrees : toutes les branches des 11-13/11 (APK release, synchro 2G, paiements, CVE) et
> les correctifs du 22/11 (synchro transactionnelle, aucun pays / devise / espece en dur, indicatif par pack,
> export CSV, versions de packs immuables). 6 revues independantes successives : plus aucun point BLOQUANT ni
> MAJEUR ouvert (dette multi-instance acceptee et documentee, ADR-007).

## Progression par phase

| Phase | Lots | Termines (DoD) | Termines hors DoD | En cours | Bloques | Non demarres | % |
|-------|------|----------------|-------------------|----------|---------|--------------|---|
| Phase 0 — Stabiliser le MVP | 4 | 0 | 4 (P0.1 a P0.4) | 0 | 0 | 0 | ~90 % |
| Phase 1 — Pilote Yaounde | 6 | 0 | 3 (P1.3, P1.4, P1.5) | 0 | 3 (P1.1, P1.2, P1.6) | 0 | ~60 % |
| Phase 2 — V1 | 10 | 0 | 0 | 0 | 0 | 10 | ~10 % (code amorce) |
| Phase 3 — V2 | 6 | 0 | 0 | 0 | 0 | 6 | ~2 % |
| Phase 4 — V3 | 3 | 0 | 0 | 0 | 0 | 3 | 0 % |
| **Total** | **29** | **0** | **7** | **0** | **3** | **19** | **~27 %** |

« Hors DoD » : revue faite pour P0.1, P1.1/P1.2 (code) et la vague 4, mais criteres d'acceptation encore non
prouves (voir colonne « reste »). Aucune porte franchie : « socle sain » attend la couverture Web/Mobile et
l'observabilite ; « Go pilote » attend D-07, D-03, D-10.

## 1. Lots livres (sur la branche d'integration)

| Lot | Resume | Reste pour la DoD |
|-----|--------|-------------------|
| P0.1 Mobile | APK release signe 12,6 Mo par ABI, parcours pilote en integration_test, goldens Linux stricts, Android 7 min. | Demarrage a froid < 3 s ; 500 changements en 2G ≈ 70 s (cible 10 s) ; 50 cycles mode avion ; essais sur telephones reels (D-10) |
| P0.2 Livraison | Recette https://recallfarm.com, Trivy bloquant, **0 CVE CRITICAL et 0 HIGH corrigeable** (image API sans npm, overrides) | Observabilite (Prometheus/Grafana/Loki), restauration de sauvegarde prouvee, SSL Labs |
| P0.3 Dette MVP | PostGIS, rate limiting Redis, RG-NOT-02, recalcul a la publication | Deploiement progressif EF-PAR-09 a prouver de bout en bout |
| P0.4 Banc | Parite TS/Dart (vecteurs expressions, rappels, resolution, **semver, phone**), contrat, k6, recette MVP | Tests de proprietes 10 000 expressions ; k6 300 VU ; temps de CI (depot jamais pousse) |
| P1.3 Conformite | Registre, retention (**purge OTP**), export **JSON + CSV** (formules neutralisees), annulation de suppression | AIPD, procedure de violation 72 h, droits de bout en bout mobile et web |
| P1.4 Analytique | 13 evenements, agregats, tableau admin | Indicateurs recalcules a la main |
| P1.5 Enrolement | CSV/XLSX durci (anti zip-bomb), pays/devise/indicatif de la cooperative | Charge 5 000 lignes < 60 s |

**Vague 4 (2026-11-22)** : synchro avec une transaction par changement (Q-SYNC-01 : plus de double comptage de
mortalite), pool protege (semaphore, garde TX-GUARD), SMS d'alerte apres COMMIT ; montants jamais sans devise
(contrainte CHECK) ; checkout et droits au pays du payeur ; pays du compte renseigne partout ; indicatif et
format national declaratifs dans le pack pays (plus de regex venue d'un pack) ; OTP sans oracle d'existence de
compte ; resolution sans exploitation sans pays ni espece codes ; versions de packs immuables, servies par semver
strict, recalcul des rappels cible, differe et reprenable (ADR-007).

## 2. Lots en cours

Aucun agent actif. Branches de travail toutes integrees dans `int/phase1-vague3`.

## 3. Lots bloques

| Lot | Raison | Decision attendue |
|-----|--------|-------------------|
| P1.1 SMS et USSD reels | Code pret (connecteurs parametrables). Manque l'agregateur, 3 operateurs, 100 SMS > 95 % | **D-07**, **D-03** |
| P1.2 Mobile money reel | Code pret et durci (PAY-OPEN, PAY-RECENT, rejeu, rapprochement). Manque la sandbox reelle | **D-07**, Q-INT-01 |
| P1.6 Recette pilote | Exige P1.1 + P1.2 reels et des telephones | D-07, D-03, **D-10** |

## 4. Exigences par version (dossier 01 : 105 EF)

| Version | Total | Livrees | Partielles | Absentes |
|---------|-------|---------|------------|----------|
| MVP | 39 | **29** (tracees a un test) | **9** | **1** |
| V1 | 47 | 0 | ~18 | ~29 |
| V2 | 17 | 0 | ~3 | ~14 |
| V3 | 2 | 0 | 0 | 2 |

MVP ouvert : EF-NOT-05 (USSD reel), EF-ABO-01 (mobile money reel), EF-VAC-06 (PDF du certificat), EF-CTN-01
(audio), EF-ONB-04 (proposition mobile non testee), RG-ABO-01 (lecture seule, Q-QA-03).
V1 absent : code PIN, logements, antimicrobiens, factures, tresorerie, projection mobile, marche/annuaire, mode
agent, mode veterinaire, « Signaler un probleme », formule Structure multi-pays, Pro canin, 4 filieres (P2.2).
V2/V3 : quasi rien. Detail : docs/plan/tracabilite-mvp.md.

## 5. Decisions en attente

| ID | Sujet | Bloque |
|----|-------|--------|
| **D-07** | Agregateur SMS / paiement | P1.1, P1.2, P1.6 |
| **D-03** | Code court USSD | P1.1, P1.6 |
| **D-10** | Tests sur appareils reels | P1.6, demarrage a froid |
| D-01 | Hebergement (provisoire : Infomaniak) | production reelle |
| D-04, D-05, D-08 | WhatsApp, IVR, auditeur ISO | P2.10, V2, P3.6 |
| D-02, D-06, D-09 | sqlcipher, analytique PG, polices embarquees | — (tranches de fait) |
| Q-PAR-RECOMP-01 | Rappels d'un protocole retire / ajoute (PO) | — |
| Q-PAR-SPEC-01 | Especes encore codees (filierePackFor, organisations, livestock rage) : alias de speculations dans les packs | architecte |
| Q-QA-03, Q-INT-01, Q-INT-03, Q-INT-06 | Lecture seule apres grace ; remboursement ; mortalite USSD ponte ; textes USSD vers le pack | PO |

## 6. Indicateurs de sante (2026-11-22, branche d'integration)

| Indicateur | Cible | Mesure | Etat |
|------------|-------|--------|------|
| Lint / typage (tests compris) / build API | 0 | 0 / 0 / OK | OK |
| Lint / build Web | 0 | 0 / OK | OK |
| flutter analyze | 0 | 0 | OK |
| Tests API unitaires | 100 % | **490/490** (33 suites) | OK |
| Tests API e2e | 100 % | **195/195** (10 suites, 9bf0e9c) | OK |
| Tests Web | 100 % | **269/269** | OK |
| Tests Mobile (Linux, goldens stricts) | 100 % | **293/293** | OK |
| Tests instables | 0 | 0 (A1 reel et B1 pool rendus deterministes) | OK |
| Couverture API (lignes) | >= 80 % | e2e seuls **88,2 %** ; unitaires seuls 37,9 % | OK |
| Couverture moteurs | 100 % branches | TS 100 % ; Dart lignes seulement (Q-QA-04) | OK / a trancher |
| Couverture Web / Mobile | >= 80 % | 48 % / 16 % (mesures du 10/11, non remesurees) | **KO** |
| Parite TS/Dart | 100 % | OK, 5 fichiers de vecteurs (cible dossier : 5 000 cas) | OK / volume |
| Temps de CI | < 15 min | Non mesurable (rien de pousse) | ? |
| CVE critiques / elevees | 0 | 0 / 0 corrigeables (int/securite) | OK |
| Anomalies BLOQUANT / MAJEUR ouvertes | 0 | 0 / 0 | OK |
| Dette acceptee | — | Multi-instance (recalcul, verrous) : ADR-007, Q-PAR-RECOMP-02 | suivie |

## Actions recommandees

1. **PO : autoriser la fusion de `int/phase1-vague3` sur `main` et le premier push** (CI, temps de CI mesure).
2. **PO : trancher D-07, D-03, D-10** — seules decisions qui bloquent le pilote.
3. Couverture Web (48 → 80 %) et Mobile (16 → 80 %) ; observabilite et sauvegardes (P0.2) ; synchro 2G < 10 s (P0.1).
4. Avant le deploiement de recette : lire docs/DEPLOIEMENT.md §5 (etat des packs, migrations 007 et 010).
5. Puis Phase 2 : P2.1 (gouvernance des packs, studio) et P2.2 (quatre filieres, Q-PAR-SPEC-01).
