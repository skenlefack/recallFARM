# Brancher un agregateur (SMS, WhatsApp, e-mail, USSD, mobile money)

Aucun code a ecrire : on decrit le fournisseur dans un fichier JSON (voir ADR-002).
Exemple complet et valide : `providers.example.json` (les fournisseurs y sont fictifs).

## Etapes
1. Lire la documentation officielle de l'agregateur (envoi SMS, SMS entrants, accuses de reception,
   USSD, collecte mobile money, webhooks, signature).
2. Copier `providers.example.json` en `providers.json` (hors du depot sur le serveur) et adapter :
   - `base_url`, `auth` : comment s'authentifier ;
   - `sms.send.body` : le corps attendu, avec les variables ci-dessous ;
   - `sms.send.result.ref` : ou se trouve l'identifiant du message dans la reponse ;
   - `sms.inbound`, `sms.dlr`, `ussd.inbound` : noms des champs que l'agregateur nous envoie ;
   - `payment.initiate` et `payment.webhook.status_map` : statuts de l'agregateur → `confirme`, `echoue`, `en_attente` ;
   - `inbound_auth` : secret ou signature que l'agregateur joint a ses appels (obligatoire pour le paiement).
3. Mettre les secrets dans `infra/providers/connectors.env` (`NOM=valeur`, `chmod 600`, hors depot ; `${env:NOM}` dans le fichier de descripteurs). **Pas dans `.env`** : l'API ne
   recoit plus `.env` (revue securite vague 7) mais une liste explicite de variables plus ce fichier ; `.env` contient des mots de passe d'exploitation (superutilisateur, Grafana...).
4. Dans `.env` : `PROVIDERS_CONFIG_FILE=/run/providers/providers.json`, `PUBLIC_API_URL=https://...`
   puis `SMS_PROVIDER=connector`, `EMAIL_PROVIDER=connector` et/ou `PAYMENT_PROVIDER=connector`.
5. Redemarrer l'API : si le fichier est faux, elle refuse de demarrer et liste les erreurs en francais.
6. Tester : `POST /v1/admin/connectors/<nom>/test-sms {"phone":"+237..."}` (administrateur plateforme).
7. Declarer chez l'agregateur les URL de rappel :
   `https://<api>/v1/connectors/<nom>/sms` · `/dlr` · `/ussd` · `/payment`.

## Variables disponibles dans les gabarits
| Canal | Variables |
|---|---|
| SMS / WhatsApp | `to` (au format `phone_format`), `to_e164`, `text`, `sender`, `segments`, `encoding` (gsm7/ucs2), `message_id` |
| E-mail (`email.send`) | `to` (adresse du destinataire), `subject`, `text` (texte brut), `from` (`email.from` du connecteur, sinon `EMAIL_FROM`), `message_id`, `stream` (flux du message selon son code de gabarit, `email.streams`) |
| Paiement | `payment_id`, `reference` (= payment_id), `amount_minor` (entier), `amount` (unite principale, texte), `currency`, `phone`, `phone_e164`, `method`, `description`, `callback_url`, `return_url` |
| Reponse USSD (`text` ou `json`, et `headers`) | `message`, `continue` (valeur de `continue_values`, par defaut `true`/`false` en JSON, `CON`/`END` en texte), `session_id` |
| Statut de paiement (`payment.status`) | `payment_id`, `reference`, `provider_ref`, `amount_minor`, `amount`, `currency`, `phone`, `phone_e164`, `method` |
| Remboursement (`payment.refund`, `payment.refund_status`) | les memes + `refund_id` (cle d'idempotence stable pour le paiement, **obligatoire** dans le gabarit), `reason` ; `refund_ref` pour `refund_status` |
| Liste du jour (`payment.list`) | `date` (AAAA-MM-JJ, fuseau du pays), `from`, `to` (UTC ISO 8601) |

`"{{amount_minor}}"` seul dans une valeur garde le type nombre ; `"x-{{amount}}"` produit du texte.
Montants : toujours en unite mineure ISO 4217 ; `amount` est calcule sans virgule flottante.
Cout d'un SMS : garde seulement avec sa devise (`sms.send.result.currency` ou `sms.cost.currency`).

## USSD
| Champ | Role | Defaut |
|---|---|---|
| `ussd.inbound.text_mode` | `cumulative` : l'agregateur envoie toute la saisie (`1*2*4821`) ; `last` : seulement la derniere | `cumulative` |
| `ussd.inbound.separator` | separateur de la saisie cumulee | `*` |
| `ussd.max_chars` | taille maximale d'un ecran ; au-dela, pages terminees par « 0. Suite » | 160 |
| `ussd.session_ttl_s` | duree de vie de la session cote serveur (Redis ou table `ussd_sessions`) | 180 |
| `ussd.more` | touche et libelle de la page suivante | `{"key":"0","label":"Suite"}` |
| `ussd.response` | `{"type":"text","continue_prefix":"CON ","end_prefix":"END "}` ou `{"type":"json","body":{...},"continue_values":{"continue":"request","end":"end"}}` ; `headers` facultatifs (ex. `{"Freeflow":"{{continue}}"}` avec `continue_values` `FC`/`FB`) | texte `CON `/`END ` |

Chaque parcours du menu demande au plus 3 ecrans de saisie (menu compris) avant le message de fin.
Les sauts d'une meme session sont traites un par un (verrou de session : Redis, sinon verrou
consultatif PostgreSQL). Apres l'ecran de fin, tout nouveau saut de la session renvoie cet ecran
sans refaire l'action ; une relance identique (saisie cumulee) aussi. Une etape interrompue entre
l'action et l'enregistrement n'est jamais rejouee (« Saisie deja recue »). L'apostrophe
typographique est remplacee par l'apostrophe droite (GSM-7).

## Paiement : operations facultatives
- `payment.status` : requete de statut. **Interroger par notre reference** (`{{reference}}`) quand
  l'agregateur le permet : un paiement dont l'initiation a expire n'a pas de `provider_ref`, et une
  requete qui en a besoin n'est pas envoyee (le paiement reste « non interrogeable », sans conclusion).
  Un paiement sans issue est interroge a partir de
  `PAYMENT_STATUS_AFTER_MIN` minutes (5), puis a N, 2N, 4N... minutes plafonnees a
  `PAYMENT_STATUS_BACKOFF_CAP_MIN` (60) ; apres `PAYMENT_STATUS_MAX_ATTEMPTS` (6) essais, il passe
  a `a_verifier` (liste : `GET /v1/admin/payments?status=a_verifier`). Une confirmation tardive
  l'active toujours. Sans `payment.status`, le paiement passe a `a_verifier` au meme rythme.
- `payment.refund` : `POST /v1/admin/payments/:id/refund {"reason": "..."}` (administrateur
  plateforme), journalise dans `audit_log`. `{{refund_id}}` est obligatoire (url, en-tete ou corps).
  Un seul appel a la fois : une seconde demande pendant l'appel ou pendant un remboursement en
  attente recoit 409 `PAY-REFUND-IN-PROGRESS`. L'issue se lit seulement comme le descripteur le dit :
  `result.status_map` sur le corps, puis `result.http_map` sur le code HTTP (ex. `{"409": "rembourse"}`
  pour « deja rembourse ») ; sinon un 2xx vaut `en_attente` et tout autre code est inconnu (jamais
  un succes ni un refus par defaut). En attente ou inconnu : `payment.refund_status` (facultatif)
  est interroge par la tache planifiee ; sans lui, le remboursement est marque `a_verifier`.
  Une relance apres une issue inconnue reutilise le meme `refund_id`.
- `payment.list` : transactions du jour pour le rapprochement quotidien (produit apres
  `PAYMENT_RECONCILE_AT`, 02:00 heure du pays, pour la veille ; `GET /v1/admin/payments/reconciliations`).
  Sans liste, chaque paiement du jour est verifie par `payment.status` ; sans les deux, le
  connecteur apparait dans `non_verifies`.
- Checkout : le client envoie `id` (UUID v4 qu'il cree) ou l'en-tete `Idempotency-Key` ; un double
  envoi renvoie le meme paiement sans second appel a l'agregateur.

## Appels entrants
- `inbound_auth` HMAC : ajouter de preference `timestamp_header` (secondes, millisecondes ou ISO 8601),
  `tolerance_s` (300) et `signed_payload` (ex. `"{{timestamp}}.{{body}}"`) : un appel trop ancien
  est refuse (401). Un appel signe deja traite recoit la reponse habituelle (200, meme accuse ou meme
  ecran USSD) sans etre retraite ; si le traitement a echoue, la signature est liberee et la relance
  de l'agregateur est traitee. Sans Redis, la memoire anti-rejeu est propre a chaque instance :
  suffisant pour le pilote mono-instance, `REDIS_URL` obligatoire au-dela (un saut USSD rejoue sur une
  autre instance ne serait pas reconnu). Sans horodatage, un rejeu reste possible ; paiements et
  accuses restent sans effet (idempotents).
- Un connecteur inconnu recoit le meme 401 qu'un mauvais secret.
- `/sms` et `/dlr` acceptent aussi GET (parametres d'URL). Les corps JSON et formulaire sont lus,
  pas `text/plain`. Accuses WhatsApp : `/dlr?channel=whatsapp` (format `whatsapp.dlr`) ; accuses e-mail :
  `/dlr?channel=email` (format `email.dlr`, voir la section E-mail), en **POST seulement** (GET : 404).
- `dlr.status` : un chemin, ou une liste de chemins lus dans l'ordre (la premiere valeur non vide compte, ex.
  `["Type", "RecordType"]`). Valeurs absentes de `status_map` : accuse recu (200), rien ecrit.
- Eviter `inbound_auth.type = "query"` : le secret finit dans les journaux du proxy.
- Production : nos jetons entrants (`inbound_auth.value` et `previous_value` des types `header` et `query`), une fois `${env:}` resolu,
  doivent faire 32 caracteres au moins, sinon l'API refuse de demarrer (message avec l'emplacement, jamais la valeur). Une cle HMAC
  (`secret`) plus courte, souvent imposee par le fournisseur, ne bloque pas : avertissement au demarrage
  (`cle HMAC entrante courte ... : connectors.<nom>.inbound_auth.secret`).
- Rotation d'un secret partage (`header` ou `query`) : `previous_value` (ex. `${env:NOM_PRECEDENT}`) est accepte en plus de `value`
  pendant la bascule, compare en temps constant ; le retirer une fois le fournisseur passe a la nouvelle valeur. Refuse pour HMAC.
- Accuse sans message correspondant (reference inconnue du connecteur et du canal) : 200 `applied: false` et une ligne
  `<connecteur>: accuse <canal> sans message correspondant (ref ..., statut ...)` dans les journaux.

## Modeles d'agregateurs (`modeles/`, ADR-017)
Pour les agregateurs de paiement configures dans l'administration (et non dans `providers.json`), un **modele** est un fichier JSON
de `infra/providers/modeles/`, valide par `docs/contracts/schemas/agregateur-modele.schema.json`. Il decrit : l'identite et la
version, les **hotes** autorises, les **champs** a saisir (`fields`, avec `kind: secret`, `min_length` et la variable `env`
admise), les chemins ou une reference de secret est permise (`secret_paths`) et le **descripteur** de depart. Ajouter CamPay ou un
autre agregateur = un fichier, sans code. Le fichier **ne contient jamais de valeur secrete**.

- **Propriete** : ce dossier est tenu par devops-sre (D-01) ; l'architecte ecrit le contrat, le contenu du modele NOKASH vient de lui.
  Un changement de descripteur passe par une demande ecrite (requests.md) puis une nouvelle `template.version`.
- **Chargement** : l'API lit `PAYMENT_TEMPLATES_DIR` (defaut `/run/providers/modeles`, monte en lecture seule par `docker-compose.yml`) ;
  `GET /v1/admin/payment-templates` les liste. Un modele invalide est refuse avec ses erreurs ; les autres restent disponibles.
- **Hotes** : les hotes d'un modele ne suffisent pas, l'hote doit aussi figurer dans `PAYMENT_ALLOWED_HOSTS` (`.env`) : deux verrous.
- **Secrets** : jusqu'a l'import, un modele peut referencer `${env:NOKASH_*}` (variables declarees dans `fields[].env`, lues dans
  `connectors.env`). Apres import dans le coffre chiffre : `${secret:}` seul, puis **purge** de `connectors.env`
  (`infra/scripts/purge-connectors-env.sh`, `docs/DEPLOIEMENT.md` 10.6, Q-PAY-19). La cle maitresse qui chiffre le coffre est un
  fichier hors depot (`PAYMENT_KEYRING_HOST_FILE`, `infra/scripts/payment-keyring.sh`, `docs/DEPLOIEMENT.md` 10.2).
- **`nokash.json`** : NOKASH (mobile money MTN/Orange et carte), un connecteur, une variante par moyen ; modes `integration` et
  `production` ; IPv4 sortante fixe declaree chez NOKASH en production (`docs/DEPLOIEMENT.md` 10.7). Ses `notes` listent les
  hypotheses a verifier sur reponses reelles (tache I-08, Q-PAY-16).
- **Verifier un modele** apres edition : `python -c "import json;json.load(open('infra/providers/modeles/<code>.json',encoding='utf-8'))"`
  pour la syntaxe, puis le test de contrat du schema (apps/api, I-06) pour la conformite.

## Envoi SMS : reprise et lecture de la reponse (`sms.send`)
- `retry` : `{"max_attempts": 3, "base_ms": 1000, "cap_ms": 2000}` = 3 essais au plus (2 reprises).
  Un echec temporaire (HTTP 408, 425, 429, 5xx, erreur reseau) est repris aussitot, apres `base_ms`,
  `2 x base_ms`... plafonnes a `cap_ms` (ou le `Retry-After` du fournisseur, borne par `cap_ms`),
  **avec le meme `{{message_id}}`**. L'API refuse de demarrer si la requete ne l'envoie pas vraiment
  (URL, en-tete, ou corps emis : un corps de GET ou de format `none` ne compte pas ; nom sensible a la
  casse). Une reprise ne double pas l'envoi **a condition que le fournisseur dedoublonne sur ce champ :
  a l'operateur de le verifier dans sa documentation**. Un delai depasse n'est pas repris aussitot (il
  a deja dure `timeout_ms`). Un refus definitif (autres 4xx, controle `success.path` en echec) n'est
  jamais repris ; le motif en texte libre d'un 200 refuse n'est pas journalise (seul `http_200`).
  Apres le dernier essai, le message reste `echoue` ; pas encore de relance differee ni de file morte
  (demande du 2026-12-04 dans docs/plan/requests.md).
- **Duree d'un envoi** : `essais x duree d'un essai + pauses` doit rester sous **30 s** (refus au
  demarrage sinon). Un essai dure `timeout_ms` (15 s par defaut, donc 1 essai seulement sans le
  reduire) ; avec OAuth2, `2 x (auth.token_timeout_ms + timeout_ms)` (jeton, requete, puis sur un 401
  nouveau jeton et seconde requete ; `token_timeout_ms` vaut 15 s par defaut). Le jeton et la requete
  sont aussi coupes au temps restant avant l'echeance de l'appelant.
- **Passages planifies** (rappels et escalade des alertes, verrou de 55 s) : un envoi ne commence que si
  un essai + 2 s de marge finissent avant l'echeance (50 s apres le debut du passage) ; le reste attend
  le passage suivant, sans ligne de journal. Si la garde du fournisseur arrete quand meme l'envoi, la
  ligne `en_file` est supprimee et le rappel repart au passage suivant. Apres un 429 ou un 5xx d'un
  connecteur, les messages suivants du meme passage n'ont plus de reprise immediate. Un rappel reporte
  par le dernier passage avant les heures calmes ou avant minuit ne part pas (son etape du plan est
  choisie par la date du jour) : compte `rf_notifications_deferred_total{outcome="lost"}` et journalise
  en erreur ; un report au jour suivant demanderait une marque persistante par rappel et etape (non fait).
  L'escalade n'a pas d'heures calmes : ses etapes reportees partent toujours au passage suivant.
- **Reprise apres un arret pendant l'envoi** (escalade des alertes) : une ligne restee `en_file` plus de
  35 s (budget d'envoi + 5 s, compte par l'horloge de la base) est reservee atomiquement puis renvoyee
  avec le meme id, donc le meme `{{message_id}}`. Ce renvoi n'est idempotent qu'avec un fournisseur qui
  dedoublonne sur `{{message_id}}`. Avec `SMS_PROVIDER=http` (HttpSmsProvider, sans cle) ou un connecteur
  qui n'envoie pas `{{message_id}}`, une alerte critique peut partir **en double** : c'est voulu, un double
  vaut mieux qu'une alerte critique perdue.
  `POST /v1/admin/connectors/<nom>/test-sms` suit la meme politique d'envoi : jusqu'a 30 s de reponse.
- **SMS groupe** (plusieurs rappels du meme jour pour un numero) : un seul SMS ; ses autres rappels sont
  journalises avec la meme issue (`envoye`, `inconnu`, `echoue`, delai depasse), reference du SMS ou
  `grouped`, pour qu'aucun second SMS ne parte au passage suivant.
- `unknown_http` : codes dont l'issue est inconnue (ex. `[409]` « cle d'idempotence deja utilisee » :
  le message a pu partir sous cette cle, donc peut-etre facture). Journalise `inconnu`, jamais repris,
  compte dans le plafond journalier **et dans le quota mensuel**, ni succes ni refus (metrique
  `rf_sms_sent_total{status="unknown"}`).
- `result.error_code` : chemin (ou liste de 1 a 10 chemins, lus dans l'ordre) du code d'erreur du
  fournisseur, garde apres le code HTTP (`http_400:INVALID_PHONE_NUMBER`) s'il s'agit d'un identifiant
  court (64 caracteres au plus, lettres, chiffres, `_.-`) ; le premier chemin qui en donne un gagne.
  Un 2xx refuse par `success` donne ainsi `http_200:FAILED` (statut metier) au lieu de `http_200`.
- `result.error_message_paths` (optionnel) : liste de 1 a 10 chemins du motif en texte libre d'un
  refus (ou d'une issue inconnue), lus dans l'ordre. Le premier texte trouve est masque (valeurs des
  `${env:}` du connecteur, texte du message, toute suite de 6 chiffres ou plus dont le numero), mis
  sur une ligne, coupe a 200 caracteres, puis journalise en avertissement
  `<connecteur>: message <id outbound_messages> refuse (<error_code>) motif="..."`. Il n'est **jamais
  stocke en base** (pas de colonne) ; sans ce champ, aucun motif libre n'est lu.
- `result.segments` : nombre de parts facturees selon le fournisseur (son decompte peut differer du
  notre : certains ramenent les accents a la lettre de base avant de compter). Ignore s'il depasse
  `max(10, 2 x notre decompte)`.
- Un `202` est un succes si `success.http` le liste ; il est journalise `envoye` avec la marque
  « en attente » (metrique `rf_sms_sent_total{status="pending"}`, avertissement dans les journaux) :
  son issue finale n'est pas suivie tant que `sms.status` n'existe pas. `success.path` + `equals`
  separent les statuts metier acceptes (ex. `ACCEPTED`, `PENDING`) d'un refus rendu en 200.
- Un gabarit invalide (variable inconnue, variable d'environnement absente) donne `echoue` /
  `template`, sans appel ni reprise.

## MboaSMS (Cameroun, SMS sortants seulement)
Modele : `modeles/mboasms.json` (bloc `descriptor` a copier sous `connectors.mboasms` de
`providers.json`, puis `"routing": {"sms": "mboasms"}`). Documentation officielle :
https://mboasms.com/api-docs (lue le 2026-12-04).

| Variable (`connectors.env`) | Role |
|---|---|
| `MBOASMS_API_KEY` | cle d'API de l'espace developpeur, envoyee en en-tete `X-API-Key` |

Etapes :
1. Creer le compte developpeur MboaSMS, acheter des credits, generer la cle d'API.
2. **Faire valider le nom d'expediteur `RecallFarm`** chez MboaSMS (sinon chaque envoi recoit 403).
   Un autre nom se met dans `sms.sender_id` du descripteur (Q-SMS-01).
3. `MBOASMS_API_KEY=...` dans `infra/providers/connectors.env` (`chmod 600`) ; jamais dans `.env`
   ni dans le depot.
4. `SMS_PROVIDER=connector`, redemarrer l'API (elle refuse de demarrer si la cle manque).
5. Premier essai **seulement avec l'accord ecrit du PO et sur son numero** : il n'y a pas de bac a
   sable, chaque essai est facture et part sur un vrai telephone.
   `POST /v1/admin/connectors/mboasms/test-sms`.

Ce que fait le descripteur : un numero par requete au format `+237...` (`phone_format: e164`),
en-tete `Idempotency-Key: {{message_id}}` (id de notre journal ; MboaSMS documente le dedoublonnage
sur cet en-tete), `202 PENDING` traite comme accepte en attente (credit reserve, verification en
cours), reference gardee = `requestId` (seule cle du statut
`GET /api/v1/developer/sms/requests/{requestId}`), parts facturees = `results.0.smsCount`.
400, 401, 402 (credits insuffisants) et 403 (expediteur non autorise) sont definitifs ; 409 (cle deja
utilisee) est une issue inconnue, non reprise ; 429 et 5xx : 3 essais au plus (2 reprises, apres 1 s
puis 2 s), 8 s par essai, soit 27 s au pire.
Motif d'un refus : `error_code` lit `error.code`, sinon `results.0.status`, sinon `status`
(`http_200:FAILED` pour un 200 refuse) ; le texte (`results.0.errorMessage`, `errorMessage`,
`error.details`, `message`) part dans les journaux de l'API, masque. Refus reel observe en production
(expediteur non valide) : HTTP 200, `status` null, `results` vide, motif dans `errorMessage`
(`The Sender ID "RecallFarm" is not recognized as belonging to your company...`) : journalise
`http_200` + ce motif. Diagnostic d'un echec :

```sql
-- lecture seule
SELECT id, queued_at, status, error_code, provider_ref
  FROM outbound_messages
 WHERE provider = 'mboasms' AND status IN ('echoue', 'inconnu')
 ORDER BY queued_at DESC LIMIT 50;
```

puis `docker compose logs api | grep "message <id> refuse"` pour le motif de cette ligne.

**Avant le routage en production** : un `202 PENDING` qui finit `FAILED` chez MboaSMS n'est pas vu
(le message reste `envoye`). Il faut soit le suivi `sms.status` (demande du 2026-12-04), soit
l'acceptation ecrite de ce risque par le PO (Q-SMS-07). La metrique
`rf_sms_sent_total{provider="mboasms",status="pending"}` en donne le volume.

Limites a connaitre :
- **Pas d'accuse de remise (DLR) ni de SMS entrants** documentes : pas de `sms.dlr` ni de
  `sms.inbound`, aucune URL de rappel a declarer. Un SMS reste `envoye` (jamais `delivre`) et les
  reponses « OK <code> » par SMS ne sont pas recues (passer par l'application ou l'USSD).
  Voir Q-SMS-03 et Q-SMS-04.
- `ACCEPTED` veut dire accepte par MboaSMS, pas remis au telephone (seul `DLVR`, visible dans
  l'historique des campagnes MboaSMS, confirme la remise).
- Cout en **credits**, sans devise : aucun cout n'est enregistre tant que le prix d'un credit n'est
  pas fixe (Q-SMS-02 ; ensuite `sms.cost` `{"per_segment_minor": <prix>, "currency": "<ISO 4217>"}`).
- Emojis, symbole euro et autres symboles sont supprimes par MboaSMS sans erreur ; les accents
  autres que francais sont ramenes a la lettre de base.
- Limites MboaSMS : 50 requetes/s (partagees avec l'OTP), 150 SMS/s.

## E-mail (`email.send`, codes de connexion, rappels)
Decision du PO du 2026-12-06 : tant que le SMS est bloque (nom d'expediteur non valide), les codes de
connexion peuvent partir par e-mail (`POST /v1/auth/otp/request {"phone": "+237...", "channel": "email"}`),
vers l'adresse `users.email` du compte de ce numero (donnee par `accounts:set-email`, voir
docs/DEPLOIEMENT.md). Le code ne connait que le canal « email », jamais un fournisseur.

- `connectors.<nom>.email.send` : meme modele que `sms.send` (`method`, `url`, `format`, `headers`,
  `body`, `success`, `result.ref`, `result.error_code`, `result.error_message_paths`, `retry`,
  `unknown_http`, `timeout_ms`, budget de 30 s). `result.segments`, `cost_minor` et `currency` sont
  refuses (sans objet). `{{to}}`, `{{subject}}` et `{{text}}` doivent figurer dans ce qui est envoye. Une reprise
  (`retry`) exige `"idempotent": true` sur `email` (le fournisseur dedoublonne sur `{{message_id}}`, a verifier dans sa
  documentation) et `{{message_id}}` dans ce qui est envoye.
- `connectors.<nom>.email.from` : adresse simple de l'expediteur (sinon `EMAIL_FROM`) ; l'API refuse
  de demarrer avec `EMAIL_PROVIDER=connector` sans `routing.email`, sans canal `email` ou sans expediteur.
- `routing.email` : nom du connecteur. Puis `EMAIL_PROVIDER=connector` dans `.env`.
- Production : avec `EMAIL_PROVIDER` autre que `connector`, aucun e-mail ne part et les codes demandes par e-mail sont des
  leurres (erreur au demarrage) ; le simulateur ne stocke jamais de corps en production.
- Journal : `outbound_messages` (canal `email`, `recipient_phone` = numero du compte ; l'adresse n'est
  jamais stockee ; corps d'un code jamais stocke hors simulateur). Journaux : adresse masquee
  (`s***@g***.com`), y compris dans le motif d'un refus. Metrique `rf_email_sent_total{provider,status}`.
- `connectors.<nom>.email.streams` (D-14, IN-EM-01) : flux du message selon son code de gabarit, envoye en `{{stream}}`.
  `default` (obligatoire) et `by_template` (`{ "<code de gabarit>": "<flux>" }`) ; valeur litterale ou `${env:NOM}` (1 a 100
  caracteres). Un code non liste prend `default`. `{{stream}}` sans `streams`, ou `streams` sans `{{stream}}` dans ce qui est
  envoye : refus au demarrage. Variable absente au moment d'un envoi : rien ne part, ligne `echoue` (`template`). Les codes sont
  des codes de message generiques (`rappel_email`, `alerte`, `otp_email`, `auth_password_reset`...), jamais un pays.
- `connectors.<nom>.email.bounce_codes` (Q-D14-IN-02) : codes de refus a l'envoi, tels que journalises (`http_<statut>` ou
  `http_<statut>:<code>`), qui veulent dire « adresse morte ou desactivee » : la ligne est `rebondi` (pas `echoue`), jamais reprise.
- `connectors.<nom>.email.dlr` (D-14, IN-EM-01) : accuses e-mail sur `POST /v1/connectors/<nom>/dlr?channel=email` (`ref`,
  `status` chemin ou liste, `status_map`, `error`). Statuts : `delivre`, `echoue`, `envoye` et **`rebondi`** (rebond definitif ou
  plainte : l'adresse cesse d'etre utilisable 30 jours, `docs/contracts/rappels-email.spec.json` `contact.usable_email`) ;
  `rebondi` est refuse pour les SMS et WhatsApp. `inbound_auth` obligatoire. Statut ecrit sur la ligne du meme connecteur, du canal
  `email`, dont `provider_ref` (ou notre identifiant) vaut `ref` ; jamais de recul : `rebondi` est final et peut suivre `delivre`
  (un rebond ou une plainte arrive parfois apres la remise), `delivre` est final sinon, un accuse identique est sans effet.
  `error_code` d'un echec ou d'un rebond : valeur lue a `error` (ex. `HardBounce`), sinon `non_delivre` / `rebond`.

### Postmark
Modele : `modeles/postmark.json` 1.1.0 (bloc `descriptor` a copier sous `connectors.postmark`, puis
`"routing": {"email": "postmark"}` ; `providers.example.json` porte le meme bloc, un test le verifie). Documentation officielle lue
le 2026-12-06 : https://postmarkapp.com/developer/api/email-api et https://postmarkapp.com/developer/api/overview ; le 2026-12-08
(IN-EM-01) : https://postmarkapp.com/developer/webhooks/webhooks-overview, .../webhooks/delivery-webhook, .../webhooks/bounce-webhook,
.../webhooks/spam-complaint-webhook, https://postmarkapp.com/developer/api/bounce-api, .../api/webhooks-api, .../api/message-streams-api.

- Variables (toutes dans `connectors.env`, jamais dans `.env` ni dans le depot) : `POSTMARK_SERVER_TOKEN` (jeton de serveur),
  `POSTMARK_WEBHOOK_TOKEN` (jeton des webhooks, `openssl rand -hex 32`), `POSTMARK_REMINDER_STREAM` (ID du flux des rappels, ex.
  `rappels` ; pas un secret). L'API refuse de demarrer si l'une manque (nom de la variable seulement).
- `POST https://api.postmarkapp.com/email`, en-tetes `Accept: application/json` et
  `X-Postmark-Server-Token: ${env:POSTMARK_SERVER_TOKEN}` (jeton dans `connectors.env`, jamais ici).
- Corps : `From`, `To`, `Subject`, `TextBody`, `MessageStream: "{{stream}}"`, `TrackLinks: "None"` (liens non reecrits : les liens de mot de passe portent leur jeton dans le fragment), `Metadata.message_id`
  (notre identifiant de message, pour retrouver un envoi dans l'activite Postmark et dans les webhooks).
- **Flux separes** (revue M-3) : `streams.default` = `outbound` (codes et liens de connexion, ADR-020) ; `rappel_email`,
  `alerte`, et depuis le modele 1.2.0 (P1.4 vague 3, demande BB-04) les avis de compte `trial_notice`, `read_only_notice` et le preavis
  de purge `purge_notice_email` partent sur `${env:POSTMARK_REMINDER_STREAM}`. Un pic ou un taux de rebond des rappels ne degrade pas la delivrabilite
  des liens de connexion. Le flux des rappels doit exister chez Postmark (type **Transactional**) avant le premier rappel, sinon
  Postmark refuse l'envoi (ligne `echoue`, code `http_422:...`). Un nouveau gabarit de rappel ou d'alerte s'ajoute dans
  `by_template` (sinon il part sur `outbound`).
- **Webhooks** : Postmark ne signe pas ses appels (ni HMAC ni horodatage). Chaque webhook porte un en-tete personnalise
  `X-RecallFarm-Webhook-Token: <POSTMARK_WEBHOOK_TOKEN>`, compare en temps constant (`inbound_auth` `header`) ; HTTPS seulement.
  Un webhook par flux : declarer la meme URL `https://<api>/v1/connectors/postmark/dlr?channel=email` sur le flux des rappels
  ET sur `outbound`, declencheurs `Delivery`, `Bounce`, `SpamComplaint` (pas `Open`, `Click`, `SubscriptionChange`). Un rejeu ne
  change rien (statut jamais en recul). Postmark retente apres 5xx, 408, 429 ou erreur reseau (1, 5, 10, 10, 10, 15 min) ; un 401
  (mauvais jeton) n'est jamais retente : surveiller `appel entrant refuse (secret)` dans les journaux apres une rotation du jeton.
- Correspondance des statuts (`status` = `Type` puis `RecordType`, `error` = `Type`, `ref` = `MessageID`) :
  `Delivery` -> `delivre` ; `HardBounce`, `BadEmailAddress`, `SpamComplaint`, `ManuallyDeactivated` -> `rebondi` ;
  `SoftBounce`, `Blocked`, `DMARCPolicy`, `SMTPApiError`, `TemplateRenderingFailed` -> `echoue` (repli SMS du meme jour permis par
  l'ordonnanceur). Non listes, donc ignores (accuse 200, rien ecrit, aucun repli) : `Transient` et `DnsError` (temporaires :
  Postmark peut encore remettre le message, un SMS de repli ferait doublon), `AutoResponder`, `Unknown`, `Unsubscribe`,
  `Subscribe` et les autres types de la table des rebonds.
- Succes : HTTP 200 **et** `ErrorCode` = 0 ; reference `MessageID`. Refus : `http_<code>:<ErrorCode>`
  (`http_422:300` adresse ou contenu invalide, `http_422:406` destinataire desactive, `http_422:412`
  compte en attente d'approbation : seuls les destinataires du domaine de l'expediteur passent,
  `http_401:10` jeton invalide) ; motif `Message`, masque, dans les journaux. `http_422:406` est un rebond (`bounce_codes`) : ligne `rebondi`.
- Postmark ne documente **aucune cle d'idempotence** : pas de `retry` (un 429 ou un 5xx est un echec
  temporaire, l'utilisateur redemande un code). 10 s par envoi.
- Expediteur `no-reply@recallfarm.com` : signature d'expediteur ou domaine a confirmer chez Postmark.
- Hote sortant : `api.postmarkapp.com`. Les connecteurs fichier (ADR-002) n'ont pas de liste d'hotes
  sortants (`PAYMENT_ALLOWED_HOSTS` ne vaut que pour les agregateurs de paiement en base) ; si un
  pare-feu sortant filtre le serveur, y ouvrir cet hote en 443.
