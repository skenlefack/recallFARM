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
- Image `infra/postgres/Dockerfile` (postgres:16-bookworm epinglee par condensat + PostGIS 3.5.3 + pgBackRest 2.59.3 + jq, Debian 12 : voir « amendement 2026-12 » ci-dessous) ; sidecar `pgbackrest` qui planifie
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

## Image de base : montee vers postgis 16-3.5 epinglee par condensat (Q-OBS-05, decision orchestrateur 2026-11-30) [HISTORIQUE : remplacee par l'amendement Debian 12 ci-dessous]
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
- **N23 chaine d'approvisionnement du Dockerfile : TRAITE.** Plus de base bullseye ni de depot Debian archive ; `Check-Valid-Until=false` retire (inutile : le Release de l'archive PGDG n'a pas de `Valid-Until`) ; cle PGDG deja approuvee dans l'image officielle, versions epinglees, paquets PostGIS et pgBackRest en `apt-mark hold`, correctifs Debian pris dans un snapshot date.
- **R7 correctifs de securite PostgreSQL : TRAITE.** L'image Debian 12 apporte PostgreSQL 16.16 et un `apt-get upgrade` a la construction ; Trivy : 0 HIGH/CRITICAL corrigeable.
- **A1 sequence de synchro apres restauration (RG-SYN-01)** : toute restauration (dump, PITR, retour arriere d'image) fait reculer
  `sync_version_seq` ; un appareil ayant deja tire des versions plus hautes que le point restaure sauterait les nouvelles ecritures.
  Regle : api, worker et gateway arretes pendant toute la fenetre ; apres restauration, `infra/scripts/post-restore-sync-seq.sh`
  (`setval('sync_version_seq', GREATEST(last_value, SYNC_SEQ_MIN) + SYNC_SEQ_MARGIN)`, marge 10^9 par defaut) AVANT de redemarrer ;
  a defaut, forcer un pull complet des appareils. Teste dans `test-backup-restore.sh`. Voir DEPLOIEMENT 6.3, 6.4, 6.5.

## Suite prevue : FAITE (amendement 2026-12 ci-dessous ; texte d'origine conserve)
Image maison **`FROM postgres:16-bookworm` epinglee par condensat**, avec PostGIS de PGDG, pgBackRest et jq, et sa propre ADR :
base Debian 12 maintenue (correctifs PostgreSQL a jour, plus de sources d'archive). De preference lors du **demenagement vers
l'hebergement camerounais** : la migration se fait alors par **restauration logique** (dump/restore sur un volume neuf), donc sans
`REINDEX` ni collation heritee de Debian 11 (glibc 2.31 -> 2.36 sinon). Remplace `postgis/postgis:16-3.5`.

## ADR-012 amendement 2026-12 : image maison Debian 12 (dette « Debian 11 en fin de vie » SOLDEE)
Statut : ACCEPTE (chore/P0-v8-pg-debian12). La dette annoncee (« Suite prevue ») est payee : `postgis/postgis:16-3.5` (bullseye) n'est plus utilise nulle part.
- **Image** : `infra/postgres/Dockerfile`, `FROM postgres:16-bookworm@sha256:cd0e9518bda5f2ea667ff84d22795d089720c883f288e215d97ce57437e8ef37` (PostgreSQL 16.16, glibc 2.36),
  nom `recallfarm/postgres:${PG_IMAGE_TAG}` (defaut `16.16-pg3.5.3-r1`) partout (compose `postgres` et `backup`, surcharge PITR, `ephemeral-pg.sh`, scripts de test, CI, `deploy.sh`).
- **PostGIS 3.5.3 et non 3.7** : aucune image `postgis/postgis` n'existe en bookworm pour 3.5 (le tag 16-3.5 reste bullseye) et le depot PGDG courant ne sert plus que 3.7 pour bookworm.
  La 3.5.3 est prise a version exacte (`3.5.3+dfsg-2.pgdg12+1`) dans `apt-archive.postgresql.org` (suite `bookworm-pgdg-archive`), en `Pin-Priority 1001` pour ces deux paquets seulement
  (100 pour le reste de l'archive), `apt-mark hold`. Choix : rester sur la branche 3.5 deja validee (pas de saut 3.5 -> 3.7 en meme temps que la glibc). Passage a 3.7 = ADR a part
  (`ALTER EXTENSION postgis UPDATE`, retour par restauration). Compromis : l'archive PGDG est un depot fige que PGDG pourrait retirer ; plan : construire alors sur 3.7 (meme Dockerfile, `POSTGIS_VERSION`).
- **pgBackRest 2.59.3** (revue M5 : meme famille que la production, 2.59.1 ; on ne change pas pgBackRest en meme temps que la glibc ; epingle et en `hold`). La 2.60.1 est disponible : montee a decider seule, car un depot ecrit par une version plus recente ne se relit pas avec une plus ancienne. Lecture et extension d'un depot 2.59.1 par la 2.59.3 : prouvees (`test-migration-path-a.sh`).
- **Securite** : `apt-get upgrade` a la construction (correctifs bookworm), utilisateur final `postgres` non root (entrypoint officiel), `gosu` (binaire Go 1.24.6 : 1 CRITICAL + 25 HIGH) remplace par un script `setpriv` dans une couche a part.
  Trivy `--severity HIGH,CRITICAL --ignore-unfixed` : 0 (ancienne image bullseye : 45 + 60).
- **Volume existant Debian 11 -> 12** : glibc 2.31 -> 2.36, les index de texte sont a refaire. Procedure complete (chemin A restauration logique recommandee ; chemin B ouverture en place + `pg_amcheck` + `REINDEX DATABASE` +
  `REFRESH COLLATION VERSION` ; plan de retour) : DEPLOIEMENT 6.5. Mesure (`test-image-upgrade.sh`) : `datcollversion 2.31 -> 2.36` detecte, REINDEX et rafraichissement appliques, `pg_amcheck` propre ensuite.
  Une collation ICU explicite (`fr-x-icu`, ICU 153.14 -> 153.120) change aussi : le script la rafraichit ; RecallFarm n'en declare aucune.
- **Correctifs de pas** : `restore-verify.sh` restaure avec `--no-privileges` (la base jetable n'a pas `rf_app` et les `GRANT` ne sont pas de la donnee : le drill echouait sur toute base avec roles) ; `test-image-upgrade.sh` fournit les mots de passe de `02-roles.sh`.
- **Risque ouvert** : le condensat de base se tient a la main (pas de Dependabot/Renovate) : rescanner et mettre a jour au moins chaque mois (le drill mensuel reconstruit l'image).
- **Revue de chore/P0-v8-pg-debian12 (B1, M1 a M8, m1 a m10)** :
  - **B1** : sonde de sante `rf-healthcheck` (image, healthcheck compose) en echec si une base a `datcollversion` perime : `migrate` et `api` ne demarrent pas ; `deploy.sh` etape 0/6 (`check-pg-image.sh`) refuse tant qu'un postgres RecallFarm tourne sur `postgis/postgis:*` sauf `PG_DEB12_MIGRATED=1` ; prouves par `test-collation-guard.sh`.
  - **M1** `pgdata: name: ${PGDATA_VOLUME:-recallfarm_pgdata}` (volume neuf sans toucher `apikeys`) ; **M2** `02-roles.sh` rejoue apres `pg_restore` (relowner/proowner testes) ; **M3** nouvelle stanza `recallfarm-deb12` + sauvegarde complete immediate, ancienne stanza conservee ; **M4** point de non-retour et ecritures perdues documentes ;
    prouves par `test-migration-path-a.sh`. **M5** pgBackRest 2.59.3 en `hold`. **M6** tag versionne `PG_IMAGE_TAG` (`-rN`), image precedente conservee, snapshot Debian date, drill mensuel `--pull --no-cache`, CI sur le meme Dockerfile et le meme tag. **M7** `pg-image.sh` reconstruit toujours et echoue si la construction echoue.
    **M8** `test-image-upgrade.sh` : index unique libc `sv_SE` (seule locale testee dont l'ordre change entre glibc 2.31 et 2.36 ; `en_US`, `fr_FR`, `cs_CZ`, `tr_TR`, `da_DK`, `pl_PL`, `hu_HU`, `et_EE` : ordres identiques sur 1,7 million de chaines) : 342 lignes sur 9025 introuvables par l'index avant REINDEX, detecte par `pg_amcheck`, assertions sur `datcollversion` avant/apres.
  - **m1** option globale retiree ; **m2** `gosu` : interface `utilisateur[:groupe]`, erreur si utilisateur inconnu ; **m3** `REFRESH COLLATION VERSION` sur `postgres` et `template1`, `DROP EXTENSION amcheck` ; **m4** services a arreter corriges (pas de `worker`) ; **m5** `pg_isready -h 127.0.0.1` ; **m6** cas `GRANT` vers un role absent dans `test-backup-restore.sh` ; **m7** stderr conserve ; **m8** commentaires et second condensat retires ; **m9** `context: infra/postgres` ; **m10** cache buildx GitHub Actions en CI.
  - **m10 mesure** (poste local, base en cache) : construction a froid `--no-cache` 101 s, a chaud 2,3 s ; en CI ajouter le tirage de la base (~30 s). Le contenu est fige par les ARG (condensat, snapshot, versions) mais l'image n'est pas identique a l'octet pres d'une construction a l'autre (horodatages) : on epingle le contenu, pas le condensat de l'image construite.
  - **Contre-revue (CB1, CM1 a CM4, cm1 a cm8)** :
    - **CB1** `Check-Valid-Until: no` sur les SEULES sources snapshot (dans les sources recopiees dans l'image) ; `test-image-build-old-snapshot.sh` construit avec un snapshot de 30 jours (le Release de bookworm-security expire en ~7 jours).
    - **CM1** trois verrous : garde `deploy.sh` sur le VOLUME (marqueur `PG_GLIBC` contre la glibc de la nouvelle image : pile arretee, image renommee, marqueur absent) ; `stop-api-if-pg-changes.sh` arrete api et gateway avant de recreer postgres ; `rf-entrypoint` refuse de demarrer sur un volume d'une autre glibc (`RF_COLLATION_MIGRATION=1`, puis `rf-mark-glibc`). Un volume cree AVANT ce verrou n'a pas de marqueur : il est traite comme Debian 11.
    - **CM2** Dockerfile Debian 11 gele : `infra/postgres/legacy/Dockerfile.bullseye`. **CM3** `name: ${PGDATA_VOLUME:-${COMPOSE_PROJECT_NAME}_pgdata}`. **CM4** retour complet par checkout du commit precedent, rejoue dans `test-migration-path-a.sh`.
    - cm1 sidecar PITR avant la restauration ; cm2 variante sans PITR ; cm3 `.env.example` et `check-env.sh` ; cm4 sonde par le socket ; cm5 `sync_version` ; cm6 assertions ; cm7 job `migration` reserve au cron et au lancement manuel ; cm8 `RUN` en lignes continuees.
  - **Dependance nouvelle (ADR courte)** : actions GitHub `docker/setup-buildx-action@v3` et `docker/build-push-action@v6` (cache de couches `type=gha` pour la construction de l'image dans la CI). Alternative ecartee : construction sans cache dans chaque job (+1 a 3 min par job). Les deux sont des actions officielles Docker, utilisees uniquement dans `ci.yml`.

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
