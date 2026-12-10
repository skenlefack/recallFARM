# Parcours d'élevage — Filière BOVINS

> **STATUT : BROUILLON — À VALIDER PAR UN VÉTÉRINAIRE**
>
> Statut de parcours visé (D-17, P-4) : `brouillon`. Aucun protocole de ce document n'est validé.
> Aucune dose, aucun calendrier vaccinal, aucun délai d'attente ne doit être publié aux fermes
> avant la revue d'un vétérinaire ou d'un zootechnicien habilité (D-17, P-5).
>
> - Rédaction : agent zootechnicien-rédacteur, 2026-12-10, branche `feat/P2-parcours-contenu-ruminants`.
> - Périmètre : Cameroun (Adamaoua, Nord, Extrême-Nord, Nord-Ouest, Ouest), races locales et croisées.
> - Montants : XAF, entiers, **ordre de grandeur à vérifier localement**.
> - Convention : chaque valeur chiffrée porte une référence `[Bxx]` (liste ci-dessous). Une valeur
>   sans source publique porte la mention **« estimation, à confirmer »**.
> - Délais d'attente : valeurs **indicatives** ; règle à coder : « délai de la notice (AMM) du
>   produit utilisé, jamais inférieur à la valeur du parcours ».
> - Pas de JSON de pack (schéma en cours chez l'architecte). Les codes `snake_case` entre accents
>   graves sont proposés pour la conversion (phases, tâches, paramètres, KPI).
> - Document jumeau : `petits-ruminants.md` (mêmes conventions, notamment pour les tâches).

---

## 0. Sommaire

1. Sources
2. Points à faire trancher par l'expert
3. Maladies réglementées et à déclaration obligatoire (bovins)
4. Vocabulaire proposé pour les packs
5. Repères communs (races, saisons, ressources, normes, prix, médicaments, conventions des tâches)
6. Parcours BV-EMB — Embouche bovine (60 à 120 j)
7. Parcours BV-NAIS — Naisseur / allaitant, extensif ou semi-intensif
8. Parcours BV-LAIT — Petit élevage laitier
9. Historique du document

---

## 1. Sources

| Réf. | Source | Usage |
|------|--------|-------|
| B01 | République du Cameroun, **Loi n° 2001/006 du 16 avril 2001** portant nomenclature et réglementation zoosanitaire des maladies du bétail réputées légalement contagieuses et à déclaration obligatoire (FAOLEX, `cmr200102`). Art. 3 : liste (les extraits lisibles citent la tuberculose des bovins, petits ruminants et porcins, la peste bovine, la rage) ; art. 4 : déclaration à l'autorité administrative et isolement obligatoires. | Maladies réglementées. **Scan non lisible par machine : liste complète à recopier depuis le Journal officiel** (Q-BV-01). |
| B02 | OMSA, *Code sanitaire pour les animaux terrestres*, chap. 1.3 (maladies listées). | Maladies à notifier par les Services vétérinaires. |
| B03 | OMSA, *Manuel des tests de diagnostic et des vaccins pour les animaux terrestres* : chapitres PPCB, dermatose nodulaire contagieuse, charbon bactéridien, septicémie hémorragique, fièvre aphteuse. | Type de vaccin, voie, immunité. |
| B04 | UA-PANVAC (Centre panafricain des vaccins vétérinaires), présentation à la Commission régionale OMSA pour l'Afrique (2023) : vaccin PPCB souche **T1/44 : protection d'au moins 12 mois (vaccination annuelle)**, T1sr ≈ 6 mois ; LANAVET (Cameroun) parmi les producteurs de vaccin PPCB. OMSA Afrique, *Note conceptuelle — Amélioration des campagnes de vaccination PPCB* (2024). | Vaccin PPCB. |
| B05 | FAO, *Lumpy skin disease — A field manual for veterinarians* (Tuppurainen, Alexandrov, Beltrán-Alcrudo, 2017, FAO Animal Production and Health Manual n° 20). | Dermatose nodulaire : vaccin vivant (souche Neethling), rappel annuel, signes. Détails d'âge à confirmer (Q-BV-04). |
| B06 | LANAVET (Laboratoire national vétérinaire, Garoua-Boklé) — fiche entreprise (osidimbea.cm) : vaccins Perivax (PPCB), Pastovax (pasteurellose bovine), Symptovax (charbon symptomatique), Anthravax (charbon bactéridien), Bovipestovax ; IAEA : ≈ 25 millions de doses/an pour bovins, petits ruminants et volailles. | Vaccins disponibles localement (catalogue à confirmer, Q-BV-03). |
| B07 | *International Journal of Biological and Chemical Sciences* (AJOL, article 274438, 2022) : embouche de 40 taureaux **Goudali** de 2-3 ans pendant **90 j** (EPAB, Centre Cameroun, nov. 2021-fév. 2022), ration *Pennisetum* ± complément ; gain de poids moyen **74,9 kg (témoin) et 102,2 kg** (complémenté) ; marge par animal **71 813 XAF (témoin) et ≈ 109 000 XAF** (complémentés). | GMQ et marge d'embouche (≈ 830 à 1 135 g/j calculés). |
| B08 | *Revue d'élevage et de médecine vétérinaire des pays tropicaux* (REMVT, CIRAD), travaux de la station de Wakwa (Adamaoua) sur l'embouche des zébus (années 1970) : tourteau de coton à **500 g/tête/j** ; complément de 1 kg/j sur savane naturelle ; un essai : **GMQ 707 g/j**, 9,8 UF par kg de gain. | Ration d'embouche, GMQ (données anciennes). |
| B09 | Kouamo J. et al. (Université de Ngaoundéré / IRAD Wakwa), zébus White Fulani et Red Fulani (Mbororo) en élevages traditionnels du Nord-Cameroun : **âge au 1er vêlage 3,59 ± 0,49 ans ; intervalle vêlage-vêlage 1,27 ± 0,33 an** (≈ 464 j). | KPI naisseur (situation de départ). |
| B10 | IRAD Wakwa, revue sur la sélection du Goudali de Ngaoundéré et des croisés : croisés Holstein **5,47 ± 0,17 l/j**. Tropicultura (2007) : facteurs non génétiques de la gestation et du post-partum chez le Goudali de l'Adamaoua (résumé seul consulté). | Production laitière des croisés. |
| B11 | *Cameroon Tribune* (articles « Adamaoua : du lait à flots », « Production de lait : une filière en pleine mutation », « Idool, là où coule le lait », 2020-2025) et *Ecomatin* : vache locale **0,85 à 1 l/j en saison sèche, 1,5 à 2 l/j en saison des pluies** ; environ 3 l/vache en traite manuelle chez certains éleveurs ; lait vendu au détail ≈ **1 500 XAF/l** en boutique (2023) ; bassin d'Idool > 1 500 l/j en saison ; vaches Montbéliardes importées. | Production laitière locale, prix (détail, pas bord de ferme). |
| B12 | CIRAD-GRET, *Mémento de l'agronome* (2002) : alimentation des bovins (ingestion 2 à 3 % du poids vif en MS, besoins en eau, minéraux). | Ration, eau. |
| B13 | Agromisa/CTA, **Agrodok n° 14** *L'élevage des vaches laitières* (rééditions 2000-2010). | Hygiène de traite, colostrum, tarissement, logement. |
| B14 | FAO, *Milking, milk production hygiene and udder health* (FAO Animal Production and Health Paper n° 78, 1989). | Hygiène de traite, mammites, test CMT. |
| B15 | MINEPIA et Mission spéciale d'éradication des glossines (MSEG, Ngaoundéré) ; littérature sur la trypanosomose bovine dans l'Adamaoua (vallées de la Vina, de la Mbéré, du Faro). | Zones à risque trypanosomose, transhumance. |
| B16 | Notices (AMM) des spécialités vétérinaires disponibles au Cameroun (ivermectine, albendazole, lévamisole, oxytétracycline, amitraz, deltaméthrine, diminazène, isométamidium). | Délais d'attente : **toujours la notice**. |

---

## 2. Points à faire trancher par l'expert

| ID | Question | Proposition du rédacteur |
|----|----------|--------------------------|
| Q-BV-01 | Liste exacte de l'art. 3 de la loi 2001/006 pour les bovins (et textes d'application plus récents). | Recopier depuis le JO ; à défaut, liste OMSA du § 3 marquée « à confirmer ». |
| Q-BV-02 | Calendrier vaccinal de base au Cameroun : PPCB (annuel, obligatoire en campagne ?), charbon bactéridien, charbon symptomatique, pasteurellose, DNC. Âge de primovaccination des veaux pour chacun. | PPCB, charbon bactéridien, DNC : dès 6 mois puis annuel ; charbon symptomatique : 6 mois puis annuel jusqu'à 3 ans ; pasteurellose : annuel avant les pluies. **Estimation, à confirmer.** |
| Q-BV-03 | Catalogue LANAVET en vigueur (noms, présentation, voie, compatibilité d'association de vaccins le même jour). | À obtenir auprès du LANAVET ou de la DSV ; le parcours n'impose aucun nom commercial. |
| Q-BV-04 | DNC : vacciner les veaux de mères vaccinées à 6 mois et ceux de mères non vaccinées dès 3-4 mois ? | Proposition alignée sur [B05] (à vérifier). |
| Q-BV-05 | Trypanosomose : prophylaxie par isométamidium avant transhumance en zone infestée, à quel intervalle ; traitement curatif par diminazène seulement sur prescription ? Gestion des résistances. | Isométamidium au départ de transhumance, renouvelé toutes les 8-12 semaines en zone infestée ; diminazène sur signe. **Estimation, à confirmer.** |
| Q-BV-06 | Délais d'attente viande et lait des spécialités réellement vendues (ivermectine, diminazène, isométamidium, oxytétracycline, acaricides). | Règle « notice » ; valeurs du § 5.6 = planchers prudents à valider. |
| Q-BV-07 | Laitier : dépistage annuel brucellose et tuberculose à recommander, ou exiger pour les fermes qui vendent du lait cru ? | Recommandé ; message « faire bouillir le lait » toujours affiché. |
| Q-BV-08 | Seuils d'alerte : mortalité, GMQ minimal en embouche, mammites (taux de CMT positifs). | Valeurs proposées § 6.6, 7.6, 8.6. |
| Q-BV-09 | Durée de quarantaine à l'achat d'un bovin : 21 j (proposé) ou 30 j (PPCB : incubation longue) ? | 21 j minimum, 30 j si l'animal vient d'un marché à bétail ou d'une zone de foyer PPCB. |
| Q-BV-10 | Prix 2026 par région : bovin maigre (par kg vif ou par tête), bœuf fini, broutard, lait au bord de la ferme, tourteau de coton. | Valeurs § 5.5 = estimations à remplacer par une enquête des Structures. |
| Q-BV-11 | Fenêtres de tolérance et criticités des tâches (complément du PO) : presque toutes sont des estimations du rédacteur. | Garder les fenêtres proposées ; règle « non réalisée » = à valider avec l'architecte (même règle que Q-PR-13). |
| Q-BV-12 | Le pack `global.core` déclare `bovin` en gestion `individuel` : l'embouche se suit pourtant souvent par lot. Faut-il `mixte` ? | Question à porter à l'architecte (entités nouvelles non tranchées par D-17). |

---

## 3. Maladies réglementées et à déclaration obligatoire

> **SIGNALEMENT OBLIGATOIRE.** Toute suspicion d'une maladie marquée ⚠ doit être déclarée sans délai
> au poste vétérinaire, à la délégation d'arrondissement du MINEPIA ou à l'autorité administrative,
> avec **isolement immédiat des animaux malades ou suspects** [B01 art. 4]. Le parcours propose un
> signalement (`disease_signal`) dès qu'un signe évocateur est saisi. Ne jamais vendre, déplacer ou
> abattre un animal suspect avant l'avis du vétérinaire. **Ne jamais ouvrir un cadavre mort subitement.**

| Maladie | Code proposé | OMSA [B02] | Loi 2001/006 [B01] | Zoonose | Signes d'appel (pour la saisie) |
|---------|--------------|------------|--------------------|---------|-------------------------------|
| ⚠ Péripneumonie contagieuse bovine (PPCB) | `ppcb` | oui | à confirmer (Q-BV-01) | non | toux sèche, respiration difficile, dos voûté, tête tendue, amaigrissement |
| ⚠ Fièvre aphteuse | `fievre_aphteuse` | oui | à confirmer | non | salivation, vésicules bouche et onglons, boiterie, chute du lait |
| ⚠ Dermatose nodulaire contagieuse (DNC) | `dermatose_nodulaire` | oui | à confirmer | non | fièvre, nodules fermes sur toute la peau, ganglions gonflés, chute du lait |
| ⚠ Charbon bactéridien | `charbon_bacteridien` | oui | à confirmer | **oui** | mort subite, sang noir non coagulé aux orifices, cadavre gonflé |
| ⚠ Tuberculose bovine | `tuberculose` | oui | **oui** (extraits lisibles) | **oui** | amaigrissement chronique, toux ; lésions à l'abattoir |
| ⚠ Brucellose | `brucellose` | oui | à confirmer | **oui** | avortements au 7e-9e mois, rétention placentaire, hygromas des genoux |
| ⚠ Septicémie hémorragique (pasteurellose bovine sérotypes B:2, E:2) | `septicemie_hemorragique` | oui | à confirmer | non | fièvre forte, œdème de la gorge, mort en 1-2 j, souvent début des pluies |
| ⚠ Trypanosomoses animales (transmises par les glossines) | `trypanosomose` | oui | à confirmer | non | amaigrissement, anémie, ganglions, larmoiement, avortements ; zone à glossines |
| ⚠ Fièvre de la vallée du Rift | `fievre_vallee_rift` | oui | à confirmer | **oui** | avortements en série, mortalité des veaux après fortes pluies |
| ⚠ Rage | `rage` (existe) | oui | **oui** | **oui** | comportement anormal, beuglements, salivation, paralysie |
| ⚠ Peste bovine (éradiquée dans le monde depuis 2011) | `peste_bovine` | oui | **oui** (extraits lisibles) | non | toute suspicion = alerte nationale (diarrhée, érosions buccales, mortalité massive) |
| ⚠ Theilériose, babésiose, anaplasmose, cowdriose (maladies transmises par les tiques) | `theileriose`, `babesiose`, `anaplasmose`, `cowdriose` | oui | à confirmer | non | fièvre, anémie ou urines rouges (babésiose), signes nerveux (cowdriose) |
| Charbon symptomatique | `charbon_symptomatique` | non | à confirmer | non | jeunes de 6 mois à 2 ans en bon état : boiterie, gonflement crépitant d'un membre, mort rapide |
| Dermatophilose | `dermatophilose` | non | non | rare | croûtes en « pinceau » sur le dos, liées aux tiques *Amblyomma* |
| Strongyloses, douve, ascaridose des veaux | acte `deparasitage_interne` | non | non | non | diarrhée, amaigrissement, œdème sous la mâchoire (douve) |
| Mammites | `mammite` | non | non | non | lait anormal (grumeaux, sang), quartier chaud et dur |

---

## 4. Vocabulaire proposé pour les packs

`global.core.json` connaît `species_profile` `bovin` (gestion `individuel`, gestation 283 j,
catégories `vache`, `taureau`, `genisse`, `veau`) mais **aucune maladie bovine**. Propositions
(à arbitrer par l'architecte, aucune modification de pack ici) :

- **Maladies** : `ppcb`, `fievre_aphteuse`, `dermatose_nodulaire`, `charbon_bacteridien`,
  `charbon_symptomatique`, `tuberculose`, `brucellose`, `septicemie_hemorragique`, `trypanosomose`,
  `fievre_vallee_rift`, `peste_bovine`, `theileriose`, `babesiose`, `anaplasmose`, `cowdriose`,
  `dermatophilose`, `mammite` ; étendre `rage` aux bovins ; actes `deparasitage_interne`,
  `deparasitage_externe`, `trypanoprevention`.
- **Stocks** : `vaccin_ppcb`, `vaccin_charbon_bacteridien`, `vaccin_charbon_symptomatique`,
  `vaccin_pasteurellose_bovine`, `vaccin_dnc`, `vermifuge_ruminant`, `acaricide`, `trypanocide`,
  `tourteau_coton`, `son_ble`, `son_mais`, `mais_grain`, `fanes_arachide`, `foin`, `ensilage`,
  `pierre_a_lecher`, `cmv_ruminant`, `lait` (`l`, produit vendu).
- **Catégories manquantes** : `boeuf` / `taurillon` (embouche), `broutard` (veau sevré).

---

## 5. Repères communs

### 5.1 Races

| Race | Zone | Format adulte (vache / taureau) | Notes |
|------|------|---------------------------------|-------|
| Goudali (Gudali de Ngaoundéré, de Banyo) | Adamaoua, Nord-Ouest | 300-400 kg / 450-550 kg — **estimation, à confirmer** | race bouchère de référence, lait modeste |
| Mbororo rouge (Red Fulani, Djafoun) et blanc (White Fulani, Akou) | Adamaoua, Nord, Extrême-Nord, transhumants | 280-350 kg / 400-500 kg — **estimation, à confirmer** | grande rusticité, marcheurs, cornes en lyre ; KPI de reproduction [B09] |
| Wakwa (Brahman × Goudali, IRAD Wakwa) | Adamaoua | **estimation, à confirmer** | race synthétique à viande |
| Taurins (Namchi/Doayo, Kapsiki, Muturu) | Nord, zones à glossines | petit format | trypanotolérants, effectifs faibles |
| Croisés laitiers (Holstein, Montbéliarde × Goudali) | Adamaoua, Ouest, Nord-Ouest | — | 5,47 l/j (croisés Holstein) [B10] ; Montbéliardes importées [B11] |

### 5.2 Saisons et transhumance

| Région | Saison des pluies | Saison sèche | Transhumance (repère) | Source |
|--------|-------------------|--------------|-----------------------|--------|
| Adamaoua | avril à octobre | novembre à mars | descente vers les vallées (Faro, Mbéré, Vina, Djérem) en saison sèche, retour aux premières pluies | estimation, à confirmer ; zones à glossines [B15] |
| Nord, Extrême-Nord | juin à septembre/octobre | octobre à mai | vers les yaérés (plaines inondables du Logone) en saison sèche | estimation, à confirmer |
| Ouest, Nord-Ouest | mars à novembre | décembre à février | montée/descente entre hauts pâturages et vallées | estimation, à confirmer |

Paramètres de ferme : `debut_saison_pluies` (date), `transhumance` (oui/non), `zone_glossines`
(oui/non). Notation `D` = date de début de la saison des pluies dans les tableaux.

### 5.3 Ressources alimentaires

Pâturage naturel (*Hyparrhenia*, *Andropogon* ; *Brachiaria* et *Pennisetum* cultivés) ; résidus
de récolte (tiges de maïs et sorgho, fanes d'arachide et de niébé, paille de riz) ; sous-produits
(tourteau de coton et graine de coton — zone SODECOTON —, son de blé, son de maïs, drêches de
brasserie, mélasse) ; pierres à lécher. Ingestion : 2 à 3 % du poids vif en matière sèche [B12].
Eau : 30 à 50 l/j pour un bovin adulte, jusqu'à 80-100 l/j pour une laitière en production et
par forte chaleur (estimation, à confirmer ; ordre de grandeur [B12]).

### 5.4 Normes de logement

| Norme | Embouche | Naisseur (parc de nuit) | Laitier | Source |
|-------|----------|-------------------------|---------|--------|
| Surface par animal (abri) | 4 à 6 m² | parc de 8 à 10 m² | 6 à 8 m² + aire de couchage sèche | estimation, à confirmer ; principe [B13] |
| Front d'auge | 60 à 70 cm | — | 70 cm | estimation, à confirmer |
| Ombre | obligatoire (arbres ou toit) | arbres du parc | obligatoire | [B13] |
| Abreuvoir | eau propre à volonté | 2 abreuvements/j minimum en saison sèche | eau à volonté près de l'aire de traite | [B12, B13] |
| Couloir de contention | recommandé | recommandé (vaccins, détiquage) | obligatoire | estimation, à confirmer |
| Box de vêlage / veaux | — | case à veaux à l'abri | box de vêlage propre, case à veaux sèche | [B13] |
| Quarantaine | enclos séparé ≥ 50 m, abreuvoir dédié | idem | idem | estimation, à confirmer |

### 5.5 Prix de référence (paramètres ajustables, ordre de grandeur à vérifier localement)

| Paramètre | Code | Défaut | Min | Max | Unité | Source |
|-----------|------|--------|-----|-----|-------|--------|
| Prix du tourteau de coton | `prix_tourteau_coton` | 200 | 100 | 450 | XAF/kg | estimation, à confirmer (Q-BV-10) |
| Prix du son (blé ou maïs) | `prix_son` | 125 | 60 | 250 | XAF/kg | estimation, à confirmer |
| Prix du maïs grain | `prix_mais` | 200 | 120 | 400 | XAF/kg | estimation, à confirmer |
| Prix du fourrage sec (foin, fanes) | `prix_fourrage` | 50 | 0 | 200 | XAF/kg | estimation (0 si produit à la ferme) |
| Prix d'une pierre à lécher (≈ 5 kg) | `prix_pierre_lecher` | 3 000 | 1 500 | 6 000 | XAF/pièce | estimation, à confirmer |
| Coût d'une vaccination (dose + pose) | `cout_vaccin_dose` | 350 | 100 | 1 500 | XAF/dose | estimation (souvent subventionnée en campagne MINEPIA) |
| Coût d'un déparasitage interne (bovin adulte) | `cout_deparasitage` | 1 500 | 500 | 4 000 | XAF/tête | estimation, à confirmer |
| Coût d'un détiquage (bovin adulte) | `cout_detiquage` | 500 | 200 | 1 500 | XAF/tête | estimation, à confirmer |
| Coût d'un traitement trypanocide | `cout_trypanocide` | 2 000 | 800 | 5 000 | XAF/tête | estimation, à confirmer |
| Prix du bovin au kg vif (bœuf fini) | `prix_kg_vif` | 1 450 | 900 | 2 500 | XAF/kg | estimation, à confirmer |
| Prix du lait au bord de la ferme | `prix_lait` | 350 | 200 | 800 | XAF/l | estimation, à confirmer (détail en boutique ≈ 1 500 XAF/l [B11]) |

### 5.6 Médicaments courants et délais d'attente (indicatifs, toujours la notice [B16])

| Molécule / vaccin | Usage | Voie | Délai viande | Délai lait | Précaution |
|-------------------|-------|------|--------------|------------|------------|
| Vaccins PPCB (T1/44), charbon, pasteurellose, DNC | prévention | SC selon notice | 0 j — estimation, à confirmer | 0 j — estimation, à confirmer | chaîne du froid ; ne pas donner d'antibiotique 7 j avant/après un vaccin vivant bactérien (charbon, PPCB) — estimation, à confirmer |
| Ivermectine 1 % injectable | strongles, gales, poux | SC, 0,2 mg/kg | ≥ 35 j — estimation, à confirmer | **interdit chez les laitières en lactation** — estimation, à confirmer | |
| Albendazole oral | strongles, ténias, douve (dose plus forte) | orale | ≥ 14 j — estimation, à confirmer | ≥ 3 j — estimation, à confirmer | **contre-indiqué au 1er tiers de gestation** |
| Lévamisole | strongles | orale/injectable | ≥ 7 j — estimation, à confirmer | ≥ 3 j — estimation, à confirmer | peser ou mesurer au ruban |
| Amitraz | tiques | pulvérisation, bain | ≥ 7 j — estimation, à confirmer | ≥ 2 j — estimation, à confirmer | résistances des tiques *Rhipicephalus microplus* à surveiller |
| Deltaméthrine pour-on | tiques, mouches, glossines | externe | ≥ 18 j — estimation, à confirmer | selon notice | |
| Diminazène | trypanosomose (curatif), babésiose | IM | ≥ 21 j — estimation, à confirmer | ≥ 3 j — estimation, à confirmer | sur prescription (Q-BV-05) |
| Isométamidium | trypanosomose (préventif 2-3 mois) | IM profonde | ≥ 30 j — estimation, à confirmer | selon notice | sur prescription (Q-BV-05) |
| Oxytétracycline LA (20 %) | pasteurellose, anaplasmose, dermatophilose, piétin | IM | ≥ 28 j — estimation, à confirmer | ≥ 7 j — estimation, à confirmer | prescription vétérinaire, registre antimicrobiens |

### 5.7 Conventions des tableaux de tâches (complément du PO)

Les tâches sont générées automatiquement et suivies par statut (à venir, en cours, réalisée dans les
délais, réalisée hors délais, non réalisée). Pour chaque tâche :
- **Jour prévu** : `J+x` relatif au J0 du parcours, `âge+x` relatif à la naissance du veau, `D±x`
  relatif à `debut_saison_pluies`, `V±x` relatif à la date de vente, ou récurrence bornée à une phase.
- **Tolérance** : jours acceptés avant / après pour « réalisée dans les délais ». Sans source,
  la tolérance est une **estimation, à confirmer** (Q-BV-11).
- **Criticité** : `critique` (santé, réglementaire, survie, sécurité du lait/viande),
  `importante` (performance, prévention), `normale` (routine).
- **Mesure** : valeur saisie à la réalisation ; « — » = case cochée.
- Mesure commune à **tout acte sanitaire** : nombre d'animaux traités, produit (stock), numéro de lot
  du produit, quantité, date de fin du délai d'attente calculée.

---

## 6. Parcours BV-EMB — Embouche bovine (60 à 120 j)

- **Code proposé** : `bv_embouche`
- **Objet suivi** : lot de taurillons ou bœufs (ou animaux suivis individuellement, Q-BV-12).
- **Jour 0** : arrivée des animaux ; **V** = J+`duree_embouche` (défaut 90 j).
- **Animaux** : zébus Goudali ou Mbororo de 2 à 4 ans, maigres mais sains, 250-320 kg, bonne
  charpente, sans boiterie ni toux (estimation, à confirmer ; essai Goudali 2-3 ans [B07]).
- **Système** : semi-intensif (pâturage + complément) ou intensif (stabulation, fourrage distribué).

### 6.1 Phases (durée par défaut 90 j)

| Code | Phase | Jours | Commentaire |
|------|-------|-------|-------------|
| `adaptation` | Quarantaine et transition | J0 à J+14 | santé d'entrée, montée progressive du concentré |
| `engraissement` | Engraissement | J+15 à V-31 | ration complète |
| `finition` | Finition | V-30 à V-1 | concentré au maximum |
| `vente` | Vente | V | marché à bétail ou abattoir |

Règle proposée si `duree_embouche` ≠ 90 : `adaptation` = 14 j, `finition` = 30 derniers jours,
`engraissement` = le reste (à valider avec l'architecte).

### 6.2 Tâches

| Code | Tâche | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Mesure à la réalisation | Source |
|------|-------|-------------------------|-------------------------|-----------|-------------------------|--------|
| `pesee_entree` | Peser (bascule ou ruban barymétrique) et identifier chaque animal | J0 | 0/+2 | importante | poids moyen d'entrée (kg), effectif, prix d'achat total (XAF) | [B07] |
| `distribution_ration` | Distribuer le complément en 2 repas, fourrage à volonté | chaque jour | 0/+0 | importante | quantité de concentré (kg), de fourrage (kg), refus (oui/non) | [B08] |
| `abreuvement` | Eau propre à volonté, abreuvoirs nettoyés | chaque jour | 0/+0 | importante | — | [B12] |
| `observation_lot` | Appétit, rumination, toux, boiterie, diarrhée, tiques | chaque jour | 0/+0 | importante | effectif présent, morts, malades, signes observés | estimation, à confirmer |
| `curage_parc` | Curer le parc ou l'étable | tous les 7 j | 0/+3 | normale | — | estimation, à confirmer |
| `pesee_controle` | Peser ou mesurer au ruban | tous les 21 j à partir de J+21 | -3/+3 | importante | poids moyen (kg), nombre pesés ; GMQ calculé | estimation, à confirmer |
| `tri_mauvais_gmq` | Écarter les animaux à GMQ < seuil | J+42 | -7/+7 | normale | nombre écartés, poids, recette (XAF) | estimation, à confirmer |
| `verifier_delais_attente_1` | Vérifier qu'aucun traitement prévu ne finira son délai d'attente après V | V-35 | -5/+5 | critique | nombre d'animaux sous délai d'attente à V | [B16] |
| `verifier_delais_attente_2` | Contrôle final des délais d'attente et laissez-passer sanitaire | V-1 | 0/+0 | critique | nombre d'animaux bloqués pour la vente | [B16] |
| `prospection_acheteurs` | Contacter bouchers, marché à bétail, abattoir | V-30 | -15/+10 | normale | — | estimation |
| `vente_lot` | Vendre le lot | V | -7/+7 | importante | nombre vendus, poids moyen (kg), recette totale (XAF), invendus | estimation, à confirmer |

### 6.3 Protocole sanitaire (à valider par un vétérinaire)

| Code | Acte | Maladie visée | Jour prévu | Tolérance (avant/après) | Criticité | Voie | Délai viande | Source |
|------|------|---------------|------------|-------------------------|-----------|------|--------------|--------|
| `quarantaine_achat` | Isolement des entrants (21-30 j, Q-BV-09) ; l'adaptation se fait en quarantaine | toutes, ⚠ PPCB | J0, durée `duree_quarantaine` | 0/+0 au début ; fin jamais avant la durée | critique | — | — | estimation, à confirmer |
| `examen_entree` | Examen clinique par un agent vétérinaire, vérification du laissez-passer et des certificats de vaccination | toutes | J0 | 0/+2 | critique | — | — | estimation, à confirmer |
| `vacc_ppcb_entree` | Vaccin PPCB (si non vacciné dans l'année) | ⚠ PPCB | J+2 | -2/+5 | critique | SC selon notice | 0 j (estimation) | [B04, B06] |
| `vacc_charbon_entree` | Vaccin charbon bactéridien (+ symptomatique si < 3 ans) | ⚠ charbon bactéridien, charbon symptomatique | J+2 | -2/+5 | critique | SC selon notice | 0 j (estimation) | [B06] ; Q-BV-02 |
| `vacc_pasteurellose_entree` | Vaccin pasteurellose | ⚠ septicémie hémorragique | J+2 | -2/+5 | importante | SC selon notice | selon notice | [B06] ; Q-BV-02 |
| `vacc_dnc_entree` | Vaccin DNC (si non vacciné dans l'année) | ⚠ DNC | J+2 | -2/+5 | critique | SC selon notice | selon notice | [B05] ; Q-BV-04 |
| `deparasitage_entree` | Déparasitage interne (+ douve selon zone) | strongyloses, douve | J+1 | -1/+3 | importante | orale ou SC | voir § 5.6 | estimation, à confirmer |
| `detiquage_entree` | Détiquage | tiques | J+1 | -1/+3 | importante | externe | voir § 5.6 | estimation, à confirmer |
| `detiquage` | Détiquage d'entretien | tiques, mouches | tous les 14 j en saison des pluies, 21-30 j en saison sèche, à partir de J+15 | -2/+3 | importante | externe | voir § 5.6 | estimation, à confirmer |
| `trypanoprevention_entree` | Trypanocide préventif si l'animal vient d'une zone à glossines ou si `zone_glossines` = oui | ⚠ trypanosomose | J+3 | -2/+5 | importante (critique si zone à glossines) | IM | voir § 5.6 | [B15] ; Q-BV-05 |
| `fin_traitements` | Règle : aucun traitement dont le délai d'attente dépasse V | — | contrôle à chaque saisie | — | critique (bloquante) | — | — | [B16] |

Biosécurité : acheter sur marché contrôlé avec laissez-passer sanitaire ; refuser tout animal qui
tousse (PPCB) ou porte des nodules (DNC) ; quarantaine séparée ; ne pas mêler les animaux
d'embouche au troupeau naisseur ; enterrer profondément ou brûler les cadavres (jamais ouvrir un
cadavre mort subitement) ; registre des traitements tenu à jour.

### 6.4 Alimentation

| Phase | Fourrage | Complément (par tête et par jour) | Source |
|-------|----------|-----------------------------------|--------|
| adaptation | pâturage ou foin/fanes/*Pennisetum* à volonté | tourteau de coton 0,5 kg à J+1, montée progressive jusqu'à 1,5 kg + son 1 kg à J+14 | 0,5 kg tourteau [B08] ; montée = estimation, à confirmer |
| engraissement | fourrage à volonté (≈ 5-7 kg de MS) | tourteau de coton 1,5 à 2 kg + son ou maïs 1,5 à 2 kg | [B07, B08] (principe) ; quantités = estimation, à confirmer |
| finition | fourrage à volonté | tourteau 2 kg + son/maïs 2 à 3 kg | estimation, à confirmer |

- Pierre à lécher (ou CMV + sel) à volonté [B12] ; eau propre à volonté (30-50 l/j) [B12].
- Changements de ration progressifs sur 7 à 10 j (acidose, météorisation) — estimation, à confirmer.
- Graine de coton entière possible à la place d'une partie du tourteau (limiter à 2-3 kg/j : gossypol)
  — estimation, à confirmer.

### 6.5 Normes

§ 5.4 : 4 à 6 m² d'abri par animal, 60-70 cm de mangeoire, ombre, eau à volonté, contention.

### 6.6 Seuils d'alerte

| Code | Condition | Gravité | Action | Source |
|------|-----------|---------|--------|--------|
| `gmq_faible` | GMQ < 400 g/j entre deux pesées (après J+14) | attention | vérifier denture, parasites, trypanosomose, ration ; écarter à J+42 | estimation, à confirmer |
| `refus_aliment` | refus du complément > 1 j, ballonnement | critique | retirer le concentré, appeler le vétérinaire | estimation, à confirmer |
| `mortalite_lot` | 1 mort ou mortalité ≥ 1 % du lot | critique | ne pas ouvrir le cadavre, isoler, appeler le vétérinaire ; suspicion ⚠ charbon | estimation, à confirmer |
| `toux_lot` | toux chez ≥ 1 animal plus de 3 j, ou chez ≥ 5 % du lot | critique | suspicion ⚠ PPCB ou pasteurellose : isolement, vétérinaire, signalement | estimation, à confirmer |
| `nodules_cutanes` | saisie « nodules sur la peau » | critique | suspicion ⚠ DNC : isolement, lutte contre insectes, signalement | [B05] |
| `delai_attente_vente` | traitement en cours dont le délai dépasse V | critique | bloquer la vente de l'animal | [B16] |

### 6.7 Objectifs chiffrés (KPI cibles)

| KPI | Code | Cible | Source |
|-----|------|-------|--------|
| GMQ moyen | `gmq` | 700 à 900 g/j (semi-intensif) ; ≥ 1 000 g/j (intensif) | 707 g/j [B08] ; 830-1 135 g/j calculés de [B07] |
| Gain total sur 90 j | `gain_total` | ≥ 70 kg | 74,9 à 102,2 kg [B07] |
| Mortalité | `mortalite_cumulee` | ≤ 1 % | estimation, à confirmer |
| Indice de consommation (complément) | `ic_concentre` | ≤ 6 kg de complément par kg de gain | estimation, à confirmer |
| Marge par tête | `marge_tete` | ≥ 70 000 XAF | 71 813 à ≈ 109 000 XAF [B07] |

### 6.8 Budget prévisionnel (par tête, 90 j, ordre de grandeur à vérifier localement)

| Poste | XAF | Calcul / source |
|-------|----:|-----------------|
| Achat (≈ 280 kg) | 300 000 | estimation, à confirmer |
| Transport, taxes de marché, laissez-passer | 10 000 | estimation, à confirmer |
| Tourteau de coton (≈ 180 kg) | 36 000 | 2 kg × 90 j × 200 XAF/kg |
| Son ou maïs (≈ 180 kg) | 22 500 | 2 kg × 90 j × 125 XAF/kg |
| Fourrage sec distribué (≈ 360 kg ; 0 si pâturage) | 18 000 | 4 kg × 90 j × 50 XAF/kg |
| Pierre à lécher, CMV | 3 000 | estimation |
| Santé (4 vaccins 1 400, déparasitage 1 500, 6 détiquages 3 000, trypanocide 2 000) | 7 900 | prix § 5.5 |
| Gardiennage, eau | 9 000 | 100 XAF/j, estimation |
| Provision mortalité (1 %) | 3 000 | 1 % × 300 000 |
| **Total charges** | **409 400** | |
| Vente (≈ 352 kg × 1 450 XAF/kg vif) | 510 400 | GMQ 800 g/j ; prix = estimation, à confirmer |
| **Marge cible par tête** | **≈ 101 000** | cohérent avec 72 000-109 000 XAF [B07] |

### 6.9 Paramètres ajustables par la ferme

| Code | Paramètre | Défaut | Min | Max | Unité | Source |
|------|-----------|--------|-----|-----|-------|--------|
| `duree_embouche` | Durée d'embouche | 90 | 60 | 120 | j | demande du PO ; 90 j [B07] |
| `date_vente_cible` | Date de vente visée (fêtes, marché) | J0 + durée | — | — | date | — |
| `poids_entree` | Poids à l'achat | 280 | 180 | 400 | kg | estimation |
| `poids_vente_cible` | Poids de vente visé | 350 | 250 | 550 | kg | estimation |
| `prix_achat` | Prix d'achat par tête | 300 000 | 150 000 | 600 000 | XAF/tête | estimation, à confirmer |
| `prix_kg_vif` | Prix de vente au kg vif | 1 450 | 900 | 2 500 | XAF/kg | estimation, à confirmer |
| `tourteau_jour` | Tourteau de coton | 2,0 | 0,5 | 3,0 | kg/tête/j | 0,5-1 kg [B08] ; défaut = estimation |
| `son_jour` | Son ou maïs | 2,0 | 0 | 4,0 | kg/tête/j | estimation, à confirmer |
| `seuil_gmq` | Seuil d'alerte GMQ | 400 | 200 | 800 | g/j | estimation, à confirmer |
| `duree_quarantaine` | Durée de quarantaine | 21 | 21 | 30 | j | Q-BV-09 (min figé à 21) |
| `zone_glossines` | Zone à glossines | non | — | — | oui/non | [B15] |
| prix § 5.5 | Prix des intrants | voir § 5.5 | | | | |

Figés : protocole vaccinal d'entrée, quarantaine ≥ 21 j, règle des délais d'attente, signalements ⚠.

---

## 7. Parcours BV-NAIS — Naisseur / allaitant, extensif ou semi-intensif

- **Code proposé** : `bv_naisseur`
- **Objet suivi** : troupeau de vaches (suivi individuel du couple vache-veau).
- **Deux calendriers combinés** :
  - **A. Calendrier annuel du troupeau**, relatif à `D` = `debut_saison_pluies` (vaccinations,
    complémentation de saison sèche, transhumance) ; cycle de 365 j.
  - **B. Cycle de la vache et du veau**, J0 = vêlage ; jusqu'au sevrage (défaut 240 j) et à la
    nouvelle gestation.
- **Variante** : `systeme` = `extensif` (pâturage seul, transhumance possible) ou `semi_intensif`
  (pâturage + complément + parc de nuit, cultures fourragères).

### 7.1 Phases

**A. Calendrier annuel** (D = début de la saison des pluies)

| Code | Phase | Jours | Commentaire |
|------|-------|-------|-------------|
| `fin_saison_seche` | Fin de saison sèche | D-60 à D-1 | période de soudure : animaux maigres, vaccinations avant les pluies |
| `saison_pluies` | Saison des pluies | D à D+180 | herbe abondante, tiques et parasites au maximum, retour de transhumance |
| `debut_saison_seche` | Début de saison sèche | D+181 à D+240 | stocks de fourrage, départ de transhumance |
| `saison_seche` | Saison sèche | D+241 à D+305 | complémentation, transhumance |

Durées pour l'Adamaoua (pluies ≈ avril-octobre) ; la ferme recale par `debut_saison_pluies`
et `duree_saison_pluies` (estimation, à confirmer).

**B. Cycle vache-veau** (J0 = vêlage)

| Code | Phase | Jours | Commentaire |
|------|-------|-------|-------------|
| `pre_velage` | Fin de gestation | J-60 à J-1 | complément, case de vêlage |
| `neonatal` | Néonatal | J0 à J+7 | colostrum, cordon, identification |
| `allaitement_1` | Allaitement, remise à la reproduction | J+8 à J+120 | retour des chaleurs, saillie visée J+60 à J+120 |
| `allaitement_2` | Allaitement | J+121 à J+239 | veau au pâturage avec la mère |
| `sevrage` | Sevrage | J+240 (`age_sevrage`) | sevrage, tri, vente des broutards |

### 7.2 Tâches

**A. Calendrier annuel**

| Code | Tâche | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Mesure à la réalisation | Source |
|------|-------|-------------------------|-------------------------|-----------|-------------------------|--------|
| `inventaire_troupeau` | Inventaire complet : vaches, génisses, veaux, taureaux, morts, ventes, naissances | D-30 et D+180 | -15/+15 | importante | effectif par catégorie, morts depuis le dernier inventaire | estimation, à confirmer |
| `note_etat_corporel` | Note d'état corporel des vaches (1 à 5) | D-30, D+180 | -15/+15 | importante | note moyenne, nombre de vaches < 2,5 | estimation, à confirmer |
| `constitution_stocks` | Récolter et stocker foin, fanes, résidus pour la saison sèche | D+150 | -15/+30 | importante | quantité stockée (kg) | estimation, à confirmer |
| `complementation_saison_seche` | Complément aux vaches gestantes, allaitantes et aux veaux sevrés | chaque jour de D+241 à D-1 | 0/+1 | importante | quantité distribuée (kg), nombre d'animaux | estimation, à confirmer |
| `depart_transhumance` | Départ en transhumance : vaccinations à jour, laissez-passer, trypanoprévention | D+220 (si `transhumance` = oui) | -15/+30 | importante | effectif parti, destination | [B15] ; jours = estimation |
| `retour_transhumance` | Retour : examen, détiquage, isolement 14 j des animaux malades | D (si `transhumance` = oui) | -15/+30 | critique | effectif rentré, morts et pertes pendant la transhumance | estimation, à confirmer |
| `controle_taureau` | Examen du taureau (boiterie, état, organes génitaux) avant la saison de monte | D-30 | -15/+15 | importante | apte (oui/non), note d'état | estimation, à confirmer |
| `tri_reformes` | Réformer : vaches vides 2 années, mammites chroniques, âgées, boiteries | D+190 | -30/+30 | normale | nombre réformé, motif, recette (XAF) | estimation, à confirmer |
| `parc_nuit_entretien` | Curer et réparer le parc de nuit (semi-intensif) | tous les 30 j | -5/+10 | normale | — | estimation, à confirmer |
| `observation_troupeau` | Compter au retour du pâturage ; boiteries, toux, nodules, animaux isolés | chaque jour | 0/+0 | importante | effectif présent, morts, malades, signes | estimation, à confirmer |

**B. Cycle vache-veau**

| Code | Tâche | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Mesure à la réalisation | Source |
|------|-------|-------------------------|-------------------------|-----------|-------------------------|--------|
| `preparer_velage` | Rentrer la vache prête à vêler près du parc, case propre | J-14 (date prévue = saillie + 283 j) | -7/+7 | importante | — | gestation 283 j (global.core) ; tolérance = estimation |
| `surveillance_velage` | Surveiller ; appeler le vétérinaire si travail > 2 h sans progrès | J0 | 0/+0 | critique | vêlage normal/assisté, veau vivant/mort-né, sexe | [B13] ; durée = estimation |
| `colostrum_veau` | Vérifier que le veau tète dans les 2 h (2 à 4 l de colostrum dans les 6 premières heures) | âge+0 | 0/+0 | critique | tété (oui/non) | [B13] ; quantités = estimation, à confirmer |
| `soin_cordon` | Désinfecter le cordon (teinture d'iode) | âge+0 | 0/+1 | importante | — | [B13] |
| `delivrance` | Vérifier l'expulsion du placenta (< 12 h) ; sinon vétérinaire | J0 | 0/+1 | critique | délivrance normale (oui/non) | [B13] ; délai = estimation |
| `identification_veau` | Identifier le veau, noter mère, sexe, date | âge+3 | -3/+4 | importante | identifiant, mère, sexe, poids si possible | estimation, à confirmer |
| `pesee_veau` | Peser ou mesurer au ruban | âge+90 et âge+240 | -10/+10 | importante | poids (kg) ; GMQ calculé | estimation, à confirmer |
| `observation_chaleurs` | Observer les chaleurs (vache qui se laisse chevaucher) | chaque jour de J+40 à J+120 | 0/+0 | normale | date des chaleurs observées | estimation, à confirmer |
| `saillie` | Noter la saillie (taureau) ou l'insémination | à l'observation, visée J+60 à J+120 | -20/+30 | importante | date, taureau ou semence | IVV visé ≤ 450 j (§ 7.7) |
| `diagnostic_gestation` | Diagnostic de gestation (palpation par le vétérinaire) | saillie + 60 j | -15/+30 | importante | gestante (oui/non) | estimation, à confirmer |
| `sevrage_veau` | Sevrer (séparer mère et veau) | âge+240 (`age_sevrage`) | -30/+30 | importante | poids au sevrage (kg) | estimation, à confirmer |
| `vente_broutards` | Vendre les broutards non gardés | âge+270 | -30/+60 | normale | nombre vendus, poids moyen, recette (XAF) | estimation, à confirmer |

### 7.3 Protocole sanitaire (à valider par un vétérinaire)

**A. Troupeau (calendrier annuel)**

| Code | Acte | Maladie visée | Animaux | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Voie | Délai viande / lait | Source |
|------|------|---------------|---------|-------------------------|-------------------------|-----------|------|---------------------|--------|
| `vacc_ppcb` | Vaccin PPCB (T1/44) | ⚠ PPCB | tout le troupeau ≥ 6 mois | D-45, tous les 365 j (ou campagne MINEPIA) | -30/+30 | critique | SC selon notice | 0 / 0 (estimation) | annuel [B04] ; âge = estimation (Q-BV-02) |
| `vacc_charbon_bacteridien` | Vaccin charbon bactéridien | ⚠ charbon bactéridien | ≥ 6 mois | D-30, tous les 365 j | -30/+15 | critique | SC selon notice | 0 / 0 (estimation) | [B03, B06] ; Q-BV-02 |
| `vacc_charbon_symptomatique` | Vaccin charbon symptomatique | charbon symptomatique | de 6 mois à 3 ans | D-30, tous les 365 j | -30/+15 | importante | SC selon notice | 0 / 0 (estimation) | [B06] ; tranche d'âge = estimation |
| `vacc_pasteurellose` | Vaccin pasteurellose | ⚠ septicémie hémorragique | tout le troupeau ≥ 6 mois | D-30, tous les 365 j | -30/+15 | importante | SC selon notice | selon notice | [B03, B06] ; Q-BV-02 |
| `vacc_dnc` | Vaccin DNC (souche Neethling) | ⚠ DNC | tout le troupeau ≥ 6 mois | D-45, tous les 365 j | -30/+30 | critique | SC selon notice | selon notice | [B05] ; Q-BV-04 |
| `deparasitage_debut_pluies` | Déparasitage interne | strongyloses, douve | veaux et jeunes ; adultes maigres | D+30 | -10/+15 | importante | orale/SC | voir § 5.6 | estimation, à confirmer |
| `deparasitage_fin_pluies` | Déparasitage interne (+ douve) | strongyloses, douve | tout le troupeau | D+180 | -15/+15 | importante | orale/SC | voir § 5.6 | estimation, à confirmer |
| `detiquage` | Détiquage (pulvérisation, pour-on, bain) | tiques (cowdriose, babésiose, anaplasmose, dermatophilose) | tout le troupeau | tous les 14 j de D à D+180 ; tous les 30 j sinon | -2/+3 | importante | externe | voir § 5.6 | estimation, à confirmer |
| `trypanoprevention` | Trypanocide préventif | ⚠ trypanosomose | animaux partant en zone à glossines | départ de transhumance, puis tous les 90 j en zone infestée | -7/+7 | critique (si `zone_glossines` ou transhumance) | IM | voir § 5.6 | [B15] ; Q-BV-05 |
| `depistage_brucellose` | Dépistage sérologique brucellose (recommandé) | ⚠ brucellose | vaches, taureaux | tous les 365 j, D-60 | -60/+60 | normale (critique après un avortement) | prise de sang | — | Q-BV-07 |

**B. Veau**

| Code | Acte | Maladie visée | Jour prévu | Tolérance (avant/après) | Criticité | Voie | Source |
|------|------|---------------|------------|-------------------------|-----------|------|--------|
| `deparasitage_veau_1` | Déparasitage (ascaris des veaux) | ascaridose (*Toxocara vitulorum*) | âge+21 | -7/+7 | importante | orale | estimation, à confirmer |
| `deparasitage_veau_2` | Déparasitage | strongyloses | âge+120 | -15/+15 | importante | orale | estimation, à confirmer |
| `vaccins_veau_primo` | Rattrapage des vaccins du troupeau (PPCB, charbons, pasteurellose, DNC) si le veau n'a pas atteint 6 mois à la campagne annuelle | ⚠ PPCB, ⚠ DNC, charbons, pasteurellose | âge+180 | -15/+30 | critique | SC | Q-BV-02 |

Biosécurité : quarantaine 21-30 j de tout animal acheté (Q-BV-09) ; isoler les animaux au retour de
transhumance s'ils toussent ou maigrissent ; avortons et placentas : gants, enterrement profond,
jamais aux chiens ; points d'eau partagés et marchés = risque majeur (PPCB, fièvre aphteuse, DNC).

### 7.4 Alimentation

| Période / animal | Base | Complément | Source |
|------------------|------|------------|--------|
| Saison des pluies | pâturage naturel ; cultures fourragères (semi-intensif) | aucun ; pierre à lécher | [B12] ; estimation |
| Saison sèche, vaches gestantes ou allaitantes | pâturage résiduel, résidus de récolte, foin | tourteau de coton 0,5 à 1 kg/j | 0,5-1 kg [B08] |
| Saison sèche, veaux sevrés et génisses | résidus, foin | tourteau 0,5 kg/j + son 0,5 kg/j | estimation, à confirmer |
| Taureau, 1 mois avant la monte | pâturage | tourteau 1 kg/j | estimation, à confirmer |
| Tous | — | pierre à lécher toute l'année ; eau 2 fois/j minimum en saison sèche | [B12] |

### 7.5 Normes

§ 5.4 ; 1 taureau pour 25 à 30 vaches (estimation, à confirmer) ; génisse mise à la reproduction
à ≥ 2/3 du poids adulte (≈ 220-250 kg en Goudali, estimation, à confirmer).

### 7.6 Seuils d'alerte

| Code | Condition | Gravité | Action | Source |
|------|-----------|---------|--------|--------|
| `mortalite_veaux` | mortalité naissance-sevrage cumulée ≥ 10 % ou 2 veaux morts en 30 j | attention / critique | vérifier colostrum, diarrhées, tiques, vétérinaire | estimation, à confirmer |
| `mort_subite` | un animal mort subitement | critique | ne pas ouvrir, isoler, suspicion ⚠ charbon, signaler | [B01] |
| `avortement` | 1 avortement (≥ 2 en 60 j : critique) | attention / critique | gants, isoler la vache, garder l'avorton, vétérinaire ; suspicion ⚠ brucellose | estimation, à confirmer |
| `toux_troupeau` | toux persistante chez un adulte | critique | suspicion ⚠ PPCB : isolement, vétérinaire, signalement | [B04] |
| `vache_vide` | vache sans saillie notée à J+150 ou non gestante au diagnostic | attention | état corporel, taureau, vétérinaire | estimation, à confirmer |
| `amaigrissement_anemie` | amaigrissement + muqueuses pâles après séjour en zone à glossines | critique | suspicion ⚠ trypanosomose : diagnostic, traitement sur prescription | [B15] |

### 7.7 Objectifs chiffrés (KPI cibles)

| KPI | Code | Cible (semi-intensif) | Situation fréquente (traditionnel) | Source |
|-----|------|-----------------------|------------------------------------|--------|
| Taux de vêlage annuel | `taux_velage` | ≥ 70 % | 50-60 % | estimation, à confirmer |
| Intervalle vêlage-vêlage | `intervalle_velages` | ≤ 420 j | ≈ 464 j (1,27 an) | [B09] ; cible = estimation |
| Âge au 1er vêlage | `age_premier_velage` | ≤ 36 mois | ≈ 43 mois (3,59 ans) | [B09] ; cible = estimation |
| Mortalité naissance-sevrage | `mortalite_veaux` | ≤ 8 % | 15-25 % | estimation, à confirmer |
| Poids au sevrage (8 mois) | `poids_sevrage` | ≥ 130 kg | — | estimation, à confirmer |
| Veaux sevrés par vache et par an | `productivite_numerique` | ≥ 0,65 | ≈ 0,45 | calcul taux de vêlage × (1 − mortalité) |
| Pertes en transhumance | `pertes_transhumance` | ≤ 2 % | — | estimation, à confirmer |

### 7.8 Budget prévisionnel (par vache et par an, ordre de grandeur à vérifier localement)

Hypothèses : 30 vaches + 1 taureau, semi-intensif, KPI cibles. Toutes valeurs **estimation, à confirmer**.

| Poste | XAF | Calcul |
|-------|----:|--------|
| Complément de saison sèche (≈ 100 kg de tourteau) | 20 000 | 0,8 kg × 125 j × 200 XAF/kg |
| Pierres à lécher | 2 500 | |
| Santé vache (4 vaccins 1 400, 2 déparasitages 3 000, 18 détiquages 9 000, trypanocide 2 × 2 000) | 17 400 | prix § 5.5 |
| Santé veau (0,7 veau × (vaccins 1 400 + 2 déparasitages 1 500 + détiquages 3 000)) | 4 130 | |
| Gardiennage / berger (réparti) | 15 000 | |
| Taureau (amortissement + entretien, réparti sur 30 vaches) | 5 000 | (450 000 / 5 ans + 60 000) / 30 |
| Parc, abreuvoir, divers | 3 000 | |
| **Total charges / vache / an** | **67 030** | |
| Broutards vendus (0,65 × 150 000) | 97 500 | prix broutard 8-10 mois = estimation |
| Réformes (1/8 des vaches × 300 000) | 37 500 | |
| **Total produits / vache / an** | **135 000** | |
| **Marge cible / vache / an** | **≈ 68 000** | hors main-d'œuvre familiale et hors croît du troupeau |

### 7.9 Paramètres ajustables par la ferme

| Code | Paramètre | Défaut | Min | Max | Unité | Source |
|------|-----------|--------|-----|-----|-------|--------|
| `systeme` | Système | `semi_intensif` | — | — | `extensif` / `semi_intensif` | — |
| `debut_saison_pluies` | Début de la saison des pluies (D) | 1er avril (Adamaoua) | — | — | jour-mois | § 5.2 |
| `duree_saison_pluies` | Durée de la saison des pluies | 180 | 90 | 240 | j | § 5.2 |
| `transhumance` | Le troupeau transhume | non | — | — | oui/non | — |
| `zone_glossines` | Zone à glossines | non | — | — | oui/non | [B15] |
| `age_sevrage` | Âge au sevrage | 240 | 180 | 300 | j | estimation, à confirmer |
| `ratio_taureau` | Vaches par taureau | 25 | 15 | 40 | tête | estimation, à confirmer |
| `complement_saison_seche` | Tourteau aux vaches en saison sèche | 0,8 | 0 | 2,0 | kg/tête/j | 0,5-1 kg [B08] |
| `prix_broutard` | Prix d'un broutard | 150 000 | 60 000 | 300 000 | XAF/tête | estimation, à confirmer |
| `prix_reforme` | Prix d'une vache de réforme | 300 000 | 150 000 | 500 000 | XAF/tête | estimation, à confirmer |
| `seuil_mortalite_veaux` | Seuil d'alerte mortalité veaux | 10 | 5 | 25 | % | estimation, à confirmer |

---

## 8. Parcours BV-LAIT — Petit élevage laitier

- **Code proposé** : `bv_laitier`
- **Objet suivi** : vache laitière (individuelle) dans un troupeau de 2 à 20 vaches.
- **Jour 0** : vêlage ; cycle de lactation de 365 j (lactation 305 j + tarissement 60 j).
- **Variante** : `type_vache` = `croisee` (Holstein/Montbéliarde × Goudali) ou `locale` (Goudali,
  Mbororo traites, veau sous la mère).
- **Sécurité du lait** : le parcours rappelle à chaque saisie de traitement la date jusqu'à laquelle
  le lait est **interdit à la vente** ; conseil permanent « faire bouillir le lait cru » (brucellose,
  tuberculose).

### 8.1 Phases

| Code | Phase | Jours | Commentaire |
|------|-------|-------|-------------|
| `colostrum` | Colostrum | J0 à J+4 | lait réservé au veau, **jamais vendu** |
| `debut_lactation` | Début de lactation | J+5 à J+60 | montée vers le pic, besoins maximum |
| `pleine_lactation` | Pleine lactation et reproduction | J+61 à J+200 | saillie ou insémination visée J+60 à J+90 |
| `fin_lactation` | Fin de lactation | J+201 à J+305 | baisse du lait, gestation en cours |
| `tarissement` | Tarissement | J+306 à J+365 (≈ 60 j avant le vêlage suivant) | arrêt de la traite, préparation au vêlage |

Pour `type_vache` = `locale`, lactation courte (180-240 j selon la saison) : `fin_lactation` s'arrête
à J+`duree_lactation` (estimation, à confirmer).

### 8.2 Tâches

| Code | Tâche | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Mesure à la réalisation | Source |
|------|-------|-------------------------|-------------------------|-----------|-------------------------|--------|
| `colostrum_veau` | Le veau reçoit 2 à 4 l de colostrum dans les 6 premières heures | âge+0 | 0/+0 | critique | quantité bue (l) ou tétée (oui/non) | [B13] ; quantités = estimation |
| `soin_cordon` | Désinfecter le cordon | âge+0 | 0/+1 | importante | — | [B13] |
| `delivrance` | Vérifier l'expulsion du placenta (< 12 h) | J0 | 0/+1 | critique | normale (oui/non) | [B13] |
| `traite` | Traite hygiénique : mains propres, lavage et essuyage des trayons, premiers jets éliminés dans un bol à fond noir, trempage des trayons après traite | 2 fois par jour de J+5 à fin de lactation | 0/+0 | importante | quantité de lait (l) par traite | [B13, B14] |
| `releve_lait` | Noter le lait vendu, autoconsommé, donné au veau | chaque jour | 0/+1 | importante | lait vendu (l), autoconsommé (l), veau (l), prix (XAF/l) | estimation |
| `filtrage_refroidissement` | Filtrer et refroidir le lait, livrer au centre de collecte dans les 2 h | à chaque traite | 0/+0 | importante | heure de livraison | [B14] ; délai = estimation, à confirmer |
| `nettoyage_materiel_traite` | Laver seaux et bidons (eau chaude + détergent), sécher à l'envers | à chaque traite | 0/+0 | importante | — | [B14] |
| `cmt` | Test CMT (California Mastitis Test) sur les 4 quartiers | tous les 30 j de J+5 au tarissement | -5/+5 | importante | nombre de quartiers positifs | [B14] ; fréquence = estimation |
| `pesee_veau` | Peser le veau (ruban) | âge+30 et âge+90 | -7/+7 | normale | poids (kg) | estimation |
| `observation_chaleurs` | Observer les chaleurs matin et soir | 2 fois par jour de J+40 à J+120 | 0/+0 | importante | date des chaleurs | estimation, à confirmer |
| `saillie_insemination` | Saillie ou insémination | à l'observation, visée J+60 à J+90 | -20/+30 | importante | date, taureau ou semence | IVV visé ≤ 400 j (§ 8.7) |
| `diagnostic_gestation` | Diagnostic de gestation (vétérinaire) | saillie + 60 j | -15/+30 | importante | gestante (oui/non) | estimation, à confirmer |
| `tarissement` | Arrêter la traite (± traitement intramammaire au tarissement sur prescription) | J+305 ou vêlage prévu − 60 j | -10/+10 | importante | lait total de la lactation (l) | [B13] |
| `preparation_velage` | Box de vêlage propre, complément de préparation | vêlage prévu − 14 j | -7/+7 | importante | — | [B13] |
| `sevrage_veau` | Sevrer le veau (allaitement artificiel ou partiel) | âge+90 (croisé) / âge+180 (locale) | -15/+30 | normale | poids au sevrage (kg) | estimation, à confirmer |
| `nettoyage_etable` | Curer l'étable, aire de couchage sèche | chaque jour | 0/+1 | importante | — | [B13] |

### 8.3 Protocole sanitaire (à valider par un vétérinaire)

Vaccinations annuelles, déparasitages, détiquages et trypanoprévention : **comme § 7.3 A et B**
(mêmes jours, tolérances et criticités), avec les différences suivantes :

| Code | Acte / règle | Maladie visée | Jour prévu | Tolérance (avant/après) | Criticité | Délai lait | Source |
|------|--------------|---------------|------------|-------------------------|-----------|------------|--------|
| `choix_molecule_lait` | Règle : pas d'ivermectine injectable ni de molécule interdite en lactation ; préférer des molécules à délai lait court | — | à chaque saisie de traitement | — | critique (bloquante) | selon notice | [B16] |
| `retrait_lait` | Lait des animaux traités écarté jusqu'à la fin du délai d'attente ; jamais vendu | — | à chaque traitement | 0/+0 | critique | selon notice | [B16] |
| `traitement_mammite` | Traitement d'une mammite clinique sur prescription, quartier marqué | mammite | dès détection | 0/+1 | critique | selon notice (souvent 3 à 7 j — estimation, à confirmer) | [B14] |
| `depistage_brucellose_tuberculose` | Dépistage brucellose (sérologie) et tuberculose (tuberculination) | ⚠ brucellose, ⚠ tuberculose | tous les 365 j | -60/+60 | importante (critique si lait cru vendu) | — | Q-BV-07 |
| `deparasitage_tarissement` | Déparasitage interne au tarissement (délai lait sans impact) | strongyloses, douve | J+306 | -10/+15 | importante | selon notice | estimation, à confirmer |

### 8.4 Alimentation

| Phase | Fourrage | Concentré (par vache et par jour) | Source |
|-------|----------|-----------------------------------|--------|
| début et pleine lactation (croisée) | pâturage + fourrage cultivé (*Brachiaria*, *Pennisetum*), foin ou ensilage à volonté | 1 kg pour 2 à 2,5 l de lait au-delà de 5 l (mélange son + tourteau de coton + maïs), plafonné à 4-5 kg | [B13] (principe) ; ratios = estimation, à confirmer |
| fin de lactation | idem | 1 à 2 kg | estimation, à confirmer |
| tarissement | fourrage | 0,5 à 1 kg + minéraux ; 2 dernières semaines : 1,5-2 kg (transition) | estimation, à confirmer |
| vache locale traite | pâturage + résidus | 0,5 à 1 kg de tourteau en saison sèche | [B08] (ordre de grandeur) |
| Toutes | — | pierre à lécher ou CMV laitier à volonté ; eau propre à volonté (60 à 100 l/j en production) | [B12] ; quantités = estimation |

### 8.5 Normes

§ 5.4 : 6 à 8 m² par vache, aire de couchage sèche, aire de traite propre et couverte, point d'eau
propre pour la traite, box de vêlage, case à veaux sèche et aérée (estimation, à confirmer ; principe [B13]).

### 8.6 Seuils d'alerte

| Code | Condition | Gravité | Action | Source |
|------|-----------|---------|--------|--------|
| `chute_lait` | baisse du lait d'une vache ≥ 20 % sur 3 j sans cause connue | attention | rechercher mammite, fièvre, boiterie, chaleur | estimation, à confirmer |
| `cmt_positif` | ≥ 1 quartier positif au CMT, ou ≥ 15 % des vaches positives | attention | traire en dernier, hygiène, vétérinaire | estimation, à confirmer |
| `mammite_clinique` | lait anormal, quartier chaud | critique | traitement sur prescription, lait écarté | [B14] |
| `lait_sous_delai` | vente saisie pour une vache sous délai d'attente lait | critique | bloquer la saisie de vente | [B16] |
| `avortement` | 1 avortement | critique | gants, isolement, vétérinaire, **ne pas vendre ni boire le lait cru** ; suspicion ⚠ brucellose | estimation, à confirmer |
| `mortalite_veaux` | mortalité des veaux ≥ 8 % ou 2 veaux en 30 j | critique | colostrum, hygiène de la case, diarrhées | estimation, à confirmer |
| `vache_vide` | pas de saillie notée à J+120 | attention | vétérinaire (anœstrus, état corporel) | estimation, à confirmer |

### 8.7 Objectifs chiffrés (KPI cibles)

| KPI | Code | Croisée | Locale (Goudali, Mbororo) | Source |
|-----|------|---------|---------------------------|--------|
| Lait par vache et par jour (moyenne de lactation) | `lait_vache_jour` | ≥ 5 l | ≥ 2 l (pluies), ≥ 1 l (saison sèche) | croisés 5,47 l/j [B10] ; locale 0,85-2 l/j [B11] |
| Durée de lactation | `duree_lactation` | 280 à 305 j | 180 à 240 j | estimation, à confirmer |
| Intervalle vêlage-vêlage | `intervalle_velages` | ≤ 400 j | ≤ 450 j | situation ≈ 464 j [B09] ; cibles = estimation |
| Mortalité des veaux | `mortalite_veaux` | ≤ 8 % | ≤ 8 % | estimation, à confirmer |
| Mammites cliniques | `taux_mammites` | ≤ 10 % des vaches/an | ≤ 10 % | estimation, à confirmer |
| Lait écarté (délai d'attente) vendu | `lait_sous_delai_vendu` | 0 l | 0 l | règle [B16] |

### 8.8 Budget prévisionnel (par vache et par an, ordre de grandeur à vérifier localement)

Toutes valeurs **estimation, à confirmer**, sauf mention.

| Poste | Croisée (XAF) | Locale (XAF) | Calcul |
|-------|--------------:|-------------:|--------|
| Concentré (croisée 840 kg ; locale 120 kg de tourteau) | 147 000 | 24 000 | 3 kg × 280 j × 175 XAF ; 1 kg × 120 j × 200 XAF |
| Fourrage cultivé / foin | 40 000 | 10 000 | |
| Minéraux, pierres à lécher | 7 000 | 3 000 | |
| Santé (vaccins, déparasitages, détiquages, mammites, dépistages) | 30 000 | 20 000 | |
| Reproduction (insémination ou taureau) | 15 000 | 5 000 | |
| Hygiène de traite (produits, matériel) | 10 000 | 5 000 | |
| Main-d'œuvre (réparti) | 60 000 | 20 000 | |
| **Total charges / vache / an** | **309 000** | **87 000** | |
| Lait vendu (croisée 1 300 l ; locale 300 l) × 350 XAF/l | 455 000 | 105 000 | 5 l × 280 j moins veau et pertes ; 1,5 l × 200 j moins autoconsommation |
| Veau (0,85 × 100 000 / 0,8 × 80 000) | 85 000 | 64 000 | |
| **Total produits / vache / an** | **540 000** | **169 000** | |
| **Marge cible / vache / an** | **≈ 231 000** | **≈ 82 000** | hors amortissement de l'étable et achat de la vache |

Sensibilité : chaque 50 XAF/l de prix du lait change la marge d'environ 65 000 XAF (croisée) et
15 000 XAF (locale) ; le prix au bord de la ferme est la principale incertitude (Q-BV-10).

### 8.9 Paramètres ajustables par la ferme

| Code | Paramètre | Défaut | Min | Max | Unité | Source |
|------|-----------|--------|-----|-----|-------|--------|
| `type_vache` | Type de vache | `croisee` | — | — | `croisee` / `locale` | — |
| `duree_lactation` | Durée de lactation visée | 305 (croisée) / 210 (locale) | 150 | 330 | j | estimation, à confirmer |
| `duree_tarissement` | Durée du tarissement | 60 | 45 | 90 | j | [B13] |
| `traites_par_jour` | Nombre de traites par jour | 2 | 1 | 2 | — | estimation |
| `concentre_par_litre` | Concentré par litre au-delà du seuil | 0,45 | 0,3 | 0,6 | kg/l | estimation, à confirmer |
| `seuil_lait_concentre` | Lait couvert par le fourrage seul | 5 | 2 | 8 | l/j | estimation, à confirmer |
| `prix_lait` | Prix du lait vendu | 350 | 200 | 800 | XAF/l | estimation, à confirmer |
| `prix_veau` | Prix d'un veau | 100 000 | 40 000 | 250 000 | XAF/tête | estimation, à confirmer |
| `age_sevrage_veau` | Âge au sevrage du veau | 90 (croisée) / 180 (locale) | 60 | 270 | j | estimation, à confirmer |
| `seuil_chute_lait` | Seuil d'alerte de baisse du lait | 20 | 10 | 40 | % sur 3 j | estimation, à confirmer |
| prix § 5.5 | Prix des intrants | voir § 5.5 | | | | |

Figés : lait colostral jamais vendu, retrait du lait des animaux traités, interdiction des
molécules non autorisées en lactation, signalements ⚠.

---

## 9. Historique du document

| Date | Version | Auteur | Changement |
|------|---------|--------|------------|
| 2026-12-10 | 0.1 (brouillon) | agent zootechnicien-rédacteur | Première rédaction : 3 parcours (embouche, naisseur, laitier), sources, points à trancher, tâches avec jour prévu, tolérance, criticité et mesure (complément du PO). **Non validé.** |
