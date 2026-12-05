# CHANGELOG de l'API RecallFarm

## Non publie — P1.4 inscription et essai, DI-01 (branche feat/P1.4-donnees)

### A verifier avant la mise a jour
- Migration `1761500000023` : elle s'arrete (message avec identifiants seulement, rien modifie) si deux comptes actifs partagent la meme
  adresse e-mail a la casse pres. Lancer avant le deploiement la requete `EMAIL_DUPLICATES_SQL` (`apps/api/src/database/email-duplicates.ts`) ;
  resolution par le support avec l'accord du proprietaire du produit.

### Ajouts
- `1761500000023` : `users.email_verified_at`, index unique `users_email_lower_uq` (`lower(email)`, comptes actifs), `subscriptions.trial_code`
  (+ CHECK pour `status = 'essai'`), index partiel `subscriptions_trial_expires_idx`.
- `1761500000024` : tables serveur `trial_grants` (empreintes HMAC + `hash_key_id`), `signup_requests`, `outbound_emails`,
  `account_purge_runs`, `account_purge_items` ; entites `entities/signup-trial.ts`.
- Retour (down) sans perte : colonnes et tables sont copiees ou deplacees vers le schema `rf_backup_trial`, reprises par le up suivant.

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
