# Parcours d'élevage — filière PORCINS (contenu technique)

> **STATUT : BROUILLON — À VALIDER PAR UN VÉTÉRINAIRE / ZOOTECHNICIEN.**
> Statut cible du parcours (D-17, P-4) : `brouillon`. Aucun protocole de ce document n'est validé.
> Aucun médicament, aucune dose, aucun délai d'attente ne doit être publié aux fermes avant la
> validation par un expert (D-17, P-5). Les montants sont des **ordres de grandeur à vérifier
> localement** ; ils ne sont pas des prix de marché garantis.

- Décision de référence : `docs/plan/decisions/D-17-parcours-elevage.md` (P-1 à P-9).
- Espèce du pack : `porcin` (profil `global.core` : gestion `mixte`, `gestation_days` 114, catégories
  `truie`, `verrat`, `porcelet`, `engraissement`).
- Contexte visé : Cameroun et Afrique centrale, petits et moyens élevages (1 à 30 truies ; 5 à 200
  porcs à l'engrais), climat chaud et humide (zone équatoriale, Littoral, Centre, Sud, Est) ou
  d'altitude (Ouest, Nord-Ouest), aliments disponibles : maïs, sons (blé, maïs, riz), tourteaux
  (soja, coton, palmiste, arachide), drêches de brasserie, farine de poisson, poudre d'os.
- Rédaction : 2026-12-10, sources consultées le même jour. Monnaie : XAF (entiers, unité mineure 0).
- Format : document destiné à être converti en objet `parcours` de pack quand le schéma de
  l'architecte sera prêt. Les codes en `snake_case` sont des propositions de codes de pack.

## Sommaire

0. Sources
1. Points à faire trancher par l'expert
2. Vocabulaire du pack (existant et à créer)
3. Référentiel commun (normes, alimentation, eau, températures, maladies)
4. Parcours `porc_naisseur` — truie, de la saillie au sevrage
5. Parcours `porc_engraissement` — post-sevrage et engraissement jusqu'à la vente
6. Parcours `porc_naisseur_engraisseur`
7. Parcours `porc_familial` — petit élevage familial
8. Maladies majeures et déclaration aux services vétérinaires

---

## 0. Sources

Chaque valeur chiffrée renvoie à une clé `[Sx]`. La mention **(est.)** signifie « estimation du
rédacteur, à confirmer » : aucune source consultée ne la donne telle quelle.

| Clé | Référence | Lien | Remarque |
|-----|-----------|------|----------|
| S1 | Direction de l'Agriculture de Polynésie française, *Guide technique de l'élevage porcin*, oct. 2020 | https://service-public.pf/dag/wp-content/uploads/sites/28/2025/03/Guide-technique-elevage-porcin-oct-2020_compressed-1-1.pdf | Guide d'élevage tropical francophone : eau, surfaces, rations, soins aux porcelets, budget type |
| S2 | Kouamo J. et al., « Assessment of reproductive and growth performances of pig breeds in the peri-urban area of Douala », *Open Veterinary Journal* 2015;5(1):64-70 | https://pmc.ncbi.nlm.nih.gov/articles/PMC4629558 | Données terrain Cameroun (8 fermes, Douala) |
| S3 | FAO, *African swine fever prevention, detection and control in resource-limited settings*, Animal Production and Health Guidelines n° 35, 2023 | https://www.fao.org/3/cc7491en/cc7491en.pdf | Biosécurité PPA en petit élevage, ébullition des eaux grasses, vaccins |
| S4 | OMSA (WOAH), *Code sanitaire pour les animaux terrestres*, chapitre 15.1 Peste porcine africaine, éd. 2024 | https://woah.org/fileadmin/Home/eng/Health_standards/tahc/2024/en_chapitre_asf.htm | Période d'incubation retenue : 15 jours |
| S5 | OMSA (WOAH), fiche technique *African swine fever* | https://www.woah.org/app/uploads/2021/03/oie-african-swine-fever-technical-disease-card.pdf | Inactivation thermique, persistance du virus |
| S6 | Loi n° 2001/006 du 16 avril 2001 portant nomenclature et règlement zoosanitaire des maladies du bétail réputées légalement contagieuses et à déclaration obligatoire (JO RC, avril 2001) | https://ampeid.org/static/feb7e7f5e03961b67dd70a5cd906a6f0/Cameroon_Contagious..pdf | Art. 3 (liste), art. 4-5 (déclaration), art. 59-62 (pestes porcines, rouget) |
| S7 | Loi n° 2000/017 du 19 décembre 2000 portant réglementation de l'inspection sanitaire vétérinaire | https://faolex.fao.org/docs/pdf/cmr26668.pdf | Art. 11 (zoonoses dont érysipélothrix, brucellose porcine, trichinose, taeniasis), art. 13 et 20 (déclaration, sanctions) |
| S8 | Gonne G., Feussom K. J.-M. (DSV/MINEPIA), « Expériences en matière de gestion des foyers de PPA : cas du Cameroun », réunion SGE PPA n° 4 OMSA, oct. 2024 | https://rr-africa.woah.org/app/uploads/2024/10/14.-Cameroon-Gonne.pdf | PPA depuis 1982, mesures en foyer, délai moyen 10 j |
| S9 | Meffeja F. et al., « Digestibility and effects of diets containing graded level of cocoa pod husk on the performance of growing-finishing pigs », *LRRD* 18(11), 2006 (IRAD Nkolbisson) | https://lrrd.org/lrrd18/11/meff18165.htm | Ration locale témoin, GMQ, IC, coût/kg (2005) |
| S10 | Meffeja F. et al., « Comparative digestibility of diets containing ensiled brewer's grains, palm kernel cake or cocoa pod husk in growing finishing pigs in Cameroon », *LRRD* 19(5), 2007 | https://lrrd.org/lrrd19/5/meff19070.htm | Digestibilité de la drêche ensilée (baisse linéaire) |
| S11 | Notice FDA, fer dextran 20 % (200 mg/ml) chez le porcelet ; Maes et al. 2011 cité dans *Veterinarni Medicina* 2025 | https://animaldrugsatfda.fda.gov/adafda/app/search/public/document/downloadFoi/15525 ; https://vetmed.agriculturejournals.cz/pdfs/vet/2025/07/04.pdf | 200 mg de fer IM entre 1 et 3 jours d'âge |
| S12 | Directive 2008/120/CE du Conseil établissant les normes minimales relatives à la protection des porcs | https://eur-lex.europa.eu/eli/dir/2008/120/oj | Surfaces minimales par poids, castration après 7 jours, âge minimal au sevrage. Norme européenne, utilisée faute de norme camerounaise trouvée |
| S13 | IFIP, résultats technico-économiques 2023 (GTE), repris par *Réussir Porc* | https://www.reussir.fr/porc%2F/forte-progression-des-resultats-technico-economiques-des-elevages-de-porc-en-dix-ans | Repère haut (France) : GMQ PS 475 g/j, GMQ 30-115 kg 858 g/j, IC 2,64, pertes 3,5 % |
| S14 | Alberta Agriculture, *Space heating in swine production* | https://open.alberta.ca/dataset/e67e23ee-e49a-46fb-88a2-3bfedf77219e/resource/5f8a58b4-74ec-4871-9efb-64797401ecb2/download/af-space-heating-swine-production.pdf | Zones de neutralité thermique par stade |
| S15 | Wageningen UR (Sterrenburg et Van Ouwerkerk 1990), températures critiques supérieures | https://edepot.wur.nl/639191 | Seuils de stress thermique (truie allaitante 21 °C, charcutier > 60 kg 25 °C) |
| S16 | Cameroun24, « Marché du porc : Interporcam assure qu'il n'y aura ni pénurie ni hausse des prix », nov. 2025 | https://cameroun24.net/article/71548-march-du-porc-interporcam-assure-qu-il-n-y-aura-ni-p-nurie-ni-hausse-des-prix-au-cameroun.html | Viande de porc à Douala : 3 500 → 4 500 XAF/kg (oct. 2025), puis −500 |
| S17 | EcoMatin, « Élevage : les prix de la provende baissent de 5 % », oct. 2021 | https://ecomatin.net/elevage-les-prix-de-la-provende-baissent-de-5 | Aliment porc croissance SPC : 14 382 XAF le sac de 50 kg (2021) |
| S18 | EcoMatin, « Produits alimentaires : le retour des pluies réorganise les prix », 2025 | https://ecomatin.net/produits-alimentaires-le-retour-des-pluies-reorganise-les-prix-2 | Maïs ≈ 250 XAF/kg, +138 % entre mars et déc. 2024 |
| S19 | Iowa State University VDL, Porcine parvovirus | https://vdl.iastate.edu/node/7778 | 2 doses de vaccin inactivé avant la mise à la reproduction |
| S20 | MSD/Merck Veterinary Manual, *Recommendations for vaccination of breeding pigs* ; *Swine erysipelas* | https://www.msdvetmanual.com/multimedia/table/recommendations-for-vaccination-of-breeding-pigs ; https://www.merckvetmanual.com/generalized-conditions/erysipelothrix-rhusiopathiae-infection/swine-erysipelas | Primovaccination rouget/parvovirose des cochettes, rappels truies |
| S21 | Notices ivermectine 1 % injectable porc (drugs.com ; VMD Royaume-Uni, Animec) | https://drugs.com/vet/ivermectin-injection.html ; https://www.vmd.defra.gov.uk/productinformationdatabase/files/QRD_Documents/QRD-Auth_1232124.PDF | 300 µg/kg SC ; délai d'attente viande 18 à 28 j selon produit |
| S22 | Arrêté conjoint MINEPIA/MINFI fixant les tarifs de rémunération des interventions des vétérinaires sanitaires (FAOLEX cmr200102) | https://faolex.fao.org/docs/pdf/cmr200102.pdf | Porcs : taxe de vaccination État 20 XAF + honoraires 80 XAF par tête. Année de l'arrêté illisible sur le scan, à vérifier |
| S23 | IRAD Nkolbisson, article *Cahiers Agricultures* sur l'alimentation du porc au Cameroun | https://revues.cirad.fr/index.php/cahiers-agricultures/article/download/30590/30350/30825 | Aliment commercial 240 XAF/kg (PS) à 180 XAF/kg (finition). **Texte intégral non consulté** (lien instable) : chiffre repris d'un résumé, date à vérifier |
| S24 | Umutoni C., *Évaluation technico-économique des élevages de porc à Bobo-Dioulasso*, mémoire EISMV Dakar, 2012 | https://beep.ird.fr/greenstone/collect/eismv/index/assoc/MEM12-27.dir/MEM12-27.pdf | Burkina Faso, **pas le Cameroun** : structure des charges seulement |
| S25 | FAO/OMSA, ressources PPA (page maladie) | https://www.fao.org/animal-health/animal-diseases/african-swine-fever/en | Contexte général |

Sources souhaitées mais **non trouvées en ligne** : guide technique porcin du MINEPIA, calendrier
vaccinal porcin officiel camerounais, liste des vaccins porcins autorisés au Cameroun, relevé daté
des prix du porc vif et du porcelet (Interporcam, INS, SODEPA). Le LANAVET (Garoua) produit des
vaccins pour bovins, petits ruminants et volailles, pas pour les porcs selon sa fiche publique.

---

## 1. Points à faire trancher par l'expert

| # | Question | Proposition du brouillon | Pourquoi c'est incertain |
|---|----------|-------------------------|--------------------------|
| X-01 | Âge au sevrage par défaut | 42 j (bornes 28 à 60 j) | Pratique observée à Douala : 57 j en moyenne [S2] ; norme UE ≥ 28 j [S12] ; un sevrage à 28 j exige un aliment 1er âge de qualité et un nid chaud, rares en petit élevage |
| X-02 | Vaccins porcins réellement disponibles et autorisés au Cameroun (rouget, parvovirose, autres) | Rouget et parvovirose proposés **en option**, à activer par l'expert | Aucun calendrier officiel trouvé ; un article non officiel cite le vaccin rouget en début et fin de saison sèche |
| X-03 | Peste porcine classique (PPC) : présence au Cameroun ? vaccin autorisé ? | Surveillée et déclarable, **aucune vaccination proposée** | Aucune donnée récente trouvée sur la PPC au Cameroun ; la loi 2001/006 cite « les pestes porcines » au pluriel [S6] |
| X-04 | Molécules et délais d'attente des vermifuges (ivermectine, lévamisole, fenbendazole, pipérazine) | Ivermectine 300 µg/kg SC, délai d'attente « selon notice, ≥ 28 j par défaut » | Délais de 18 à 29 j selon les produits [S21] ; produits vendus localement non vérifiés |
| X-05 | Castration : âge, méthode, anesthésie/analgésie | Avant 7 j d'âge, par une personne formée ; au-delà, vétérinaire avec anesthésie | Norme UE [S12] ; pratique locale à confirmer ; certains marchés acceptent les mâles entiers abattus jeunes |
| X-06 | Coupe des dents et de la queue | Non systématiques ; coupe de la queue seulement en cas de caudophagie | Pratiques discutées pour le bien-être ; S1 les présente comme habituelles |
| X-07 | Anticoccidien chez le porcelet (toltrazuril) | Non inclus par défaut | S1 le recommande ; pertinence et disponibilité à juger localement |
| X-08 | Quarantaine des animaux achetés | 21 j par défaut (min. 15 j) | Le Code OMSA retient 15 j d'incubation pour la PPA [S4] ; 21 j est une marge du rédacteur |
| X-09 | Eaux grasses (restes de cuisine) | Interdites si elles peuvent contenir du porc, sauf ébullition franche ≥ 3 min en petits morceaux [S3] ; **interdites totalement** en zone de foyer PPA | Faut-il les interdire totalement dans tous les parcours publiés ? (choix de prudence) |
| X-10 | Seuil d'alerte mortalité « PPA possible » | ≥ 2 morts subites en 48 h dans la ferme, ou 1 mort avec fièvre et rougeurs | Estimation ; à aligner sur le protocole de surveillance de la DSV (RESCAM) |
| X-11 | Prix de vente du porc vif (XAF/kg) | 1 700 XAF/kg vif par défaut | Seul le prix de la viande au détail est sourcé (3 500 à 4 500 XAF/kg à Douala) [S16] ; prix vif estimé |
| X-12 | Prix des aliments 2026 | Croissance 320, finition 300, PS 400, gestation 280, lactation 330 XAF/kg | Dernier prix sourcé : 288 XAF/kg (2021) [S17] ; maïs en forte hausse en 2024 [S18] |
| X-13 | Objectifs réalistes (KPI) pour un petit élevage camerounais | Mortalité naissance-sevrage ≤ 15 %, 16 sevrés/truie/an, GMQ engraissement 600 g/j | Terrain Douala : 52 % de mortalité avant sevrage [S2] ; repères français très au-dessus [S13]. Faut-il des objectifs « progressifs » (année 1, année 2) ? |
| X-14 | Drêche de brasserie : taux maximal | ≤ 20 % de la matière sèche en croissance-finition, 0 % en post-sevrage | La digestibilité baisse linéairement avec le taux [S10] ; taux maximal non fixé par les sources |
| X-15 | Tourteau de coton (gossypol) : taux maximal et stades interdits | ≤ 10 % en croissance-finition, éviter chez les truies et en post-sevrage | Valeur non sourcée (est.) ; la ration témoin IRAD en contient 17 % chez le porc de 32-62 kg [S9] |
| X-16 | Déclaration : canal pratique pour la ferme (poste vétérinaire, délégué d'arrondissement, numéro vert ?) | « Poste vétérinaire le plus proche et autorité administrative » [S6, art. 5] | Le texte de loi ne donne ni délai ni numéro |
| X-17 | Densité en plein air et en case pour le climat chaud | Normes UE [S12] + 10 à 20 % de surface en plus au-dessus de 28 °C (est.) | Les normes UE sont des minimums pour un climat tempéré |

---

## 2. Vocabulaire du pack

### 2.1 Existant (à réutiliser)

- Espèce `porcin` ; catégories `truie`, `verrat`, `porcelet`, `engraissement` (`global.core`).
- Maladie `peste_porcine_africaine` (déclarable, code OMSA `ASF`, non zoonotique).
- Unités `kg`, `g`, `l`, `ml`, `dose`, `tete`. Devise `XAF` (unité mineure 0).
- Article de stock `vermifuge` (aujourd'hui `chien`, `volaille` : à étendre à `porcin`).

### 2.2 À créer (propositions, à valider par l'architecte et l'expert)

**Maladies et actes (`kind: disease`)**

| Code proposé | Libellé | Déclarable | Zoonose | Remarque |
|--------------|---------|------------|---------|----------|
| `peste_porcine_classique` | Peste porcine classique | oui [S6] | non | Code OMSA `CSF` |
| `rouget_porc` | Rouget du porc (érysipèle) | oui [S6 art. 3, 59] | oui [S7 art. 11] | |
| `parvovirose_porcine` | Parvovirose porcine | non (est.) | non | |
| `pneumo_enterite_porcine` | Pneumo-entérites infectieuses porcines | oui [S6 art. 3] | non | Catégorie de la loi, à préciser |
| `salmonellose_porc` | Salmonellose | oui (vente interdite) [S6 art. 59, 61] | oui [S7] | |
| `pasteurellose_porc` | Pasteurellose | à vérifier [S6 art. 59] | oui [S7] | |
| `gale_sarcoptique_porc` | Gale sarcoptique | oui (« gales chez toutes les espèces ») [S6] | non | |
| `brucellose_porc` | Brucellose porcine | oui [S6] | oui [S7] | |
| `cysticercose_porc` | Cysticercose / taeniasis | à vérifier | oui [S7] | Inspection à l'abattage |
| `anemie_ferriprive` | Anémie ferriprive du porcelet | non | non | Acte : fer injectable |
| `colibacillose_porcelet` | Diarrhée néonatale / colibacillose | non | non | |
| `vermifugation` | Vermifugation (acte) | non | non | Étendre l'acte existant à `porcin` |

**Articles de stock (`kind: stock_item`)**

`aliment_porc_gestation`, `aliment_porc_lactation`, `aliment_porc_premier_age`,
`aliment_porc_post_sevrage`, `aliment_porc_croissance`, `aliment_porc_finition` (kg) ;
`mais_grain`, `son_ble`, `son_mais`, `tourteau_soja`, `tourteau_coton`, `tourteau_palmiste`,
`dreche_brasserie`, `farine_poisson`, `poudre_os`, `premix_porc` (kg) ;
`fer_injectable` (ml), `vaccin_rouget` (dose), `vaccin_parvovirose` (dose),
`desinfectant` (l), `vermifuge` (dose, existant).

---

## 3. Référentiel commun

### 3.1 Surfaces et logement

| Catégorie | Poids | Surface minimale (m²/tête) | Source |
|-----------|-------|----------------------------|--------|
| Porcelet sevré | ≤ 10 kg | 0,15 | S12 |
| Porcelet | 10-20 kg | 0,20 | S12 |
| Porcelet | 20-30 kg | 0,30 | S12 |
| Porc charcutier | 30-50 kg | 0,40 | S12, S1 |
| Porc charcutier | 50-85 kg | 0,55 | S12, S1 |
| Porc charcutier | 85-110 kg | 0,65 | S12, S1 |
| Porc | > 110 kg | 1,00 | S12, S1 |
| Cochette après saillie (en groupe) | — | 1,64 | S12, S1 |
| Truie (en groupe) | — | 2,25 | S12, S1 |
| Verrat (case individuelle) | — | 6 (10 si la case sert à la saillie) | S12 |
| Case de maternité (truie + portée) | — | 4 à 5 (est.) | est. |

- **Climat chaud** : ajouter 10 à 20 % de surface au-dessus de 28 °C à l'ombre (est., voir X-17).
- Abri obligatoire contre soleil et pluie, même en plein air [S1] ; toiture haute et ventilée, murets
  bas, ombrage ; sol en pente vers une rigole ; fosse à lisier étanche [S1].
- Plein air : 250 à 500 m² par porc à l'engrais, 800 m² par truie gestante, clôture sûre [S1] —
  **déconseillé en zone à risque PPA sans clôture double** [S3].
- Mangeoire libre-service : 0,04 à 0,06 m par animal ; auge à repas : 0,25 m (≤ 40 kg),
  0,33 m (40-100 kg) [S1].
- Abreuvoir : 1 tétine ou bol pour 10 porcs (sucette) à 18 (bol) en post-sevrage et engraissement ;
  débit 0,5 à 1 l/min ; reproducteurs 0,8 à 1 l/min ; truie en maternité ≥ 1,5 l/min [S1].
- Lisier par mois : porc à l'engrais 0,3 m³ ; truie et portée 0,6 m³ ; truie seule ou verrat 0,45 m³ ;
  porcelet en post-sevrage 0,08 m³ [S1].

### 3.2 Températures

| Stade | Zone de confort | Seuil d'alerte chaleur | Source |
|-------|-----------------|------------------------|--------|
| Porcelet, naissance à 6 kg (nid) | 34 → 24 °C (de la naissance au sevrage) | — | S14 |
| Porcelet sevré, 6-25 kg | 32 → 18 °C | > 32 °C (est.) | S14 |
| Porc 25-50 kg | 25 → 15 °C | > 27 °C (est.) | S14 |
| Porc 50-100 kg | 25 → 15 °C | > 25 °C (température critique supérieure > 60 kg) | S14, S15 |
| Truie allaitante | ≤ 18 °C (confort), ≤ 21 °C (neutralité) | > 21 °C : baisse d'appétit et de lait | S15 |
| Truie gestante ou vide | ≤ 26 °C (gestante), ≤ 29 °C (vide) | > 26 °C | S15 |

En climat camerounais de basse altitude, les adultes sont presque toujours au-dessus de leur zone
de confort : prévoir ombre, ventilation, aspersion ou bain de boue propre aux heures chaudes,
distribution d'aliment aux heures fraîches, eau fraîche à volonté (est.). Les porcelets, eux, ont
besoin d'un **nid chaud** (lampe, paille, caisse fermée) jusqu'à environ 3 semaines [S1, S14].

### 3.3 Eau (besoins par jour)

| Stade | l/tête/jour | Source |
|-------|-------------|--------|
| Porcelet sous la mère | 0,2 à 0,4 | S1 |
| Porcelet en post-sevrage | 2 à 4 | S1 |
| Porc à l'engrais | 4 à 12 | S1 |
| Truie gestante, verrat | 15 à 20 | S1 |
| Truie allaitante | 30 à 40 | S1 |

Par forte chaleur, prévoir le haut de la fourchette (est.).

### 3.4 Aliments et rations

**Gamme d'aliments** [S1] : gestation (truies et verrats), lactation, 1er âge (porcelet sous la mère
et début de post-sevrage), 2e âge ou post-sevrage, croissance (jusqu'à 60-70 kg), finition (jusqu'à la
vente). Transition de 3 à 5 jours entre deux aliments [S1 ; durée : est.].

**Quantités** [S1, sauf mention] :

| Stade | Quantité (kg/tête/jour) |
|-------|-------------------------|
| Truie gestante, verrat | 2 à 3 (selon l'état de chair) |
| Truie allaitante | 3 à 8 (selon la taille et l'âge de la portée) ; règle pratique : 2 kg + 0,4 kg par porcelet (est.) |
| Porcelet, 1er âge sous la mère | à volonté dès 7-10 jours, quelques dizaines de g/j (est.) |
| Post-sevrage (2e âge) | 0,4 en moyenne (0,3 → 1,0 selon le poids) |
| Croissance | 0,7 au début → 1,5 à 2,5 |
| Finition | 2,5 à 3 |

**Exemple de ration locale testée au Cameroun** (porc de 32 à 62 kg, IRAD Nkolbisson 2005) [S9] :
maïs 52 % ; remoulage (son de blé) 24,5 % ; tourteau de coton 17 % ; farine de poisson 3,65 % ;
poudre d'os 2,2 % ; sel, lysine, méthionine, prémix 0,8 %. Résultats : GMQ 453 g/j, consommation
1,71 kg/j, IC 3,78, coût 172,5 XAF/kg d'aliment et 653 XAF/kg de gain (prix 2005).
Jusqu'à 10 % de coques de cacao n'ont pas dégradé les performances (GMQ 461 g/j, IC 3,68) ; 20 % et
plus les ont dégradées [S9].

**Sous-produits** :
- Drêche de brasserie : utilisable en croissance-finition ; la digestibilité baisse quand le taux
  augmente (énergie 84,6 % sans drêche → 74,9 % avec 40 %) [S10]. Taux proposé ≤ 20 % de la matière
  sèche (est., X-14). Le guide de Polynésie la déconseille [S1] : à trancher.
- Tourteau de palmiste : 50 à 60 XAF/kg (prix cité en 2007) [S10] ; fibreux, à limiter (est.).
- Tourteau de coton : gossypol, à limiter et à éviter chez les reproducteurs (est., X-15).
- Racines et tubercules (manioc, patate, taro) : à cuire ; pauvres en protéines [S1].
- Eaux grasses : voir 3.6 et X-09 [S3].

### 3.5 Prix de référence (ordres de grandeur à vérifier localement)

| Poste | Défaut (XAF) | Source / statut |
|-------|--------------|-----------------|
| Aliment gestation | 280 / kg | est. (référence 2021 : 288 XAF/kg pour la croissance [S17]) |
| Aliment lactation | 330 / kg | est. |
| Aliment 1er âge | 600 / kg | est. |
| Aliment post-sevrage | 400 / kg | est. (240 XAF/kg à une date antérieure [S23]) |
| Aliment croissance | 320 / kg | est. (288 XAF/kg en 2021 [S17] ; maïs +138 % en 2024 [S18]) |
| Aliment finition | 300 / kg | est. (180 XAF/kg à une date antérieure [S23]) |
| Ration fermière (maïs, son, tourteau, drêche) | 220 / kg | est. |
| Maïs grain | 250 / kg | S18 (2024-2025) |
| Porcelet de 12-15 kg (8-9 semaines) | 27 500 / tête | est. (15 000 XAF au Burkina en 2012 [S24], non transposable) |
| Porc charcutier vif | 1 700 / kg vif | est. (viande au détail à Douala 3 500 à 4 500 XAF/kg en 2025 [S16]) |
| Truie de réforme | 1 200 / kg vif | est. |
| Fer injectable | 300 / porcelet | est. |
| Vaccination porc par un vétérinaire sanitaire (hors prix du vaccin) | 100 / tête (taxe 20 + honoraires 80) | S22 |

### 3.6 Biosécurité (socle pour tous les parcours)

La PPA n'a **aucun vaccin homologué** ; la biosécurité est la seule protection [S3, S5]. Le FAO
résume les risques en trois « P » : porcs, personnes, porc (viande) [S3].

| Code | Mesure | Fréquence | Source |
|------|--------|-----------|--------|
| `bio_confinement` | Porcs toujours enfermés (case ou parc clôturé) ; aucune divagation | permanent | S3 |
| `bio_achat_origine` | N'acheter que des porcs d'origine connue, jamais au marché en période de foyer | à chaque achat | S3 |
| `bio_quarantaine` | Isoler tout porc entrant, case séparée, soins en dernier | 21 j (X-08) | S3, S4 |
| `bio_verrat_partage` | Ne pas prêter ni emprunter de verrat hors d'un groupe d'élevages indemnes ; préférer l'insémination si disponible | à chaque saillie | S3 |
| `bio_visiteurs` | Pas d'entrée sans nécessité ; lavage des mains ; bottes réservées à la porcherie ; registre des visites | permanent | S3 |
| `bio_vehicules` | Véhicules (acheteurs, transport) hors de la zone d'élevage ; chargement en limite de ferme | à chaque passage | S3 |
| `bio_pedi_luve` | Bac à chaux ou désinfectant à l'entrée de chaque bâtiment, renouvelé | 2 fois par semaine (est.) | est. ; S3 rappelle que les mesures coûteuses sont peu tenues |
| `bio_eaux_grasses` | Pas de restes contenant du porc ; sinon ébullition franche ≥ 3 min, viande en morceaux fins, brassage, refroidir avant de servir | à chaque préparation | S3 (virus inactivé en quelques minutes ≥ 90 °C ; 60 °C pendant 20 min [S5]) |
| `bio_soignants` | Un intervenant qui a visité une ferme infectée ne visite plus de porcherie le même jour | permanent | S3 |
| `bio_cadavres` | Cadavres enfouis avec chaux ou brûlés, jamais consommés ni vendus, jamais jetés en brousse | à chaque mort | S3, S6 art. 61 |
| `bio_nuisibles` | Dératisation, grillage contre volailles et chiens | mensuel (est.) | S1 |
| `bio_vide_sanitaire` | Lavage, désinfection, séchage de chaque case vidée avant de la remplir | à chaque vidage ; vide ≥ 7 j (est.) | S1 |
| `bio_bande` | Conduite en bande « tout plein, tout vide » quand l'effectif le permet | à chaque bande | est. |
| `bio_alerte_voisinage` | Suivre les alertes de foyers ; renforcer les mesures quand un foyer est signalé à proximité | permanent | S3 |

---

## 4. Parcours `porc_naisseur` — truie, de la saillie au sevrage

- **Objet suivi** : une truie (ou cochette) et sa portée, cycle par cycle (gestion `mixte` : truie
  individuelle, portée en lot).
- **Ancres de date** : `J` = jour de la saillie (J0). La mise-bas est attendue à J114 [pack, S1 :
  114 à 116 j] ; les tâches des porcelets sont exprimées en `MB+x` (jours après la mise-bas réelle).
  → besoin d'un moteur à deux ancres (saillie, mise-bas réelle) : question pour l'architecte.
- **Durée d'un cycle** : 114 j de gestation + 42 j de lactation (X-01) + 3 à 7 j de retour en chaleur
  [S1] ≈ 163 j, soit 2,2 portées/truie/an au mieux ; objectif retenu 2,0 (intervalle observé à
  Douala : 180 j [S2]).

### 4.1 Phases

| Code | Libellé | Bornes | Objectif de la phase |
|------|---------|--------|----------------------|
| `saillie` | Saillie et contrôle du retour | J0 → J24 | Truie saillie 2 fois, non revenue en chaleur à J18-J24 |
| `gestation` | Gestation | J25 → J107 | Truie en bon état (ni maigre ni grasse), sans avortement |
| `pre_mise_bas` | Préparation de la mise-bas | J108 → J113 | Truie propre, déparasitée, en maternité désinfectée |
| `mise_bas` | Mise-bas et 1re semaine | J114 (MB) → MB+7 | Porcelets nés vivants, ont pris le colostrum, soins faits |
| `lactation` | Lactation | MB+8 → MB+41 | Porcelets bien nourris, initiés à l'aliment 1er âge |
| `sevrage` | Sevrage et retour en chaleur | MB+42 → MB+49 | Porcelets sevrés au poids cible, truie revenue en chaleur et resaillie |

### 4.2 Tâches

| Code | Phase | Quand | Tâche | Source |
|------|-------|-------|-------|--------|
| `n_saillie_1` | saillie | J0 | Présenter la truie en chaleur au verrat (ou IA) ; noter la date | S1 |
| `n_saillie_2` | saillie | J0 + 12 à 24 h | 2e saillie | est. |
| `n_retour_chaleur` | saillie | J18 → J24, chaque jour | Remettre au contact du verrat : si elle l'accepte, la saillie a échoué → nouvelle saillie, J0 recalculé | S1 |
| `n_obs_quotidienne` | toutes | chaque jour | Appétit, eau, comportement, bouses, respiration ; compter les animaux | est. |
| `n_ration_gestation` | gestation | chaque jour | 2 à 3 kg d'aliment gestation selon l'état ; eau 15 à 20 l | S1 |
| `n_etat_chair` | gestation | J30, J60, J90 | Noter l'état de chair (1 à 5) et ajuster la ration | est. |
| `n_vermifuge_truie` | pre_mise_bas | J100 → J107 | Vermifuger la truie (voir 4.3) | est. ; S2 (parasitisme 100 % des cas de mortalité) |
| `n_maternite_prep` | pre_mise_bas | J105 → J108 | Laver, désinfecter, sécher la case de maternité ; installer le nid chaud et les barres anti-écrasement | S1 |
| `n_transfert` | pre_mise_bas | J108 à J110 | Laver la truie, la placer en maternité ; passer progressivement à l'aliment lactation | S1 |
| `n_surveillance_mb` | mise_bas | J112 → MB | Surveiller les signes (lait aux tétines, agitation) ; être présent à la mise-bas | est. |
| `n_colostrum` | mise_bas | MB, 6 premières heures | Chaque porcelet tète le colostrum ; noter nés vivants, morts-nés, poids si possible | est. (une source de presse camerounaise situe les 2/3 des morts avant sevrage dans les 3 premiers jours : https://www.camer.be/actualites/societe/africa-afrique-les-facteurs-responsables-des-taux-de-mortalites-eleves-avant-le-sevrage-chez-les-porcelets.html, non vérifiée) |
| `n_nombril` | mise_bas | MB, dans les heures | Désinfecter le cordon ; le couper à 2 cm quand il est sec | S1 |
| `n_fer` | mise_bas | MB+1 à MB+3 | Fer injectable (voir 4.3) | S1, S11 |
| `n_adoption` | mise_bas | MB+1 à MB+2 | Équilibrer les portées entre truies ayant mis bas le même jour (si possible) | est. |
| `n_castration` | mise_bas | MB+3 à MB+7 | Castrer les mâles destinés à la vente en charcutier (voir X-05) | S1, S12 |
| `n_ration_lactation` | lactation | chaque jour | Augmenter l'aliment lactation progressivement jusqu'à 2 kg + 0,4 kg par porcelet ; eau 30 à 40 l | S1 ; règle : est. |
| `n_aliment_1er_age` | lactation | dès MB+7 à MB+10 | Proposer l'aliment 1er âge en petite quantité, renouvelé chaque jour | S1 ; jour : est. |
| `n_pesee_porcelets` | lactation | MB+21 et MB+41 | Peser la portée (ou un échantillon) | est. |
| `n_vermifuge_porcelets` | sevrage | MB+42 (sevrage) | Vermifuger les porcelets au sevrage | est. |
| `n_sevrage` | sevrage | MB+42 | Retirer la truie (pas les porcelets) ; réduire la ration de la truie le jour du sevrage ; porcelets dans un local chaud, propre, sec | S1 |
| `n_chaleur_post_sevrage` | sevrage | MB+45 à MB+49 | Détecter la chaleur (3 à 6 j après le sevrage) et saillir → nouveau cycle | S1 |
| `n_reforme` | sevrage | à chaque sevrage | Décider de la réforme (âge, portées petites, problèmes d'aplombs, 2 retours en chaleur) | est. |
| `n_nettoyage_hebdo` | toutes | chaque semaine | Racler, laver la case (pas tous les jours pour ne pas refroidir) | S1 |

### 4.3 Protocole sanitaire (à valider — aucun élément n'est validé)

| Code | Acte | Maladie visée | Cible | Quand | Voie, dose | Délai d'attente | Source |
|------|------|---------------|-------|-------|------------|-----------------|--------|
| `s_fer` | Fer dextran 20 % | `anemie_ferriprive` | porcelet | MB+1 à MB+3 | IM, 1 ml = 200 mg | selon notice | S11 |
| `s_vermifuge_truie` | Vermifuge (ex. ivermectine) | parasites internes et gale | truie | J100 à J107 | SC, 300 µg/kg (ivermectine) | ≥ 28 j viande (selon produit) | S21 ; molécule : X-04 |
| `s_vermifuge_porcelet` | Vermifuge | parasites internes | porcelet | sevrage (MB+42) | selon produit | selon produit | est., X-04 |
| `s_rouget_cochette` | Vaccin rouget (option) | `rouget_porc` | cochette, verrat | 2 doses à 3-5 sem. d'intervalle, la 2e 2 à 4 sem. avant la 1re saillie | selon notice | selon notice | S20 ; disponibilité : X-02 |
| `s_rouget_truie` | Rappel rouget (option) | `rouget_porc` | truie | au sevrage, avant la nouvelle saillie (ou 1 fois par an selon le vaccin) | selon notice | selon notice | S20 |
| `s_parvo_cochette` | Vaccin parvovirose (option) | `parvovirose_porcine` | cochette | 2 doses à 2-3 sem. d'intervalle, quelques semaines avant la saillie | selon notice | selon notice | S19, S20 ; X-02 |
| `s_castration` | Castration | — (qualité de viande) | porcelet mâle | MB+3 à MB+7 | chirurgicale, matériel désinfecté, antiseptique | — | S1, S12 ; X-05 |
| `s_anticoccidien` | Anticoccidien (option) | coccidiose | porcelet | 1re semaine | orale | selon notice | S1 ; X-07 |

Interdits rappelés : jamais de vaccin PPA (aucun vaccin homologué ; les vaccins illicites aggravent
la situation [S3]) ; jamais d'antibiotique en prévention systématique sans prescription.

### 4.4 Alimentation (résumé)

Voir 3.3 et 3.4. Gestation 2 à 3 kg/j ; lactation 3 à 8 kg/j ; verrat 2,5 kg/j [S1]. Eau propre à
volonté, 15 à 40 l/j selon le stade [S1].

### 4.5 Seuils d'alerte

| Code | Signal | Seuil | Action | Source |
|------|--------|-------|--------|--------|
| `a_ppa_suspicion` | Morts subites, fièvre, rougeurs ou taches violacées (oreilles, ventre, pattes), avortements | ≥ 2 morts subites en 48 h, ou 1 mort avec ces signes | **Isoler, ne rien vendre ni abattre, ne déplacer aucun porc, appeler le poste vétérinaire** | S3, S6 ; seuil : X-10 |
| `a_fievre` | Température rectale | > 40,5 °C (est.) | Isoler, appeler le vétérinaire | est. |
| `a_retour_chaleur` | Truie revenue en chaleur après saillie | 1 retour | Resaillir, revoir verrat et moment de saillie | S1 |
| `a_retours_repetes` | Retours répétés | 2 retours | Consulter, envisager la réforme | est. |
| `a_avortement` | Avortement | 1 cas | Isoler, appeler le vétérinaire (brucellose, PPA, parvovirose possibles) | S6 (brucellose porcine déclarable) |
| `a_mise_bas_longue` | Mise-bas bloquée | > 1 h sans porcelet alors que la truie pousse (est.) | Appeler le vétérinaire | est. |
| `a_mortalite_portee` | Morts avant sevrage dans la portée | > 15 % des nés vivants (est.) | Vérifier nid chaud, écrasements, diarrhées, fer | est. ; S2 (52 % observés) |
| `a_diarrhee_porcelets` | Diarrhée dans la portée | ≥ 2 porcelets ou > 24 h | Réhydrater, nettoyer, appeler le vétérinaire | est. |
| `a_anemie` | Porcelets pâles, essoufflés | 1 portée | Vérifier que le fer a été fait | S1 |
| `a_appetit_truie` | Truie allaitante qui mange moins | < 70 % de sa ration 2 jours de suite (est.) | Prendre la température, vérifier les mamelles (mammite) | est. |
| `a_chaleur_ambiante` | Température dans la maternité | > 30 °C (est.) | Ombrager, ventiler, mouiller le sol côté truie, nourrir aux heures fraîches | S15 |
| `a_poids_sevrage` | Poids moyen au sevrage | < 8 kg à 42 j (est.) | Retarder le sevrage, revoir lactation et aliment 1er âge | S1 (7-8 kg à 28 j) |

### 4.6 Objectifs chiffrés (KPI cibles)

| KPI | Cible | Seuil bas | Observé au Cameroun | Repère France | Source |
|-----|-------|-----------|---------------------|---------------|--------|
| Âge à la 1re saillie (cochette) | 7 à 8 mois | — | 180 j [S2] | — | S2 ; cible : est. |
| Nés vivants par portée | 10 | 8 | 7,2 (cochettes), 9,0 (truies) [S2] | — | S2 ; cible : est. |
| Mortalité naissance-sevrage | ≤ 15 % | 25 % | 51,6 % (Douala) [S2] ; 16 % (Burkina) [S24] | — | est. |
| Sevrés par portée | 8,5 | 7 | — | — | est. |
| Poids au sevrage | 10 à 11 kg à 42 j | 8 kg | 10,6 kg à 57 j [S2] | — | est. |
| Portées par truie et par an | 2,0 | 1,8 | intervalle 180 j ≈ 2,0 [S2] | — | S2 |
| Sevrés par truie et par an | 16 | 13 | — | 30,7 (2023) [S13] | est. |
| Intervalle sevrage-saillie fécondante | ≤ 10 j | 15 j | — | — | S1 (10-15 j) |
| Taux de mise-bas | ≥ 85 % | 75 % | — | — | est. |

### 4.7 Budget prévisionnel — par truie et par an (2,0 portées, 16 sevrés vendus à 8-9 semaines)

Ordre de grandeur à vérifier localement. Hypothèses : aliments du commerce (3.5), verrat de la
ferme partagé entre 8 truies, main-d'œuvre familiale non comptée.

| Poste | Calcul | Montant (XAF) | Statut |
|-------|--------|---------------|--------|
| Aliment truie hors lactation | 2,5 kg × 281 j × 280 | 196 700 | S1 (ration) ; prix est. |
| Aliment truie en lactation | 5,5 kg × 84 j × 330 | 152 460 | S1 (ration) ; prix est. |
| Quote-part du verrat | 2,5 kg × 365 j × 280 ÷ 8 truies | 31 938 | S1 (ration) ; prix est. |
| Aliment 1er âge et post-sevrage jusqu'à la vente | 16 porcelets × 8 kg × 500 (mélange 1er âge/PS) | 64 000 | est. |
| Santé (fer, vermifuges, vaccins en option, vétérinaire) | forfait | 25 000 | est. |
| Énergie (nid chaud), litière, désinfectant | forfait | 18 000 | est. |
| Renouvellement de la truie (net de la réforme) | forfait annuel | 20 000 | est. |
| Amortissement du bâtiment et du matériel | forfait | 30 000 | est. |
| **Total charges** | | **538 098** | |
| Vente des porcelets | 16 × 27 500 | 440 000 | est. |
| Fumier / lisier valorisé | forfait | 10 000 | est. |
| **Total produits** | | **450 000** | |
| **Marge** | | **−88 098** | |

**Lecture** : avec des aliments achetés aux prix estimés et 16 porcelets vendus, le naissage seul
**ne couvre pas ses charges**. Il devient positif si l'on combine : ration fermière moins chère
(≈ 220 XAF/kg → charges ≈ 450 000), 18 sevrés par truie et par an, porcelet vendu ≥ 30 000 XAF.
Exemple : 18 × 30 000 + 10 000 − 450 000 = **+100 000 XAF/truie/an**. **Marge cible proposée :
≥ 100 000 XAF par truie et par an** (est.). Ce résultat est cohérent avec la pratique courante
des petits élevages, qui engraissent eux-mêmes leurs porcelets (parcours 6). À confirmer par
l'expert et par des prix locaux (X-11, X-12).

### 4.8 Paramètres ajustables par la ferme

| Code | Libellé | Défaut | Min | Max | Unité | Source / remarque |
|------|---------|--------|-----|-----|-------|-------------------|
| `age_sevrage_j` | Âge au sevrage | 42 | 28 | 60 | jour | X-01 ; S12 (≥ 28 j) ; S2 (57 j observés) |
| `duree_gestation_j` | Durée de gestation (prévision) | 114 | 110 | 118 | jour | pack ; S1 |
| `ration_gestation_kg` | Ration de gestation | 2,5 | 2 | 3,5 | kg/j | S1 |
| `ration_lactation_max_kg` | Ration de lactation maximale | 6 | 3 | 9 | kg/j | S1 |
| `nb_truies_par_verrat` | Truies par verrat | 8 | 1 | 20 | tête | est. |
| `prix_aliment_gestation` | Prix aliment gestation | 280 | 100 | 600 | XAF/kg | est. |
| `prix_aliment_lactation` | Prix aliment lactation | 330 | 100 | 700 | XAF/kg | est. |
| `prix_porcelet_vente` | Prix de vente du porcelet | 27 500 | 10 000 | 60 000 | XAF/tête | est. |
| `age_vente_porcelet_j` | Âge de vente des porcelets | 60 | 42 | 90 | jour | est. |
| `vaccin_rouget_actif` | Vaccination rouget | non | — | — | booléen | X-02 (activable seulement si l'expert l'a validé) |
| `vaccin_parvo_actif` | Vaccination parvovirose | non | — | — | booléen | X-02 |
| `castration_active` | Castration des mâles | oui | — | — | booléen | X-05 |

Figés (non ajustables) : biosécurité 3.6, alerte PPA, interdiction des eaux grasses non bouillies,
fer injectable, délais d'attente.

---

## 5. Parcours `porc_engraissement` — post-sevrage et engraissement jusqu'à la vente

- **Objet suivi** : une bande (lot) de porcelets achetés.
- **Ancre** : J0 = entrée des porcelets (8-9 semaines, 12 à 15 kg).
- **Fin** : vente vers 105 kg vif (paramètre), vers J165-J175, soit environ 7,5 mois d'âge.
  Hypothèses de croissance : 350 g/j de 14 à 25 kg, 550 g/j de 25 à 60 kg, 700 g/j de 60 à
  105 kg (est. ; repère local 453 g/j de 32 à 62 kg avec ration fermière [S9] ; repère France
  858 g/j de 30 à 115 kg [S13]).

### 5.1 Phases

| Code | Libellé | Bornes | Poids visé en fin de phase |
|------|---------|--------|----------------------------|
| `adaptation` | Arrivée, quarantaine et adaptation | J0 → J21 | 20 kg |
| `post_sevrage` | Fin du post-sevrage | J22 → J35 | 25 kg |
| `croissance` | Croissance | J36 → J100 | 60 kg |
| `finition` | Finition | J101 → J165 | 105 kg |
| `vente` | Fenêtre de vente | J166 → J180 | vente, vide sanitaire |

### 5.2 Tâches

| Code | Phase | Quand | Tâche | Source |
|------|-------|-------|-------|--------|
| `e_case_prete` | adaptation | J−7 → J−1 | Case lavée, désinfectée, sèche ; vide sanitaire ≥ 7 j | S1 ; durée : est. |
| `e_achat` | adaptation | J0 | Acheter dans une ferme connue ; refuser tout porcelet malade ; noter l'origine | S3 |
| `e_reception` | adaptation | J0 | Compter, peser (ou estimer), observer ; eau propre tout de suite, aliment le soir | est. |
| `e_quarantaine` | adaptation | J0 → J21 | Bande isolée, soignée en dernier, bottes réservées | S3, S4 ; X-08 |
| `e_vermifuge_1` | adaptation | J7 | Vermifuger toute la bande (+ traitement contre la gale si besoin) | est. ; S2 |
| `e_obs_quotidienne` | toutes | chaque jour | Morts, malades, appétit, eau, diarrhée, toux, boiteries, morsures de queue | est. |
| `e_aliment_quotidien` | toutes | chaque jour | Distribuer la ration du stade, noter les kg distribués | S1 |
| `e_eau_verif` | toutes | chaque jour | Vérifier le débit des abreuvoirs (0,5 à 1 l/min) | S1 |
| `e_transition_croissance` | croissance | J33 → J37 | Transition post-sevrage → croissance sur 3 à 5 j | S1 |
| `e_pesee` | toutes | J0, J35, J70, J100, J135, J165 | Peser 10 porcs ou toute la bande ; calculer GMQ et IC | est. |
| `e_vermifuge_2` | croissance | J70 | 2e vermifugation | est. ; X-04 |
| `e_tri` | croissance | J70 | Regrouper par taille si les écarts sont forts | est. |
| `e_nettoyage_hebdo` | toutes | chaque semaine | Racler, laver les cases et les abreuvoirs | S1 |
| `e_transition_finition` | finition | J98 → J102 | Transition croissance → finition | S1 |
| `e_chaleur` | toutes | jours > 30 °C | Ombre, aspersion, distribution aux heures fraîches | S15 ; est. |
| `e_delai_attente` | finition | à partir de J135 | Plus aucun traitement sans vérifier qu'il sera fini avant la vente + délai d'attente | S21 |
| `e_preparation_vente` | vente | J160 → J166 | Contacter les acheteurs ; vérifier les délais d'attente ; chargement hors de la zone d'élevage | S3 |
| `e_vente` | vente | J166 → J180 | Vendre (ou faire abattre avec inspection vétérinaire), noter poids et prix | S7 (inspection obligatoire) |
| `e_vide_sanitaire` | vente | après le départ du dernier porc | Laver, désinfecter, sécher ; vide ≥ 7 j | S1 ; durée : est. |

### 5.3 Protocole sanitaire (à valider)

| Code | Acte | Maladie visée | Quand | Voie, dose | Délai d'attente | Source |
|------|------|---------------|-------|------------|-----------------|--------|
| `s_e_vermifuge_1` | Vermifuge (ex. ivermectine) | ascaris, strongles, gale sarcoptique | J7 | SC, 300 µg/kg | ≥ 28 j (selon produit) | S21 ; X-04 |
| `s_e_vermifuge_2` | Vermifuge | parasites internes | J70 | selon produit | selon produit (doit finir avant J135) | est. ; X-04 |
| `s_e_rouget` | Vaccin rouget (option) | `rouget_porc` | J7 et rappel J28 (si le vaccin et l'expert le prévoient) | selon notice | selon notice | S20 ; X-02 |

Aucune vaccination contre la PPA (aucun vaccin homologué [S3]). Pas d'antibiotique ajouté à
l'aliment sans prescription vétérinaire.

### 5.4 Alimentation

| Phase | Aliment | kg/tête/jour (début → fin) | Eau (l/tête/j) | IC visé | Source |
|-------|---------|-----------------------------|----------------|---------|--------|
| adaptation, post_sevrage | post-sevrage (2e âge) | 0,6 → 1,0 | 2 à 4 | 2,2 | S1 (quantités) ; IC : est. |
| croissance | croissance | 1,2 → 2,2 | 4 à 8 | 3,0 | S1 ; IC : est. |
| finition | finition | 2,3 → 3,0 | 8 à 12 | 3,6 | S1 ; IC : est. (3,78 observé avec ration fermière [S9]) |

Consommation totale prévue par porc : ≈ 24 kg post-sevrage + 105 kg croissance + 162 kg finition
≈ 291 kg (est.). Ration fermière possible en croissance-finition (exemple IRAD en 3.4 [S9]).

### 5.5 Seuils d'alerte

| Code | Signal | Seuil | Action | Source |
|------|--------|-------|--------|--------|
| `a_ppa_suspicion` | Morts subites, fièvre, rougeurs, refus d'aliment collectif | ≥ 2 morts subites en 48 h, ou 1 mort avec ces signes | **Isoler, bloquer toute vente et tout mouvement, appeler le poste vétérinaire** | S3, S6 ; X-10 |
| `a_mortalite_bande` | Mortalité cumulée | > 2 % en post-sevrage ; > 3 % sur la bande (est.) | Visite vétérinaire, autopsie | est. ; S13 (pertes 3,5 % en France) |
| `a_conso_baisse` | Aliment consommé | baisse > 20 % sur 24 h (est.) | Prendre la température de quelques porcs, vérifier l'eau | est. |
| `a_eau` | Abreuvoir | débit nul ou < 0,5 l/min | Réparer immédiatement | S1 |
| `a_gmq_bas` | GMQ entre deux pesées | < 80 % de la cible (est.) | Vérifier aliment, eau, parasites, densité, chaleur | est. |
| `a_ic_haut` | IC de la phase | > cible + 0,5 (est.) | Vérifier gaspillage, qualité d'aliment, parasites | est. |
| `a_diarrhee` | Diarrhée | > 10 % de la bande ou sang dans les selles (est.) | Isoler, appeler le vétérinaire (salmonellose, dysenterie) | est. ; S6 |
| `a_toux` | Toux, respiration rapide | > 10 % de la bande (est.) | Vérifier ventilation et poussière, appeler le vétérinaire | est. |
| `a_rouget` | Taches rouges en losange, fièvre, boiterie | 1 cas | Isoler, vétérinaire ; vente interdite des porcs atteints | S6 art. 61 |
| `a_caudophagie` | Queues mordues | 1 cas | Isoler le mordu et le mordeur, enrichir la case, vérifier densité et mangeoires | S1 |
| `a_densite` | Surface disponible | < norme 3.1 | Dédoubler la case ou vendre plus tôt | S12 |
| `a_chaleur` | Température dans la case | > 27 °C en croissance, > 25 °C en finition (est.) | Ombre, aspersion, eau fraîche | S14, S15 |

### 5.6 Objectifs chiffrés (KPI cibles)

| KPI | Cible | Seuil bas | Repère local | Repère France | Source |
|-----|-------|-----------|--------------|---------------|--------|
| GMQ post-sevrage (14-25 kg) | 350 g/j | 250 g/j | — | 475 g/j (8-30 kg) | est. ; S13 |
| GMQ croissance (25-60 kg) | 550 g/j | 400 g/j | 453 g/j (32-62 kg) [S9] | — | est. ; S9 |
| GMQ finition (60-105 kg) | 700 g/j | 500 g/j | — | — | est. |
| GMQ global (entrée-vente) | 550 g/j | 420 g/j | — | 858 g/j (30-115 kg) | est. ; S13 |
| IC global | 3,2 | 3,8 | 3,78 (ration fermière) [S9] | 2,64 | est. ; S9, S13 |
| Mortalité post-sevrage | ≤ 2 % | 5 % | — | — | est. |
| Mortalité engraissement | ≤ 3 % | 5 % | — | 3,5 % | est. ; S13 |
| Durée entrée-vente | 165 j | 200 j | — | — | est. |
| Poids de vente | 105 kg | 90 kg | — | — | est. |

### 5.7 Budget prévisionnel — par porc vendu

Ordre de grandeur à vérifier localement. Aliments du commerce (prix en 3.5), main-d'œuvre familiale
non comptée.

| Poste | Calcul | Montant (XAF) | Statut |
|-------|--------|---------------|--------|
| Achat du porcelet (12-15 kg) | 1 × 27 500 | 27 500 | est. |
| Aliment post-sevrage | 24 kg × 400 | 9 600 | est. |
| Aliment croissance | 105 kg × 320 | 33 600 | est. |
| Aliment finition | 162 kg × 300 | 48 600 | est. |
| Santé (2 vermifugations, soins) | forfait | 5 000 | est. |
| Eau, énergie, désinfectant | forfait | 3 000 | est. |
| Transport et commercialisation | forfait | 3 000 | est. |
| Provision pour mortalité (3 % du coût engagé) | | 4 000 | est. |
| Amortissement du bâtiment | forfait | 4 000 | est. |
| **Total charges** | | **138 300** | |
| Vente | 105 kg × 1 700 | 178 500 | est. (X-11) |
| **Marge par porc** | | **40 200** | |

- Part de l'aliment : 66 % des charges (cohérent avec l'hypothèse « aliment ≈ 70 % du coût » de
  l'IRAD [S23]).
- Sensibilité : +10 % sur le prix de l'aliment → −9 180 XAF ; −100 XAF/kg sur le prix de vente
  → −10 500 XAF ; IC 3,8 au lieu de 3,2 → environ −17 000 XAF (est.).
- **Marge cible proposée : ≥ 30 000 XAF par porc vendu** (est.).

### 5.8 Paramètres ajustables par la ferme

| Code | Libellé | Défaut | Min | Max | Unité | Remarque |
|------|---------|--------|-----|-----|-------|----------|
| `poids_entree_kg` | Poids à l'entrée | 14 | 7 | 30 | kg | |
| `poids_vente_cible_kg` | Poids de vente cible | 105 | 80 | 130 | kg | |
| `duree_engraissement_j` | Durée prévue entrée-vente | 165 | 120 | 240 | jour | recalcule les bornes de phase |
| `duree_quarantaine_j` | Quarantaine à l'arrivée | 21 | 15 | 40 | jour | min. 15 j = incubation PPA [S4] |
| `gmq_cible_g` | GMQ cible global | 550 | 300 | 850 | g/j | |
| `ic_cible` | IC cible global | 3,2 | 2,6 | 4,5 | kg/kg | |
| `prix_porcelet` | Prix d'achat du porcelet | 27 500 | 10 000 | 60 000 | XAF/tête | |
| `prix_aliment_ps` | Prix aliment post-sevrage | 400 | 150 | 800 | XAF/kg | |
| `prix_aliment_croissance` | Prix aliment croissance | 320 | 100 | 700 | XAF/kg | |
| `prix_aliment_finition` | Prix aliment finition | 300 | 100 | 700 | XAF/kg | |
| `prix_vente_kg_vif` | Prix de vente | 1 700 | 800 | 3 500 | XAF/kg vif | |
| `ration_fermiere` | Ration fabriquée à la ferme | non | — | — | booléen | active les taux maximaux de drêche/coton (X-14, X-15) |
| `vaccin_rouget_actif` | Vaccination rouget | non | — | — | booléen | X-02 |

---

## 6. Parcours `porc_naisseur_engraisseur`

- **Objet suivi** : les truies suivent le parcours `porc_naisseur` (section 4) ; chaque portée sevrée
  devient une bande qui suit un engraissement **sans phase d'achat ni de quarantaine** (porcelets
  nés à la ferme).
- **Ancre de la bande** : J0 = sevrage (42 j d'âge, ≈ 10 kg).
- **Conduite en bandes** : grouper les saillies pour sevrer plusieurs portées le même jour et
  remplir une case d'un coup (« tout plein, tout vide ») [S1 : l'insémination de plusieurs truies en
  même temps permet de prévoir mises-bas et sevrages]. Rythme proposé : une bande toutes les 3 à
  4 semaines à partir de 6 truies (est.).
- **Dimensionnement** (est.) : pour 1 truie, prévoir environ 0,25 place de maternité,
  1,5 place de post-sevrage et 4 places d'engraissement (≈ 2 bandes de 8 porcs par an, chacune
  occupant la case ≈ 140 j).

### 6.1 Phases de la bande

| Code | Libellé | Bornes (J0 = sevrage) | Poids visé |
|------|---------|-----------------------|------------|
| `post_sevrage` | Post-sevrage | J0 → J42 | 25 kg |
| `croissance` | Croissance | J43 → J107 | 60 kg |
| `finition` | Finition | J108 → J172 | 105 kg |
| `vente` | Vente et vide sanitaire | J173 → J187 | — |

Âge à la vente ≈ 42 + 172 = 214 j (≈ 7 mois) (est.).

### 6.2 Tâches, protocole sanitaire, alimentation, seuils

- Truies et portées : identiques à la section 4.
- Bande : identiques à la section 5, avec ces différences :
  - `adaptation` et `e_quarantaine` remplacées par `pe_sevrage_bande` (J0 : constitution de la bande
    par taille, local chaud et sec 26-30 °C les 2 premières semaines [S14], aliment 2e âge en
    transition sur 5 j [S1]) ;
  - `e_vermifuge_1` réalisé au sevrage (déjà prévu en section 4) ; `e_vermifuge_2` à J60 ;
  - alerte supplémentaire `a_diarrhee_post_sevrage` : diarrhée chez > 10 % de la bande dans les 10 j
    après le sevrage → revoir transition alimentaire, chaleur, hygiène (S1 : « petits qui maigrissent
    au sevrage ») ;
  - quarantaine maintenue pour **tout reproducteur acheté** (cochette, verrat) : 21 j (X-08).

### 6.3 Objectifs chiffrés (KPI cibles)

Ceux des sections 4.6 et 5.6, plus :

| KPI | Cible | Seuil bas | Source |
|-----|-------|-----------|--------|
| Porcs vendus par truie et par an | 15 | 12 | est. (16 sevrés − pertes PS et engraissement) |
| Kg vifs vendus par truie et par an | 1 575 | 1 200 | est. (15 × 105 kg) |
| IC global de l'élevage (aliment total ÷ kg vifs vendus) | 4,0 | 4,8 | est. (repère France 2,76 [S13]) |

### 6.4 Budget prévisionnel — par truie et par an

| Poste | Calcul | Montant (XAF) | Statut |
|-------|--------|---------------|--------|
| Charges truie (aliment truie et verrat, santé, énergie, renouvellement, amortissement maternité) | section 4.7 hors aliment porcelets | 474 098 | est. |
| Aliment 1er âge sous la mère | 16 × 2 kg × 600 | 19 200 | est. |
| Aliment post-sevrage → vente | 15 porcs × (30 kg × 400 + 105 × 320 + 162 × 300) + 1 porc perdu × 20 kg × 400 | 1 421 000 | est. |
| Santé, eau, énergie des bandes | 15 × 8 000 | 120 000 | est. |
| Transport, commercialisation | 15 × 3 000 | 45 000 | est. |
| Amortissement post-sevrage et engraissement | 15 × 4 000 | 60 000 | est. |
| **Total charges** | | **2 139 298** | |
| Vente des porcs | 15 × 105 kg × 1 700 | 2 677 500 | est. |
| Fumier / lisier | forfait | 20 000 | est. |
| **Total produits** | | **2 697 500** | |
| **Marge par truie et par an** | | **≈ 558 000** | |
| Soit par porc vendu | | ≈ 37 200 | |

**Marge cible proposée : ≥ 400 000 XAF par truie et par an** (est.). Ne compte ni la main-d'œuvre
salariée ni les frais financiers [S1 : rappel des charges à retirer du bilan].

### 6.5 Paramètres ajustables

Ceux des sections 4.8 et 5.8 (sauf `prix_porcelet`, `poids_entree_kg`, `duree_quarantaine_j`),
plus :

| Code | Libellé | Défaut | Min | Max | Unité |
|------|---------|--------|-----|-----|-------|
| `intervalle_bandes_j` | Intervalle entre deux bandes | 21 | 7 | 56 | jour |
| `part_porcelets_vendus` | Part des porcelets vendus au sevrage plutôt qu'engraissés | 0 | 0 | 100 | % |

---

## 7. Parcours `porc_familial` — petit élevage familial

- **Pour qui** : ménage avec 1 à 3 porcs à l'engrais (ou 1 truie), alimentation surtout à base de
  sous-produits, sans électricité, temps limité.
- **Objet suivi** : un petit lot (1 à 10 porcs) ; option « 1 truie » qui renvoie au parcours 4
  simplifié.
- **Ancre** : J0 = arrivée du porcelet (10 à 15 kg).
- **Fin** : vente vers 85 kg (paramètre), vers J200-J240 (est.), souvent avant une fête ou la rentrée
  scolaire.
- **Messages clés** (à formuler simplement dans l'application) :
  1. Le porc reste **toujours enfermé** : un porc qui divague attrape et propage la peste porcine
     africaine [S3].
  2. **Jamais de restes de cuisine contenant du porc**, sauf bouillis à gros bouillons au moins
     3 minutes, en petits morceaux [S3].
  3. Un porc qui meurt brutalement : **ne pas le manger, ne pas le vendre, appeler le poste
     vétérinaire** [S3, S6].
  4. Eau propre tous les jours ; ombre ; un coin sec pour dormir [S1].

### 7.1 Phases

| Code | Libellé | Bornes | Poids visé |
|------|---------|--------|------------|
| `arrivee` | Arrivée et isolement | J0 → J21 | 18 kg |
| `croissance` | Croissance | J22 → J120 | 50 kg |
| `finition` | Finition | J121 → J220 | 85 kg |
| `vente` | Vente | J221 → J240 | — |

### 7.2 Tâches

| Code | Quand | Tâche | Source |
|------|-------|-------|--------|
| `f_enclos` | avant J0 | Enclos solide, toit contre soleil et pluie, sol en pente, ≥ 1 m² par porc à la fin (est.) | S1, S12 |
| `f_achat` | J0 | Acheter chez un éleveur connu, un porcelet vif, sans toux ni diarrhée | S3 |
| `f_isolement` | J0 → J21 | Ne pas le mettre avec d'autres porcs ; le soigner après ses autres animaux | S3 ; X-08 |
| `f_vermifuge` | J7 et J90 | Vermifuger (produit et dose donnés par le vétérinaire ou l'agent) | est. ; X-04 |
| `f_nourrir` | 2 fois par jour | Ration (voir 7.4) ; noter ce qui est acheté | S1 |
| `f_eau` | chaque jour | Eau propre, 4 à 12 l par porc | S1 |
| `f_nettoyer` | chaque semaine | Ramasser le fumier (compost pour le champ), laver l'auge | S1 |
| `f_peser` | J0, J60, J120, J180 | Peser (balance ou ruban de pesée) | est. |
| `f_vente` | J221 → J240 | Vendre ; ne pas vendre un porc traité avant la fin du délai d'attente | S21 |

### 7.3 Protocole sanitaire (à valider)

Vermifugation à J7 et J90 (est., X-04) ; traitement contre la gale si démangeaisons (est.) ;
vaccin rouget seulement si l'expert l'a activé (X-02). Pas de vaccin PPA. Tout signe de la liste
8.2 → poste vétérinaire.

### 7.4 Alimentation

| Phase | Ration indicative (par porc et par jour) | Source |
|-------|------------------------------------------|--------|
| arrivee | 0,6 à 1 kg d'aliment post-sevrage ou de mélange maïs + son + tourteau (ex. 55/25/20, est.) ; pas de drêche | S1 ; mélange : est. |
| croissance | 1,2 à 2 kg de mélange (ex. ration IRAD : maïs 52 %, son 24,5 %, tourteau 17 %, poisson 3,65 %, os 2,2 %, sel et prémix 0,8 %) ; drêche ≤ 20 % de la MS | S9 ; X-14 |
| finition | 2 à 3 kg de mélange ; tubercules **cuits**, fruits en complément | S1 |

Les herbes et feuilles ne nourrissent pas bien le porc (ce n'est pas un ruminant) [S1].

### 7.5 Seuils d'alerte

| Code | Signal | Action |
|------|--------|--------|
| `a_ppa_suspicion` | Porc mort brutalement, ou fièvre avec oreilles/ventre rouges ou violets | Ne pas manger, ne pas vendre, ne pas déplacer ; appeler le poste vétérinaire [S3, S6] |
| `a_refus_aliment` | Ne mange pas pendant 1 jour (est.) | Appeler l'agent ou le vétérinaire |
| `a_croissance_lente` | Moins de 9 kg gagnés en 30 jours (≈ 300 g/j, est.) | Revoir ration et vermifugation |
| `a_foyer_voisin` | Foyer de peste porcine annoncé dans le village ou le quartier | Aucun achat, aucune visite, aucune sortie de porc ; restes de cuisine supprimés [S3] |

### 7.6 Objectifs chiffrés (KPI cibles)

| KPI | Cible | Seuil bas | Source |
|-----|-------|-----------|--------|
| GMQ global | 350 g/j | 250 g/j | est. |
| Poids de vente | 85 kg | 70 kg | est. |
| Durée | 220 j | 280 j | est. |
| Mortalité | 0 | — | est. |
| IC (aliment sec acheté ou produit) | 4,0 | 5,0 | est. (IC de 8 à 22 relevés en embouche paysanne, selon un résumé de recherche non vérifié) |

### 7.7 Budget prévisionnel — par porc (ration fermière)

| Poste | Calcul | Montant (XAF) | Statut |
|-------|--------|---------------|--------|
| Porcelet | 1 × 25 000 | 25 000 | est. |
| Aliment (mélange fermier) | 75 kg de gain × IC 4 = 300 kg × 220 | 66 000 | est. |
| Vermifuges, soins | forfait | 3 000 | est. |
| Enclos (amortissement) | forfait | 2 000 | est. |
| **Total charges** | | **96 000** | |
| Vente | 85 kg × 1 700 | 144 500 | est. |
| **Marge par porc** | | **48 500** | |

Sous-produits gratuits (épluchures cuites, drêche obtenue sans frais) : ils réduisent la dépense
mais aussi la croissance ; à saisir en kg pour suivre l'IC réel. **Marge cible proposée :
≥ 35 000 XAF par porc** (est.).

### 7.8 Paramètres ajustables

| Code | Libellé | Défaut | Min | Max | Unité |
|------|---------|--------|-----|-----|-------|
| `poids_vente_cible_kg` | Poids de vente cible | 85 | 60 | 120 | kg |
| `date_vente_cible` | Date de vente souhaitée | J0 + 220 j | J0 + 150 j | J0 + 365 j | date |
| `prix_porcelet` | Prix d'achat | 25 000 | 10 000 | 50 000 | XAF/tête |
| `prix_ration_kg` | Prix du mélange | 220 | 0 | 500 | XAF/kg |
| `prix_vente_kg_vif` | Prix de vente | 1 700 | 800 | 3 500 | XAF/kg vif |
| `nb_porcs` | Nombre de porcs | 2 | 1 | 10 | tête |

---

## 8. Maladies majeures et déclaration aux services vétérinaires

### 8.1 Obligations légales (Cameroun)

- **Loi n° 2001/006 du 16 avril 2001** [S6] :
  - art. 3 — sont **légalement contagieuses** chez le porc : tuberculose, charbon bactéridien,
    brucellose, fièvre aphteuse (toutes espèces sensibles), **pneumo-entérites infectieuses
    porcines**, **« les pestes porcines et les maladies rouges du porc »** (version anglaise :
    peste porcine africaine et rouget), gales (toutes espèces) ;
  - art. 4-5 — tout propriétaire ou gardien d'un animal **atteint ou suspect** doit le **déclarer à
    l'autorité administrative et à l'autorité vétérinaire de la localité la plus proche** et
    l'**isoler** ; un animal mort présentant des lésions caractéristiques est aussi à déclarer ;
  - art. 59-62 — en cas de peste, salmonellose, pasteurellose ou rouget : arrêté déclarant les
    locaux infectés, **divagation interdite** ; pour la PPA, l'arrêté peut couvrir la zone
    environnante ; porcs atteints de rouget, salmonellose, peste ou pasteurellose **interdits à la
    vente** ; levée 40 j après le dernier cas et désinfection (15 j après vaccination), délais fixés
    par le ministre pour la PPA.
- **Loi n° 2000/017 du 19 décembre 2000** [S7] : zoonoses à déclaration obligatoire dont
  érysipélothrix (rouget), brucellose porcine, salmonelloses, pasteurelloses, taeniasis, trichinose,
  leptospirose ; **toute denrée animale doit passer l'inspection sanitaire vétérinaire** avant
  consommation (art. 4) ; omission de déclaration punie de 3 mois à 1 an de prison et/ou
  50 000 à 5 000 000 XAF d'amende (art. 20).
- **Gestion d'un foyer de PPA par la DSV** [S8] : arrêté portant déclaration d'infection, suspension
  des mouvements de porcs dans les unités administratives concernées, fermeture des marchés de porcs,
  abattage sanitaire, désinfection, vide sanitaire, porcs sentinelles, puis repeuplement ; diagnostic
  de laboratoire en 2 j en moyenne, foyer assaini en 10 j en moyenne.

### 8.2 Tableau des maladies à surveiller

| Code | Maladie | Vaccin | Signes d'appel (pour l'éleveur) | Déclaration | Conduite dans l'application | Source |
|------|---------|--------|----------------------------------|-------------|-----------------------------|--------|
| `peste_porcine_africaine` | **Peste porcine africaine (PPA)** | **AUCUN vaccin homologué.** Ne jamais utiliser de vaccin non autorisé | Morts subites, forte fièvre, porcs couchés en tas, rougeurs ou taches violacées (oreilles, ventre, pattes), diarrhée parfois sanglante, avortements | **OBLIGATOIRE** (loi 2001/006 ; OMSA) | Alerte rouge immédiate ; blocage des ventes et mouvements dans l'application ; message « appelez le poste vétérinaire » ; rappel : ne pas consommer ni vendre | S3, S4, S5, S6, S8 |
| `peste_porcine_classique` | Peste porcine classique | Selon autorisation nationale (X-03) | Fièvre, perte d'appétit, rougeurs, troubles nerveux ; difficile à distinguer de la PPA sans laboratoire | **OBLIGATOIRE** (« pestes porcines ») | Même conduite que la PPA | S6 ; X-03 |
| `rouget_porc` | Rouget (érysipèle) | Oui (option, X-02) | Fièvre, taches rouges en losange, boiteries, morts subites | **OBLIGATOIRE** ; zoonose | Isoler ; vétérinaire ; vente interdite des malades | S6, S7, S20 |
| `fievre_aphteuse` | Fièvre aphteuse | selon programme national | Boiteries, vésicules sur groin et onglons, salivation | **OBLIGATOIRE** | Alerte ; vétérinaire | S6 |
| `pneumo_enterite_porcine` | Pneumo-entérites infectieuses | — | Toux, diarrhée, amaigrissement sur plusieurs porcs | **OBLIGATOIRE** (catégorie de la loi, à préciser) | Vétérinaire | S6 |
| `salmonellose_porc` | Salmonellose | — | Diarrhée, fièvre, oreilles bleues | **OBLIGATOIRE** (vente interdite) ; zoonose | Vétérinaire ; vente bloquée | S6, S7 ; S2 (15 %) |
| `brucellose_porc` | Brucellose | — | Avortements, orchites, boiteries | **OBLIGATOIRE** ; zoonose | Vétérinaire | S6, S7 |
| `gale_sarcoptique_porc` | Gale sarcoptique | — | Démangeaisons, croûtes (oreilles) | Légalement contagieuse (gales) | Traitement (ivermectine), vétérinaire | S6 ; S2 (20,6 %) |
| `cysticercose_porc` | Cysticercose / taeniasis | — | Aucun signe chez le porc ; découverte à l'inspection | Zoonose déclarable [S7] | Confinement (pas d'accès aux excréments humains), inspection de la viande | S7 |
| `parvovirose_porcine` | Parvovirose | Oui (option, X-02) | Portées petites, fœtus momifiés, retours en chaleur | non (est.) | Suivi des portées | S19, S20 |
| `parasitoses_internes` | Ascaris, strongles | — | Amaigrissement, toux, ventre gonflé | non | Vermifugation programmée | S2 (100 % des porcelets morts parasités) |
| `anemie_ferriprive` | Anémie du porcelet | — (fer) | Porcelets pâles, essoufflés, diarrhée | non | Fer à MB+1 à MB+3 | S1, S11 |
| `colibacillose_porcelet` | Diarrhée néonatale | — | Diarrhée jaune ou blanche des porcelets | non | Hygiène, nid chaud, vétérinaire | S2 (95 %) |

### 8.3 Ce que l'application doit dire en cas de suspicion de PPA (proposition de texte)

> « Des porcs meurent ou ont de la fièvre et des taches rouges ? Cela peut être la peste porcine
> africaine. Il n'existe aucun vaccin ni traitement. Ne vendez pas, ne mangez pas et ne déplacez pas
> vos porcs. Ne laissez entrer personne. Appelez tout de suite le poste vétérinaire : la déclaration
> est obligatoire. »

À valider par l'expert et par la DSV (formulation, numéro à appeler : X-16).
