# D-11 — Inscription en libre service et essai de 5 jours

Decision du proprietaire du produit, 2026-12-05 (conversation avec l'orchestrateur). Statut : **TRANCHEE**.

## Constat a l'origine
Sur recallfarm.com, « Essayer gratuitement », « Commencer gratuitement », « Commencer » et « Choisir Pro » menent a
`#demarrer`, qui ne propose qu'un formulaire « un conseiller vous rappelle ». Aucune creation de compte n'existe sur le web ;
seule l'application mobile cree un compte (connexion par code SMS). Il n'existe pas d'application eleveur dans le navigateur.

## Decisions
1. **Inscription sur le site** : numero de telephone ET adresse e-mail ; un code est envoye par SMS ET par e-mail ;
   le compte est cree apres verification et l'essai commence aussitot.
2. **Application eleveur dans le navigateur** : a creer (apps/web), en plus de l'application mobile, avec le meme compte.
3. **Essai de 5 jours** avec **toutes les fonctions de la formule Pro** (quotas d'essai bornes, notamment les SMS).
   La duree et le contenu de l'essai viennent d'un pack (jamais du code).
4. **Apres 5 jours sans paiement : lecture seule.** L'eleveur voit ses donnees et peut les exporter, il ne peut plus rien
   ajouter ni modifier avant d'avoir paye. Les donnees sont conservees.
5. **Comptes Decouverte existants** (gratuits sans limite) : ils recoivent 5 jours d'essai a compter de la mise en ligne,
   avec un message, puis la meme regle s'applique.

## Ecarts au dossier v2.2 (a mettre a jour)
- Formule « Decouverte » gratuite sans limite de duree (dossier 01, 02 E-abonnement, tarifs du site) : remplacee par l'essai.
- RG-ABO-01 / Q-QA-03 : apres la grace, la lecture seule devient la regle (et non le retour a Decouverte).

## A trancher plus tard (non bloquant pour le contrat)
- Fournisseur d'envoi d'e-mails (SMTP Infomaniak ou autre) et adresse d'expedition : choix du PO, cle hors depot.
- Ce que voit l'eleveur hors ligne quand l'essai expire sans reseau (bornage par le jeton de droits signe).

## Complements du PO (2026-12-05, apres le contrat A-01)
6. **Lecture seule : cocher « fait » sur un rappel reste permis** (seule exception metier, sante publique), par tous les canaux
   (application, synchro, action en file, USSD, reponse SMS). Les rappels continuent de sonner. Tout le reste est bloque.
7. **Quotas d'essai** : 10 SMS, 1 ferme, 0 camera (dans le pack).
8. **E-mails** : Postmark par son API (connecteur ADR-002). Jeton serveur `POSTMARK_SERVER_TOKEN`, hors depot
   (infra/providers/connectors.env), a regenerer avant la production (il a ete colle dans la conversation). Adresse
   d'expedition a confirmer (hypothese : no-reply@recallfarm.com, domaine a verifier chez Postmark : SPF, DKIM, DMARC).
   Aucun e-mail reel sans accord du PO.
9. **Comptes Decouverte existants : SUPPRIMES avec leurs donnees** (remplace le point 5 : pas d'essai pour eux).
   Ils repartiront de zero par l'inscription. Conditions de l'orchestrateur avant toute execution en production :
   decompte reel montre au PO (le chiffre « 35 700 » de l'ADR est une estimation de volumetrie, pas un decompte),
   perimetre exact confirme par ecrit (jamais un compte qui a paye un jour, jamais un membre d'organisation ni un
   veterinaire, jamais un compte de plateforme), sauvegarde complete prealable (plan de retour) et nouvel accord
   explicite du PO au moment de lancer.
10. **Preavis avant suppression** (Q-ESSAI-17) : les comptes Decouverte concernes sont prevenus 30 jours avant, par un SMS
    et un message dans l'application, avec un lien pour exporter leurs donnees ; la suppression a lieu 30 jours plus tard.
11. **Jamais supprimes, en lecture seule** (Q-ESSAI-14, Q-ESSAI-15) : les anciens clients dont l'abonnement est fini et
    les organisations inscrites sans abonnement.
12. **Expediteur des e-mails** (Q-ESSAI-01) : no-reply@recallfarm.com (SPF et DKIM chez Postmark : tache OPS-01).
13. **Confirmations du PO (2026-12-05, « C'est bon, continue »)** des hypotheses : Q-ESSAI-13 (l'essai finit a minuit
    le 5e jour, donc 5 a 6 jours selon l'heure d'inscription), Q-ESSAI-21 (un compte Decouverte qui s'inscrit a l'essai
    pendant le preavis recoit l'essai et garde ses donnees), Q-ESSAI-19 (sauvegarde d'avant suppression gardee 35 jours
    puis detruite), Q-ESSAI-18 (un compte dont une ferme est partagee n'est pas supprime : lecture seule).
14. **Postmark et transfert hors du Cameroun (SEC-01 C02, Q-ESSAI-24), PO 2026-12-05** : on garde Postmark ; le PO
    demande lui-meme l'autorisation de transfert (loi 2024/017). Developpement et tests avec Postmark ; AUCUN e-mail
    reel ne part avant le feu vert ecrit du PO.
    *Leve le 2026-12-08 par D-14 (point 5) : feu vert ecrit du PO au transfert vers Postmark, e-mails de connexion et de rappel.*
