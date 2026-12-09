# D-14 — Rappels par e-mail, prioritaires sur le SMS (PO, 2026-12-08)

## Constat
- Postmark est approuve : le 2026-12-08, deux e-mails vers des adresses gmail.com sont « Delivered » (fiche Postmark lue en
  lecture seule ; le 2026-12-06, un envoi vers gmail.com avait ete refuse, erreur 412, compte en attente). Aucune configuration
  d'envoi par Infomaniak n'est necessaire.
- Aujourd'hui les rappels ne partent jamais par e-mail : le plan d'envoi (`reminder_plan` du pack pays, moteur regle 6) ne
  connait que `app`, `sms`, `whatsapp`.

## Decision du PO
1. **E-mail d'abord, SMS en secours** : si le compte a une adresse utilisable, le rappel part par e-mail (en plus de la
   notification dans l'application) ; le SMS ne part que s'il n'y a pas d'adresse utilisable ou si l'e-mail a echoue.
2. **Adresses verifiees seulement** (`users.email_verified_at` non nul), comme pour les SMS vers un numero non prouve
   (Q-MDP-01) : aucun rappel par e-mail vers une adresse jamais confirmee.
3. **Pour tous** : l'e-mail n'est pas reserve a une formule payante (pas de fonction `rappels_email` exigee).
4. **Base legale (PO, 2026-12-08)** : le consentement aux rappels couvre l'e-mail. Le consentement existant aux rappels
   (portee `messages_sms`, traitement T-03 du registre `apps/api/src/users/data-registry.ts`) est elargi a tous les canaux de
   rappel, e-mail compris. Aucun rappel par e-mail sans ce consentement accorde (en plus de l'adresse verifiee). Le code de
   portee `messages_sms` est garde (aucune migration) ; son libelle, le registre T-03 et la politique de confidentialite sont
   mis a jour (lot P1.4-email, SEC-EM-01) ; re-information des eleveurs ayant deja consenti : avis demande a
   securite-conformite (requests.md).
5. **Transfert vers Postmark (Etats-Unis) (PO, 2026-12-08)** : feu vert ecrit du PO au transfert des adresses e-mail et du
   texte des messages vers Postmark, pour les e-mails de connexion (liens d'ADR-020) ET de rappel. Leve la reserve de D-11
   point 14. A mentionner dans la politique de confidentialite (SEC-02).

## A specifier (architecte) puis livrer
- Regle 6 du moteur (TS et Dart, vecteurs, CHANGELOG des vecteurs) et schema de `reminder_plan` : canal `email`, ordre de
  priorite, repli SMS ; le code ne connait aucun pays (l'ordre vient du pack).
- Ordonnanceur des rappels et alertes : choix du canal a l'envoi selon l'adresse verifiee et l'issue de l'e-mail
  (echoue / rebondi -> SMS si permis), gabarits `rappel_email` (fr, en) dans les packs, journal `outbound_messages`.
- Autres notifications (avis de fin d'essai, preavis de purge) : meme priorite si le contrat le permet.

## Complement (PO, 2026-12-08, Q-SEC-EM-01)
Le feu vert du transfert vers Postmark (point 5) couvre aussi les e-mails d'alerte grave et les avis de fin d'essai.

## Complement (PO, 2026-12-08, Q-D14-02)
Le preavis de suppression des comptes Decouverte (D-11 point 10) part par SMS ET par e-mail, en plus du message dans l'application.
