# Parcours d'élevage — notes de conception (UX-PARC-01)

Maquettes : `parcours-console.dc.html` (C01 à C10) et `parcours-mobile.dc.html` (M00 à M12).
Références : D-17 (P-1 à P-12), ADR-023, `docs/contracts/parcours.openapi.json`, `packages/params/ENGINES.md` §9,
`packages/params/examples/parcours.poulet_chair_45j.json`, `docs/parcours/contenu/volaille.md` (exemples chiffrés réels),
D-16 (palette bleue, en-tête global), `Studio.dc.html` (système de la console).

## Écrans

| ID | Écran | Exigences |
|---|---|---|
| C01 | Liste des parcours : recherche, filtres spéculation / statut / portée, « seulement à valider », badges de statut et de points à valider, alertes (relecture attendue, suspension, compatibilité de surcharge) | P-4, P-5, P-6 |
| C02 | Éditeur · Tâches : jour fixe, récurrence ou jour donné par un paramètre ; fenêtre et élargissement permis ; criticité ; mesure (liste fermée) et lien ; rappel et canal ; sources par valeur ; poignée + flèches pour réordonner ; dupliquer, supprimer ; erreur du moteur en ligne | P-10, P-11.1 |
| C03 | Éditeur · Phases (frise, dupliquer une phase avec ses tâches), protocole sanitaire, alimentation | P-1, P-11.1 |
| C04 | Éditeur · Normes, seuils d'alerte (courbe par âge, gravité, action proposée), objectifs (KPI, tolérance, lien à la mesure de l'apport) | P-1, P-8 |
| C05 | Éditeur · Paramètres ajustables et bornes (montants par devise), budget et aperçu de marge | P-3, P-11.1 |
| C06 | Relecture experte : barre des statuts, confirmation des points « à valider » un par un, commentaires, contrôles du moteur, valider / renvoyer / refuser avec motif, attestation de l'experte | P-4, P-5, P-12 |
| C07 | Versions : diff (résumé par liste, détail, drapeau « changement sanitaire »), boîte « Publier » (effet sur les lots en cours), historique, archiver / revenir / suspendre | P-4, ADR-023 §4 et §11 |
| C08 | Simulation sur un lot fictif : occurrences et statuts, rappels à 7 jours, budget | P-10 |
| C09 | Attestations d'expert : liste, attester (quatre yeux, justificatif masqué, accord de diffusion du nom), retirer avec motif et effets | P-12 |
| C10 | Vue Structure : surcharge ou copie, verrous pour les membres (resserrer seulement), apport agrégé k ≥ 5 avec cellules masquées, ajustements des membres | P-6, P-8, P-11.4 |
| M00 | Légende des statuts (icône + mot + couleur) | P-10 |
| M01 | Choix du parcours à l'ouverture d'un lot : durée, marge indicative, difficulté, « Validé par Dr X » ; parcours de la coopérative signalé | P-2 |
| M02 | Démarrer la bande : date d'arrivée, effectif, aperçu des tâches, accès aux réglages et à la situation de départ | P-2, P-12 |
| M03 | Plan du lot : étape du jour, alerte, en retard, aujourd'hui, à venir ; « Indispensable », « Ajustée par vous » ; tâche personnelle | P-10, P-11.3 |
| M04 | Plan du lot avec texte 1,3× à 360 × 640 | accessibilité |
| M05 | Réaliser une tâche hors ligne : date, mesure, observation, photo facultative | P-10 |
| M06 | Reporter ou annuler une tâche normale (motif obligatoire) | P-10, P-11.3 |
| M07 | Reporter une tâche indispensable : dates dans la fenêtre seulement, aucun bouton Annuler | SEC-PARC-38 |
| M08 | Réglages du lot : pas à pas dans les bornes, refus hors bornes, verrou de la coopérative, date figée, rappels coupables ou non, historique, retour aux valeurs du parcours | P-3, P-11.3, P-11.4 |
| M09 | Situation de départ (« Vos bandes d'avant »), avec « Je ne sais pas » | P-8 |
| M10 | Résultats : avant / maintenant, réel / objectif (provisoire), rapport d'exécution par statut | P-8, P-10 |
| M11 | États : aucun parcours ; parcours pas encore reçus (hors ligne au premier lancement) | — |
| M12 | Messages : réglage non appliqué (verrou posé entre-temps), nouvelle version proposée, changement sanitaire imposé, parcours suspendu | ADR-023 §11 |

## Choix

- **Console** : même système que `Studio.dc.html` (en-tête dégradé, navigation bleue à gauche, contenu blanc, panneau
  de droite gris clair). Largeur portée à 1 680 px pour que les tableaux de l'éditeur tiennent sans défilement
  horizontal (tableaux enveloppés dans un `overflow-x: auto` en dessous). La navigation de gauche liste les sections
  du parcours avec leur nombre d'éléments et de points « à valider », puis les outils (relecture, versions,
  historique, simulation).
- **Statuts de version** : badge = icône + mot + couleur (brouillon, en révision, validé, publié, archivé, suspendu).
  « à valider » : contour pointillé ambre et icône, au niveau de la version, de la section et de chaque valeur.
- **Sources par valeur** : petite étiquette par source (`EST` en pointillé ambre quand la valeur est une estimation à
  valider) dans les tableaux, et tableau « Sources par valeur » champ par champ dans le panneau d'édition.
- **Réordonner** : poignée pour la souris plus boutons « Monter » / « Descendre » pour le clavier et les lecteurs
  d'écran. L'ordre affiché est l'ordre de génération (ADR-023 §1).
- **Relecture** : l'experte confirme chaque point (ou « Tout confirmer », journalisé) ; « Valider » reste inactif tant
  que des points restent ouverts. L'empreinte validée est rappelée. Variante « auteur » : il ne peut pas valider.
- **Mobile** : palette D-16 (bleu `#0A64B0`, en-tête `RfTopBar` sur `navBg` avec logo, synchro, cloche, avatar).
  Trois onglets dans le lot : Tâches, Réglages, Résultats. Dates métier lisibles (« dim. 14 déc. »), jamais de code.
- **Statuts des tâches (mobile)**, toujours icône + mot :
  `a_venir` « À venir » (cercle, contour) ; `en_cours` « À faire » (horloge, lime) ; `non_realisee` encore rattrapable
  « En retard » (triangle, corail) ; `reportee` « Reportée au … » (flèche, ambre) ; `realisee_dans_les_delais`
  « Faite à temps » (coche, cyan) ; `realisee_hors_delais` « Faite en retard » (coche, contour cyan) ;
  `non_realisee` au-delà de `late_limit_days` « Pas faite » (croix, contour rose) ; `annulee` « Annulée » (cercle
  barré, pointillés) ; `sans_objet` « Sans objet » (tiret, pointillés). Critique : étiquette « Indispensable »
  (bouclier). Ajustement : « Ajustée par vous » (crayon).
- **Console**, les mêmes statuts gardent les libellés du dossier (« Dans les délais », « Hors délais », « Non
  réalisée »…) : public technique.
- **Montants** : code devise du pack (`XAF`), jamais « FCFA » en dur. Les maquettes historiques affichent « FCFA » :
  à aligner sur le libellé de devise du pack.
- **Grand texte** : M04 montre le plan à 1,3× : en-tête 56 dp fixe, textes et puces qui passent à la ligne, rien de
  tronqué ; le reste se lit en défilant.

## Accessibilité (AA)

Contrastes calculés (WCAG 2.x) ; texte ≥ 4,5:1, composants et gros texte ≥ 3:1.

| Avant-plan | Fond | Ratio | Usage |
|---|---|---|---|
| `#05294D` ink | `#C8F169` lime | 11,35 | « À faire », boutons principaux |
| `#05294D` | `#FF7D5C` corail | 5,83 | « En retard » |
| `#05294D` | `#F4B04F` ambre | 7,81 | « Reportée » |
| `#05294D` | `#8FE3FF` cyan | 10,20 | « Faite à temps » |
| `#05294D` | `#FBE3BE` | 11,76 | « Indispensable » |
| `#BDEFFF` cyanText | `#0A64B0` bg | 4,90 | « Faite en retard », bandeau hors ligne |
| `#FFD9CF` errorText | `#085498` panel | 5,89 | erreurs, « Pas faite » |
| `#E3F1FC` textMuted | `#064A87` panel2 | 7,81 | textes secondaires |
| `#FBE3BE` / `#F4D3A0` | `#2A1D14` | 13,11 / 11,42 | alertes |
| `#FFFFFF` | `#0567B5` | 5,81 | bouton principal console |
| `#4A5F73` | `#F5F8FC` | 6,21 | textes secondaires du panneau de droite |
| `#5B7690` | `#FFFFFF` | 4,73 | textes secondaires sur blanc |
| `#8A4B00` | `#FFF4E0` | 6,24 | « Brouillon », « à valider » |
| `#0567B5` | `#E6F1FB` | 5,07 | « En révision » |
| `#5B4FB0` | `#EEEBFB` | 5,61 | « Validé » |
| `#2E5E0E` | `#EAF6DD` | 6,88 | « Publié » |
| `#B42318` | `#FDECEA` | 5,75 | « Suspendu », erreurs |

- Écart voulu à `Studio.dc.html` : son bouton principal (blanc sur `#0780D8`, 4,13:1) et ses gris `#7D93A8`
  (3,18:1) et `#5B7690` sur `#F5F8FC` (4,44:1) ne passent pas AA ; les maquettes parcours utilisent `#0567B5`,
  `#4A5F73` et `#8A4B00`/`#B42318` à la place de `#B86E00`/`#D4462A`.
- Cibles : mobile ≥ 48 dp (boutons, lignes de tâche, pas à pas, onglets), ≥ 44 dp au minimum (puces de date,
  boutons radio) ; console ≥ 32 px (souris), boutons 36 à 40 px.
- Jamais la couleur seule : chaque statut a une icône et un mot, chaque barre a sa valeur écrite et un
  `aria-label`, les cellules masquées disent « masqué ».
- Lecteurs d'écran : `role="alert"` pour les erreurs et les alertes, `role="status"` pour le hors ligne,
  `aria-current` pour l'onglet et le statut courant, `role="dialog"` pour les feuilles du bas, libellés des boutons
  icônes (« Monter », « Dupliquer », « Supprimer »…).
- i18n : tous les textes de parcours viennent des clés `i18n` du pack (FR/EN) ; les libellés des statuts sont
  paramétrables (P-11) ; rien d'espèce en dur dans les composants.

## États vides, erreurs, hors ligne

**Mobile**
- Aucun parcours pour la production (M11) : « Pas encore de parcours pour cette production » + « Continuer sans
  parcours ». Le lot se suit comme aujourd'hui.
- Parcours pas encore reçus, jamais connecté (M11) : « Connectez-vous une fois pour les recevoir » + « Réessayer ».
- Hors ligne (M05) : bandeau en tête d'écran, saisie enregistrée sur le téléphone ; l'icône de synchro du `RfTopBar`
  montre le nombre en attente. Tout marche hors ligne : réaliser, reporter, ajuster, situation de départ.
- Hors bornes (M08) : refusé sur le téléphone par le moteur Dart, message avec la borne (« 7 000 XAF au plus pour ce
  parcours. Valeur non enregistrée. »), champ entouré et icône.
- Refus au retour du réseau (M12) : verrou posé par la Structure entre-temps → « Réglage non appliqué » avec la
  valeur retenue. Même modèle pour les autres refus du moteur (`fige`, `limite`…), avec un texte par raison.
- Nouvelle version proposée / imposée / parcours suspendu (M12) : bandeau en tête du plan.
- Situation de départ inconnue : « Je ne sais pas » ; sans situation de départ, l'écran Résultats montre seulement
  « réel / objectif » et une invitation « 1 minute pour mesurer vos progrès ».
- Liste « À venir » longue : seuls les 7 prochains jours sont affichés, puis « Voir tout ».

**Console**
- Liste vide (filtres) : « Aucun parcours ne correspond. Effacer les filtres. » ; studio vide : « Créez un parcours
  ou importez un brouillon ».
- Section vide : texte d'aide + bouton « Ajouter … ».
- Erreurs du moteur (C02, C05) : bandeau au-dessus de la section, chemin JSON et code d'erreur, et cellule marquée.
- Conflit d'édition (deux auteurs) : message « Ce brouillon a changé depuis votre ouverture » + « Voir les
  changements ». Ressource d'une autre Structure : page 404 identique à « introuvable ».
- Apport et ajustements : cellule « masqué » sous 5 fermes (ou suppression complémentaire), jamais de valeur.
- Sauvegarde : « Enregistré il y a 1 min » dans l'en-tête de l'éditeur ; échec → bandeau et bouton « Réessayer ».

## Questions pour le PO

1. **Difficulté** (M01) : le contrat `CatalogueEntry` n'a pas de champ « difficulté ». Faut-il l'ajouter au document
   parcours (liste fermée : facile / moyenne / exigeante, renseignée par l'auteur) ? Sinon la ligne est retirée.
2. **Marge indicative** (M01) : calculée avec les prix par défaut du pays (`budget_preview.margin_per_subject`).
   La montrer avec « ≈ » et la mention « prix habituels », ou la cacher tant que la ferme n'a pas mis ses prix ?
3. **« En retard » ou « Pas faite »** : le moteur ne distingue pas une tâche encore rattrapable (fenêtre passée,
   avant `late_limit_days`) d'une tâche trop tardive (`trop_tard`). La maquette affiche « En retard » puis « Pas
   faite ». D'accord ?
4. **Date de démarrage** : D-17 P-12 dit −30 / +90 jours ; l'exemple de pack porte `start_date_adjust` (−7 / +14).
   Laquelle s'affiche à la ferme ? (La maquette ne montre que « modifiable tant qu'aucune tâche n'est faite ».)
5. **Validateur sans accord de diffusion** : afficher « Validé par un vétérinaire » (qualité seule) ?
6. **Photo de preuve** : envoi seulement en Wi-Fi ou au retour du réseau, taille maximale, durée de conservation ?
7. **Situation de départ** : D-17 laisse son contenu ouvert. Les 5 questions proposées (morts sur 100, poids et âge
   de vente, gain par sujet, bandes par an) conviennent-elles comme base du formulaire `farm_baseline` volaille ?
8. **Studio existant** : aligner `Studio.dc.html` sur les couleurs AA retenues ici (bouton `#0567B5`, gris `#4A5F73`) ?
9. **Marge latérale mobile** : 16 dp à 360 px (les jetons disent 20) pour garder deux boutons côte à côte en 1,3× ;
   à confirmer.
