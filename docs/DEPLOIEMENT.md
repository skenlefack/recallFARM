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

## 6. Sauvegardes et restauration (RB-05)
- `make backup` démarre le service `backup` : un `pg_dump -Fc` par jour dans `BACKUP_DIR`, empreinte SHA-256, rétention 14 jours.
- Copier `BACKUP_DIR` hors de la machine (rclone vers un stockage dans le pays) : objectif RPO 24 h au pilote, 1 h en V1 (WAL, dossier `15`).
- Sauvegarder aussi le volume `apikeys` (clés de signature) **une fois**, au coffre : sans elles, les certificats QR émis ne sont plus vérifiables.
- Restauration : `make restore FILE=backups/recallfarm-AAAAMMJJ....dump`. Tester la restauration chaque mois (RB-06).

## 7. Supervision minimale
- `docker compose ps` et la sonde `GET /v1/ready` (base + Redis) dans un moniteur externe (Uptime Kuma, healthchecks.io).
- Journaux JSON de l'API : `docker compose logs api` ; rotation par le pilote `json-file` de Docker (`max-size: 50m`, à régler dans `/etc/docker/daemon.json`).
- Indicateurs métier : journal des envois (`/admin/messages`), tableau de bord de l'organisation.

## 8. Brancher les vrais fournisseurs
| Variable | Valeur | Effet |
|---|---|---|
| `SMS_PROVIDER=connector` + `PROVIDERS_CONFIG_FILE` (ou `http` + `SMS_HTTP_URL`) | agrégateur SMS (D-07) décrit en JSON | envois réels des OTP et rappels |
| `PAYMENT_PROVIDER=connector` + `PROVIDERS_CONFIG_FILE` | n'importe quel agrégateur décrit en JSON (ADR-002, `infra/providers/README.md`) | paiement réel |
| `PAYMENT_WEBHOOK_SECRET` | secret HMAC fourni par l'agrégateur | vérification des webhooks |
Désactiver `OTP_DEV_ECHO` et `SEED_ON_START` avant toute ouverture au public.

## 9. Application mobile
L'APK est produit par la CI (job `mobile`, artefact `recallfarm-apk`) avec `API_BASE_URL` = URL publique `/v1`.
Distribution du pilote : lien direct ou Firebase App Distribution ; Google Play en V1.

**Mise à jour vers une version qui épingle le manifeste (ENGINES.md §4.6, Q-PAR-SPEC-01).** Une installation existante n'a
encore aucun manifeste enregistré pour sa ferme : jusqu'au premier tirage, elle résout avec les plus hautes versions
installées et n'applique **aucun** pack d'organisation. Le premier sync après la mise à jour tire le manifeste avant tout
envoi (dès que le réseau le permet) ; rien à faire côté serveur. Contrôle : sur un téléphone de coopérative, après le
premier sync, le libellé ou le rappel propre à l'organisation réapparaît. Une réponse 200 qui n'est pas le manifeste
(portail wifi, corps vide) est refusée et l'ancien manifeste est gardé (journal « params manifest pull failed »).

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
