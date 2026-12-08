# D-12 — Code de connexion par e-mail (« sms ou email »)

- **Date** : 2026-12-06
- **Décideur** : propriétaire du produit (PO), décision écrite.
- **Statut** : validée. Mise en œuvre : branche `feat/P1.4-otp-email` (API) ; écran de connexion web en parallèle ; mobile demandé (M-OTP-EMAIL).

## Contexte
Les SMS de MboaSMS sont bloqués : le nom d'expéditeur « RecallFarm » n'est pas encore validé chez MboaSMS (réponse réelle :
`The Sender ID "RecallFarm" is not recognized as belonging to your company`). Sans SMS, personne ne reçoit de code de connexion.

Mots du PO : « passer par les notifications email en attendant que les SMS soient débloqués ; j'ai demandé de faire sms ou email ».

## Décision
1. **Les deux canaux restent proposés** : `POST /v1/auth/otp/request {phone, channel?: "sms" | "email"}`, `sms` par défaut. Le SMS n'est
   pas retiré : il redevient le canal principal dès que l'expéditeur est validé. La vérification (`/auth/otp/verify`, numéro + code) est la
   même pour les deux canaux.
2. **L'adresse est posée uniquement par la commande d'exploitation** `accounts:set-email` (simulation, puis `--execute --operator`, ligne
   d'audit, test de réception juste après ; docs/DEPLOIEMENT.md 8.1). Aucune route ne permet à un utilisateur de déclarer ou changer son
   adresse dans ce lot. Deux comptes `platform_admin` ont reçu une adresse par l'orchestrateur, sur demande écrite du PO.
3. **Plus tard (inscription P1.4)** : adresse saisie par l'utilisateur et **vérifiée par un code** envoyé à cette adresse, avec une colonne
   `users.email_verified_at` ; seul un e-mail vérifié pourra recevoir un code de connexion. Jusque-là, seules les adresses posées par
   l'exploitation sont utilisées.
4. Réponse identique dans tous les cas (sans compte, sans adresse, compte non actif, limite atteinte, canal non branché) : code leurre, rien
   n'est envoyé. Limites communes au SMS (IP, préfixe, numéro) plus une limite par adresse (`OTP_EMAIL_PER_1H` 5, `OTP_EMAIL_PER_24H` 6).

## Risque accepté
**La boîte mail devient un facteur de connexion complet** : qui contrôle la boîte d'un compte peut s'y connecter, sans le téléphone.
Recommandation : authentification à deux facteurs sur les boîtes mail des administrateurs (`platform_admin`), et adresses personnelles non
partagées. À revoir quand l'adresse vérifiée (point 3) et, si besoin, un second facteur pour les rôles d'administration arrivent.

## Sous-traitant et transfert
Les e-mails partent par **Postmark** (ActiveCampaign, États-Unis) : l'adresse du destinataire et le texte du message (le code) sont
transmis à un sous-traitant situé hors du Cameroun. Le transfert (registre des traitements, contrat de sous-traitance, information des
personnes au titre de la loi 2024/017) est **géré par le PO**. Côté technique : aucune autre donnée n'est envoyée (pas de nom, pas de
numéro), l'adresse n'est jamais stockée dans `outbound_messages` et n'apparaît que masquée dans les journaux.

## Références
- docs/adr/ADR-002-connecteurs-parametrables.md (complément du 2026-12-06 : canal e-mail, pages Postmark citées).
- infra/providers/modeles/postmark.json ; infra/providers/README.md (section E-mail).
- Exigence : EF-AUT-01 (connexion par code) ; traçabilité : docs/plan/tracabilite-mvp.md.
