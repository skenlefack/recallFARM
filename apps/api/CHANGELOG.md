# CHANGELOG de l'API RecallFarm

## Non publie — P1.4 codes de connexion par e-mail (branche feat/P1.4-otp-email, decision PO du 2026-12-06, D-12)

### Revue (relecture et securite)
- Production : simulateurs SMS et e-mail sans corps stocke ; `EMAIL_PROVIDER` autre que `connector` = codes par e-mail en leurre
  (erreur au demarrage, avertissement de `check-env.sh`).
- Code par e-mail seulement pour un compte `actif` ; meme travail dans tous les cas (deux compteurs, un tirage) ; cles des compteurs
  par adresse en HMAC poivre (JWT_ACCESS_SECRET, pas de poivre dedie dans la configuration).
- Repli `otp_email` complet dans la langue demandee ; « Ne le donnez a personne, meme a un agent RecallFarm. » ; defaut
  `OTP_EMAIL_PER_24H` = 6.
- `accounts:set-email` : adresse en clair en simulation (orthographe), `--operator` obligatoire avec `--execute` (consigne dans l'audit).
- `email.send` : `{{to}}`, `{{subject}}`, `{{text}}` exiges ; `retry` refuse sans `email.idempotent: true` ; journaux `EmailConnector`.
- `GET` des modeles de paiement : seuls les descripteurs avec `payment` sont listes (les modeles SMS et e-mail du repertoire non).

### A verifier avant la mise a jour
- Aucune migration (aucune contrainte sur `outbound_messages.channel` ; l'e-mail est journalise avec le numero du compte).
- Contrat 200 de `POST /v1/auth/otp/request` desormais documente (`OtpRequestView`, inchange a l'execution) ; `channel` facultatif.
- Pour envoyer vraiment : `POSTMARK_SERVER_TOKEN` dans `connectors.env`, bloc `connectors.postmark` + `routing.email` dans
  `providers.json`, `EMAIL_PROVIDER=connector` (docs/DEPLOIEMENT.md 8.1). Sans cela : simulateur, rien ne part.

### Nouveautes
- `POST /v1/auth/otp/request {phone, channel?: "sms" | "email"}` (defaut `sms`). `email` : code envoye a `users.email` du compte de ce
  numero ; sans compte, sans adresse valide ou au-dela de `OTP_EMAIL_PER_1H` (5) / `OTP_EMAIL_PER_24H` (6) par adresse : code leurre,
  rien envoye, reponse identique (jamais de 429 propre a l'adresse). Jamais le budget SMS des numeros sans compte. Limites IP / prefixe /
  numero communes aux deux canaux. Texte : modele de pack `otp_email` (canal `email`) s'il existe, sinon repli FR/EN dans le code.
- Canal `email` du connecteur generique (ADR-002) : `connectors.<id>.email.send` (meme moteur que `sms.send`), `email.from`,
  `routing.email`, `EMAIL_PROVIDER` (`simulator` | `connector`), `EMAIL_FROM`. Modele de reference `infra/providers/modeles/postmark.json`.
- `MessagingService.send({channel: 'email', email, subject, ...})` : journal `outbound_messages` comme un SMS (adresse jamais stockee,
  corps sensible jamais stocke hors simulateur), adresse masquee dans les journaux et dans les motifs des fournisseurs.
- Metriques : `rf_email_sent_total{provider,status}`, `rf_otp_codes_total{channel,outcome}` (`sent` | `decoy`), motifs `email_1h` et
  `email_24h` de `rf_otp_request_refusals_total` ; canal `email` dans `rf_outbound_queue_depth`.
- Commande `accounts:set-email --phone <E.164> --email <adresse> [--execute]` (simulation par defaut, unicite insensible a la casse,
  audit, sortie masquee) ; `node dist/scripts/set-email.js` dans l'image.
- Journal admin des messages : filtre `channel=email`, corps de `otp_email` masque comme `otp_sms`.

## Non publie — P1.2 motif des refus SMS (branche fix/P1.2-sms-motif-refus)

### A verifier avant la mise a jour
- Copier le nouveau bloc `sms.send.result` du modele `infra/providers/modeles/mboasms.json` dans le `providers.json`
  de production (`error_code` en liste, `error_message_paths`), puis redemarrer l'API. Sans cette copie, rien ne change.
- Aucune migration.

### Corrections
- Connecteur SMS/WhatsApp : `sms.send.result.error_code` accepte une liste de chemins (premier identifiant court) ; un 2xx
  refuse par `success` est journalise `http_200:<statut metier>` (ex. `http_200:FAILED`) au lieu de `http_200`. Les
  consommateurs existants (`deadline`, `timeout`, prefixe `http_<code>`) sont inchanges.
- Nouveau champ optionnel `sms.send.result.error_message_paths` : motif du fournisseur masque (secrets du connecteur,
  numeros, texte du message), une ligne, 200 caracteres au plus, journalise
  `<connecteur>: message <id> refuse (<error_code>) motif="..."` ; jamais stocke en base.

## Non publie — P1.4 BE-07 budget des SMS d'OTP (SEC-01 C01, branche fix/P1.4-be07-budget-otp)

### A verifier avant la mise a jour
- Nouvelles variables (toutes optionnelles, defauts du tableau SIG-L08 a L11 et L20) : `OTP_NEW_NUMBER_SMS_DAILY_CAP` (600),
  `OTP_REQ_PER_IP_1H` (10), `OTP_REQ_PER_IP_24H` (30), `OTP_REQ_PER_PREFIX_1H` (60), `OTP_REQ_PER_PREFIX_24H` (300).
  A relever avant une campagne (session de groupe derriere une meme IP, CGNAT) ; redemarrage de l'API.
- Les compteurs vivent dans Redis (`REDIS_URL`) : sans Redis (memoire du processus) le budget est par instance.

### Corrections de securite
- `POST /v1/auth/otp/request` : budget journalier des SMS vers les numeros SANS compte ; au-dela, code leurre stocke et MEME
  reponse `{ sent: true, retry_after_s: 60 }`, aucun SMS (aucune enumeration). Un compte existant ne consomme jamais ce budget.
- Limites par adresse IP (IPv4 entiere, IPv6 /64) et par prefixe (IPv4 /24, IPv6 /48), 429 `RATE_LIMITED` identique pour tous.
- Metriques `rf_otp_request_refusals_total{reason}` (ip_1h, ip_24h, prefix_1h, prefix_24h, new_number_budget), `rf_otp_new_number_sms_total`,
  `rf_otp_new_number_budget_cap` ; alertes `OtpNewNumberBudget80` et `OtpNewNumberBudgetExhausted`.

## Non publie — P1.3 integrations MboaSMS (branche feat/P1.3-integrations-mboasms)

### A verifier avant la mise a jour
- `timeout_ms` de `sms.send` et `whatsapp.send` <= 30 000 au pire, reprises et pauses comprises (et, en OAuth2,
  2 x (`auth.token_timeout_ms` + `timeout_ms`) par essai) : sinon l'API refuse de demarrer (docs/DEPLOIEMENT.md §5).

### Ajouts
- Modele de connecteur MboaSMS (`infra/providers/modeles/mboasms.json`), SMS sortants seulement.
- `sms.send.retry`, `unknown_http`, `result.error_code`, `result.segments`, `auth.token_timeout_ms` (ADR-002).
- Metriques `rf_sms_sent_total{status="pending"|"unknown"}` et `rf_notifications_deferred_total{source,outcome}`.
- Statut de journal `inconnu` (`outbound_messages.status`) : issue inconnue, jamais relancee, comptee dans le plafond
  journalier et le quota mensuel.

### Corrections
- `KvService.withLock` ne libere que son propre verrou (comparer-supprimer atomique).
- Passages planifies des rappels et de l'escalade des alertes bornes par leur verrou (echeance, coupe-circuit) ;
  etapes d'escalade marquees `en_cours` avant l'envoi et `done` juste apres ; un SMS groupe partage son issue avec
  tous les rappels du groupe.
