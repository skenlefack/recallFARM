# ADR-023 — Parcours d'elevage : objet parametrable, moteur commun, taches generees, gouvernance, apport

Statut : PROPOSE par l'architecte (2026-12-10, D-17 P-1 a P-12) ; revise apres la revue independante des contrats (v2 : B1 a B5, points 1 a 16). Contrats : `packages/params/schemas/parcours.schema.json`,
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
3. **Statuts et droits** (statuts propres aux parcours, tables dediees : aucune correspondance avec `en_revue`,
   `teste`, `retire` des packs, Q-PARC-SEC-01) : `brouillon` -(soumettre)-> `en_revision` -(valider)-> `valide`
   -(publier)-> `publie` -(archiver)-> `archive` -(retour_arriere)-> `publie` ; `refuser` et `renvoyer` -> `brouillon` ;
   `suspendre` / `lever_suspension` (urgence sanitaire, drapeau du manifeste). Le serveur seul change un statut ; contenu,
   empreinte, signature et attestation immuables hors brouillon, **garantis par un trigger en base** (SEC-PARC-13).
   **Valider** exige une **attestation d'expert** active (table `expert_attestations` : qualite veterinaire ou
   zootechnicien, pays, reference du justificatif verifiee par un `platform_admin` autre que le beneficiaire, 2 ans,
   portee plateforme ou une Structure ; D-17 P-12), un validateur hors des editeurs et de l'importeur, l'empreinte du
   contenu valide (`content_hash`), et efface lui-meme les marques `a_valider` qu'il reconnait (un auteur ne peut pas
   les retirer, SEC-PARC-23). `platform_admin` n'herite jamais du role expert (corrige C-01 aussi pour
   `referent_sanitaire`). Aucune publication sans validation experte, a aucun niveau (SEC-PARC-12). Matrice role x
   portee complete : `x-role-matrix` du contrat (SEC-PARC-01) ; une ressource d'une autre Structure repond **404**,
   comme une ressource inexistante (Q-PARC-SEC-12 ; alignement du studio des packs dans le meme lot). Chaque action
   ecrit `audit_log` (acteur, roles et attestation a l'instant, empreintes avant/apres, diff RFC 6902 borne a 64 Kio).
   Enveloppe signee servie aux fermes : `code`, `version`, `level`, `scope_ref`, `derived_from`, attestation (nom et
   qualite du validateur avec son accord, jamais le numero) ; le mobile verifie chaque champ (SEC-PARC-18).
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
   demarrage (tant qu aucune tache n est realisee, -30/+90 jours au plus, D-17 P-12 et P-14 ; le deplacement ne touche que les occurrences encore ouvertes) ou un parametre (`day_param`)
   deplace les echeances sans changer les cles. Statuts fermes : `a_venir`, `en_cours`,
   `realisee_dans_les_delais`, `realisee_hors_delais`, `non_realisee`, `annulee`, `sans_objet`, et `reportee`
   (optionnel, active par la politique de suivi). Une realisation garde la fenetre **capturee au moment de la saisie**
   (`window_snapshot`) : un recalcul ne requalifie jamais une tache deja faite. Lot clos : une occurrence non faite dont
   la fenetre n'etait pas close a la cloture devient `sans_objet` (motif `lot_cloture`). « Hors delais » devient
   « non realisee » au-dela de `late_limit_days` (ex. vaccin trop tardif, Q-PR-13, Q-BV-11). Taches critiques (marquees
   par le parcours, plus toute tache d'un protocole `mandatory` du pays, D-17 P-12) : ni annulation, ni rappel coupe,
   report seulement dans la fenetre (SEC-PARC-38).
7. **Realisations** : une ligne synchronisee **par lot et par jour d'action** (`parcours_task_logs`, `entries` =
   `{id d'entree: entree}`). Entrees immuables (UUID client, POST idempotent sur l'id), **jamais remplacees** : la fusion
   est une union, et le moteur retient par cle l'entree **valide** au plus grand `at` (B4 : une saisie invalide ne
   masque jamais une realisation). Identifiant de ligne **deterministe** UUID v5 (`<enrollment_id>/<log_date>`) : deux
   telephones hors ligne le meme jour ecrivent la meme ligne, sans violation d'unicite ; `log_date` = `done_date` d'une
   realisation, sinon date metier de `at` (contrat `x-task-log`). Chaque entree porte qui, `at` (UTC),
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
   nombre maximal de taches personnelles, quotas (D-17 P-12 : 2 messages externes par ferme et par jour, 3 relances
   par tache, heures calmes 20 h - 7 h, payes par la Structure qui les configure ; taches personnelles : application
   seulement). Un niveau org ne retire ni n'espace un rappel de tache critique (SEC-PARC-37). Libelles FR/EN par `i18n`.
10. **Ajustements de la ferme** (P-3, P-11.3) : journal synchronise append-only `parcours_adjustments` (types `param`,
   `start_date`, `task_window`, `task_add`, `task_remove`, `reminder_off`, `reminder_on`, `milestone`, `revert`), rejoue
   dans l'ordre par le moteur (TS et Dart) ; refus fermes (ENGINES §9.4) ; reversible : un `revert` applique l'inverse de
   sa cible a sa position, avec son horodatage et les memes refus (une date figee ne se rouvre pas, une fenetre close ne
   se rouvre pas : revue v2 B2, B3) ; reporter ou annuler une occurrence se fait par une realisation (`reporte`, `annule`, motif
   obligatoire). Tout element issu d'un ajustement porte `ajuste: true` (rapport, ecart au parcours de reference).
11. **Lots en cours a la publication** : le lot garde sa version (RG-PAR-03). `upgrade` du document : `nouveaux_lots`
   (defaut) ; `proposee` (la ferme bascule si elle veut ; journal rejoue sur la nouvelle version, refus journalises) ;
   `imposee_sanitaire` (bascule a la synchronisation suivante, seulement si `health_steps` ou `biosecurity` change et
   apres validation par un expert ; realisations conservees par cle ; message a l'eleveur).
12. **Entites des nouvelles filieres** (aucun type nouveau) : porcins, petits ruminants, lapins = `batch` + `animal`
   (reproducteurs) ; bovins = `animal` + `batch` (embouche) ; pisciculture = `batch` (cycle : `start_date` =
   empoissonnement, `initial_count` = alevins), bassin = `batches.housing` + attributs jusqu'a `housing_units` (P2.3) ;
   espece `poisson` dans `global.core`, espece cultivee dans `strain`. Le type de sujet est porte par le parcours, pas
   par l'espece (`subject.type`) : l'embouche bovine se suit en lot meme si `bovin` est `individuel` (Q-BV-12).
   Cas des contenus filieres, tous generiques : preparation avant le jour 0 (`lead_days`, bassin a J-21) ; ancre
   `cible` (jour 0 deduit de la date de vente visee, embouche de fete) ; jalons dates au fil des evenements qui recalent
   la suite (chaleurs, saillie, mise bas, debut des pluies : `milestones`) ; plusieurs inscriptions actives par sujet
   (cycles de lapine qui se chevauchent, calendrier saisonnier du troupeau + cycle par individu, conduite en bandes) ;
   parcours enfants proposes a la naissance (`child_parcours`, portee, veaux) ; sujet sans date de naissance : entree
   avec `start_day` estime ; indicateurs provisoires jusqu'a la cloture (biomasse estimee, survie et IC piscicoles) ;
   ration en % de biomasse ; delai d'attente en degres-jours (`degreeDaysEnd`) et delai = max(notice, plancher)
   (`withdrawalUntil`) ; seuils d'alerte par age (`threshold_curve`) ; alerte qui propose de bloquer ventes et
   mouvements (`blocks`, PPA suspectee : applique par le serveur apres confirmation, maladie et pays lus du pack).
   Scission, fusion, recoltes partielles, adoptions : mouvements et portees de P2.3 ; un lot issu d'une scission recoit
   une inscription enfant (`parent_enrollment_id`) de la meme version. Polyculture : un lot par espece dans le meme
   bassin. Le caractere « a declaration » d'une maladie depend du pays : la politique de `notifiable` dans
   `global.core` passe de `verrouillee` a `bornee` `values: [true]` (un pays peut la rendre declarable, jamais l'inverse).
13. **Rapport et apport** : `executionReport` (moteur) compte par statut, phase, categorie, taux dans les delais en
   points de base, retard moyen en dixiemes de jour, critiques non realisees, retards graves, part ajustee par la ferme.
   Situation de depart = formulaire `applies_to: "farm_baseline"` du pack filiere (`farm_baselines`). Agregats Structure
   = instantanes nocturnes serveur (`parcours_impact_snapshots`), fermes ayant consenti (`partage_organisation`), cellule
   masquee sous 5 fermes distinctes (RG-SUR-02), relies aux resultats (mortalite, GMQ, marge) par classe d'observance.

## Consequences
- 11 tables nouvelles (migration reversible, index sur chaque cle de filtre) : 4 synchronisees avec les champs de synchro
  (`parcours_enrollments`, `parcours_adjustments`, `parcours_task_logs` a identifiant deterministe UUID v5, `farm_baselines`),
  plus `reminders` existante (`source_type = parcours_task`) ; ordre de synchro `farms` -> sujets -> `parcours_enrollments` -> `parcours_adjustments` ->
  `parcours_task_logs` ; `farm_baselines` apres `farms`. 7 serveur seulement (`parcours`, `parcours_versions`,
  `parcours_reviews`, `parcours_transitions`, `expert_attestations`, `parcours_impact_snapshots`, `parcours_execution_stats`). Documents
  publies servis par le manifeste `params` (signes) : la ferme ne recoit que les parcours de ses speculations et les
  versions epinglees par ses lots ouverts (document <= 256 Kio canoniques, SEC-PARC-20 ; ~10 Ko compresse pour un parcours
  courant).
- Role d'expert = attestation active (`expert_attestations`), jamais une chaine de `platform_roles` ni `referent_sanitaire`
  (role des packs) ; la console l'appelle « expert » (contrat `x-role-matrix.actor_definitions`) ; nouvel objet de pack `task_tracking_policy` ; ecrans console et
  mobile a maquetter (aucune maquette n'existe).
- Les statuts du studio de packs (`en_revue`, `teste`, `retire`) ne changent pas (Q-PARC-06).
- Les parcours des 5 filieres restent des brouillons `a_valider` jusqu'a validation par des experts nommes.
