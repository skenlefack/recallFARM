# Parcours d'élevage — Filière POISSON (pisciculture)

> **STATUT : BROUILLON — À VALIDER PAR UN VÉTÉRINAIRE / UN AQUACULTEUR**
>
> Statut cible dans le studio (D-17, P-4) : `brouillon`. Aucun protocole de ce document n'est validé.
> Toute valeur cite sa source entre crochets `[Px]`. Une valeur sans source publique est marquée
> **« estimation, à confirmer »**. Montants en **XAF entiers** (XAF = 0 décimale ISO 4217),
> **ordres de grandeur à vérifier localement** : aucun prix camerounais récent et publié n'a été trouvé
> pour l'aliment poisson, les alevins et le poisson frais.
> Aucun traitement n'est donné comme prescription : molécule, dose et délai d'attente viennent de l'AMM
> du produit et du vétérinaire.

Rédaction : 2026-12-10, branche `feat/P2-parcours-contenu-lapins-poisson`. Référence : D-17 (parcours
d'élevage, filière poisson ajoutée par le PO, P-7). Codes stables `pis.*` pour la conversion en pack.

---

## 0. Sources

| Id | Source | Ce qu'on en tire |
|----|--------|------------------|
| P1 | El-Sayed A.-F.M. (2013). *Tilapia feed management practices in sub-Saharan Africa*. In Hasan & New (éd.), *On-farm feeding and feed management in aquaculture*, FAO Fisheries and Aquaculture Technical Paper 583, p. 377-405. https://www.fao.org/fi/static-media/FI/CDrom/T583/root/14.pdf | Pratiques au Cameroun (chaulage 10-30 kg/100 m², densités 1-4/m², polyculture 1-2 tilapias + 1 clarias/m², IC des aliments locaux 0,95 à > 6), rendements |
| P2 | Hecht T. (2013). *A review of on-farm feed management practices for North African catfish (Clarias gariepinus) in sub-Saharan Africa*. FAO TP 583, p. 463-479. https://www.fao.org/fi/static-media/FI/CDrom/T583/root/17.pdf | Table de rationnement selon température et poids, IC, densités en étang et en bacs, biomasse critique, tri, cannibalisme, chaulage, fertilisation |
| P3 | FAO (2017). *Doing aquaculture as a business for small- and medium-scale farmers. Module 1: The technical dimension of commercial aquaculture*. ISBN 978-92-5-109807-3. https://www.fao.org/fi/static-media/MeetingDocuments/BlueHope/secondmeeting/Aquaculture/Aquaculture%20as%20business%20Module%201.pdf | Table de rationnement tilapia en semi-intensif (tableau 7), essai densité/poids (tableau 4, Green et al. 1994), ammoniac, nitrites, chaulage |
| P4 | FAO Training Series, *Improving pond water quality* (section 2 du manuel x6709e ; intitulé exact du manuel à vérifier). http://www.fao.org/fishery/static/FAO_Training/FAO_Training/General/x6709e/x6709e02.htm | Oxygène dissous minimum/préféré par espèce, pH, transparence (Secchi), signes et mesures d'urgence |
| P5 | FAO AFFRIS, *Table 28 — Feeding table for tilapia using formulated feed under intensive farming system*. https://www.fao.org/fileadmin/user_upload/affris/docs/tilapiaT28.pdf | Densités et rationnement en alevinage (étang, bacs, cages) |
| P6 | de Graaf G. & Janssen H. (1996). *Artificial reproduction and pond rearing of the African catfish Clarias gariepinus in sub-Saharan Africa — A handbook*. FAO Fisheries Technical Paper 362. https://www.fao.org/4/W3595E/W3595E00.htm | 2 à 10 juvéniles/m² ↔ 500 à 200 g en 6 mois ; max. 10/m² ; protéines 35-40 % (alevins), 30-35 % (grossissement) — **lu via résumé de recherche, à relire** |
| P7 | Règlement (UE) 2019/6, art. 115 § 1 d) (utilisation hors AMM chez les espèces aquatiques). https://www.legislation.gov.uk/eur/2019/6/article/115/adopted | Délais d'attente minimaux en degrés-jours |
| P8 | OMSA (WOAH). Fiche maladie *Tilapia lake virus* (2022) ; maladie inscrite à la liste du Code aquatique en 2022. https://www.woah.org/app/uploads/2022/11/f-woah-tilv-disease-card-sept-2022.pdf | Maladie à déclaration |
| P9 | SRAC Fact Sheet 282, *Tank culture of tilapia* (Southern Regional Aquaculture Center, USA). | Croissance optimale 27-29 °C ; stress entre 10 et 16 °C — **lu via résumé de recherche** |
| P10 | Mémoire de master, pisciculture à Fokoué (Ouest-Cameroun), 2010. https://www.memoireonline.com/03/20/11725/ | Repère historique : tilapia ≈ 1 000 XAF/kg en 2010 (**ancien, non utilisable tel quel**) |
| P11 | `packages/params/packs/global.core.json` | Aucun `species_profile` poisson aujourd'hui (à créer) |

---

## 1. Points à faire trancher par l'expert

1. **Médicaments autorisés au Cameroun pour le poisson** : existe-t-il des produits avec AMM pour le tilapia / le clarias ? À défaut, quelle règle de délai d'attente appliquer ? Proposé : en l'absence de règle nationale, la règle européenne de la cascade [P7] — 500 degrés-jours si le produit n'est autorisé pour aucune espèce de rente (≈ 18 jours à 28 °C), 25 degrés-jours au minimum si le délai le plus long est zéro. **À confirmer avec le MINEPIA.**
2. **Bains de sel, permanganate, formol** : doses, durées, autorisation. Aucune dose n'est inscrite ici.
3. **Alevins mâles (inversion sexuelle hormonale à la 17α-méthyltestostérone)** : pratique répandue ailleurs (P1 cite le tilapia tout-mâle en Côte d'Ivoire, Ghana, Kenya, Ouganda, Zambie) ; statut réglementaire au Cameroun ? Le parcours tilapia par défaut suppose des alevins mâles achetés ; sinon il faut un parcours « sexes mélangés » avec récolte plus précoce ou poisson prédateur (clarias « police »).
4. **Densité par défaut du tilapia** : 2/m² proposé (P1 : 1-4/m² en semi-intensif ; 5-8/m² en commercial avec aliment complet). Avec aération ? Sans ?
5. **Prix** : aliment extrudé, alevins, tilapia et clarias frais. Toutes les valeurs de prix sont des *estimations* faute de source publique récente.
6. **Températures d'altitude** (Ouest, Nord-Ouest : eau plus froide) : faut-il un parcours « altitude » avec un cycle plus long, ou un seul parcours avec la durée en paramètre ?
7. **Seuils de mortalité journalière** et d'écart de croissance : *estimations*, à fixer.
8. **Alevinage** (section 6) : à inclure dès la première version ou plus tard ? La reproduction artificielle du clarias (injection hormonale) est hors champ de ce brouillon.
9. **Maladies à créer dans le pack** et statut de déclaration (TiLV est inscrite OMSA [P8]).

---

## 2. Vue d'ensemble

| Code | Nom (fr) | Unité d'élevage | Durée par défaut | Démarrage |
|------|----------|-----------------|------------------|-----------|
| `pis.tilapia.etang` | Tilapia du Nil (*Oreochromis niloticus*) — grossissement en étang | étang (m²) | 21 j de préparation + 180 j | assec / préparation (J−21), empoissonnement J0 |
| `pis.clarias.etang` | Silure africain (*Clarias gariepinus*) — grossissement en étang | étang (m²) | 21 j + 210 j | idem |
| `pis.clarias.bac` | Silure africain — grossissement en bacs hors-sol | bac (m³) | 7 j + 160 j | nettoyage (J−7), empoissonnement J0 |
| `pis.tilapia.alevinage` *(optionnel)* | Prégrossissement d'alevins de tilapia | étang ou bac | 60 j | J0 |

Règles communes à tous les parcours poisson (section 7) : qualité d'eau, rationnement selon la **biomasse estimée** par pêche de contrôle, coupures électriques, délais d'attente en degrés-jours.

---

## 3. Parcours `pis.tilapia.etang` — Tilapia en étang

### 3.1 Phases
| Phase | Jours | Contenu |
|-------|-------|---------|
| `preparation` | J−21 → J−1 | Assec 2-3 semaines jusqu'à fissuration du fond [P1, Malawi] ; chaulage 10-30 kg de chaux vive / 100 m² [P1, pratique camerounaise, Pouomogne 2007] ; fumure ; mise en eau ; attendre 7-10 j avant d'empoissonner [P1]. |
| `demarrage` | J0 → J30 | Alevins mâles 10-20 g ; aliment 5 → 3 % de la biomasse/jour, 2 repas [P3]. |
| `croissance` | J31 → J120 | Juvéniles 20-100 g : 3 → 2 %/jour [P3]. |
| `finition` | J121 → J180 | > 100 g : 2 → 1,5 %/jour [P5] ; récolte à 300 g (défaut). |
| `recolte` | J180 (ajustable) | Jeûne, vidange, tri, vente. |

### 3.2 Tâches
| Code | Tâche | Jour prévu | Tolérance | Criticité | Mesure à la réalisation | Source |
|------|-------|-----------|-----------|-----------|------------------------|--------|
| `pis.til.assec` | Vider l'étang, laisser sécher jusqu'à fissuration, enlever la vase | J−21 | ±7 j | importante | fait ; durée d'assec (j) | P1 |
| `pis.til.digues` | Réparer digues, moine, grilles anti-prédateurs | J−14 | ±7 j | importante | fait | *estimation* |
| `pis.til.chaulage` | Chauler le fond humide (chaux vive) | J−14 | ±3 j | importante | chaux (kg) ; pH du sol ou de l'eau | P1 (10-30 kg/100 m²) ; P2 (100-150 kg/ha de chaux vive sur fond humide) |
| `pis.til.fumure` | Fumure de fond (fiente de volaille ou fumier) | J−10 | ±3 j | normale | fumure (kg) | P1 (2 t/ha de fiente + 3-4 t/ha de fumier bovin, Malawi) |
| `pis.til.mise_eau` | Mise en eau | J−9 | ±2 j | importante | hauteur d'eau (cm) | P1 (7-10 j avant empoissonnement) |
| `pis.til.controle_eau_avant` | Contrôler l'eau avant empoissonnement : pH matin, transparence, couleur verte | J−1 | 0 / +2 j | **critique** | pH, Secchi (cm), température (°C) | P4 |
| `pis.til.empoissonnement` | Acclimater (égaliser la température des sacs 15-20 min) puis lâcher les alevins ; compter et peser un échantillon | J0 | 0 / +3 j | **critique** | nombre lâché, poids moyen (g), morts au transport | P3 (pesée d'échantillon) ; acclimatation *estimation* |
| `pis.til.nourrissage` | Nourrir à heure et lieu fixes, observer l'appétit ; ne pas nourrir si poissons en surface le matin | quotidienne, 2 repas | ±2 h | importante | aliment distribué (kg), appétit (bon / moyen / faible) | P3 ; P2 (nourrir selon la réponse) |
| `pis.til.observation` | Tour d'étang au lever du jour : poissons qui « pipent » en surface, morts, prédateurs, fuites | quotidienne (6 h-8 h) | ±1 h | **critique** | morts comptés (nb), comportement | P4 (signes de manque d'oxygène) |
| `pis.til.oxygene` | Mesurer O₂ dissous et température au lever du jour (si l'exploitation a un kit ou une sonde) | quotidienne | ±1 h | importante | O₂ (mg/L), T (°C) | P4 |
| `pis.til.ph_secchi` | pH au lever du jour et transparence au disque de Secchi (entre 9 h et 15 h) | hebdomadaire | ±2 j | importante | pH, Secchi (cm) | P4 |
| `pis.til.fertilisation` | Fertilisation d'entretien si Secchi > 60 cm | hebdomadaire (conditionnelle) | ±2 j | normale | fertilisant (kg) | P1 (5 kg/100 m²/semaine, Kenya) ; P4 |
| `pis.til.peche_controle` | Pêche de contrôle : peser ≥ 30 poissons (*estimation*), recalculer biomasse et ration | J14 puis tous les 14 j | ±3 j | importante | poids moyen (g), nb pesés, biomasse estimée (kg) | P2 (ration par période de 2 semaines) ; P3 |
| `pis.til.jeune` | Arrêter l'aliment avant récolte | J178 | ±1 j | normale | fait | *estimation* (24-48 h, pratique courante) |
| `pis.til.verif_delai` | Vérifier qu'aucun délai d'attente n'est en cours | J178 | 0 j | **critique** | traitement en cours (oui/non) ; degrés-jours restants | P7 |
| `pis.til.recolte` | Vidange, pêche totale, tri, pesée, vente | J180 | −14 / +30 j | importante | nb récoltés, biomasse (kg), poids moyen (g), prix (XAF/kg) | P3 ; tolérance *estimation* |

### 3.3 Alimentation (rationnement en % de la biomasse par jour)
| Poids moyen | Taux (%/j) | Repas/j | Taille du granulé | Source |
|-------------|-----------|---------|-------------------|--------|
| 1-5 g | 10 → 5 | 4 | 1-1,5 mm | P3 (tableau 7) ; P5 |
| 5-20 g | 5 → 3 | 2 | 1,5-2 mm | P3 |
| 20-100 g | 3 → 2 | 2 | 2 mm | P3 |
| 100-250 g | 2 → 1,5 | 2 | 3 mm | P5 |
| > 250 g | 1,5 | 1-2 | 3-4 mm | P5 ; P3 |

- Aliment : granulé 28-32 % de protéines brutes (finition 28 %) [P1, tableau 6, référence Côte d'Ivoire] ; aliments de ferme : IC de 0,95 à plus de 6 selon la qualité [P1] ; son et tourteaux seuls (aliment de complément) : 3 à 5 kg/kg de gain [P3].
- Ration du jour = biomasse estimée × taux. Biomasse = effectif estimé × poids moyen de la dernière pêche de contrôle.
- Réduire ou supprimer l'aliment si O₂ bas, eau froide, poissons sans appétit [P4].

### 3.4 Protocole sanitaire (à valider)
- **Prévention d'abord** : densité raisonnable, aliment non avarié, pas d'excès d'aliment (pollution, manque d'oxygène) [P4], assec et chaulage entre cycles [P1 ; P2].
- **Mortalités** : enlever et compter les morts chaque matin ; une mortalité massive au lever du jour évoque d'abord un **manque d'oxygène** [P4].
- **Maladies à surveiller** : infections bactériennes (streptococcoses, *Aeromonas*), parasites des branchies et de la peau, et **TiLV (virus du lac de Tilapia), maladie inscrite à la liste de l'OMSA** [P8] → toute mortalité anormale inexpliquée de tilapias = signal au vétérinaire / services vétérinaires. *Liste des maladies à compléter par l'expert.*
- **Traitements** : uniquement sur prescription ; aucun antibiotique en prévention. Délai d'attente : AMM du produit, sinon point 1 [P7].

### 3.5 Biosécurité
- Alevins d'une écloserie connue ; pas de poissons sauvages introduits (*estimation*).
- Grilles à l'entrée et à la sortie d'eau (poissons sauvages, prédateurs) ; clôture contre loutres, serpents, oiseaux (*estimation*).
- Matériel (épuisettes, seaux, filets) propre à chaque étang ou désinfecté entre étangs (*estimation*).
- Cadavres enfouis avec de la chaux, jamais rejetés à l'eau (*estimation*).

### 3.6 Normes d'eau
| Code | Paramètre | Valeur | Source |
|------|-----------|--------|--------|
| `pis.norme.o2_tilapia` | O₂ dissous adultes | minimum 2 mg/L ; préféré ≥ 4 mg/L (≥ 50 % de saturation) ; œufs et juvéniles ≥ 70 % de saturation | P4 |
| `pis.norme.ph` | pH au lever du jour | 6,5 à 8,5 ; mortel < 4,5 ou ≥ 11 ; reproduction gênée < 5,5 ; juvéniles gênés > 9 | P4 |
| `pis.norme.secchi` | Transparence | 40-60 cm = optimum ; < 25 cm = fort risque de manque d'O₂ la nuit ; > 60 cm = pas assez de nourriture naturelle | P4 |
| `pis.norme.nh3` | Ammoniac non ionisé (NH₃) | 0,2-0,5 mg/L = stress ; 1,0-1,5 mg/L = mortel | P3 |
| `pis.norme.no2` | Nitrites | mortel de 1,5 à 20 mg/L | P3 |
| `pis.norme.temp_tilapia` | Température | croissance optimale 27-29 °C ; stress à 10-16 °C | P9 |
| `pis.norme.ph_chaulage` | Chauler si pH | entre 5,5 et 6,5 ; éviter l'eau < 5,5 | P3 |
| `pis.norme.densite_tilapia` | Densité | 1-4/m² semi-intensif ; 5-8/m² commercial | P1 |

### 3.7 Seuils d'alerte → action
| Code | Condition | Gravité | Action | Source |
|------|-----------|---------|--------|--------|
| `pis.alerte.o2_bas` | O₂ < 4 mg/L au lever du jour | attention | Réduire l'aliment, renouveler l'eau | P4 |
| `pis.alerte.o2_critique` | O₂ < 2 mg/L ou poissons qui pipent en surface | critique | **Arrêter l'aliment**, apport d'eau neuve, vider l'eau du fond, aérer, réduire la densité | P4 |
| `pis.alerte.secchi_bas` | Secchi < 25 cm | attention (critique si 2-3 j de ciel couvert) | Pas de fumure, moins d'aliment, surveiller O₂ à l'aube | P4 |
| `pis.alerte.ph` | pH matin < 6,5 ou > 8,5 | attention | < 6,5 : chaulage ; > 8,5 : vérifier NH₃, renouveler l'eau | P4 ; P3 |
| `pis.alerte.mortalite_jour` | Morts du jour > 0,5 % de l'effectif estimé | attention ; > 1 % critique | Contrôler l'eau, appeler le vétérinaire ; si tilapias et cause inconnue : signal de maladie (TiLV) | *estimation* ; P8 |
| `pis.alerte.croissance` | Poids moyen à la pêche de contrôle < 80 % de la courbe cible | attention | Vérifier ration, qualité de l'aliment, température, densité | *estimation* |
| `pis.alerte.appetit` | Appétit faible 2 jours de suite | attention | Contrôler O₂, T °C, signes de maladie | P2 (nourrir selon la réponse) |

### 3.8 Objectifs chiffrés
| Code | KPI | Cible | Seuil bas | Source |
|------|-----|-------|-----------|--------|
| `pis.kpi.til_survie` | Survie empoissonnement → récolte | ≥ 85 % | 75 % | P3 (93-97 % en essai, Honduras) ; cible *estimation* |
| `pis.kpi.til_poids` | Poids moyen à la récolte | 300 g | 200 g | *estimation* ; P3 (249 g en 150 j à 1/m² avec aliment 23 % PB) |
| `pis.kpi.til_ic` | IC (kg aliment / kg de gain) | 1,8 | 2,5 | P3 (2,0-2,7 en essai) ; P1 (1,3 en étang fertilisé, Kenya) |
| `pis.kpi.til_rendement` | Rendement | 0,5 kg/m²/cycle | 0,3 | calcul (2/m² × 85 % × 0,3 kg) ; P1 (2,5-15 t/ha/an en commercial) |
| `pis.kpi.til_croissance` | Croissance journalière | 1,6 g/j | 1,0 | calcul (15 → 300 g en 180 j), *estimation* |

---

## 4. Parcours `pis.clarias.etang` — Silure africain en étang

### 4.1 Phases
| Phase | Jours | Contenu |
|-------|-------|---------|
| `preparation` | J−21 → J−1 | Comme le tilapia (assec, chaulage, mise en eau) [P2]. |
| `demarrage` | J0 → J60 | Juvéniles ≈ 15 g (Isyagi et al. déconseillent < 6 g pour le grossissement [P2]) ; 3 repas/j pendant ≈ 2 mois [P2]. |
| `croissance` | J61 → J180 | 2 repas/j [P2] ; tri en tailles pour limiter le cannibalisme. |
| `finition_recolte` | J181 → J210 | Récolte à 600 g (défaut) ; récoltes partielles possibles pour rester sous la biomasse critique. |

### 4.2 Tâches
Mêmes tâches de préparation, d'observation, de qualité d'eau et de récolte que le tilapia (codes `pis.til.*` repris en `pis.cla.*`), avec ces différences :

| Code | Tâche | Jour prévu | Tolérance | Criticité | Mesure à la réalisation | Source |
|------|-------|-----------|-----------|-----------|------------------------|--------|
| `pis.cla.empoissonnement` | Empoissonner des juvéniles de taille homogène (≈ 15 g) | J0 | 0 / +3 j | **critique** | nb, poids moyen (g) | P2 |
| `pis.cla.nourrissage` | Nourrir à heure et lieu fixes : 3 repas/j jusqu'à J60, puis 2 | quotidienne | ±2 h | importante | aliment (kg), appétit | P2 |
| `pis.cla.peche_controle` | Pêche de contrôle et nouvelle ration | tous les 14 j | ±3 j | importante | poids moyen (g), biomasse estimée (kg) | P2 (ration pour 2 semaines, révisée toutes les 4-6 semaines selon P6) |
| `pis.cla.tri` | Trier par taille (les gros mangent les petits) ; séparer en 2 étangs si possible | J30 et J60 | ±7 j | importante | nb par classe de taille | P2 (cannibalisme) ; jours *estimation* |
| `pis.cla.eclaircie` | Récolte partielle si la biomasse estimée approche 1,5 kg/m² | conditionnelle | — | importante | biomasse retirée (kg) | P2 (biomasse critique 15-20 t/ha en eau stagnante) |
| `pis.cla.recolte` | Récolte et vente | J210 | −30 / +30 j | importante | nb, biomasse (kg), poids moyen (g), prix | P2 |

### 4.3 Alimentation — ration journalière (% de la biomasse) selon la température de l'eau [P2, tableau 5, d'après Hogendoorn et al. 1983]
| T °C | 1-10 g | 10-25 g | 25-50 g | 50-100 g | 100-300 g | 300-800 g |
|------|--------|---------|---------|----------|-----------|-----------|
| 24 | 8,1 | 6,0 | 4,0 | 3,0 | 2,5 | 2,2 |
| 26 | 9,5 | 6,6 | 5,1 | 3,6 | 3,2 | 2,8 |
| 28 | 10,0 | 7,0 | 5,5 | 4,0 | 3,5 | 3,1 |
| 30 | 9,8 | 6,8 | 5,3 | 3,7 | 3,2 | 2,9 |
| 32 | 9,5 | 6,5 | 5,0 | 3,5 | 3,0 | 2,8 |

(Le tableau source couvre aussi 16 à 22 °C.) La table n'est qu'un guide : nourrir à satiété en observant la réponse [P2]. Granulé flottant extrudé 30-35 % de protéines préféré par les éleveurs [P2] ; alevins 35-40 % [P6].

### 4.4 Sanitaire, biosécurité
Comme le tilapia (3.4, 3.5). Spécificités : le cannibalisme est la première cause de pertes chez les jeunes [P2] ; le clarias respire l'air et supporte un O₂ très bas, ce qui **masque** une eau dégradée (*estimation*).

### 4.5 Normes et seuils propres au clarias
| Code | Paramètre | Valeur | Source |
|------|-----------|--------|--------|
| `pis.norme.o2_clarias` | O₂ dissous | adultes : 1 mg/L ou moins supporté (respiration aérienne) ; préféré ≥ 3 mg/L (35 % de saturation) ; œufs et juvéniles ≥ 90 % de saturation | P4 |
| `pis.norme.densite_clarias_etang` | Densité en étang | 2 à 10/m² (max. 10/m²) | P6 ; P2 |
| `pis.norme.biomasse_critique_etang` | Biomasse critique, eau stagnante | 15-20 t/ha (1,5-2 kg/m²) ; 40 t/ha avec renouvellement d'eau complet tous les 4 jours | P2 |
| `pis.norme.temp_clarias` | Température | 26-28 °C : 1 g → 800 g en 7 mois | P2 |

Alerte spécifique : `pis.alerte.biomasse` — biomasse estimée > 1,5 kg/m² → **critique** : récolte partielle ou arrêt de croissance attendu [P2]. Les autres alertes (pH, NH₃, Secchi, mortalité, croissance) sont celles du tilapia ; l'alerte O₂ se déclenche à < 3 mg/L (attention) pour le clarias [P4].

### 4.6 Objectifs chiffrés
| Code | KPI | Cible | Seuil bas | Source |
|------|-----|-------|-----------|--------|
| `pis.kpi.cla_survie` | Survie | ≥ 80 % | 65 % | *estimation* (cannibalisme) |
| `pis.kpi.cla_poids` | Poids moyen à la récolte | 600 g | 400 g | P2 (800 g en 7 mois à 26-28 °C) ; P6 ; cible *estimation* |
| `pis.kpi.cla_ic` | IC | 1,4 | 1,8 | P2 (1,2 de 25 à 800 g ; 1,0 possible en bonne gestion ; 1,3 au Nigeria) |
| `pis.kpi.cla_rendement` | Rendement | 1,4 kg/m²/cycle | 1,0 | calcul (3/m² × 80 % × 0,6 kg) ; P2 (15-24 t/ha/cycle en étang semi-intensif) |

---

## 5. Parcours `pis.clarias.bac` — Silure africain en bacs hors-sol

### 5.1 Phases
| Phase | Jours | Contenu |
|-------|-------|---------|
| `preparation` | J−7 → J−1 | Nettoyage, désinfection, remplissage, vérification de la pompe et du secours électrique. |
| `demarrage` | J0 → J30 | Juvéniles 11-12 g [P2] ; 5-6 repas/j en forte densité [P2]. |
| `grossissement` | J31 → J160 | Pesée hebdomadaire ou tous les 10 j [P2] ; tri. |
| `recolte` | J160 (ajustable) | 420 à > 850 g en ≈ 154 j à 26-28 °C [P2]. |

### 5.2 Tâches propres aux bacs
| Code | Tâche | Jour prévu | Tolérance | Criticité | Mesure à la réalisation | Source |
|------|-------|-----------|-----------|-----------|------------------------|--------|
| `pis.bac.preparation` | Nettoyer, désinfecter, remplir ; tester pompe, aérateur, groupe ou batterie de secours | J−7 | ±3 j | **critique** | test secours (ok / ko) | *estimation* |
| `pis.bac.empoissonnement` | Empoissonner 100 juvéniles/m³ de 11-12 g, taille homogène | J0 | 0 / +3 j | **critique** | nb, poids moyen (g), volume d'eau (m³) | P2 (150-400/m³ en élevage maîtrisé) ; défaut 100/m³ *estimation* (petites fermes, coupures) |
| `pis.bac.nourrissage` | 4 à 6 repas/j selon l'appétit | quotidienne | ±1 h | importante | aliment (kg) | P2 (5-6 repas/j) |
| `pis.bac.renouvellement` | Renouveler l'eau (vidange partielle, siphonnage des déchets) | quotidienne | 0 j | **critique** | volume renouvelé (m³ ou %) | *estimation* ; P2 (la qualité d'eau est le problème principal des fermes en bacs au Nigeria) |
| `pis.bac.coupure` | En cas de coupure d'électricité > 2 h : arrêter l'aliment, passer au secours, renouveler l'eau dès le retour | conditionnelle | 0 j | **critique** | durée de coupure (h), morts | *estimation* |
| `pis.bac.pesee` | Peser un échantillon, ajuster la ration | hebdomadaire | ±3 j | importante | poids moyen (g) | P2 |
| `pis.bac.tri` | Trier par taille, redistribuer entre bacs | J30, J60, J90 | ±7 j | importante | nb par classe | P2 ; jours *estimation* |
| `pis.bac.eau` | Mesurer T °C, pH, ammoniac (kit) | 2 fois / semaine | ±1 j | importante | T, pH, NH₃ (mg/L) | P3 ; fréquence *estimation* |
| `pis.bac.recolte` | Jeûne, vérification des délais d'attente, récolte | J160 | −14 / +30 j | importante | nb, biomasse (kg), poids moyen | P2 ; P7 |

### 5.3 Normes et objectifs
- Production observée : 107 à 385 kg/m³ par cycle de 6 mois selon la conduite [P2]. Cible par défaut volontairement prudente : **50 kg/m³** (*estimation*, bacs sans recirculation, coupures fréquentes).
- IC 1,1 à 1,6 [P2] ; cible 1,3.
- Survie cible ≥ 85 % (*estimation*).
- Alerte propre : `pis.alerte.coupure` — coupure d'électricité déclarée ou capteur hors ligne > 2 h en bac → **critique** (*estimation* ; à brancher sur le profil capteur et le repli SMS du module IoT).

---

## 6. Parcours optionnel `pis.tilapia.alevinage` — Prégrossissement (à valider, point 8)

| Phase | Jours | Contenu | Source |
|-------|-------|---------|--------|
| `prégrossissement` | J0 → J60 | Alevins 1 g → 10-20 g ; densité en étang 25-40/m² (250 000-400 000/ha) | P5 |

| Code | Tâche | Jour prévu | Tolérance | Criticité | Mesure | Source |
|------|-------|-----------|-----------|-----------|--------|--------|
| `pis.alev.nourrissage` | 4 repas/j ; 10 → 6 %/j (1-5 g), 6 → 4 %/j (5-20 g) | quotidienne | ±1 h | importante | aliment (g ou kg) | P5 |
| `pis.alev.controle` | Échantillon pesé, ration ajustée | hebdomadaire | ±2 j | importante | poids moyen (g) | *estimation* |
| `pis.alev.sortie` | Comptage et vente / transfert vers un parcours de grossissement | J60 | ±10 j | importante | nb, poids moyen | *estimation* |

Clarias : élevage larvaire extensif en étang à 100-250 larves/m², nourri à 25 % de la biomasse/j, 3 repas, aliment 38-40 % PB ; survie ≈ 40 % et 3 g en 50 jours [P2]. Non détaillé ici (écloserie).

---

## 7. Règles communes poisson

- **Ration** = biomasse estimée × taux du tableau (poids moyen, température). Recalcul à chaque pêche de contrôle.
- **Coupures électriques** : sans aération, le tilapia en étang dépend de la photosynthèse ; ne pas nourrir le soir par temps couvert (*estimation*) ; le clarias tolère mieux grâce à la respiration aérienne [P4].
- **Délai d'attente** : compté en **degrés-jours** (somme des températures moyennes journalières de l'eau). Règle hors AMM [P7] : ≥ 1,5 × délai aquatique de l'AMM ; ou 50 × délai terrestre (≤ 500 degrés-jours) ; ou 500 degrés-jours si aucune espèce de rente ; ou 25 degrés-jours si le délai le plus long est zéro. **À confirmer pour le Cameroun (point 1).**
- **Polyculture** : au Cameroun, 1-2 tilapias + 1 clarias/m² est courant en petite exploitation [P1] ; le clarias contrôle la reproduction des tilapias. À traiter comme une variante de parcours (*à décider*).

---

## 8. Budgets prévisionnels par cycle (ordres de grandeur à vérifier localement)

Prix d'aliment, d'alevins et de vente : **estimations, à confirmer** (aucune source publique récente trouvée ; P10 ne donne qu'un repère de 2010).

### 8.1 Tilapia, étang de 400 m², 2/m²
| Poste | Calcul | XAF |
|-------|--------|-----|
| Alevins mâles 15 g | 800 × 75 | 60 000 |
| Aliment | (204 − 12) kg de gain × IC 1,8 = 346 kg × 650 | 224 900 |
| Chaux vive | 80 kg × 150 | 12 000 |
| Fumure (1er mois) | 80 kg × 50 | 4 000 |
| Main-d'œuvre de récolte | forfait | 15 000 |
| Divers (filet, transport) | forfait | 15 000 |
| **Total charges** | | **330 900** |
| **Produit** | 800 × 85 % = 680 × 0,30 kg = 204 kg × 2 000 XAF/kg | **408 000** |
| **Marge brute** | | **77 100** (≈ 19 %) |

Sensibilité : prix de vente 2 500 XAF/kg → marge 179 100 ; aliment de ferme à 400 XAF/kg (même IC) → marge 163 600. L'aliment fait ≈ 68 % des charges : c'est le premier levier.

### 8.2 Clarias, étang de 400 m², 3/m²
| Poste | Calcul | XAF |
|-------|--------|-----|
| Juvéniles 15 g | 1 200 × 125 | 150 000 |
| Aliment | (576 − 18) × 1,4 = 781 kg × 650 | 507 650 |
| Chaux vive | 80 kg × 150 | 12 000 |
| Main-d'œuvre, tri, récolte | forfait | 20 000 |
| Divers | forfait | 20 000 |
| **Total charges** | | **709 650** |
| **Produit** | 1 200 × 80 % = 960 × 0,6 kg = 576 kg × 2 000 | **1 152 000** |
| **Marge brute** | | **442 350** (≈ 38 %) |

### 8.3 Clarias, bacs hors-sol 10 m³, 100/m³
| Poste | Calcul | XAF |
|-------|--------|-----|
| Juvéniles 12 g | 1 000 × 125 | 125 000 |
| Aliment | (510 − 12) × 1,3 = 647 kg × 650 | 420 550 |
| Électricité (pompe) | 15 000/mois × 5,3 mois | 80 000 |
| Carburant de secours | forfait | 20 000 |
| Amortissement des bacs | 600 000 / 5 ans / 2 cycles | 60 000 |
| Divers | forfait | 15 000 |
| **Total charges** | | **720 550** |
| **Produit** | 1 000 × 85 % = 850 × 0,6 kg = 510 kg × 2 000 | **1 020 000** |
| **Marge brute** | | **299 450** (≈ 29 %) |

Marges cibles proposées : tilapia ≥ 20 %, clarias étang ≥ 35 %, clarias bac ≥ 25 % du produit (*estimations*).

---

## 9. Paramètres ajustables par la ferme (D-17, P-3)

| Code | Paramètre | Parcours | Défaut | Min | Max | Unité | Source |
|------|-----------|----------|--------|-----|-----|-------|--------|
| `surface_m2` | Surface de l'étang | étangs | 400 | 50 | 20 000 | m² | *estimation* ; P1 (500 m² à 1,5 ha en commercial) |
| `volume_m3` | Volume d'eau du bac | bac | 10 | 1 | 50 | m³ | P2 (bacs de 2 à 20 m³) |
| `densite_m2` | Densité d'empoissonnement | tilapia étang | 2 | 1 | 6 | poissons/m² | P1 |
| `densite_m2` | Densité d'empoissonnement | clarias étang | 3 | 2 | 10 | poissons/m² | P6 ; P2 |
| `densite_m3` | Densité d'empoissonnement | clarias bac | 100 | 50 | 400 | poissons/m³ | P2 |
| `poids_empoissonnement_g` | Poids des alevins/juvéniles | tous | 15 (tilapia, clarias étang) ; 12 (bac) | 1 | 50 | g | P2 ; P3 |
| `duree_cycle_j` | Durée du cycle | tilapia / clarias étang / bac | 180 / 210 / 160 | 120 / 150 / 120 | 300 / 300 / 240 | j | P2 ; P3 ; *estimation* |
| `poids_recolte_g` | Poids moyen de récolte visé | tilapia / clarias | 300 / 600 | 150 / 300 | 500 / 1 200 | g | P2 ; *estimation* |
| `prix_aliment_xaf_kg` | Prix de l'aliment | tous | 650 | 250 | 1 200 | XAF/kg | *estimation* |
| `prix_alevin_xaf` | Prix d'un alevin/juvénile | tilapia / clarias | 75 / 125 | 25 | 400 | XAF | *estimation* |
| `prix_vente_xaf_kg` | Prix de vente | tous | 2 000 | 1 000 | 4 000 | XAF/kg | *estimation* |
| `survie_attendue_pct` | Survie attendue (budget) | tilapia / clarias | 85 / 80 | 50 | 98 | % | *estimation* |
| `temperature_eau_ref_c` | Température de référence (ration, degrés-jours) | tous | 28 | 20 | 32 | °C | P2 |
| `frequence_peche_controle_j` | Intervalle des pêches de contrôle | étangs | 14 | 7 | 30 | j | P2 ; P6 |

Figés : normes d'eau et seuils d'O₂ par espèce [P4], tables de rationnement [P2 ; P3 ; P5], règles de délai d'attente [P7], protocole sanitaire (après validation).

---

## 10. Ce que le modèle « lot » devra gérer pour un étang ou un bac (pour l'architecte)

1. **Le contenant est distinct du lot.** Un **bassin** (étang : surface en m², profondeur ; bac : volume en m³) existe entre les cycles (assec, chaulage, réparations) ; le **cycle** (le lot) l'occupe de l'empoissonnement à la récolte. Les mesures d'eau appartiennent au bassin ; les mesures de poissons au lot. La phase `preparation` (J−21) précède J0 : le parcours démarre **avant** le lot.
2. **Biomasse estimée, pas comptage par tête.** Effectif connu seulement à l'empoissonnement et à la récolte. Entre les deux : effectif estimé = initial − morts trouvés (les pertes invisibles — prédation, cannibalisme, poissons décomposés — ne sont connues qu'à la récolte). Biomasse = effectif estimé × poids moyen de la **dernière pêche de contrôle** (échantillon : nb pesés, poids total). Les KPI de survie et d'IC sont **provisoires** jusqu'à la récolte, puis recalculés.
3. **Ration calculée** à partir de la biomasse, du poids moyen et de la température (tables P2/P3) → la tâche « nourrir » porte une quantité cible, et la saisie réelle sert à l'IC.
4. **Récoltes partielles et éclaircies** (clarias, biomasse critique [P2]) : sortie de biomasse sans fin de lot.
5. **Tri / scission / fusion** : un tri répartit un lot en plusieurs bassins (nouvelles fractions avec poids moyen propre) ou regroupe des fractions.
6. **Polyculture** : un même bassin peut porter tilapia + clarias → un lot multi-espèces ou deux lots dans un bassin (à décider).
7. **Unités de rendement** : kg/m² (étang) et kg/m³ (bac), et par cycle.
8. **Degrés-jours** pour les délais d'attente : il faut la température de l'eau quotidienne (saisie ou capteur), sinon la température de référence du paramètre.
9. **Espèce à créer** : aucun `species_profile` poisson dans `global.core.json` [P11] — proposer `tilapia` et `clarias` (ou `poisson` avec sous-espèces), gestion `lot`, sans gestation ; maladies `tilv` (OMSA [P8]), `streptococcose_poisson`, `aeromonose`, `parasitose_branchiale` (liste à valider) ; articles de stock `aliment_poisson_*`, `chaux_vive`, `alevin_*`.
10. **Capteurs** : profils O₂ dissous, température de l'eau, pH ; alerte « capteur hors ligne » utile pour les bacs (coupures).
