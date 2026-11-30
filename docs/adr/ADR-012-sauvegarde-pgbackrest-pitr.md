# ADR-012 — Sauvegarde PostgreSQL : pgBackRest (archivage continu des WAL + PITR) et pg_dump chiffre en seconde couche

Statut : ACCEPTE (decision de l'orchestrateur sur delegation du proprietaire du produit, 2026-11-29, Q-OBS-04)

## Contexte
Dossier 15 §2 et §7 : RPO 1 h, RTO 4 h, conservation 35 jours, copie chiffree dans une autre zone, test de
restauration. Un `pg_dump` quotidien donne un RPO de 24 h : insuffisant. Il faut l'archivage continu des WAL et la
restauration a un instant donne (PITR), avec un depot hors de la VM.

## Decision
- **pgBackRest** : archivage des WAL (`archive_command`, `archive_timeout=60` -> RPO cible <= 5 min), sauvegarde complete
  hebdomadaire + differentielle quotidienne, `verify`, retention 35 jours en temps, restauration `--type=time`.
- Depot sur **stockage objet S3 compatible hors de la VM**, chiffre **aes-256-cbc** par pgBackRest (phrase `PITR_CIPHER_PASS`,
  au coffre). Fournisseur interchangeable par variables : `PITR_S3_ENDPOINT/BUCKET/REGION/KEY/KEY_SECRET` (Infomaniak en
  provisoire, D-01).
- Configuration **uniquement par variables `PGBACKREST_*`** (aucun fichier de configuration, aucun secret dans l'image
  ni le depot).
- Image `infra/postgres/Dockerfile` (postgis 16-3.5 epinglee par condensat + pgBackRest 2.59 + jq) ; sidecar `pgbackrest` qui planifie
  les sauvegardes et ecrit des metriques (alertes `PitrArchiveFailing`, `PitrBackupStale`). Activation :
  `docker compose -f docker-compose.yml -f docker-compose.pitr.yml up -d --build`.
- On **garde** le `pg_dump` quotidien chiffre (`backup.sh`) comme seconde couche logique : il survit a une corruption
  logique propagee dans les WAL et se restaure sans meme version de moteur.

## pgBackRest plutot que WAL-G
Pas d'argument fort pour WAL-G : pgBackRest offre nativement `verify`, la retention en temps, la restauration
differentielle et `--delta`, et une documentation PITR mature ; son chiffrement du depot est integre. WAL-G est plus
leger a deployer (binaire unique, `archive_command` plus court) mais n'a ni `verify` equivalent ni planification de
retention aussi fine. Les deux sont open source (MIT).

## Alternatives ecartees
- Sauvegardes de base + WAL copies a la main (rclone) : pas de verification ni de retention coherente.
- Replication en continu vers un second serveur : bon pour la disponibilite, ne protege pas d'une suppression accidentelle.
- `pg_basebackup` + `archive_command=cp` : memes manques, plus de scripts a maintenir.

## Image de base : montee vers postgis 16-3.5 epinglee par condensat (Q-OBS-05, decision orchestrateur 2026-11-30)
- `postgis/postgis:16-3.4` n'est plus construit depuis 2024-10-14 (PostgreSQL 16.4, PostGIS 3.4.3, Debian 11). La production
  passe a **`postgis/postgis:16-3.5@sha256:94146ac3...`** (PostgreSQL 16.9, PostGIS 3.5.2), **epinglee par condensat** dans
  `docker-compose.yml`, `infra/postgres/Dockerfile`, `ephemeral-pg.sh` et les workflows : aucune derive silencieuse. Mise a jour
  future : `docker pull`, reporter le nouveau condensat aux 5 endroits, rejouer `test-image-upgrade.sh`.
- **Mesure** (`bash infra/scripts/test-image-upgrade.sh`) : la glibc est **identique (2.31) entre 16-3.4 et 16-3.5** (les deux sont
  encore Debian 11) : la collation n'est pas touchee (`datcollversion 2.31 -> 2.31`), **aucun REINDEX n'est necessaire** pour cette
  montee. Un futur passage a une base Debian 12 (glibc 2.36) l'exigera : le script le detecte (comparaison des versions de
  glibc) et lance `REINDEX DATABASE` + `ALTER DATABASE ... REFRESH COLLATION VERSION`.
- **Plan de montee en production** : (1) sauvegarde complete (6.1/6.2) et `make restore-verify` sur la nouvelle image ;
  (2) `docker compose pull`/`up -d postgres` avec le nouveau condensat (meme volume : meme version majeure 16, pas de
  `pg_upgrade`) ; (3) `ALTER EXTENSION postgis UPDATE;` (et `SELECT postgis_extensions_upgrade();` si les extensions topology/tiger
  sont presentes) ; (4) comparer `SELECT datcollversion, pg_database_collation_actual_version(oid) FROM pg_database` : s'ils
  different, `REINDEX DATABASE recallfarm;` puis `ALTER DATABASE recallfarm REFRESH COLLATION VERSION;` ; (5) controler
  `GET /v1/ready`, un compte de test, une requete geographique.
- **Plan de retour** : le volume des donnees, une fois `ALTER EXTENSION postgis UPDATE` passe, ne se rouvre PAS avec l'ancienne
  image (l'extension est en 3.5.2). Le retour se fait **par restauration** : arreter, recreer un volume vierge avec l'ancienne
  image (condensat precedent conserve dans l'historique git), restaurer le dump chiffre pris a l'etape (1) (6.4) ou le PITR
  `--type=time` a l'instant precedant l'etape (3) (6.3). Avant l'etape (3) le retour est trivial (rouvrir l'ancien condensat).
  Donc : ne passer l'etape (3) qu'apres validation des etapes (1) et (2) en recette.
- Debian 11 est en fin de vie : l'image 16-3.5 est encore bullseye (pas de variante Debian 12 publiee pour ce tag). Le Dockerfile PITR
  **suit la distribution reelle** : depots archives seulement si bullseye, depots standard sinon.

## Consequences
- Une dependance (pgBackRest) et un compte S3 a provisionner ; le depot est illisible sans `PITR_CIPHER_PASS`.
- **Image de base** : voir la section ci-dessus ; sur bullseye, Debian 11 n'a que pgBackRest 2.33 (ne gere pas PostgreSQL 16) : le
  Dockerfile ajoute les archives officielles (cle PGDG verifiee par son empreinte B97B0AFC...) puis supprime curl et gnupg.
- `docker-compose.pitr.yml` remplace `command` du service postgres : avec le surcharge Infomaniak, le lister en dernier.
- L'archivage actif ajoute des ecritures S3 (un segment WAL de 16 Mo au plus par minute d'activite) : surveiller
  la bande passante sortante du serveur au pilote (2G/3G cote eleveur, pas cote serveur).
- Un depot S3 inaccessible fait gonfler `pg_wal` sur le disque de la base : alerte `PitrArchiveFailing` + `DiskUsageHigh`.
- Preuve : `infra/scripts/test-pitr.sh` (postgis + pgBackRest + MinIO TLS jetable, perte totale du volume, PITR).

## Risques suivis (contre-revue v11-2), avec proposition
- **N19 charge S3** : `verify` ne relit plus que le dernier jeu, un seul `info` par decision (10 min), l'etat d'archivage est lu
  localement chaque minute. Reste : surveiller le nombre d'appels S3 au pilote ; proposition : `archive-async` + `spool-path` si la
  latence S3 devient un goulot.
- **N21 / M-A2 secrets dans l'environnement de postgres et API en superutilisateur : TRAITE.** Les secrets du depot passent par un fichier
  (`PITR_SECRETS_FILE`) et l'API ne se connecte plus en superutilisateur : voir la section « Role applicatif » ci-dessous. Reste : bucket S3 avec
  versionnage ou object lock et cle sans droit de suppression (fournisseur).
- **N23 chaine d'approvisionnement du Dockerfile** : cle PGDG verifiee par son empreinte ; `Check-Valid-Until=false` reste
  necessaire tant que l'image est bullseye (archives figees). Disparait avec une base Debian 12.
- **R7 correctifs de securite PostgreSQL** : 16-3.5 apporte PostgreSQL 16.9 alors que l'archive PGDG bullseye va jusqu'a 16.15 : des
  versions mineures de correctifs manquent encore. Au registre des risques ; Trivy le signalera. Proposition : l'image maison ci-dessous.
- **A1 sequence de synchro apres restauration (RG-SYN-01)** : toute restauration (dump, PITR, retour arriere d'image) fait reculer
  `sync_version_seq` ; un appareil ayant deja tire des versions plus hautes que le point restaure sauterait les nouvelles ecritures.
  Regle : api, worker et gateway arretes pendant toute la fenetre ; apres restauration, `infra/scripts/post-restore-sync-seq.sh`
  (`setval('sync_version_seq', GREATEST(last_value, SYNC_SEQ_MIN) + SYNC_SEQ_MARGIN)`, marge 10^9 par defaut) AVANT de redemarrer ;
  a defaut, forcer un pull complet des appareils. Teste dans `test-backup-restore.sh`. Voir DEPLOIEMENT 6.3, 6.4, 6.5.

## Suite prevue (a faire au plus tard au lot suivant, et AVANT toute donnee reelle ; pas dans ce lot)
Image maison **`FROM postgres:16-bookworm` epinglee par condensat**, avec PostGIS de PGDG, pgBackRest et jq, et sa propre ADR :
base Debian 12 maintenue (correctifs PostgreSQL a jour, plus de sources d'archive). De preference lors du **demenagement vers
l'hebergement camerounais** : la migration se fait alors par **restauration logique** (dump/restore sur un volume neuf), donc sans
`REINDEX` ni collation heritee de Debian 11 (glibc 2.31 -> 2.36 sinon). Remplace `postgis/postgis:16-3.5`.

## Role applicatif sans superutilisateur (revue v7-audit M-A2)
**Constat** : l'API se connectait en superutilisateur proprietaire des tables ; `DISABLE TRIGGER` et `SET session_replication_role = replica` contournaient donc les
triggers et le journal d'audit, et un superutilisateur SQL lit les fichiers du serveur (`pg_read_file`, `COPY ... PROGRAM`), donc les secrets de pgBackRest.
**Decision** : deux roles distincts. `rf_owner` (proprietaire, DDL) joue les migrations dans le service compose `migrate` a execution unique (seul a recevoir ses identifiants) ; `rf_app` (API) n'est ni
superutilisateur, ni BYPASSRLS, ni proprietaire : CRUD sur les tables metier, **INSERT + SELECT seulement sur `audit_log`** et sur les tables marquees `rf:append-only`,
USAGE/SELECT sur les sequences, membre de `pg_read_all_stats` pour les metriques (`pg_stat_activity` ne montre les transactions d'autres sessions qu'avec ce droit ;
`pg_locks`, lu par `rf_sync_safe_cursor`, est lisible par tous). Le superutilisateur d'exploitation (`POSTGRES_USER`) ne sert plus qu'aux sauvegardes et a pgBackRest.
Mise en oeuvre : `infra/postgres/init/02-roles.sh` (roles, propriete, rejouable sur une base existante), `apps/api/src/database/app-role.ts` (droits rejoues a chaque demarrage
apres les migrations, `ALTER DEFAULT PRIVILEGES` pour les tables futures, garde de demarrage en production), compose, entrypoint, `deploy.sh`, `check-env.sh`.
**Verifie** (`infra/scripts/test-app-role.sh`, 12 groupes, et la suite e2e complete rejouee avec les deux roles) : avec `rf_app`, `ALTER TABLE ... DISABLE TRIGGER`,
`SET session_replication_role`, `UPDATE`/`DELETE`/`TRUNCATE` sur `audit_log`, `pg_read_file('/proc/self/environ')`, `COPY ... PROGRAM`, DDL, `DROP`, `CREATE EXTENSION`, `ALTER SYSTEM`
sont refuses ; `rf_sync_safe_cursor`, `pg_locks`, les verrous consultatifs, les metriques, le CRUD metier fonctionnent ; une table future creee par `rf_owner` est accessible
(droits par defaut), une table marquee `rf:append-only` devient INSERT/SELECT ; la migration d'une base existante conserve les donnees et le retour arriere est prouve.
**Consequences** : les migrations futures sont jouees par `rf_owner` (jamais par l'API) ; un journal en ajout seul se declare par `COMMENT ON TABLE ... IS 'rf:append-only'` (les
migrations de la branche audit-retention 015 doivent le faire pour leurs tables) ; le trigger d'audit lui-meme n'est pas dans cette base : sa protection (propriete de `rf_owner`)
est acquise des qu'il existe. Le proprietaire reste un compte puissant sur la base (DDL) : ses identifiants ne sont recus que par le service `migrate` (execution unique) ; l'API n'en voit rien, pas meme dans `/proc/1/environ`.

### Contre-revue vague 7 : durcissements (V7-1, m-1 a m-6)
- **V7-1 `env_file: .env` retire** : le service `api` recevait tout `.env` (superutilisateur, proprietaire, Grafana, SMTP, PITR...). Liste explicite de variables dans le compose, retrait par l'entrypoint
  de toute variable de migration ou de superutilisateur avant le seed et l'API, secrets de connecteurs dans `infra/providers/connectors.env`. Preuve : `infra/scripts/test-api-env.sh`
  (avant : `POSTGRES_PASSWORD` et `GRAFANA_ADMIN_PASSWORD` presents dans l'environnement de l'API).
- **m-1** migration 017 : `rf_purge_audit_log` avec `SET search_path = pg_catalog, public, pg_temp` et noms qualifies ; EXECUTE retire a PUBLIC.
- **m-2** une ligne d'audit ne s'antidate pas : INSERT accorde colonne par colonne a `rf_app`, sans `id` ni `at` (les valeurs viennent du serveur) ; verifie par `test-app-role.sh`.
- **m-3** la garde de demarrage refuse aussi un role proprietaire de vues, sequences ou fonctions, ou membre (herite ou non) d'un role proprietaire, du proprietaire de la base ou du schema. `ALLOW_PRIVILEGED_DB_ROLE`
  est **borne** (date `ALLOW_PRIVILEGED_DB_ROLE_UNTIL`, 30 jours au plus, expiration automatique, journal d'ERREUR a chaque demarrage) plutot que supprime : une base existante a besoin d'une fenetre de migration,
  mais un drapeau permanent serait oublie.
- **m-6** `rf_app` n'a plus `pg_read_all_stats` (il voyait la requete de toutes les sessions) : l'age de la transaction qui retient le curseur de synchro vient de `rf_sync_cursor_hold_age()`, SECURITY DEFINER,
  qui ne renvoie qu'un nombre de secondes et echoue bruyamment si son proprietaire n'a pas `pg_read_all_stats`.
- **m-4 risque ACCEPTE : verrou OTP detournable.** Le verrouillage par numero (5 echecs : 15 min, 1 h, 24 h) permet a un tiers qui connait un numero de le verrouiller en envoyant des codes faux : deni de service
  cible d'un compte. Atténuation proposee (non codee) : verrou par numero **et** par appareil ou IP (un echec depuis un appareil inconnu ne verrouille que cet appareil tant que l'appareil habituel n'a pas echoue),
  et cote USSD un defi simple (CAPTCHA ou question) avant le palier de 24 h. Au pilote : surveiller les verrous journalises (`OTP verrouille`), un compte verrouille peut etre libere par l'administration.

### F1 (verification finale vague 7) : service `migrate` a execution unique
Le retrait des variables par l'entrypoint (`unset`) ne suffisait pas : le PID 1 du conteneur API (`/sbin/tini`) garde l'environnement d'origine, dont `MIGRATION_DATABASE_URL`, lisible par
`/proc/1/environ` sous le meme uid que Node ; une execution de code dans l'API pouvait donc se connecter en `rf_owner` et desactiver le trigger d'audit. Correction : service `migrate` (meme image,
`docker-entrypoint.sh migrate`) = migrations, rejeu des droits et seed autorise ; seul a recevoir `MIGRATION_DATABASE_URL` et `rf_owner` ; `api` en depend (`service_completed_successfully`) et son
entrypoint refuse de demarrer avec la moindre variable du proprietaire ou du superutilisateur. Verifie dans l'image reelle : `infra/scripts/test-api-container.sh`.
