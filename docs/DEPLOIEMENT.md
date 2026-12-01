# Déploiement conteneurisé de RecallFarm

Référence : dossier v2.2, `15-exploitation-dimensionnement.md` (environnements, hébergement par pays, sauvegardes, procédures RB-01 à RB-09).
Ce guide couvre le **MVP et le pilote de Yaoundé** : une seule machine virtuelle, Docker Compose, données hébergées dans le pays (décision D-01).

## 1. Architecture d'exécution

```
                Internet (HTTPS 443)
                       │
             ┌─────────▼─────────┐   terminateur TLS (Caddy ou nginx + certbot, §4)
             │   gateway (nginx)  │   :8080 → /v1 → api:3000, / → web:8080
             └───────┬─────┬─────┘
          frontend   │     │
             ┌───────▼┐  ┌─▼────────┐
             │  web   │  │   api    │  NestJS : REST /v1, ordonnanceur des rappels,
             │ nginx  │  │ (Node 22)│  adaptateurs SMS / WhatsApp / mobile money
             └────────┘  └─┬──────┬─┘
                 backend   │      │   (réseau interne, non exposé)
                    ┌──────▼─┐  ┌─▼─────┐
                    │postgres│  │ redis │
                    │PostGIS │  │  AOF  │
                    └────────┘  └───────┘
```

| Service | Image | Rôle | Données persistantes |
|---|---|---|---|
| `gateway` | nginx:1.27-alpine | point d'entrée unique, limitation de débit, en-têtes de sécurité | — |
| `web` | `recallfarm/web` | site public, administration, studio (SPA + PWA) | — |
| `api` | `recallfarm/api` | API, migrations au démarrage, ordonnanceur | volume `apikeys` (clés Ed25519), `exports` |
| `postgres` | postgis/postgis:16-3.5 (condensat, voir ADR-012) | base principale | volume `pgdata` |
| `redis` | redis:7-alpine | verrous de l'ordonnanceur, débit | volume `redisdata` |
| `iot-simulator` *(profil demo)* | `recallfarm/api` | mesures de capteurs simulées | — |
| `backup` *(profil backup)* | postgis/postgis:16-3.5 (condensat, voir ADR-012) | `pg_dump` quotidien, rétention | dossier `BACKUP_DIR` |

## 2. Dimensionnement du pilote
300 utilisateurs, ~50 000 rappels par an : **2 vCPU, 4 Go de RAM, 40 Go SSD** suffisent largement (pic mesuré < 5 % CPU).
Prévoir 8 Go de RAM au-delà de 5 000 utilisateurs, puis séparer la base (dossier `15` §2).

## 3. Première installation
```bash
# Ubuntu 24.04, Docker Engine ≥ 24 et le plugin compose
git clone <dépôt> recallfarm && cd recallfarm
make env          # crée .env avec des secrets aléatoires
nano .env         # CORS_ORIGINS, SEED_ON_START=false et OTP_DEV_ECHO=false en production, fournisseurs SMS/paiement
make up           # construit et démarre ; l'API applique les migrations puis démarre
make ps           # tous les services doivent être "healthy"
curl -s http://localhost:8080/v1/health
```
Démonstration : laisser `SEED_ON_START=true`, puis se connecter sur `http://<hôte>:8080/admin` avec `+237690000002`
(le code s'affiche, `OTP_DEV_ECHO=true`). `make demo` lance en plus le simulateur de capteurs.

## 4. HTTPS
Le plus simple : **Caddy** devant la passerelle (certificats Let's Encrypt automatiques).
```
# /etc/caddy/Caddyfile
pilote.recallfarm.app {
  encode zstd gzip
  reverse_proxy 127.0.0.1:8080
  header Strict-Transport-Security "max-age=31536000; includeSubDomains"
}
```
Puis `HTTP_PORT=8080` lié à 127.0.0.1 uniquement (pare-feu : 22, 80, 443 ouverts ; rien d'autre).

## 5. Mise à jour (RB-03 du dossier)
```bash
git pull && docker compose build && docker compose up -d   # migrations appliquées au démarrage de l'API
docker compose logs -f api                                  # vérifier "migrations applied" puis "listening"
```
Retour arrière : `TAG=<version précédente> docker compose up -d` (les migrations sont additives au MVP ;
une migration destructive impose une sauvegarde préalable, §6).
Avec la CI : les images sont publiées sur `ghcr.io/<organisation>/recallfarm-{api,web}:<sha>` ; définir
`REGISTRY=ghcr.io/<organisation>` et `TAG=<sha>` puis `docker compose pull && docker compose up -d`.

Migration `RecomputeIndexes1761500000010` (index des rappels ouverts par protocole et des marqueurs de
`param_publications`) : `CREATE INDEX` simple, non `CONCURRENTLY`, dans la transaction des migrations,
avant l'ouverture du port (l'API ne répond pas pendant ce temps). Elle bloque les écritures sur `reminders`
le temps de la construction : quelques secondes pour 1 M de rappels ; au-delà de quelques millions de
lignes, créer l'index à la main avec `CREATE INDEX CONCURRENTLY` avant le déploiement (la migration
échouera alors sur l'index existant : la marquer exécutée). Les numéros 008 et 009 sont sautés
volontairement (`data-source.ts`) : toute nouvelle migration prend un numéro supérieur à 010.
Migration `MetricsPartialIndexes1761500000011` (deux index partiels lus par `GET /v1/metrics` : messages
`en_file` de `outbound_messages` et paiements ouverts de `payments`) : même régime que 010, `CREATE INDEX` simple
dans la transaction ; elle parcourt toute la table `outbound_messages` (la plus grosse) et bloque ses écritures
pendant la construction (quelques secondes pour 1 M de lignes). Au-delà de quelques millions de lignes, avant le
déploiement : `CREATE INDEX CONCURRENTLY outbound_pending_idx ON outbound_messages (channel, queued_at) WHERE status = 'en_file';`
et `CREATE INDEX CONCURRENTLY payments_open_age_idx ON payments (created_at) WHERE status IN ('initie', 'en_attente', 'a_verifier');`
puis laisser la migration échouer sur « existe déjà » et la marquer exécutée (`INSERT INTO typeorm_migrations`).

Les recalculs partiels sont repris au plus `RECOMPUTE_MAX_RETRIES` fois (3 par défaut), puis abandonnés
(`recompute_failed`, log error). File de recalcul sûre pour une seule instance d'API (dette Q-PAR-RECOMP-02).

Packs de paramètres (ADR-007) : au démarrage, l'API importe `packages/params/packs`. Une source n'est
publiée que si les versions servies du pack viennent toutes d'un import de source ; si le studio a publié
la version servie (complète ou en déploiement progressif), la source est seulement proposée au studio
(statut `teste`, log `error` « source NON publiee »). Ne JAMAIS publier cette version `teste` telle quelle :
son contenu est celui des sources et effacerait les changements faits au studio. Créer un brouillon depuis
la version servie (studio, « nouvelle version »), y reporter les changements de la source (par exemple le
bloc `phone`), puis relecture et publication ; la version `teste` reste non publiée. Elle n'a pas d'auteur :
le studio exige qu'une autre personne que le publieur l'ait approuvée. Après une publication de source au
démarrage ou au studio, les rappels ouverts des seuls protocoles concernés sont recalculés en tâche de
fond, après l'ouverture du port (`param_publications` : `recompute_pending`, puis `recompute_claimed`, puis
`recompute_done` ; `recompute_partial` liste les sujets en échec et le recalcul est repris au passage
suivant ; `recompute_failed` = marqueur illisible, abandonné). Un conteneur arrêté en cours de route est
repris au démarrage suivant, au plus tard 30 min après (bail). Avant le déploiement, voir l'état des packs :
```bash
docker compose exec postgres psql -U recallfarm -d recallfarm -c "
SELECT p.code, v.version, v.status, v.rollout, v.published_at,
       CASE WHEN v.published_by IS NULL THEN 'source' ELSE 'studio' END AS origine
  FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id
 WHERE v.status IN ('publie', 'teste', 'en_revue')
 ORDER BY p.code,
          CASE WHEN v.version ~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$'
               THEN string_to_array(v.version, '.')::int[] END DESC NULLS LAST, v.version;"
docker compose exec postgres psql -U recallfarm -d recallfarm -c "
SELECT v.version, pub.action, pub.reason, pub.at FROM param_publications pub
  JOIN param_pack_versions v ON v.id = pub.version_id
 WHERE pub.action LIKE 'recompute%' ORDER BY pub.at DESC LIMIT 40;"
```
Comparer avec la `version` des fichiers de `packages/params/packs` : une ligne `studio` servie pour un
pack dont la source change annonce une publication à faire au studio après le déploiement.

Spéculations et entités des packs filière (ADR-011, `filiere.canin@1.1.0`, `filiere.volaille@1.1.0`) :
**contrôle bloquant AVANT de déployer le code qui lit ces champs** (demande R-SPEC-1), pas le jour même.
```bash
docker compose exec postgres psql -U recallfarm -d recallfarm -c "
SELECT p.code, v.version, v.status, v.rollout IS NOT NULL AS progressif,
       CASE WHEN v.published_by IS NULL THEN 'source' ELSE 'studio' END AS origine,
       v.content ? 'speculations' AS a_les_alias, v.content ? 'entities' AS a_les_entites
  FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id
 WHERE p.level = 'filiere' ORDER BY p.code, v.created_at;"
```
1. Une version `1.1.0` (ou plus haute) d'un de ces packs existe déjà en base (créée au studio) : **ne pas déployer**. La source
   du dépôt doit prendre un numéro libre (au-dessus de la plus haute version existante) : demande à l'architecte, nouveau
   commit, vecteur `param_version` adapté. Sinon l'API ignore la source (même numéro, autre contenu : journal `error`) et
   les téléphones gardent la 1.1.0 embarquée, différente de celle du serveur.
2. La version servie d'un de ces packs vient du `studio` : avant le déploiement, publier au studio une version qui porte
   `speculations` et `entities`, numérotée **strictement au-dessus de la source du dépôt** (`1.1.1` pour une source `1.1.0`).
   Ne jamais accepter le numéro proposé par le studio (il serait `1.0.x`, plus bas que la `1.1.0` embarquée dans l'APK : les
   téléphones divergeraient du serveur). Au déploiement, la source `1.1.0` est alors ignorée (plus ancienne que la version
   publiée, journal) et les téléphones tirent `1.1.1`. Commandes (l'éditeur du studio, R-SPEC-10, n'existe pas encore ;
   `PATCH` remplace tout le contenu, premier niveau compris) :
```bash
API=https://<hote>/v1; PACK=filiere.canin; SRC=packages/params/packs/$PACK.json   # refaire pour filiere.volaille
AUTH="Authorization: Bearer $TOKEN_AUTEUR"; JSON='Content-Type: application/json'
curl -sf -X POST "$API/studio/packs/$PACK/versions" -H "$AUTH" -H "$JSON" \
  -d '{"version":"1.1.1","changelog":"ADR-011 : speculations et entities repris de la source 1.1.0"}' > draft.json
ID=$(jq -r .id draft.json)
jq --slurpfile src "$SRC" '{content: (.content + {speculations: $src[0].speculations, entities: $src[0].entities})}' draft.json > patch.json
curl -sf -X PATCH "$API/studio/versions/$ID" -H "$AUTH" -H "$JSON" -d @patch.json > /dev/null
curl -sf -X POST "$API/studio/versions/$ID/validate" -H "$AUTH" | jq '.errors // .'
curl -sf -X POST "$API/studio/versions/$ID/submit" -H "$AUTH" > /dev/null
# relecture par une AUTRE personne (quatre yeux)
curl -sf -X POST "$API/studio/versions/$ID/reviews" -H "Authorization: Bearer $TOKEN_RELECTEUR" -H "$JSON" -d '{"decision":"approuve"}' > /dev/null
curl -sf -X POST "$API/studio/versions/$ID/publish" -H "$AUTH" -H "$JSON" -d '{}' | jq '{version, status}'
```
   Vérifier avec `diff <(jq -S .content draft.json) <(jq -S .content patch.json)` que seuls `speculations` et `entities`
   changent. Si une version `1.1.x` existe déjà en base, prendre le numéro libre suivant et le signaler à l'architecte (la source
   du dépôt devra passer au-dessus).
3. Fermes qui perdraient leur filière si une version sans alias restait servie (alias explicites seulement) :
```bash
docker compose exec postgres psql -U recallfarm -d recallfarm -c "
SELECT s AS speculation, count(*) AS fermes FROM farms f, unnest(f.speculations) s
 WHERE f.deleted_at IS NULL AND lower(s) NOT IN ('volaille', 'chien', 'canin')
 GROUP BY 1 ORDER BY 2 DESC;"
```
Corrections en avant : une fois ces versions servies et des fermes rattachées par leurs alias (`aviculture`,
`pension_canine`...), un retour arrière sous `1.1.0` est refusé par le studio ; corriger par une `1.1.x` plus haute.

4. Après le déploiement : `docker compose logs api | grep -i "source NON publiee\|contenu different"` doit être vide ; la
   requête du point 1 montre `filiere.canin` et `filiere.volaille` servies en `1.1.0` avec alias et entités.

Fuseau (ENGINES.md §6) : `TZ` est **obligatoire** dans l'environnement de l'API en production (ex. `TZ=Africa/Douala` au
pilote, comme `apps/api/.env.example`) ; l'API refusera de démarrer sans lui une fois R-SPEC-6 livrée.

## 6. Sauvegardes et restauration (RB-05, RB-06)
**Objectifs** (dossier 15 §2) : RPO 1 h, RTO 4 h, conservation 35 jours, copie chiffree hors de la VM.
**Deux couches** (ADR-012) :
| Couche | Outil | RPO reel | Sert a |
|---|---|---|---|
| 1. PITR | pgBackRest : WAL archives en continu (`archive_timeout=60`) + complete hebdomadaire + differentielle quotidienne, depot S3 **hors VM**, chiffre AES-256 | **mesure : 55,7 s et 57,4 s** (deux essais du 2026-11-29 ; cible <= 5 min, objectif dossier 1 h) | sinistre, erreur humaine : revenir a un instant precis |
| 2. Dump logique | `backup.sh` : `pg_dump` chiffre quotidien dans `BACKUP_DIR` | 24 h | corruption logique propagee dans les WAL, restauration sans meme moteur |
Sans la couche 1 (profil non active), le RPO reel retombe a 24 h : c'est l'etat de la recette Infomaniak tant que
`docker-compose.pitr.yml` n'y est pas deploye (D-01 : depot S3 a provisionner).

### 6.1 Activer le PITR (couche 1)
1. Provisionner un bucket S3 (Infomaniak en provisoire ; tout fournisseur compatible S3) **dans une autre zone que la VM**,
   avec une cle dediee limitee a ce bucket.
2. `.env` : `PITR_S3_ENDPOINT`, `PITR_S3_BUCKET`, `PITR_S3_REGION`, `PITR_S3_KEY`, `PITR_SECRETS_FILE`. Les **secrets** (cle secrete S3 et phrase de chiffrement du depot,
   `openssl rand -base64 48`, **a copier au coffre : sans elle le depot est illisible**) sont dans ce fichier (`[global]` `repo1-s3-key-secret=`, `repo1-cipher-pass=`), `chmod 600`, `chown 999`, hors
   depot : plus dans l'environnement du conteneur (`docker inspect`, `/proc/<pid>/environ`). Un superuser SQL peut encore lire un fichier lisible par l'uid postgres : voir ADR-012 (role applicatif non superuser).
3. `docker compose -f docker-compose.yml -f docker-compose.pitr.yml up -d --build`. Au premier demarrage le sidecar
   `pgbackrest` cree la stanza, verifie l'archivage (`check`), fait une sauvegarde complete puis `verify`.
   (Avec `docker-compose.infomaniak.yml`, lister le fichier PITR en dernier : il remplace `command` de postgres.)
4. Controler : `docker compose -f docker-compose.yml -f docker-compose.pitr.yml exec pgbackrest pgbackrest --stanza=recallfarm info`
   doit montrer `status: ok`, une sauvegarde `full`, un archivage WAL recent ; alertes `PitrArchiveFailing`, `PitrBackupStale`.
Pas de sauvegarde sans surveillance : un depot S3 injoignable fait gonfler `pg_wal` sur le disque de la base
(`DiskUsageHigh` > 75 %).

### 6.2 Dump logique chiffre (couche 2)
`make backup` : toutes les 24 h `infra/scripts/backup.sh` produit **une archive** `recallfarm-AAAAMMJJTHHMMSSZ.bundle.enc`
(dump `-Fc` pris dans un snapshot + manifeste du nombre de lignes de chaque table et des extensions, chiffres ensemble
en AES-256 ; ecriture atomique, empreinte `.sha256`). **Le chiffrement est obligatoire** : sans `BACKUP_PASSPHRASE_HOST_FILE`
valide (fichier non vide hors depot, `chmod 600`) le script refuse de s'executer et l'alerte `BackupLastAttemptFailed`
se declenche ; `deploy.sh` genere la phrase (`/home/ubuntu/recallfarm-backup.pass`, **a copier au coffre**, separee des
sauvegardes). Repertoire `BACKUP_DIR` en `chmod 700`. Rotation : 35 jours. Copier `BACKUP_DIR` hors de la machine
(rclone vers un stockage dans le pays) en excluant `.metrics`. **Risque suivi N14** : les archives sont `root:root 0600` (un rclone lance
en `ubuntu` ne les lit pas) et, sur la recette sans PITR (D-01), aucune copie hors VM n'existe encore : proposition = un job
`rclone copy --include "recallfarm-*.bundle.enc*"` execute en root (ou `chown` dedie du dossier), suivi d'une alerte sur l'age
de la derniere copie (metrique a ajouter) ; en attendant, la copie hors machine est manuelle et a prouver chaque mois. Sauvegarder aussi le volume `apikeys` (cles de signature)
**une fois**, au coffre : sans elles les certificats QR emis ne sont plus verifiables.

**Prouver une sauvegarde (chaque mois, RB-06)** :
```bash
make restore-verify FILE=recallfarm-20261129T020000Z.bundle.enc    # nom du fichier dans BACKUP_DIR
```
Lance `restore-verify.sh` dans un **PostgreSQL/PostGIS jetable et isole** (`docker run --rm --network none`, 1 Go), jamais
sur la production : empreinte, contenu de l'archive (exactement `db.dump` + `manifest`), manifeste a grammaire stricte,
`pg_restore` sans erreur, extensions presentes (creees par le dump lui-meme), migrations >= nombre de migrations du code,
**lignes identiques au manifeste pour chaque table**. Code retour 0 = prouve. La date alimente l'alerte
`RestoreDrillStale` (35 j). Noter date, fichier, duree dans le proces-verbal. `make test-backup` et le workflow
`restore-drill.yml` (le 1er de chaque mois, ouvre une issue en cas d'echec) rejouent la chaine sur des donnees de test, avec
les cas d'echec (archive corrompue, mauvaise phrase, manifeste piege, chiffrement impossible...).

### 6.3 Restauration apres sinistre a un instant donne (RB-05, couche 1), pas a pas
Variables : `DC="docker compose -f docker-compose.yml -f docker-compose.pitr.yml"` ; **sur la recette Infomaniak ajouter
`-f infra/deploy/infomaniak/docker-compose.infomaniak.yml` (avant le fichier PITR) dans `DC`**, sinon l'etape 7 recree postgres sans
ses reglages de memoire. Ajouter `--profile backup` pour que `$DC` voie le service `backup`.
1. Decider et noter l'heure ; ouvrir l'incident ; prevenir les eleveurs si la coupure depasse 30 min (SMS de service).
2. Choisir l'instant cible **T en UTC**, juste avant l'incident (dernier moment connu sain) : `'2026-11-29 20:00:14+00'`.
3. Arreter l'ecriture ET les sauvegardes, **pendant toute la fenetre de restauration** : `$DC stop api gateway backup pgbackrest postgres` (le service `backup` tourne sous le profil
   `backup` : `--profile backup`).
4. Si le disque est lisible, **garder une copie du volume actuel** avant d'ecraser :
   `( umask 077; docker run --rm -v recallfarm_pgdata:/d:ro alpine tar cz -C /d . > pgdata-avant-restauration.tgz )` (cree en 0600 des
   le depart ; c'est une copie CLAIRE de la base : la ranger hors du depot et la `shred -u` apres l'incident).
5. Verifier le depot : `$DC run --rm --no-deps -T -u postgres --entrypoint pgbackrest postgres --stanza=recallfarm info`.
6. Restaurer (volume vierge apres perte du disque, sinon ajouter `--delta`, qui ecrase les fichiers divergents) :
   ```bash
   $DC run --rm --no-deps -T -u postgres --entrypoint pgbackrest postgres --stanza=recallfarm \
     --type=time "--target=2026-11-29 20:00:14+00" --target-action=promote restore
   ```
   `--type=immediate`/defaut restaure jusqu'a la fin des WAL archives (derniere minute avant la panne).
7. `$DC up -d postgres` : PostgreSQL rejoue les WAL jusqu'a T puis sort de la restauration (`pg_is_in_recovery() = f`).
   Controler les donnees (derniere ligne attendue presente, lignes posterieures a T absentes).
   **Avant de redemarrer api/gateway (RG-SYN-01)** : avancer la sequence de synchro, qui a recule avec la restauration :
   `$DC exec -T -e PGUSER=recallfarm -e PGDATABASE=recallfarm postgres sh < infra/scripts/post-restore-sync-seq.sh` (marge `SYNC_SEQ_MARGIN` >= 1, 10^9 par defaut ; a passer par `-e`, ex. `$DC exec -T -e PGUSER=recallfarm -e PGDATABASE=recallfarm -e SYNC_SEQ_MARGIN=2000000000 -e SYNC_SEQ_MIN=<plus haute version connue> postgres sh < infra/scripts/post-restore-sync-seq.sh` ;
   `SYNC_SEQ_MIN` = plus haute version distribuee connue : journal de l'API, derniere valeur de `rf_sync_*`, si on la possede). Sans cette etape un appareil qui a deja tire
   des versions plus hautes que le point restaure sauterait les nouvelles ecritures ; a defaut, forcer un pull complet des appareils.
   Puis `$DC up -d pgbackrest api gateway`.
   L'API applique les migrations manquantes au demarrage ; verifier `GET /v1/ready`, un compte de test et la synchro d'un mobile.
   Le sidecar prend une nouvelle sauvegarde sur la nouvelle timeline.
8. **Messages sortants** : l'etat de `outbound_messages` revient a T. Les messages envoyes apres T redeviennent « en attente » et
   seraient renvoyes (SMS en double aux eleveurs). Avant `up -d api` : suspendre l'envoi (`SMS_PROVIDER=simulator` dans `.env`),
   lister les messages en attente et les comparer au journal du fournisseur SMS pour la periode T -> incident, marquer ceux deja
   partis, puis remettre le fournisseur reel.
9. Les telephones renvoient leurs changements non synchronises (hors ligne d'abord) : la perte reelle est inferieure au RPO
   pour les eleveurs actifs. Paiements des dernieres minutes : rapprochement manuel (RB-04).
10. Compte rendu : heure de coupure, T choisi, perte estimee, duree totale (cible RTO 4 h).

**Preuve rejouee** (`bash infra/scripts/test-pitr.sh`, pile jetable postgis + pgBackRest + MinIO TLS, 2026-11-29) : sauvegarde
complete automatique ; ecritures A, T, B ; perte **totale** du volume de donnees ; restauration PITR a T : ligne A presente, B
et C absentes, timeline 2 ; **RTO mesure 22 s et 40 s** (petite base ; a remesurer avec la volumetrie du pilote, il croit avec la
taille du depot) ; **RPO observe 55,7 s et 57,4 s** (commit -> segment archive, sans `pg_switch_wal`, `archive_timeout=60`).
Exercice complet (etapes 1 a 10) a faire sur la recette avant le pilote.

### 6.4 Restauration depuis le dump chiffre (couche 2)
A utiliser si le depot PITR est inutilisable ou si la corruption est dans les WAL. Perte jusqu'a 24 h.
1. Arreter `api` et `gateway` pendant toute la fenetre. Recuperer l'archive `.bundle.enc` et son `.sha256` depuis la copie hors machine, et la phrase au coffre.
2. **Prouver d'abord** : `make restore-verify FILE=...` (base jetable).
3. Dechiffrer et extraire dans un repertoire prive, sans laisser de clair :
   ```bash
   umask 077; D=$(mktemp -d)
   # chiffrement AUTHENTIFIE (encrypt-then-MAC) : verifier le HMAC AVANT de dechiffrer (restore-verify le fait deja)
   K=$( { printf 'rf-backup-mac-v1
'; cat backup.pass; } | openssl dgst -sha256 -r | cut -d' ' -f1 )
   [ "$(openssl dgst -sha256 -mac HMAC -macopt hexkey:$K -r recallfarm-....bundle.enc | cut -d' ' -f1)" = "$(cat recallfarm-....bundle.enc.hmac)" ] || { echo "archive alteree ou mauvaise phrase"; exit 1; }
   openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:backup.pass -in recallfarm-....bundle.enc | tar -xf - -C "$D" db.dump
   ```
4. Restaurer sur une base **vierge** (volume neuf) en une transaction et en s'arretant a la premiere erreur :
   `docker compose exec -T postgres pg_restore -U recallfarm -d recallfarm --no-owner --single-transaction --exit-on-error < "$D/db.dump"`
   (sur une base non vierge : la recreer d'abord ; ne pas utiliser `--clean` sans copie du volume).
5. Effacer le clair : `shred -u "$D/db.dump"; rm -rf "$D"`.
6. **Avancer `sync_version_seq` (RG-SYN-01)** comme en 6.3.7 (`post-restore-sync-seq.sh`), puis redemarrer `api`, `gateway` et controler comme en 6.3.7.

### 6.5 Mise a jour de l'image PostgreSQL/PostGIS (ADR-012)
Image de production : `postgis/postgis:16-3.5@sha256:94146ac3...` (PostgreSQL 16.9, PostGIS 3.5.2), epinglee par condensat. Montee depuis
16-3.4, **dans cet ordre** : (1) sauvegarde complete (6.1, 6.2) puis `make restore-verify` ; (2) remplacer l'image, `docker compose up -d postgres` (meme
volume, meme version majeure : pas de `pg_upgrade`) ; (3) `ALTER EXTENSION postgis UPDATE;` ; (4) comparer
`SELECT datcollversion, pg_database_collation_actual_version(oid) FROM pg_database;` : si les versions different, `REINDEX DATABASE recallfarm;` puis
`ALTER DATABASE recallfarm REFRESH COLLATION VERSION;` (mesure : glibc 2.31 des deux cotes, aucun REINDEX necessaire pour 16-3.4 -> 16-3.5) ;
(5) controler `GET /v1/ready` et une requete geographique. **Arreter `api` et `gateway` pendant toute la fenetre** ; apres un retour arriere
par restauration, appliquer `post-restore-sync-seq.sh` (RG-SYN-01, voir 6.3.7) avant de les redemarrer. **Ne pas lancer `update-postgis.sh` de l'image** :
mettre a jour chaque extension par `ALTER EXTENSION ... UPDATE` (le test le fait pour toutes et verifie `extversion = default_version`). **Retour** : avant l'etape 3, rouvrir l'ancien condensat ; apres, **restaurer** (6.4 ou 6.3)
sur un volume vierge avec l'ancienne image : un volume dont l'extension est en 3.5.2 ne se rouvre pas en 16-3.4. Preuve rejouable :
`bash infra/scripts/test-image-upgrade.sh`.

### 6.6 Role applicatif de l'API : deux comptes, sans superutilisateur (ADR-012, revue v7-audit M-A2)
Avant : l'API se connectait en **superutilisateur proprietaire des tables** ; `ALTER TABLE ... DISABLE TRIGGER` et
`SET session_replication_role = replica` contournaient donc les triggers et le journal d'audit, et `pg_read_file` / `COPY ... PROGRAM`
donnaient acces aux secrets du serveur (pgBackRest, `/proc/self/environ`). Maintenant :
| Role | Sert a | Droits |
|---|---|---|
| `POSTGRES_USER` (superutilisateur) | exploitation seulement : sauvegardes (`backup`), pgBackRest | tout ; **jamais utilise par l'API** |
| `rf_owner` | migrations (DDL), au demarrage seulement, puis abandonne | proprietaire de la base et des objets ; ni superutilisateur ni CREATEROLE |
| `rf_app` | l'API (`DATABASE_URL`) | SELECT/INSERT/UPDATE/DELETE sur les tables metier ; **INSERT (par colonnes, sans `id` ni `at` : une ligne ne s'antidate pas) et SELECT seulement sur `audit_log`** (et les tables marquees `COMMENT ... 'rf:append-only'`) ; USAGE/SELECT sur les sequences ; lecture seule de `typeorm_migrations` et de `membership_scope_history` (migration 018, m-7 : ecrite seulement par les fonctions du pull ; l'API refuse de demarrer en production si son role peut ecrire dans une de ces tables) ; EXECUTE nominatif des fonctions `rf_purge_audit_log`, `rf_sync_cursor_hold_age`, `rf_sync_record_visible` et `rf_sync_revoked_farm_ids` (SECURITY DEFINER, `search_path` epingle) ; **pas** la purge de `membership_scope_history`, reservee a `rf_owner` ; **pas** de `pg_read_all_stats` (il est reserve a `rf_owner`, dont la fonction lit l'age de la transaction qui retient le curseur) ; ni superutilisateur, ni BYPASSRLS, ni proprietaire |
| `rf_monitor` (facultatif) | postgres-exporter | `pg_monitor` : statistiques seulement |
Les roles sont crees par `infra/postgres/init/02-roles.sh` (creation du volume, ou rejeu idempotent). Les droits de `rf_app` sont (re)appliques
**a chaque demarrage** par la fin du script de migration (`DB_APP_ROLE`, `apps/api/src/database/app-role.ts`) et `ALTER DEFAULT PRIVILEGES`
couvre les tables que les migrations futures creeront (un test generique le prouve). Une migration qui cree un journal en ajout seul le
marque : `COMMENT ON TABLE x IS 'rf:append-only'`. Au demarrage en production l'API **refuse de demarrer** si son role est superutilisateur,
BYPASSRLS, CREATEROLE, proprietaire de tables, vues, sequences ou fonctions, ou **membre** (herite ou non : `SET ROLE`) d'un role proprietaire, du proprietaire de la base ou du schema. Derogation de migration d'une base existante : `ALLOW_PRIVILEGED_DB_ROLE=1` **et** `ALLOW_PRIVILEGED_DB_ROLE_UNTIL=AAAA-MM-JJ` (30 jours au plus) ; elle expire seule (l'API refuse alors de demarrer) et chaque demarrage journalise une ERREUR avec les jours restants. Un drapeau booleen sans date est refuse : oublie, il rouvrirait le contournement du journal d'audit pour toujours.
**Service `migrate` a execution unique** (revue securite vague 7, F1) : les migrations, le rejeu des droits de `rf_app` et le seed (si autorise) sont joues par le service compose `migrate` (meme image, `docker-entrypoint.sh migrate`), qui est le **seul** conteneur a recevoir `MIGRATION_DATABASE_URL` et le mot de passe de `rf_owner`. `api` en depend (`condition: service_completed_successfully`) et ne recoit **rien** du proprietaire ni du superutilisateur : le PID 1 de l'API (tini) garde son environnement d'origine, lisible par `/proc/1/environ` sous le meme uid que Node, donc retirer des variables apres coup ne suffisait pas. L'entrypoint de l'API **refuse de demarrer** si une variable `MIGRATION_*`, `DB_APP_ROLE`, `POSTGRES_*`, `PG*`, `RF_*_PASSWORD`, `REDIS_PASSWORD`, `GRAFANA_*`, `OBS_*`, `BACKUP_*`, `PITR_*`, `SMTP_*`, `ALERT_*`... lui est transmise (noms seulement dans le message). Rejouer a la main : `make migrate` (`docker compose run --rm migrate`). Si `migrate` echoue, `api` ne demarre pas : `docker compose logs migrate`. **Le service `api` ne charge plus `.env`** (`env_file` retire) : liste explicite de variables dans `docker-compose.yml` (les entrees sans valeur ne sont transmises que si elles sont definies) ; les secrets des descripteurs de connecteurs (`${env:NOM}`) vont dans `infra/providers/connectors.env` (facultatif, `chmod 600`, hors depot). Preuves : `bash infra/scripts/test-api-env.sh` (compose et entrypoint) et `bash infra/scripts/test-api-container.sh` (image construite, pile postgres + redis + migrate + api : `/proc/*/environ` de l'API sans `rf_owner` ni mot de passe d'exploitation, `/v1/health` repond).

**Migrer une base EXISTANTE** (recette Infomaniak, anciens deploiements) :
1. `.env` : ajouter `RF_OWNER_PASSWORD`, `RF_APP_PASSWORD` (16 caracteres au moins, differents entre eux et de `POSTGRES_PASSWORD` : `openssl rand -hex 24` ;
   `deploy.sh` / `check-env.sh --fix-missing` les generent) et eventuellement `RF_MONITOR_PASSWORD`. Ranger les nouveaux secrets au coffre.
2. **Sauvegarde complete d'abord** (6.1/6.2) et `make restore-verify` : le plan de retour s'appuie dessus.
3. `deploy.sh` demarre postgres, rejoue `02-roles.sh` (a la main : `docker compose exec -T postgres sh /docker-entrypoint-initdb.d/02-roles.sh`) :
   creation des roles, **transfert de propriete** des tables, sequences et fonctions du schema `public` a `rf_owner` (objets des extensions
   exclus), `REVOKE CONNECT ... FROM PUBLIC`, droits par defaut. Aucune donnee n'est modifiee.
4. Le service `migrate` rejoue les migrations en `rf_owner` et applique les droits, puis l'API demarre avec `rf_app`. Controler : journaux `[roles] ... configures`, `GET /v1/ready`,
   un compte de test, la synchro d'un mobile ; `psql -U rf_app -c "UPDATE audit_log SET action='x'"` doit repondre `permission denied`.
4b. **Apres la migration 017** : rejouer `02-roles.sh` (il retire `pg_read_all_stats` a `rf_app` et l'accorde a `rf_owner`) ; sinon `rf_sync_cursor_hold_age()` echoue bruyamment (jauge en NaN, `MetricsCollectFailing`).
   Remplacer le `env_file: .env` d'un compose personnalise par la liste explicite (`docker-compose.yml`) et deplacer les secrets de connecteurs dans `infra/providers/connectors.env`.
4c. **Migration 018 (`MembershipScopeHistory`, m-7)** : le service `migrate` cree la table, retire aussitot a `rf_app` tout droit d'ecriture,
   l'amorce (visibilite actuelle de chaque agent et veterinaire + ce que l'ancienne requete nommait, restreint a la meme organisation et a un
   consentement en vigueur pendant l'adhesion, lu une derniere fois dans `audit_log`) et rejoue les droits : `rf_app` n'y a que SELECT.
   Controler : `psql -U rf_app -c "INSERT INTO membership_scope_history (user_id, farm_id, organisation_id, first_role) VALUES (gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), 'x')"`
   et `psql -U rf_app -c "SELECT rf_purge_membership_scope_history()"` doivent repondre `permission denied`. Duree de l'amorce : proportionnelle a
   adhesions x fermes d'une meme organisation (quelques secondes au pilote ; a mesurer sur une copie avant la production).
   **Cron de purge a installer** (compte proprietaire, l'API ne peut pas la lancer) : `15 3 * * * cd <dossier du depot> && make purge-scope-history >> /var/log/recallfarm-purge.log 2>&1`
   (`docker compose run --rm migrate purge-scope-history`). Sans ce cron, rien ne casse : l'historique n'est simplement pas purge (registre T-12).
   Retour : `down` de la migration supprime fonctions et triggers et **deplace** la table dans le schema `rf_backup` (sans USAGE pour `rf_app`) :
   aucune ligne perdue, le `up` suivant la reprend. Le code d'avant relit `audit_log`. Pendant ce retour, les fermes vues seulement par un pull
   (veterinaire repasse membre, portee videe hors de l'API) ne sont pas nommees ; elles le sont de nouveau apres le `up`.
5. Postgres-exporter : `OBS_PG_USER=rf_monitor`, `OBS_PG_PASSWORD=$RF_MONITOR_PASSWORD` (plus le superutilisateur).
6. pgBackRest et `backup` gardent `POSTGRES_USER` (operations de sauvegarde, `pg_backup_start`) ; les secrets du depot (fichier `PITR_SECRETS_FILE`) ne sont
   plus lisibles depuis l'API (`pg_read_file`, `COPY PROGRAM` refuses).
**Retour arriere** (si l'API ne demarre pas avec `rf_app`) : remettre l'ancien `DATABASE_URL` (superutilisateur) dans le compose, poser `ALLOW_PRIVILEGED_DB_ROLE=1`, puis
`REASSIGN OWNED BY rf_owner TO <POSTGRES_USER>` si l'on veut aussi rendre la propriete (attention : `REASSIGN OWNED` agit aussi sur les BASES appartenant a `rf_owner` ; pour y revenir, rejouer `02-roles.sh`) (teste : `test-app-role.sh`, section « plan de retour »). Les donnees ne sont jamais touchees ;
les roles `rf_*` peuvent rester. **Preuve rejouable** : `bash infra/scripts/test-app-role.sh` (postgis jetable initialise comme la production, migrations par `rf_owner`, essais
d'attaque avec `rf_app`, base existante, retour). Les e2e tournent avec les deux roles : `TEST_DATABASE_URL` (proprietaire), `TEST_APP_DATABASE_URL` (`rf_app`), `DB_APP_ROLE=rf_app`.

## 7. Supervision et alertes
- Pile Prometheus + Alertmanager + Grafana + Loki : `make obs-min` (VM de 2 Go) ou `make obs`
  (`infra/observability/README.md`) ; 32 regles d'alerte testees (dossier 15 §2 et §8) ; ADR-009.
- **Notification** : `infra/observability/alertmanager/README.md`. Les canaux (email, webhook, SMS, Telegram) et les contacts
  d'astreinte se reglent dans `.env` ; **changer de canal ou de contact = modifier `.env` puis recreer le conteneur
  Alertmanager, sans redeployer le code**. Tant qu'aucun canal n'est configure, l'alerte `AucunCanalAlerte` s'affiche.
- Sondes : interne (`/v1/ready`) et publique (`OBS_PUBLIC_PROBE_URL=https://<domaine>/v1/ready`, DNS, nginx, TLS). Ajouter des
  sondes depuis 2 regions (dossier 15 §2) avec un moniteur externe (Uptime Kuma, healthchecks.io).
- Journaux : `docker compose logs api` ou Grafana > Explore > Loki ; le ConsoleLogger de Nest n'est pas du JSON ; Promtail
  masque telephones et IPv4 avant Loki. Rotation `json-file` de Docker (`max-size: 50m`, `/etc/docker/daemon.json`).
- Indicateurs metier : journal des envois (`/admin/messages`), tableau de bord de l'organisation.

### Curseur de synchro et migration 013 (RG-SYN-01)
Le curseur que le serveur renvoie a un appareil (`server_version` du pull) s'arrete sous la plus basse version encore detenue par une
transaction d'ecriture ouverte : une ecriture validee plus tard ne peut plus etre sautee. Contrepartie : une transaction d'ecriture
`ouverte longtemps` (session psql oubliee, import, requete bloquee) retient le curseur de **tous** les appareils : ils se croient a jour
(`has_more = false`, `server_version` inchange) et ne recoivent plus rien de nouveau jusqu'a sa fin.
- **Detecter** : jauge `rf_sync_cursor_hold_age_seconds` (age de la transaction qui retient le curseur, 0 si aucune) ; alertes demandees a devops :
  > 600 s warning, > 1800 s critical (docs/plan/requests.md). `rf_sync_cursor_lag` (versions) sert au tableau de bord seulement : sous trafic continu
  il est positif sans transaction bloquee.
- **Replica** : `rf_sync_safe_cursor()` refuse de s'executer sur un replica (`pg_is_in_recovery()`, erreur 55000) : les verrous ne sont pas visibles, le curseur
  n'y serait pas sur. Le pull lit toujours le primaire ; ne pas pointer l'API (ni la jauge) vers un replica.
- **Filet** : `DB_IDLE_IN_TX_TIMEOUT_MS` (defaut 60000) : PostgreSQL ferme une session de l'API restee inactive dans une transaction.
  Il ne couvre pas une session hors API (psql) ni une transaction qui travaille longtemps : voir ci-dessous.
- **Trouver et lever la retenue** (base de l'API) :
  ```sql
  SELECT l.pid, (l.classid::bigint << 32 | l.objid::bigint) AS cle, a.state, now() - a.xact_start AS age, a.usename, left(a.query, 80)
    FROM pg_locks l JOIN pg_stat_activity a USING (pid)
   WHERE l.locktype = 'advisory' AND l.mode = 'ShareLock' AND l.granted AND l.objsubid = 1
     AND l.database = (SELECT oid FROM pg_database WHERE datname = current_database())
   ORDER BY cle LIMIT 5;   -- la plus petite cle retient le curseur
  SELECT pg_terminate_backend(<pid>);   -- apres verification : la transaction est annulee, rien n'est perdu (l'appareil renvoie)
  ```
- **Migration 013** : remplace la fonction du trigger `rf_bump_sync_version()` et ajoute `rf_sync_safe_cursor()` ; aucune donnee touchee, aucun
  verrou de table. `down` restaure la fonction d'origine (retour a l'ancien comportement, sans retenue). Le retour a l'image precedente de l'API
  avec 013 appliquee est compatible. Hypotheses : `sync_version_seq` en CACHE 1 ; pas de `session_replication_role = replica` sur les ecritures.

## 8. Brancher les vrais fournisseurs
| Variable | Valeur | Effet |
|---|---|---|
| `SMS_PROVIDER=connector` + `PROVIDERS_CONFIG_FILE` (ou `http` + `SMS_HTTP_URL`) | agrégateur SMS (D-07) décrit en JSON | envois réels des OTP et rappels |
| `PAYMENT_PROVIDER=connector` + `PROVIDERS_CONFIG_FILE` | n'importe quel agrégateur décrit en JSON (ADR-002, `infra/providers/README.md`) | paiement réel |
| `PAYMENT_WEBHOOK_SECRET` | secret HMAC fourni par l'agrégateur | vérification des webhooks |
| `METRICS_TOKEN` | jeton aléatoire de 16 caractères au moins (`openssl rand -hex 24`), le même que celui du job Prometheus `api` | obligatoire en production : l'API refuse de démarrer sans lui ; protège `GET /v1/metrics` (Bearer) |
**L'API refuse de démarrer en production** avec `OTP_DEV_ECHO=true`, avec `SEED_ON_START=true` (sauf recette fictive : `ALLOW_DEMO_SEED=1` en plus, et l'entrypoint du conteneur applique la même règle avant le seed), avec un secret JWT / `PAYMENT_WEBHOOK_SECRET` / `INBOUND_SECRET` de moins de 32 caractères, identique à un autre ou contenant `change-me`. `deploy.sh` génère les secrets absents et **refuse** un `.env` dangereux (`infra/deploy/infomaniak/check-env.sh`, test : `test-check-env.sh`). Swagger (`/v1/docs`, `/v1/openapi.json`) est coupé en production (`ENABLE_SWAGGER=1` pour une recette fermée). Sans écho OTP, une recette se connecte avec de vrais SMS ou un fournisseur de test, pas avec `dev_code`.

## 9. Application mobile
L'APK est produit par la CI (job `mobile`, artefact `recallfarm-apk`) avec `API_BASE_URL` = URL publique `/v1`.
Distribution du pilote : lien direct ou Firebase App Distribution ; Google Play en V1.

**Mise à jour vers une version qui épingle le manifeste (ENGINES.md §4.6, Q-PAR-SPEC-01).** Une installation existante n'a
encore aucun manifeste enregistré pour sa ferme : jusqu'au premier tirage, elle résout avec les plus hautes versions
installées et n'applique **aucun** pack d'organisation. Le premier sync après la mise à jour tire le manifeste avant tout
envoi (dès que le réseau le permet) ; rien à faire côté serveur. Contrôle : sur un téléphone de coopérative, après le
premier sync, le libellé ou le rappel propre à l'organisation réapparaît. Une réponse 200 qui n'est pas le manifeste
(portail wifi, corps vide) est refusée et l'ancien manifeste est gardé (journal « params manifest pull failed »).

**Fuseau du déploiement (ENGINES.md §6).** `TZ` est obligatoire en production (nom IANA canonique, ex. `Africa/Douala` ;
ni décalage `+01:00`, ni abréviation `CET` : l'API s'arrête au démarrage). Sans `TZ` (hors production), le fuseau est
celui du pack `pays.<DEFAULT_COUNTRY>` dès que les packs sont lus, sinon UTC (journal `warn`) ; avant cette lecture
(quelques secondes au démarrage), les calculs faits — seed lancé sans `TZ` avant la lecture des packs — sont en UTC
(les crons ne s'enregistrent qu'à `listen`, après `prepareRuntime`, donc après cette lecture) ; les crons à heure fixe (`0 3 * * *` : agrégats, rétention) suivent l'heure locale du processus. D'où la
règle : toujours fixer `TZ` hors poste de développement. Une publication ou un retour arrière du pack de
`DEFAULT_COUNTRY` au studio met à jour ce fuseau sans redémarrage ; un `TZ` différent du pack est un journal `error`.

**URL de vérification des certificats (EF-VAC-06).** `PUBLIC_VERIFY_URL` est obligatoire en production et doit être en
`https://` (l'API refuse de démarrer sinon ; `infra/deploy/infomaniak/check-env.sh` le contrôle aussi). Cette URL est
encodée dans le QR de chaque certificat, imprimé dans les PDF et conservé dans les téléphones : une valeur fausse ne se
corrige pas rétroactivement. La charge signée du QR ne contient ni numéro de puce ni donnée du propriétaire ; les QR émis
avant ce correctif contiennent encore la puce dans leur charge (signée, donc non modifiable) : ils restent vérifiables,
`/certificates/verify` ne la renvoie jamais, et les téléphones les remplacent à la prochaine ouverture en ligne. **Note de version (app mobile)** : les caches de certificat écrits par une version antérieure (sans date d'acte signée) ne sont plus servis hors ligne ; le QR se recharge à la première ouverture en ligne. Valeur d'exemple `example.*` refusée en production.

**Ordre de déploiement des packs filière et de l'espèce des sujets (R-SPEC-1, R-SPEC-8, contrainte bloquante).**
Déployer **l'API v5 (R-SPEC-1) avant de distribuer l'appli v5** (R-SPEC-8). L'appli v5 tire l'espèce d'un chien des
packs du dernier manifeste de sa ferme (ENGINES.md §4.3, §4.6) ; l'API v5 ajoute au manifeste d'une ferme sans filière
canine la filière qui fournit le chien (`filiere.canin`). Une API plus ancienne ne l'y met pas : après le premier tirage,
le chien d'une ferme « volaille » n'a plus d'espèce, donc plus de protocole rage ni de rappel calculé sur le téléphone
(journal « SubjectSpecies: no species for entity "dog" »). Aucun repli d'amorçage n'est gardé (il contredirait §4.6).
Avant la distribution de l'APK : vérifier que le manifeste d'une ferme volaille contient la filière de repli, par exemple
`curl -sf -H "$AUTH" "$API/params/manifest?farm_id=<ferme volaille>" | grep -c filiere.canin` (attendu `1`). Une
installation existante mise à jour n'a pas de manifeste enregistré pour sa ferme : elle résout avec les packs installés
(le chien garde son espèce par `filiere.canin` embarqué) jusqu'au premier sync, qui tire le manifeste avant tout envoi.

**Sources de packs au démarrage (ENGINES.md §4.5).** Le sort de chaque source est décidé avant toute comparaison, puis
les sources publiables sont comparées entre elles et aux versions servies jusqu'à ce qu'aucune nouvelle erreur
n'apparaisse. Cette boucle est **conservatrice** : une source mise en `teste` à cause d'une autre source qui échoue
ensuite pour une autre raison reste en `teste` (journal `error` qui nomme l'autre source). Corriger la source fautive,
redémarrer, puis publier au studio la source restée en `teste` (ou lui donner un nouveau numéro).

## Conservation des données et journal d'audit (loi 2024/017)

- Tâche nocturne `RetentionService` (03:00) : suppressions de comptes échues, exports de plus de 7 jours, journaux d'envoi de plus de 24 mois,
  prospects, événements analytiques, audit de plus de 5 ans. L'historique de portée des appareils (`membership_scope_history`, registre T-12)
  est purgé à part, par le compte propriétaire : `make purge-scope-history` (cron de l'hôte, étape 4c de 6.6). Variables : `EXPORT_RETENTION_DAYS`, `LEADS_RETENTION_MONTHS`,
  `ANALYTICS_RETENTION_MONTHS`. Dans `EXPORTS_DIR`, seuls `csv/` et `account/` sont purgés.
- `audit_log` est en ajout seul (trigger). Correction exceptionnelle : migration `down` de `AuditLogAppendOnly`, correction, `up`, et noter
  l'intervention. Ne jamais retirer le trigger sans cette trace.
- `membership_scope_history` (migration 018) est en ajout seul (trigger) et `rf_app` n'y a que SELECT : c'est elle, et non plus `audit_log`, qui
  dit quelles fermes le pull demande a un telephone de purger (`revoked_farm_ids`). Elle est ecrite par `rf_sync_record_visible` (la meme
  instruction choisit les fermes livrees et les enregistre) et purgee par `rf_purge_membership_scope_history`, que seul `rf_owner` peut lancer :
  compte clos et anonymise depuis plus de 35 jours, ou ferme supprimee (ou absente) depuis plus de 5 ans. La date qui fait foi est celle de
  `scope_history_retention_proofs`, posee par la purge elle-meme la premiere nuit ou elle observe l'etat et retiree des qu'il ne tient plus
  (independante de la purge d'audit a 5 ans). Chaque couple purge est ecrit dans `audit_log` (`entity = 'membership_scope_history'`,
  `action = 'purge'`). Sans cron, rien n'est purge ; un cron interrompu retarde seulement la purge. Une ferme supprimee physiquement reste
  nommee aux telephones. Residu : `rf_app` ecrit les adhesions et consentements ; il peut faire enregistrer une visibilite reelle passagere
  (docs/security/modele-menace-revocation.md).
  Correction exceptionnelle : meme procedure que `audit_log` (`down`, correction, `up`).
- Après une restauration PITR, rejouer la suppression des comptes déjà exécutés : les sauvegardes (35 jours) contiennent encore leurs données.

## Recette sur le serveur partagé avec RecallVet (Infomaniak, décision D-01 du 2026-11-10)

Hébergement **provisoire** : recette et démonstration avec données fictives. Le pilote réel sera
déplacé au Cameroun (loi 2024/017) au passage en production réelle.

- Serveur : 179.237.97.57 (Infomaniak, Suisse), Ubuntu, 1 vCPU, 2 Go RAM + 2 Go swap, partagé avec RecallVet.
- Fichiers : `infra/deploy/infomaniak/` (surcharge compose avec limites mémoire ≈ 1 Go au total,
  passerelle sans port public, `deploy.sh`, blocs nginx pour `recallfarm.com`).
- Déploiement : `SSH_KEY=<clé du serveur> infra/deploy/infomaniak/deploy.sh` (construit les images sur le
  poste, les transfère, crée `.env` avec des secrets aléatoires au premier passage, démarre, contrôle `/v1/health`).
- Accès public : le nginx de RecallVet (80/443) relaie `recallfarm.com` vers `recallfarm-gateway` sur le réseau
  Docker `recallvet_recallvet`. Il faut : (1) l'enregistrement DNS A `recallfarm.com` et `www` → 179.237.97.57 ;
  (2) ajouter `infra/deploy/infomaniak/recallfarm.nginx.conf` à la configuration nginx de RecallVet ;
  (3) obtenir le certificat :
  `docker exec recallvet-certbot certbot certonly --webroot -w /var/www/certbot -d recallfarm.com -d www.recallfarm.com`.
- Contrôle sans DNS : `ssh ubuntu@179.237.97.57 curl -s http://127.0.0.1:8090/v1/health`.
- Sauvegardes : profil `backup` actif, dumps dans `/home/ubuntu/backups/recallfarm`.

### État au 2026-11-10
- **En ligne : https://recallfarm.com** (certificat Let's Encrypt jusqu'au 2027-02-08, `www` et HTTP redirigés).
- Fichier nginx actif : `/home/ubuntu/recallvet/docker/nginx/ssl/sites/recallfarm.conf` (= `infra/deploy/infomaniak/recallfarm.nginx.conf`) ;
  ligne `include` aussi proposée dans le dépôt RecallVet (branche `chore/nginx-include-sites`).
- **Renouvellement des certificats à rétablir** : le conteneur `recallvet-certbot` est arrêté (sortie 255) ; en attendant :
  `cd recallvet && docker compose -f docker-compose.prod.yml run --rm --entrypoint certbot certbot renew && docker exec recallvet-nginx nginx -s reload`.
