# Parcours d'élevage — Filière LAPINS (cuniculture)

> **STATUT : BROUILLON — À VALIDER PAR UN VÉTÉRINAIRE / UN ZOOTECHNICIEN**
>
> Statut cible dans le studio (D-17, P-4) : `brouillon`. Aucun protocole de ce document n'est validé.
> Toute valeur cite sa source entre crochets `[Lx]`. Une valeur sans source publique est marquée
> **« estimation, à confirmer »**. Les montants sont en **XAF entiers** (unité mineure ISO 4217 de XAF = 0
> décimale), **ordres de grandeur à vérifier localement**.
> Aucune dose de médicament n'est donnée comme prescription : les traitements sont « sur prescription
> vétérinaire », la dose et le délai d'attente viennent de l'AMM du produit utilisé.

Rédaction : 2026-12-10, branche `feat/P2-parcours-contenu-lapins-poisson`. Référence : décision D-17 (parcours
d'élevage paramétrables). Format pensé pour une conversion directe en objets de pack (codes stables `lap.*`) ;
le schéma JSON est en cours chez l'architecte, ce document n'en préjuge pas.

---

## 0. Sources

| Id | Source | Ce qu'on en tire | Fiabilité |
|----|--------|------------------|-----------|
| L1 | Lebas F., Coudert P., de Rochambeau H., Thébault R.G. (1996). *Le lapin : élevage et pathologie*. Collection FAO Production et santé animales n° 19, Rome. Ch. 5 (Pathologie), ch. 6 (Logement et matériel), ch. 7 (Conduite d'un élevage cunicole). https://www.fao.org/4/t1690f/ | Rythmes de reproduction, palpation, boîte à nid, sevrage, densités, température, ammoniac, coccidioses | Référence de base, mais données surtout européennes (le texte le dit lui-même) |
| L2 | LeFisk (2026). *Modèle de business plan — Élevage de lapins au Cameroun*. https://lefisk.cm/uploads/guides/business-plan-elevage-lapins-cameroun-lefisk.pdf | Prix camerounais (vif, carcasse, reproducteurs, fumier, aliment), hypothèses prudentes (5 portées/an, 8 lapereaux, 15 % de mortalité, 145 g/j par reproducteur) | Modèle de projet, **pas un relevé de marché** ; prix de l'aliment donné comme hypothèse |
| L3 | Kenfack A. et al. (2007). LRRD 19(3), ferme d'application de l'Université de Dschang. https://lrrd.org/lrrd19/3/kenf19039.htm | Taille de portée ≈ 6, sevrage vers 25 j dans cette ferme | Lu via résumé de recherche, **à relire en entier** |
| L4 | Moussa et al. (2023). Typologie des élevages cunicoles de Maroua (Extrême-Nord). https://www.m.elewa.org/journals/wp-content/uploads/2023/05/3.Moussa.pdf | Portée moyenne ≈ 6, ≈ 3 mises bas/an en élevage traditionnel | Lu via résumé de recherche, **à relire en entier** |
| L5 | RHDV2 en Afrique de l'Ouest : Sci. Rep. 11 (2021) s41598-021-91961-2 (Nigeria, Ibadan) ; enquête Kwara, PMC8766800 (taux d'attaque 79,8 %) ; détections GI.2 au Bénin et en Côte d'Ivoire. | Présence régionale de la VHD type 2 | Publications scientifiques ; **aucune donnée Cameroun trouvée** |
| L6 | RCP européen toltrazuril 25 mg/ml (base de l'Union des médicaments vétérinaires) : lapins d'élevage non professionnel. | Exemple d'anticoccidien autorisé chez le lapin dans l'UE | Hors Cameroun : AMM locale à vérifier |
| L7 | `packages/params/packs/global.core.json` : `species_profile` `lapin`, gestion `mixte`, gestation 31 j, catégories `lapine`, `male`, `lapereau`. | Vocabulaire existant | Pack du dépôt |

---

## 1. Points à faire trancher par l'expert

1. **Rythme de reproduction par défaut.** L1 décrit le rythme semi-intensif européen (saillie 10-12 j après la mise bas, sevrage vers 35 j) et note que des élevages africains sevrent à 2 mois faute d'aliment équilibré. L2 retient 5 portées/an. Proposé ici : saillie à **J+21 après la mise bas** (rythme ≈ 52 j), *estimation, à confirmer*. Faut-il 11 j (aliment granulé complet) ou 28-42 j (fourrages, chaleur) par défaut ?
2. **Vaccination VHD (RHD/RHDV2).** RHDV2 confirmé au Nigeria, au Bénin et en Côte d'Ivoire [L5] ; rien trouvé pour le Cameroun. Le vaccin est-il disponible et autorisé au Cameroun ? Faut-il le rendre obligatoire dans le parcours, recommandé, ou le seul geste de biosécurité ?
3. **Myxomatose** : non demandée dans la mission ; présence et vaccination au Cameroun à confirmer.
4. **Anticoccidiens** : prévention par l'aliment (aliment supplémenté) ou traitement curatif dans l'eau seulement ? Quelles molécules ont une AMM au Cameroun et quels délais d'attente ?
5. **Gale** (psoroptique des oreilles, sarcoptique) : protocole de traitement et délai d'attente (molécule, voie).
6. **Âge et poids de vente par défaut** : 105 j d'âge et 2,0 kg vif proposés (*estimation*) entre L1 (2,3-2,4 kg vers 70-90 j en Europe) et L2 (1,7 kg vers 3-4 mois au Cameroun).
7. **Seuils d'alerte** (mortalité naissance-sevrage, mortalité d'engraissement, GMQ) : tous en *estimation* ; à fixer.
8. **Densité en engraissement sous climat chaud** : L1 donne une baisse de croissance au-delà de 16 lapins/m² (climat tempéré) ; proposé 10/m² sous chaleur, *estimation*.
9. **Températures** : seuils d'alerte bâtiment 30 °C (attention) et 35 °C (critique) tirés de L1 ; faut-il les ajuster aux zones d'altitude (Ouest, Nord-Ouest) où le froid de nuit touche les nids ?
10. **Renouvellement des lapines** : taux annuel par défaut (L1 cite 131 %/an en France intensif ; proposé 50 %/an, *estimation*).

---

## 2. Vue d'ensemble des parcours

| Code | Nom (fr) | Sujet suivi | Durée | Démarrage |
|------|----------|-------------|-------|-----------|
| `lap.repro` | Lapine reproductrice — naissage | une lapine (individuel) et sa portée | cycle de 66 j (saillie → sevrage), répété ; cycles qui se chevauchent | saillie (J0) |
| `lap.repro.mise_en_place` | Mise en place des reproducteurs | lot de reproducteurs achetés | 21 j + attente de l'âge de première saillie | arrivée (J0) |
| `lap.engr` | Engraissement jusqu'à la vente | bande de lapereaux sevrés (lot) | 70 j par défaut (35 → 105 j d'âge) | sevrage (J0) |

Calendrier biologique de référence (J0 = saillie) :
`J0 saillie → J10-14 palpation → J27-28 boîte à nid → J31 mise bas (gestation 31 j [L7]) → J52 saillie suivante (MB+21) → J66 sevrage (MB+35)`.

---

## 3. Parcours `lap.repro.mise_en_place` — Mise en place des reproducteurs

### 3.1 Phases
| Phase | Jours | But |
|-------|-------|-----|
| `quarantaine` | J0 → J21 | Isoler les nouveaux animaux, observer, déparasiter si prescrit. Durée : *estimation, à confirmer* (L2 recommande une zone de quarantaine sans durée). |
| `attente_premiere_saillie` | J22 → âge de 4 à 4,5 mois (femelles) / 5 mois (mâles) | Atteindre ≈ 80 % du poids adulte avant la première saillie [L1]. |

### 3.2 Tâches
| Code | Tâche | Jour prévu | Tolérance | Criticité | Mesure à la réalisation | Source |
|------|-------|-----------|-----------|-----------|------------------------|--------|
| `lap.mep.reception` | Recevoir, identifier (tatouage oreille), peser chaque reproducteur | J0 | 0 / +1 j | importante | poids (g), identifiant, origine | L1 (identification) ; tolérance *estimation* |
| `lap.mep.obs_quarantaine` | Observer : écoulement nasal, éternuements, diarrhée, croûtes aux oreilles, maux de pattes | quotidienne J0-J21 | 0 j | importante | nb d'animaux avec signes, morts | L1 (contrôle sanitaire) |
| `lap.mep.oreilles` | Contrôler l'intérieur des oreilles (gale) | J1 et J14 | ±2 j | importante | animaux atteints (oui/non) | *estimation, à confirmer* |
| `lap.mep.vaccin_vhd` | Vaccin VHD (si retenu par l'expert, point 2) | J7 | ±3 j | **critique** | n° de lot du vaccin, nb vaccinés | *à trancher* |
| `lap.mep.pesee` | Pesée de contrôle | tous les 14 j jusqu'à la 1re saillie | ±3 j | normale | poids (g) | *estimation* |
| `lap.mep.fin_quarantaine` | Décision d'entrée dans l'élevage | J21 | 0 / +7 j | importante | décision (oui/non), motif | *estimation* |
| `lap.mep.premiere_saillie` | Première saillie quand poids ≥ 80 % du poids adulte de la race | âge 120-135 j (femelle) | ±14 j | importante | poids de la lapine (g) | L1 |

---

## 4. Parcours `lap.repro` — Lapine reproductrice (naissage)

### 4.1 Phases (J0 = saillie)
| Phase | Jours | Contenu |
|-------|-------|---------|
| `saillie_palpation` | J0 → J14 | Saillie dans la cage du mâle, palpation entre J10 et J14 [L1]. |
| `gestation` | J15 → J30 | Rationner la lapine gestante non allaitante si aliment granulé complet [L1] ; boîte à nid à J27-28 [L1]. |
| `mise_bas` | J31 (± 1) | Mise bas au calme ; retrait des morts et des enveloppes ; contrôle du nid [L1]. |
| `allaitement` | J31 → J66 | Lapereaux au nid ; ils mangent du solide vers 18-20 j d'âge [L1] ; nouvelle saillie à MB+21 (J52) *(défaut, point 1)*. |
| `sevrage` | J66 (lapereaux de 35 j) | Sevrage 2-3 j au plus tard avant la mise bas suivante [L1]. Les lapereaux passent au parcours `lap.engr`. |

### 4.2 Tâches
| Code | Tâche | Jour prévu | Tolérance | Criticité | Mesure à la réalisation | Source |
|------|-------|-----------|-----------|-----------|------------------------|--------|
| `lap.repro.controle_saillie` | Contrôle sanitaire de la lapine avant saillie (respiration, état, pattes) puis saillie chez le mâle, matin ou soir, pas aux heures chaudes | J0 | — (déclenche le cycle) | importante | mâle utilisé, saillie acceptée (oui/non), poids lapine | L1 |
| `lap.repro.palpation` | Palpation abdominale | J12 | −2 / +2 j (J10-J14 ; avant J9 inefficace, après J14 risque d'avortement) | importante | résultat (gestante / vide) | L1 |
| `lap.repro.resaillie` | Si palpation négative : représenter au mâle | J14 ou J21 | ±2 j | importante | saillie acceptée | L1 |
| `lap.repro.boite_nid` | Poser la boîte à nid propre avec litière sèche | J27 | −1 / +1 j | **critique** | fait (oui/non) | L1 |
| `lap.repro.mise_bas` | Constater la mise bas, compter, retirer morts et enveloppes | J31 | −1 / +2 j | **critique** | nés totaux, nés vivants, morts-nés | L1 ; L7 |
| `lap.repro.egalisation` | Égaliser les portées (adoptions) si plusieurs mises bas le même jour | J31-J33 | +3 j max après mise bas | normale | lapereaux transférés (nb, de → vers) | L1 |
| `lap.repro.controle_nid` | Inspecter le nid, retirer les morts | quotidienne J31-J52 | 0 j | importante | morts au nid | L1 (« inspecter chaque jour les nids ») |
| `lap.repro.eau` | Vérifier l'abreuvement (eau propre à volonté) | quotidienne | 0 j | **critique** | abreuvoir fonctionnel (oui/non) | L1 (défauts d'abreuvement, cause majeure d'entérites) |
| `lap.repro.aliment` | Distribuer l'aliment et le fourrage | quotidienne | 0 j | importante | aliment distribué (kg), fourrage (kg) | L1 ; L2 |
| `lap.repro.oreilles` | Contrôler les oreilles (gale) | hebdomadaire | ±2 j | normale | lapine atteinte (oui/non) | *estimation* |
| `lap.repro.saillie_suivante` | Saillie suivante (début du cycle suivant) | J52 (MB+21) | ±3 j | importante | voir `controle_saillie` | *estimation, point 1* |
| `lap.repro.sevrage` | Sevrer : retirer la mère ou déplacer la portée dans une cage propre, pas plus d'1 semaine d'écart d'âge par cage | J66 (35 j d'âge) | −3 / +3 j ; au plus tard 2-3 j avant la mise bas suivante | importante | lapereaux sevrés (nb), poids de la portée (g) | L1 ; tolérance *estimation* |
| `lap.repro.nettoyage_cage` | Nettoyer et désinfecter la cage et la boîte à nid après sevrage | J66 | 0 / +3 j | importante | fait | L1 |
| `lap.repro.bilan_lapine` | Bilan de la lapine (réforme si 2 palpations négatives de suite, mal de pattes, mammite) | J66 | 0 / +7 j | normale | décision (garder / réformer) | *estimation, à confirmer* |

### 4.3 Protocole sanitaire et prophylaxie (à valider)
- **Coccidioses** : principale cause de diarrhée du lapin [L1]. Prévention d'abord : cages grillagées, déjections évacuées, aliment et eau jamais souillés par les crottes [L1]. Traitement : anticoccidien sur prescription (exemple UE : toltrazuril chez le lapin [L6]) ; L1 indique que le traitement curatif s'applique à **tous** les animaux en croissance, 4-5 jours, repos, puis 4-5 jours. Molécule, dose et délai d'attente : **à trancher (point 4)**.
- **Pasteurellose / maladies respiratoires** : l'ammoniac de l'air à 20-30 ppm abîme les voies respiratoires et ouvre la porte aux pasteurelles [L1] → ventilation, nettoyage fréquent des déjections ; isoler les animaux qui éternuent ; réforme des porteurs chroniques (*estimation*). Antibiotiques : avec prudence chez le lapin (pénicillines notamment) [L1], uniquement sur prescription.
- **VHD / RHDV2** : très contagieuse (taux d'attaque 79,8 % dans l'épisode de Kwara, Nigeria [L5]). Vaccination : **point 2**. Biosécurité stricte (voir 4.5).
- **Gale** : contrôle des oreilles hebdomadaire ; traitement sur prescription (**point 5**).
- **Hygiène** : nettoyage et désinfection de chaque cage et boîte à nid après usage [L1].

### 4.4 Alimentation et eau
- Eau propre **à volonté**, en permanence : le lapin boit et mange presque 24 h/24, surtout la nuit [L1].
- Aliment granulé complet si disponible ; mâles 120-180 g/j selon le poids [L1] ; reproducteur ≈ 145 g/j (hypothèse de travail L2). Lapine gestante non allaitante rationnée ; lapine allaitante à volonté [L1].
- Fourrages locaux en complément (réduisent le coût, cf. L2) : espèces et proportions **à fixer par l'expert**.
- Mangeoires et râteliers conçus pour que les lapereaux ne s'y glissent pas et ne souillent pas l'aliment [L1].

### 4.5 Biosécurité
- Quarantaine des nouveaux animaux (parcours 3) [L2].
- Clapier fermé, surélevé, protégé des prédateurs et des vols [L2] ; pas de contact avec des lapins d'autres élevages, ni avec des lapins sauvages [L6 ; pratique générale].
- Visiteurs limités ; lavage des mains ; pas de prêt de mâle entre élevages sans quarantaine (*estimation*).
- Cadavres retirés chaque jour et éliminés (enfouissement avec chaux ou incinération, *estimation*).

### 4.6 Normes
| Code | Paramètre | Valeur | Source |
|------|-----------|--------|--------|
| `lap.norme.temp_regulation` | Plage de régulation thermique efficace | 0 à 30 °C | L1 |
| `lap.norme.temp_hyperthermie` | Hyperthermie (plus de régulation possible) | ≥ 35 °C | L1 |
| `lap.norme.temp_nid` | Température du nid à la naissance | ≥ 28 °C (30-32 °C si possible) | L1 |
| `lap.norme.nh3_air` | Ammoniac dans l'air dangereux | 20-30 ppm | L1 |
| `lap.norme.hr` | Humidité : éviter > 85 % en permanence avec 31-32 °C (mal de pattes) et < 60 % par forte chaleur | — | L1 |
| `lap.norme.lumiere` | Éclairement au niveau des femelles (bâtiment fermé) | 30-40 lux, 16 h/24 | L1 |
| `lap.norme.ratio_male` | Mâles | au moins 2 mâles même pour 10 femelles ; ≈ 1 mâle pour 3 femelles (L2) | L1 ; L2 |
| `lap.norme.cage_lapine` | Cage de lapine avec boîte à nid | profondeur ≈ 65-70 cm (tableau 52 de L1, autres dimensions à relever) | L1 (**valeurs complètes à vérifier**) |

### 4.7 Seuils d'alerte → action
| Code | Condition | Gravité | Action proposée | Source |
|------|-----------|---------|-----------------|--------|
| `lap.alerte.chaleur_attention` | Température du clapier > 30 °C | attention | Ombrage, aération, eau fraîche, éviter les saillies aux heures chaudes | L1 |
| `lap.alerte.chaleur_critique` | Température ≥ 35 °C | critique | Mesures d'urgence (mouiller le toit, ventiler), surveiller les lapines gestantes | L1 |
| `lap.alerte.mort_nid` | Mortalité naissance-sevrage de la portée > 20 % | attention ; > 30 % critique | Vérifier nid, lait de la mère, température, hygiène ; appeler le vétérinaire | L1 (15-20 % « courant » en Europe, < 10 % difficile) ; seuils *estimation* |
| `lap.alerte.palpation_neg` | 2 palpations négatives de suite pour une lapine | attention | Proposer la réforme ou un autre mâle | *estimation* |
| `lap.alerte.fertilite` | Mises bas / saillies < 70 % sur 3 mois | attention | Vérifier mâles (fertilité, surutilisation), chaleur, alimentation | L1 (73,3 % France 1992) ; seuil *estimation* |
| `lap.alerte.respiratoire` | ≥ 2 animaux avec écoulement nasal dans la semaine | attention | Isoler, vérifier ventilation et odeur d'ammoniac, vétérinaire | *estimation* |
| `lap.alerte.mortalite_brutale` | Plusieurs adultes morts en 48 h sans signe préalable | critique | **Suspicion VHD** : isoler, ne rien vendre, appeler le vétérinaire (signal de maladie) | L5 ; règle *estimation* |

### 4.8 Objectifs chiffrés (KPI cibles)
| Code | KPI | Cible | Seuil bas | Source |
|------|-----|-------|-----------|--------|
| `lap.kpi.nes_vivants` | Nés vivants / mise bas | 7 | 5 | L2 (8 lapereaux/portée, hypothèse « prudente ») ; L3, L4 (≈ 6 en conditions camerounaises) ; cible *estimation* |
| `lap.kpi.mortalite_nid` | Mortalité naissance-sevrage | ≤ 15 % | 25 % | L1 ; L2 (15 %) |
| `lap.kpi.mb_an` | Mises bas / lapine / an | 5 | 3 | L2 (5 en croisière, 3 la 1re année) ; L4 (≈ 3 en traditionnel) |
| `lap.kpi.sevres_lapine_an` | Lapereaux sevrés / lapine / an | 30 | 18 | calcul 5 × 7 × 0,85 ≈ 30 (*estimation*) ; L1 : quart supérieur français 58,7 vendus/lapine (repère haut, hors contexte) |
| `lap.kpi.fertilite` | Mises bas / saillies | ≥ 75 % | 65 % | L1 (73,3 %) ; *estimation* |

---

## 5. Parcours `lap.engr` — Engraissement jusqu'à la vente

### 5.1 Phases (J0 = sevrage, lapereaux de 35 j)
| Phase | Jours | Contenu |
|-------|-------|---------|
| `post_sevrage` | J0 → J14 | Période à plus haut risque digestif (diarrhées des lapereaux de 4 à 10 semaines d'âge [L1]) ; aucune nouvelle entrée dans la cage (hiérarchie, conflits [L1]). |
| `croissance` | J15 → J56 | Croissance ; pesées de contrôle. |
| `finition_vente` | J57 → J70 (défaut, ajustable) | Vente à 2,0 kg vif (*défaut, point 6*). |

### 5.2 Tâches
| Code | Tâche | Jour prévu | Tolérance | Criticité | Mesure à la réalisation | Source |
|------|-------|-----------|-----------|-----------|------------------------|--------|
| `lap.engr.constitution` | Constituer la bande : cages propres, lapereaux d'âge homogène (≤ 1 semaine d'écart), éliminer les chétifs | J0 | 0 / +1 j | importante | effectif, poids moyen (g) | L1 |
| `lap.engr.eau` | Vérifier eau propre à volonté | quotidienne | 0 j | **critique** | abreuvoirs fonctionnels | L1 |
| `lap.engr.aliment` | Distribuer aliment (à volonté si granulé) et fourrage | quotidienne | 0 j | importante | aliment (kg), fourrage (kg) | L1 (« toujours des aliments à disposition ») |
| `lap.engr.observation` | Observer crottes (diarrhée), ballonnement, éternuements ; compter les morts | quotidienne | 0 j | importante | morts (nb), animaux diarrhéiques (nb) | L1 |
| `lap.engr.nettoyage` | Évacuer les déjections sous les cages | 2 fois / semaine | ±1 j | importante | fait | L1 (ammoniac) ; fréquence *estimation* |
| `lap.engr.pesee` | Pesée d'un échantillon (≥ 10 lapins ou toute la bande si < 10) | J14, J28, J42, J56 | ±3 j | normale | poids moyen (g), nb pesés | *estimation* |
| `lap.engr.oreilles` | Contrôle gale | hebdomadaire | ±2 j | normale | animaux atteints | *estimation* |
| `lap.engr.vaccin_vhd` | Vaccin VHD (si retenu, point 2) | J0 à J7 selon le vaccin | ±3 j | **critique** | n° de lot, nb vaccinés | *à trancher* |
| `lap.engr.verif_delai` | Vérifier qu'aucun délai d'attente n'est en cours avant la vente | J68 | 0 j | **critique** | traitement en cours (oui/non), date de fin du délai | règle générale ; à aligner sur le module antimicrobiens |
| `lap.engr.vente` | Vendre (vif ou carcasse) | J70 | −7 / +14 j | importante | nb vendus, poids vif total (kg), prix (XAF) | L2 ; tolérance *estimation* |
| `lap.engr.vide_sanitaire` | Nettoyer, désinfecter les cages après la bande | J71 | 0 / +3 j | importante | fait | L1 |

### 5.3 Sanitaire, alimentation, biosécurité
Identiques au parcours `lap.repro` (4.3 à 4.5), avec en plus : traitement anticoccidien éventuel appliqué à **toute** la bande [L1] et respect du délai d'attente avant vente.

### 5.4 Normes
| Code | Paramètre | Valeur | Source |
|------|-----------|--------|--------|
| `lap.norme.densite_engr` | Densité en cage grillagée | 10 lapins/m² par forte chaleur (*estimation*) ; > 16/m² réduit la croissance en climat tempéré | L1 (tableau 53) |
| `lap.norme.ic_europe` | Indice de consommation engraissement, aliment complet | 3 à 3,5 kg/kg | L1 |

### 5.5 Seuils d'alerte → action
| Code | Condition | Gravité | Action | Source |
|------|-----------|---------|--------|--------|
| `lap.alerte.diarrhee` | ≥ 5 % de la bande avec diarrhée sur 48 h | critique | Vétérinaire ; coprologie ; vérifier eau et aliment | *estimation* ; L1 (coccidies, entérites) |
| `lap.alerte.mortalite_engr` | Mortalité cumulée de la bande > 8 % | attention ; > 12 % critique | Enquête sanitaire, vétérinaire | *estimation* (L2 : 15 % de mortalité totale avant vente) |
| `lap.alerte.gmq` | GMQ depuis le sevrage < 15 g/j à la pesée | attention | Vérifier aliment, eau, densité, coccidiose | *estimation* |
| `lap.alerte.retard_vente` | Bande non vendue à J84 | attention | « Un lapin prêt sans acheteur continue de manger » : vendre | L2 |

### 5.6 Objectifs chiffrés
| Code | KPI | Cible | Seuil bas | Source |
|------|-----|-------|-----------|--------|
| `lap.kpi.gmq` | GMQ sevrage-vente | 20 g/j | 15 g/j | *estimation* (600 g → 2 000 g en 70 j) |
| `lap.kpi.poids_vente` | Poids vif à la vente | 2,0 kg | 1,7 kg | L2 (1,7 kg vers 3-4 mois) ; L1 (2,3-2,4 kg Europe) ; cible *estimation* |
| `lap.kpi.survie_engr` | Survie sevrage-vente | ≥ 92 % | 88 % | *estimation* |
| `lap.kpi.ic_engr` | IC engraissement (kg aliment / kg gain) | 4,0 | 5,0 | L1 (3-3,5 en Europe) ; cible tropicale *estimation* |

---

## 6. Budget prévisionnel (ordre de grandeur à vérifier localement)

### 6.1 Atelier naisseur-engraisseur, 10 lapines + 2 mâles, une année de croisière
Hypothèses : 5 mises bas/lapine/an, 7 nés vivants, 15 % de pertes avant vente → 30 vendus/lapine/an → 300 lapins ; 2,0 kg vif ; indice global (reproducteurs compris) 4,0 kg d'aliment par kg vif vendu (*estimation*).

| Poste | Calcul | Montant (XAF) | Source |
|-------|--------|---------------|--------|
| **Produits** | | | |
| Vente lapins vifs | 300 × 2,0 kg × 2 500 XAF/kg | 1 500 000 | L2 (2 500 XAF/kg vif) |
| Fumier | 20 sacs × 750 XAF | 15 000 | L2 (500-1 000 XAF/sac) |
| **Total produits** | | **1 515 000** | |
| **Charges** | | | |
| Aliment | 600 kg vif × 4,0 × 260 XAF/kg | 624 000 | L2 (258 XAF/kg, hypothèse) ; IC *estimation* |
| Renouvellement reproducteurs | 5 lapines × 12 500 XAF | 62 500 | L2 (10 000-15 000 XAF/tête) ; taux 50 % *estimation* |
| Vétérinaire et prophylaxie | forfait | 30 000 | *estimation* (L2 : 50 000 XAF pour 24 reproducteurs) |
| Eau, électricité, litière | forfait | 30 000 | L2 (30 000 XAF) |
| Amortissement clapier et matériel | 250 000 XAF sur 5 ans | 50 000 | *estimation* (L2 : clapier 350 000 XAF pour 30 cases) |
| **Total charges** | | **796 500** | |
| **Marge brute** | | **718 500** (≈ 47 %) | calcul |

L'aliment pèse ≈ 78 % des charges ; L2 trouve 86 %. Sensibilité (L2) : chaque +60 XAF/kg d'aliment ≈ −144 000 XAF de marge sur cet atelier (calcul : 2 400 kg × 60).

### 6.2 Par bande d'engraissement (50 lapereaux sevrés)
| Poste | Calcul | Montant (XAF) |
|-------|--------|---------------|
| Valeur de cession des sevrés (interne) | 50 × 1 500 | 75 000 (*estimation*) |
| Aliment | 46 vendus × 1,4 kg de gain × 4,0 × 260 | 66 976 |
| Prophylaxie, divers | forfait | 5 000 (*estimation*) |
| **Charges** | | **146 976** |
| **Produit** | 46 × 2,0 kg × 2 500 | **230 000** |
| **Marge** | | **83 024** (≈ 36 %) |

Marge cible du parcours : ≥ 35 % du produit (*estimation, à confirmer*).

---

## 7. Paramètres ajustables par la ferme (D-17, P-3)

| Code | Paramètre | Défaut | Min | Max | Unité | Source du défaut |
|------|-----------|--------|-----|-----|-------|------------------|
| `intervalle_mb_saillie_j` | Délai mise bas → nouvelle saillie | 21 | 0 | 56 | j | *estimation* (point 1) ; L1 |
| `age_sevrage_j` | Âge au sevrage | 35 | 28 | 56 | j | L1 |
| `age_premiere_saillie_j` | Âge à la 1re saillie (femelle) | 130 | 120 | 210 | j | L1 (4 à 7 mois) |
| `duree_engraissement_j` | Durée sevrage → vente | 70 | 35 | 120 | j | *estimation* ; L1 |
| `poids_vente_kg` | Poids vif de vente | 2,0 | 1,5 | 3,0 | kg | L2 ; L1 |
| `prix_aliment_xaf_kg` | Prix de l'aliment | 260 | 150 | 500 | XAF/kg | L2 (200-400 dans sa sensibilité) |
| `prix_vente_vif_xaf_kg` | Prix de vente au kg vif | 2 500 | 1 500 | 4 000 | XAF/kg | L2 |
| `prix_vente_carcasse_xaf_kg` | Prix au kg de carcasse | 4 000 | 2 500 | 6 000 | XAF/kg | L2 |
| `prix_reproducteur_xaf` | Prix d'un reproducteur | 12 500 | 5 000 | 30 000 | XAF | L2 |
| `densite_engr_m2` | Densité en engraissement | 10 | 6 | 16 | lapins/m² | L1 ; *estimation* |
| `taux_renouvellement_pct` | Renouvellement annuel des lapines | 50 | 20 | 130 | % | *estimation* ; L1 |

Figés (non ajustables) : gestation 31 j [L7], fenêtre de palpation J10-J14 [L1], boîte à nid à J27 [L1], seuils de température [L1], protocole sanitaire (après validation).

---

## 8. Ce que le modèle de données devra gérer (pour l'architecte)

1. **Gestion mixte** (`management: "mixte"` déjà dans L7) : la **lapine** est suivie individuellement (cycles saillie → palpation → mise bas → sevrage), la **portée** est un sous-groupe rattaché à la mère jusqu'au sevrage, puis plusieurs portées sevrées la même semaine forment une **bande** (`batch`) d'engraissement.
2. **Cycles qui se chevauchent** : la saillie suivante (J52) a lieu avant le sevrage (J66). Le moteur doit accepter deux instances de parcours actives pour la même lapine, ou un parcours cyclique.
3. **Adoptions / égalisation** : transferts de lapereaux entre portées dans les 3 jours après la mise bas [L1] → mouvement entre sous-groupes, effectifs nés/sevrés par mère d'origine et par mère adoptive.
4. **Indicateurs par lapine** : nés vivants, sevrés, intervalle entre mises bas, taux de palpations positives → réforme.
5. **Catégories** : ajouter peut-être `engraissement` aux catégories de `lapin` dans `global.core.json` (aujourd'hui `lapine`, `male`, `lapereau`).
6. **Maladies à créer dans le pack** (aucune n'existe pour `lapin`) : `coccidiose_lapin`, `pasteurellose`, `vhd` (RHD, liste OMSA), `gale_lapin`, éventuellement `myxomatose` (liste OMSA) — statut « à déclaration » à confirmer par l'expert.
7. **Délai d'attente** avant vente, relié au module antimicrobiens.
