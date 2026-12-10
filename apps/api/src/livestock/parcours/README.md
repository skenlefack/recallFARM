# Parcours d'elevage — cote ferme (BE-PARC-01)

Contrat : `docs/contracts/parcours.openapi.json` 0.2.x (operations FarmParcours, Enrollments, Adjustments, Tasks, Report,
Baselines, Impact_farm). Moteur : `src/params/engine/parcours.ts` (ENGINES.md §9), appele, jamais duplique.
Aucune espece, aucun pays dans ce code : tout vient des documents publies et des packs.

| Fichier | Role |
|---|---|
| `parcours-rules.ts` | Regles pures : catalogue (SEC-PARC-06), verrous juges a la reception (SEC-PARC-41), enveloppe signee (SEC-PARC-18), marge indicative (`price_basis`), libelles resolus (`x-labels`), entrees (union, egalite, requalification interdite), rapport et tendance, situation de depart (SEC-PARC-30) |
| `parcours.dto.ts` | DTO stricts (dates reelles, instants UTC, tache personnelle en texte brut <= 280) ; `dtoErrors` pour la synchro |
| `parcours-farm.service.ts` | Acces (404 hors portee, 403 `PARC-ROLE`), documents, inscriptions, journal d'ajustements juge a la reception (`received_at` stocke et rejoue), realisations `x-task-log`, rapports, apport ; ecritures de la synchro |
| `parcours-farm.controller.ts` | Routes `/v1/farms/{farmId}/parcours-*`, `/v1/farms/{farmId}/baselines`, `/v1/parcours-enrollments/{id}/*` |
| `src/testing/parcours-fixtures.ts` | Documents FICTIFS des tests (speculation `zeta`), hors du build (`src/testing` exclu) |

Regles a retenir
- Portee : ferme invisible (autrui, agent hors `farmer_scope`) -> 404 comme une ferme inexistante ; ferme visible sans le
  droit (veterinaire sur une ecriture ou une liste) -> 403 `PARC-ROLE`. Le veterinaire lit une inscription, ses taches et son rapport.
- Ajustements : rejoues dans l'ordre (`at`, `id`) avec la version SUIVIE par le lot et les verrous de la Structure EN VIGUEUR ;
  une entree refusee est gardee (`outcome: refuse`) et la route repond 422 `PARC-AJUSTEMENT` (`reason`, `current_value`).
- Realisations : POST idempotent sur l'id d'entree (409 `PARC-ENTREE-CONFLIT` si contenu different) ; `window_snapshot` toujours
  recalcule par le serveur ; `received_at` trace dans `audit_log` ; une tache realisee, annulee ou sans objet ne prend qu'un `retire`.
- Synchro (exception Q-PARC-11) : id de ligne = UUID v5 verifie (`PARC-ID-LIGNE`), union des entrees par id, entree refusee par
  le moteur non stockee (etat du serveur dans `server_fields`), journal en ajout seul (suppression refusee).
- Etat ajuste : jamais stocke ni pris d un client ; toujours recalcule par rejeu du journal, chaque entree avec SON `received_at`
  (instant d effet = max(at, received_at) ; antidatage > 7 jours refuse `antidate` ; date de demarrage figee des la 1re realisation).
- Ecritures serialisees par inscription : transaction + `pg_advisory_xact_lock(4, ...)` (ADR-013, espace demande) ; rejeux concurrents 201/200.
- Synchro : `farm_id` obligatoire (la garde de lecture seule le lit) ; pas de garde « revision perimee » pour ces 4 entites (union
  d entrees immuables) ; `last_device_id` suit la plus haute revision ; cle inconnue gardee en orpheline ; entree datee > reception
  + 10 min non stockee ; aucune ligne vide ; un audit par ligne ; 200 entrees au plus par ligne envoyee ; ligne entierement refusee = refus explicite
  `PARC-REALISATION` (`details.refused`) ; `conflit_journal` compare au rejeu AVANT la nouvelle entree (jamais aux issues stockees). Le veterinaire ne recoit ni la situation de depart ni le journal.
- Bascule de version (`/upgrade`, `imposeSanitaryUpgrade`) et `kpi_finals` : colonnes de la migration 034. Documents : seule
  l enveloppe signee STOCKEE a la publication (et sa signature) est servie, jamais recalculee ; une version sans enveloppe n est ni
  proposee ni servie ; une surcharge n est servie qu avec le global de son `base_stamp`. `received_at` = `now()` de la transaction
  (ecrit par la base). Jalons : evenements dates a leur date d effet (moteur J1), `at` obligatoire, refus `date_future` / `antidate` du moteur ; une occurrence close n est jamais deplacee. Journal trie par `canonicalJournal` avant chaque appel au moteur.
- Questions ouvertes : `docs/plan/questions.md` Q-PARC-BE01-01 a 10.

Tests : `parcours-rules.spec.ts` (unitaires), `test/parcours-farm.e2e-spec.ts` (chaque route : nominal, autorisation refusee,
validation ; synchro hors ligne puis rejeu ; deux telephones le meme jour). Base de test : PostgreSQL de la pile de test
(localhost:5452), jamais 5432.
