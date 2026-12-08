# ADR-021 — Rappels par e-mail d'abord, SMS en secours

## Statut
PROPOSE — 2026-12-08 (architecte). Decision PO : `docs/plan/decisions/D-14-rappels-email-prioritaire.md`. Contrat :
`docs/contracts/rappels-email.spec.json` 1.0.0, schemas `pack-objet-plan-rappels` et `pack-objet-gabarit-message`, regle 6 de
`packages/params/ENGINES.md` §2, vecteurs `packages/params/vectors/reminders.json` groupe `delivery_plan`, tests
`tests/contract/rappels-email/`. Lot : `docs/plan/lots/P1.4-email.md`.

## Contexte
Postmark est approuve (D-14). Les rappels ne partent que par `app`, `sms`, `whatsapp` ; le SMS coute et l'expediteur MboaSMS
n'est pas valide (D-12). Le PO veut l'e-mail d'abord, le SMS en secours, vers des adresses verifiees seulement, pour tous.
Volumetrie (dossier 15) : 1 M de rappels/an, jusqu'a 3 envois externes par rappel. Ecart trouve en specifiant : la regle 6 differe
deja entre TS et Dart (fonction exigee par `whatsapp`, tri et doublons des decalages) sans qu'un vecteur le voie.

## Options
1. E-mail en plus du SMS : simple, mais ne baisse pas le cout SMS et double les messages.
2. Ordre e-mail > SMS ecrit dans le code : contraire a la regle « aucun pays dans le code » (un autre pays peut preferer WhatsApp).
3. **Ordre de priorite dans le pack (`reminder_plan.channel_priority`), choix du premier canal permis par le moteur partage,
   repli decide par l'ordonnanceur selon l'issue reelle de l'envoi.**

## Decision
Option 3.
- Moteur (TS et Dart, pur) : `notificationPlan(plan, due_date, entitlements, contact)` rend pour chaque decalage `channels`
  (ce qui part d'abord : `app` puis le premier canal externe permis selon la priorite) et `fallback` (les suivants). `email`
  est permis si l'adresse est verifiee, sans fonction ; `sms` exige `rappels_sms`, `whatsapp` `rappels_whatsapp`. Sans
  `channel_priority`, comportement anterieur : les vecteurs existants ne changent pas.
- Ordonnanceur (serveur) : repli seulement si les envois deja tentes de l'entree sont `echoue` ou `rebondi` le meme jour local ;
  jamais apres un statut `inconnu` (Postmark n'a pas de cle d'idempotence) ; une ligne `outbound_messages` au plus par
  (rappel, decalage, canal). Adresse utilisable = verifiee et sans rebond depuis 30 jours.
- Base legale et transfert (D-14 points 4 et 5, PO 2026-12-08) : le consentement aux rappels (`messages_sms`, T-03) couvre l'e-mail ; il est verifie par l'ordonnanceur a chaque envoi sur TOUS les canaux externes des rappels (e-mail, SMS, WhatsApp), pas par le moteur (etat juridique revocable ; vecteurs inchanges ; le mobile l'affiche a part) ; l'appliquer coupe des SMS qui partent aujourd'hui sans consentement verifie : mise en service apres le decompte montre au PO et sa decision (Q-D14-04). Alerte critique : hypothese d'interet legitime, meme regle pour l'e-mail et le SMS (SEC-EM-01) ; feu vert ecrit du PO au transfert vers Postmark (connexion et rappels). Registre T-03, libelle du consentement et politique de confidentialite mis a jour (SEC-EM-01).
- Plafond `max_email_per_day` dans le plan du pack (au-dela : canal suivant) et flux Postmark « rappels » separe du flux des e-mails d'authentification.
- Pack : `pays.CM` 1.5.0 (le plan et les gabarits `rappel_sms` y vivent deja) : `email` dans les canaux, priorite
  `["email", "sms"]`, gabarits `rappel_email` fr et en. `global.core` inchange.
- Alertes critiques (Q-D14-01, TRANCHEE par le PO le 2026-12-08) : `push` + **tous** les canaux externes permis **en meme temps**, sans repli : e-mail si l'adresse est utilisable, SMS si permis par les droits et le pays comme aujourd'hui ; journal et idempotence par (`alert_event_id`, canal). La chaine de repli (`channel_priority`, `fallback`) ne vaut que pour les rappels.

## Consequences
- Cout SMS en baisse ; jusqu'a ~330 000 e-mails/mois a pleine adoption (4 decalages par rappel, borne par `max_email_per_day` ; palier Postmark : Q-D14-03).
- Un echec ou un rebond connu apres le debut des heures calmes ne declenche pas de SMS : risque accepte, le decalage suivant prend le relais ; metrique `repli_perdu` et alerte de rebond a 5 %.
- Changer `reminder_plan` recalcule les rappels ouverts (ADR-007, Q-ESSAI-MP-02) ; l'ordonnanceur relit le plan a chaque envoi.
- Parite : l'ecart TS/Dart de la regle 6 est tranche par le texte et couvert par 11 vecteurs ; MP-EM-01 aligne les deux moteurs.
- Une migration reversible ajoute l'index de recherche du dernier rebond par compte (DI-EM-01).
