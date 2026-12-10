# Parcours CHIEN — contenu technique

> **STATUT : BROUILLON — À VALIDER PAR UN VÉTÉRINAIRE**
> Statut de parcours (D-17 P-4) : `brouillon`. Aucun protocole de ce document n'est validé. Aucun ne doit être
> publié avant la revue d'un vétérinaire habilité (D-17 P-5).
> Rédaction : 2026-12-10, agent rédacteur zootechnique, branche `feat/P2-parcours-contenu-volaille-canin`.
> Les montants sont des **ordres de grandeur à vérifier localement**, en XAF entiers (ISO 4217, unité mineure 0).

Trois parcours, à convertir en objets de pack dès que le schéma « parcours » existera :

| Code proposé | Parcours | Durée | `production_type` existant |
|---|---|---|---|
| `chien.reproduction_portee` | Élevage canin : chaleurs, saillie, gestation, mise bas, chiots jusqu'à la cession | ≈ 140 j (chaleurs → cession à 8 semaines) | `elevage_canin` (phases vides) |
| `chien.adulte_annuel` | Suivi d'un chien adulte : prophylaxie annuelle, rage obligatoire | 365 j, renouvelé | aucun (individu) |
| `chien.sejour_pension_dressage` | Séjour en pension ou en dressage | 1 à 90 j | `pension`, `dressage` (phases vides) |

Le parcours « chiot » (vaccins de primovaccination de 6 à 26 semaines) est intégré au parcours reproduction
(chiots gardés) et repris dans le suivi adulte pour un chiot acquis (§ 5.3).

---

## 0. Sources

**[EST]** = estimation du rédacteur, à confirmer.

| Réf. | Source | Ce qui en est tiré |
|---|---|---|
| [CM-LOI] | Loi n° 2001/006 du 16 avril 2001 (MRLC), JO Cameroun avril 2001, art. 3, 14, 15, 16. https://old.fsvps.gov.ru/fsvps-docs/ru/importExport/cameroon/files/cameroon_law_2001_6.pdf | « La rage pour toutes les espèces » et « les gales chez toutes les espèces animales » sont des MRLC à déclaration obligatoire. Art. 15 : un animal mordu par un animal enragé ou suspect est mis en observation ≥ 15 j, **sauf s'il est vacciné depuis au moins 15 jours** et que la vaccination est encore valide. Art. 16 : tout chien présentant des signes de rage est mis en observation 15 j sous surveillance vétérinaire ; interdit de l'abattre ou de s'en séparer pendant ce temps ; certificat à la fin. Art. 14 : en cas de rage, divagation interdite 2 mois, chiens muselés et tenus en laisse |
| [WSAVA24] | WSAVA Vaccination Guidelines Group, *2024 Guidelines for the Vaccination of Dogs and Cats* (résumé), https://wsava.org/wp-content/uploads/2024/05/2024-Guidelines-for-the-Vaccination-of-Dogs-and-Cats.pdf | Vaccins essentiels : maladie de Carré (CDV), hépatite (CAV), parvovirose (CPV) ; **rage essentielle là où elle est endémique**, même sans obligation légale ; **leptospirose recommandée pour tous les chiens** là où elle est endémique ; chiots : une dose toutes les 2 à 4 semaines, **dernière dose à 16 semaines ou plus** ; **rappel à 26 semaines ou plus** ; adultes : vaccins essentiels vivants pas plus souvent que nécessaire (immunité de plusieurs années) ; vaccins non essentiels ≈ 1 an ; visite de santé annuelle ; refuges : vaccins essentiels à l'entrée, vaccins respiratoires (toux de chenil) essentiels en collectivité ; sérologie possible dès 20 semaines |
| [WHO-RAB] | OMS, *Expert Consultation on Rabies*, 3e rapport, TRS 1012 (2018) | Objectif de couverture vaccinale ≥ 70 % des chiens d'une zone ; vacciner tous les chiens y compris les chiots de moins de 3 mois lors des campagnes — **cité de mémoire, à revérifier** |
| [WOAH-RAB] | OMSA, *Code terrestre*, chap. 8.14 (rage) | Délai de 21 j après primovaccination avant mouvement international — **cité de mémoire, à revérifier** |
| [ESCCAP] | ESCCAP, *Guideline 01 – Vermifugation des chiens et des chats* (6e éd.) | Chiots : vermifuger dès 2 semaines puis toutes les 2 semaines jusqu'à 2 semaines après le sevrage, puis tous les mois jusqu'à 6 mois ; chienne gestante : fenbendazole quotidien du 40e jour de gestation au 2e jour après la mise bas ; adulte de risque inconnu : au moins 4 fois par an — **valeurs connues du rédacteur, à revérifier sur esccap.org** |
| [MSD-VM] | *MSD/Merck Veterinary Manual*, chapitres reproduction de la chienne, mise bas, soins néonatals | Cycle (pro-œstrus ≈ 9 j, œstrus ≈ 9 j), gestation ≈ 63 j après l'ovulation (≈ 65 j après le pic de LH), chute de la température rectale avant la mise bas, critères de dystocie, température de la caisse de mise bas, éclampsie — **valeurs connues du rédacteur, à revérifier** |
| [NRC06] | National Research Council, *Nutrient Requirements of Dogs and Cats*, 2006 ; FEDIAF, *Nutritional Guidelines* | Besoins de gestation (hausse au dernier tiers) et de lactation (jusqu'à 2-4 fois l'entretien au pic, semaines 3-4) — **à revérifier** |
| [BORGE11] | Borge K.S. et al., « Litter size at birth in purebred dogs », *Theriogenology* 2011 (224 races, Norvège) | Taille moyenne de portée ≈ 5,4 chiots, plus faible chez les petites races, plus forte chez les grandes — **cité de mémoire, à revérifier** |
| pack | `global.core.json` 1.4.0, `filiere.canin.json` 1.2.0, `pays.CM.json` (`vaccination_protocol.chien_cm`) | Gestation 63 j ; protocole CHPPiL S8, S12, rage J90 (certificat), rappel rage 365 j ; statut rage ; garde d'admission en pension |

---

## 1. Points à faire trancher par l'expert

1. **Protocole chiot** : le pack (`chien_cm`, étapes verrouillées) fait CHPPiL à 8 et 12 semaines et la rage à
   90 j. [WSAVA24] demande une dernière dose ≥ 16 semaines et un rappel ≥ 26 semaines. Proposition : ajouter
   `chppil_s16` (J112) et `chppil_s26` (J182). Le pack permet l'ajout (`steps: ajout_seulement`) ; il interdit de
   déplacer les étapes existantes.
2. **Rappels adultes CHPPiL** : [WSAVA24] : vaccins essentiels vivants tous les 3 ans au plus souvent,
   leptospirose tous les ans. Pratique courante au Cameroun : vaccin combiné annuel. Annuel pour tout, ou séparer
   CHP (3 ans) et L (1 an) selon les vaccins disponibles ?
3. **Rage chez le chiot** : 1re dose à 3 mois (pack, notices usuelles) ; [WHO-RAB] admet une vaccination plus
   précoce en campagne. Faut-il un rappel 2 à 4 semaines plus tard ou à 1 an dans les zones à forte circulation ?
   Faut-il dire qu'un chiot cédé à 8 semaines **n'est pas encore vacciné contre la rage** et créer le rappel chez
   l'acquéreur ?
4. **Âge minimal de cession** : aucun texte camerounais trouvé. Proposition : 8 semaines (56 j), référence
   européenne courante (en France, Code rural art. L214-8). À confirmer.
5. **Rythme de reproduction de la lice** : âge minimal (2e chaleurs et ≥ 18 mois proposés [EST]), âge maximal
   (8 ans [EST]), nombre de portées. Pas de norme camerounaise trouvée.
6. **Gale** : [CM-LOI] classe « les gales chez toutes les espèces » parmi les MRLC à déclaration obligatoire. La gale
   sarcoptique du chien entre-t-elle dans le signalement de l'application ?
7. **Maladies vectorielles** (ehrlichiose, babésiose, dirofilariose) : fréquence réelle au Cameroun et prévention à
   recommander (antiparasitaire externe mensuel proposé, prévention de la dirofilariose à confirmer).
8. **Brucellose canine (Brucella canis)** : dépistage avant la mise à la reproduction à recommander ? Test disponible ?
9. **Admission en pension** : délai minimal après la primovaccination rage (15 j selon [CM-LOI] art. 15 ou 21 j selon
   [WOAH-RAB]) ; vaccin toux de chenil exigé ou conseillé ?
10. **Tolérances** des tâches : estimations à fixer, en priorité celles des vaccins.

## 2. Écarts avec les packs actuels

| # | Objet du pack | Constat | Proposition |
|---|---|---|---|
| E1 | `vaccination_protocol.chien_cm` (pays.CM) : CHPPiL S8 et S12 seulement | Pas de dose ≥ 16 semaines ni de rappel ≥ 26 semaines [WSAVA24] ; pas de rappel CHPPiL adulte, pas de rappel leptospirose annuel | Ajouter `chppil_s16`, `chppil_s26`, récurrence CHPPiL/L (point 2) |
| E2 | `chien_cm` : `reference: birth_date` | Un chien sans date de naissance connue (chien adulte acquis, pension) n'a pas de plan | Prévoir une référence « date du dernier vaccin connu » (question architecte) |
| E3 | `disease.chppil` : `zoonosis: false` | La leptospirose (le « L ») est une zoonose | Séparer `leptospirose` (zoonose) ou corriger le drapeau |
| E4 | Maladies absentes de `global.core` | Leptospirose, toux de chenil (Bordetella, parainfluenza), ehrlichiose, babésiose, dirofilariose, gale sarcoptique (MRLC [CM-LOI]), brucellose canine | Ajouter |
| E5 | `production_type.elevage_canin`, `pension`, `dressage` : `phases: []` | Parcours non représentables | Phases des § 4.1 et § 6.1 |
| E6 | `species_profile.chien.gestation_days: 63` | Juste depuis l'ovulation ; depuis la saillie, la durée observée varie de 56 à 72 j [MSD-VM] | Garder 63 j comme défaut, avec fenêtre d'alerte (§ 4.6) |
| E7 | `workflow.boarding_admission` : garde `rabies_status == 'a_jour'` | Ne vérifie ni le délai après la primovaccination (15 j [CM-LOI] art. 15), ni CHPPiL, ni le vermifuge | Ajouter ces conditions (§ 6.3), après décision (point 9) |
| E8 | `form.daily_log_chien` : appétit, poids, notes | Manquent : selles, toux, température, chaleurs observées ; rien pour les chiots | Champs proposés dans les tâches (§ 4.4, § 6.4) |
| E9 | `stock_item` chien : `croquettes_chien`, `vaccin_rage`, `vermifuge` | Manquent : vaccin CHPPiL, vaccin toux de chenil, antiparasitaire externe, aliment chiot, lait maternisé | Ajouter |
| E10 | `kpi` chien : seulement `statut_rage` | Pas d'indicateur de reproduction ni de couverture vaccinale | KPI du § 4.7 et § 5.6 |
| E11 | `filiere.canin.form.dog` : `role` ne distingue pas lice et étalon | Utile pour la reproduction | Déduire de `sex` + `role: reproducteur` (pas d'écart bloquant) |

---

## 3. Maladie à déclaration obligatoire — À SIGNALER CLAIREMENT DANS L'APPLICATION

> **RAGE** : maladie à déclaration obligatoire pour toutes les espèces au Cameroun ([CM-LOI] art. 3), zoonose
> mortelle. Vaccination antirabique obligatoire dans le pack (`mandatory: true`, rappel tous les 365 j, certificat).
> **GALES** : aussi MRLC selon [CM-LOI] art. 3 (point 6).

Conduite à proposer (texte court) [d'après CM-LOI art. 15-16, à valider] :
- **Chien qui a mordu une personne ou un animal** : ne pas le tuer, ne pas le donner ni le vendre ; le garder
  attaché ou enfermé ; le faire voir par le vétérinaire ; **observation de 15 jours** sous surveillance vétérinaire,
  certificat à la fin. La personne mordue : laver la plaie à l'eau et au savon 15 minutes et aller **tout de suite**
  au centre de santé.
- **Chien qui montre des signes** (changement de comportement, agressivité ou prostration, salive abondante,
  difficulté à avaler, paralysie) : l'isoler sans le toucher, appeler le vétérinaire ou le service vétérinaire ;
  l'application propose le signalement.
- **Chien mordu par un animal suspect** : s'il est vacciné depuis plus de 15 jours et à jour, il reste attaché sous
  contrôle vétérinaire ; sinon observation ≥ 15 jours ([CM-LOI] art. 15).

---

## 4. Parcours `chien.reproduction_portee` — Élevage canin

Sujet : une lice (et sa portée). Le parcours a **trois repères** qui se fixent au fil des événements (question pour
l'architecte, voir § 7) : **C0** = 1er jour des chaleurs observé (pertes de sang), **S0** = 1re saillie,
**M0** = jour de la mise bas.

### 4.1 Phases

| Phase (code proposé) | Bornes | Durée typique | Événement de sortie | Source |
|---|---|---|---|---|
| `pre_reproduction` | C0 − 60 j → C0 | 60 j | Chaleurs observées | [EST] |
| `chaleurs_saillie` | C0 → C0 + 21 j | Pro-œstrus ≈ 9 j (3 à 17), œstrus ≈ 9 j | Saillie enregistrée (S0), ou fin des chaleurs sans saillie | [MSD-VM] |
| `gestation` | S0 → S0 + 63 j (fenêtre 56-72 j) | 63 j | Mise bas (M0) | pack `gestation_days: 63` ; [MSD-VM] |
| `mise_bas` | M0 → M0 + 1 j | 1 j | Dernier chiot né, placenta expulsé | [MSD-VM] |
| `lactation_neonatal` | M0 + 1 → M0 + 21 j | 20 j | Chiots qui marchent, yeux ouverts | [MSD-VM] |
| `sevrage` | M0 + 21 → M0 + 56 j | 35 j | Chiots mangeant seuls | [EST] ; [ESCCAP] (rythme de vermifugation) |
| `cession` | M0 + 56 j → M0 + 84 j | jusqu'à 28 j | Chaque chiot cédé (ou gardé → parcours adulte) | point 4 |
| `repos_lice` | Fin du sevrage → chaleurs suivantes | 4-10 mois (intervalle entre chaleurs 5-12 mois) | Prochaines chaleurs | [MSD-VM] ; [EST] |

### 4.2 Normes

| Élément | Valeur | Source |
|---|---|---|
| Âge minimal de la lice à la 1re saillie | 2e chaleurs et ≥ 18 mois (≥ 24 mois en grande race) | [EST], point 5 |
| Âge maximal de mise à la reproduction | 8 ans | [EST], point 5 |
| Moment de la saillie | Entre C0 + 10 et C0 + 14 en moyenne, mieux après dosage de progestérone ; 2 saillies à 48 h d'intervalle | [MSD-VM] ; [EST] |
| Caisse de mise bas | Prête à S0 + 55 ; assez grande pour que la chienne s'allonge, rebord anti-écrasement | [EST] |
| Température de la caisse | 29,5-32 °C la 1re semaine, ≈ 26-27 °C la 2e, ≈ 24 °C à 4 semaines (chauffage d'appoint surtout en altitude et la nuit) | [MSD-VM] |
| Socialisation des chiots | 3 à 12 semaines : manipulations, bruits, personnes | [EST] |
| Espace des chiots en sevrage | Zone propre, sèche, lavable, à l'abri des chiens extérieurs (parvovirose) | [EST] |

### 4.3 Protocole sanitaire (proposé, NON VALIDÉ)

**Lice**

| Code étape | Jour | Maladie / acte | Produit | Voie | Remarque | Source |
|---|---|---|---|---|---|---|
| `bilan_pre_saillie` | C0 − 30 (ou dès les chaleurs) | Bilan : vaccins à jour, état corporel, brucellose canine (point 8) | — | Examen | Pas de vaccin vivant pendant la gestation | [EST] |
| `rappel_vaccins_lice` | Avant C0 si le rappel tombe pendant la gestation | CHPPiL, rage | Vaccins | Injection | Avancer le rappel plutôt que vacciner en gestation | [EST] ; [WSAVA24] (pas de vaccin inutile) |
| `vermifuge_lice_pre` | C0 − 14 | Vers ronds et plats | Vermifuge | Orale | | [EST] |
| `vermifuge_gestation` | S0 + 40 → M0 + 2 (chaque jour) | Toxocara (transmission aux chiots) | Fenbendazole | Orale | Protocole ESCCAP | [ESCCAP] |
| `antiparasitaire_ext_lice` | Tous les 30 j | Tiques, puces (ehrlichiose, babésiose) | Produit compatible gestation-lactation | Spot-on / collier / oral | Vérifier la notice pour la gestation | [EST], point 7 |
| `vermifuge_lice_lactation` | M0 + 14, + 28, + 42 | Vers ronds | Vermifuge | Orale | En même temps que les chiots | [ESCCAP] |

**Chiots** (référence = date de naissance M0)

| Code étape | Jour | Maladie | Produit | Voie | Remarque | Source |
|---|---|---|---|---|---|---|
| `vermifuge_chiot_s2` | M0 + 14 | Vers ronds | Vermifuge chiot | Orale | Puis toutes les 2 semaines | [ESCCAP] |
| `vermifuge_chiot_s4` | M0 + 28 | Vers ronds | | Orale | | [ESCCAP] |
| `vermifuge_chiot_s6` | M0 + 42 | Vers ronds | | Orale | | [ESCCAP] |
| `vermifuge_chiot_s8` | M0 + 56 | Vers ronds | | Orale | Puis tous les mois jusqu'à 6 mois (chez l'acquéreur) | [ESCCAP] |
| `chppi_s6` (option) | M0 + 42 | Carré, hépatite, parvovirose, parainfluenza | Vaccin chiot | Injection SC | Si forte pression parvovirose ; [WSAVA24] : début à 6-8 semaines | [WSAVA24] ; [EST] |
| `chppil_s8` | M0 + 56 | CHPPiL | Vaccin | Injection SC | **Étape pack** (verrouillée) | pack ; [WSAVA24] |
| `chppil_s12` | M0 + 84 | CHPPiL | Vaccin | Injection SC | **Étape pack** | pack |
| `rage_m3` | M0 + 90 | **Rage** | Vaccin inactivé | Injection | **Étape pack, certificat** | pack |
| `chppil_s16` | M0 + 112 | CHPPiL | Vaccin | Injection SC | **À ajouter** (E1) | [WSAVA24] |
| `chppil_s26` | M0 + 182 | CHPPiL | Vaccin | Injection SC | **À ajouter** (E1) | [WSAVA24] |
| `rage_rappel` | `rage_m3` + 365 puis tous les 365 j | **Rage** | Vaccin | Injection | Récurrence pack, certificat | pack |

Les étapes après la cession passent dans le dossier du chien chez l'acquéreur (parcours adulte, § 5.3).

### 4.4 Tâches

| Code tâche | Libellé | Jour / récurrence | Tolérance | Criticité | Mesure à la réalisation | Source |
|---|---|---|---|---|---|---|
| `bilan_pre_saillie` | Visite vétérinaire avant la reproduction | C0 − 30 | −30/+10 | importante | Poids (kg), note d'état corporel (1-9), statut vaccinal, résultat brucellose | [EST] |
| `observation_chaleurs` | Noter le début des chaleurs | Dès les pertes de sang (C0) | +2 | importante | Date C0, aspect des pertes | [MSD-VM] |
| `dosage_progesterone` | Dosage de progestérone (si disponible) | C0 + 5 puis tous les 2-3 j | ± 1 | normale | Progestérone (ng/ml) | [MSD-VM] ; [EST] |
| `saillie_1` | 1re saillie | C0 + 10 à C0 + 14 (ou selon dosage) | −3/+3 | importante | Date (fixe S0), étalon, saillie naturelle ou insémination | [MSD-VM] |
| `saillie_2` | 2e saillie | S0 + 2 | ± 1 | normale | Date | [EST] |
| `echographie` | Échographie de gestation | S0 + 28 | −3/+7 | importante | Gestante oui/non, nombre estimé | [MSD-VM] ; [EST] |
| `augmentation_ration` | Augmenter la ration (aliment chiot / gestation) | S0 + 35 | −5/+5 | importante | Ration (g/j), poids de la lice (kg) | [NRC06] |
| `pesee_lice` | Peser la lice | Tous les 14 j pendant la gestation et la lactation | ± 3 | normale | Poids (kg), état corporel | [EST] |
| `vermifuge_gestation` | Fenbendazole quotidien | S0 + 40 → M0 + 2 | début ± 2 | importante | Produit, dose, jours faits | [ESCCAP] |
| `radiographie` (option) | Compter les chiots | S0 + 55 | −3/+5 | normale | Nombre de fœtus | [MSD-VM] |
| `preparer_caisse` | Installer la caisse de mise bas | S0 + 55 | −5/+2 | importante | Fait ; chauffage prêt | [EST] |
| `temperature_rectale` | Prendre la température 2 fois par jour | S0 + 58 → M0 | 0 | importante | Température (°C) ; chute ≈ 1 °C sous 37,5 °C annonce la mise bas sous 24 h | [MSD-VM] |
| `surveillance_mise_bas` | Surveiller la mise bas | M0 | 0 | **critique** | Heure de chaque naissance, chiots vivants / morts-nés, placentas comptés | [MSD-VM] |
| `pesee_naissance` | Peser chaque chiot, vérifier la tétée | M0 (dans les 12 h) | + 12 h | **critique** | Poids (g) par chiot, sexe, robe, tétée vue (oui/non) | [MSD-VM] ; [EST] |
| `pesee_chiots_quotidienne` | Peser chaque chiot | Chaque jour M0 + 1 → M0 + 14 | 0 | **critique** | Poids (g) par chiot | [MSD-VM] |
| `pesee_chiots_hebdo` | Peser chaque chiot | Tous les 7 j M0 + 21 → cession | ± 1 | importante | Poids (g) | [EST] |
| `controle_lice_post_partum` | Contrôle de la mère (mamelles, pertes, température, appétit) | Chaque jour M0 → M0 + 28 | 0 | importante | Température (°C), mamelles (normales / chaudes / dures), appétit | [MSD-VM] (mammite, éclampsie) |
| `temperature_caisse` | Lire la température de la caisse | Chaque jour M0 → M0 + 28 | 0 | importante | Température (°C) | [MSD-VM] |
| `vermifuge_chiots` | Vermifuger chiots et mère | M0 + 14, 28, 42, 56 | −2/+3 | importante | Produit, dose par chiot (selon poids) | [ESCCAP] |
| `debut_bouillie` | Commencer l'aliment solide (bouillie d'aliment chiot) | M0 + 21 | −3/+7 | importante | Quantité, chiots qui mangent | [EST] |
| `socialisation` | Manipulation et habituation | Chaque jour M0 + 21 → cession | +1 | normale | Fait / non fait | [EST] |
| `vaccin_chiots_*` | Étapes du § 4.3 avant cession (`chppi_s6`, `chppil_s8`) | M0 + 42, M0 + 56 | −3/+3 | **critique** | Vaccin, lot, péremption, chiot, poids, vétérinaire | pack ; tolérance [EST] |
| `identification` | Puce électronique (15 chiffres) | M0 + 49 → M0 + 56 | −7/+7 | importante | Numéro de puce par chiot (format du pack) | pack `chip_number` |
| `visite_pre_cession` | Examen vétérinaire et carnet | M0 + 56 | −3/+7 | importante | Poids, état, défauts, certificat | [EST] |
| `cession` | Remettre le chiot | ≥ M0 + 56 | −0/+28 | importante | Acquéreur, date, prix (XAF), documents remis ; dates des prochains vaccins transmises | point 4 |
| `bilan_portee` | Clôturer la portée | Dernière cession + 7 | +14 | normale | Nés totaux, nés vivants, sevrés, cédés, marge (calculés) | D-17 P-8 |

### 4.5 Alimentation et eau

| Période | Aliment | Quantité | Source |
|---|---|---|---|
| Lice, entretien et début de gestation (S0 → S0 + 35) | Aliment adulte de qualité | Ration d'entretien (selon poids et notice) | [NRC06] |
| Dernier tiers de gestation (S0 + 35 → M0) | Aliment chiot ou gestation-lactation | + 25 à 50 % par rapport à l'entretien, en plusieurs repas | [NRC06] ; fourchette [EST] |
| Lactation (M0 → M0 + 35) | Aliment chiot, à volonté au pic | Jusqu'à 2 à 4 fois l'entretien en semaines 3-4 | [NRC06] |
| Chiots M0 → M0 + 21 | Lait maternel ; colostrum dans les premières heures | Lait maternisé si la mère ne suffit pas | [MSD-VM] |
| Chiots M0 + 21 → M0 + 56 | Bouillie puis croquettes chiot | 3 à 4 repas par jour | [EST] |
| Eau | Propre, à volonté, toujours | Environ 50-60 ml/kg/j à l'entretien ; beaucoup plus en lactation et par forte chaleur | [EST] |

### 4.6 Seuils d'alerte

| Indicateur | Seuil | Criticité | Action proposée | Source |
|---|---|---|---|---|
| Gestation dépasse S0 + 70 j sans mise bas | 70 j | critique | Vétérinaire | [MSD-VM] |
| Contractions fortes sans naissance | > 30 min | critique | Vétérinaire (dystocie) | [MSD-VM] |
| Intervalle entre deux chiots | > 2 h | critique | Vétérinaire | [MSD-VM] |
| Pertes vertes ou noires sans chiot | > 2-4 h | critique | Vétérinaire | [MSD-VM] |
| Perte de poids d'un chiot | > 10 % du poids de naissance à 24-48 h | critique | Vérifier la tétée, réchauffer, vétérinaire | [MSD-VM] ; [EST] |
| Poids du chiot à J7-J10 | < 2 × poids de naissance | importante | Compléter avec du lait maternisé, vétérinaire | [MSD-VM] |
| Lice : tremblements, halètement, raideur, M0 + 7 → M0 + 28 | observé | critique | Urgence (éclampsie, manque de calcium) | [MSD-VM] |
| Lice : mamelle chaude, dure, douloureuse | observé | importante | Vétérinaire (mammite) | [MSD-VM] |
| Lice : température > 39,5 °C après la mise bas | > 39,5 °C | importante | Vétérinaire (métrite) | [EST] |
| Chiot : vomissements, diarrhée avec sang, abattement | observé | critique | Isoler, vétérinaire (parvovirose) | [EST] |
| Mortalité des chiots nés vivants avant sevrage | > 15 % de la portée | importante | Revue avec le vétérinaire | [EST] |

### 4.7 Objectifs chiffrés

| KPI | Objectif | Source |
|---|---|---|
| Lices saillies devenues gestantes | ≥ 80 % | [EST] |
| Taille de portée (nés totaux) | Référence de race ; moyenne toutes races ≈ 5,4 | [BORGE11] |
| Morts-nés | ≤ 10 % des nés totaux | [EST] |
| Chiots sevrés / nés vivants | ≥ 85 % | [EST] |
| Chiots cédés avec ≥ 1 vaccin CHPPiL, vermifugés, identifiés | 100 % | pack ; [ESCCAP] |
| Reproducteurs à jour rage et CHPPiL | 100 % | pack `mandatory: true` |
| Portées par lice | ≤ 1 par an [EST], point 5 | [EST] |

### 4.8 Budget prévisionnel — une portée, lice de race moyenne (ordre de grandeur à vérifier localement)

Hypothèses : 6 nés, 5 chiots cédés à 8 semaines ; saillie par un étalon extérieur.

| Poste | Calcul | Montant (XAF) | Source |
|---|---|---|---|
| Saillie (étalon extérieur) | forfait | 100 000 | [EST] |
| Suivi vétérinaire (bilan, échographie) | | 25 000 | [EST] |
| Alimentation de la lice (≈ 5 mois) | 90 kg × 1 800 | 162 000 | [EST] |
| Alimentation des chiots (sevrage) | 30 kg × 2 500 | 75 000 | [EST] |
| Vaccins chiots (1 à 2 doses avant cession) | 5 × 15 000 | 75 000 | [EST] |
| Vermifuges chiots et mère | | 15 000 | [EST] |
| Antiparasitaires externes | | 10 000 | [EST] |
| Identification (puces) | 5 × 10 000 | 50 000 | [EST] |
| Matériel de mise bas, chauffage | | 20 000 | [EST] |
| Divers, énergie | | 20 000 | [EST] |
| **Total charges** | | **552 000** | |
| Cession des chiots | 5 × 150 000 | 750 000 | [EST] (très variable selon la race et le pedigree) |
| **Marge** | | **198 000** (≈ 36 % des charges) | |

Marge cible proposée : ≥ 25 % des charges [EST]. Le prix de cession varie très fortement : c'est le paramètre
le plus sensible.

### 4.9 Paramètres ajustables par la ferme

| Code | Libellé | Défaut | Min | Max | Unité |
|---|---|---|---|---|---|
| `jour_saillie_apres_c0` | Jour prévu de la 1re saillie | 12 | 8 | 18 | j après C0 |
| `duree_gestation_j` | Durée de gestation attendue | 63 | 58 | 68 | j après S0 |
| `age_cession_j` | Âge de cession | 56 | 56 | 120 | j (minimum à confirmer, point 4) |
| `nb_chiots_attendus` | Taille de portée attendue | 6 | 1 | 15 | chiots |
| `prix_cession` | Prix de cession par chiot | 150 000 | 10 000 | 2 000 000 | XAF |
| `prix_saillie` | Prix de la saillie | 100 000 | 0 | 1 000 000 | XAF |
| `prix_croquettes` | Prix des croquettes | 1 800 | 500 | 6 000 | XAF/kg |
| `vaccin_chiot_s6` | Faire la dose de 6 semaines | non | — | — | oui/non |
| `dosage_progesterone` | Faire les dosages | non | — | — | oui/non |

Figés : étapes `chppil_s8`, `chppil_s12`, `rage_m3` et rappel rage annuel (pack verrouillé), vermifugation de la
chienne gestante, seuils d'urgence de mise bas.

---

## 5. Parcours `chien.adulte_annuel` — Suivi d'un chien adulte

Sujet : un chien de plus de 12 mois (compagnie, garde, reproducteur). Cycle de 365 j renouvelé. **A0** = date du
dernier vaccin antirabique (ou date d'entrée dans l'application si inconnue : la rage est alors due tout de suite).

### 5.1 Phases

| Phase | Bornes | Contenu |
|---|---|---|
| `annee_suivi` | A0 → A0 + 365 | Prophylaxie, pesées, soins |
| `bilan_annuel` | A0 + 335 → A0 + 365 | Visite annuelle, rappels, nouveau cycle |

### 5.2 Protocole sanitaire (proposé, NON VALIDÉ)

| Code étape | Jour | Maladie | Produit | Voie | Remarque | Source |
|---|---|---|---|---|---|---|
| `rage_annuel` | A0 + 365 | **Rage (obligatoire)** | Vaccin inactivé | Injection | **Certificat** ; récurrence pack | pack ; [CM-LOI] |
| `chppil_annuel` | A0 + 365 (ou date propre) | CHPPiL | Vaccin | Injection SC | Leptospirose annuelle ; CHP tous les 1 à 3 ans selon le vaccin (point 2) | [WSAVA24] |
| `toux_chenil` (option) | Annuel, ou avant pension | Bordetella, parainfluenza | Vaccin | Intranasal / injection | Conseillé si collectivité | [WSAVA24] |
| `vermifuge_trimestriel` | Tous les 90 j | Vers ronds et plats | Vermifuge | Orale | ≥ 4 fois par an si risque inconnu | [ESCCAP] |
| `antiparasitaire_ext` | Tous les 30 j (selon produit) | Tiques, puces (ehrlichiose, babésiose) | Spot-on, collier, oral | | Durée d'action selon notice | [EST], point 7 |

### 5.3 Chien acquis jeune (moins de 12 mois)

Reprendre les étapes chiot non faites du § 4.3 (`chppil_s12`, `rage_m3`, `chppil_s16`, `chppil_s26`) en se calant
sur la date de naissance, puis basculer sur ce parcours à 12 mois. Si la date de naissance est inconnue : estimation
par le vétérinaire (E2).

### 5.4 Tâches

| Code tâche | Libellé | Jour / récurrence | Tolérance | Criticité | Mesure à la réalisation | Source |
|---|---|---|---|---|---|---|
| `vaccin_rage` | Vaccin antirabique + certificat | A0 + 365 | −30/+0 (**aucun retard toléré** : au-delà, le chien n'est plus couvert) | **critique** | Vaccin, lot, péremption, vétérinaire, n° de certificat | pack `recurring` 365 j ; tolérance [EST] |
| `vaccin_chppil` | Vaccin CHPPiL | A0 + 365 | −30/+14 | **critique** | Vaccin, lot, valences | [WSAVA24] ; tolérance [EST] |
| `vermifuge` | Vermifuger | Tous les 90 j | −7/+14 | importante | Produit, dose, poids (kg) | [ESCCAP] ; tolérance [EST] |
| `antiparasitaire_externe` | Traitement contre tiques et puces | Tous les 30 j | −3/+7 | importante | Produit ; tiques vues (oui/non) | [EST] |
| `pesee_mensuelle` | Peser le chien | Tous les 30 j | ± 7 | normale | Poids (kg), note d'état corporel (1-9) | [EST] |
| `controle_tiques` | Inspecter la peau et les oreilles | Tous les 7 j | ± 2 | normale | Tiques (nombre), lésions | [EST] |
| `visite_annuelle` | Visite de santé annuelle | A0 + 350 | −30/+30 | importante | Examen, dents, poids, remarques | [WSAVA24] (visite annuelle) |
| `releve_quotidien` (option) | Appétit, poids, notes | Chaque jour | — | normale | `daily_log_chien` | pack |

### 5.5 Alimentation et eau

| Élément | Valeur | Source |
|---|---|---|
| Ration | Selon poids idéal et notice de l'aliment ; ration ménagère équilibrée possible (riz, viande ou poisson, légumes) | [NRC06] ; [EST] |
| État corporel visé | 4 à 5 sur 9 | [EST] (échelle WSAVA) |
| Eau | Propre, à volonté, à l'ombre | [EST] |

### 5.6 Seuils d'alerte

| Indicateur | Seuil | Criticité | Action | Source |
|---|---|---|---|---|
| Rage non à jour | J > A0 + 365 | **critique** | Rappel immédiat ; chien exclu de pension et d'exposition | pack `statut_rage` |
| CHPPiL en retard | > 14 j | importante | Rappel | [EST] |
| Perte de poids | > 10 % en 30 j | importante | Vétérinaire | [EST] |
| Appétit nul | > 48 h | importante | Vétérinaire | [EST] |
| Fièvre, saignement du nez, abattement, muqueuses pâles | observé | critique | Vétérinaire (ehrlichiose, babésiose) | [EST] |
| Signes de rage | observé | **critique** | Procédure § 3 | [CM-LOI] |

### 5.7 Objectifs chiffrés

| KPI | Objectif | Source |
|---|---|---|
| Chiens à jour rage (à l'échelle d'une ferme ou d'une Structure) | 100 % ; seuil collectif minimum ≥ 70 % | pack ; [WHO-RAB] |
| Chiens à jour CHPPiL | 100 % | [WSAVA24] |
| Vermifugations faites dans les délais | ≥ 4 par an | [ESCCAP] |

### 5.8 Budget prévisionnel — un chien adulte de 25 kg, un an (ordre de grandeur à vérifier localement)

| Poste | Calcul | Montant (XAF) | Source |
|---|---|---|---|
| Vaccin antirabique + certificat | | 7 500 | [EST] |
| Vaccin CHPPiL | | 15 000 | [EST] |
| Vermifuges | 4 × 1 500 | 6 000 | [EST] |
| Antiparasitaires externes | 12 × 1 500 | 18 000 | [EST] |
| Visite annuelle | | 10 000 | [EST] |
| Croquettes | 0,35 kg × 365 = 128 kg × 1 800 | 230 400 | [EST] (moins cher en ration ménagère) |
| **Total charges** | | **286 900** | |
| Produits | — | 0 (chien de compagnie ou de garde) | |

Pas de marge : ce parcours mesure le coût et le respect de la prophylaxie.

### 5.9 Paramètres ajustables par la ferme

| Code | Libellé | Défaut | Min | Max | Unité |
|---|---|---|---|---|---|
| `intervalle_vermifuge_j` | Intervalle de vermifugation | 90 | 30 | 180 | j |
| `intervalle_antiparasitaire_j` | Intervalle antiparasitaire externe | 30 | 7 | 90 | j (selon produit) |
| `intervalle_chp_j` | Intervalle CHP (hors leptospirose) | 365 | 365 | 1 095 | j (point 2) |
| `vaccin_toux_chenil` | Vacciner contre la toux de chenil | non | — | — | oui/non |
| `poids_ideal_kg` | Poids idéal | — | 0,3 | 120 | kg (bornes du formulaire) |
| `prix_croquettes` | Prix des croquettes | 1 800 | 500 | 6 000 | XAF/kg |

Figé : rappel antirabique tous les 365 j (pack verrouillé).

---

## 6. Parcours `chien.sejour_pension_dressage` — Séjour en pension ou en dressage

Sujet : un chien confié (pension) ou en formation (dressage). **E0** = jour d'entrée, **F** = jour de sortie prévu.
Le séjour s'appuie sur `workflow.boarding_admission` (`demande` → `admis` / `differe` → `sorti`).

### 6.1 Phases

| Phase | Bornes | Contenu |
|---|---|---|
| `pre_admission` | E0 − 14 → E0 | Vérification des documents, réservation |
| `admission` | E0 | Contrôle sanitaire, installation |
| `sejour` | E0 + 1 → F − 1 | Soins quotidiens ; séances de dressage |
| `sortie` | F | Remise du chien, compte rendu |
| `desinfection_box` | F → F + 1 | Nettoyage, désinfection, repos du box |

### 6.2 Normes

| Élément | Valeur | Source |
|---|---|---|
| Box individuel, chien moyen | ≥ 4 m² couverts + courette, sol lavable, ombre, ventilation | [EST] |
| Exercice | ≥ 2 sorties par jour | [EST] |
| Dressage | 2 séances courtes (15-20 min) par jour | [EST] |
| Isolement | Au moins un box d'isolement séparé pour un chien malade | [EST] |
| Repos du box après désinfection | ≥ 24 h | [EST] |

### 6.3 Conditions d'admission (proposées, NON VALIDÉES)

| Condition | Valeur proposée | Bloquant ? | Source |
|---|---|---|---|
| Rage à jour | Oui | **Oui** (garde actuelle du pack) | pack |
| Délai depuis la primovaccination rage | ≥ 15 j (point 9 : 15 ou 21 j) | Oui | [CM-LOI] art. 15 ; [WOAH-RAB] |
| CHPPiL à jour | Oui | Oui (proposé) | [WSAVA24] (vaccins essentiels à l'entrée en collectivité) |
| Toux de chenil | Vaccin ≥ 7 j avant l'entrée | Non, conseillé | [WSAVA24] ; délai [EST] |
| Vermifuge | < 90 j | Non, conseillé | [ESCCAP] |
| Antiparasitaire externe | < 30 j | Oui (proposé) | [EST] |
| Chienne en chaleurs | Box séparé | — | [EST] |
| Consentement du propriétaire (soins d'urgence, partage des données) | Signé | Oui | CLAUDE.md (consentement avant partage) |

### 6.4 Tâches

| Code tâche | Libellé | Jour / récurrence | Tolérance | Criticité | Mesure à la réalisation | Source |
|---|---|---|---|---|---|---|
| `verif_documents` | Vérifier carnet et certificats | E0 − 3 | −11/+0 | **critique** | Rage (date, validité), CHPPiL, vermifuge, antiparasitaire | § 6.3 |
| `examen_entree` | Examen à l'entrée | E0 | 0 | **critique** | Poids (kg), température (°C), peau, tiques, toux (oui/non), photo | [EST] |
| `contrat_consentement` | Contrat et consentement | E0 | 0 | **critique** | Signé (oui/non), contact d'urgence, vétérinaire traitant | [EST] |
| `repas` | Nourrir (aliment du propriétaire si fourni) | 2 fois par jour | ± 2 h | importante | Quantité donnée, quantité laissée (appétit) | [EST] |
| `eau` | Eau propre | Chaque jour, matin et soir | 0 | **critique** | Fait / non fait | [EST] |
| `nettoyage_box` | Nettoyer le box | Chaque jour | 0 | importante | Fait ; selles (normales, molles, diarrhée, sang) | [EST] |
| `sortie_exercice` | Sortie / exercice | 2 fois par jour | ± 3 h | normale | Durée (min) | [EST] |
| `observation_sante` | Observation | Chaque jour | 0 | importante | Appétit, selles, toux, comportement (`daily_log_chien`) | pack |
| `seance_dressage` | Séance de dressage (dressage seulement) | 2 fois par jour | ± 1 j | normale | Exercice, réussite (échelle 1-5), notes | [EST] |
| `pesee_hebdo` | Peser (séjour > 7 j) | Tous les 7 j | ± 1 | normale | Poids (kg) | [EST] |
| `antiparasitaire_sejour` | Renouveler l'antiparasitaire externe (séjour > 30 j) | E0 + 30 | ± 3 | importante | Produit | [EST] |
| `compte_rendu_sortie` | Compte rendu et remise | F | 0 | importante | Poids de sortie, état, progrès (dressage), incidents | [EST] |
| `desinfection_box` | Désinfecter le box | F | +1 | importante | Produit ; heure de remise en service | [EST] |

### 6.5 Seuils d'alerte

| Événement | Criticité | Action | Source |
|---|---|---|---|
| Toux | importante | Box d'isolement, prévenir le propriétaire, vétérinaire | [EST] |
| Vomissements ou diarrhée avec sang | critique | Isoler, vétérinaire (parvovirose) ; désinfection renforcée | [EST] |
| Refus de manger > 24 h (> 48 h si stress d'arrivée) | importante | Vétérinaire, propriétaire | [EST] |
| Halètement fort, chien couché, chaleur | critique | Ombre, eau, refroidir, vétérinaire (coup de chaleur) | [EST] |
| **Morsure** | **critique** | Procédure rage § 3 : observation 15 j, vétérinaire, déclaration | [CM-LOI] art. 16 |
| Perte de poids > 5 % pendant le séjour | importante | Revoir la ration, prévenir le propriétaire | [EST] |
| Rage expirée pendant le séjour | critique | Prévenir le propriétaire, rappel ou sortie | pack `statut_rage` |

### 6.6 Objectifs chiffrés

| KPI | Objectif | Source |
|---|---|---|
| Chiens admis à jour rage | 100 % | pack (garde) |
| Séjours sans maladie contagieuse transmise | ≥ 98 % | [EST] |
| Écart de poids entrée / sortie | ≤ 5 % | [EST] |
| Taux d'occupation des box | ≥ 60 % (rentabilité) | [EST] |

### 6.7 Budget prévisionnel — par jour de pension, chien de 25 kg (ordre de grandeur à vérifier localement)

| Poste | Montant (XAF / jour) | Source |
|---|---|---|
| Aliment (0,35 kg × 1 800) | 630 | [EST] |
| Main-d'œuvre (part par chien) | 400 | [EST] |
| Nettoyage, désinfectant | 150 | [EST] |
| Eau, électricité | 100 | [EST] |
| Amortissement du box | 300 | [EST] |
| **Total charges** | **1 580** | |
| Prix de la journée | 4 000 | [EST] |
| **Marge** | **2 420** par jour occupé | |

Dressage : forfait ≈ 150 000 XAF pour 4 semaines [EST], soit 5 357 XAF par jour ; charges ≈ 1 580 XAF/j +
temps du dresseur 2 000 XAF/j [EST] → marge ≈ 1 777 XAF par jour. Marge cible : ≥ 30 % du prix [EST].

### 6.8 Paramètres ajustables par la ferme

| Code | Libellé | Défaut | Min | Max | Unité |
|---|---|---|---|---|---|
| `prix_jour_pension` | Prix de la journée | 4 000 | 1 000 | 25 000 | XAF |
| `prix_forfait_dressage` | Forfait dressage | 150 000 | 20 000 | 1 000 000 | XAF |
| `duree_dressage_j` | Durée du dressage | 28 | 7 | 90 | j |
| `seances_dressage_jour` | Séances par jour | 2 | 1 | 4 | séances |
| `delai_primo_rage_j` | Délai minimal après la 1re vaccination rage | 15 | 15 | 30 | j (minimum non abaissable, point 9) |
| `exiger_toux_chenil` | Exiger le vaccin toux de chenil | non | — | — | oui/non |
| `repos_box_h` | Repos du box après désinfection | 24 | 12 | 72 | h |

Figé : rage à jour à l'admission (garde du pack).

---

## 7. Questions pour l'architecte (modèle, pas contenu)

- Le parcours reproduction a trois repères (C0, S0, M0) fixés par des événements. Le moteur doit recaler les
  tâches suivantes quand un repère est saisi (ex. M0 réel = S0 + 61 au lieu de 63).
- Les chiots naissent pendant le parcours de la mère : chaque chiot devient un `dog` avec son propre plan (référence
  `birth_date` = M0), et le parcours de la portée suit l'ensemble.
- Référence « date du dernier vaccin connu » pour les chiens sans date de naissance (E2).
- Tolérance asymétrique et « aucun retard toléré » pour la rage (statut « réalisée hors délais » = chien non couvert).
