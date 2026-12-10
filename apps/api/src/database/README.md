# Base de donnees (`apps/api/src/database`)

Entites TypeORM (`entities/`), migrations reversibles (`migrations/`, numero au-dessus de la derniere, jamais 008/009/012), role applicatif
(`app-role.ts`), purge des comptes decouverte (`purge/`).

## Parcours d'elevage (migration 1761500000034, DI-PARC-01, ADR-023)
11 tables : `parcours`, `parcours_versions`, `parcours_transitions`, `parcours_reviews`, `expert_attestations`, `parcours_impact_snapshots`,
`parcours_execution_stats` (serveur) ; `parcours_enrollments`, `parcours_adjustments`, `parcours_task_logs`, `farm_baselines` (synchronisees).

Garanties en base (valables aussi pour le role applicatif) :
- **Versions** (SEC-PARC-13) : hors brouillon, contenu, identite, auteurs immuables ; empreinte, signature, attestation, enveloppe signee et
  `base_stamp` ecrits une fois ; machine d'etats fixe ; seul le brouillon se supprime (logiquement : `deleted_at`). L'expert peut effacer des
  marques `a_valider` en passant `en_revision` -> `valide` (l'ensemble des marques ne peut que diminuer).
- **Journaux en ajout seul** (SEC-PARC-29) : `parcours_adjustments`, `parcours_transitions`, `parcours_reviews` ; dates serveur forcees
  (`received_at`, `at`). `parcours_task_logs` : entrees jamais remplacees ni supprimees, ligne jamais supprimee.
- **Effacement (EF-CON-04)** : seulement pour une ferme en etat TERMINAL (ferme supprimee ET compte du proprietaire clos), par les fonctions
  `rf_erase_parcours_farm` (efface les textes libres, appelee par `executeDeletion`) et `rf_purge_parcours_farm` (supprime les journaux).
- **k >= 5** : CHECK sur `parcours_impact_snapshots` et `parcours_execution_stats`.

### Runbook : retour arriere et nouvelle montee
- `down` DEPLACE les 11 tables dans le schema `rf_backup_parcours` (rien n'est supprime) et retire leurs cles etrangeres vers `farms` et
  `organisations` ; il REFUSE de s'executer si ce schema existe deja (comparer, garder la bonne copie, `DROP SCHEMA rf_backup_parcours CASCADE`).
- `up` suivant reprend les tables. Les cles vers `farms` / `organisations` sont remises `NOT VALID` puis validees si aucune ligne orpheline ;
  sinon elles restent `NOT VALID` (appliquees aux nouvelles lignes). Apres nettoyage des orphelines :
  `ALTER TABLE <table> VALIDATE CONSTRAINT <table>_<colonne>_fk;` (noms dans `OUTSIDE_FKS` de la migration).
- Bases de test : PostgreSQL 5452 et Redis 6409 seulement ; une base dediee par agent (la base partagee provoque des deadlocks).
