# ADR-023 — Parcours d'elevage : objet parametrable, moteur commun, gouvernance et mesure de l'apport

Statut : PROPOSE par l'architecte (2026-12-10, D-17). Contrats : `packages/params/schemas/parcours.schema.json`,
`packages/params/ENGINES.md` §9, `packages/params/vectors/parcours.json`, `docs/contracts/parcours.openapi.json` 0.1.0,
tests `tests/contract/parcours/`. Lot : `docs/plan/lots/P2-parcours.md`. Questions : Q-PARC-01 a Q-PARC-14.

## Contexte
D-17 demande des parcours d'elevage (itineraire technique complet d'une production) pilotes par parametrage, choisis
par la ferme a l'ouverture d'un lot, ajustables dans des bornes, gouvernes (brouillon -> en_revision -> valide ->
publie -> archive, validation par un expert), derivables par une Structure, et une mesure de l'apport (avant/maintenant,
reel/objectif, agregats k >= 5). Le code ne connait ni espece ni pays (CLAUDE.md). Volumetrie (dossier 15 et cible
architecte) : 50 000 utilisateurs, ~14 300 fermes actives/jour, ~100 000 lots/an, 1 M de rappels/an, p95 < 300 ms.

## Options
1. **Objet `parcours` dans les packs filiere/org existants.** Une version de pack porte tous les parcours d'une filiere :
   pas de statut par parcours, une revue de pack bloque ou entraine tous les parcours, une Structure ne peut pas editer
   une filiere, et chaque ferme telecharge tous les parcours de ses filieres (2G). Rejetee.
2. **Lignes de `param_packs` d'une « famille » parcours.** Reutilise tables et studio, mais chaque requete existante sur
   `param_packs` (piles, manifeste, `selectPacks` qui prend **tous** les packs `global`) devrait filtrer la famille :
   un oubli injecte un parcours dans la resolution de toutes les fermes. Statuts differents de D-17. Rejetee (risque).
3. **Tables dediees + services et moteurs partages (retenue).** `parcours`, `parcours_versions`, `parcours_reviews`,
   `parcours_transitions` ; on reutilise la signature Ed25519 et l'empreinte canonique des packs, la regle des quatre
   yeux (`editors()`), la resolution generique §1 (surcharge org), le langage d'expressions, le moteur de rappels (§2),
   les objets `kpi`, `disease`, `stock_item`, `form`, `species_profile` de la pile resolue de la ferme.

## Decision
1. **Document** : un parcours est un document JSON (`kind: "parcours"`, schema draft 2020-12), niveau `global` ou `org`,
   rattache a une speculation et a un type de sujet du code (`batch`, `dog`, `animal`, ENGINES §4). Listes a `code`
   (phases, taches, etapes sanitaires, alimentation, biosecurite, alertes, indicateurs, parametres, budget) pour que la
   resolution §1 s'applique telle quelle. Chaque element cite ses `sources` ; `a_valider` marque un contenu non valide.
2. **Moteur « parcours »** (ENGINES §9), fonctions pures TS (`apps/api/src/params/engine/parcours.ts`) et Dart
   (`apps/mobile/lib/core/params/parcours_engine.dart`), memes vecteurs : erreurs de structure, phase du jour, occurrences
   de taches, protocole sanitaire, ajustements bornes, budget en unite mineure, cibles et ecarts, alertes de seuil,
   surcharge org. **Il ne duplique rien** : les etapes sanitaires deviennent un objet `vaccination_protocol` passe au
   moteur de rappels (§2, inchange) ; les valeurs d'indicateurs viennent des objets `kpi` (moteur de calculs) ; les
   formulaires (situation de depart) passent par le moteur de formulaires ; la surcharge org par `resolvePacks` (§1).
   Les protocoles nationaux restent appliques par espece/type de production comme aujourd'hui : un parcours n'ajoute
   que ses etapes propres (le studio avertit d'un doublon de maladie). Workflows (§7) : non utilises pour le statut des
   parcours (machine fixe du produit, D-17 P-4), disponibles pour les entites metier.
3. **Statuts et droits** (machine fixe, vecteurs du contrat) : `brouillon` -(soumettre, auteur)-> `en_revision`
   -(valider, **expert** qui n'a rien edite ; aucune marque `a_valider` ; zero erreur)-> `valide` -(publier, publieur)->
   `publie` -(archiver)-> `archive` ; `refuser`/`renvoyer` -> `brouillon`. Contenu immuable des `en_revision`. Publier
   archive la version publiee precedente du meme parcours. Une version archivee reste servie aux lots qui la suivent.
   Roles : global = `param_author` (ecrit), `expert_elevage` ou `referent_sanitaire` (valide), `param_publisher`
   (publie, jamais un editeur de la version) ; org = adhesion `admin` de l'organisation (ecrit, publie apres validation
   par une autre personne), adhesion `veterinaire` de l'organisation ou `expert_elevage` (valide). Portee : une
   Structure ne lit et n'ecrit que ses parcours et lit les parcours globaux publies ; jamais l'inverse en ecriture.
4. **Versions** : semver, strictement superieure a toutes les versions du parcours ; un brouillon part de la version
   publiee (sinon de la plus haute archivee). Identifiant d'usage : `global:<code>@<v>[+org:<code>@<v>]`, enregistre
   sur le lot (RG-PAR-03).
5. **Derivation par une Structure** : `surcharge` (meme code, document partiel, `base.version_range` sur la version
   globale ; resolue par §1 au niveau org, sous les politiques `override` du parcours global ; une base incompatible
   n'est plus servie et le parcours global reprend la main) ou `copie` (nouveau code, document complet, revalidation
   complete). Le studio exige des politiques explicites sur `phases`, `health_steps`, `biosecurity`, `params` d'un
   parcours global (le niveau org est `libre` par defaut, ENGINES §1).
6. **Ajustements de la ferme** : seuls les `params` `adjustable: true`, dans `[min, max]`, `values` ou les bornes de la
   devise de la ferme ; tout le reste est fige. Chaque ajustement est une ligne synchronisee, append-only
   (`parcours_adjustments`) ; la valeur courante est derivee (RG-MDD-02). Refus : `inconnu`, `non_ajustable`, `type`,
   `hors_bornes`, `devise`.
7. **Lots en cours a la publication d'une version** : le lot reste sur sa version (jamais de reinterpretation, RG-PAR-03).
   Le document declare `upgrade` : `nouveaux_lots` (defaut) ; `proposee` (la ferme peut basculer ; ajustements repris
   s'ils restent dans les nouvelles bornes, sinon valeur par defaut et refus journalise) ; `imposee_sanitaire` (bascule
   automatique a la synchronisation suivante, reservee a une version qui change `health_steps` ou `biosecurity`,
   validee par un expert ; actes deja faits conserves ; message a l'eleveur). Justification : la securite sanitaire
   prime, le reste ne doit pas changer les objectifs en cours de lot.
8. **Entites des nouvelles filieres** (aucun type nouveau dans le code) : porcins, petits ruminants, lapins = `batch`
   (bandes, troupeau) + `animal` (reproducteurs suivis) ; bovins = `animal` + `batch` (embouche) ; pisciculture =
   `batch` (cycle : `start_date` = empoissonnement, `initial_count` = alevins), bassin = `batches.housing` + attributs
   (surface, volume) jusqu'a `housing_units` (P2.3) ; espece `poisson` (un `species_profile` dans `global.core`,
   espece cultivee dans `strain`). Chaque pack filiere declare `speculations` et `entities` (ENGINES §4).
9. **Volumetrie** : aucune tache recurrente materialisee. Les occurrences sont calculees ; seules les marques de
   l'eleveur sont stockees, **une ligne par lot et par jour** (`parcours_day_marks.marks` = `{code_tache: fait|annule}`,
   fusion par cle a la synchro) : <= 1 ligne/lot/jour (~5 M/an au pire, ~0,3 Ko) au lieu de ~26 M lignes `tasks`.
   Etapes sanitaires = rappels existants (+~0,5 M/an, a surveiller face au budget de 1 M). Catalogue : la ferme ne
   telecharge que les parcours publies de ses speculations et les versions epinglees par ses lots ouverts ; document
   <= 64 Ko (~10 Ko compresse).
10. **Mesure de l'apport** : situation de depart = formulaire `applies_to: "farm_baseline"` du pack filiere (moteur de
   formulaires), ligne synchronisee `farm_baselines` par ferme et speculation. Reel/objectif par lot (cibles et courbes
   du parcours) ; avant/maintenant = situation de depart vs moyenne des cycles clos sur 12 mois (Q-PARC-03).
   Agregats Structure : instantanes nocturnes serveur (`parcours_impact_snapshots`), fermes ayant consenti
   (`partage_organisation`), cellule masquee si moins de 5 fermes distinctes (RG-SUR-02) ; lecture p95 < 300 ms.

## Consequences
- 9 tables (migration reversible, index sur chaque cle de filtre) : 4 synchronisees avec les champs de synchro
  (`parcours_enrollments`, `parcours_adjustments`, `parcours_day_marks`, `farm_baselines`), ordre de synchro `farms` ->
  sujets -> `parcours_enrollments` -> `parcours_adjustments`, `parcours_day_marks` ; `farm_baselines` apres `farms` ;
  5 serveur seulement (`parcours`, `parcours_versions`, `parcours_reviews`, `parcours_transitions`,
  `parcours_impact_snapshots`) ; les documents publies descendent par le manifeste `params` (signes).
- Nouveau role de plateforme `expert_elevage` ; ecrans console et mobile a maquetter (aucune maquette existante).
- Les statuts du studio de packs (`en_revue`, `teste`, `retire`) ne changent pas (Q-PARC-06).
- Les parcours des 5 filieres restent des brouillons `a_valider` jusqu'a validation par des experts nommes (Q-PARC-11).
