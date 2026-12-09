# D-15 — Arbitrages de la vague 3 de P1.4

Date : 2026-12-09. Le proprietaire du produit a delegue ces choix a l'orchestrateur (« choisis la meilleure option pour la bonne
marche de l'application »). Chaque decision retient l'option la plus sure pour l'eleveur et la plus simple a exploiter ; elle se
revise par une decision ecrite du PO.

| Question | Decision | Raison |
|---|---|---|
| Q-V3-01 avis de fin d'essai quand `TRIAL_ENFORCEMENT=off` | **Aucun envoi** tant que la lecture seule n'est pas appliquee (le compteur `would_send` mesure seulement). | Un avis « vos saisies seront bloquees » serait faux tant que rien ne bloque. |
| Q-V3-02 conservation du journal des e-mails | **90 jours** pour les e-mails, **12 mois** pour les avis de preavis de purge ; l'idempotence des avis de compte ne depend pas du lien efface (correction MAJ-3). | Minimisation (loi 2024/017) tout en gardant la preuve du preavis le temps de la purge. |
| Q-V3-03 « Confirmer mon numero » pour les comptes du site | **Oui, dans un lot suivant** (preuve par code SMS depuis le profil, puis la preuve du numero l'emporte sur l'occupation par un tiers). | Sans numero prouve, un compte du site ne recoit aucun rappel SMS : c'est le canal principal en 2G. |
| Q-SEC05-01 liberer un numero occupe par un tiers | **Oui** : le support libere le numero (`accounts:release-phone`, essai a blanc par defaut, `--operator` et `--ticket` obligatoires, audit sans numero) quand la personne prouve qu'elle le possede (code SMS recu sur ce numero ou SMS envoye depuis ce numero). Commande a coder avant l'ouverture publique de l'inscription. | Le vrai titulaire d'un numero ne doit jamais rester bloque ; la preuve de possession evite l'abus du support. |
| Q-SEC05-02 / F-3 SMS « mot de passe change » | Conforme a la decision de l'architecte (`!isSiteAccount`, plafond par compte). | Avertir tout titulaire de numero prouve. |
| Q-V3-09 format de la date dans les messages | **JJ/MM/AAAA** par defaut pour tous les pays tant qu'aucun pack pays ne fixe un format ; champ de format de pack a ajouter quand un pays l'exigera. | Format compris dans toute l'Afrique francophone ; rien de specifique a un pays dans le code. |
| Q-V3-19 « fait » par la synchro pour une etape a venir | **Aligner sur `/confirm`** : un `health_events` qui ferme un rappel OUVERT (y compris une etape a venir, eleveur qui vaccine en avance) est accepte en lecture seule, avec les memes restrictions (sujet et maladie imposes, sans `consume_stock` ni cout). | D-11 point 6 : « fait » est toujours permis ; un acte retenu jusqu'au paiement alors que le rappel est confirme serait incoherent. |
| Q-V3-MP05-01 libelle « Mes formules » dans l'e-mail de preavis | **« Formules »**, le nom reel de l'ecran mobile, dans `global.core` 1.4.0 (pas encore publiee en production) et `templates_example`. | L'eleveur doit retrouver dans l'application le mot lu dans l'e-mail. |
| Bouton « Demarrer mon essai gratuit » sur le web | **Pas dans P1.4** : le web n'a pas encore d'espace eleveur ; a prevoir avec P1.5 (memes regles que ME-03). | Rien a afficher cote eleveur sur le web aujourd'hui. |
| Preavis de purge sur l'Accueil mobile (ecart a MobilePreavis) | **Accepte** : carte compacte avec titre, « Pas avant le {date}. », essai en un geste et export ; texte complet dans « En savoir plus ». La maquette MobilePreavis recoit une variante compacte. | « C'est fait » (premiere tache du jour) reste visible sans defilement sur un Android d'entree de gamme, et le contrat (`notice.app_message`) est respecte. |
| Bandeau de lecture seule, hors ligne | **Accepte** : bouton d'essai inactif lisible (opacite 0,6) + raison annoncee ; texte seul dans le preavis. | Conforme aux deux maquettes. |
| Bandeau de lecture seule masque sur l'Accueil quand un preavis est affiche | **Accepte** : le preavis porte deja l'essai et l'export. | Un seul message a la fois sur petit ecran. |
| Format de date du bandeau d'essai | **Date longue** (« 13 decembre 2026 »), comme le preavis et les maquettes. | Pas d'abreviation ambigue pour des lecteurs peu familiers de l'ecrit. |
| Texte de la console d'administration (« Essai en cours : jusqu'au {date} inclus. ») | **Accepte** pour la console (public interne) ; les textes eleveurs restent ceux du contrat. | Public different, aucun risque de confusion. |
| Maquette `Main.dc.html` (formule Decouverte 0 FCFA) | A mettre a jour par une tache UX separee (Decouverte retiree depuis D-11). | Eviter qu'une maquette perimee serve de reference. |

Suite : l'architecte reporte ces statuts dans `docs/plan/questions.md` et les contrats concernes (Q-V3-19, Q-V3-MP05-01) ;
les taches de code qui en decoulent sont confiees aux agents proprietaires.
