# D-17 — Parcours d'elevage parametrables et nouvelles filieres

Decision du PO du 2026-12-10 (reponses ecrites en session). Elle ouvre le programme « Parcours » : P2.1 (studio),
P2.2 (filieres) et une nouvelle notion de parcours, pilotes uniquement par parametrage (aucun code d'espece).

## Demande du PO (resume fidele)
Integrer les autres speculations par une approche de parametrage « par parcours ». La console d'administration permet
d'ajouter et de mettre a jour des parcours d'elevage, d'en ajuster les parametres et la configuration, pour operer,
gerer, suivre et controler la ferme a travers les meilleurs parcours (bonnes pratiques, normes, securite sanitaire,
rentabilite optimale), et mesurer vite l'apport de l'application dans la ferme.

## Points decides
| # | Decision |
|---|----------|
| P-1 | **Definition.** Un parcours est l'itineraire technique complet d'une production (ex. « Porc d'engraissement », « Poulet de chair 45 j ») : phases bornees en jours, taches, protocoles sanitaires, alimentation, biosecurite, normes et seuils d'alerte, objectifs chiffres (KPI cibles), budget et marge previsionnels. C'est un objet de pack, lu par des moteurs communs TS et Dart (RG-PAR-02). |
| P-2 | **Plusieurs parcours par speculation.** La ferme choisit le parcours a l'ouverture d'un lot ou d'un cycle. |
| P-3 | **Ajustement par la ferme.** Le parcours declare quels parametres sont ajustables par la ferme et dans quelles bornes (ex. date de vente cible, poids cible, prix d'aliment). Le reste est fige. Chaque ajustement est journalise. |
| P-4 | **Statuts du parcours** : `brouillon` → `en_revision` → `valide` → `publie` → `archive`. Seul un parcours `publie` est propose aux fermes. Un parcours `archive` reste lisible par les fermes qui le suivent deja. Versions immuables une fois publiees ; toute modification cree une nouvelle version. |
| P-5 | **Contenu.** Les parcours initiaux sont rediges en brouillon a partir de sources publiques (FAO, MINEPIA, OMSA/OIE, instituts techniques), chaque valeur citant sa source, marques « a valider ». La validation (`en_revision` → `valide`) est reservee a un role expert (veterinaire ou zootechnicien) ; aucun protocole sanitaire n'est publie sans cette validation. |
| P-6 | **Droits d'edition des maintenant** : administrateurs plateforme ET Structures (cooperatives, cabinets veterinaires). Une Structure cree ou derive un parcours pour ses membres (niveau org de la resolution), sans jamais modifier un parcours global. Autorisation par role ET par portee ; separation auteur / validateur. |
| P-7 | **Filieres a integrer** : porcins, petits ruminants, bovins, lapins (cuniculture) et **poisson (pisciculture)**, ajoutee par le PO. Les packs `filiere.*` existants (volaille, canin) recoivent aussi leurs parcours. |
| P-8 | **Mesure de l'apport.** Situation de depart saisie par la ferme (mortalite, production, marge habituelles), puis ecart « avant RecallFarm / maintenant » et « reel / objectif du parcours » par lot, par ferme, et agrege (k >= 5) pour les Structures. |
| P-9 | **Ordre** : socle d'abord (objet parcours, moteur TS+Dart, studio console avec statuts et droits, choix et suivi dans l'app, mesure de l'apport), demontre sur volaille et chien ; puis les filieres, chacune livree avec ses parcours. |

## Ce que la decision ne tranche pas (a instruire par l'architecte, questions dans questions.md)
- Representation des entites nouvelles (bassin / cycle piscicole, troupeau de ruminants) dans le modele `batch` / `animal`.
- Regle de mise a jour d'un lot en cours quand une nouvelle version du parcours est publiee.
- Contenu exact de la situation de depart et methode de comparaison (periodes, saisonnalite).
