# Parcours d'élevage — Filière PETITS RUMINANTS (chèvres, moutons)

> **STATUT : BROUILLON — À VALIDER PAR UN VÉTÉRINAIRE**
>
> Statut de parcours visé (D-17, P-4) : `brouillon`. Aucun protocole de ce document n'est validé.
> Aucune dose, aucun calendrier vaccinal, aucun délai d'attente ne doit être publié aux fermes
> avant la revue d'un vétérinaire ou d'un zootechnicien habilité (D-17, P-5).
>
> - Rédaction : agent zootechnicien-rédacteur, 2026-12-10, branche `feat/P2-parcours-contenu-ruminants`.
> - Périmètre : Cameroun (Adamaoua, Nord, Extrême-Nord, Ouest, zone forestière), races locales.
> - Montants : XAF, entiers, **ordre de grandeur à vérifier localement**.
> - Convention : chaque valeur chiffrée porte une référence `[Sxx]` (liste ci-dessous). Une valeur
>   sans source publique porte la mention **« estimation, à confirmer »**.
> - Délais d'attente : les valeurs données sont **indicatives** ; la règle à coder est
>   « délai de la notice (AMM) du produit utilisé, jamais inférieur à la valeur du parcours ».
> - Pas de JSON de pack ici (schéma en cours chez l'architecte). Les codes `snake_case` entre
>   accents graves sont proposés pour faciliter la conversion (phases, tâches, paramètres, KPI).

---

## 0. Sommaire

1. Sources
2. Points à faire trancher par l'expert
3. Maladies réglementées et à déclaration obligatoire (petits ruminants)
4. Vocabulaire proposé pour les packs (maladies, stocks, unités)
5. Repères communs (races, saisons, ressources, normes)
6. Parcours PR-REPRO — Troupeau de mères, de la lutte au sevrage
7. Parcours PR-EMB-OV — Embouche ovine (Tabaski)
8. Parcours PR-EMB-CP — Embouche caprine
9. Historique du document

---

## 1. Sources

| Réf. | Source | Usage |
|------|--------|-------|
| S01 | République du Cameroun, **Loi n° 2001/006 du 16 avril 2001** portant nomenclature et réglementation zoosanitaire des maladies du bétail réputées légalement contagieuses et à déclaration obligatoire (FAOLEX, `cmr200102`). Art. 3 : liste des maladies ; art. 4 : déclaration à l'autorité administrative et isolement obligatoires. | Maladies réglementées. **Le texte FAOLEX consulté est un scan illisible par machine : la liste exacte de l'art. 3 reste à recopier depuis le Journal officiel** (voir Q-PR-01). |
| S02 | OMSA (ex-OIE), *Code sanitaire pour les animaux terrestres*, chap. 1.3 « Maladies, infections et infestations listées par l'OMSA » (édition en vigueur). | Maladies à notifier à l'OMSA par les Services vétérinaires. |
| S03 | OMSA, *Manuel des tests de diagnostic et des vaccins pour les animaux terrestres*, chapitres PPR, clavelée/variole caprine, PPCC, charbon bactéridien. | Type de vaccin, voie, durée d'immunité. |
| S04 | FAO & OMSA, *Stratégie mondiale de contrôle et d'éradication de la PPR* (2015) et *Programme mondial d'éradication de la PPR* (PPR GEP, 2017-2021 puis 2022-2027) ; objectif d'éradication en 2030. | Place de la PPR, vaccination de masse, vaccin Nigeria 75/1. |
| S05 | Zahur A.B. et al., 2014, *Peste des Petits Ruminants Vaccine (Nigerian Strain 75/1) Confers Protection for at Least 3 Years in Sheep and Goats*, J. Biosci. Med. 2:27-33 (scirp.org, id 48991). | Durée d'immunité PPR ≥ 3 ans. |
| S06 | Recommandation du NVRI Vom (Nigeria), fabricant du vaccin PPR Nigeria 75/1 : vaccination à partir de 3 mois, rappel annuel (citée dans la littérature, p. ex. PMC10423892). Études sur anticorps maternels chez l'agneau Djallonké : vacciner entre 75 et 90 jours d'âge. | Âge de vaccination PPR des jeunes. Référence de l'étude Djallonké à préciser. |
| S07 | Vallerand F., *Revue d'élevage et de médecine vétérinaire des pays tropicaux* (REMVT, CIRAD) : brebis Djallonké à Nkolbisson (Cameroun), prolificité moyenne 117 % (107 à 120 % selon l'année) ; d'autres auteurs donnent 110-115 %. | Prolificité Djallonké. |
| S08 | REMVT (CIRAD), étude Monts Bamboutos (Ouest Cameroun), 1994-1998 : intervalle entre agnelages 283 j (Djallonké pur) et 262 j (Mérinos × Djallonké) ; mortalité naissance-sevrage 45,4 % (Djallonké pur). | Intervalle entre mises bas, mortalité des jeunes (situation de départ). |
| S09 | REMVT (CIRAD), station de Kolda (Sénégal), 1975-1980 : intervalle entre agnelages 307 ± 14 j ; mortalité naissance-sevrage (4 mois) 33 %, variable avec la pluviosité. Station du Togo : 11,7 % avant sevrage. | Écart entre élevage traditionnel et élevage suivi. |
| S10 | Chèvre naine d'Afrique de l'Ouest (WAD) : troupeau du Ghana 1970-1989, âge à la 1re mise bas 543 j, intervalle 284 j, prolificité 185,5 % (Ghana J. Agric. Sci., AJOL `gjas/179638`) ; Katamanso (Ghana) 2004-2012 : intervalle 247 j ; Sud-Ouest Nigeria : intervalle 261 ± 75 j, taille de portée 1,6 ± 0,5 (FAO, documents x5520b / x5460e). | KPI chèvre naine. |
| S11 | FAO, documents techniques sur les petits ruminants en Afrique (fao.org/4/x5520b) : mortalité des chevreaux 21,9 % jusqu'à 3 mois, pic de 46-60 % en saison fraîche (pneumonies). | Seuils d'alerte jeunes. |
| S12 | Agromisa/CTA, **Agrodok n° 7** *L'élevage des chèvres dans les zones tropicales* (2004 et rééditions). | Normes de logement, lutte, conduite, colostrum, soins du nouveau-né. |
| S13 | CIRAD-GRET, *Mémento de l'agronome* (2002), chapitres alimentation des ruminants et petits ruminants. | Ingestion (MS en % du poids vif), eau, minéraux. |
| S14 | ILRI / ESGPIP (Ethiopia Sheep and Goat Productivity Improvement Program), *Technical Bulletins* sur l'engraissement des ovins et caprins (2008-2010). | GMQ d'embouche avec concentré, durée, sélection des animaux. |
| S15 | Presse camerounaise sur la Tabaski : Yaoundé juin 2025, mouton de 40 000 à 200 000 XAF ; mai 2026, de 80 000 à 500 000 XAF ; 2024, de 30 000 à 350 000 XAF (le360 Afrique, Cameroon Tribune, cameroun24). | Prix de vente, ordre de grandeur. |
| S16 | Notices (AMM) des spécialités vétérinaires disponibles au Cameroun (ivermectine, albendazole, lévamisole, oxytétracycline, amitraz, deltaméthrine, diminazène). | Délais d'attente : **toujours la notice**. |
| S17 | MINEPIA (Ministère de l'Élevage, des Pêches et des Industries animales), campagnes nationales de vaccination (PPR notamment) et LANAVET (Laboratoire national vétérinaire, Garoua-Boklé) : production de vaccins pour bovins, petits ruminants et volailles. | Disponibilité des vaccins, campagnes. Calendrier annuel exact à obtenir auprès des délégations (Q-PR-03). |

---

## 2. Points à faire trancher par l'expert

| ID | Question | Proposition du rédacteur |
|----|----------|--------------------------|
| Q-PR-01 | Liste exacte des maladies « réputées légalement contagieuses » de la loi 2001/006 (art. 3) pour ovins et caprins, et éventuels textes d'application plus récents. | Recopier l'art. 3 depuis le JO ; à défaut, appliquer la liste OMSA [S02] en § 3, marquée « à confirmer ». |
| Q-PR-02 | Vaccin PPR des jeunes : 3 mois (NVRI) ou 75-90 jours (étude Djallonké) ? Rappel annuel (NVRI) ou unique pour la vie économique (≥ 3 ans [S05]) ? | J+90 d'âge, rappel annuel par prudence et pour suivre les campagnes MINEPIA. |
| Q-PR-03 | Calendrier des campagnes MINEPIA (PPR, pasteurellose) par région : la ferme doit-elle se caler sur la campagne ou sur son propre calendrier ? | Paramètre `mois_campagne_vaccinale` (défaut : mois avant la saison des pluies de la région). |
| Q-PR-04 | Vaccination pasteurellose des petits ruminants : vaccin disponible (LANAVET ou importé), âge, primovaccination en 2 injections ? | 2 injections à 3-4 semaines d'intervalle à partir de 3 mois, rappel annuel avant les pluies ; **estimation, à confirmer**. |
| Q-PR-05 | Clavelée / variole caprine, PPCC et entérotoxémie : faut-il les vacciner en routine au Nord et à l'Extrême-Nord ? | Vaccination optionnelle activée par le pack pays/région, désactivée par défaut. |
| Q-PR-06 | Délais d'attente par spécialité réellement vendue au Cameroun (ivermectine, albendazole, amitraz, deltaméthrine). | Garder la règle « notice », valeur du parcours = plancher prudent (§ 5.6). |
| Q-PR-07 | Albendazole en début de gestation (risque tératogène) : contre-indication à coder comme règle bloquante (déparasitage interdit entre J0 et J45 de lutte avec cette molécule) ? | Oui, alerte bloquante si molécule = albendazole et phase = lutte/début gestation. |
| Q-PR-08 | Seuils d'alerte mortalité (jeunes, adultes) et GMQ minimal acceptables pour une ferme suivie (pas une station). | Valeurs proposées § 6.7, 7.6, 8.6. |
| Q-PR-09 | Coccidiose des jeunes : traitement préventif systématique (toltrazuril, sulfamides) ou seulement sur signe ? | Seulement sur signe (diarrhée) + hygiène ; antimicrobiens tracés (registre). |
| Q-PR-10 | Durée de quarantaine à l'achat : 14 j (proposé) ou 21 j (couvre l'incubation PPR, 3-10 j, et la clavelée, jusqu'à 21 j) ? | 21 j si les animaux viennent d'un marché à bétail ; 14 j si origine connue. |
| Q-PR-11 | Fièvre de la vallée du Rift, brucellose (B. melitensis) : dépistage à l'achat des reproducteurs ? | Recommandé pour les reproducteurs, pas exigé ; à trancher. |
| Q-PR-13 | Fenêtres de tolérance et criticité des tâches (§ 6.2, 6.3, 7.2, 7.3, 8.2) : presque toutes sont des estimations du rédacteur. En particulier : un vaccin PPR fait 30 j après l'âge prévu est-il « hors délais » ou « non réalisé » ? | Garder les fenêtres proposées ; « non réalisée » si la tâche n'est pas faite à la fin de la tolérance + 30 j (règle à valider avec l'architecte). |
| Q-PR-12 | Prix 2026 du tourteau de coton (SODECOTON), du son de blé/maïs et des pierres à lécher par région. | Valeurs § 5.5 = estimations à remplacer par une enquête des Structures. |

---

## 3. Maladies réglementées et à déclaration obligatoire

> **SIGNALEMENT OBLIGATOIRE.** Toute suspicion d'une maladie marquée ⚠ doit être déclarée sans délai
> au poste vétérinaire, à la délégation d'arrondissement du MINEPIA ou à l'autorité administrative,
> avec **isolement immédiat des animaux malades ou suspects** [S01 art. 4]. Le parcours doit proposer
> un signalement (objet `disease_signal`) dès qu'un signe clinique évocateur est saisi.
> Ne jamais vendre, déplacer ou abattre un animal suspect avant l'avis du vétérinaire.

| Maladie | Code proposé | Espèces | OMSA [S02] | Loi 2001/006 [S01] | Zoonose | Signes d'appel (pour la saisie) |
|---------|--------------|---------|------------|--------------------|---------|-------------------------------|
| ⚠ Peste des petits ruminants (PPR) | `ppr` (existe dans global.core, `notifiable: true`) | ovins, caprins | oui | à confirmer (Q-PR-01) | non | fièvre, jetage, lésions/croûtes buccales, diarrhée, toux, mortalité brutale de plusieurs animaux |
| ⚠ Clavelée et variole caprine | `clavelee_variole_caprine` | ovins, caprins | oui | à confirmer | non | fièvre, nodules cutanés (zones sans laine), jetage |
| ⚠ Pleuropneumonie contagieuse caprine (PPCC) | `ppcc` | caprins | oui | à confirmer | non | toux, respiration difficile, mortalité élevée chez les chèvres |
| ⚠ Fièvre aphteuse | `fievre_aphteuse` | ovins, caprins, bovins, porcins | oui | à confirmer | non | boiterie, vésicules bouche/onglons, salivation |
| ⚠ Fièvre de la vallée du Rift | `fievre_vallee_rift` | ruminants | oui | à confirmer | **oui** | avortements en série, mortalité des jeunes après fortes pluies |
| ⚠ Brucellose (B. melitensis) | `brucellose` | caprins, ovins (et bovins) | oui | à confirmer | **oui** | avortements en fin de gestation, rétention placentaire, orchite |
| ⚠ Charbon bactéridien | `charbon_bacteridien` | toutes | oui | à confirmer | **oui** | mort subite, sang noir non coagulé aux orifices — **ne pas ouvrir le cadavre** |
| ⚠ Tuberculose | `tuberculose` | bovins, petits ruminants, porcins | — (bovine listée) | **oui** (citée à l'art. 3 pour bovins, petits ruminants et porcins, d'après les extraits FAOLEX) | **oui** | amaigrissement chronique, toux |
| ⚠ Rage | `rage` (existe) | toutes | oui | **oui** (citée pour toutes espèces dans les extraits) | **oui** | changement de comportement, paralysie, morsure |
| ⚠ Cowdriose (heartwater) | `cowdriose` | ruminants | oui | à confirmer | non | signes nerveux, mort rapide, forte infestation de tiques *Amblyomma* |
| Pasteurellose pulmonaire | `pasteurellose` | ovins, caprins | non (seule la septicémie hémorragique bovine est listée) | à confirmer | non | toux, jetage, fièvre, souvent après stress ou changement de saison |
| Ecthyma contagieux | `ecthyma` | ovins, caprins | non | non | oui (lésions mains) | croûtes aux lèvres des jeunes |
| Entérotoxémie | `enterotoxemie` | ovins, caprins | non | non | non | mort subite des animaux en bon état après changement d'aliment |
| Strongyloses gastro-intestinales, *Haemonchus* | `strongylose` (acte : `deparasitage_interne`) | ovins, caprins | non | non | non | muqueuses pâles (FAMACHA), œdème sous la mâchoire, diarrhée, amaigrissement |
| Coccidiose | `coccidiose` | jeunes | non | non | non | diarrhée parfois sanglante des jeunes de 3 semaines à 4 mois |

---

## 4. Vocabulaire proposé pour les packs

Les packs actuels (`global.core.json`) connaissent `species_profile` `petits_ruminants`
(gestion `mixte`, gestation 150 j, catégories `brebis`, `chevre`, `belier`, `bouc`, `jeune`),
la maladie `ppr` et les unités `kg`, `g`, `l`, `ml`, `dose`, `piece`, `tete`. Propositions
(à arbitrer par l'architecte, aucune modification de pack faite ici) :

- **Maladies** : `clavelee_variole_caprine`, `ppcc`, `fievre_aphteuse`, `fievre_vallee_rift`,
  `brucellose`, `charbon_bacteridien`, `tuberculose`, `cowdriose`, `pasteurellose`, `ecthyma`,
  `enterotoxemie`, `coccidiose` ; actes : `deparasitage_interne`, `deparasitage_externe`
  (l'acte existant `vermifugation` couvre chien et volaille, il faudrait l'étendre ou le doubler).
- **Stocks** : `vaccin_ppr`, `vaccin_pasteurellose_pr`, `vermifuge_ruminant`, `acaricide`,
  `pierre_a_lecher` (`piece`), `tourteau_coton` (`kg`), `son_ble` (`kg`), `son_mais` (`kg`),
  `fanes_arachide` (`kg`), `fanes_niebe` (`kg`), `mais_grain` (`kg`), `cmv_ruminant` (`kg`),
  `foin` (`kg`).
- **Catégories manquantes** : `agneau`, `chevreau` (aujourd'hui fusionnés dans `jeune`),
  `antenaise` (jeune femelle de renouvellement). À décider (Q-PR à créer côté architecte).

---

## 5. Repères communs

### 5.1 Races locales (Cameroun)

| Race | Zone | Poids adulte (femelle / mâle) | Notes |
|------|------|-------------------------------|-------|
| Mouton Djallonké (mouton nain d'Afrique de l'Ouest) | Sud, Centre, Ouest, Adamaoua | 20-30 kg / 25-40 kg — **estimation, à confirmer** | trypanotolérant, prolificité 110-120 % [S07] |
| Mouton peul (Oudah, Bali-Bali, Waila) | Nord, Extrême-Nord, Adamaoua | 30-45 kg / 40-60 kg — **estimation, à confirmer** | grand format, recherché pour la Tabaski, peu trypanotolérant |
| Chèvre naine (WAD) | Sud, Centre, Ouest, Littoral | 18-25 kg / 20-30 kg — **estimation, à confirmer** | prolifique (≈ 1,6-1,85 chevreau/mise bas [S10]), trypanotolérante |
| Chèvre du Sahel / chèvre rousse | Nord, Extrême-Nord | 25-35 kg / 30-45 kg — **estimation, à confirmer** | plus grande, moins prolifique, sensible à l'humidité |

### 5.2 Saisons (repères, la ferme ajuste)

| Région | Saison des pluies | Saison sèche | Source |
|--------|-------------------|--------------|--------|
| Adamaoua | avril à octobre | novembre à mars | estimation, à confirmer (moyennes climatiques) |
| Nord, Extrême-Nord | juin à septembre/octobre | octobre à mai | estimation, à confirmer |
| Ouest (hauts plateaux) | mars à novembre | décembre à février | estimation, à confirmer |
| Sud, Centre (bimodal) | deux saisons des pluies (mars-juin, août-novembre) | deux saisons sèches | estimation, à confirmer |

Paramètre de ferme `debut_saison_pluies` (date) : sert à placer les vaccinations « avant les pluies »
et la complémentation de saison sèche.

### 5.3 Ressources alimentaires

Pâturage naturel ; résidus de récolte (fanes d'arachide, fanes de niébé, tiges et feuilles de maïs
et de sorgho) ; sous-produits (son de blé, son de maïs, son de riz, tourteau de coton, drêches de
brasserie près des villes) ; ligneux fourragers (*Leucaena*, *Gliricidia*, ficus) ; feuilles de
manioc en zone forestière. Ingestion de matière sèche : environ 3 à 4 % du poids vif pour les
chèvres et 2,5 à 3,5 % pour les moutons [S13]. Eau : 3 à 6 l/j par adulte selon saison, à volonté
[S12, S13 ; fourchette = estimation, à confirmer].

### 5.4 Normes de logement (communes aux 3 parcours)

| Norme | Valeur | Source |
|-------|--------|--------|
| Surface d'abri par adulte | 1,0 à 1,5 m² | [S12] (chèvres) ; ovins : estimation, à confirmer |
| Surface par mère avec jeunes | 1,5 à 2,0 m² | estimation, à confirmer |
| Surface par animal d'embouche (claustration) | 1,0 à 1,2 m² + aire d'exercice | estimation, à confirmer |
| Sol | surélevé (caillebotis à 0,5-1 m) en zone humide pour les chèvres ; sol sec et en pente sinon | [S12] |
| Toit, ventilation | toit débordant, côtés ouverts au-dessus de 1 m, abri contre la pluie et les vents | [S12] |
| Mangeoire | 30 à 40 cm de front d'auge par adulte | estimation, à confirmer |
| Abreuvoir | eau propre, nettoyée chaque jour | [S12] |
| Infirmerie / quarantaine | case séparée, à au moins 10 m du troupeau, matériel dédié | estimation, à confirmer |

### 5.5 Prix de référence (paramètres ajustables, ordre de grandeur à vérifier localement)

| Paramètre | Code | Défaut | Min | Max | Unité | Source |
|-----------|------|--------|-----|-----|-------|--------|
| Prix du tourteau de coton | `prix_tourteau_coton` | 200 | 100 | 450 | XAF/kg | estimation, à confirmer (Q-PR-12) |
| Prix du son de blé ou de maïs | `prix_son` | 125 | 60 | 250 | XAF/kg | estimation, à confirmer |
| Prix des fanes d'arachide/niébé | `prix_fanes` | 75 | 25 | 200 | XAF/kg | estimation, à confirmer |
| Prix du maïs grain | `prix_mais` | 200 | 120 | 400 | XAF/kg | estimation, à confirmer |
| Prix d'une pierre à lécher (≈ 5 kg) | `prix_pierre_lecher` | 3 000 | 1 500 | 6 000 | XAF/pièce | estimation, à confirmer |
| Coût d'un acte de vaccination (dose + pose) | `cout_vaccin_dose` | 300 | 100 | 1 000 | XAF/dose | estimation, à confirmer (dose souvent subventionnée en campagne MINEPIA [S17]) |
| Coût d'un déparasitage interne | `cout_deparasitage` | 500 | 200 | 1 500 | XAF/tête | estimation, à confirmer |
| Coût d'un détiquage | `cout_detiquage` | 250 | 100 | 1 000 | XAF/tête | estimation, à confirmer |

### 5.6 Médicaments courants et délais d'attente (indicatifs, toujours la notice [S16])

| Molécule | Usage | Voie | Délai viande | Délai lait | Précaution |
|----------|-------|------|--------------|------------|------------|
| Vaccin PPR vivant atténué (Nigeria 75/1) | PPR | sous-cutanée, 1 ml | 0 j — estimation, à confirmer | 0 j — estimation, à confirmer | chaîne du froid, reconstituer et utiliser dans l'heure [S03 ; délai d'usage = estimation] |
| Ivermectine 1 % injectable | strongles, gales, poux | sous-cutanée, 0,2 mg/kg | ≥ 35 j — estimation, à confirmer | interdit chez les laitières — estimation, à confirmer | [S16] |
| Albendazole oral | strongles, ténias, douve (dose plus forte) | orale | ≥ 10 j — estimation, à confirmer | ≥ 4 j — estimation, à confirmer | **contre-indiqué au 1er tiers de gestation** (Q-PR-07) |
| Lévamisole | strongles | orale ou injectable | ≥ 7 j — estimation, à confirmer | ≥ 3 j — estimation, à confirmer | marge de sécurité étroite : peser |
| Amitraz (bain, pulvérisation) | tiques, gales | externe | ≥ 7 j — estimation, à confirmer | ≥ 2 j — estimation, à confirmer | toxique pour les équidés et les chiens |
| Deltaméthrine (pour-on) | tiques, mouches | externe | ≥ 7 j — estimation, à confirmer | selon notice | rincer le matériel loin des points d'eau |
| Oxytétracycline LA (20 %) | pasteurellose, piétin, cowdriose | intramusculaire | ≥ 28 j — estimation, à confirmer | ≥ 7 j — estimation, à confirmer | prescription vétérinaire, inscription au registre antimicrobiens |

---

## 6. Parcours PR-REPRO — Troupeau de mères, de la lutte au sevrage

- **Code proposé** : `pr_reproduction_meres`
- **Objet suivi** : troupeau (lot de mères) + jeunes nés dans le cycle.
- **Jour 0** : début de la lutte (introduction du bélier ou du bouc). Cycle de 270 j, puis
  le parcours recommence (intervalle entre mises bas visé 240-270 j, § 6.8).
- **Variantes** : `espece` = `ovin` ou `caprin` (change la durée de gestation et les KPI).
- **Système** : semi-intensif (pâturage le jour, abri la nuit, complément ciblé).

### 6.1 Phases

| Code | Phase | Jours | Commentaire |
|------|-------|-------|-------------|
| `preparation` | Préparation à la lutte (flushing) | J-21 à J-1 | tri, état corporel, déparasitage, complément |
| `lutte` | Lutte | J0 à J35 | 2 cycles œstraux : 17 j chez la brebis, 21 j chez la chèvre [S12 pour la chèvre ; brebis : estimation, à confirmer] |
| `gestation` | Gestation | J36 à J120 | diagnostic de gestation par observation (non-retour) |
| `fin_gestation` | Fin de gestation | J121 à J144 | dernier tiers : besoins en hausse |
| `mise_bas` | Mises bas | J145 à J160 | gestation ≈ 150 j (global.core) ; brebis 145-152 j, chèvre 146-155 j (estimation, à confirmer) |
| `allaitement` | Allaitement | J161 à J240 | jeunes de 0 à ≈ 90 j |
| `sevrage` | Sevrage et tri | J241 à J270 | jeunes de 90 à 120 j ; tri, vente, renouvellement |

### 6.2 Tâches

Lecture des colonnes (complément du PO, suivi par statut : à venir, en cours, réalisée dans les
délais, réalisée hors délais, non réalisée) :
- **Jour prévu** : `J+x` relatif au J0 du parcours, `âge+x` relatif à la naissance du jeune,
  ou récurrence (`chaque jour`, `tous les n j`) bornée à une phase.
- **Tolérance** : jours acceptés avant / après le jour prévu pour que la tâche soit « réalisée dans
  les délais ». Pour une tâche récurrente quotidienne, `0/+0` = le jour même.
- **Criticité** : `critique` (santé, réglementaire, survie : vaccin, colostrum, signalement),
  `importante` (performance, prévention), `normale` (routine).
- **Mesure** : valeur saisie à la réalisation (alimente KPI et alertes) ; « — » = simple case cochée.
- Toutes les tolérances sans source sont des **estimations, à confirmer**.

| Code | Tâche | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Mesure à la réalisation | Phase | Source |
|------|-------|-------------------------|-------------------------|-----------|-------------------------|-------|--------|
| `nettoyage_abreuvoirs` | Nettoyer et remplir les abreuvoirs | chaque jour | 0/+0 | normale | — | toutes | [S12] |
| `observation_troupeau` | Compter les animaux au retour du pâturage, noter boiteries, toux, diarrhées, animaux isolés | chaque jour | 0/+0 | importante | effectif présent (tête), nombre de morts, nombre de malades, signes observés (liste) | toutes | [S12] |
| `curage_abri` | Retirer fumier et litière humide | tous les 7 j (tous les 2 j en saison des pluies) | 0/+2 (0/+1 en saison des pluies) | normale | — | toutes | [S12] ; fréquence et tolérance = estimation |
| `note_etat_corporel` | Noter l'état corporel des mères (échelle 1 à 5) | J-21, J+120, J+240 | -7/+7 | importante | note d'état corporel moyenne, nombre de mères < 2,5 | preparation, fin_gestation, sevrage | estimation, à confirmer |
| `famacha` | Contrôle de la couleur de la muqueuse de l'œil (anémie, *Haemonchus*) | tous les 14 j en saison des pluies, tous les 30 j sinon | -3/+3 | importante | nombre d'animaux examinés, nombre en classe 4-5 | toutes | méthode FAMACHA ; fréquence = estimation |
| `tri_reformes` | Réformer : mères sans mise bas sur 2 cycles, mammites, dents usées, boiteries chroniques | J-21 et J+250 | -7/+14 | importante | nombre de mères réformées, motif | preparation, sevrage | estimation, à confirmer |
| `introduction_male` | Introduire le mâle (1 pour 25 à 30 femelles) | J0 | 0/+3 | importante | nombre de femelles mises à la lutte, identifiant du mâle | lutte | [S12] (chèvres) ; ovins : estimation |
| `retrait_male` | Retirer le mâle (lutte contrôlée) | J+35 | -2/+7 | normale | — | lutte | estimation, à confirmer |
| `releve_non_retours` | Noter les femelles revenues en chaleur | J+19 (ovin 17, caprin 21) et J+38 | -2/+3 | importante | nombre de femelles revenues en chaleur | lutte, gestation | durées de cycle [S12] ; tolérance = estimation |
| `preparer_case_mise_bas` | Préparer une case propre, sèche, paillée | J+140 | -5/+3 | importante | — | fin_gestation | [S12] |
| `surveillance_mises_bas` | Surveiller 2 fois par jour, aider seulement si travail > 1 h sans progrès | chaque jour de J+145 à J+160 | 0/+0 | critique | nombre de mises bas, nés vivants, mort-nés, mises bas assistées | mise_bas | [S12] ; durée = estimation |
| `colostrum` | Vérifier que chaque nouveau-né tète le colostrum dans les 2 h | âge+0 (dans les 2 h) | 0/+0 | critique | nombre de jeunes ayant tété (oui/non par jeune) | mise_bas | [S12] |
| `soin_cordon` | Désinfecter le cordon (teinture d'iode) | âge+0 | 0/+1 | importante | — | mise_bas | [S12] |
| `identification_jeunes` | Identifier (boucle, collier) et enregistrer : date, mère, sexe | âge+3 | -3/+4 | importante | identifiant, mère, sexe, poids de naissance si balance | mise_bas | estimation, à confirmer |
| `pesee_jeunes_30` | Peser les jeunes à 30 j | âge+30 | -5/+5 | importante | poids moyen (kg), nombre pesés | allaitement | estimation, à confirmer |
| `pesee_jeunes_sevrage` | Peser les jeunes au sevrage | âge+90 (= `age_sevrage`) | -7/+7 | importante | poids moyen (kg), nombre pesés, nombre sevrés | sevrage | estimation, à confirmer |
| `creep_feeding` | Donner aux jeunes un accès réservé à du fourrage de qualité et un peu de concentré | chaque jour d'âge+21 au sevrage | 0/+0 | normale | quantité de concentré distribuée (kg) | allaitement | [S14] ; âge = estimation |
| `distribution_complement_meres` | Distribuer le complément des mères (flushing, fin de gestation, allaitement) | chaque jour de J-21 à J+21 et de J+121 à J+240 | 0/+0 | importante | quantité distribuée (kg) | preparation, lutte, fin_gestation, allaitement | § 6.4 |
| `sevrage` | Séparer les jeunes de leur mère | âge+90 (= `age_sevrage`) | -7/+14 | importante | nombre de jeunes sevrés | sevrage | estimation, à confirmer |
| `parage_onglons` | Parer les onglons | tous les 90 j | -15/+15 | normale | nombre d'animaux parés, nombre de boiteries | toutes | estimation, à confirmer |
| `vente_jeunes` | Vendre les jeunes non gardés pour le renouvellement | J+260 | -20/+30 | normale | nombre vendus, poids moyen (kg), recette (XAF) | sevrage | estimation, à confirmer |

### 6.3 Protocole sanitaire (à valider par un vétérinaire)

Chaque acte est aussi une tâche suivie par statut (mêmes conventions qu'au § 6.2). Mesure commune
à tout acte sanitaire : nombre d'animaux traités, produit (stock), numéro de lot du produit,
quantité utilisée (dose ou ml), date de fin du délai d'attente calculée.

| Code | Acte | Maladie visée | Animaux | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Voie / dose | Délai viande / lait | Source |
|------|------|---------------|---------|-------------------------|-------------------------|-----------|-------------|---------------------|--------|
| `vacc_ppr_jeunes` | Vaccin PPR | ⚠ PPR | jeunes | âge+90 | -15/+30 (ne pas vacciner avant 75 j : anticorps maternels [S06]) | critique | SC, 1 ml, vaccin vivant atténué Nigeria 75/1 | 0 / 0 (estimation, à confirmer) | [S04, S06] ; Q-PR-02 |
| `vacc_ppr_rappel` | Rappel PPR | ⚠ PPR | tout le troupeau non vacciné dans l'année | tous les 365 j, au mois `mois_campagne_vaccinale` | -30/+30 | critique | SC, 1 ml | 0 / 0 (estimation, à confirmer) | [S06] ; immunité ≥ 3 ans [S05] ; Q-PR-02, Q-PR-03 |
| `vacc_pasteurellose_primo` | Vaccin pasteurellose (inactivé), 1re injection | pasteurellose | jeunes et non vaccinés | âge+90 | -15/+30 | importante | SC selon notice | selon notice | **estimation, à confirmer** (Q-PR-04) |
| `vacc_pasteurellose_rappel1` | Vaccin pasteurellose, 2e injection | pasteurellose | idem | 1re injection + 28 j | -7/+7 | importante | SC selon notice | selon notice | **estimation, à confirmer** |
| `vacc_pasteurellose_annuel` | Rappel annuel pasteurellose | pasteurellose | tout le troupeau | tous les 365 j, 30 j avant `debut_saison_pluies` | -15/+15 | importante | SC selon notice | selon notice | **estimation, à confirmer** |
| `vacc_clavelee` | Vaccin clavelée / variole caprine | ⚠ clavelée | troupeau, zones à risque (Nord, Extrême-Nord) | tous les 365 j, si activé par l'expert | -30/+30 | critique (si activé) | SC/intradermique selon notice | selon notice | [S03] ; Q-PR-05 |
| `deparasitage_meres_flushing` | Déparasitage interne des mères | strongyloses | mères | J-21 | -7/+7 | importante | ivermectine ou lévamisole (**pas d'albendazole juste avant ou pendant la lutte**) | voir § 5.6 | [S16] ; Q-PR-07 |
| `deparasitage_meres_peripartum` | Déparasitage interne des mères | strongyloses (pic après mise bas) | mères | J+140 | -5/+20 | importante | molécule compatible avec la gestation (avis vétérinaire) | voir § 5.6 | estimation, à confirmer |
| `deparasitage_jeunes_1` | Déparasitage interne des jeunes | strongyloses, ténias | jeunes | âge+49 | -7/+7 | importante | orale, dose au poids | voir § 5.6 | estimation, à confirmer |
| `deparasitage_jeunes_2` | Déparasitage interne des jeunes | strongyloses | jeunes | âge+90 (au sevrage) | -7/+14 | importante | orale, dose au poids | voir § 5.6 | estimation, à confirmer |
| `deparasitage_cible` | Déparasitage sélectif | *Haemonchus* | animaux FAMACHA 4 ou 5 | déclenchée par `famacha` (pas de date fixe) | 0/+2 | importante | orale | voir § 5.6 | méthode FAMACHA (limite les résistances) |
| `detiquage` | Détiquage (bain, pulvérisation ou pour-on) | tiques (cowdriose, dermatophilose), gales | tout le troupeau | tous les 14 j en saison des pluies, tous les 30 j en saison sèche | -2/+3 | importante | externe | voir § 5.6 | estimation, à confirmer |
| `quarantaine_achat` | Quarantaine des animaux achetés : isolement, vaccin PPR, déparasitage, détiquage | toutes | entrants | jour d'arrivée de l'animal, durée 14 à 21 j (Q-PR-10) | 0/+1 pour les actes d'entrée ; fin de quarantaine : jamais avant la durée prévue | critique | — | — | estimation, à confirmer |

Biosécurité et quarantaine :
- n'acheter que des animaux examinés, sans toux, jetage, diarrhée ni croûtes ; demander le
  certificat de vaccination PPR et le laissez-passer sanitaire pour les animaux de marché ;
- isoler les entrants 14 à 21 j (Q-PR-10), loin du troupeau, abreuvoir et matériel dédiés ;
- ne pas mélanger les animaux au retour d'un marché ou d'une transhumance sans observation de 14 j ;
- enterrer profondément ou brûler les cadavres, avortons et placentas ; ne jamais les donner
  aux chiens ; **ne jamais ouvrir un cadavre mort subitement** (charbon) ;
- porter des gants pour manipuler un avorton (brucellose, fièvre de la vallée du Rift) ;
- registre des traitements et des antimicrobiens tenu à jour.

### 6.4 Alimentation

| Phase | Base | Complément (par mère et par jour) | Source |
|-------|------|-----------------------------------|--------|
| preparation (flushing) | pâturage + fanes | 200 à 300 g de concentré (son + tourteau de coton) pendant 3 semaines avant et 3 semaines après J0 | [S12] (principe du flushing) ; quantités = estimation, à confirmer |
| lutte | pâturage | flushing poursuivi jusqu'à J21 | estimation, à confirmer |
| gestation | pâturage + résidus de récolte | aucun si état corporel ≥ 3 ; 100 g sinon | estimation, à confirmer |
| fin_gestation | pâturage + fanes de légumineuses | 200 à 300 g de concentré | [S13] (besoins du dernier tiers) ; quantités = estimation, à confirmer |
| allaitement | pâturage + fanes | 250 à 400 g de concentré (plus pour les portées doubles) ; jeunes : creep feeding | estimation, à confirmer |
| sevrage | pâturage | jeunes sevrés : 100 à 200 g de concentré | estimation, à confirmer |

- Concentré de référence : 2/3 son de maïs ou de blé + 1/3 tourteau de coton (estimation, à confirmer).
- Pierre à lécher (ou minéraux + sel) à disposition permanente [S12, S13].
- Eau propre à volonté, au moins 2 abreuvements par jour en saison sèche [S12].
- Saison sèche : réserver fanes et foin récoltés en fin de saison des pluies ; prévoir 0,5 à 1 kg
  de fourrage sec par mère et par jour sur 120 j (estimation, à confirmer).

### 6.5 Normes

Voir § 5.4. Spécifique : case de mise bas de 1,5 à 2 m² par mère, paillée, sans courant d'air
(estimation, à confirmer) ; ratio mâle/femelles 1 pour 25-30 [S12] ; âge minimal de mise à la
reproduction des femelles : 8-10 mois et ≥ 2/3 du poids adulte (estimation, à confirmer).

### 6.6 Seuils d'alerte

| Code | Condition | Gravité | Action proposée | Source |
|------|-----------|---------|-----------------|--------|
| `mortalite_jeunes_sem` | décès de jeunes ≥ 5 % des nés sur 7 j | critique | appeler le vétérinaire ; vérifier colostrum, froid, diarrhée, pneumonie | estimation, à confirmer |
| `mortalite_jeunes_cumul` | mortalité naissance-sevrage ≥ 20 % | attention | revoir l'hygiène des cases, le colostrum et la saison de mise bas | référence : 11,7 % en station [S09], 21,9 % [S11], 33-45 % en traditionnel [S08, S09] |
| `mortalite_adultes` | ≥ 2 adultes morts en 7 j ou mort brutale avec fièvre/diarrhée/jetage | critique | **suspicion PPR ou charbon : isoler, ne pas ouvrir, déclarer** ([S01] art. 4) | estimation, à confirmer |
| `avortements` | ≥ 2 avortements en 30 j ou ≥ 5 % des mères | critique | gants, isoler, garder l'avorton au frais pour le vétérinaire ; suspicion brucellose / FVR | estimation, à confirmer |
| `signes_ppr` | saisie de « croûtes buccales + diarrhée + jetage » | critique | proposer `disease_signal` `ppr`, isolement | [S04] |
| `famacha_eleve` | ≥ 20 % des animaux en FAMACHA 4-5 | attention | déparasiter les animaux concernés, changer de parcelle | estimation, à confirmer |
| `non_retour_faible` | > 30 % des femelles reviennent en chaleur à J35-J42 | attention | vérifier le mâle (fertilité, boiterie), l'état corporel | estimation, à confirmer |
| `gmq_jeunes_faible` | GMQ naissance-sevrage < 60 g/j (ovins) ou < 40 g/j (caprins) | attention | complément mères, creep feeding, déparasitage | estimation, à confirmer |

### 6.7 Objectifs chiffrés (KPI cibles)

| KPI | Code | Ovin (Djallonké) | Caprin (chèvre naine) | Situation fréquente en élevage traditionnel | Source |
|-----|------|------------------|-----------------------|---------------------------------------------|--------|
| Fertilité (mères ayant mis bas / mères mises à la lutte) | `fertilite` | ≥ 85 % | ≥ 85 % | 70-80 % | estimation, à confirmer |
| Prolificité (nés / mise bas) | `prolificite` | 1,15 à 1,20 | 1,6 à 1,8 | 1,10-1,15 (ovin) | [S07] ovin ; [S10] caprin |
| Intervalle entre mises bas | `intervalle_mises_bas` | ≤ 270 j | ≤ 260 j | 283-307 j (ovin) | [S08, S09] ovin ; [S10] caprin (247-284 j) |
| Mortalité naissance-sevrage | `mortalite_jeunes` | ≤ 15 % | ≤ 15 % | 33-45 % | cible : estimation entre [S09] station (11,7 %) et [S11] ; situation : [S08, S09] |
| Poids au sevrage (90 j) | `poids_sevrage` | ≥ 10 kg | ≥ 7 kg | — | estimation, à confirmer |
| GMQ naissance-sevrage | `gmq_jeunes` | ≥ 80 g/j | ≥ 55 g/j | — | estimation, à confirmer |
| Jeunes sevrés par mère et par an | `productivite_numerique` | ≥ 1,3 | ≥ 2,0 | — | calcul : prolificité × (365 / intervalle) × (1 − mortalité), estimation |
| Âge à la 1re mise bas | `age_premiere_mise_bas` | ≤ 15 mois | ≤ 15 mois | 18 mois (543 j, chèvre naine [S10]) | estimation, à confirmer |

### 6.8 Budget prévisionnel (par mère et par an, ordre de grandeur à vérifier localement)

Hypothèses : troupeau de 20 mères + 1 mâle, semi-intensif, KPI cibles § 6.7. Toutes valeurs
**estimation, à confirmer** sauf mention.

| Poste | Ovin (XAF) | Caprin (XAF) | Calcul |
|-------|-----------:|-------------:|--------|
| Concentré mères (flushing 42 j × 0,25 kg + fin de gestation et allaitement 100 j × 0,3 kg ≈ 40 kg) | 6 000 | 6 000 | 40 kg × 150 XAF/kg (mélange son 125 + tourteau 200) |
| Fourrage sec de saison sèche (≈ 60 kg) | 4 500 | 4 500 | 60 kg × 75 XAF/kg |
| Pierre à lécher (≈ 1 pierre pour 3 mères/an) | 1 000 | 1 000 | 3 000 / 3 |
| Santé mère (PPR 300, pasteurellose 2 × 300, 3 déparasitages 1 500, 15 détiquages 3 750) | 6 150 | 6 150 | prix § 5.5 |
| Santé jeunes (par jeune : PPR 300, pasteurellose 600, 2 déparasitages 1 000 = 1 900) | 2 850 | 4 750 | 1,5 jeune (ovin) ; 2,5 jeunes (caprin) nés/an avant mortalité |
| Creep feeding jeunes (≈ 5 kg par jeune) | 1 125 | 1 875 | 5 kg × 150 XAF × jeunes |
| Mâle (amortissement + entretien, réparti sur 20 mères) | 2 500 | 2 000 | (achat 60 000 / 3 ans + entretien 30 000) / 20 ; (50 000 / 3 + 25 000) / 20 |
| Abri, matériel (amortissement) | 1 500 | 1 500 | estimation |
| **Total charges / mère / an** | **25 625** | **27 775** | |
| Produits : jeunes sevrés vendus ou gardés (1,3 ovin × 20 000 ; 2,0 caprin × 15 000) | 26 000 | 30 000 | prix d'un jeune sevré : estimation, à confirmer |
| Produits : réforme (1/5 des mères par an × 35 000 / 25 000) | 7 000 | 5 000 | estimation, à confirmer |
| **Total produits / mère / an** | **33 000** | **35 000** | |
| **Marge cible / mère / an** | **≈ 7 400** | **≈ 7 200** | hors main-d'œuvre familiale |

Note : la main-d'œuvre familiale n'est pas comptée ; la marge réelle dépend surtout de la
mortalité des jeunes (chaque point de mortalité ≈ 260 XAF/mère/an en ovin, 300 en caprin).

### 6.9 Paramètres ajustables par la ferme

| Code | Paramètre | Défaut | Min | Max | Unité | Source |
|------|-----------|--------|-----|-----|-------|--------|
| `espece` | Espèce | `ovin` | — | — | `ovin` / `caprin` | — |
| `date_debut_lutte` | Date de début de lutte (J0) | 2 mois avant la saison des pluies | — | — | date | estimation, à confirmer (mises bas en début de saison sèche, quand l'herbe est encore bonne) |
| `duree_lutte` | Durée de lutte | 35 | 17 | 60 | j | [S12] ; bornes = estimation |
| `ratio_male` | Femelles par mâle | 25 | 15 | 40 | tête | [S12] |
| `age_sevrage` | Âge au sevrage | 90 | 60 | 120 | j | estimation, à confirmer |
| `complement_flushing` | Complément de flushing | 250 | 0 | 500 | g/tête/j | estimation, à confirmer |
| `complement_allaitement` | Complément d'allaitement | 300 | 0 | 600 | g/tête/j | estimation, à confirmer |
| `prix_jeune_sevre` | Prix d'un jeune sevré | 20 000 (ovin) / 15 000 (caprin) | 8 000 | 50 000 | XAF/tête | estimation, à confirmer |
| `prix_reforme` | Prix d'une mère de réforme | 35 000 (ovin) / 25 000 (caprin) | 15 000 | 80 000 | XAF/tête | estimation, à confirmer |
| `seuil_mortalite_jeunes` | Seuil d'alerte mortalité jeunes | 20 | 10 | 35 | % | estimation, à confirmer |
| `debut_saison_pluies` | Début habituel de la saison des pluies | selon région (§ 5.2) | — | — | date (jour-mois) | § 5.2 |
| `mois_campagne_vaccinale` | Mois de la campagne PPR suivie par la ferme | mois précédant `debut_saison_pluies` | 1 | 12 | mois | Q-PR-03 |
| prix § 5.5 | Prix des intrants | voir § 5.5 | | | | |

Paramètres **figés** (non ajustables par la ferme) : âge du vaccin PPR, quarantaine, règle
« délai d'attente = notice », contre-indication albendazole, signalement des maladies ⚠.

---

## 7. Parcours PR-EMB-OV — Embouche ovine (Tabaski)

- **Code proposé** : `pr_embouche_ovine_tabaski`
- **Objet suivi** : lot de béliers (mâles entiers ou castrés).
- **Jour 0** : arrivée des animaux. **Date de fin** = `date_vente_cible` (Tabaski) ; la Tabaski
  avance d'environ 11 jours chaque année (calendrier lunaire) : la ferme saisit la date, le parcours
  calcule J0 = date de vente − `duree_embouche`.
- **Animaux** : béliers de 12 à 18 mois, maigres mais sains, 20-30 kg (Djallonké) ou 30-40 kg
  (moutons peuls), bonne charpente, dents de lait ou 2 dents (estimation, à confirmer ; principe [S14]).

### 7.1 Phases (durée par défaut 90 j)

| Code | Phase | Jours | Commentaire |
|------|-------|-------|-------------|
| `adaptation` | Quarantaine et transition alimentaire | J0 à J14 | santé d'entrée, passage progressif au concentré |
| `croissance` | Engraissement | J15 à J60 | ration complète |
| `finition` | Finition | J61 à J90 | concentré au maximum, préparation à la vente |
| `vente` | Vente | J90 (± 5) | marché de Tabaski |

Si `duree_embouche` ≠ 90 : `adaptation` reste 14 j, `finition` = 30 derniers jours,
`croissance` = le reste (règle proposée, à valider avec l'architecte).

### 7.2 Tâches

Conventions des colonnes : § 6.2. `V` = jour de vente (`date_vente_cible`, = J+`duree_embouche`).

| Code | Tâche | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Mesure à la réalisation | Source |
|------|-------|-------------------------|-------------------------|-----------|-------------------------|--------|
| `pesee_entree` | Peser et identifier chaque animal | J0 | 0/+2 | importante | poids moyen d'entrée (kg), effectif (tête), prix d'achat total (XAF) | [S14] |
| `distribution_ration` | Distribuer le concentré en 2 repas, le fourrage à volonté | chaque jour | 0/+0 | importante | quantité de concentré (kg), quantité de fourrage (kg), refus constatés (oui/non) | [S14] |
| `nettoyage_abreuvoirs` | Eau propre et fraîche | chaque jour | 0/+0 | normale | — | [S12] |
| `observation_lot` | Appétit, rumination, diarrhée, boiterie, toux | chaque jour | 0/+0 | importante | effectif présent, nombre de morts, nombre de malades, signes observés | [S14] |
| `curage_abri` | Curer la litière | tous les 7 j | 0/+2 | normale | — | estimation, à confirmer |
| `pesee_controle` | Peser (ou mesurer au ruban) | tous les 14 j à partir de J+14 | -2/+3 | importante | poids moyen (kg), nombre pesés ; GMQ calculé | [S14] ; fréquence = estimation |
| `tri_mauvais_gmq` | Écarter/vendre les animaux à GMQ < seuil | J+30 | -3/+7 | normale | nombre d'animaux écartés, poids, recette (XAF) | estimation, à confirmer |
| `toilette_vente` | Parage des onglons, lavage, contrôle de l'aspect | V-10 | -5/+5 | normale | — | estimation, à confirmer |
| `verifier_delais_attente_1` | Vérifier qu'aucun traitement prévu ne finira son délai d'attente après V | V-30 | -5/+5 | critique | nombre d'animaux sous délai d'attente à V | [S16] |
| `verifier_delais_attente_2` | Contrôle final des délais d'attente | V-1 | 0/+0 | critique | nombre d'animaux bloqués pour la vente | [S16] |
| `prospection_acheteurs` | Contacter acheteurs, fixer le lieu de vente | V-30 | -15/+10 | normale | — | estimation |
| `vente_lot` | Vendre le lot | V | -5/+3 (après la Tabaski, le prix chute) | importante | nombre vendus, poids moyen (kg), recette totale (XAF), invendus | estimation, à confirmer |

### 7.3 Protocole sanitaire (à valider par un vétérinaire)

Mesure commune à tout acte : nombre d'animaux traités, produit, lot du produit, quantité, fin du
délai d'attente calculée (conventions § 6.2 et § 6.3).

| Code | Acte | Maladie visée | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Voie | Délai viande | Source |
|------|------|---------------|-------------------------|-------------------------|-----------|------|--------------|--------|
| `quarantaine_achat` | Isolement des entrants | toutes | J0, durée 14 j (21 j si origine marché, Q-PR-10) | 0/+0 au début ; fin jamais avant la durée | critique | — | — | estimation, à confirmer |
| `vacc_ppr_entree` | Vaccin PPR (si non vacciné dans l'année, ou statut inconnu) | ⚠ PPR | J+1 | -1/+2 | critique | SC, 1 ml | 0 j (estimation) | [S04, S06] |
| `vacc_pasteurellose_entree` | Vaccin pasteurellose | pasteurellose (stress du transport) | J+1 | -1/+2 | importante | SC | selon notice | estimation, à confirmer (Q-PR-04) |
| `vacc_pasteurellose_rappel` | Rappel pasteurellose (si primovaccination) | pasteurellose | J+28 | -7/+7 | importante | SC | selon notice | estimation, à confirmer |
| `deparasitage_entree` | Déparasitage interne | strongyloses, ténias | J+1 | -1/+2 | importante | orale (albendazole possible chez le mâle) | voir § 5.6 | [S14] |
| `detiquage_entree` | Détiquage et traitement contre la gale | tiques, gales | J+1 | -1/+2 | importante | externe | voir § 5.6 | estimation, à confirmer |
| `detiquage` | Détiquage d'entretien | tiques | tous les 21 j à partir de J+21 (14 j en saison des pluies) | -2/+3 | importante | externe | voir § 5.6 | estimation, à confirmer |
| `deparasitage_mi_parcours` | 2e déparasitage | strongyloses | J+45 | -5/+5, et toujours avant V − délai d'attente | importante | orale | **doit finir avant la vente** | estimation, à confirmer |
| `fin_traitements` | Règle : aucun traitement dont le délai d'attente dépasse V | — | contrôle à chaque saisie de traitement | — | critique (bloquante) | — | — | [S16] |

Biosécurité : comme § 6.3 ; animaux d'embouche jamais mélangés au troupeau de mères ; pas de
retour d'invendus du marché dans le lot sans quarantaine de 14 j.

### 7.4 Alimentation

| Phase | Fourrage | Concentré (par tête et par jour) | Source |
|-------|----------|----------------------------------|--------|
| adaptation | fourrage de qualité à volonté (fanes d'arachide/niébé, foin) | 100 g à J1, + 50 g tous les 2 jours jusqu'à 400 g | [S14] (transition progressive) ; quantités = estimation, à confirmer |
| croissance | fanes à volonté (≈ 1 à 1,5 kg) | 400 à 600 g | [S14] ; quantités = estimation, à confirmer |
| finition | fanes (≈ 1 kg) | 600 à 800 g | [S14] ; quantités = estimation, à confirmer |

- Concentré type (estimation, à confirmer) : 50 % son de maïs/blé, 30 % tourteau de coton,
  15 % maïs grain concassé, 3 % coquille ou CMV, 2 % sel.
- Pierre à lécher à volonté. Eau propre à volonté (4 à 6 l/j, estimation, à confirmer).
- Ne jamais changer brutalement de ration (risque d'acidose et d'entérotoxémie) [S14].

### 7.5 Normes

1,0 à 1,2 m² d'abri par bélier, aire d'exercice ombragée ; 30 cm de mangeoire par tête ;
lots homogènes en taille ; béliers entiers séparés si bagarres (estimation, à confirmer ; § 5.4).

### 7.6 Seuils d'alerte

| Code | Condition | Gravité | Action | Source |
|------|-----------|---------|--------|--------|
| `gmq_faible` | GMQ < 70 g/j entre deux pesées (après J14) | attention | vérifier denture, parasites, ration ; écarter à J30 | estimation, à confirmer |
| `refus_aliment` | refus de concentré > 1 j ou ballonnement | critique | retirer le concentré, appeler le vétérinaire (acidose, météorisation) | estimation, à confirmer |
| `mortalite_lot` | mortalité ≥ 2 % du lot, ou 1 mort brutale | critique | isoler, ne pas ouvrir le cadavre, appeler le vétérinaire ; suspicion ⚠ | estimation, à confirmer |
| `signes_respiratoires` | toux + jetage chez ≥ 10 % du lot | critique | suspicion pasteurellose ou ⚠ PPR : vétérinaire, isolement | estimation, à confirmer |
| `delai_attente_vente` | un traitement en cours dont le délai dépasse `date_vente_cible` | critique | bloquer la vente de cet animal | [S16] |

### 7.7 Objectifs chiffrés (KPI cibles)

| KPI | Code | Cible | Source |
|-----|------|-------|--------|
| GMQ moyen sur l'embouche | `gmq` | 100 à 150 g/j (Djallonké : 80-100 g/j) | [S14] (ovins en Afrique de l'Est avec concentré) ; Djallonké = estimation, à confirmer |
| Gain total sur 90 j | `gain_total` | ≥ 9 kg | calcul 100 g/j × 90 j |
| Mortalité du lot | `mortalite_cumulee` | ≤ 2 % | estimation, à confirmer |
| Indice de consommation (concentré) | `ic_concentre` | ≤ 6 kg de concentré par kg de gain | estimation, à confirmer |
| Part du lot vendue au prix cible | `part_vendue_cible` | ≥ 80 % | estimation, à confirmer |

### 7.8 Budget prévisionnel (par tête, 90 j, ordre de grandeur à vérifier localement)

| Poste | XAF | Calcul / source |
|-------|----:|-----------------|
| Achat du bélier maigre (≈ 25 kg) | 45 000 | estimation, à confirmer |
| Transport et taxes d'achat | 2 000 | estimation, à confirmer |
| Concentré (≈ 50 kg) | 8 750 | 50 kg × 175 XAF/kg (mélange) |
| Fourrage (≈ 110 kg) | 8 250 | 110 kg × 75 XAF/kg |
| Pierre à lécher, sel, CMV | 1 000 | estimation |
| Santé (PPR 300, pasteurellose 600, 2 déparasitages 1 000, 4 détiquages 1 000) | 2 900 | prix § 5.5 |
| Provision mortalité (2 % du prix d'achat) | 900 | 2 % × 45 000 |
| Abri, eau, divers | 1 500 | estimation |
| **Total charges** | **70 300** | |
| Vente à la Tabaski (≈ 35 kg, bélier présentable) | 110 000 | [S15] : 40 000-200 000 (2025), 80 000-500 000 (2026) à Yaoundé ; valeur = estimation, à confirmer |
| **Marge cible par tête** | **≈ 39 700** | hors main-d'œuvre familiale |

Sensibilité : la marge dépend d'abord de l'écart prix d'achat / prix de vente, ensuite du GMQ.
Vendre une semaine après la Tabaski peut diviser le prix (estimation, à confirmer).

### 7.9 Paramètres ajustables par la ferme

| Code | Paramètre | Défaut | Min | Max | Unité | Source |
|------|-----------|--------|-----|-----|-------|--------|
| `date_vente_cible` | Date de vente (Tabaski) | à saisir | — | — | date | — |
| `duree_embouche` | Durée d'embouche | 90 | 60 | 120 | j | [S14] ; bornes = estimation |
| `poids_entree` | Poids à l'achat | 25 | 15 | 45 | kg | estimation |
| `poids_vente_cible` | Poids de vente visé | 35 | 25 | 60 | kg | estimation |
| `prix_achat` | Prix d'achat par tête | 45 000 | 20 000 | 120 000 | XAF/tête | estimation, à confirmer |
| `prix_vente` | Prix de vente par tête | 110 000 | 40 000 | 500 000 | XAF/tête | [S15] |
| `concentre_finition` | Concentré en finition | 700 | 300 | 1 000 | g/tête/j | estimation, à confirmer |
| `seuil_gmq` | Seuil d'alerte GMQ | 70 | 40 | 120 | g/j | estimation, à confirmer |
| `prix_concentre` | Prix du concentré | 175 | 80 | 400 | XAF/kg | estimation, à confirmer |
| `prix_fourrage` | Prix du fourrage | 75 | 0 | 200 | XAF/kg | estimation (0 si produit à la ferme) |

---

## 8. Parcours PR-EMB-CP — Embouche caprine

- **Code proposé** : `pr_embouche_caprine`
- **Objet suivi** : lot de boucs (souvent castrés) ou chèvres de réforme.
- **Jour 0** : arrivée. Ventes visées : fêtes de fin d'année, Tabaski, marchés urbains.
- **Animaux** : boucs de 8 à 15 mois, 15-25 kg (chèvre naine) ou 20-30 kg (chèvre du Sahel),
  sains (estimation, à confirmer).

### 8.1 Phases (durée par défaut 75 j)

| Code | Phase | Jours |
|------|-------|-------|
| `adaptation` | Quarantaine et transition | J0 à J14 |
| `croissance` | Engraissement | J15 à J50 |
| `finition` | Finition | J51 à J75 |
| `vente` | Vente | J75 (± 5) |

Durées : estimation, à confirmer ; même règle d'étirement que § 7.1 (finition = 25 derniers jours).

### 8.2 Tâches

Identiques à § 7.2 (mêmes jours relatifs à J0 et à V, mêmes tolérances, criticités et mesures ;
`tri_mauvais_gmq` à J+25), avec en plus :

| Code | Tâche | Jour prévu / récurrence | Tolérance (avant/après) | Criticité | Mesure à la réalisation | Source |
|------|-------|-------------------------|-------------------------|-----------|-------------------------|--------|
| `fourrage_ligneux` | Offrir des branches fourragères (*Leucaena*, *Gliricidia*, ficus) : la chèvre broute en hauteur | chaque jour | 0/+0 | normale | quantité offerte (kg, estimée) | [S12] |
| `abri_sec` | Vérifier que l'abri reste sec (les chèvres supportent mal l'humidité : pneumonies) | chaque jour en saison des pluies | 0/+0 | importante | abri sec (oui/non) | [S12] |

### 8.3 Protocole sanitaire (à valider par un vétérinaire)

Identique à § 7.3 (mêmes jours, tolérances et criticités), avec :
- ⚠ PPCC : la chèvre est la seule espèce sensible ; toute toux avec mortalité dans un lot de
  chèvres → vétérinaire et signalement (vaccination selon Q-PR-05) [S02] ;
- l'ivermectine et le lévamisole ont chez la chèvre une cinétique différente (souvent dose plus forte
  que chez le mouton) : **dose à fixer par le vétérinaire** (estimation, à confirmer) ;
- castration éventuelle à l'entrée (pince de Burdizzo), avec contrôle antitétanique selon avis
  vétérinaire (estimation, à confirmer).

### 8.4 Alimentation

| Phase | Fourrage | Concentré (par tête et par jour) | Source |
|-------|----------|----------------------------------|--------|
| adaptation | fanes + branches fourragères à volonté | 50 g à J1, montée à 250 g à J14 | [S14] ; quantités = estimation, à confirmer |
| croissance | fanes + ligneux (≈ 0,8-1 kg) | 250 à 350 g | estimation, à confirmer |
| finition | fanes + ligneux | 350 à 450 g | estimation, à confirmer |

Concentré, pierre à lécher et eau : comme § 7.4 (3 à 4 l/j, estimation, à confirmer).

### 8.5 Normes

0,8 à 1,0 m² par bouc sur sol surélevé ou bien drainé ; râtelier surélevé (la chèvre gaspille
le fourrage posé au sol) [S12 ; surfaces = estimation, à confirmer].

### 8.6 Seuils d'alerte

Comme § 7.6 avec `gmq_faible` : GMQ < 40 g/j (estimation, à confirmer), et `signes_respiratoires`
déclenché dès 5 % du lot (sensibilité aux pneumonies et à la ⚠ PPCC ; estimation, à confirmer).

### 8.7 Objectifs chiffrés (KPI cibles)

| KPI | Code | Cible | Source |
|-----|------|-------|--------|
| GMQ | `gmq` | 50 à 80 g/j (chèvre naine) ; 70 à 100 g/j (chèvre du Sahel) | [S14] (ordre de grandeur caprins) ; valeurs = estimation, à confirmer |
| Gain total sur 75 j | `gain_total` | ≥ 4 kg | calcul |
| Mortalité du lot | `mortalite_cumulee` | ≤ 3 % | estimation, à confirmer |
| Indice de consommation (concentré) | `ic_concentre` | ≤ 6 kg/kg | estimation, à confirmer |

### 8.8 Budget prévisionnel (par tête, 75 j, ordre de grandeur à vérifier localement)

| Poste | XAF | Calcul / source |
|-------|----:|-----------------|
| Achat (bouc ≈ 18 kg) | 25 000 | estimation, à confirmer |
| Transport et taxes | 1 000 | estimation |
| Concentré (≈ 23 kg) | 4 025 | 23 kg × 175 XAF/kg |
| Fourrage (≈ 60 kg, en partie ligneux récoltés) | 3 000 | 60 kg × 50 XAF/kg |
| Pierre à lécher, sel | 500 | estimation |
| Santé (PPR 300, pasteurellose 600, 2 déparasitages 1 000, 3 détiquages 750) | 2 650 | prix § 5.5 |
| Provision mortalité (3 %) | 750 | 3 % × 25 000 |
| Abri, divers | 1 000 | estimation |
| **Total charges** | **37 925** | |
| Vente (≈ 23 kg, bouc gras) | 50 000 | estimation, à confirmer |
| **Marge cible par tête** | **≈ 12 000** | hors main-d'œuvre familiale |

### 8.9 Paramètres ajustables par la ferme

| Code | Paramètre | Défaut | Min | Max | Unité | Source |
|------|-----------|--------|-----|-----|-------|--------|
| `date_vente_cible` | Date de vente visée | à saisir | — | — | date | — |
| `duree_embouche` | Durée d'embouche | 75 | 45 | 120 | j | estimation, à confirmer |
| `poids_entree` | Poids à l'achat | 18 | 10 | 35 | kg | estimation |
| `poids_vente_cible` | Poids de vente visé | 23 | 14 | 45 | kg | estimation |
| `prix_achat` | Prix d'achat par tête | 25 000 | 10 000 | 70 000 | XAF/tête | estimation, à confirmer |
| `prix_vente` | Prix de vente par tête | 50 000 | 20 000 | 150 000 | XAF/tête | estimation, à confirmer |
| `concentre_finition` | Concentré en finition | 400 | 150 | 700 | g/tête/j | estimation, à confirmer |
| `seuil_gmq` | Seuil d'alerte GMQ | 40 | 20 | 80 | g/j | estimation, à confirmer |
| `prix_concentre` | Prix du concentré | 175 | 80 | 400 | XAF/kg | estimation, à confirmer |

---

## 9. Historique du document

| Date | Version | Auteur | Changement |
|------|---------|--------|------------|
| 2026-12-10 | 0.1 (brouillon) | agent zootechnicien-rédacteur | Première rédaction : 3 parcours, sources, points à trancher ; tâches avec jour prévu, tolérance, criticité et mesure (complément du PO). **Non validé.** |
