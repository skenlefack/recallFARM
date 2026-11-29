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
- Image `infra/postgres/Dockerfile` (postgis 16-3.4 + pgBackRest 2.59 + jq) ; sidecar `pgbackrest` qui planifie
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

## Consequences
- Une dependance (pgBackRest) et un compte S3 a provisionner ; le depot est illisible sans `PITR_CIPHER_PASS`.
- **Image de base** : `postgis/postgis:16-3.4` est Debian 11 (fin de vie) ; Debian 11 n'a que pgBackRest 2.33, qui ne gere
  pas PostgreSQL 16 : le Dockerfile ajoute les archives officielles (archive.debian.org, apt-archive.postgresql.org)
  puis supprime curl et gnupg. Migrer la base vers Debian 12 est une question ouverte (Q-OBS-05 : glibc, `REINDEX`).
- `docker-compose.pitr.yml` remplace `command` du service postgres : avec le surcharge Infomaniak, le lister en dernier.
- L'archivage actif ajoute des ecritures S3 (un segment WAL de 16 Mo au plus par minute d'activite) : surveiller
  la bande passante sortante du serveur au pilote (2G/3G cote eleveur, pas cote serveur).
- Un depot S3 inaccessible fait gonfler `pg_wal` sur le disque de la base : alerte `PitrArchiveFailing` + `DiskUsageHigh`.
- Preuve : `infra/scripts/test-pitr.sh` (postgis + pgBackRest + MinIO TLS jetable, perte totale du volume, PITR).
