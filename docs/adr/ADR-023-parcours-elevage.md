# ADR-023 — Parcours d'elevage : objet parametrable, moteur commun, taches generees, gouvernance, apport

Statut : PROPOSE par l'architecte (2026-12-10, D-17 P-1 a P-11). Contrats : `packages/params/schemas/parcours.schema.json`,
`docs/contracts/schemas/pack-objet-suivi-taches.schema.json`, `packages/params/ENGINES.md` §9,
`packages/params/vectors/parcours.json`, `docs/contracts/parcours.openapi.json`, tests `tests/contract/parcours/`.
Lot : `docs/plan/lots/P2-parcours.md`. Questions : Q-PARC-01 et suivantes (`docs/plan/questions.md`).

## Contexte
D-17 : parcours d'elevage (itineraire technique complet) pilotes par parametrage, choisis a l'ouverture d'un lot,
ajustables dans des bornes, gouvernes (brouillon -> en_revision -> valide -> publie -> archive, validation par un
expert), derivables par une Structure ; taches generees automatiquement avec fenetre et statuts d'execution, rapport
d'execution (P-10) ; tout editable, ajustable, journalise, reversible (P-11) ; mesure de l'apport k >= 5 (P-8). Le code ne
connait ni espece ni pays. Volumetrie : 50 000 utilisateurs, ~14 300 fermes actives/jour, ~100 000 lots/an, 1 M de
rappels/an, p95 < 300 ms ; Android d'entree de gamme en 2G, hors ligne d'abord.

## Options
1. **Objet `parcours` dans les packs filiere/org.** Pas de statut par parcours, une revue de pack entraine tous les
   parcours, une Structure n'edite pas une filiere, chaque ferme telecharge tous les parcours. Rejetee.
2. **Lignes de `param_packs` d'une famille « parcours ».** Chaque requete existante (`selectPacks` prend **tous** les packs
   `global`) devrait filtrer la famille : un oubli injecte un parcours dans la resolution de toutes les fermes. Rejetee.
3. **Tables dediees + services et moteurs partages (retenue).** Reutilise : signature Ed25519 et empreinte canonique des
   packs, quatre yeux (`editors()`), resolution generique §1, langage d'expressions, moteur de rappels §2 et plan
   d'envoi (regle 6), objets `kpi`, `disease`, `stock_item`, `form`, `species_profile`, `reminder_plan` de la pile.

## Decision
1. **Document** `kind: "parcours"` (niveaux `global`, `org`), rattache a une speculation et a un type de sujet du code
   (`batch`, `dog`, `animal`). Listes a `code` (phases, taches, etapes sanitaires, alimentation, biosecurite, indicateurs,
   alertes, parametres, lignes de budget) pour que la resolution §1 s'applique telle quelle ; `sources` par element et
   par valeur (`field_sources`) ; marque `a_valider`. Tout element est editable au studio sans code (P-11.1) :
   ajout, suppression, reordonnancement (ordre des listes = ordre d'affichage et de generation), duplication d'un
   parcours (nouveau code) ou d'une phase (copie avec ses taches), diff entre versions.
2. **Moteur « parcours »** (ENGINES §9), fonctions pures TS (`apps/api/src/params/engine/parcours.ts`) et Dart
   (`apps/mobile/lib/core/params/parcours_engine.dart`), memes vecteurs. Il ne duplique rien : les etapes sanitaires
   deviennent un `vaccination_protocol` passe au moteur de rappels §2 (inchange) ; les valeurs d'indicateurs viennent
   des objets `kpi` ; la situation de depart passe par le moteur de formulaires ; la surcharge org par `resolvePacks`
   (§1) ; les canaux des rappels de taches par `notificationPlan` (§2 regle 6). Le moteur de workflows (§7) n'est pas
   utilise pour le statut des parcours (machine fixe du produit, D-17 P-4).
3. **Statuts et droits** : `brouillon` -(soumettre)-> `en_revision` -(valider : **expert** qui n'a rien edite, zero
   erreur, aucune marque `a_valider`)-> `valide` -(publier)-> `publie` -(archiver)-> `archive` ; `refuser` et `renvoyer`
   -> `brouillon`. Contenu immuable des `en_revision`. Publier archive la version publiee precedente ; une version
   archivee reste servie aux lots qui la suivent. Global : `param_author` ecrit, `expert_elevage` ou
   `referent_sanitaire` valide, `param_publisher` publie (jamais un editeur de la version). Org : adhesion `admin` ecrit
   et publie apres validation par une autre personne, adhesion `veterinaire` de l'organisation ou `expert_elevage`
   valide. Portee : une Structure ne lit et n'ecrit que ses parcours, lit les globaux publies, jamais l'inverse.
4. **Versions** : semver strictement croissante ; brouillon issu de la version publiee (sinon de la plus haute
   archivee) ; identifiant d'usage `global:<code>@<v>[+org:<code>@<v>]` enregistre sur le lot (RG-PAR-03).
5. **Derivation par une Structure** : `surcharge` (meme code, document partiel, `base.version_range`, resolu par §1 au
   niveau org sous les politiques du global ; base incompatible -> le global reprend la main) ou `copie` (nouveau
   code, document complet, revalidation complete). **Verrous pour ses membres** (`param_locks` de la surcharge,
   P-11.4) : appliques par le moteur apres §1, seulement s'ils **resserrent** (`adjustable` vrai -> faux, `min` qui
   monte, `max` qui baisse) ; un desserrement est rejete (`desserrement`). Le studio exige des politiques explicites sur
   `phases`, `tasks`, `health_steps`, `biosecurity`, `params` d'un parcours global (niveau org `libre` par defaut, §1).
6. **Taches generees** (P-10) : a l'ouverture d'un lot, le moteur produit toutes les occurrences (taches du parcours,
   etapes sanitaires, taches personnelles) avec une **cle stable** `<code>#<n>` (n = rang de l'occurrence), une echeance
   (date metier du pays : jour 0 + jour de l'occurrence) et une fenetre `[echeance - avant, echeance + apres]`. Rien
   n'est materialise : la generation est recalculee a chaque lecture (memes entrees, memes cles) ; changer la date de
   demarrage ou un parametre deplace les echeances sans changer les cles. Statuts fermes : `a_venir`, `en_cours`,
   `realisee_dans_les_delais`, `realisee_hors_delais`, `non_realisee`, `annulee`, `sans_objet`, et `reportee`
   (optionnel, active par la politique de suivi). Une realisation garde la fenetre **capturee au moment de la saisie**
   (`window_snapshot`) : un recalcul ne requalifie jamais une tache deja faite. Lot clos : une occurrence non faite dont
   la fenetre n'etait pas close a la cloture devient `sans_objet` (motif `lot_cloture`).
7. **Realisations** : une ligne synchronisee **par lot et par jour d'action** (`parcours_task_logs`, `entries` =
   `{cle: realisation}`, fusion par cle a la synchro, la plus recente `at` l'emporte), avec qui, `at` (UTC),
   `done_date` (date metier saisie sur l'appareil dans le fuseau du pays), observation, mesure (`value`, lien
   `daily_log` / `health_event` / `weighing` / `stock_movement`), preuve facultative (`proof_ref`). <= 1 ligne par lot et
   par jour (~5 M/an au pire) au lieu de ~26 M lignes `tasks` ; la table `tasks` reste pour les taches hors parcours.
8. **Rappels de taches** : seules les taches dont `reminder.enabled` est vrai et que la ferme n'a pas coupe ; moments
   (`ouverture`, `fermeture`, `escalade`) et delais donnes par la politique de suivi ; canaux par `notificationPlan` du
   `reminder_plan` du pays (`app` toujours, externe si permis) ; ecrits dans `reminders` (`source_type = parcours_task`)
   seulement pour les occurrences ouvertes ou a venir a 7 jours (fenetre glissante, jamais tout le lot). Les etapes
   sanitaires gardent les rappels du moteur §2 (aucun doublon).
9. **Politique de suivi** : objet de pack `task_tracking_policy` (niveaux global, pays, org ; ferme fermee) : statut
   `reportee` active ou non, seuil de retard grave, delais et canaux des rappels, escalade, politique de recalcul,
   nombre maximal de taches personnelles. Libelles FR/EN par `i18n`.
10. **Ajustements de la ferme** (P-3, P-11.3) : journal synchronise append-only `parcours_adjustments` (types `param`,
   `start_date`, `task_window`, `task_add`, `task_remove`, `reminder_off`, `revert`), rejoue dans l'ordre par le moteur
   (TS et Dart) ; refus fermes (`inconnu`, `non_ajustable`, `type`, `hors_bornes`, `devise`, `revert_invalide`, ...) ;
   reversible (`revert`) ; reporter ou annuler une occurrence se fait par une realisation (`reporte`, `annule`, motif
   obligatoire). Tout element issu d'un ajustement porte `ajuste: true` (rapport, ecart au parcours de reference).
11. **Lots en cours a la publication** : le lot garde sa version (RG-PAR-03). `upgrade` du document : `nouveaux_lots`
   (defaut) ; `proposee` (la ferme bascule si elle veut ; journal rejoue sur la nouvelle version, refus journalises) ;
   `imposee_sanitaire` (bascule a la synchronisation suivante, seulement si `health_steps` ou `biosecurity` change et
   apres validation par un expert ; realisations conservees par cle ; message a l'eleveur).
12. **Entites des nouvelles filieres** (aucun type nouveau) : porcins, petits ruminants, lapins = `batch` + `animal`
   (reproducteurs) ; bovins = `animal` + `batch` (embouche) ; pisciculture = `batch` (cycle : `start_date` =
   empoissonnement, `initial_count` = alevins), bassin = `batches.housing` + attributs jusqu'a `housing_units` (P2.3) ;
   espece `poisson` dans `global.core`, espece cultivee dans `strain`.
13. **Rapport et apport** : `executionReport` (moteur) compte par statut, phase, categorie, taux dans les delais en
   points de base, retard moyen en dixiemes de jour, critiques non realisees, retards graves, part ajustee par la ferme.
   Situation de depart = formulaire `applies_to: "farm_baseline"` du pack filiere (`farm_baselines`). Agregats Structure
   = instantanes nocturnes serveur (`parcours_impact_snapshots`), fermes ayant consenti (`partage_organisation`), cellule
   masquee sous 5 fermes distinctes (RG-SUR-02), relies aux resultats (mortalite, GMQ, marge) par classe d'observance.

## Consequences
- 10 tables (migration reversible, index sur chaque cle de filtre) : 5 synchronisees avec les champs de synchro
  (`parcours_enrollments`, `parcours_adjustments`, `parcours_task_logs`, `farm_baselines` ; `reminders` existante)
  dont 4 nouvelles ; ordre de synchro `farms` -> sujets -> `parcours_enrollments` -> `parcours_adjustments` ->
  `parcours_task_logs` ; `farm_baselines` apres `farms`. 6 serveur seulement (`parcours`, `parcours_versions`,
  `parcours_reviews`, `parcours_transitions`, `parcours_impact_snapshots`, `parcours_execution_stats`). Documents
  publies servis par le manifeste `params` (signes) : la ferme ne recoit que les parcours de ses speculations et les
  versions epinglees par ses lots ouverts (document <= 64 Ko, ~10 Ko compresse).
- Nouveau role de plateforme `expert_elevage` ; nouvel objet de pack `task_tracking_policy` ; ecrans console et
  mobile a maquetter (aucune maquette n'existe).
- Les statuts du studio de packs (`en_revue`, `teste`, `retire`) ne changent pas (Q-PARC-06).
- Les parcours des 5 filieres restent des brouillons `a_valider` jusqu'a validation par des experts nommes.
