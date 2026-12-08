# ADR-002 — Connecteurs parametrables pour SMS, WhatsApp, USSD et mobile money

## Statut
ACCEPTE — 2026-11-10. Remplace la partie "un adaptateur par fournisseur" d'ADR-001.

## Contexte
Les decisions D-07 (agregateur SMS / paiement) et D-03 (code court USSD) bloquent P1.1, P1.2 et P1.6.
Le proprietaire du produit veut pouvoir brancher plus tard **n'importe quel agregateur** sans
nouveau developpement, comme les regles d'espece et de pays sont deja des packs.

## Decision
Un fournisseur est decrit par un **fichier JSON de connecteur**, pas par du code :
- requete sortante : URL, methode, format (json / formulaire), en-tetes, corps a gabarits `{{variable}}` ;
- authentification : aucune, bearer, basic, en-tete, parametre d'URL, OAuth2 client credentials (jeton mis en cache) ;
- lecture de la reponse par chemins (`data.id`), regle de succes (codes HTTP + champ metier) ;
- appels entrants (SMS recu, accuse de reception, etape USSD, resultat de paiement) : correspondance
  des champs, table de statuts, controle par secret partage ou signature HMAC SHA-256 / SHA-512 ;
- routage : quel connecteur pour `sms`, `whatsapp`, `ussd`, et pour chaque moyen de paiement du pack pays.

Les secrets ne sont jamais dans le fichier : `${env:NOM}` est lu dans l'environnement. Au demarrage,
la configuration est validee (structure + variables presentes) et l'API refuse de demarrer si elle est fausse.

Activation : `SMS_PROVIDER=connector`, `WHATSAPP_PROVIDER=connector`, `PAYMENT_PROVIDER=connector`,
avec `PROVIDERS_CONFIG_FILE=/chemin/providers.json` (ou `PROVIDERS_CONFIG` en JSON).
URL de rappel par connecteur : `/v1/connectors/<nom>/{sms,dlr,ussd,payment}`.

## Consequences
- Choisir un agregateur (D-07, D-03) devient une tache d'exploitation : ecrire son fichier a partir de
  sa documentation officielle, tester avec `POST /v1/admin/connectors/<nom>/test-sms`, puis router.
- Aucune dependance nouvelle (fetch natif de Node 22, crypto).
- Limites connues : pas de signature de requete sortante autre qu'OAuth2/bearer/basic (certains
  operateurs signent chaque requete : extension a prevoir) ; la liste des transactions du
  rapprochement est lue en une seule page ; les corps `text/plain` entrants ne sont pas lus.
- Le simulateur reste la valeur par defaut en developpement et en test.

## Complements P1.1 / P1.2 (2026-11-10, revue M5, M6, m3-m15)
Toujours sans code par fournisseur ni dependance nouvelle :
- **USSD** : `ussd.inbound.text_mode` = `cumulative` (`1*2*4821`) ou `last` (derniere saisie seule) ;
  l'etat de session est garde cote serveur (Redis si `REDIS_URL`, sinon table `ussd_sessions`,
  `session_ttl_s` = 180 s par defaut). Ecrans de `max_chars` (160) au plus, pagines par
  « 0. Suite » (`more`). Une relance identique de l'agregateur rejoue l'ecran sans refaire l'action.
  Reponse : prefixes texte libres (`continue_prefix`/`end_prefix`), ou gabarit JSON dont
  `{{continue}}` vaut `continue_values.continue`/`end` (`true`/`false`, `"CON"`/`"END"`, `"request"`/`"end"`...),
  en-tetes a gabarit (`Freeflow: FC/FB`).
- **Paiement** : operations facultatives `payment.status` (interrogation), `payment.refund`
  (remboursement, cle `{{refund_id}}` stable) et `payment.list` (transactions du jour pour le
  rapprochement). Paiement reste en attente : interrogations a N, 2N, 4N... minutes plafonnees,
  puis statut `a_verifier` visible de l'administration. Rapprochement quotidien stocke
  (`payment_reconciliations`). Checkout idempotent (`id` UUID v4 client ou `Idempotency-Key`).
- **Signatures entrantes** : `timestamp_header` + `tolerance_s` + `signed_payload`
  (`"{{timestamp}}.{{body}}"`) ; une signature n'est acceptee qu'une fois dans la fenetre (anti-rejeu).
- **Accuses de reception** : rattaches au connecteur et au canal (`/dlr?channel=whatsapp`), statut
  jamais en recul ; `{{message_id}}` = id de notre journal (cle d'idempotence chez l'agregateur).
- Apres la revue P1.1-P1.2-integrations : verrou par session USSD et ecran de fin rejoue (aucune
  action deux fois), requete de statut par notre reference, `{{refund_id}}` obligatoire,
  `http_map` et `refund_status` pour le remboursement (jamais de succes ni de refus par defaut),
  signature anti-rejeu liberee si le traitement echoue.
- Sources consultees : aucun agregateur n'est encore retenu (D-03, D-07). Les formats prevus
  couvrent les familles d'API publiques courantes (saisie USSD cumulee type « CON/END », saisie
  derniere etape avec indicateur de session `FC/FB` ou `request/end`, paiements push USSD avec
  requete de statut et remboursement). Les pages officielles de l'agregateur retenu seront citees ici
  lors de l'ecriture de son fichier de connecteur (voir docs/plan/questions.md).
- Les clients web et mobile proposent encore les deux moyens du pack CM en dur ; l'API accepte
  tout code de moyen present dans le pack pays (lecture dynamique via GET /plans a faire cote clients).

## Complement P1.3 - premier SMS reel : MboaSMS (2026-12-04)
- Source : documentation officielle https://mboasms.com/api-docs (lue le 2026-12-04) : envoi
  `POST /api/v1/developer/sms/send`, statut `GET /api/v1/developer/sms/requests/{requestId}`,
  en-tetes `X-API-Key` et `Idempotency-Key`, codes 200/202/400/401/402/403/409/429/500, encodage, limites.
- Le moteur savait deja : tableau JSON dans le corps (`["{{to}}"]`), chemins a index
  (`results.0.smsCount`), en-tete a gabarit (`Idempotency-Key: {{message_id}}`), 202 accepte
  (`success.http`), refus metier en 200 (`success.path`), `phone_format` e164.
- Ajouts generiques (aucun nom de fournisseur dans le code) : `sms.send.retry` (reprise immediate
  des 408/425/429/5xx et erreurs reseau, delai exponentiel plafonne ou `Retry-After` borne,
  **`{{message_id}}` exige dans ce qui est vraiment emis** ; une reprise ne double pas l'envoi
  **a condition que le fournisseur dedoublonne sur ce champ, a l'operateur de le verifier**),
  `unknown_http` (issue inconnue, ex. 409 sur une cle rejouee : journalise `inconnu`, jamais repris),
  `result.error_code` (`http_400:INVALID_PHONE_NUMBER`), `result.segments` (parts facturees, bornees) ;
  `SendResult.retryable` distingue echec temporaire et definitif, `SendResult.pending` marque un 202.
- Bornes de temps (revue P1.3 B1) : un envoi dure 30 s au plus (essais x `timeout_ms` + pauses,
  verifie au demarrage) ; un passage planifie ne commence plus d'envoi qui finirait apres son
  echeance (verrou 55 s - marge 5 s), et apres un 429/5xx d'un connecteur, plus de reprise immediate
  pour la suite du passage ; `withLock` ne libere que son propre verrou (comparer-supprimer atomique).
  En OAuth2, un essai compte 2 x (`auth.token_timeout_ms` + `timeout_ms`) (jeton, requete, puis sur un 401
  nouveau jeton et seconde requete), et le jeton respecte l'echeance restante. L'escalade des alertes suit
  les memes bornes ; chaque etape est sauvee `en_cours` avant l'envoi et `done` juste apres, et chaque canal
  d'un niveau n'est envoye que s'il n'a pas de ligne de journal (jamais perdu, jamais double).
- Modele : `infra/providers/modeles/mboasms.json`, sans `sms.inbound` ni `sms.dlr` (non documentes) et
  sans cout (credits sans devise). Relance differee, file morte et suivi `sms.status` : demandes du
  2026-12-04 (docs/plan/requests.md), questions Q-SMS-01 a Q-SMS-06.

## Complement du 2026-12-06 : canal e-mail (codes de connexion)
- Contexte : decision ecrite du PO du 2026-12-06 (« sms ou email ») : tant que le nom d'expediteur SMS
  n'est pas valide chez MboaSMS, les codes de connexion doivent pouvoir partir par e-mail.
- Decision : un canal `email` sur le meme moteur que `sms.send` (`connectors.<id>.email.send`,
  `email.from`, `routing.email`, variables `{{to}}`, `{{subject}}`, `{{text}}`, `{{from}}`,
  `{{message_id}}`, `result.error_code`, `result.error_message_paths`, `retry`, `unknown_http`).
  `segments`, `cost_minor`, `currency` sont refuses. Le code ne connait que « email » ; aucune
  dependance nouvelle (fetch natif, comme les autres connecteurs). `EMAIL_PROVIDER` = `simulator` |
  `connector`, expediteur `email.from` sinon `EMAIL_FROM`, controles au demarrage.
- Fournisseur de reference : Postmark (`infra/providers/modeles/postmark.json`). Pages officielles
  lues le 2026-12-06 : https://postmarkapp.com/developer/api/email-api (POST /email, champs, reponse
  `MessageID` / `ErrorCode` / `Message`) et https://postmarkapp.com/developer/api/overview (codes HTTP,
  corps d'erreur, en-tete `X-Postmark-Server-Token`, table des codes 10, 300, 406, 412, 413).
  Postmark ne documente aucune cle d'idempotence : le modele n'a pas de `retry` (notre id part dans
  `Metadata.message_id` pour la tracabilite seulement).
- Journal : `outbound_messages` sans migration (aucune contrainte sur `channel`) ; `recipient_phone`
  = numero du compte, l'adresse n'est jamais stockee ; adresses masquees dans les journaux et les
  motifs de refus.
