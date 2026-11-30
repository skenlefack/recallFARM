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
| `postgres` | postgis/postgis:16-3.4 | base principale | volume `pgdata` |
| `redis` | redis:7-alpine | verrous de l'ordonnanceur, débit | volume `redisdata` |
| `iot-simulator` *(profil demo)* | `recallfarm/api` | mesures de capteurs simulées | — |
| `backup` *(profil backup)* | postgis/postgis:16-3.4 | `pg_dump` quotidien, rétention | dossier `BACKUP_DIR` |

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

## 6. Sauvegardes et restauration (RB-05, RB-06)
**Objectifs** (dossier 15 §2) : RPO 1 h, RTO 4 h. **Etat reel au pilote** : dump quotidien, donc RPO reel **24 h**
(ecart assume tant que l'archivage WAL n'existe pas, Q-OBS-04) ; RTO mesure ci-dessous. Conservation 35 jours.

**Sauvegarder.** `make backup` demarre le service `backup` : toutes les 24 h `infra/scripts/backup.sh` produit
`recallfarm-AAAAMMJJTHHMMSSZ.dump` (pg_dump `-Fc`, snapshot coherent), un `.manifest` (nombre de lignes de chaque
table, lu dans le meme snapshot) et un `.sha256`. Si `BACKUP_PASSPHRASE_HOST_FILE` pointe un fichier hors depot
(`openssl rand -base64 48 > /etc/recallfarm/backup.pass; chmod 600`), le dump est chiffre AES-256 (`.dump.enc`) ; sans
cela le script avertit « NON chiffree » : ne jamais copier un dump non chiffre hors machine. Rotation :
`BACKUP_RETENTION_DAYS` (35). Copier `BACKUP_DIR` (dump + manifeste + empreinte) hors de la machine, dans une autre
zone (rclone vers un stockage dans le pays) ; ranger la phrase de passe au coffre, **separee** des sauvegardes.
Sauvegarder aussi le volume `apikeys` (cles de signature) **une fois**, au coffre : sans elles, les certificats QR
emis ne sont plus verifiables.

**Prouver une sauvegarde (a faire chaque mois, RB-06).**
```bash
make restore-verify FILE=recallfarm-20261129T020000Z.dump.enc   # nom du fichier dans BACKUP_DIR
```
`restore-verify.sh` verifie l'empreinte, dechiffre, restaure dans une base vierge jetable (`rf_restore_check_*`),
controle PostGIS, le nombre de migrations (`MIN_MIGRATIONS`), l'egalite du nombre de lignes de chaque table avec le
manifeste, puis supprime la base jetable. Code retour 0 = restauration prouvee. Noter date, fichier, duree et
resultat dans le proces-verbal d'exploitation. `make test-backup` (et le workflow `restore-drill.yml`, chaque 1er du
mois) rejoue la chaine sur des donnees de test et verifie que les 4 cas d'echec sont detectes.

**Restaurer apres sinistre (RB-05), pas a pas.**
1. Decider et noter l'heure ; ouvrir l'incident ; prevenir les eleveurs si la coupure depasse 30 min (SMS de service).
2. Arreter l'ecriture : `docker compose stop api gateway` (la base reste seule).
3. Choisir la sauvegarde la plus recente dont `restore-verify` est vert ; recuperer dump, `.manifest` et `.sha256`
   depuis la copie hors machine dans `BACKUP_DIR` ; recuperer la phrase de passe au coffre.
4. **Repeter la preuve sur une base jetable** : `make restore-verify FILE=...` (2 a 10 min selon la taille).
5. Restaurer pour de vrai. Sur une base vierge (volume neuf) :
   `docker compose exec -T postgres pg_restore -U recallfarm -d recallfarm --no-owner --clean --if-exists < recallfarm-....dump`
   (dump chiffre : `openssl enc -d -aes-256-cbc -pbkdf2 -iter 200000 -pass file:backup.pass -in X.dump.enc -out X.dump`
   d'abord ; un `.dump.enc` ne se pipe pas a pg_restore tel quel). `make restore FILE=...` fait la meme chose pour un `.dump` en clair.
6. Redemarrer : `docker compose up -d api gateway` ; l'API applique les migrations manquantes au demarrage ;
   verifier `GET /v1/ready`, la connexion d'un compte de test et la synchro d'un mobile.
7. Les telephones renvoient leurs changements non synchronises (hors ligne d'abord) : la perte reelle est donc
   inferieure au RPO pour les eleveurs actifs. Les paiements des dernieres heures : rapprochement manuel (RB-04).
8. Rediger le compte rendu : heure de coupure, sauvegarde utilisee, perte estimee, duree totale (cible RTO 4 h).

**Rejouee.** Etape 4 rejouee en local le 2026-11-29 : verification complete d une base de 46 tables /
9 migrations en 10 s (donnees de test, petite base) ; exercice complet (etapes 1 a 8) a faire sur la recette avant le pilote.

## 7. Supervision et alertes
- Pile Prometheus + Grafana + Loki : `make obs`, `infra/observability/README.md` (tableau de bord SLO, 12 alertes
  du dossier 15 §8, journaux des conteneurs). Decision : ADR-009.
- Sondes externes depuis 2 regions (dossier 15 §2) en complement : `GET /v1/ready` (base + Redis) dans un
  moniteur externe (Uptime Kuma, healthchecks.io).
- Journaux JSON de l'API : `docker compose logs api` ou Grafana > Explore > Loki ; rotation par le pilote `json-file`
  de Docker (`max-size: 50m`, a regler dans `/etc/docker/daemon.json`).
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
Désactiver `OTP_DEV_ECHO` et `SEED_ON_START` avant toute ouverture au public.

## 9. Application mobile
L'APK est produit par la CI (job `mobile`, artefact `recallfarm-apk`) avec `API_BASE_URL` = URL publique `/v1`.
Distribution du pilote : lien direct ou Firebase App Distribution ; Google Play en V1.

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
