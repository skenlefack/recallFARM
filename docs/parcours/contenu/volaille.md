# Parcours VOLAILLE — contenu technique

> **STATUT : BROUILLON — À VALIDER PAR UN VÉTÉRINAIRE**
> Statut de parcours (D-17 P-4) : `brouillon`. Aucun protocole de ce document n'est validé. Aucun ne doit être
> publié avant la revue d'un vétérinaire ou d'un zootechnicien habilité (D-17 P-5).
> Rédaction : 2026-12-10, agent rédacteur zootechnique, branche `feat/P2-parcours-contenu-volaille-canin`.
> Les montants sont des **ordres de grandeur à vérifier localement**, en XAF entiers (ISO 4217, unité mineure 0).

Ce document décrit trois parcours, à convertir en objets de pack dès que le schéma « parcours » existera :

| Code proposé | Parcours | Durée | `production_type` existant |
|---|---|---|---|
| `volaille.chair_45j` | Poulet de chair en bande unique | 45 j (vente possible à partir de J35) | `chair` |
| `volaille.pondeuse_78s` | Poule pondeuse : démarrage, poulette, ponte, réforme | 546 j (78 semaines) | `ponte` |
| `volaille.local_ameliore_84j` | Poulet local amélioré (Sasso, Kuroiler, croisés « bicyclette ») en semi-intensif | 84 j (12 semaines) | **aucun** (à créer) |

Convention de jour : **J0 = jour de mise en place des poussins d'un jour** (`start_date` du lot, comme dans les
protocoles de `pays.CM.json`). J1 est le lendemain. Les semaines d'âge (S) se comptent à partir de l'éclosion : S1 = J0-J6.

---

## 0. Sources

Chaque valeur chiffrée porte une référence entre crochets. **[EST]** = estimation du rédacteur, à confirmer.

| Réf. | Source | Ce qui en est tiré |
|---|---|---|
| [CM-LOI] | Loi n° 2001/006 du 16 avril 2001 portant nomenclature et règlement zoosanitaire des maladies du bétail réputées légalement contagieuses et à déclaration obligatoire (JO Cameroun, avril 2001), art. 3 et art. 71-73. Copie consultée : https://old.fsvps.gov.ru/fsvps-docs/ru/importExport/cameroon/files/cameroon_law_2001_6.pdf | Liste des MRLC : « la peste et les pseudo-pestes chez les volailles », « la psittacose et l'ornithose », « la maladie de Gumboro », « la maladie de Marek » ; mesures : destruction des cadavres, œufs des malades non commercialisables, levée 1 mois après le dernier abattage et désinfection |
| [CM-ARR16] | Arrêté n° 0008/MINEPIA/OSV du 26 mai 2016 (volailles et produits avicoles), cité par FAOLEX | **Non lu** (texte non accessible) : à faire lire par l'expert |
| [COBB22] | Cobb, *Cobb500 Broiler Performance & Nutrition Supplement*, 2022, tableau « Metric – As Hatched ». https://cobbgenetics.com/assets/Cobb-Files/2022-Cobb500-Broiler-Performance-Nutrition-Supplement.pdf | Poids, IC cumulé, consommation par âge (potentiel génétique, conditions maîtrisées) |
| [ROSS-PG] | Aviagen, *Ross Broiler Pocket Guide*, 2015 | Mise en place : air 30 °C à hauteur des poussins, litière 28-30 °C, HR 60-70 %, préchauffage ≥ 24 h ; température cloacale 39,4-40,8 °C |
| [ROSS-HB] | Aviagen, *Ross Broiler Management Handbook* (édition en ligne) | Profil de température après J0 et consignes d'éclairage : **non relus dans cette session**, valeurs à revérifier |
| [LB-CL] | Lohmann Tierzucht, *Management Guide Lohmann Brown-Classic*, Performance data (cage), v. 08.21. https://lohmann-breeders.com/files/downloads/MG/e-Guides/Cage/English/LB_eMG_Cage_EN_PerfData_LB-Classic_p8.pdf | 50 % de ponte à 140-145 j ; pic 94-96 % ; 323,8 œufs/poule départ à 72 s, 366,8 à 80 s ; poids d'œuf 63,7 g (72 s) ; IC 2,0-2,2 kg/kg ; poids 1,42 kg à 17 s, 2,06 kg en fin de ponte ; viabilité élevage 98-99 %, ponte 95-96 % (72 s) ; courbe de poids S1-S100 |
| [UE-2007] | Directive 2007/43/CE (protection des poulets de chair) | Densité maximale 33 kg/m² (dérogations 39-42) ; ≥ 6 h d'obscurité dont ≥ 4 h continues de J7 à 3 j avant l'abattage ; ≥ 20 lux. Référence de bien-être, pas une norme camerounaise |
| [FAO-FP] | FAO, *Small-scale poultry production*, chap. « Housing and runs » (Y5169E). https://www.fao.org/4/Y5169E/y5169e05.htm | 3-4 oiseaux adultes/m² en petit élevage ; exemple 200 pondeuses dans 6 × 11 m (3/m²) ; bâtiment ouvert, axe est-ouest |
| [IITA] | IITA PROPAS, fiche « Dual-purpose chicken for small-scale producers » | Sasso, Kuroiler : 1,5-2,0 kg en ≈ 3 mois, mortalité inférieure aux races locales, semi-intensif 6-12 semaines |
| [TZ-SK] | *On-farm evaluation of production performance of Sasso and Kuroiler chickens in Mvomero district, Morogoro* (Tanzanie), AGRIS/FAO | En milieu villageois : GMQ 13,8 g/j (Kuroiler) et 10,2 g/j (Sasso) sur 12 semaines ; 1 937 g et 1 687 g à S20 |
| [RCP-TOL] | Base européenne des médicaments vétérinaires (UPD), RCP de spécialités de toltrazuril 25 mg/ml pour poulets (Toltracox, Coccinox…) | Délai d'attente viande et abats 16 j (certaines spécialités 18 j) ; une spécialité interdit l'usage chez les oiseaux produisant ou destinés à produire des œufs de consommation ; posologie 7 mg/kg/j × 2 j |
| [CFIA-AMP] | ACIA (Canada), *Amprolium – Medicating Ingredient Brochure* | Délai d'attente 0 j (poulets de chair, poulettes) ; ne pas donner aux pondeuses en production |
| [SPC-2022] | EcoMatin, 13/06/2022, « Filière avicole : hausse d'au moins 20 % du prix de la provende en 7 mois » | Sac de 50 kg SPC (mai 2022) : démarrage 21 726, croissance 21 216, finition 19 992 XAF ; poussin chair 475 XAF ; poulet 45 j : ≈ 3 000 XAF au consommateur, 2 400-2 500 XAF au revendeur |
| [ECOMATIN-25] | EcoMatin, avril 2025 (prix des produits alimentaires) | Alvéole de 30 œufs moyens : 2 200 XAF (Yaoundé), 2 300 XAF (Douala, Ebolowa) |
| [LEFISK-26] | LeFisk, « Poules pondeuses au Cameroun : prix poussin, devis 1 000 sujets », 25/08/2026 (blog commercial, « ni un devis ni une garantie ») | Poussin ponte 600-750 XAF ; aliment ≈ 258 XAF/kg ; 7 500 kg d'aliment pour 1 000 poulettes jusqu'à 18 s ; 39 900 kg d'aliment ponte sur 12 mois ; alvéole 1 900-2 100 XAF départ ferme ; réforme 2 000 XAF ; ouvrier 70 000 XAF/mois |
| [WOAH] | OMSA (OIE), *Code sanitaire pour les animaux terrestres*, liste des maladies (oiseaux) | IAHP, maladie de Newcastle, bursite infectieuse (Gumboro), bronchite infectieuse aviaire, mycoplasmoses aviaires, typhose, pullorose sont des maladies listées — **cité de mémoire, à revérifier sur woah.org** |

---

## 1. Points à faire trancher par l'expert

1. **Maladies à déclaration obligatoire au Cameroun.** [CM-LOI] art. 3 classe **Gumboro et Marek** parmi les MRLC à
   déclaration obligatoire, comme les « pestes et pseudo-pestes » aviaires (Newcastle, influenza aviaire). Ces deux
   maladies sont pourtant vaccinées en routine et très fréquentes. Que doit faire l'application quand l'éleveur coche
   « Gumboro suspectée » : déclaration proposée, conseil d'appeler le vétérinaire, ou les deux ? Un texte plus récent
   a-t-il modifié la liste ? [CM-ARR16] doit être lu.
2. **Protocole vaccinal de référence par zone.** Les dates proposées (§ 2.3, § 3.3, § 4.3) sont un schéma courant en
   zone tropicale. Elles doivent être adaptées aux vaccins enregistrés au Cameroun, aux couvoirs (Marek et
   Newcastle/BI souvent faits au couvoir) et à la pression locale. La date Gumboro dépend des anticorps maternels
   (formule de Deventer ou sérologie) : faut-il une date fixe ou une date calculée ?
3. **Rappels Newcastle en ponte** : tous les 90 j dans `pays.CM.json`. Pratique courante : 6 à 12 semaines selon la
   pression virale. Faut-il rester à 90 j ?
4. **Coccidiose** : anticoccidien dans l'aliment (chair), vaccin (pondeuse) ou traitement curatif seul ? Quels produits
   et quels délais d'attente retenir au Cameroun ? Les RCP européens ([RCP-TOL], [CFIA-AMP]) ne valent pas
   autorisation camerounaise.
5. **Seuils d'alerte de mortalité** : les seuils proposés au § 2.6 dépendent de l'âge. Le seuil unique de 1 %/jour du
   pack est-il gardé comme plancher « critique » ? Quel critère d'alerte IAHP retenir (mortalité, chute d'eau, chute
   de ponte sur 24-48 h) ?
6. **Objectifs tropicaux** : les objectifs des guides de souche ([COBB22], [LB-CL]) sont obtenus en bâtiment
   climatisé. Les objectifs « tropicaux » de ce document sont des estimations. Il faut des références locales
   (IRAD, MINEPIA, IPAVIC, résultats de coopératives) pour les confirmer.
7. **Âge de réforme des pondeuses** : 78 s (pack), 72 s ou « au seuil de rentabilité » ? Proposition : paramètre
   ajustable, défaut 78 s.
8. **Poulet local amélioré** : quelles souches réellement disponibles (Sasso, Kuroiler, Noiler, « Brahma » locales,
   croisements) ? Même vaccination que le poulet de chair, ou variole en plus (parcours extérieur) ? Proposition
   faite : variole à S6.
9. **Températures de démarrage** : ajouter l'altitude (Ouest, Nord-Ouest, Adamaoua : nuits froides) comme paramètre
   ou laisser la ferme régler la consigne ?
10. **Tolérances des tâches** : presque toutes les fenêtres de tolérance sont des estimations. L'expert doit fixer au
    moins celles des vaccins (criticité « critique »).

## 2. Écarts avec les packs actuels

Packs relus : `global.core.json` 1.4.0, `filiere.volaille.json` 1.2.0, `pays.CM.json` (protocoles vaccinaux).

| # | Objet du pack | Constat | Proposition |
|---|---|---|---|
| E1 | `disease.gumboro`, `disease.marek` (global.core) : `notifiable: false`, verrouillé | Au Cameroun, ces maladies sont des MRLC à déclaration obligatoire ([CM-LOI] art. 3) | Rendre `notifiable` dépendant du pays (surcharge au niveau `pays.CM`) ; voir point 1 |
| E2 | Maladies absentes de `global.core` | Coccidiose, mycoplasmose (MG/MS), typhose/pullorose (salmonelloses aviaires), choléra aviaire, coryza infectieux, psittacose-ornithose (MRLC [CM-LOI]), syndrome chute de ponte (EDS) | Ajouter ces `disease` (au minimum coccidiose, salmonelloses, mycoplasmose) |
| E3 | `vaccination_protocol.volaille_chair_cm` | Pas de bronchite infectieuse (BI), alors que `bronchite_infectieuse` existe ; Marek J1 présenté comme systématique | Ajouter Newcastle + BI combinés à J1 (couvoir) ou J7 ; Marek « si non fait au couvoir » |
| E4 | `vaccination_protocol.volaille_ponte_cm` | Pas de rappel Gumboro ; pas de BI du tout ; pas de vaccin inactivé ND + BI (+ EDS) avant la ponte ; Newcastle injectable à S16 sans BI | Voir protocole § 3.3 |
| E5 | `production_type.chair` phases 14 + 21 + 10 j | Cohérent avec 45 j. Les guides de souche passent en croissance vers J10-J12 [COBB22] | Garder ; rendre la date de bascule d'aliment ajustable (§ 2.9) |
| E6 | `production_type.ponte` : poussin 56 j, poulette 70 j, production 420 j | Cohérent (fin à 546 j = 78 s). Manque une phase « pré-ponte » (S17-S18 : transfert, aliment pré-ponte, stimulation lumineuse) | Ajouter la sous-phase `pre_ponte` (J112-J126) |
| E7 | Aucun `production_type` pour le poulet local amélioré | Parcours demandé non représentable | Créer `chair_ameliore` (ou `local_ameliore`) |
| E8 | `kpi.taux_ponte` seuils fixes rouge < 60 %, orange < 75 % | Faux positifs garantis en montée de ponte (S19-S23) et en fin de cycle (ponte normale < 75 % après ≈ S70 en climat chaud) | Comparer à une **courbe de référence par âge** ou à la moyenne des 7 derniers jours (§ 3.6) |
| E9 | `alert_rule.chute_ponte` (< 60 %) | Même problème que E8 ; ne détecte pas une chute brutale de 90 à 70 % (signe d'IAHP, ND, BI) | Ajouter une règle « baisse de plus de 5 points sur 2 jours par rapport à la moyenne 7 j » [EST] |
| E10 | `kpi.mortalite_cumulee` rouge ≥ 5 %, orange ≥ 3 % (toutes productions) | Adapté au poulet de chair 45 j ; trop strict pour un cycle de ponte de 78 s ([LB-CL] : viabilité en ponte 95-96 % à 72 s, donc 4-5 % de pertes « normales » + élevage) | Seuils par parcours (§ 3.7) |
| E11 | `kpi.indice_consommation` rouge > 2,2, orange > 1,9 | Correct pour le chair 45 j ; faux pour le poulet amélioré (IC normal ≈ 2,8-3,5 [EST]) et non défini pour la ponte (kg d'aliment / kg d'œufs) | Seuils par parcours ; IC « ponte » distinct |
| E12 | `alert_rule.mortalite_journaliere` 1 %/j, bornes 0,3-3 | Un seuil unique ne distingue pas la première semaine (mortalité de tri) de la finition | Seuils par phase (§ 2.6) ; garder 1 %/j comme seuil critique |
| E13 | `sensor_profile.temperature_poulailler` alerte critique si > 32 °C | En démarrage, la consigne est de 30 °C à hauteur des poussins [ROSS-PG] et plus sous l'éleveuse : l'alerte sonnera à tort les premiers jours ; à l'inverse, 26 °C à J1 (trop froid) ne déclenche rien | Consigne et alertes **par âge du lot** (§ 2.5) |
| E14 | `task_template` : seulement `nettoyage_abreuvoirs` et `pesee_hebdo_chair` | Insuffisant pour un parcours | Liste complète des tâches au § 2.4, § 3.4, § 4.4 |
| E15 | `stock_item` volaille | Manquent : aliment chair finition, aliment poussin/poulette/pré-ponte, vaccins BI, variole, Marek, ND inactivé, anticoccidien, litière, désinfectant, vitamines | Ajouter |
| E16 | `form.daily_log_volaille` : `avg_weight_g` visible pour le chair seulement | La pesée des poulettes est indispensable (uniformité, [LB-CL]) | Rendre visible pour la ponte jusqu'à S20, puis mensuel |
| E17 | `form.batch_volaille` : `production_type` limité à `chair`, `ponte` | Voir E7 | Ajouter l'option |
| E18 | `disease.vermifugation` est un acte, pas une maladie | Modélisation ambiguë (déjà marquée `act: true`) | Pas bloquant ; à noter pour l'architecte |

---

## 3. Maladies à déclaration obligatoire — À SIGNALER CLAIREMENT DANS L'APPLICATION

> **INFLUENZA AVIAIRE HAUTEMENT PATHOGÈNE (IAHP) et MALADIE DE NEWCASTLE** : maladies à déclaration obligatoire
> (« peste et pseudo-pestes des volailles », [CM-LOI] art. 3) et listées par l'OMSA [WOAH]. L'IAHP est une **zoonose**.
> Au Cameroun sont aussi MRLC : **Gumboro, Marek, psittacose-ornithose** [CM-LOI] (voir point 1).

Signes d'appel (toute bande) [EST, à valider] : mortalité brutale et forte (plusieurs % en 24-48 h), crêtes et
barbillons violacés, œdème de la tête, hémorragies aux pattes, signes nerveux (torticolis, paralysie), diarrhée
verdâtre, chute brutale de la consommation d'eau ou de la ponte.

Conduite à proposer par l'application (texte court, sans jargon) :
1. Ne rien vendre ni sortir de la ferme : ni oiseaux, ni œufs, ni fientes ([CM-LOI] art. 72 : les œufs des malades
   ne peuvent être commercialisés).
2. Fermer la ferme aux visiteurs, ne pas toucher les oiseaux morts à mains nues.
3. Appeler tout de suite le vétérinaire ou le service vétérinaire (délégation MINEPIA). L'application propose le
   signalement (`propose: disease_signal`).
4. Ne pas traiter soi-même, ne pas jeter les cadavres dans la nature (destruction obligatoire, [CM-LOI] art. 71).

---

## 4. Parcours `volaille.chair_45j` — Poulet de chair en bande unique

### 4.1 Phases

| Phase (code pack) | Jours | Aliment | Objectif de fin de phase |
|---|---|---|---|
| Préparation (`preparation`, nouvelle) | J-21 à J-1 | — | Bâtiment lavé, désinfecté, vide sanitaire fait, préchauffé ≥ 24 h [ROSS-PG] |
| Démarrage (`demarrage`) | J0-J13 | Démarrage (miettes) | Poids J7 ≥ 4 × poids d'éclosion (≈ 170-200 g) [COBB22 : 202 g] ; mortalité J0-J7 ≤ 1 % [EST] |
| Croissance (`croissance`) | J14-J34 | Croissance (granulés) | Poids J35 ≥ 1 900 g [EST tropical ; COBB22 : 2 521 g] |
| Finition (`finition`) | J35-J44 | Finition (sans anticoccidien à délai si l'étiquette l'impose) | Poids J42 ≥ 2 300 g [EST ; COBB22 : 3 278 g] |
| Vente et vide sanitaire (`vente_vide`, nouvelle) | J45 → J45 + 14 | — | Bande vendue, bâtiment nettoyé, désinfecté, vide ≥ 14 j [EST, pratique courante, à confirmer] |

Vente possible dès J35 selon le marché (paramètre `age_vente_j`).

### 4.2 Normes d'ambiance

| Âge | Température à hauteur des poussins | Densité | Éclairage | Source |
|---|---|---|---|---|
| J0-J3 | 30-32 °C (air), litière 28-30 °C, HR 60-70 % ; sous éleveuse : bord de cercle 32-33 °C | 30-40 poussins/m² dans le cercle de démarrage | 23 h de lumière, ≥ 20 lux | [ROSS-PG] ; densité et éclairage [EST] |
| J4-J7 | 29-30 °C | Agrandir le cercle : 20-25/m² | 23 h → réduire | [ROSS-HB, à revérifier] |
| J8-J14 | 27-28 °C | 15-20/m² | ≥ 6 h d'obscurité dont ≥ 4 h continues à partir de J7 | [UE-2007] pour l'obscurité ; températures [ROSS-HB, à revérifier] |
| J15-J21 | 24-26 °C | Toute la surface : 8-10/m² en bâtiment ouvert tropical | Idem | Densité [EST] ; plafond de bien-être 33 kg/m² [UE-2007] |
| J22-fin | 20-24 °C idéal ; en pratique ambiance extérieure, lutter contre la chaleur au-delà de 30 °C | 8-10/m² (≈ 20-25 kg/m² à la vente) | Idem | [EST] |

Équipement (par 100 poussins) [EST] : 1 mangeoire 1er âge puis 1 mangeoire tubulaire pour 30-40 sujets ;
1 abreuvoir siphoïde de 3-5 l pour 50 sujets en démarrage, 1 pour 30-40 en finition. Litière : copeaux secs 5-8 cm.

Bâtiment [FAO-FP] : ouvert, axe est-ouest, ventilation transversale à hauteur des oiseaux.

### 4.3 Protocole sanitaire (proposé, NON VALIDÉ)

Délai d'attente : les vaccins vivants et inactivés usuels ont un délai d'attente de 0 jour selon leurs RCP — à
vérifier sur la notice de chaque vaccin enregistré au Cameroun. Tout médicament (antibiotique, anticoccidien
curatif) : délai d'attente selon la notice, saisi à l'enregistrement du traitement ; **la vente du lot est bloquée
pendant le délai** (règle à créer, voir § 4.10).

| Code étape | Jour | Maladie visée | Vaccin / produit (type) | Voie | Délai d'attente | Remarque | Source |
|---|---|---|---|---|---|---|---|
| `marek_j0` | J0 (couvoir) | Marek | Vivant (HVT) | Injection SC | 0 j (RCP) | Seulement si non fait au couvoir : demander le certificat | pack `marek_j1` ; [EST] |
| `nd_bi_j0` | J0-J1 (couvoir ou ferme) | Newcastle + bronchite infectieuse | Vivant (HB1 ou Clone + H120) | Nébulisation ou goutte oculaire | 0 j | Absent du pack (E3) | [EST, pratique courante] |
| `newcastle_bi_j7` | J7 | Newcastle (+ BI) | Vivant (HB1/La Sota + H120) | Goutte oculaire ou nasale | 0 j | Pack : ND seule, oculaire | pack |
| `gumboro_j12` | J12 (J10-J14 selon anticorps maternels) | Gumboro | Vivant intermédiaire | Eau de boisson | 0 j | Eau sans chlore, assoiffer 1-2 h | pack |
| `newcastle_rappel_j19` | J19 | Newcastle | Vivant (La Sota) | Eau de boisson | 0 j | | pack |
| `gumboro_rappel_j21` | J21 | Gumboro | Vivant intermédiaire (plus) | Eau de boisson | 0 j | | pack |
| `cocci_prev` | J0-J28 | Coccidiose | Anticoccidien incorporé à l'aliment démarrage/croissance **ou** vaccin anticoccidien J0-J3 | Aliment / eau | Selon étiquette (ex. amprolium 0 j [CFIA-AMP]) | Ne pas cumuler vaccin et anticoccidien | [EST] ; point 4 |
| `cocci_cur` | Si signes (diarrhée sanglante J14-J35) | Coccidiose | Curatif sur prescription (ex. toltrazuril 7 mg/kg/j × 2 j) | Eau | **16-18 j viande** [RCP-TOL] | Bloque la vente si la date de vente tombe dans le délai | [RCP-TOL] |
| `vit_stress` | Veille, jour et lendemain de chaque vaccin ; vagues de chaleur | Stress | Vitamines A, D, E, C, électrolytes | Eau | 0 j | Pratique courante | [EST] |

### 4.4 Tâches

Criticité : **critique** = un oubli met la bande en danger ou est illégal ; **importante** = perte de performance ;
**normale** = bonne pratique. Tolérance « −a/+b » = réalisée à temps si faite entre a jours avant et b jours après.

| Code tâche | Libellé | Jour / récurrence | Tolérance | Criticité | Mesure à la réalisation | Source |
|---|---|---|---|---|---|---|
| `lavage_desinfection` | Laver et désinfecter bâtiment et matériel | J-21 (après la bande précédente) | −7/+3 | critique | Produit, dose, date ; photo | [EST] |
| `vide_sanitaire` | Vide sanitaire bâtiment fermé | J-14 → J-1 (durée ≥ 14 j) | durée min. 14 j, −0 | critique | Nombre de jours de vide réel | [EST, à confirmer] |
| `pediluve_installation` | Pédiluve à l'entrée, désinfectant renouvelé | J-2 puis tous les 2 j | −0/+1 | importante | Produit, date de renouvellement | [EST] |
| `litiere_preparation` | Étendre la litière (5-8 cm) | J-2 | −1/+0 | importante | Volume (sacs ou m³) | [EST] |
| `prechauffage` | Préchauffer le bâtiment ≥ 24 h | J-1 | −0/+0 | critique | Température air et litière (°C) à l'arrivée | [ROSS-PG] |
| `reception_poussins` | Recevoir, compter, contrôler les poussins | J0 | −0/+0 | critique | Effectif reçu, morts à l'arrivée, poids moyen d'un échantillon (g), couvoir, certificat Marek/ND | [EST] |
| `controle_jabot` | Vérifier le remplissage du jabot | J0 + 8 h et + 24 h | ± 4 h | importante | % de jabots pleins (objectif ≥ 95 % à 24 h) | [EST, d'après guides de souche] |
| `releve_quotidien` | Relevé du jour : morts, aliment, eau, comportement | Chaque jour J0-J45 | −0/+1 | critique | Morts, aliment distribué (kg), eau (l), comportement (`daily_log_volaille`) | pack |
| `nettoyage_abreuvoirs` | Nettoyer les abreuvoirs | Chaque jour | −0/+1 | importante | Fait / non fait | pack |
| `controle_temperature` | Lire la température 2 fois par jour, régler l'éleveuse et les rideaux | Chaque jour J0-J21 (matin et soir) | −0/+0 | critique (J0-J14), importante ensuite | Température mini / maxi (°C) | [ROSS-PG] |
| `elargir_cercle` | Agrandir le cercle de démarrage | J3, J7, J10 ; retirer à J14 | ± 1 | importante | Surface occupée (m²) | [EST] |
| `pesee_hebdo_chair` | Pesée d'un échantillon (≥ 50 oiseaux ou 1 %) | J7, J14, J21, J28, J35, J42 | ± 1 | importante | Poids moyen (g), homogénéité (% à ± 10 %) | pack ; taille d'échantillon [EST] |
| `vaccin_*` | Une tâche par étape du § 4.3 | Jour de l'étape | ± 1 (Gumboro : −2/+2 comme le pack ; J7 : −1/+1) | **critique** | Vaccin, lot, péremption, doses, voie, effectif vacciné | pack (Gumboro ±2) ; autres [EST] |
| `changement_aliment_croissance` | Passer à l'aliment croissance (transition sur 2-3 j) | J14 | −2/+2 | importante | Date, kg restant de démarrage | [EST] ; [COBB22] |
| `changement_aliment_finition` | Passer à l'aliment finition | J35 | −3/+2 | importante | Date | [EST] |
| `retournement_litiere` | Retourner ou remplacer la litière humide | Tous les 7 j dès J14 | ± 2 | normale | Zones refaites | [EST] |
| `controle_stock` | Vérifier le stock d'aliment (≥ 7 j d'avance) | Tous les 7 j | ± 1 | importante | Stock (kg), jours restants | [EST] |
| `jeune_avant_vente` | Retirer l'aliment 8-10 h avant le ramassage (eau laissée) | Jour de vente − 1 | ± 0 | normale | Heure de retrait | [EST] |
| `controle_delai_attente` | Vérifier qu'aucun délai d'attente n'est en cours | Jour de vente − 3 | −2/+0 | critique | Liste des traitements, date de fin de délai | [RCP-TOL] |
| `vente` | Vente / enlèvement | J45 (paramètre `age_vente_j`) | −10/+3 | importante | Nombre vendu, poids total (kg), prix (XAF) | [EST] |
| `bilan_bande` | Clôturer la bande | Jour de vente + 2 | −0/+5 | importante | Mortalité, IC, poids, marge réelle (calculés) | D-17 P-8 |
| `curage_vide` | Curage, lavage, début du vide sanitaire | Jour de vente + 1 | −0/+3 | critique | Date ; fientes vendues (sacs) | [EST] |

### 4.5 Alimentation et eau (par sujet)

| Période | Aliment | Consommation cumulée de référence [COBB22] | Objectif tropical [EST] | Eau |
|---|---|---|---|---|
| J0-J13 | Démarrage (miettes) | 588 g à J14 | 500-600 g | 1,8-2 l d'eau par kg d'aliment à 20-21 °C ; jusqu'à 2 fois plus au-delà de 30 °C [EST, d'après guides de souche] |
| J14-J34 | Croissance | 3 635 g à J35 (cumul) | ≈ 2 400 g sur la phase | Idem |
| J35-J44 | Finition | 5 100 g à J42 ; 5 784 g à J45 | ≈ 1 300 g sur la phase | Idem |
| **Total J0-J45** | | 5 784 g | **≈ 4 250 g** | Eau à volonté, propre, fraîche |

Consommation journalière de référence [COBB22] : 50 g/j à J7, 80 g/j à J14, 125 g/j à J21, 165 g/j à J28,
194 g/j à J35, 220 g/j à J42. En climat chaud, la consommation baisse : utiliser ces valeurs comme plafond.

### 4.6 Seuils d'alerte

| Indicateur | Attention | Critique | Action proposée | Source |
|---|---|---|---|---|
| Mortalité du jour, J0-J7 | ≥ 0,3 % | ≥ 1 % | Vérifier chaleur, eau, qualité des poussins ; réclamation couvoir | [EST] ; pack 1 % |
| Mortalité du jour, J8-fin | ≥ 0,2 % | ≥ 1 %, ou ≥ 0,5 % deux jours de suite | Appeler le vétérinaire ; si signes du § 3 : procédure déclaration | [EST] ; pack 1 % |
| Mortalité cumulée | ≥ 3 % | ≥ 5 % | Revue avec le vétérinaire | pack `mortalite_cumulee` |
| Eau du jour vs moyenne des 3 derniers jours | baisse ≥ 10 % | baisse ≥ 20 % | Vérifier abreuvoirs ; une baisse brutale est un signe précoce de maladie | [EST] |
| Aliment du jour vs moyenne 3 j | baisse ≥ 10 % | baisse ≥ 20 % | Idem | [EST] |
| Poids hebdo vs objectif | < 90 % de l'objectif | < 80 % | Vérifier aliment, densité, chaleur, coccidiose | [EST] |
| Température J0-J7 | < 28 °C ou > 34 °C | < 26 °C ou > 35 °C | Régler l'éleveuse | [ROSS-PG] + [EST] |
| Température après J21 | > 30 °C | > 32 °C (pack) | Ventiler, eau fraîche, ne pas nourrir aux heures chaudes, électrolytes | pack + [EST] |
| IC à la vente | > 1,9 | > 2,2 | Analyse en fin de bande | pack `indice_consommation` |

Signes cliniques → action (aide à l'éleveur, pas un diagnostic) [EST, à valider] :

| Signes | Maladie possible | Action |
|---|---|---|
| Mortalité brutale, crêtes violacées, tête gonflée, signes nerveux, diarrhée verte | IAHP, Newcastle (**déclaration obligatoire**) | Procédure § 3 |
| Plumes ébouriffées, diarrhée blanche aqueuse, oiseaux prostrés, J21-J42 | Gumboro (MRLC [CM-LOI]) | Vétérinaire ; signalement à trancher (point 1) |
| Diarrhée sanglante, oiseaux en boule, J14-J35 | Coccidiose | Vétérinaire, traitement curatif, noter le délai d'attente |
| Toux, râles, yeux qui coulent | Bronchite infectieuse, mycoplasmose, Newcastle | Vétérinaire |
| Halètement, ailes écartées, morts en fin de journée chaude | Coup de chaleur | Ventiler, eau fraîche, électrolytes, baisser la densité |
| Boiteries, pattes écartées | Carences, croissance trop rapide | Vétérinaire, vérifier l'aliment |

### 4.7 Objectifs chiffrés (KPI cibles)

| KPI | Référence génétique [COBB22] | Objectif proposé en bâtiment ouvert tropical | Source de l'objectif |
|---|---|---|---|
| Poids à J7 | 202 g | ≥ 170 g | [EST] |
| Poids à J21 | 1 116 g | ≥ 850 g | [EST] |
| Poids à J35 | 2 521 g | ≥ 1 900 g | [EST] |
| Poids à J42 | 3 278 g | ≥ 2 300 g | [EST] |
| Poids à J45 | 3 595 g | ≥ 2 400 g | [EST] |
| IC cumulé à J42 | 1,555 | ≤ 1,9 | [EST] ; seuil orange du pack |
| IC cumulé à J45 | 1,608 | ≤ 2,0 | [EST] |
| Mortalité J0-J7 | — | ≤ 1 % | [EST] |
| Mortalité cumulée à la vente | — | ≤ 5 % | pack (rouge à 5 %) |
| Indice de production (EPEF) = viabilité % × poids kg / (âge j × IC) × 100 | ≈ 400+ | ≥ 250 | [EST] |

### 4.8 Budget prévisionnel — bande de 1 000 poussins (ordre de grandeur à vérifier localement)

Hypothèses : 950 vendus (5 % de pertes), 2,3 kg vif à J42-J45, 4 250 kg d'aliment (IC ≈ 1,98).

| Poste | Calcul | Montant (XAF) | Source |
|---|---|---|---|
| Poussins | 1 000 × 500 | 500 000 | [SPC-2022] 475-550 XAF |
| Aliment démarrage | 550 kg × 435 | 239 250 | [SPC-2022] 21 726 XAF/50 kg |
| Aliment croissance | 2 400 kg × 425 | 1 020 000 | [SPC-2022] 21 216 XAF/50 kg |
| Aliment finition | 1 300 kg × 400 | 520 000 | [SPC-2022] 19 992 XAF/50 kg |
| Vaccins, vitamines, anticoccidien | 1 000 × 75 | 75 000 | [EST] |
| Litière | | 30 000 | [EST] |
| Désinfectants, pédiluve | | 20 000 | [EST] |
| Chauffage démarrage (charbon, gaz) | | 40 000 | [EST] |
| Eau, électricité | | 20 000 | [EST] |
| Main-d'œuvre (1,5 mois) | 1,5 × 50 000 | 75 000 | [EST] ; [LEFISK-26] 70 000/mois |
| Transport, divers | | 30 000 | [EST] |
| Amortissement bâtiment et matériel | 1 000 × 50 | 50 000 | [EST] |
| **Total charges** | | **2 619 250** | |
| Vente de poulets | 950 × 3 000 | 2 850 000 | [SPC-2022] ≈ 3 000 XAF au consommateur (2022), à actualiser |
| Vente de fientes | 15 sacs × 1 000 | 15 000 | [EST] |
| **Total produits** | | **2 865 000** | |
| **Marge** | | **245 750** (≈ 259 XAF par poulet vendu, 9,4 % des charges) | |
| Prix de vente d'équilibre | (2 619 250 − 15 000) / 950 | 2 741 XAF par poulet | |

Marge cible proposée : ≥ 10 % des charges [EST]. Le prix de l'aliment pèse ≈ 68 % des charges : c'est le paramètre
le plus sensible.

### 4.9 Paramètres ajustables par la ferme (D-17 P-3)

| Code | Libellé | Défaut | Min | Max | Unité | Note |
|---|---|---|---|---|---|---|
| `age_vente_j` | Âge de vente cible | 45 | 35 | 56 | j | |
| `poids_vente_cible_g` | Poids vif cible | 2 300 | 1 600 | 3 500 | g | |
| `effectif_initial` | Poussins mis en place | 1 000 | 50 | 200 000 | sujets | bornes du formulaire existant |
| `prix_poussin` | Prix du poussin | 500 | 200 | 1 500 | XAF | |
| `prix_aliment_demarrage` | Prix aliment démarrage | 435 | 200 | 900 | XAF/kg | |
| `prix_aliment_croissance` | Prix aliment croissance | 425 | 200 | 900 | XAF/kg | |
| `prix_aliment_finition` | Prix aliment finition | 400 | 200 | 900 | XAF/kg | |
| `prix_vente_poulet` | Prix de vente par poulet | 3 000 | 1 500 | 7 000 | XAF | ou prix au kg vif selon la ferme |
| `jour_bascule_croissance` | Passage à l'aliment croissance | 14 | 10 | 18 | j | |
| `jour_bascule_finition` | Passage à l'aliment finition | 35 | 28 | 40 | j | |
| `seuil_mortalite_jour_pct` | Seuil d'alerte mortalité du jour | 1 | 0,3 | 3 | % | bornes du pack existant |
| `duree_vide_sanitaire_j` | Durée du vide sanitaire | 14 | 14 | 60 | j | minimum non abaissable [EST] |
| `densite_finale` | Densité en fin de bande | 10 | 6 | 14 | sujets/m² | maximum à confirmer |
| `marek_au_couvoir` | Marek fait au couvoir | oui | — | — | oui/non | si oui, `marek_j0` sans objet |

Figés (non ajustables) : étapes vaccinales Newcastle et Gumboro (ajout seulement, décalage ± 2 j comme le pack),
délais d'attente, procédure de déclaration.

### 4.10 Règles à prévoir pour les moteurs (pour l'architecte)
- Blocage ou avertissement fort sur `vente` tant qu'un délai d'attente court.
- Alertes de mortalité et de température dépendant de l'âge du lot.
- Comparaison à la courbe [COBB22] ou à une courbe « tropicale » choisie par le parcours.

---

## 5. Parcours `volaille.pondeuse_78s` — Poule pondeuse

Souche de référence : Lohmann Brown-Classic [LB-CL] (souches brunes ISA Brown, Hy-Line Brown proches ; le guide
ISA n'a pas pu être consulté).

### 5.1 Phases

| Phase (code pack) | Jours (S = semaines d'âge) | Aliment | Objectif de fin de phase |
|---|---|---|---|
| Préparation | J-21 à J-1 | — | Bâtiment de démarrage désinfecté, vide ≥ 14 j [EST] |
| Démarrage poussin (`poussin`) | J0-J55 (S1-S8) | Démarrage poussin puis poulette 1er âge | Poids S8 : 677 g [LB-CL] (fourchette 657-697) |
| Poulette (`poulette`) | J56-J111 (S9-S16) | Croissance poulette | Poids S16 : 1 351 g [LB-CL] ; homogénéité ≥ 80 % [EST] |
| Pré-ponte (`pre_ponte`, **nouvelle**, dans `poulette` aujourd'hui) | J112-J125 (S17-S18) | Pré-ponte (calcium relevé) | Transfert au bâtiment de ponte avant le 1er œuf ; poids S18 : 1 493 g [LB-CL] |
| Ponte (`production`) | J126-J545 (S19-S78) | Ponte phase 1 puis phase 2 (après le pic) | 50 % de ponte à 140-145 j [LB-CL] (tropical : 145-160 j [EST]) ; pic ≥ 88 % [EST] |
| Réforme et vide | J546 → +21 | — | Poules vendues, bâtiment vidé, désinfecté |

### 5.2 Normes d'ambiance

| Période | Température | Densité au sol | Densité en cage | Éclairage | Source |
|---|---|---|---|---|---|
| S1 (J0-J6) | 32-35 °C sous l'éleveuse, baisser de 2-3 °C par semaine | 30-40/m² dans le cercle | — | 22-24 h la 1re semaine | [EST], principe [ROSS-PG] |
| S2-S8 | De 30 à 21 °C, puis ambiance | 15-20/m² | — | Réduire progressivement jusqu'à la durée du jour naturel (≈ 12 h au Cameroun) | [EST] |
| S9-S16 | Ambiance | 8-10/m² | — | Constante ou décroissante, jamais croissante | [EST], principe Lohmann à revérifier |
| S17-S18 | Ambiance | — | — | Stimulation : +1 h, puis +30 min par semaine | [EST], principe Lohmann à revérifier |
| S19-S78 | Ambiance ; au-delà de 30 °C la consommation et la ponte baissent | 4-5/m² en litière profonde [EST] ; 3-4/m² en petit élevage [FAO-FP] | 450-550 cm²/poule [EST] | 15-16 h de lumière par jour, **jamais réduite en ponte** | [EST] |

Équipement en ponte [EST] : 1 pondoir pour 4-5 poules ; mangeoire 10 cm linéaires par poule ; perchoirs.

### 5.3 Protocole sanitaire (proposé, NON VALIDÉ)

Délai d'attente sur les œufs : vaccins 0 j (RCP usuels, à vérifier par produit). Beaucoup d'antiparasitaires et
d'antibiotiques sont **interdits** chez les poules qui pondent des œufs de consommation (ex. [RCP-TOL], [CFIA-AMP]) :
l'application doit le rappeler et la vente d'œufs doit être bloquée pendant tout délai d'attente « œufs ».

| Code étape | Jour | Maladie visée | Vaccin (type) | Voie | Délai d'attente | Écart pack | Source |
|---|---|---|---|---|---|---|---|
| `marek_j0` | J0 (couvoir) | Marek | Vivant (HVT ou Rispens) | Injection SC | 0 j | pack : J1 | pack ; [EST] |
| `nd_bi_j0` | J0-J1 | Newcastle + BI | Vivant | Nébulisation / oculaire | 0 j | absent du pack | [EST] |
| `newcastle_bi_j7` | J7 | Newcastle (+ BI) | Vivant | Oculaire | 0 j | pack : ND seule | pack |
| `gumboro_j12` | J12 (J10-J14) | Gumboro | Vivant intermédiaire | Eau | 0 j | — | pack |
| `newcastle_rappel_j19` | J19 | Newcastle | Vivant (La Sota) | Eau | 0 j | — | pack |
| `gumboro_rappel_j21` | J21-J24 | Gumboro | Vivant intermédiaire | Eau | 0 j | **absent du pack** | [EST] |
| `nd_bi_s6` | J42 (S7) | Newcastle + BI | Vivant | Eau | 0 j | absent du pack | [EST] |
| `variole_s8` | J56 (S9) | Variole aviaire | Vivant | Transfixion alaire | 0 j | pack : J56 | pack |
| `cocci_vaccin` | J0-J7 si vaccin choisi | Coccidiose | Vivant atténué | Eau / pulvérisation | 0 j | absent | [EST], point 4 |
| `nd_bi_s12` | J84 (S13) | Newcastle + BI | Vivant | Eau | 0 j | absent | [EST] |
| `vermifuge_s16` | J105-J112 (S16) | Vers ronds | Vermifuge autorisé chez la future pondeuse | Eau | selon notice | absent | [EST] |
| `newcastle_s16` | J112 (S17) | Newcastle + BI (+ syndrome chute de ponte EDS en option) | **Inactivé** huileux | Injection IM ou SC | 0 j (vérifier) | pack : ND seule, J112 | pack + [EST] |
| `nd_rappel_ponte` | Tous les 90 j après `newcastle_s16` | Newcastle | Vivant (La Sota) | Eau | 0 j | pack : 90 j | pack ; point 3 |
| `vermifuge_ponte` | Tous les 3 mois en ponte, si produit autorisé en ponte | Vers ronds | selon notice | Eau / aliment | **selon notice, œufs** | absent | [EST] |

### 5.4 Tâches

| Code tâche | Libellé | Jour / récurrence | Tolérance | Criticité | Mesure à la réalisation | Source |
|---|---|---|---|---|---|---|
| `lavage_desinfection` | Laver, désinfecter, vide sanitaire | J-21 → J-1 | durée min. 14 j | critique | Produit ; jours de vide | [EST] |
| `prechauffage` | Préchauffer le bâtiment ≥ 24 h | J-1 | 0 | critique | Température air et litière (°C) | [ROSS-PG] (principe) |
| `reception_poussins` | Recevoir, compter, peser un échantillon | J0 | 0 | critique | Effectif, morts à l'arrivée, poids moyen (g), certificat de vaccination du couvoir | [EST] |
| `releve_quotidien` | Morts, aliment, eau, comportement ; œufs à partir de la ponte | Chaque jour | −0/+1 | critique | Morts, aliment (kg), eau (l), œufs ramassés, œufs cassés (`daily_log_volaille`) | pack |
| `nettoyage_abreuvoirs` | Nettoyer les abreuvoirs | Chaque jour | −0/+1 | importante | Fait / non fait | pack |
| `controle_temperature` | Température 2 fois par jour | Chaque jour J0-J42 | 0 | critique J0-J14, importante ensuite | Mini / maxi (°C) | [EST] |
| `pesee_poulettes` | Peser ≥ 50 poulettes (ou 5 %) | Tous les 7 j de J7 à J140, puis tous les 28 j | ± 2 | importante | Poids moyen (g), homogénéité (% à ± 10 % de la moyenne) vs courbe [LB-CL] | [LB-CL] ; échantillon [EST] |
| `vaccin_*` | Une tâche par étape du § 5.3 | Jour de l'étape | J7 et Gumboro : ± 2 ; ND/BI eau : ± 3 ; variole : ± 7 ; ND inactivé : −7/+7 mais **au moins 3 semaines avant 5 % de ponte** ; rappels en ponte : ± 7 | **critique** | Vaccin, lot, péremption, doses, voie, effectif ; pour la variole : contrôle de la prise à J+7 (% de boutons) | Tolérances [EST] ; Gumboro ±2 pack |
| `controle_prise_variole` | Vérifier la prise du vaccin variole | Étape `variole_s8` + 7 j | ± 2 | importante | % d'oiseaux avec bouton au point d'injection (objectif ≥ 90 % [EST]) | [EST] |
| `debecquage` | Épointage du bec (si pratiqué) | J7-J10, reprise éventuelle S8-S10 | ± 3 | normale | Effectif traité | [EST] ; pratique à trancher par l'expert (bien-être) |
| `changement_aliment_poulette` | Passer à l'aliment poulette | J56 | −7/+7 selon le poids | importante | Poids moyen au changement | [EST] |
| `changement_aliment_preponte` | Passer à l'aliment pré-ponte | J112 | −7/+3 | importante | Poids moyen ; 1er œuf vu ? | [EST] |
| `transfert_ponte` | Transférer au bâtiment de ponte | J105-J119 | −7/+7, **avant le 1er œuf** | importante | Effectif transféré, morts au transfert, poids moyen | [EST] |
| `stimulation_lumineuse` | Allonger la durée d'éclairage | J119 puis toutes les semaines jusqu'à 16 h | ± 3 | importante | Durée totale d'éclairage (h) | [EST] |
| `changement_aliment_ponte` | Passer à l'aliment ponte | À 2-5 % de ponte (≈ J133-J140) | −3/+3 | importante | Taux de ponte au changement | [EST] |
| `ramassage_oeufs` | Ramasser les œufs (2 à 3 fois par jour) | Chaque jour en ponte | 0 | importante | Œufs, cassés, sales (alimentent `releve_quotidien`) | [EST] |
| `poids_oeuf` | Peser 30 œufs | Tous les 7 j en ponte | ± 2 | normale | Poids moyen de l'œuf (g) | [EST] ; référence [LB-CL] 63,7 g à 72 s |
| `controle_stock` | Stock d'aliment, plateaux, vaccins | Tous les 7 j | ± 1 | importante | Stock (kg), jours restants | [EST] |
| `controle_delai_attente_oeufs` | Vérifier qu'aucun délai « œufs » ne court avant vente | Chaque jour de vente d'œufs | 0 | critique | Traitements en cours | [RCP-TOL], [CFIA-AMP] |
| `bilan_mensuel` | Bilan de ponte du mois | Tous les 28 j en ponte | ± 3 | importante | Taux moyen, œufs/poule départ, IC kg/kg, mortalité (calculés) | D-17 P-8 |
| `decision_reforme` | Décider la réforme | J504 (S72) | −28/+56 | importante | Taux de ponte 7 j, prix de l'œuf, coût aliment (seuil de rentabilité) | point 7 |
| `reforme` | Vendre les poules de réforme | J546 (paramètre) | −56/+28 | importante | Nombre vendu, prix (XAF) | pack (420 j de production) |
| `curage_vide` | Curage, lavage, vide sanitaire | Réforme + 1 | −0/+3 | critique | Date ; fientes vendues | [EST] |

### 5.5 Alimentation et eau (par poule)

| Période | Aliment | Consommation | Source |
|---|---|---|---|
| S1-S8 | Démarrage poussin | Cumul S0-S18 ≈ 7,0-7,5 kg par poulette | [LEFISK-26] (7 500 kg pour 1 000 sujets) ; [EST] |
| S9-S16 | Croissance poulette | (inclus ci-dessus) | |
| S17-S18 | Pré-ponte | (inclus ci-dessus) | |
| S19-S78 | Ponte (phase 1 jusqu'au pic + 10 semaines, puis phase 2) | 105-115 g/poule/jour | [LEFISK-26] : 39 900 kg / 1 000 poules / 365 j ≈ 109 g/j ; [EST] |
| Eau | À volonté | ≈ 1,8-2 fois l'aliment en poids ; davantage par forte chaleur | [EST] |

Indice de consommation en ponte : 2,0-2,2 kg d'aliment par kg d'œufs [LB-CL] ; objectif tropical 2,3-2,6 [EST].

### 5.6 Seuils d'alerte

| Indicateur | Attention | Critique | Action | Source |
|---|---|---|---|---|
| Mortalité du jour | ≥ 0,1 % (ponte) ; ≥ 0,3 % (S1) | ≥ 0,5 % deux jours de suite ou ≥ 1 % un jour | Vétérinaire ; § 3 si signes | pack 1 % ; reste [EST] |
| Taux de ponte vs moyenne des 7 jours précédents | baisse ≥ 3 points | baisse ≥ 5 points sur 2 jours | Vétérinaire (Newcastle, BI, IAHP, chaleur, aliment, eau) | [EST] (remplace E8/E9) |
| Taux de ponte vs courbe de référence par âge | < courbe − 10 points | < courbe − 20 points | Analyse | [EST] ; courbe [LB-CL] à saisir |
| Eau du jour vs moyenne 3 j | baisse ≥ 10 % | baisse ≥ 20 % | Idem | [EST] |
| Poids des poulettes vs [LB-CL] | < 95 % | < 90 % ou homogénéité < 70 % | Revoir aliment, densité, tri | [EST] |
| Œufs cassés ou déformés | ≥ 3 % | ≥ 5 % | BI, carence calcique, ramassage | [EST] |
| Picage, plumes arrachées | observé | blessés ou morts | Réduire la lumière et la densité, vérifier sel et protéines | [EST] |

### 5.7 Objectifs chiffrés

| KPI | Référence génétique [LB-CL] | Objectif tropical proposé | Source objectif |
|---|---|---|---|
| Poids S8 / S16 / S18 | 677 g / 1 351 g / 1 493 g | idem ± 5 % | [LB-CL] |
| Homogénéité S16 | — | ≥ 80 % | [EST] |
| Mortalité élevage S0-S18 | 1-2 % (viabilité 98-99 %) | ≤ 3 % | [EST] |
| Âge à 50 % de ponte | 140-145 j | ≤ 155 j | [EST] |
| Pic de ponte | 94-96 % | ≥ 88 % | [EST] |
| Œufs par poule départ à 72 s | 323,8 | ≥ 270 | [EST] |
| Œufs par poule départ à 78 s (réforme) | ≈ 350 (interpolé entre 72 s et 80 s) | ≥ 290 | [EST] |
| Poids moyen de l'œuf à 72 s | 63,7 g | ≥ 58 g | [EST] |
| Mortalité en ponte jusqu'à 72 s | 4-5 % (viabilité 95-96 %) | ≤ 8 % | [EST] |
| IC kg aliment / kg d'œufs | 2,0-2,2 | ≤ 2,5 | [EST] |
| Poids à la réforme | 2,06 kg | ≥ 1,8 kg | [EST] |

### 5.8 Budget prévisionnel — 1 000 poussins, cycle de 78 semaines (ordre de grandeur à vérifier localement)

Hypothèses : 290 œufs par poule départ, 3 % de déclassés, 880 poules réformées, aliment poulette 7 000 kg,
aliment ponte 43 300 kg (≈ 112 g/j × 420 j × 920 poules en moyenne).

| Poste | Calcul | Montant (XAF) | Source |
|---|---|---|---|
| Poussins | 1 000 × 700 | 700 000 | [LEFISK-26] 600-750 |
| Aliment poulette (S0-S18) | 7 000 kg × 330 | 2 310 000 | quantité [LEFISK-26] ; prix [EST] |
| Aliment ponte (S19-S78) | 43 300 kg × 300 | 12 990 000 | prix [EST] (258 selon [LEFISK-26], ≈ 400-435 pour un aliment complet [SPC-2022]) |
| Vaccins, médicaments | | 350 000 | [LEFISK-26] 250 000 en élevage + rappels [EST] |
| Litière, chauffage démarrage, divers | | 300 000 | [LEFISK-26] |
| Main-d'œuvre (18 mois) | 18 × 70 000 | 1 260 000 | [LEFISK-26] |
| Plateaux, énergie, vétérinaire | | 900 000 | [LEFISK-26] 725 000 / 12 mois, ramené à 15 mois [EST] |
| Amortissement bâtiment, cages, matériel | | 600 000 | [EST] |
| **Total charges** | | **19 410 000** | |
| Œufs vendus | 281 300 œufs = 9 376 plateaux × 2 000 | 18 752 000 | [LEFISK-26] 1 900-2 100 départ ferme ; [ECOMATIN-25] 2 200-2 300 au détail |
| Poules de réforme | 880 × 2 000 | 1 760 000 | [LEFISK-26] |
| Fientes | | 200 000 | [EST] |
| **Total produits** | | **20 712 000** | |
| **Marge** | | **1 302 000** (≈ 1 302 XAF par poussin mis en place, 6,7 % des charges) | |
| Coût de revient par œuf vendu | (19 410 000 − 1 760 000 − 200 000) / 281 300 | ≈ 62 XAF (≈ 1 861 XAF par plateau) | |

Marge cible proposée : ≥ 10 % des charges [EST]. La marge est très sensible au prix de l'aliment ponte
(± 50 XAF/kg = ± 2,2 millions XAF) et au prix du plateau.

### 5.9 Paramètres ajustables par la ferme

| Code | Libellé | Défaut | Min | Max | Unité |
|---|---|---|---|---|---|
| `souche` | Souche | Lohmann Brown-Classic | — | — | liste |
| `age_reforme_s` | Âge de réforme | 78 | 60 | 100 | semaines |
| `age_transfert_j` | Âge du transfert en ponte | 112 | 98 | 126 | j |
| `duree_eclairage_ponte_h` | Durée d'éclairage en ponte | 16 | 14 | 17 | h |
| `prix_poussin` | Prix du poussin | 700 | 300 | 1 500 | XAF |
| `prix_aliment_poulette` | Prix aliment poulette | 330 | 150 | 900 | XAF/kg |
| `prix_aliment_ponte` | Prix aliment ponte | 300 | 150 | 900 | XAF/kg |
| `prix_plateau` | Prix du plateau de 30 œufs | 2 000 | 1 000 | 4 000 | XAF |
| `prix_reforme` | Prix de la poule de réforme | 2 000 | 1 000 | 5 000 | XAF |
| `seuil_ponte_pct` | Seuil bas de ponte (pack) | 60 | 30 | 90 | % |
| `ecart_ponte_alerte_points` | Baisse de ponte qui déclenche l'alerte | 5 | 3 | 10 | points |
| `intervalle_rappel_nd_j` | Intervalle des rappels Newcastle en ponte | 90 | 42 | 90 | j (point 3) |
| `duree_vide_sanitaire_j` | Durée du vide sanitaire | 21 | 14 | 90 | j |

---

## 6. Parcours `volaille.local_ameliore_84j` — Poulet local amélioré en semi-intensif

Souches : Sasso, Kuroiler et croisements améliorés vendus comme « poulet bicyclette » ou « poulet du pays ».
Semi-intensif : abri la nuit, démarrage en claustration, accès à un parcours clôturé à partir de S4-S5, aliment
complet rationné complété par le parcours. Référence de croissance : 1,5-2,0 kg en ≈ 3 mois [IITA] ; en milieu
villageois, GMQ 10-14 g/j sur 12 semaines [TZ-SK] (soit ≈ 0,9-1,2 kg à 12 s : les conditions villageoises sont
nettement en dessous de la référence IITA).

### 6.1 Phases

| Phase | Jours | Conduite | Objectif |
|---|---|---|---|
| Préparation | J-14 à J-1 | Abri désinfecté, vide ≥ 14 j | — |
| Démarrage en claustration | J0-J27 | Éleveuse, aliment démarrage chair ou poussin | Poids J28 ≥ 350 g [EST] |
| Croissance avec parcours | J28-J69 | Sortie de jour sur parcours clôturé, rentrée le soir ; aliment croissance rationné | Poids J70 ≥ 1 300 g [EST] |
| Finition | J70-J83 | Aliment finition ou croissance, parcours | Poids J84 ≥ 1 600 g [EST, bas de la fourchette IITA] |
| Vente, vide | J84 → +14 | | |

### 6.2 Normes

| Âge | Température | Densité abri | Parcours | Source |
|---|---|---|---|---|
| J0-J7 | 32-33 °C sous l'éleveuse, baisser de 2-3 °C/semaine | 30/m² | — | [EST] |
| J8-J27 | Jusqu'à l'ambiance | 15/m² | — | [EST] |
| J28-J84 | Ambiance | 5-6/m² la nuit | ≥ 3-4 m² par oiseau, ombragé, clôturé | [FAO-FP] (3-4/m² adultes, parcours au moins aussi grand) ; [EST] |

Éclairage : naturel ; lumière la nuit les 2 premières semaines [EST].

### 6.3 Protocole sanitaire (proposé, NON VALIDÉ)

Même base que le poulet de chair (§ 4.3 : Marek si non fait, ND+BI J0-J1, ND J7, Gumboro J12 et J21, ND J19), plus :

| Code étape | Jour | Maladie | Vaccin | Voie | Délai d'attente | Source |
|---|---|---|---|---|---|---|
| `variole_s6` | J42 | Variole aviaire (moustiques, parcours) | Vivant | Transfixion | 0 j | [EST], point 8 |
| `nd_rappel_s8` | J56 | Newcastle | Vivant (La Sota) | Eau | 0 j | [EST] |
| `vermifuge_s6` | J42 puis J70 | Vers ronds (parcours) | Vermifuge volaille | Eau | selon notice, **avant vente** | [EST] |
| `cocci_prev` | J0-J35 | Coccidiose (sol, parcours) | Anticoccidien dans l'aliment ou traitement sur signes | Aliment / eau | selon notice | [EST] |

### 6.4 Tâches

| Code tâche | Libellé | Jour / récurrence | Tolérance | Criticité | Mesure | Source |
|---|---|---|---|---|---|---|
| `lavage_desinfection` | Laver, désinfecter l'abri, vide | J-14 → J-1 | durée min. 14 j | critique | Produit, jours de vide | [EST] |
| `reception_poussins` | Recevoir, compter, peser | J0 | 0 | critique | Effectif, morts, poids moyen (g) | [EST] |
| `releve_quotidien` | Morts, aliment, eau, comportement | Chaque jour | −0/+1 | critique | Morts, aliment (kg), eau (l) | pack |
| `nettoyage_abreuvoirs` | Nettoyer les abreuvoirs | Chaque jour | −0/+1 | importante | Fait / non fait | pack |
| `controle_temperature` | Température éleveuse | Chaque jour J0-J27 | 0 | critique J0-J14 | Mini / maxi (°C) | [EST] |
| `vaccin_*` | Étapes § 4.3 et § 6.3 | Jour de l'étape | ± 2 (variole ± 7) | **critique** | Vaccin, lot, doses, voie, effectif | [EST] |
| `ouverture_parcours` | Première sortie sur parcours | J28 | −3/+7 | normale | Date ; parcours clôturé et ombragé (oui/non) | [EST] |
| `controle_cloture_predateurs` | Clôture, protection contre chiens, rapaces, serpents | Tous les 7 j dès J28 | ± 2 | importante | Pertes par prédateurs (nombre) | [EST] |
| `rentree_nuit` | Rentrer les oiseaux, fermer l'abri | Chaque soir dès J28 | 0 | importante | Effectif compté le soir | [EST] |
| `pesee_bihebdo` | Peser ≥ 20 oiseaux | Tous les 14 j | ± 2 | importante | Poids moyen (g) | [EST] |
| `vente` | Vente | J84 (paramètre) | −14/+14 | importante | Nombre vendu, poids, prix (XAF) | [EST] |
| `curage_vide` | Curage, désinfection, repos du parcours | Vente + 1 | −0/+3 | critique | Date | [EST] |

### 6.5 Alimentation et eau (par sujet)

| Période | Aliment | Quantité achetée [EST] |
|---|---|---|
| J0-J27 | Démarrage | ≈ 0,9 kg |
| J28-J69 | Croissance, rationné (≈ 50-70 g/j), parcours en complément | ≈ 2,6 kg |
| J70-J83 | Finition ou croissance (≈ 70-80 g/j) | ≈ 1,0 kg |
| **Total** | | **≈ 4,5 kg** ; IC global (aliment acheté + parcours) ≈ 2,8-3,5 [EST] |

Eau propre à volonté, abreuvoirs à l'ombre.

### 6.6 Seuils d'alerte

| Indicateur | Attention | Critique | Action | Source |
|---|---|---|---|---|
| Mortalité du jour | ≥ 0,3 % | ≥ 1 % (pack) | Vétérinaire ; § 3 si signes | pack + [EST] |
| Mortalité cumulée | ≥ 7 % | ≥ 10 % | Revue | [EST] |
| Pertes par prédateurs | ≥ 1 oiseau / semaine | ≥ 5 % du lot | Renforcer clôture et rentrée | [EST] |
| Poids vs objectif | < 85 % | < 75 % | Revoir ration | [EST] |
| Signes du § 4.6 | | | Même tableau | |

### 6.7 Objectifs chiffrés

| KPI | Objectif | Source |
|---|---|---|
| Poids à J84 | ≥ 1 600 g (référence 1,5-2,0 kg à ≈ 3 mois) | [IITA] ; [EST] |
| GMQ J0-J84 | ≥ 18 g/j (station) ; ≥ 12 g/j (villageois) | [EST] ; [TZ-SK] 10,2-13,8 g/j |
| Mortalité cumulée | ≤ 10 % | [EST] ; [IITA] (inférieure aux races locales) |
| IC (aliment acheté) | ≤ 3,0 | [EST] |

### 6.8 Budget prévisionnel — bande de 200 poussins (ordre de grandeur à vérifier localement)

Hypothèses : 180 vendus (10 % de pertes), 4,5 kg d'aliment acheté par poussin mis en place.

| Poste | Calcul | Montant (XAF) | Source |
|---|---|---|---|
| Poussins améliorés | 200 × 800 | 160 000 | [EST] |
| Aliment | 900 kg × 380 | 342 000 | [EST] (prix moyen démarrage/croissance) |
| Vaccins, vermifuge, vitamines | 200 × 100 | 20 000 | [EST] |
| Litière, désinfection | | 15 000 | [EST] |
| Chauffage démarrage | | 15 000 | [EST] |
| Amortissement abri, clôture | | 30 000 | [EST] |
| Main-d'œuvre familiale valorisée (3 mois) | 3 × 20 000 | 60 000 | [EST] |
| Divers | | 10 000 | [EST] |
| **Total charges** | | **652 000** | |
| Vente | 180 × 4 000 | 720 000 | [EST] (prix « poulet du pays » supérieur au poulet de chair) |
| **Marge** | | **68 000** (≈ 378 XAF par poulet vendu, 10,4 % des charges) | |

Marge cible proposée : ≥ 10 % des charges [EST].

### 6.9 Paramètres ajustables par la ferme

| Code | Libellé | Défaut | Min | Max | Unité |
|---|---|---|---|---|---|
| `souche` | Souche | Sasso | — | — | liste |
| `age_vente_j` | Âge de vente | 84 | 70 | 140 | j |
| `poids_vente_cible_g` | Poids cible | 1 600 | 1 000 | 2 500 | g |
| `age_sortie_parcours_j` | Première sortie | 28 | 21 | 42 | j |
| `ration_croissance_g_j` | Ration d'aliment en croissance | 60 | 30 | 100 | g/sujet/j |
| `prix_poussin` | Prix du poussin | 800 | 300 | 1 500 | XAF |
| `prix_aliment` | Prix moyen de l'aliment | 380 | 150 | 900 | XAF/kg |
| `prix_vente_poulet` | Prix de vente | 4 000 | 2 000 | 8 000 | XAF |
| `variole_active` | Vacciner contre la variole | oui | — | — | oui/non |
| `duree_vide_sanitaire_j` | Vide sanitaire | 14 | 14 | 60 | j |

---

## 7. Biosécurité commune aux trois parcours [EST, à valider ; principes FAO]

- **Bande unique** : un seul âge par bâtiment, tout plein / tout vide. Pas de nouveaux oiseaux dans une bande en cours.
- **Vide sanitaire** ≥ 14 jours après lavage et désinfection (21 j proposé en ponte).
- **Pédiluve** à l'entrée de chaque bâtiment, désinfectant renouvelé tous les 2 jours ou dès qu'il est sale.
- Tenue et bottes réservées à la ferme ; lavage des mains ; visiteurs limités et notés.
- Ordre de visite : des plus jeunes aux plus âgés, des sains aux malades.
- Morts ramassés chaque jour, détruits (enfouis avec chaux ou brûlés), jamais donnés aux chiens ni jetés.
- Aliment au sec, sur palettes, à l'abri des rongeurs ; eau propre (chloration hors jours de vaccin).
- Aucun contact avec les oiseaux de basse-cour ou sauvages (IAHP) ; filets aux ouvertures.
- Traitements antimicrobiens uniquement sur prescription, enregistrés avec leur délai d'attente.
