# RecallFarm — Tableau d'avancement

Derniere mise a jour : 2026-12-02 (precedente : 2026-12-01). Mesures sur la branche d'integration
`int/phase1-vague9` (tests sur 0c723dd ; + correctif CVE, vagues 7 a 9), **pas encore fusionnee sur `main` ni poussee** (accord du PO attendu).

> Vague 9 (2026-12-02) : longueur des expressions bornee a 1 000 unites dans les trois moteurs (Q-PAR-WF-03) ;
> resolution Dart alignee sur TS (Q-PAR-WF-04) et cas (f) des politiques pointees (Q-PAR-WF-05) ; reglages de ferme
> « fermes par defaut » (ADR-015, packs pays.CM 1.3.0, global.core 1.1.0, filiere.volaille 1.2.0, filiere.canin 1.2.0,
> refus journalises, script `params:audit-farm-settings`) ; elements ajoutes par une ferme soumis aux politiques de
> champ (Q-PAR-WF-08) ; regle 8 des rappels (bornes de `offset_days`/`every_days`, dates invalides ignorees) ;
> recalcul des rappels reprenable (migration 019, file `reminder_recompute_pending`, alerte
> `ReminderRecomputePendingStuck`, 33 regles) ; expressions de capteurs verifiees a chaque ecriture ; cles
> `__proto__`/`constructor`/`prototype` refusees partout (422). Revues : aucun BLOQUANT ni MAJEUR ouvert.

> Vague 8 (2026-12-01) : certificat de vaccination PDF hors ligne (EF-VAC-06, ADR-014), moteur de workflows TS et Dart
> (EF-PAR-08, ENGINES §7, vecteurs `workflows.json`) avec controle de contournement des gardes au studio, historique de
> portee en ajout seul (m-7 ferme, migration 018), image PostgreSQL 16 + PostGIS 3.5.3 sur Debian 12 avec verrous de
> collation et procedure de migration de volume (ADR-012). Chaque branche : revue, contre-revues, aucun BLOQUANT ni MAJEUR.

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

Aucun agent actif.

Suites inscrites dans `docs/plan/requests.md` :
- Q-PAR-WF-05 (a)(b-org)(c)(d)(g)(h) **avant le premier pack d'organisation** ; Q-PAR-WF-06 point 4 (studio) **avant
  le pilote** ; relecture Dart par mobile-socle ; abonnes TypeORM dans `data-source.ts` (architecte).
- P2.1 suite : ecrans S01-S07, consommateurs du moteur de workflows (pension, campagnes) ; N5 (`set_field` sur l'etat).
- Selecteurs de date au jour metier : attendent Q-PAR-SPEC-04.

## 3. Lots bloques

| Lot | Raison | Decision attendue |
|-----|--------|-------------------|
| P1.1 SMS et USSD reels | Code pret (connecteurs parametrables). Manque l'agregateur, 3 operateurs, 100 SMS > 95 % | **D-07**, **D-03** |
| P1.2 Mobile money reel | Code pret et durci. Manque la sandbox reelle | **D-07**, Q-INT-01 |
| P1.6 Recette pilote | Exige P1.1 + P1.2 reels et des telephones | D-07, D-03, **D-10** |

## 4. Exigences par version (dossier 01 : 105 EF)

| Version | Total | Livrees | Partielles | Absentes |
|---------|-------|---------|------------|----------|
| MVP | 39 | **30** (tracees a un test) | **8** | **1** |
| V1 | 47 | 0 | ~20 | ~27 |
| V2 | 17 | 0 | ~3 | ~14 |
| V3 | 2 | 0 | 0 | 2 |

MVP ouvert : EF-NOT-05 (USSD reel), EF-ABO-01 (mobile money reel), EF-CTN-01 (audio),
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
| **Q-CERT-01** | Certificat : initiales du proprietaire ; `performed_by` en texte libre | pilote |
| **Q-RET-02** | Conservation de l'historique de portee (provisoire : 35 j apres cloture, 5 ans apres suppression de ferme) | pilote |
| **Q-PAR-WF-01** | Workflows au niveau filiere (recommande par l'architecte, dossier 12 §3 a amender) | P2.1 suite |
| **ADR-015** | Confirmer « ferme fermee par defaut » : une ferme ne peut plus ajouter d'etapes de protocole ; `recurring.route` verrouille | pilote |
| **Q-SEC-03** | Accepter le risque `react-router` 6 jusqu'au 2027-01-15 ou planifier la migration en v7 | — |
| **Q-PAR-WF-10** | Suite des politiques de reglages de ferme (voir questions.md) | pilote |
| Q-PAR-SPEC-02, 04 a 07, Q-EXPR-02, Q-SYNC-04, Q-SYNC-05 | Libelles et maladies des packs, fuseau du telephone, lectures de dates hors moteur, tolerance J+1 | architecte |

## 6. Indicateurs de sante (2026-12-02, `int/phase1-vague9` 0c723dd)

| Indicateur | Cible | Mesure | Etat |
|------------|-------|--------|------|
| Lint / typage / build API | 0 | 0 / 0 / OK | OK |
| Lint / typage / build Web | 0 | 0 / 0 / OK | OK |
| flutter analyze | 0 | 0 | OK |
| Tests API unitaires | 100 % | **1016/1016** (64 suites ; 2 sautes : bancs facultatifs) | OK |
| Tests API e2e | 100 % | **469/469** (28 suites, deux roles `rf_owner`/`rf_app`, base neuve, 0 saute, 38 min) | OK |
| Tests Web | 100 % | **495/495** (27 fichiers) | OK |
| Tests Mobile (Linux, goldens stricts) | 100 % | **1011/1011** (+3 bancs ignores ; `consent_store_test` lit `apps/api/openapi.json`, vert quand il est present) | OK |
| Tests instables | 0 | 0 connu (params-upgrade m-5 rendu deterministe) | OK |
| Couverture Web (lignes / branches) | >= 80 % | **92,8 % / 82,9 %** (seuils 91 / 80) | OK |
| Couverture Mobile (lignes) | >= 80 % | **94,1 %** (mesure du 29/11, avant R-SPEC-8/9) | OK |
| Couverture API (lignes) | >= 80 % | e2e 88,2 % (mesure du 22/11) | a remesurer |
| Couverture moteurs | 100 % branches | TS 100 % ; Dart lignes (Q-QA-04) | OK / a trancher |
| Parite TS/Dart | 100 % | OK, 7 fichiers de vecteurs lus des deux cotes ; OpenAPI regenere identique (108 chemins) ; promtool 33 regles OK | OK |
| Temps de CI | < 15 min | Non mesurable (rien de pousse) | ? |
| CVE critiques / elevees | 0 | API 0 / 0 (`cross-spawn` 7.1.2 par override ; 13 moderees `uuid`) ; Web 0 / 1 (`react-router` 6.30.6, aucun correctif en 6.x : risque accepte, faible, docs/security/cve-npm-2026-12-02.md, revue au 2027-01-15, **Q-SEC-03**) | OK sous reserve Q-SEC-03 |
| Anomalies BLOQUANT / MAJEUR ouvertes | 0 | 0 / 0 (revues vague 9) ; mineur suivi : m-4 verrou OTP d'un tiers | OK |
| Dette suivie | — | Multi-instance (ADR-007) ; budget synchro non prouve sur Linux au calme ; poids APK apres `pdf`/`share_plus` non mesure (Q-CERT-02) ; workflow CI modifie jamais execute ; script d'audit des reglages jamais lance sur une base reelle | suivie |

## Actions recommandees

1. **PO : autoriser la fusion de `int/phase1-vague9` sur `main` et le premier push** (CI, temps de CI mesure).
2. **PO : trancher D-07, D-03, D-10**, puis Q-SEC-02, Q-RET-01/02, Q-CERT-01, ADR-015, Q-PAR-WF-10 et Q-SEC-03 (react-router 6 accepte ou migration v7).
3. Avant tout deploiement : lire docs/DEPLOIEMENT.md (service `migrate`, roles §6.6, **migration du volume vers
   Debian 12 §6.5, chemin A recommande**, cron de purge `purge-scope-history`, `PUBLIC_VERIFY_URL` en https, TZ ;
   **§5 : lancer `params:audit-farm-settings` et le controle SQL des expressions > 1 000 unites avant de servir les
   nouveaux packs**, migration 019).
4. Ensuite : Q-PAR-WF-05 restants, studio (WF-06 point 4), ecrans S01-S07, poids de l'APK (Q-CERT-02).
