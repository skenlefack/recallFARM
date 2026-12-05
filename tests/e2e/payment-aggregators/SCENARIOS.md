# Scenarios de recette — agregateurs de paiement configurables (lot P1.2, ADR-017)

Source : criteres d'acceptation d'ADR-017 (D1 a D9, R1-R9, STRIDE), Q-PAY-06/18/19, taches Q-01/Q-02.
Chaque scenario est automatise dans la spec indiquee (squelette complet, branche en vague 2) ; la colonne « vert avec »
liste les taches qui le rendent vert. Index lisible par machine : `scenarios.json` (garde : `tests/contract/payment-aggregators/scenarios.contract.test.mjs`).

| ID | Scenario (Etant donne / Quand / Alors) | Spec | Vert avec |
|----|----------------------------------------|------|-----------|
| PA-01 | Etant donne NOKASH actif en integration (1 000 XAF/tx), puis en production ; quand le checkout Pro est refuse (PAY-LIMIT, arret global, agregateur suspendu, disjoncteur ouvert) ; alors 422 avec la regle, 0 appel sortant, 0 paiement `initie` ; apres reprise le meme payeur paie sans PAY-OPEN | pa-refus-avant-appel | B-04, B-03, I-09 |
| PA-02 | Quand un rappel porte `status` deux fois (`status`, dans les deux sens, ou imbrique) avec une signature valide pour l'autre valeur ; alors 401, paiement inchange ; signature fausse, absente, montant modifie : 401 ; meme rappel rejoue : traite une fois | pa-rappel-securite | I-03, B-08 |
| PA-03 | Quand un paiement carte est initie (nom « Helene N Guessan », courriel) puis confirme par un rappel qui porte nom, courriel et telephone ; alors ces valeurs partent a l'agregateur (normalisees) mais sont absentes de `payments.raw`, `audit_log` et du journal ; courriel « a b@x.y » : 422 sans appel | pa-rappel-securite | B-08, B-06, I-06 |
| PA-04 | Quand l'auteur, l'auteur d'un secret ou un editeur approuve ; alors 422 PAY-AGG-4YEUX ; un tiers approuve ; ops et eleveur : 403 ; activer avant approbation : 409 ; chaque geste est dans `audit_log` | pa-quatre-yeux | B-03, S-04 |
| PA-05 | Quand la KEK tourne (k1 -> k2) puis k1 est retiree ; alors retrait refuse tant que `secrets + versions > 0`, `secrets:rewrap` re-enveloppe DEK et HMAC, puis retrait possible ; cle active absente : agregateur `indisponible`, PAY-SUSPENDED, 0 appel ; cle de retour : disponible ; descripteur altere en SQL : detecte | pa-rotation-cle | S-01, S-04, B-02, B-04 |
| PA-06 | Quand 40 payeurs lancent un checkout Pro en parallele sur 2 instances (plafond journalier du descripteur = 4 formules, day_tz du modele) ; alors exactement 4 passent, 36 PAY-LIMIT, refus = `echoue` (`limit`) sans appel sortant ; un echoue libere sa part ; frontiere du jour en day_tz ; sans limite aucun verrou consultatif n'est pris (sonde pg_locks, temoin avec limite) | pa-plafonds-verrou | B-04 |
| PA-07 | Quand un test `paiement_plafonne` vise un brouillon ou une version soumise ; alors 422 PAY-AGG-TEST-UNAPPROVED, 0 appel, 0 paiement ; connexion et solde permis ; sur version approuvee : paiement `purpose = test`, exclu des droits, plafonne | pa-quatre-yeux | B-03, I-07 |
| PA-08 | Quand l'administrateur suspend NOKASH et monte la priorite de `second` ; alors les nouveaux paiements vont a `second`, le paiement ouvert reste chez NOKASH (rappel accepte) ; un seul `platform_admin` avec motif, ops 403, generation perimee 409 | pa-bascule-rechargement | B-03, B-04, B-08 |
| PA-09 | Quand l'arret global est declenche ; alors le checkout suivant est refuse en moins de 2 s ; reprise : leve ; ops 403 | pa-refus-avant-appel | B-04 |
| PA-10 | Quand une route ou un arret change sur l'instance 0 ; alors l'instance 1 l'applique apres le cache de 2 s, sans redemarrage ; une version retiree reste chargee pour un paiement ouvert (rappel accepte) | pa-bascule-rechargement | B-02, B-04 |
| PA-11 | Quand on lit fiche, versions, secrets, routage, journal, cle maitresse, rapports de test, `audit_log`, journaux, erreurs 422 ; alors aucune valeur de secret ni forme (majuscules, tronquee, URL, base64, hex, JSON) ; corps d'agregateur qui renvoie la cle : jamais dans le rapport | pa-secrets-invisibles | S-04, I-07, S-02, B-03 |
| PA-12 | Quand un descripteur contient `${env:JWT_ACCESS_SECRET}`, `${secret:}` hors `secret_paths`, une URL http, 169.254.169.254, un hote hors liste ou `failover: true` ; alors 422 avec PAY-AGG-ENV-FORBIDDEN / SECRET-REF / INVALID / HOST, rien cree ; ops et eleveur 403 ; le descripteur NOKASH livre passe | pa-secrets-invisibles | I-06, B-03 |

Hors lot (extensions futures, specifiees non livrees) : payout automatique (X5-payout, X6, X13), repli automatique (Q-PAY-18).
Recette reelle de 3 jours avec NOKASH : tache Q-03, pas ici (aucun appel reel dans ces scenarios).
