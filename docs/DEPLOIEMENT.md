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
| `postgres` | `recallfarm/postgres:${PG_IMAGE_TAG}` (Debian 12, construite par `infra/postgres/Dockerfile`, ADR-012) | base principale | volume `pgdata` |
| `redis` | redis:7-alpine | verrous de l'ordonnanceur, débit | volume `redisdata` |
| `iot-simulator` *(profil demo)* | `recallfarm/api` | mesures de capteurs simulées | — |
| `backup` *(profil backup)* | `recallfarm/postgres:${PG_IMAGE_TAG}` | `pg_dump` quotidien, rétention | dossier `BACKUP_DIR` |

## 2. Dimensionnement du pilote
300 utilisateurs, ~50 000 rappels par an : **2 vCPU, 4 Go de RAM, 40 Go SSD** suffisent largement (pic mesuré < 5 % CPU).
Prévoir 8 Go de RAM au-delà de 5 000 utilisateurs, puis séparer la base (dossier `15` §2).

## 3. Première installation
```bash
# Ubuntu 24.04, Docker Engine ≥ 24 et le plugin compose
git clone <dépôt> recallfarm && cd recallfarm
make env          # crée .env avec des secrets aléatoires et le poivre des essais (§6.8, à sauvegarder au coffre)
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

**À vérifier avant la mise à jour qui borne les envois SMS (P1.3, revue MboaSMS)** : dans `providers.json`,
`sms.send` et `whatsapp.send` doivent tenir en 30 000 ms au pire, soit essais × `timeout_ms` + pauses
(`timeout_ms` vaut 15 000 par défaut) ; avec une authentification OAuth2, chaque essai compte
2 × (`auth.token_timeout_ms` + `timeout_ms`), `token_timeout_ms` valant 15 000 par défaut. Sinon l'API refuse de
démarrer (« duree maximale d'un envoi … ») : réduire `timeout_ms`, `token_timeout_ms` ou `retry.max_attempts`
avant de déployer. Vérification à sec : `PROVIDERS_CONFIG_FILE=… node -e "require('./dist/connectors/connector-registry').ConnectorRegistry.fromEnv()"`
dans le conteneur API de la nouvelle image. Nouvelles séries à suivre : `rf_sms_sent_total{status="pending"|"unknown"}`,
`rf_notifications_deferred_total{source,outcome}` (`outcome="lost"` : rappels reportés qui ne partiront pas le jour même).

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

Longueur des expressions (Q-PAR-WF-03, EXPRESSIONS.md « Budget ») : à partir de cette version, les trois moteurs (API,
mobile, web) refusent **avant analyse** une expression de plus de **1 000 unités de code UTF-16** (erreur `budget` : la
règle d'alerte ne se déclenche plus, le champ calculé reste vide, la garde de workflow bloque sa transition). **Contrôle
bloquant AVANT le déploiement** : aucune version publiée ou retirée en base ne doit porter une expression plus longue
(les packs du dépôt en ont au plus 139 caractères). La requête compte en UTF-16 comme les moteurs (un emoji = 2) :
```bash
docker compose exec -T postgres psql -U recallfarm -d recallfarm <<'SQL'
SELECT DISTINCT p.code, v.version, v.status, k.key,
       length(e #>> '{}') + length(regexp_replace(e #>> '{}', '[^\U00010000-\U0010FFFF]', '', 'g')) AS unites_utf16
  FROM param_pack_versions v
  JOIN param_packs p ON p.id = v.pack_id
 CROSS JOIN unnest(ARRAY['when', 'warn', 'expr', 'visible_if', 'required_if', 'guard', 'condition']) AS k(key)
 CROSS JOIN LATERAL jsonb_path_query(v.content, ('lax $.**.' || k.key)::jsonpath) AS e
 WHERE v.status IN ('publie', 'retire')
   AND jsonb_typeof(e) = 'string'
   AND length(e #>> '{}') + length(regexp_replace(e #>> '{}', '[^\U00010000-\U0010FFFF]', '', 'g')) > 1000
 ORDER BY 1, 2, 4;
SQL
```
Résultat attendu : **0 ligne**. Sinon : ne pas déployer ; publier d'abord au studio (version actuelle de l'API) une version
corrigée qui raccourcit l'expression, puis prévenir l'architecte pour les versions retirées listées (ADR-007 : une version
publiée est immuable ; un retour arrière vers elle rendrait `budget`). Requête vérifiée sur PostgreSQL 16 avec des
versions publiée, retirée et brouillon (1 000 unités : rien ; 1 001 caractères accentués ou 496 emoji + 9 : signalés ;
brouillon ignoré) ; clé `warn` ajoutée le 2026-12-01 (Q-PAR-WF-05 e) et revérifiée (`warn` de 1 001 caractères ou
496 emoji + 9, publiée ou retirée : signalée ; 1 000 : rien ; brouillon ignoré ; 0 ligne sur le schéma migré).

Les seuils des capteurs ne viennent pas seulement des packs : l'API évalue aussi `config.warn_when` et
`config.alert.when` de chaque capteur (`devices`, saisis par l'API des capteurs, pas par le studio). Au-delà de
1 000 unités, ces conditions valent `budget` (alerte jamais déclenchée). Même contrôle, à lancer aussi :
```bash
docker compose exec -T postgres psql -U recallfarm -d recallfarm <<'SQL'
SELECT d.id, d.farm_id, k.key,
       length(k.src) + length(regexp_replace(k.src, '[^\U00010000-\U0010FFFF]', '', 'g')) AS unites_utf16
  FROM devices d
 CROSS JOIN LATERAL (VALUES ('warn_when', d.config ->> 'warn_when'), ('alert.when', d.config #>> '{alert,when}')) AS k(key, src)
 WHERE d.deleted_at IS NULL AND k.src IS NOT NULL
   AND length(k.src) + length(regexp_replace(k.src, '[^\U00010000-\U0010FFFF]', '', 'g')) > 1000
 ORDER BY 2, 1, 3;
SQL
```
Résultat attendu : **0 ligne** ; sinon raccourcir la condition du capteur listé avant le déploiement. Vérifiée sur
PostgreSQL 16 (1 001 unités dans `warn_when` ou `alert.when` : signalé ; 1 000 : rien ; capteur supprimé ignoré ;
0 ligne sur le schéma migré).

**Réglages de ferme rejetés par la nouvelle pile — étape BLOQUANTE de référence** (Q-PAR-WF-06 points 1-3, ADR-015,
revue v9-resolution-f M3 et n1). À partir de cette version, les réglages de ferme sont fermés par défaut (seule une
politique explicite non `verrouillee` d'un pack ouvre une propriété), les objets de sécurité sont verrouillés dans les
packs (`pays.CM` 1.3.0, `global.core` 1.1.0, `filiere.volaille` 1.2.0, `filiere.canin` 1.2.0), une valeur non objet sous
une forme gouvernée est refusée et une ferme ne déclare plus de politique (`override`). Une ligne déjà enregistrée et
désormais refusée n'est jamais réécrite : elle est rejetée à chaque résolution (inerte) et visible dans
`GET /v1/farms/{id}/settings` (`rejected`). **Avant le déploiement**, dans chaque environnement (pilote compris), avec
l'image de la NOUVELLE version (son moteur et ses packs), rejouer le vrai moteur sur les réglages enregistrés :
```bash
TAG=<nouvelle version> docker compose run --rm --no-deps api node dist/scripts/audit-farm-settings.js   # lecture seule
# poste de developpement : cd apps/api && npm run params:audit-farm-settings
```
Sortie TSV `farm_id  object  property  reason` puis un bilan (`N ferme(s) avec reglages, M ligne(s) rejetee(s)`) ; code de
sortie 0 sans ligne, 2 sinon. Pour chaque ferme : sa pile réelle (`stackFor` : pays, filières, déploiement progressif,
pack de son organisation), les sources du dépôt qui seront importées au démarrage (version strictement plus haute ;
`--sans-sources` pour la pile servie seule), puis la même fonction que la route (`farmSettingsRejections` : contrôles de
route `objet_inconnu`, `valeur_non_objet`, `expression`, `trop_volumineux`, puis le moteur au niveau ferme). **Attendu :
0 ligne** ; sinon décision de l'orchestrateur avant le déploiement (aucune réécriture automatique de `farm_settings`),
sortie collée dans le rapport de déploiement. Volumétrie : une résolution par pile distincte, bornée par 32 Kio par ferme.

**Si l'audit trouve des lignes — recalcul des rappels (revue v9 m2, n4).** Passer à la ferme fermée ne déclenche aucun recalcul :
un réglage devenu inerte sur un objet que la nouvelle version de pack ne change pas laisse les rappels déjà enregistrés
calculés avec l'ancien réglage, jusqu'au prochain acte du sujet. Pour chaque `farm_id` listé, après le déploiement :
```bash
TAG=<nouvelle version> docker compose run --rm --no-deps api node dist/scripts/recompute-farm.js <farm_id>
# poste de développement : cd apps/api && npm run reminders:recompute-farm -- <farm_id>
```
Le script recalcule les rappels ouverts de chaque sujet (lots, chiens, animaux) de la ferme, un sujet à la fois, par le même service que
l'API ; il n'écrit jamais `farm_settings`. Sortie : `N sujet(s), M recalculé(s), K en échec` ; code 0, ou 2 si un sujet a échoué
(le relancer). Noter les fermes recalculées dans le rapport de déploiement.

**Recalcul en attente par sujet** (table `reminder_recompute_pending`, migration 019 ; à ne pas confondre avec le marqueur
`recompute_pending` par version de pack, ADR-007). Un acte poussé dont le recalcul des rappels échoue de façon inattendue est quand même
appliqué ; son sujet attend dans cette table (ids et type d'erreur, rien de personnel). L'API le reprend toute seule : au démarrage puis
toutes les 10 minutes (verrou `scheduler:reminder-recompute-pending`, un sujet par transaction, `FOR UPDATE SKIP LOCKED`, donc
plusieurs instances sans doublon). Un échec double le délai (10 min, plafond 24 h) ; après `RECOMPUTE_MAX_RETRIES` essais la ligne est
**abandonnée** (`abandoned_at`) : elle reste visible et n'est plus reprise. Suivi : jauges `rf_reminder_recompute_pending{state}` et
`rf_reminder_recompute_oldest_pending_seconds` ; alerte `ReminderRecomputePendingStuck` (plus ancien > 1 h, abandonnés compris).
```sql
SELECT subject_type, subject_id, attempts, last_error, since, next_attempt_at, abandoned_at FROM reminder_recompute_pending ORDER BY since;
```
Horloges synchronisées (NTP) sur les serveurs : requises pour les autres délais (reprise, verrous, baux de synchro) ; le marqueur
lui-même n'en dépend pas (un recalcul n'efface que la version de `marked_at` qu'il a lue ou écrite).

Attendu : 0 ligne en régime normal. **Ligne abandonnée** : lire `last_error` et les journaux de l'API (`recalcul en attente par sujet`),
corriger la cause (réglage de ferme, pack), puis `UPDATE reminder_recompute_pending SET abandoned_at = NULL, attempts = 1,
next_attempt_at = now() WHERE subject_id = '<uuid>'` : la reprise suivante la traite ; ou recalculer la ferme avec le script ci-dessus
(un recalcul réussi efface la ligne). **Avant un `down` de la migration 019** : laisser tourner la reprise jusqu'à ce que la table soit
vide (les marqueurs sont perdus au `down`, le prochain acte du sujet recalcule).

Pré-filtre SQL rapide (optionnel, sans l'image) : il ne relève **qu'une partie** des formes refusées — non objet sous
politique pointée ou seuil gouverné, `override` déclaré par la ferme — et rate notamment un objet `params` posé sur un
`params` absent ou `null` sous une politique nue restrictive, un objet posé sur une propriété absente sous une politique
pointée, et toutes les propriétés désormais fermées par défaut (revue v9-resolution-f n1). Le script ci-dessus fait foi :
```bash
docker compose exec -T postgres psql -U recallfarm -d recallfarm <<'SQL'
WITH pol AS (
  SELECT DISTINCT (o ->> 'kind') || ':' || (o ->> 'code') AS ref,
         CASE WHEN k LIKE '%.%' THEN split_part(k, '.', 1) ELSE 'params' END AS prop
    FROM param_pack_versions v
   CROSS JOIN LATERAL jsonb_array_elements(CASE WHEN jsonb_typeof(v.content -> 'objects') = 'array' THEN v.content -> 'objects' ELSE '[]'::jsonb END) AS o
   CROSS JOIN LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(o -> 'override') = 'object' THEN o -> 'override' ELSE '{}'::jsonb END) AS k
   WHERE v.status = 'publie'
     AND (o -> 'override' -> k ->> 'policy') IS DISTINCT FROM 'libre'
), objets AS (
  SELECT fs.farm_id, e.key AS objet, e.value AS partiel
    FROM farm_settings fs
   CROSS JOIN LATERAL jsonb_each(CASE WHEN jsonb_typeof(fs.overrides) = 'object' THEN fs.overrides ELSE '{}'::jsonb END) AS e
   WHERE jsonb_typeof(e.value) = 'object'
)
SELECT o.farm_id, o.objet, p.key AS propriete, 'forme non objet (f)' AS motif, p.value AS valeur
  FROM objets o
 CROSS JOIN LATERAL jsonb_each(o.partiel) AS p
  JOIN pol ON pol.ref = o.objet AND pol.prop = p.key
 WHERE jsonb_typeof(p.value) <> 'object'
UNION ALL
SELECT o.farm_id, o.objet, 'override', 'politique declaree par la ferme (b)', o.partiel -> 'override'
  FROM objets o
 WHERE o.partiel ? 'override'
 ORDER BY 1, 2, 3;
SQL
```
0 ligne au pré-filtre ne dispense pas du script ; une ligne du pré-filtre se confirme par le script. Pour chaque ferme
listée par le script : prévenir le propriétaire ou la coopérative, puis réécrire ses réglages sans la propriété en cause
(`PUT /v1/farms/{id}/settings`, qui refuse ces formes en 422). La requête ratisse large (toutes les versions publiées, tous les packs d'organisation ; une politique sans point compte
pour `params`) : vérifier chaque ligne avant d'écrire à l'éleveur. Vérifiée sur PostgreSQL 16 : `recurring` `null` et
`[400]`, `params` `5`, `override` déclaré par la ferme : signalés ; seuil objet dans les bornes, champ `libre`, étape
modifiée (`route`), politique d'un brouillon, `overrides` non objet : ignorés ; 0 ligne sur le schéma migré après les e2e.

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
   **Si T precede la bascule Debian 11 -> 12** (stanza d'avant la migration, volume physiquement Debian 11) : `rf-entrypoint` refuse de demarrer (code 78) : suivre d'abord la procedure de 6.5 (« PITR anterieur a la bascule » : `RF_COLLATION_MIGRATION=1`, demarrage, REINDEX + REFRESH sur les trois bases, `rf-mark-glibc`, retrait de la variable, `--force-recreate`).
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

### 6.5 Image PostgreSQL/PostGIS Debian 12 et migration d'un volume cree sous Debian 11 (ADR-012, RB-03)
**Image de production** : `recallfarm/postgres:${PG_IMAGE_TAG}` (defaut `16.16-pg3.5.3-r1`, dans `docker-compose.yml`), construite par `infra/postgres/Dockerfile` :
`postgres:16-bookworm@sha256:cd0e9518...` (PostgreSQL 16.16, Debian 12, glibc 2.36) + correctifs Debian d'un **snapshot date** (`DEBIAN_SNAPSHOT`) + PostGIS **3.5.3** (version exacte, depot
d'archive PGDG : PGDG ne sert plus que 3.7 sur bookworm) + pgBackRest **2.59.3** (famille 2.59 de la production actuelle, en `hold`) + jq ; `gosu` (binaire Go vulnerable) remplace par un script sur `setpriv`.
Scan Trivy (`--severity HIGH,CRITICAL --ignore-unfixed`) : **0 vulnerabilite**. Rescan :
`docker run --rm -v /var/run/docker.sock:/var/run/docker.sock aquasec/trivy image --scanners vuln --severity HIGH,CRITICAL --ignore-unfixed --exit-code 1 recallfarm/postgres:16.16-pg3.5.3-r1`.

**Tag versionne, image de retour conservee.** Toute reconstruction voulue (nouveau condensat de base, nouveau snapshot Debian, nouvelle version) **monte le suffixe** (`-r1` -> `-r2`) dans le defaut
de `PG_IMAGE_TAG` de `docker-compose.yml` : `deploy.sh` transfere ce tag (`docker load` n'ecrase donc jamais l'image precedente) et l'ancienne image reste sur le serveur. **Ne jamais** `docker image prune -a`
avant la validation d'une montee ; retour d'image = remettre l'ancien tag (`PG_IMAGE_TAG=<ancien>` dans `.env`). Un `deploy.sh` ne change rien en silence : le contenu est fige par les ARG du Dockerfile (condensat de base, snapshot Debian,
versions de PostGIS et de pgBackRest) ; le drill mensuel (`restore-drill.yml`) reconstruit **sans cache et en retirant la base** (`--pull --no-cache`) : c'est lui qui signale une archive PGDG retiree. La CI construit avec le meme Dockerfile et le meme tag.

**Le piege** : un volume cree sous Debian 11 (glibc 2.31) contient des index de texte tries avec les regles de l'ancienne glibc. Sous glibc 2.36 le serveur affiche
`database "recallfarm" has a collation version mismatch` et un index libc peut renvoyer des resultats faux **sans erreur** (mesure sur une collation `sv_SE` : 342 lignes sur 9025 introuvables par l'index apres ouverture,
`pg_amcheck` : `high key invariant violated`). Les ordres `en_US`, `fr_FR`, `cs_CZ`, `tr_TR`, `da_DK`, `pl_PL`, `hu_HU`, `et_EE` sont identiques entre 2.31 et 2.36 sur 1,7 million de chaines : le risque depend des collations utilisees ;
on le traite comme certain. **Verrous** (le premier qui voit le probleme arrete) : (1) `deploy.sh` (etape 5/6, `check-pg-image.sh`) lit le **volume** : marqueur `PG_GLIBC` (ecrit a l'initdb par `init/00-glibc-marker.sh`) contre la glibc de la nouvelle image ; refuse
(code 3) un volume Debian 11, un volume **sans marqueur** (cree avant ce verrou), meme pile arretee ou image renommee, sauf `PG_DEB12_MIGRATED=1` (secours) ; **refuse aussi** un `PGDATA_VOLUME` du `.env` dont le volume n'existe pas (migration en cours, code 4) ; puis `stop-api-if-pg-changes.sh` **arrete api, gateway** avant de recreer postgres quand son image change ;
(2) l'image elle-meme (`rf-entrypoint`) **refuse de demarrer** PostgreSQL (code 78) sur un volume de glibc differente ou sans marqueur, quelle que soit la facon de lancer la pile (`make up`, `$DC`, `docker run`), sauf `RF_COLLATION_MIGRATION=1` ;
(3) la **sonde de sante** (`rf-healthcheck`) echoue tant qu'une base a une collation perimee : `migrate` et `api` (`depends_on: service_healthy`) ne demarrent pas. Preuve : `bash infra/scripts/test-collation-guard.sh`.
**Construction** : les sources Debian du snapshot portent `Check-Valid-Until: no` (le Release d'origine expire en ~7 jours ; le snapshot est date et immuable, la signature reste verifiee), non teste a froid avec un snapshot de 30 jours : `bash infra/scripts/test-image-build-old-snapshot.sh`.
Deux chemins, A recommande.

**Regle de livraison (L1).** `deploy.sh` normal **ne se lance jamais** pendant une migration : entre A.0 et A.11 ni entre B.0 et B.6. Les nouveaux fichiers (compose, `infra/postgres`, tag d'image) arrivent par
`SSH_KEY=... infra/deploy/infomaniak/deploy.sh --files-only` (etapes 1 a 3 : images construites et chargees, fichiers envoyes ; **aucun** demarrage, arret ou recreation, pas de `.env` touche, garde sautee), a faire en **A.0 / B.0**, ancien postgres toujours en marche.
**Verrou explicite (N3)** : `RF_MIGRATION_IN_PROGRESS=1` dans le `.env` pendant TOUTE la migration (pose en A.1 ou B.0, **retire en A.11 ou B.6**) : `deploy.sh` normal (`check-pg-image.sh`, code 4, non contournable par `PG_DEB12_MIGRATED`) et `check-env.sh` refusent ; `--files-only` l'accepte. `deploy.sh` refuse aussi, de toute facon, si `PGDATA_VOLUME` est defini dans le `.env` et que ce volume n'existe pas (code 4, **non contournable** : sinon `migrate` et l'API demarreraient sur une base vide avant le `pg_restore`). Apres la migration (A.11 ou B.6),
`deploy.sh` redevient normal et **sans** `PG_DEB12_MIGRATED` : le marqueur `PG_GLIBC` du volume est present. `PG_DEB12_MIGRATED=1` n'a plus d'usage courant (secours d'un exploitant qui assume le risque).

**Sortie de secours (V3) : le refus de `rf-entrypoint` est un faux positif** quand seul le marqueur manque (volume cree par `docker run` ou par une image anterieure a ce verrou, **dont la glibc est la meme** que celle de l'image : verifier `ldd --version` dans l'ancien conteneur et `datcollversion` = version reelle) :
`RF_COLLATION_MIGRATION=1` dans `.env`, `$DC up -d postgres`, `$DC exec -u postgres postgres rf-mark-glibc`, retirer la variable, `$DC up -d --force-recreate postgres` : **aucun REINDEX**. Si la glibc differe : chemin A ou B, jamais ce raccourci. Le marqueur est ecrit aussi sans le montage de `init/` (le script est dans l'image).

**Variables.** `DC="docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml -f docker-compose.pitr.yml"` (comme 6.3 ; PITR en dernier). **Sans PITR** (recette D-01, pas de `PITR_S3_*`) : `DC="docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml"` ; sauter alors A.5b et A.9 (pas de stanza) et la mention de `pgbackrest` partout ; la sauvegarde logique (6.2) est le seul filet. L'ancien volume s'appelle
`recallfarm_pgdata` (defaut de `PGDATA_VOLUME`). **Le volume `apikeys` (cles Ed25519) n'est jamais touche** : ne pas changer le nom du projet compose (`name: recallfarm`) et ne pas utiliser `down -v`.

#### Chemin A (recommande) : volume NEUF + restauration logique
0. **A.0 Livrer les fichiers** (ancien postgres et api toujours en marche) : `deploy.sh --files-only` (voir la regle de livraison ci-dessus), puis ouvrir une session sur le serveur dans le dossier de deploiement.
Les index sont reconstruits par `pg_restore` avec la glibc du serveur : ni REINDEX ni collation heritee. Docker ne renomme pas les volumes : on cree un **second volume** et on garde l'ancien intact.
1. **Fermer** et **poser `RF_MIGRATION_IN_PROGRESS=1` dans le `.env`** : `$DC --profile backup stop gateway api iot-simulator backup pgbackrest` (il n'y a pas de service `worker` : l'ordonnanceur est dans `api`). Garder `redis`. Noter l'heure.
2. **Sauvegarde finale** (6.2) : `$DC --profile backup run --rm --no-deps backup sh /scripts/backup.sh` puis `make restore-verify FILE=recallfarm-....bundle.enc`. Noter la stanza PITR actuelle (`$DC exec -T pgbackrest pgbackrest info`) :
   elle **reste dans le depot** pour une restauration anterieure a la bascule. Extraire `db.dump` comme en 6.4 (etape 3, sans laisser de clair).
3. **Arreter l'ancien postgres** : `$DC stop postgres`. Ne rien supprimer : `docker volume inspect recallfarm_pgdata` doit rester present. Noter l'ancienne image (`docker inspect -f '{{.Config.Image}}' recallfarm-postgres-1`).
4. **`.env`** : `PGDATA_VOLUME=recallfarm_pgdata_deb12` et `PITR_STANZA=recallfarm-deb12`. Le nouvel `initdb` a un autre `system-id` : `stanza-create` sous l'ancien nom est refuse
   (`backup and archive info files exist but do not match the database`) et l'archivage echouerait (`pg_wal` gonflerait jusqu'au disque plein, RPO retombe a 24 h). Plusieurs stanzas coexistent dans le meme depot.
5. **Construire et demarrer le nouveau postgres sur le volume neuf** : `$DC up -d --build postgres` ; `docker volume ls | grep pgdata` montre les deux volumes ; `$DC ps postgres` doit etre `healthy` (volume neuf). `02-roles.sh` a cree `rf_owner` et `rf_app`.
   **5b. Demarrer tout de suite le sidecar** : `$DC up -d pgbackrest` (cree la stanza `recallfarm-deb12`, `check`, sauvegarde complete). Sans cela `archive_command` echoue pendant la restauration : les WAL du `pg_restore` s'accumulent dans `pg_wal` et, sur une grosse base, le disque se remplit (PANIC, restauration a refaire ; l'ancien volume reste intact).
6. **Restaurer** (superutilisateur, comme 6.4 etape 4) : `$DC exec -T postgres pg_restore -U recallfarm -d recallfarm --no-owner --single-transaction --exit-on-error < "$D/db.dump"` ; puis effacer le clair (`shred -u`).
7. **Rejouer `02-roles.sh` APRES la restauration** : `$DC exec -T postgres sh /docker-entrypoint-initdb.d/02-roles.sh`. `--no-owner` a donne **tous** les objets au superutilisateur ; sans cette etape `migrate`
   (`rf_owner`) echoue sur ALTER/GRANT et les fonctions `SECURITY DEFINER` (ex. `rf_sync_cursor_hold_age`) s'executeraient en superutilisateur. Controle :
   `$DC exec -T postgres psql -U recallfarm -d recallfarm -Atc "SELECT count(*) FROM pg_proc p WHERE p.pronamespace='public'::regnamespace AND p.prosecdef AND p.proowner IN (SELECT oid FROM pg_roles WHERE rolsuper) AND NOT EXISTS (SELECT 1 FROM pg_depend d WHERE d.objid=p.oid AND d.deptype='e')"` doit afficher **0**,
   et aucun `relowner` / `proowner` different de `rf_owner` dans `public` hors extensions (le test le verifie).
8. **Sequence de synchro (RG-SYN-01)** : `post-restore-sync-seq.sh` comme en 6.3.7.
9. **PITR du nouveau cluster** : le sidecar (5b) a cree la stanza `recallfarm-deb12`, fait `check` puis une **sauvegarde complete** (en refaire une apres la restauration : `$DC exec -T pgbackrest pgbackrest --stanza=recallfarm-deb12 --type=full backup`). Controler `$DC exec -T pgbackrest pgbackrest info` : **deux stanzas**
   (`recallfarm` = ancienne, lisible ; `recallfarm-deb12` = `status: ok`, une sauvegarde `full`) et l'alerte `PitrArchiveFailing` silencieuse. Tant qu'il n'y a pas de sauvegarde complete de la nouvelle stanza, il n'y a pas de PITR : ne pas ouvrir l'API avant.
10. **Valider a porte fermee** (api et gateway toujours arretes) : `$DC up -d migrate` (code 0), comptage des tables principales identique a l'ancienne base, requete geographique, `rf_app` ecrit.
11. **POINT DE NON-RETOUR : ouverture de l'API** : `$DC up -d api gateway`, `GET /v1/ready`, compte de test, synchro d'un mobile. Des cet instant les mobiles recoivent des accuses de reception pour des ecritures qui n'existent que dans le nouveau volume. Noter l'heure et la valeur de `sync_version_seq`. **Retirer `RF_MIGRATION_IN_PROGRESS` du `.env`** (fin de la migration : `deploy.sh` redevient normal).

Une restauration PITR **anterieure** a la bascule (ancienne stanza, volume physiquement Debian 11) est **refusee au demarrage** par `rf-entrypoint` (code 78) : procedure complete (prouvee par `test-migration-path-a.sh`, etape 4) :
1. restaurer : `$DC run --rm --no-deps -T -u postgres --entrypoint pgbackrest postgres --stanza=recallfarm --type=time "--target=<T UTC>" --target-action=promote restore` (6.3 etape 6) ;
2. `RF_COLLATION_MIGRATION=1` dans `.env` ; 3. `$DC up -d postgres` (demarre, **unhealthy** : attendu) ;
4. sur les **trois bases** (`recallfarm`, `postgres`, `template1`) : `REINDEX DATABASE <base>;` puis `ALTER DATABASE <base> REFRESH COLLATION VERSION;` ;
5. `$DC exec -u postgres postgres rf-mark-glibc` ; 6. **retirer** `RF_COLLATION_MIGRATION` du `.env` ; 7. `$DC up -d --force-recreate postgres` : `healthy` ; puis la suite de 6.3 (etape 7 : sequence de synchro, etc.).

#### Chemin B (meme volume, rapide) : ouverture en place puis REINDEX
0. **B.0** `deploy.sh --files-only` (fichiers et image livres, rien ne demarre), puis **`RF_MIGRATION_IN_PROGRESS=1` dans le `.env`**.
1. Sauvegarde complete (6.1, 6.2) + `make restore-verify` ; **fermer** comme A.1 (`gateway api iot-simulator backup pgbackrest`). **Pas de `deploy.sh`** pendant B.1 a B.6 (il refuserait : `RF_COLLATION_MIGRATION=1` dans le `.env`, voir `check-env.sh`).
2. Remplacer l'image avec la migration autorisee : `RF_COLLATION_MIGRATION=1` dans `.env` (sinon `rf-entrypoint` refuse de demarrer), puis `$DC up -d --build postgres` (meme version majeure 16 : pas de `pg_upgrade`). Le conteneur est **unhealthy** (attendu : collation perimee) ; `docker compose exec` fonctionne quand meme. Des cet instant `archive_command`
   de la nouvelle image (pgBackRest 2.59.3) ecrit dans le depot ; l'ancienne image (2.59.1) relit ces segments (meme famille), le retour d'image avant l'etape 3 reste possible.
3. `ALTER EXTENSION postgis UPDATE;` puis, pour chaque autre extension, `ALTER EXTENSION ... UPDATE` (3.5.2 -> 3.5.3 ; **ne pas lancer `update-postgis.sh`** de l'image).
4. Detecter : `SELECT datname, datcollversion, pg_database_collation_actual_version(oid) FROM pg_database;` (2.31 contre 2.36) et mesurer : `pg_amcheck -U recallfarm -d recallfarm --install-missing --heapallindexed`.
5. Corriger **les trois bases** : `REINDEX DATABASE recallfarm;` (verrouille les ecritures : quelques minutes par Go), puis `ALTER DATABASE recallfarm REFRESH COLLATION VERSION;` **et** pour `postgres` **et** `template1`
   (sinon un avertissement a chaque connexion a `postgres`, et toute base creee depuis `template1` herite de la version perimee ; la sonde les controle toutes) ; collations explicites ou ICU importees par `initdb` (la version ICU change aussi ; RecallFarm n'en declare aucune), en un seul bloc :
   `DO $$ DECLARE r record; BEGIN FOR r IN SELECT oid::regcollation AS c FROM pg_collation WHERE collprovider IN ('i','c') AND collversion IS NOT NULL AND collversion IS DISTINCT FROM pg_collation_actual_version(oid) LOOP EXECUTE format('ALTER COLLATION %s REFRESH VERSION', r.c); END LOOP; END $$;`. Puis `DROP EXTENSION amcheck;` (installee par `--install-missing`) apres un `pg_amcheck` **propre**.
6. `$DC exec -u postgres postgres rf-mark-glibc` (enregistre la glibc du volume), **retirer** `RF_COLLATION_MIGRATION` du `.env`, `$DC up -d --force-recreate postgres` ; `$DC ps postgres` passe `healthy` ; `$DC up -d` ; `GET /v1/ready`, requete geographique. **Retirer `RF_MIGRATION_IN_PROGRESS` du `.env`**. **Faire une nouvelle sauvegarde complete** (6.1) : une restauration physique d'une sauvegarde anterieure (glibc 2.31) impose le meme REINDEX.

#### Plan de retour (ecritures perdues : a lire avant d'ouvrir l'API)
- **Avant le point de non-retour** (chemin A, etapes 1 a 10) : rien n'a ete modifie sur l'ancien volume. Retour **complet** (jamais un fichier a la fois : l'image, le healthcheck, le contexte de build et la stanza vont ensemble) :
  `git checkout <commit precedent> -- docker-compose.yml docker-compose.pitr.yml infra/postgres` (ou deployer ce commit), remettre le `.env` d'avant (`PGDATA_VOLUME`, `PITR_STANZA` retires), `$DC up -d`. L'ancienne image (`postgis/postgis` ou `postgres-pitr`) tourne alors sur l'ancien volume
  et archive dans l'ancienne stanza. Rejoue par `test-migration-path-a.sh` (etape 5). Aucune perte.
- **Apres** : les ecritures faites sur le nouveau volume (eleveurs, paiements, journal d'audit, messages) sont **PERDUES** si on rouvre l'ancien volume tel quel : les mobiles ont recu leur accuse de reception et ne les renverront pas.
  Avant tout retour : (a) **refermer l'API** (`stop gateway api`) ; (b) `pg_dump -Fc` du nouveau volume ; (c) lister les lignes **creees, modifiees ou supprimees logiquement** depuis la bascule : `sync_version` superieur a la valeur notee a l'etape 11 (et non `created_at` seul, qui rate les mises a jour et suppressions) et les rejouer dans l'ancienne
  base (identifiants UUID v4 client + POST idempotents : un rejeu est sans danger) ; (d) paiements et messages sortants : 6.3.8 et rapprochement RB-04 ; (e) `post-restore-sync-seq.sh` sur l'ancienne base. A defaut de rapprochement, annoncer la perte aux eleveurs.
  Regle d'organisation : **garder l'API fermee jusqu'a la validation de l'etape 10** ; la fenetre de risque est la duree entre l'etape 11 et la decision « on garde ».
- Chemin B : **avant** l'etape 3, rouvrir l'ancienne image ; **apres** (extension 3.5.3, index reconstruits en 2.36) le volume ne se rouvre plus sous Debian 11 : restaurer (6.4, ou PITR a l'instant precedant l'etape 3) sur un volume neuf de l'ancienne image.

**Preuves rejouables** : `bash infra/scripts/test-collation-guard.sh` (deploy.sh refuse, compose refuse, volume neuf accepte) ; `bash infra/scripts/test-migration-path-a.sh` (roles rejoues apres restauration,
nouvelle stanza, ancienne stanza lisible par 2.59.3, PITR anterieur, refus d'un volume Debian 11, REINDEX, sauvegarde incrementale, retour a l'ancienne image ; Dockerfile Debian 11 gele : `infra/postgres/legacy/Dockerfile.bullseye`) ; `bash infra/scripts/test-image-upgrade.sh` (volume Debian 11 ouvert en place : index `sv_SE` rendu faux detecte par `pg_amcheck`, REINDEX, assertions
sur `datcollversion`) ; `bash infra/scripts/test-pitr.sh` (PITR chiffre sur cette image) ; `bash infra/scripts/test-api-container.sh` (migrate `rf_owner`, API `rf_app`).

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

### 6.7 Déploiement de P1.4 : migrations 026 et 027 (D-11, DI-01)

La migration 026 (`users_email_lower_uq`, index unique sur `lower(email)` des comptes actifs) **refuse de s'appliquer** (rien n'est modifié) si deux comptes
actifs ont la même adresse à la casse près. En production, `api` attend `migrate` en `service_completed_successfully` (`docker-compose.yml`) : si 026 refuse,
l'API ne redémarre pas tant qu'on n'est pas revenu à l'image précédente. D'où ce contrôle **avant** de déployer.

**0. Anciens numéros (DA-P14-01 point 9).** L'architecte a renuméroté : 023 devient `1761500000026` (TrialAccountColumns), 024 devient `1761500000027`
(SignupTrialTables) ; 025 (PasswordAuth, déjà en production, connexion de la console) garde son numéro. Une base déjà migrée par l'ancien code porte les anciens
noms `...023`/`...024` : 027 refuserait (« public.trial_grants existe deja »), l'API resterait arrêtée et le nouveau code ne pourrait plus défaire `...024`. Contrôle :

```bash
docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml exec -T postgres sh -c   'PGOPTIONS="-c default_transaction_read_only=on" psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"    -c "SELECT name FROM typeorm_migrations WHERE name ~ '"'"'176150000002[34]$'"'"'"'
```

Aucune ligne : continuer. Si une ligne sort : **ne pas déployer**. Avec l'image précédente, qui contient encore ces migrations, faire `migration:revert` jusqu'à
défaire `...023` inclus (les données vont dans `rf_backup_trial`, le up de 026/027 les reprend), ou recréer la base si elle est jetable. Ensuite seulement, déployer.
**Après ce `migration:revert` (ancienne image) et avant de déployer**, faire `DROP TABLE` des cinq tables d'essai laissées dans `rf_backup_trial` : sinon la copie de
`account_purge_items`, dont le CHECK des motifs n'a pas `restaure`, est refusée par le up de 027 (« n'a pas les CHECK attendus ») et `migrate` échoue. Ce sont des données d'essai
jetables, hors production. Avec le compte propriétaire (`rf_owner`), après sauvegarde si l'on veut garder une trace :

```sql
DROP TABLE rf_backup_trial.account_purge_items, rf_backup_trial.account_purge_runs, rf_backup_trial.outbound_emails,
           rf_backup_trial.signup_requests, rf_backup_trial.trial_grants;
```

**Garder** (sauf l'exception ci-dessous) `rf_backup_trial.users_email_verified` et `rf_backup_trial.subscriptions_trial_code` : 026 les reprend.
**Exception pour `users_email_verified`** : une base revenue en arrière avec la première version de 023 (code du 5/12, commit 8793fa9) a une copie sans colonne `email`, et 026 la refusera (« rf_backup_trial.users_email_verified sans colonne email (code du 5/12) : la supprimer (preuve d'adresse de dev jetable), puis relancer »). Vérifier, avec `rf_owner` :

```sql
SELECT 1 FROM information_schema.columns
 WHERE table_schema='rf_backup_trial' AND table_name='users_email_verified' AND column_name='email';
```

Une ligne : la copie est bonne, la garder. Aucune ligne (et la table existe) : `DROP TABLE rf_backup_trial.users_email_verified;` avec le compte propriétaire `rf_owner`, comme pour les cinq autres tables, puis déployer. La production n'est pas concernée (0 ancien nom, vérifié) ;
cette procédure ne vaut que pour une base de recette ou de développement déjà migrée par l'ancien code (même consigne dans le README et le CHANGELOG de l'API).
Selon l'ordre d'exécution, **025 (PasswordAuth) peut être défaite au passage** : le up suivant la rejoue, par copie dans le schéma de sauvegarde de PasswordAuth puis reprise, et la connexion de la console est coupée entre les deux. Ce schéma doit être vidé avant un futur down de 025.

**1. Contrôle préalable (lecture seule, sur le serveur)**, depuis `/home/ubuntu/recallfarm`. La requête est celle d'`EMAIL_DUPLICATES_SQL`
(`apps/api/src/database/email-duplicates.ts`) sans la colonne d'adresse : seuls les identifiants sortent.

```bash
cd /home/ubuntu/recallfarm
docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml exec -T postgres sh -c \
  'PGOPTIONS="-c default_transaction_read_only=on" psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "
   SELECT count(*)::int || '"'"' comptes : '"'"' || array_to_string(array_agg(id ORDER BY created_at, id), '"'"' '"'"')
     FROM users WHERE email IS NOT NULL AND deleted_at IS NULL
    GROUP BY lower(email) HAVING count(*) > 1 ORDER BY count(*) DESC, min(created_at), min(id::text)"'
```

Aucune ligne = pas de doublon : on peut déployer. Le même contrôle est intégré à `deploy.sh` : `SSH_KEY=... infra/deploy/infomaniak/deploy.sh`
(étape 2b, juste après la garde de collation et avant l'envoi des fichiers : un refus ne laisse rien de nouveau sur le serveur hormis les images chargées ; avant tout arrêt ou redémarrage . Il est **actif par défaut** pour ce déploiement (`CHECK_EMAIL_DUPLICATES=0` pour le désactiver explicitement) et contrôle aussi les anciens noms de migration du point 0. Il lit l'état sur le serveur (projet `recallfarm` ; volume `pgdata` par ses labels compose, par `PGDATA_VOLUME` du `.env` et par le nom par défaut `recallfarm_pgdata`) et distingue cinq états :

- **Premier déploiement** (ni fichiers, ni conteneur, ni volume) : contrôles sautés. Rien à faire.
- **Fichiers en place, ni conteneur postgres ni volume** : contrôles sautés. Rien à faire.
- **Postgres en marche** : contrôles lancés ; un refus (doublons, anciens noms) se traite selon les points 0 et 2.
- **Conteneur postgres arrêté** : refus. Le démarrer à la main (`docker compose ... up -d postgres`), puis relancer.
- **Volume `pgdata` sans conteneur postgres** (après un `down` ou un `rm`) : refus (`VOLUMENOCONTAINER`) ; sinon l'étape 5 recréerait postgres, 026/027 refuseraient et l'API resterait arrêtée. Démarrer postgres à la main, puis relancer.
- **Fichiers manquants alors que des conteneurs ou un volume existent** : refus (`MISSINGFILES`). Vérifier `/home/ubuntu/recallfarm` (livrer les fichiers avec `--files-only`), puis relancer.

Un échec SSH, docker ou compose est aussi un refus. `CHECK_EMAIL_DUPLICATES` n'accepte que `0` ou `1`. Test : `bash infra/deploy/infomaniak/test-preflight.sh`.

**2. Si des doublons existent : ne pas déployer.** Ne rien fusionner ni supprimer automatiquement. La résolution (garder une adresse par groupe, corriger ou
vider les autres par la route normale du profil) se décide avec le propriétaire du produit, par écrit, puis on relance le contrôle jusqu'à zéro ligne.
Les adresses sont des données personnelles : ne pas les copier dans un ticket ou un journal, travailler par identifiant.

**3. Si `migrate` échoue malgré tout** (l'API reste à l'arrêt, les données ne sont pas touchées) :
`ssh ... 'cd /home/ubuntu/recallfarm && docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml logs --tail=80 migrate'`,
puis retour à l'image précédente : `TAG=<sha précédent> docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml up -d --no-build`
(l'image précédente est restée sur le serveur ; ne jamais la supprimer avant validation, voir 6.5). Le message de refus de 026 ne liste que des identifiants.
État partiel possible : 026 appliquée, 027 refusée. Il est sans danger pour l'image précédente, sauf une erreur 23505 si un e-mail ne diffère d'un autre que par la casse
(l'index unique `lower(email)` de 026 est déjà posé).

**4. Retour (down) de 026 et 027 : `rf_backup_trial`.** Le retour se fait par **deux `migration:revert`** (027 puis 026) et ne doit pas toucher 025 (PasswordAuth, connexion de la console) : avant de lancer les deux `migration:revert`, vérifier avec `SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 2` que ce sont bien `...027` puis `...026` (sinon, voir le point 0 : 025 peut être défaite au passage). Le down ne perd rien : colonnes et tables sont copiées ou déplacées vers le schéma `rf_backup_trial`,
que le up suivant reprend. Pendant ce retour, ce schéma garde des **adresses e-mail en clair, hors de la purge EF-CON-04** : c'est transitoire et
inaccessible au rôle applicatif (`rf_app`), mais il doit être **vidé après la reprise** (une fois le up rejoué et vérifié) et ne doit pas rester dans une
sauvegarde longue durée sans que le propriétaire du produit le sache. Vérifier après reprise : `\dt rf_backup_trial.*` puis supprimer le schéma avec le compte propriétaire
(`rf_owner`) selon la décision du propriétaire du produit.

### 6.8 Poivre des empreintes d'essai : avant le premier déploiement de la vague 2 (ADR-018, OPS-V2-01)

L'API refuse de démarrer en production sans `TRIAL_HASH_PEPPER` valide (base64 strict, 32 octets au moins, pas une valeur d'exemple) : c'est lui qui rend
les empreintes d'essai (un essai par numéro et par adresse) illisibles sans lui. `check-env.sh` applique les mêmes règles **avant** tout arrêt de l'API
et nomme la variable et la raison, jamais la valeur. `deploy.sh` ne génère **pas** le poivre : c'est une étape manuelle, une seule fois par serveur.
Les deux scripts lisent `.env` comme docker compose : une définition indentée, `export TRIAL_HASH_PEPPER=...`, des espaces autour du `=`, des guillemets ou
une fin de ligne CRLF sont vus. Une variable `TRIAL_HASH_*` définie **deux fois** est refusée (compose prendrait la dernière) : n'en garder qu'une, celle du
coffre. Seul `NODE_ENV` égal à `development` ou `test` (espaces retirés, casse ignorée) dispense du poivre, comme l'API (`common/env.ts`) ; `prod`, `staging`,
`Production`, vide ou absent = production.

1. **Sur le serveur, une fois, avant de lancer `deploy.sh`** : `cd ~/recallfarm && bash infra/deploy/infomaniak/ensure-trial-pepper.sh .env`.
   Il crée `TRIAL_HASH_PEPPER` (48 octets aléatoires) et `TRIAL_HASH_KEY_ID=k1` s'ils manquent, après une copie `.env.bak-<date>` (0600), et n'affiche
   qu'une **empreinte** de 12 caractères. Relancé, il ne change rien.
2. **Copier le poivre dans le coffre de l'équipe, hors du serveur** (`grep '^TRIAL_HASH_PEPPER=' .env` sur le serveur, puis effacer l'historique de terminal), et noter
   l'empreinte affichée. Le poivre n'est **pas** dans les sauvegardes de la base (c'est voulu) : un serveur perdu sans copie au coffre = toutes les empreintes d'essai perdues.
3. **Ne jamais le changer** : remplacer la valeur rend illisibles toutes les empreintes déjà enregistrées, et les personnes qui ont déjà eu leur essai pourraient en reprendre un.
   Le script refuse d'écraser une valeur existante.
4. **Rotation voulue** (compromission, politique de sécurité) : à la main dans `.env`, générer la nouvelle valeur (`openssl rand -base64 48`), puis
   `TRIAL_HASH_PEPPERS_PREVIOUS=k1:<ancienne valeur>` (plusieurs : `k1:...,k2:...`), `TRIAL_HASH_PEPPER=<nouvelle>` et `TRIAL_HASH_KEY_ID=k2` (identifiant jamais déjà utilisé).
   L'ancienne clé reste **lue** (un essai donné sous k1 reste refusé), la nouvelle est seule **écrite**. Contrôler avec `bash infra/deploy/infomaniak/check-env.sh .env`, redéployer, et garder
   toutes les clés au coffre.
5. **Recette et développement local** : `make env` (appelé par `make up`) lance le même script sur le `.env` local, ignoré par git (`.env` et `.env.bak-*`) ; aucune valeur n'est dans le dépôt.
   Sans poivre, la pile (`NODE_ENV=production` par défaut du compose) ne démarre pas : l'API s'arrête avec « TRIAL_HASH_PEPPER absent ». Pour un `.env` créé avant la vague 2 : `make env`.

Tests : `bash infra/deploy/infomaniak/test-check-env.sh` et `bash infra/deploy/infomaniak/test-ensure-trial-pepper.sh` (job CI `deploy-scripts`).
### 6.9 Déploiement de P1.4-email : migrations 029 et 030 (D-14, DI-EM-01, DI-EM-03)

- **029** (`OutboundMessagesEmailIndexes`) : deux index partiels sur `outbound_messages`, `CREATE INDEX` simple (quelques centaines de lignes en production :
  quelques millisecondes). Elle refuse (message nommant l'index) si un index de même nom est invalide ou de définition différente : `DROP INDEX <nom>` puis relancer.
- **030** (`OutboundMessagesEmailRecipient`) : `outbound_messages.recipient_phone` devient nullable, avec le CHECK `outbound_messages_phone_chk`
  (`channel = 'email' OR recipient_phone IS NOT NULL`). Aucune ligne n'est modifiée.
- **Mise en production en DEUX images** : **A** = migration 030 sans IN-EM-01bis (le code d'avant continue d'écrire le numéro : colonne nullable, rien ne casse),
  puis **B** = IN-EM-01bis (écrit `recipient_phone` NULL pour les e-mails). Jamais 030 et IN-EM-01bis dans la même image : le retour ci-dessous deviendrait impossible.
- **Retour de 030** (après B ou A) : le down de 030 ne peut être lancé que par une image qui **contient 030** (`undoLastMigration` échoue sur une migration inconnue) ; il
  faut aussi que plus aucun code n'écrive NULL pour un e-mail. Dans cet ordre :
  1. **arrêter `api` et le planificateur** (`docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml stop api`) : aucun envoi pendant le retour ;
  2. vérifier la dernière migration : `SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 1` doit rendre `OutboundMessagesEmailRecipient1761500000030` (sinon on défairait autre chose) ;
  3. lancer le revert **avec l'image courante (qui contient 030)**, par le service `migrate` (seul à porter `MIGRATION_DATABASE_URL`, compte `rf_owner`). L'entrypoint n'a pas de mode
     `revert` (il refuserait les variables du propriétaire) et `revert.js` lit `DATABASE_URL` (rôle `rf_app`, sans DDL) : on contourne l'entrypoint et on donne l'URL du propriétaire :
```bash
docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml run --rm --entrypoint sh migrate -c 'DATABASE_URL="$MIGRATION_DATABASE_URL" node dist/scripts/revert.js'
```
     (sortie attendue : `Reverted last migration`) ;
  4. **puis** démarrer l'image précédente, sans la reconstruire : `TAG=<etiquette precedente> docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml up -d --no-build`.
     Attention : `up` relance `migrate` avec l'image précédente (qui ne connaît pas 030 : sans effet, 030 est déjà défaite).
  Dans un autre ordre (revert après avoir démarré l'image d'avant, ou code B encore actif), le code écrirait NULL dans une colonne redevenue NOT NULL : chaque envoi d'e-mail échouerait.
- Table volumineuse (au-delà de quelques millions de lignes, pas le cas aujourd'hui : quelques centaines) : le `ADD CONSTRAINT` de 030 verrouille la table le temps de la vérification ;
  on le ferait alors à la main en deux temps, `ADD CONSTRAINT outbound_messages_phone_chk CHECK (...) NOT VALID` puis `VALIDATE CONSTRAINT outbound_messages_phone_chk` (verrou léger).
- Le down de 030 copie les `id` des lignes sans numéro vers `rf_backup_outbound.email_phone_filled`, y écrit `'***'` (marqueur d'anonymisation de la conservation ;
  aucun numéro n'est recopié depuis `users`), supprime le CHECK et remet NOT NULL. Il **refuse** (rien n'est modifié) si cette copie existe déjà. Le up suivant remet
  NULL pour les `id` de la copie qui valent encore `'***'` sur le canal e-mail, puis supprime la copie et le schéma. Contrôle avant un retour :

```bash
docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml exec -T postgres sh -c   'PGOPTIONS="-c default_transaction_read_only=on" psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"    -c "SELECT to_regclass('"'"'rf_backup_outbound.email_phone_filled'"'"')"'
```

(vide : le retour peut se faire ; non vide : une copie d'un retour précédent est restée, voir le message du down.)

### 6.10 Déploiement de P1.4 vague 3 : migrations 031, 032 et 033 (DI-04, DI-06, DI-07 ; revue A-02 du 2026-12-09)

Sources : revue A-02 (`docs/plan/lots/P1.4.md`, « Revue A-02 des migrations 031 a 033 ») et contrat `auth-mot-de-passe` 0.4.1
`x-data.migration_032` (`deploy`, `rollback_order`). Les trois migrations passent par le service `migrate` avant le démarrage de l'API, comme les autres.

| Migration | Ce qu'elle fait | Down (retour) | Copie du down |
|-----------|-----------------|---------------|---------------|
| 031 `PurgeNoticeChannels1761500000031` | `account_purge_items` : `notice_sms_at`, `notice_email_at`, `notice_app_at` (timestamptz NULL). Additive. | copie des items horodatés, puis DROP des trois colonnes ; verrou `SHARE ROW EXCLUSIVE` sur `account_purge_items` | `rf_backup_trial.account_purge_items_notice` (seulement si un item est horodaté) |
| 032 `UsersAccountOrigin1761500000032` | `users.account_origin` (`site` / `hors_site`, défaut `hors_site`), CHECK `users_account_origin_chk`, remplissage, déclencheur `users_account_origin_immutable` (toute modification refusée) | copie des `id` `site` (date de la copie en commentaire de table), puis DROP déclencheur, fonction, CHECK, colonne ; verrou `SHARE ROW EXCLUSIVE` sur `users` | `rf_backup_users.account_origin_site` (identifiants seuls) |
| 033 `RetentionIndexes1761500000033` | index partiels `outbound_email_retention_idx` et `users_deleted_at_idx` (`CREATE INDEX` simple, dans la transaction) | `DROP INDEX`, aucune donnée | aucune |

Chaque down **refuse** (rien n'est changé) si sa copie existe déjà. L'up suivant reprend la copie puis la supprime (et le schéma s'il est vide).
Dans les commandes ci-dessous, depuis `/home/ubuntu/recallfarm` :

```bash
DC="docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml"
# lecture seule, requete SQL sur l'entree standard
RO() { $DC exec -T postgres sh -c 'PGOPTIONS="-c default_transaction_read_only=on" psql -X -v ON_ERROR_STOP=1 -At -U "$POSTGRES_USER" -d "$POSTGRES_DB"'; }
```

#### 6.10.1 Ordre de déploiement

1. **031, 032, 033 et BE-MDP-04bis dans la MÊME image** (condition 1 de la revue A-02, `x-data.migration_032.deploy`). `migrate` passe 032 avant que l'API
   démarre (`api` attend `migrate` en `service_completed_successfully`). BE-MDP-04bis (commit `c3f3483`, fusionné par `bfbc000`) écrit `site` à la
   confirmation `email/verify` et lit la colonne pour le filtre SMS. **Jamais 032 seule en production pendant que `register` est ouvert** : un compte du site
   créé par l'ancien code après 032 garderait `hors_site` et perdrait le filtre SMS à l'arrivée de BE-MDP-04bis. Tant que `SIGNUP_CUTOVER_AT` est absente
   (`register` fermé, cas actuel), l'écart n'existe pas ; la garder absente pendant toute la vague 3 (§6.11).
   Contrôle de l'image avant de la déployer (les deux doivent sortir) :
```bash
docker run --rm --entrypoint sh "${REGISTRY:-recallfarm}/api:<etiquette>" -c \
  'ls dist/database/migrations/ | grep -E "176150000003[123]-" ; grep -l "account_origin" dist/common/site-account.js'
```
   Attendu : les trois fichiers `...031-PurgeNoticeChannels.js`, `...032-UsersAccountOrigin.js`, `...033-RetentionIndexes.js`, puis `dist/common/site-account.js`.
   Il manque l'un d'eux : **ne pas déployer** cette image.
2. Pas de déploiement en deux images ici (au contraire de 030, §6.9) : le retour de 032 se fait API arrêtée (6.10.3), ce qui suffit.

#### 6.10.2 Vérifications avant le déploiement (lecture seule)

**a. Packs : `global.core` 1.3.0 et 1.4.0 doivent être libres dans la base** (même règle que le point 1 du contrôle des packs filière, §5).
La source du dépôt est `global.core` **1.4.0** (MP-05 : gabarits `purge_notice_email` et `purge_notice_sms` en 1.3.0 ; MP-06 : `auth_password_changed` en 1.4.0,
le SMS « mot de passe changé » de BE-MDP-04bis). Si une de ces versions, ou une plus haute, a été créée au studio, l'API ignore la source (journal `error`) :
les téléphones et le serveur divergent et le SMS de BE-MDP-04bis n'a pas de gabarit.
```bash
RO <<'SQL'
SELECT v.version, v.status, CASE WHEN v.published_by IS NULL THEN 'source' ELSE 'studio' END AS origine, v.created_at
  FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id
 WHERE p.code = 'global.core'
   AND (v.version !~ '^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$' OR string_to_array(v.version, '.')::int[] >= ARRAY[1, 3, 0])
 ORDER BY v.created_at;
SQL
```
   Attendu : **0 ligne**. Une ligne `source` en 1.3.0 ou 1.4.0 = cette même source a déjà été importée (recette redéployée) : continuer. Une ligne `studio`,
   ou une version plus haute que 1.4.0 : **ne pas déployer** ; la source doit prendre un numéro libre au-dessus (demande à l'architecte, nouveau commit,
   littéral `global.core@...` de `resolution.json` et packs embarqués du mobile adaptés).
   Après le déploiement : `$DC logs api | grep -i "source NON publiee\|contenu different"` doit être vide et la requête montre `1.4.0 publie source`.

**b. Copies d'un retour précédent** (informatif : l'up les reprend, c'est le chemin normal après un retour) :
```bash
RO <<'SQL'
SELECT to_regclass('rf_backup_trial.account_purge_items_notice') AS copie_031, to_regclass('rf_backup_users.account_origin_site') AS copie_032,
       obj_description(to_regclass('rf_backup_users.account_origin_site'), 'pg_class') AS date_copie_032;
SQL
```
   Si `copie_032` existe, son commentaire doit rester intact : un commentaire illisible fait **échouer** l'up de 032 (l'API reste arrêtée, rien n'est changé).

**c. Index de 033** : aucun objet de même nom invalide ou de définition différente (sinon 033 refuse en nommant l'index : `DROP INDEX <nom>` puis relancer) :
```bash
RO <<'SQL'
SELECT c.relname, i.indisvalid, pg_get_indexdef(i.indexrelid) FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
 WHERE c.relname IN ('outbound_email_retention_idx', 'users_deleted_at_idx');
SQL
```
   Attendu : 0 ligne au premier déploiement. Volumétrie : `outbound_messages` et `users` ont quelques milliers de lignes au plus ; la construction bloque
   leurs écritures quelques millisecondes. Au-delà de quelques millions de lignes : créer les index à la main `CONCURRENTLY` avant, avec la définition exacte de
   la migration (033 vérifie la définition et accepte alors l'index existant).

**d. Décompte du remplissage de 032** (à garder pour le contrôle d'après) :
```bash
echo "SELECT count(*) FROM users WHERE phone_verified_at IS NULL AND email_verified_at IS NOT NULL;" | RO
```

**e. Variables** : `TRIAL_ENFORCEMENT` absente ou `off`, `SIGNUP_CUTOVER_AT` absente (§6.11). `bash infra/deploy/infomaniak/check-env.sh .env` (lancé aussi par `deploy.sh`).

**f. Sauvegarde** : dump chiffré de moins de 24 h (§6.2). La première nuit, la conservation de BE-12 (03:00, heure du serveur `TZ`) anonymise les e-mails journalisés
de plus de 90 jours et supprime les empreintes d'essai des comptes supprimés depuis plus de 24 mois : c'est voulu (Q-ESSAI-22, Q-V3-02, Q-ESSAI-10) et
**irréversible** ; seule la sauvegarde garde l'état d'avant.

#### 6.10.3 Après le déploiement
```bash
RO <<'SQL'
SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 3;
SELECT account_origin, count(*) FROM users GROUP BY 1 ORDER BY 1;
SELECT tgname FROM pg_trigger WHERE tgname = 'users_account_origin_immutable';
SELECT c.relname, i.indisvalid FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid WHERE c.relname IN ('outbound_email_retention_idx', 'users_deleted_at_idx');
SQL
```
Attendu : `RetentionIndexes1761500000033`, `UsersAccountOrigin1761500000032`, `PurgeNoticeChannels1761500000031` ; le nombre de `site` égal au décompte du point d
(premier déploiement, sans copie) ; le déclencheur ; les deux index `t`.

#### 6.10.4 Retour de 032 (condition 2 de la revue A-02, `x-data.migration_032.rollback_order`)

TypeORM ne défait que la **dernière** migration : défaire 032 impose de défaire 033 d'abord (sans perte, voir 6.10.5). Ordre obligatoire :
**d'abord plus aucun code de BE-MDP-04bis actif, puis le down de 032 API ARRÊTÉE, puis l'image sans BE-MDP-04bis.** Avec BE-MDP-04bis actif pendant ou après
le down, les comptes retomberaient au prédicat de 0.2.0 (une adresse prouvée à une réinitialisation ferait d'un compte importé un compte du site) ; avec
l'API en marche pendant le down, une confirmation `email/verify` bloquée par le verrou aurait un `created_at` antérieur à la date de la copie et ne serait pas
reprise par l'up suivant. Le down ne peut être lancé que par une image qui **contient** 032 (`<etiquette v3>`, celle de la vague 3), comme pour 030 :

1. Contrôle avant (vide attendu ; sinon le down refuserait : voir le message, ne pas supprimer la copie sans comprendre d'où elle vient) :
   `echo "SELECT to_regclass('rf_backup_users.account_origin_site');" | RO`
2. **Arrêter l'API et son planificateur** (qu'elle tourne encore en vague 3 ou que l'image précédente ait déjà été remise) : `$DC stop api`.
3. Défaire 033 puis 032, une à la fois, en vérifiant le nom avant chaque revert, **avec l'image de la vague 3**, par le service `migrate` (seul à porter
   `MIGRATION_DATABASE_URL`, compte `rf_owner`). L'entrypoint n'a pas de mode `revert` et `revert.js` lit `DATABASE_URL` : on contourne l'entrypoint et on lui
   donne l'URL du propriétaire :
```bash
for want in RetentionIndexes1761500000033 UsersAccountOrigin1761500000032; do
  last=$(echo "SELECT name FROM typeorm_migrations ORDER BY id DESC LIMIT 1;" | RO)
  [ "$last" = "$want" ] || { echo "ARRET : derniere migration $last, attendu $want"; break; }
  TAG=<etiquette v3> $DC run --rm --no-deps --entrypoint sh migrate -c 'DATABASE_URL="$MIGRATION_DATABASE_URL" node dist/scripts/revert.js' || break
done
```
   Sortie attendue : deux fois `Reverted last migration`. Contrôle : `echo "SELECT count(*), obj_description('rf_backup_users.account_origin_site'::regclass, 'pg_class') FROM rf_backup_users.account_origin_site;" | RO`
   (nombre de comptes du site, date de la copie).
4. **Puis** démarrer l'image d'avant la vague 3, sans la reconstruire : `TAG=<etiquette precedente> $DC up -d --no-build`. `up` relance `migrate` avec
   cette image : elle ne connaît ni 031 ni 032 ni 033, sans effet (031 reste appliquée : colonnes NULL que l'ancien code ignore).
5. **Ne pas toucher** `rf_backup_users.account_origin_site` ni son commentaire. Au redéploiement de la vague 3, l'up de 032 remet `site` aux `id` de la copie
   et aux comptes créés par l'ancien code après la date de la copie qui répondent au prédicat (Q-V3-10), puis supprime la copie. La copie ne contient que des
   identifiants. Pendant le retour, `register` doit rester fermé (`SIGNUP_CUTOVER_AT` absente).

#### 6.10.5 Retour de 033 et de 031

- **033** : additive, ordre de retour libre ; la conservation (BE-12) fonctionne sans ses index, plus lentement. Elle est défaite en premier de toute façon
  (étape 3 ci-dessus). Pour 033 **seule** (index en cause) : même boucle avec `want` réduit à `RetentionIndexes1761500000033` ; l'API peut rester en marche
  (verrou bref du `DROP INDEX`), mais tout `up` d'une image qui contient 033 la rejoue : la corriger d'abord. Un index invalide se traite plutôt par
  `DROP INDEX <nom>` puis redéploiement (033 le recrée).
- **031** : après 033 et 032 (ordre de TypeORM), API arrêtée comme ci-dessus. Contrôle avant : `echo "SELECT to_regclass('rf_backup_trial.account_purge_items_notice');" | RO`
  (vide attendu). Puis la boucle avec `want` = `PurgeNoticeChannels1761500000031`. La copie n'est créée que si un item porte un horodatage ; en vague 3 aucune
  passe n'est écrite (essai à blanc seulement, §6.11) : normalement aucune copie et `rf_backup_trial` (partagé avec 026/027) n'est pas touché. L'up suivant
  rend les horodatages aux items encore présents (un horodatage écrit entre-temps gagne).
- Retour complet de la vague 3 : 033, 032, 031 dans cet ordre, en une seule boucle (`for want in RetentionIndexes1761500000033 UsersAccountOrigin1761500000032 PurgeNoticeChannels1761500000031`),
  API arrêtée, puis l'image précédente (étape 4).

Rejoué le 2026-12-09 sur une base de test (port 5452, `recallfarm_v3_devops`) : up jusqu'à 033, requêtes de 6.10.2 et 6.10.3, boucle de revert 033, 032, 031,
puis up : voir le rapport de la tâche (sortie collée).

### 6.11 Garde-fous de la vague 3 : `TRIAL_ENFORCEMENT` et préavis de purge (à lire avant toute modification du `.env`)

**Ne pas passer `TRIAL_ENFORCEMENT=on` en production.** La vague 3 se déploie avec `TRIAL_ENFORCEMENT` absente ou `off` : les droits sont calculés, rien
n'est bloqué, les avis de fin d'essai et de lecture seule ne partent pas (la passe compte seulement `rf_account_notices_total{outcome="would_send"}`).
Depuis BE-03, BE-05 et DI-05, l'API **n'empêche plus** `on` au démarrage (`READ_ONLY_COVERAGE` entièrement branchée) : le seul garde-fou technique est
`check-env.sh`, qui **refuse** `TRIAL_ENFORCEMENT=on` hors `NODE_ENV` `development`/`test` sans `TRIAL_ENFORCEMENT_ACCORD_PO=<reference>` (référence de
l'accord écrit, 6 à 64 caractères `A-Z a-z 0-9 . _ / -`, ex. `PO-2027-01-15`), et refuse toute valeur autre que `on`/`off`. Conditions **toutes** requises
avant d'écrire cette référence :
1. corrections de la revue globale de la vague 3 **déployées** en production : synchronisation **MAJ-1** et **MAJ-2**, avis de compte **MAJ-3**,
   **M-1** `POST /v1/reminders/confirm` (« fait » sur un rappel en lecture seule) ;
2. prérequis du plan (vague 4) : OPS-03, version minimale du mobile (MS-05) ;
3. **accord écrit du propriétaire du produit**, donné au moment de basculer (sa référence va dans `TRIAL_ENFORCEMENT_ACCORD_PO`, jamais d'avance).

**Aucun envoi réel du préavis de purge.** Le code n'a **aucun déclencheur** : `PurgeNoticeSender.sendRun` (BB-04 b) n'est appelé par aucun planificateur
ni aucune route ; la commande `accounts:purge-decouverte` ne fait qu'un **essai à blanc** (aucune écriture : ni passe, ni item, ni audit) et refuse
`--execute`, `--restore` et `--notice`. Essai à blanc en production (lecture seule, rôle applicatif ; le décompte se montre au PO) :
```bash
$DC run --rm --no-deps -e TRIAL_GO_LIVE_AT=<date ISO 8601 UTC de mise en ligne de l'essai> api node dist/scripts/purge-decouverte.js --json
```
Codes de sortie : 0 fait, 64 usage (variable absente ou illisible), 2 refusé, 1 erreur. `TRIAL_HASH_PEPPER` et `SIGNUP_CUTOVER_AT` viennent du `.env` (service `api`).
La purge réelle et l'envoi du préavis restent soumis aux conditions du plan (QA-05, SEC-03, OPS-05, Q-ESSAI-16, 18, 19, 21, préavis de 30 jours écoulé,
décompte montré au PO, accord écrit du PO au moment de lancer) et aux plafonds quotidiens du préavis, **pas encore lus par le code** (voir
`docs/plan/questions.md`, Q-OPS-V3-01).

**`SIGNUP_CUTOVER_AT` reste absente** (inscription publique fermée) pendant la vague 3 : condition de 032 (6.10.1) et prérequis `accounts:release-phone`.
L'ouverture suit la procédure 6.13, après la mise en production de la commande de 6.12.

**Flux Postmark** : les avis `trial_notice`, `read_only_notice` et le préavis `purge_notice_email` partent sur le flux des rappels
(`POSTMARK_REMINDER_STREAM`, modèle `infra/providers/modeles/postmark.json` 1.2.0). Sur un serveur déjà configuré, ajouter ces trois codes à
`email.streams.by_template` du connecteur `postmark` de `providers.json` (ou réimporter le modèle) ; sinon ils partiraient sur `outbound`, le flux des liens de connexion.

### 6.12 Libérer un numéro occupé par un tiers (`accounts:release-phone`, D-15 Q-SEC05-01, OPS-06)

Sur le serveur (dossier du dépôt) : `DC="docker compose -f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml"`
(hors Infomaniak : `DC="docker compose"`). Contrat : `docs/contracts/auth-mot-de-passe.openapi.json`, `x-operations['accounts:release-phone']`.

**Quand l'utiliser.** Une personne signale au support qu'elle ne peut pas créer son compte avec **son** numéro : au clic du lien d'inscription,
le site répond « Ce numéro a déjà un compte. Connectez-vous. » (409 `SIGNUP-PHONE-TAKEN`), et la connexion par code dans l'application ne lui
envoie **aucun SMS** (voulu : tant qu'un compte du site occupe un numéro non prouvé, l'application ne produit qu'un code leurre). Cause : un tiers a créé
un compte sur le site avec ce numéro sans jamais le prouver. La commande retire le numéro de ce compte (`users.phone = 'libere:<id>'`),
supprime les codes en attente du numéro, écrit une ligne d'audit **sans le numéro**, remet à zéro les compteurs d'échec de code du numéro (correction BE-16 en cours), puis envoie un e-mail au compte
du tiers si son adresse est prouvée. Elle ne touche
ni aux données, ni aux sessions, ni à l'essai du tiers. Elle **refuse** tout compte qui n'est pas un compte du site à numéro non prouvé
(`account_origin = 'site' AND phone_verified_at IS NULL`, actif ou supprimé) : raison affichée `hors_site`, numéro prouvé ou compte inconnu, rien écrit.

**Avant.** BE-16 est en production : `$DC exec api ls dist/scripts/release-phone.js` (sinon s'arrêter : aucune écriture SQL à la main). Un ticket
du support est ouvert ; le numéro réclamé n'y figure que dans le ticket (jamais dans l'audit, un journal ou une messagerie de groupe).

1. **Vérifier la possession du numéro** (avant toute commande). L'application n'envoie **aucun** code à ce numéro tant que le compte du tiers
   l'occupe (code leurre) : on ne demande donc jamais à la personne « le code reçu de l'application ». La preuve vient **de** ce numéro :
   - **SMS envoyé depuis ce numéro** (à préférer). L'agent donne un mot de contrôle : la référence du ticket suivie de 4 chiffres qu'il tire au
     hasard (ex. `T-1234 5831`). La personne l'envoie par SMS **depuis le numéro réclamé** vers le téléphone du support. L'agent vérifie sur ce
     téléphone que l'expéditeur est exactement le numéro réclamé (tous les chiffres, pas un nom d'expéditeur ni une passerelle internet) et que le
     mot de contrôle est juste et arrivé après l'ouverture du ticket.
   - **Appel depuis ce numéro**, si la personne ne peut pas envoyer de SMS : l'agent ne se fie pas à l'appel entrant seul ; il raccroche et
     **rappelle lui-même** le numéro réclamé, puis fait répéter le mot de contrôle donné pendant le premier appel.
   - Ne suffisent pas : un appel entrant sans rappel, une capture d'écran envoyée par la personne, une pièce d'identité, la seule parole.
   - **Preuve gardée au ticket** : méthode (SMS ou appel rappelé), date et heure, agent, numéro du support utilisé, résultat (« mot de contrôle
     conforme ») ; pour le SMS, la capture du message reçu (elle montre l'expéditeur). **Jamais** de code dans le ticket. Sans preuve conforme :
     on ne libère pas, on le dit à la personne et on ferme le ticket. 3 tentatives au plus par jour et par numéro (Q-OPS06-01).
2. **Essai à blanc** (défaut de la commande, n'écrit rien) :
   ```bash
   $DC exec api node dist/scripts/release-phone.js --phone +2376XXXXXXXX
   ```
   Lire : compte (identifiant, numéro et adresse masqués), origine, preuves, date de création. Continuer seulement si le numéro masqué est
   celui du ticket, l'origine `site` et le numéro non prouvé. Noter l'identifiant du compte au ticket. Refus (`hors_site`, numéro prouvé,
   compte inconnu) : s'arrêter, voir « Ce qu'on ne fait jamais ».
3. **Exécution** (le contrat nomme l'option `--execute`, comme `accounts:password-link` ; `--operator` et `--ticket` sont obligatoires avec elle) :
   ```bash
   $DC exec api node dist/scripts/release-phone.js --phone +2376XXXXXXXX --execute --operator "<vos initiales>" --ticket "<référence du ticket>"
   ```
   **Toujours `exec`**, jamais `run`, et sans redirection : la sortie va au seul terminal de l'exploitant, pas aux journaux du conteneur.
   `--apply` n'existe pas (refus, sortie 64). `--operator` et `--ticket` ne doivent pas contenir les 8 derniers chiffres du numéro (refus, sortie 64) :
   initiales de l'agent et référence du ticket seulement, jamais le numéro.
   Codes de sortie : **0** fait (ou essai à blanc), **64** usage (option inconnue, répétée ou manquante, `--operator` ou `--ticket` absent avec
   `--execute`, numéro dans l'un d'eux), **2** refus (`hors_site`, numéro prouvé, compte inconnu : rien écrit), **1** erreur inattendue (relancer
   l'essai à blanc pour voir l'état avant toute nouvelle tentative).
4. **Ce que voit chacun.**
   - **La personne qui réclame** : **le support reste en ligne** et lui demande de se connecter **tout de suite** : « C'est fait. Ouvrez
     l'application, entrez votre numéro, puis le code reçu par SMS. » La connexion par code crée son compte (et l'essai s'il y a droit) et prouve
     le numéro : un tiers ne peut plus le reprendre. Attendre qu'elle confirme être connectée avant de raccrocher ; sinon le numéro libre pourrait
     être repris par une nouvelle inscription du site entre-temps. Pas de SMS reçu après 5 minutes : nouveau code, puis vérifier l'essai à blanc.
   - **Le tiers** : il garde son compte, ses données et sa connexion par adresse e-mail ; il reçoit un e-mail (gabarit `auth_phone_released`) qui
     dit que le numéro a été retiré, **seulement si son adresse est prouvée et `EMAIL_PROVIDER=connector`** (8.1) ; sinon aucun e-mail ne part
     (le support n'écrit pas à une adresse non prouvée : elle peut appartenir à quelqu'un d'autre) et le ticket le note ; l'application lui demandera d'ajouter un numéro (bandeau du lot de Q-V3-03, pas encore livré).
5. **Vérifier dans l'audit** (lecture seule) :
   ```bash
   $DC exec -T postgres psql -U recallfarm -d recallfarm <<'SQL'
   SELECT at, entity_id, action, diff->>'field' AS champ, diff->>'operator' AS operateur, diff->>'ticket' AS ticket
     FROM audit_log WHERE diff->>'source' = 'accounts:release-phone' ORDER BY id DESC LIMIT 5;
   -- 0 attendu : aucun numero E.164 dans les lignes de la commande
   SELECT count(*) AS lignes_avec_numero FROM audit_log WHERE diff->>'source' = 'accounts:release-phone' AND diff::text ~ '\+[0-9]{8,}';
   -- le compte du tiers (identifiant note a l'etape 2) : libere = true
   SELECT phone LIKE 'libere:%' AS libere, phone_verified_at IS NULL AS non_prouve FROM users WHERE id = '<identifiant>';
   SQL
   ```
   Attendu : une ligne `phone_released`, champ `phone`, l'opérateur et le ticket ; `lignes_avec_numero = 0` ; `libere = t`. Reporter au ticket
   l'heure de la ligne d'audit, puis le fermer quand la personne a confirmé sa connexion.

**Ce qu'on ne fait jamais.**
- Libérer un numéro **prouvé** (`phone_verified_at` posé) : la commande refuse. Le litige (numéro recyclé par l'opérateur, puce perdue...) passe par
  une vérification hors outil avec le PO ; jamais d'écriture SQL à la main.
- Libérer le numéro d'un compte **hors site** (créé par code, invitation ou import) : la commande refuse ; ne pas contourner.
- Libérer sans preuve de possession conforme au ticket, sur la seule parole, un appel ou un document.
- Effacer ou modifier les données du tiers, révoquer ses sessions, toucher à son essai.
- Copier un code (de B ou de l'application) dans un ticket, un journal ou une messagerie ; lancer la commande avec `run` ou rediriger sa sortie.

**Rejouer en recette** (avant la première utilisation en production, puis à chaque changement de la commande) : créer sur le site de recette un
compte avec un numéro de test jamais prouvé ; essai à blanc (rien écrit : `SELECT phone FROM users WHERE id = ...` inchangé) ; `--execute` sans
`--ticket` : refus ; `--execute --operator --ticket` ; requêtes de l'étape 5 ; connexion par code avec ce numéro : compte créé ; essai à blanc sur
un compte créé par code : refus `hors_site`. Noter le résultat dans `docs/plan/etat.md`.

### 6.13 Ouvrir l'inscription publique (`SIGNUP_CUTOVER_AT`, Q-MDP-18, Q-WEB-MDP-12, OPS-06)

En production, `POST /v1/auth/register` n'accepte les inscriptions que si **les textes légaux en vigueur sont tous au statut `valide`** et si
**`SIGNUP_CUTOVER_AT` est posée et passée** (`isSignupOpen`, `apps/api/src/users/legal-texts.ts`). Sinon il répond 422 `SIGNUP-CLOSED`
(« L'inscription ouvre bientôt. ») et `GET /v1/countries` renvoie `signup_open: false`. Même `$DC` qu'en 6.12.

**Conditions (toutes, preuves au ticket) :**
1. **Accord écrit du PO** sur la date d'ouverture (bascule : jamais par délégation).
2. **Textes légaux** : chaque entrée de `LEGAL_TEXTS` (`apps/api/src/users/legal-texts.ts`, chaque type, `fr` et `en`) a `status: 'valide'` dans
   l'image **déployée**, et les pages du site qui les affichent sont publiées. Contrôle sur le serveur :
   `$DC exec api node -e "console.log(require('./dist/users/legal-texts.js').legalTextsValidated())"` → `true`.
3. **BE-16 en production** et 6.12 rejouée en recette (`$DC exec api ls dist/scripts/release-phone.js`).
4. Prérequis du plan (`docs/plan/lots/P1.4.md`) : BE-MDP-07, BE-MDP-04ter, BE-MDP-08a en production (sinon un compte du site ne pourrait pas
   supprimer son compte) ; migration 032 appliquée (6.10.1).
5. Les e-mails partent : `EMAIL_PROVIDER=connector` et Postmark configuré (8.1) ; le lien d'inscription part par e-mail.

**Choisir la valeur.** Un instant **UTC**, format `AAAA-MM-JJTHH:MM:SSZ` (Z majuscule, sans décalage), ex. `2026-12-15T07:00:00Z` (= 08:00 à
Douala). Elle se fixe **une seule fois** : les comptes créés avant elle sont « d'avant P1.4 » (leur adresse non vérifiée reçoit encore le lien
d'oubli si leur numéro est prouvé, et le préavis de purge par e-mail). Ne pas mettre une date ancienne (des comptes perdraient ce statut) ni la
changer ensuite. Une date à venir est permise : l'inscription s'ouvre d'elle-même à cet instant, sans redémarrage. Noter la valeur au ticket et
dans `docs/plan/etat.md`.

**Poser la variable :**
```bash
printf 'SIGNUP_CUTOVER_AT=2026-12-15T07:00:00Z\n' >> .env   # une seule definition : retirer d'abord toute ligne SIGNUP_CUTOVER_AT existante
bash infra/deploy/infomaniak/check-env.sh .env   # attendu : NOTE : SIGNUP_CUTOVER_AT=... (passee) ou (a venir) ; aucun REFUSE
$DC up -d --no-build api                     # la variable est lue au demarrage
$DC ps api                                   # healthy
```
`check-env.sh` (lancé aussi par `deploy.sh`) **refuse** une valeur illisible (sans `Z`, avec décalage, date seule, plus de 3 décimales), une date
impossible (30 février, 24:00) ou deux définitions : l'API, elle, la traiterait comme absente sans rien dire (inscription fermée et aucun
compte « d'avant »).

**Vérifier** (depuis n'importe quel poste ; `<domaine>` = domaine public de l'API) :
```bash
curl -s https://<domaine>/v1/countries | grep -o '"signup_open":[a-z]*'      # "signup_open":true en moins d'une minute (max-age 60 s)
curl -s -X POST https://<domaine>/v1/auth/register -H 'content-type: application/json' -d '{}' | grep -c SIGNUP-CLOSED   # 0
```
Le corps vide n'inscrit personne : inscription ouverte, il est refusé pour sa forme (422 `VALIDATION_ERROR`) et non plus par `SIGNUP-CLOSED`.
Si `signup_open` reste `false` après une minute alors que l'instant est passé : textes légaux pas tous `valide` dans l'image (condition 2) ou
variable absente du conteneur (`$DC exec api printenv SIGNUP_CUTOVER_AT`). Puis une inscription complète par l'équipe, avec une adresse de l'équipe.
Suivre ensuite les 409 `SIGNUP-PHONE-TAKEN` (SEC-05-R2) : chaque signalement suit 6.12.

**Retour arrière** (fermer l'inscription) : retirer la ligne `SIGNUP_CUTOVER_AT` de `.env` (`sed -i '/^SIGNUP_CUTOVER_AT=/d' .env`), puis
`bash infra/deploy/infomaniak/check-env.sh .env` et `$DC up -d --no-build api` ; vérifier `"signup_open":false` en moins d'une minute et
`grep -c SIGNUP-CLOSED` = 1. Les comptes créés pendant l'ouverture restent (comptes du site). Tant que la variable est absente, aucun compte n'est
« d'avant P1.4 » (liens d'oubli et préavis e-mail des comptes anciens à adresse non vérifiée suspendus) : rouvrir avec **la même valeur**, jamais
une nouvelle (Q-OPS06-02).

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
| agrégateurs configurables dans l'admin (ADR-017) | trousseau de clé maîtresse + `PAYMENT_*` | voir la section 10 (installation, rotation, import des `NOKASH_*`, premier paiement réel) |
| `PAYMENT_WEBHOOK_SECRET` | secret HMAC fourni par l'agrégateur | vérification des webhooks |
| `METRICS_TOKEN` | jeton aléatoire de 16 caractères au moins (`openssl rand -hex 24`), le même que celui du job Prometheus `api` | obligatoire en production : l'API refuse de démarrer sans lui ; protège `GET /v1/metrics` (Bearer) |
**L'API refuse de démarrer en production** avec `OTP_DEV_ECHO=true`, avec `SEED_ON_START=true` (sauf recette fictive : `ALLOW_DEMO_SEED=1` en plus, et l'entrypoint du conteneur applique la même règle avant le seed), avec un secret JWT / `PAYMENT_WEBHOOK_SECRET` / `INBOUND_SECRET` de moins de 32 caractères, identique à un autre ou contenant `change-me`. `deploy.sh` génère les secrets absents et **refuse** un `.env` dangereux (`infra/deploy/infomaniak/check-env.sh`, test : `test-check-env.sh`). Swagger (`/v1/docs`, `/v1/openapi.json`) est coupé en production (`ENABLE_SWAGGER=1` pour une recette fermée). Sans écho OTP, une recette se connecte avec de vrais SMS ou un fournisseur de test, pas avec `dev_code`.

### 8.1 Codes de connexion par e-mail (décision du PO du 2026-12-06)
Tant que les SMS sont bloqués (nom d'expéditeur « RecallFarm » non validé chez MboaSMS), un code de connexion peut partir par e-mail :
`POST /v1/auth/otp/request {"phone": "+237...", "channel": "email"}` l'envoie à l'adresse `users.email` du compte de ce numéro. Sans compte
ou sans adresse, compte non actif, ou `EMAIL_PROVIDER` autre que `connector` en production : même réponse, rien n'est envoyé (code leurre).
Limites : celles du SMS (IP, préfixe, numéro) plus `OTP_EMAIL_PER_1H` (5) et `OTP_EMAIL_PER_24H` (6) par adresse. Décision : D-12
(docs/plan/decisions/D-12-code-connexion-email.md). **Deux comptes `platform_admin` ont déjà une adresse**, posée par l'orchestrateur sur
demande écrite du PO ; les autres comptes n'en ont pas. Faire recevoir un code par e-mail à **chaque** administrateur (étape 6) avant de
considérer son adresse comme fiable.

1. **Jeton** : ajouter `POSTMARK_SERVER_TOKEN=<jeton de serveur Postmark>` dans `infra/providers/connectors.env` (`chmod 600`, hors dépôt,
   jamais dans `.env` : `check-env.sh` le refuse).
2. **Connecteur** : copier le bloc `descriptor` de `infra/providers/modeles/postmark.json` sous `connectors.postmark` de `providers.json`
   et ajouter `"email": "postmark"` dans `routing` (voir `infra/providers/README.md`, section E-mail). L'expéditeur
   `no-reply@recallfarm.com` est dans `email.from` ; il doit être confirmé chez Postmark (signature ou domaine).
3. **`.env`** : `EMAIL_PROVIDER=connector` (et, si le connecteur n'a pas `email.from`, `EMAIL_FROM=no-reply@recallfarm.com`).
4. Redémarrer : `docker compose up -d api`. L'API refuse de démarrer si `routing.email`, le canal `email`, l'expéditeur ou
   `POSTMARK_SERVER_TOKEN` manque (message en français, nom de la variable seulement).
5. **Donner une adresse à un compte** (simulation d'abord, puis écriture, puis test de réception) :
   ```bash
   docker compose run --rm --no-deps api node dist/scripts/set-email.js --phone +2376XXXXXXXX --email prenom@domaine.tld            # simulation, n'écrit rien
   docker compose run --rm --no-deps api node dist/scripts/set-email.js --phone +2376XXXXXXXX --email prenom@domaine.tld --execute --operator "<vos initiales>"  # écrit
   # poste de développement : cd apps/api && npm run accounts:set-email -- --phone ... --email ... [--execute --operator ...]
   ```
   La simulation affiche l'adresse **en clair** (normalisée en minuscules) : vérifiez l'orthographe avec la personne avant d'écrire. L'écriture
   n'affiche que des masques (`s***@g***.com`) et consigne `--operator` (obligatoire, 2 à 64 caractères, sans adresse) dans l'audit.
   **Juste après l'écriture**, faire demander un code par e-mail par la personne (étape 6) : une adresse n'est fiable qu'après une réception.
   Codes de sortie : 0 fait (ou simulation, ou adresse déjà en place),
   64 usage, 2 refusé (`invalid_phone`, `invalid_email`, `no_account`, `email_taken` : adresse déjà prise par un autre compte, sans égard à
   la casse), 1 erreur inattendue. L'adresse est stockée en minuscules, une ligne `audit_log` (`entity = 'users'`, `diff.source =
   'accounts:set-email'`, `diff.operator`, sans l'adresse) est écrite. L'adresse reste dans l'historique du shell : `history -d` après coup si besoin.
6. **Vérifier** : demander un code avec `"channel": "email"` depuis l'écran de connexion, puis
   ```sql
   -- lecture seule : le dernier e-mail de code (l'adresse n'est jamais stockee)
   SELECT queued_at, status, provider, provider_ref, error_code FROM outbound_messages
    WHERE channel = 'email' AND template_code = 'otp_email' ORDER BY queued_at DESC LIMIT 5;
   ```
   `envoye` + `provider_ref` = `MessageID` Postmark ; `echoue` : `error_code` (`http_422:412` compte Postmark en attente d'approbation,
   `http_401:10` jeton) et `docker compose logs api | grep "message <id> refuse"` pour le motif masqué. Métriques :
   `rf_email_sent_total{provider="postmark"}`, `rf_otp_codes_total{channel="email"}`, `rf_otp_request_refusals_total{reason=~"email_.*"}`.

**Retour arrière** : `EMAIL_PROVIDER=simulator` (ou retirer la variable) puis `docker compose up -d api` ; les adresses données restent en
base sans effet tant que personne ne demande `channel: email`.

#### 8.1.1 Flux Postmark des rappels et webhook des accusés (D-14, IN-EM-01) — à faire par l'exploitant
Les rappels, les alertes, les avis de compte (`trial_notice`, `read_only_notice`) et le préavis de purge (`purge_notice_email`) partent sur un
**flux Postmark à part** (`POSTMARK_REMINDER_STREAM`, modèle 1.2.0, §6.11) ; les codes et liens de connexion restent
sur `outbound` : un pic ou des rebonds de rappels ne dégradent jamais la délivrabilité des liens de connexion. Postmark nous dit par webhook
si un e-mail est remis, rebondi ou refusé : la ligne `outbound_messages` passe à `delivre`, `rebondi` ou `echoue` (`rebondi` = adresse morte
ou plainte : plus d'e-mail de rappel vers ce compte pendant 30 jours). Cette configuration n'envoie aucun rappel par elle-même (ordonnanceur :
IN-EM-02 ; aucun rappel par e-mail en production avant SEC-EM-01, BE-EM-03 et la décision Q-D14-04).

1. **Flux chez Postmark** : Servers > (serveur RecallFarm) > Message Streams > Create message stream, type **Transactional**
   (pas Broadcasts), ID `rappels` (l'ID ne se change plus après création ; 10 flux au plus par serveur).
2. **Variables** dans `infra/providers/connectors.env` (`chmod 600`, jamais dans `.env`) :
   ```bash
   POSTMARK_REMINDER_STREAM=rappels                    # l'ID du flux de l'étape 1 (pas un secret)
   POSTMARK_WEBHOOK_TOKEN=<sortie de : openssl rand -hex 32>   # secret, 64 caractères
   ```
3. **Connecteur** : remplacer le bloc `connectors.postmark` de `providers.json` par le `descriptor` de `infra/providers/modeles/postmark.json`
   **1.1.0** (il ajoute `inbound_auth`, `email.streams`, `email.dlr` et `MessageStream: "{{stream}}"`). L'API refuse de démarrer si
   `POSTMARK_REMINDER_STREAM` ou `POSTMARK_WEBHOOK_TOKEN` manque (message en français, nom de la variable seulement).
4. **Redémarrer** : `docker compose up -d api`.
5. **Webhooks chez Postmark**, une fois **pour chaque flux** (`outbound` ET `rappels` : un webhook appartient à un seul flux) :
   Message Streams > (flux) > Webhooks > Add webhook :
   - URL : `https://<domaine de l'API>/v1/connectors/postmark/dlr?channel=email` (HTTPS seulement) ;
   - « Add custom header » : nom `X-RecallFarm-Webhook-Token`, valeur = `POSTMARK_WEBHOOK_TOKEN` (Postmark ne signe pas ses
     webhooks : ce jeton, comparé en temps constant, est la seule preuve que l'appel vient de Postmark) ;
   - événements : **Delivery**, **Bounce**, **Spam Complaint** seulement (pas Open, Click, Subscription Change) ;
   - **décocher « Include bounce content »** (et le contenu des plaintes) : `IncludeContent: false`. Le contenu brut du rebond
     (message d'origine, en-têtes, adresses) ne doit pas nous parvenir : nous ne lisons que `RecordType`, `Type` et `MessageID`.
   - ne jamais mettre le jeton dans l'URL (pas d'authentification par paramètre d'URL) : les accusés e-mail en GET sont refusés (404).
6. **Vérifier** : bouton « Send test » du webhook (le message d'essai n'existe pas chez nous : réponse 200 `applied: false`, rien écrit) ;
   `docker compose logs api | grep "appel entrant refuse"` ne doit rien montrer (sinon le jeton diffère : un 401 n'est **jamais** retenté
   par Postmark, les accusés seraient perdus). Après les premiers vrais envois, en lecture seule :
   ```sql
   SELECT template_code, status, error_code, count(*) FROM outbound_messages
    WHERE channel = 'email' AND queued_at > now() - interval '24 hours' GROUP BY 1, 2, 3 ORDER BY 1, 2;
   ```
   Dans l'activité Postmark, un rappel apparaît sous le flux `rappels`, un code de connexion sous `outbound`.
7. **Rotation du jeton de webhook, sans perdre d'accusé** (les deux valeurs sont acceptées pendant la bascule) :
   1. `connectors.env` : `POSTMARK_WEBHOOK_TOKEN_PRECEDENT=<valeur actuelle>` puis `POSTMARK_WEBHOOK_TOKEN=<nouvelle valeur, openssl rand -hex 32>` ;
   2. `providers.json`, bloc `connectors.postmark.inbound_auth` : ajouter `"previous_value": "${env:POSTMARK_WEBHOOK_TOKEN_PRECEDENT}"` ;
      `docker compose up -d api` (l'ancienne et la nouvelle valeur passent) ;
   3. chez Postmark, mettre la nouvelle valeur dans l'en-tête des deux webhooks (outbound et rappels) ;
   4. retirer `previous_value` de `providers.json` et la variable `POSTMARK_WEBHOOK_TOKEN_PRECEDENT`, puis `docker compose up -d api`.
   En production, chaque jeton entrant (valeur, valeur précédente) doit faire 32 caractères au moins : sinon l'API refuse de démarrer
   (« secret entrant trop court », avec l'emplacement, jamais la valeur).

**Avant toute mise à jour de l'API (règle des 32 caractères, contre-revue IN-EM-01)** : une API qui refuse de démarrer après une mise à
jour est un incident. Vérifier d'abord, sur le serveur, la longueur de chaque jeton `inbound_auth` de type `header` ou `query` de
`providers.json` (valeur ou variable `${env:}` de `connectors.env`, avec `previous_value`) : 32 caractères au moins, sinon le remplacer
(`openssl rand -hex 32`) chez le fournisseur ET dans `connectors.env` avant la mise à jour. Une clé HMAC (`secret`) plus courte ne bloque
pas : avertissement « clé HMAC entrante courte » dans `docker compose logs api`. Si l'API refuse quand même de démarrer : revenir à l'image
précédente (§ retour arrière), corriger le jeton, redéployer. Vérifié en production le 2026-12-09 : aucun connecteur n'y a d'`inbound_auth`.

**Retour arrière** : remettre le bloc `connectors.postmark` du modèle 1.0.0 (`git show <tag précédent>:infra/providers/modeles/postmark.json`)
puis `docker compose up -d api` : tout repart sur `outbound`, les accusés reçoivent 404 (Postmark ne les retente pas) ; supprimer les webhooks
chez Postmark. Les statuts déjà écrits restent dans `outbound_messages`.

### 8.2 Mot de passe des administrateurs (D-13, ADR-020) : lien d'exploitation puis coupure du code par e-mail
La console se connecte par **numéro ou adresse + mot de passe** (`POST /v1/auth/login`). Les deux comptes `platform_admin` n'ont pas encore de
mot de passe : l'exploitant leur remet **un lien à usage unique** avec `accounts:password-link` (aucun e-mail ni SMS nécessaire, donc utilisable
avant l'approbation de Postmark). La commande est **réservée aux comptes ayant un rôle de plateforme** (Q-MDP-03).

**Avant** : la migration `1761500000025-PasswordAuth` est appliquée (déploiement normal, réversible, aucun mot de passe touché) ; `.env` a
`PUBLIC_APP_URL=https://<domaine du site>` (`check-env.sh` le refuse sinon : le lien ouvre `{PUBLIC_APP_URL}/compte/nouveau-mot-de-passe#t=<jeton>`) ;
la page `/compte/nouveau-mot-de-passe` du site est publiée (WEB-MDP-01) ; `UV_THREADPOOL_SIZE` vaut 8 dans le conteneur (compose le pose).
L'image contient la commande : `docker compose exec api ls dist/scripts/password-link.js`.

1. **Simulation** (n'écrit rien, ne crée aucun jeton) : compte trouvé (masques du numéro et de l'adresse), rôles, mot de passe déjà posé ou non.
   ```bash
   docker compose exec api node dist/scripts/password-link.js --phone +2376XXXXXXXX
   # ou --email prenom@domaine.tld ; poste de développement : cd apps/api && npm run accounts:password-link -- --phone ... [--execute --operator ...]
   ```
2. **Créer le lien** (avec la personne au bout du fil, avant de lancer). **Les 2 comptes `platform_admin` ont `otp_verified = false`** : leur numéro n'a jamais été prouvé par un code, donc `phone_verified_at` est nul après la migration et `login` répondrait 403 `AUTH-EMAIL-UNVERIFIED` même avec un mot de passe juste. La simulation (étape 1) le dit (« numero jamais prouve »). Pour ces deux comptes, ajouter **`--attest-phone`** : l'exploitant atteste le numéro d'un compte de plateforme **identifié par le PO**, `phone_verified_at` est posé dans la même transaction que le lien et l'audit porte `attested_phone: true` et l'opérateur.
   ```bash
   docker compose exec api node dist/scripts/password-link.js --phone +2376XXXXXXXX --execute --operator "<vos initiales>" --attest-phone   # chacun des 2 administrateurs
   docker compose exec api node dist/scripts/password-link.js --phone +2376XXXXXXXX --execute --operator "<vos initiales>" [--ttl-min 30]  # compte dont le numero est deja prouve : sans --attest-phone
   ```
   `--attest-phone` n'est accepté qu'avec `--execute --operator` et qu'avec un compte ayant un rôle de plateforme ; sans l'option, rien ne change sur `users`. **L'attestation est définitive** : `phone_verified_at` reste posé même si le lien n'est jamais utilisé ou expire. **Relire le numéro** (simulation, masque affiché) avec le PO avant de lancer : un mauvais numéro attesté ne se rattrape que par une écriture SQL de l'exploitant.
   `--ttl-min` : 5 à 60 (30 par défaut). **Toujours `exec`**, jamais `run` : la sortie va au seul terminal de l'exploitant, pas aux journaux du
   conteneur. Le **lien est affiché une seule fois**, avec son heure d'expiration ; rien d'autre ne l'écrit (la base ne garde que son haché SHA-256, l'audit
   n'a ni le jeton ni le numéro). Ne pas le rediriger vers un fichier, ne pas le copier dans un ticket ni une messagerie : le transmettre à
   l'administrateur de vive voix ou par un canal privé. Un nouveau lien annule les précédents du compte.
3. **L'administrateur** ouvre le lien, choisit son mot de passe (8 à 128 caractères, sans règle de composition, hors liste de mots de passe courants),
   puis se connecte à `/admin/login` par son numéro ou son adresse. L'exploitant ne voit jamais le mot de passe. Le lien de cette commande **ne prouve pas**
   l'adresse e-mail (seul un lien reçu par e-mail le fait).
4. **Vérifier** : l'administrateur se connecte ; en lecture seule :
   ```sql
   SELECT phone, (password_hash IS NOT NULL) AS a_un_mot_de_passe, password_changed_at FROM users WHERE platform_roles <> '{}';
   SELECT at, diff->>'operator' AS operateur FROM audit_log WHERE entity = 'users' AND diff->>'source' = 'accounts:password-link' ORDER BY id DESC LIMIT 5;
   ```
5. **Couper le code par e-mail** quand **les deux** administrateurs ont un mot de passe : `.env` `OTP_EMAIL_ENABLED=false` puis
   `docker compose up -d api`. Un lien de réinitialisation donne déjà le même pouvoir à la boîte mail : le code par e-mail n'apporte plus rien.
   La réponse de `POST /v1/auth/otp/request {channel: "email"}` reste la même (code leurre, rien n'est envoyé).

Codes de sortie de la commande : 0 fait (ou simulation), 64 usage (option inconnue, répétée ou manquante, `--operator` absent avec `--execute`,
`--ttl-min` hors 5 à 60, `DATABASE_URL` ou `PUBLIC_APP_URL` absent, `PUBLIC_APP_URL` pas en https en production), 2 refus (`invalid_phone`,
`invalid_email`, `no_account`, `account_inactive`, `not_platform_account`), 1 erreur inattendue (message sans paramètres de requête).
Limites de connexion (par identifiant, IP et préfixe, verrou de 15, 30 puis 60 minutes au plus) : ADR-020 L.

**Incident « administrateur bloqué »** (réponse 429 `AUTH-RATE` à la connexion, souvent par les essais d'un tiers) : 1. attendre au plus 60 minutes (le verrou ne dépasse jamais cette durée) ou, tout de suite, 2. lancer la commande pour cet administrateur (étape 2, **sans** `--attest-phone` si son numéro est déjà prouvé) : il ouvre le lien, choisit un mot de passe, et la réinitialisation **efface les compteurs et le verrou** de ses identifiants ; 3. vérifier qu'il se connecte, puis chercher l'origine des essais (journaux du gateway, IP et préfixes). « Mot de passe oublié » fait la même chose si l'adresse du compte reçoit les e-mails (Postmark approuvé). Une IP qui forcerait plusieurs comptes est bloquée par les limites par IP et par préfixe (20 échecs / 15 min, 100 / 24 h, 200 / h) sans toucher aux compteurs des comptes visés.
**Retour arrière** : `OTP_EMAIL_ENABLED=true` rend le canal e-mail ; les mots de passe posés restent sans effet sur les routes de code. La migration
025 se défait (`down`) sans perte : `password_hash`, `password_changed_at`, `phone_verified_at` et `auth_link_tokens` vont dans le schéma `rf_backup_password`
et reviennent au `up` suivant.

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

## 10. Agrégateurs de paiement configurables (ADR-017, RB-10 à RB-15)

Les agrégateurs (NOKASH par défaut) se décrivent dans l'administration ; leurs secrets sont chiffrés en base par une
**clé maîtresse** (KEK) tenue dans un **fichier** monté dans le conteneur `api` seulement. Sans cette clé, l'API démarre mais
les agrégateurs de la base sont **indisponibles** (nouveaux paiements 422 `PAY-SUSPENDED`, bandeau admin) : aucun repli
automatique vers un autre agrégateur (décision PO Q-PAY-18), aucun repli sur l'environnement (Q-PAY-19). Le simulateur et les
connecteurs du fichier `providers.json` ne sont pas touchés. Format du trousseau : `rf-keyring-v1`
(JSON `{"format":"rf-keyring-v1","active":"<kid>","keys":[{"kid","key"}]}`, clés de 32 octets en base64), défini par S-01 en tête de
`apps/api/src/common/security/secret-box.ts` ; l'API refuse un fichier aux droits plus larges que 0400/0440/0600/0640.

### 10.1 Variables de déploiement (`.env`, aucune valeur secrète)
| Variable | Rôle | Défaut |
|---|---|---|
| `PAYMENT_KEYRING_HOST_FILE` | chemin **hôte** du trousseau, monté en lecture seule sur `/run/secrets/payment_keyring` (`PAYMENT_SECRETS_KEYRING_FILE` est fixé par le compose) | vide : agrégateurs indisponibles |
| `PAYMENT_KEYRING_OUT_DIR` | répertoire hôte (0700, uid 1000) où `secrets-rewrap --retire` écrit le nouveau trousseau | `/etc/recallfarm/out` |
| `PAYMENT_ALLOWED_HOSTS` | hôtes sortants autorisés (noms exacts, virgules) : `api.nokash.app` | vide |
| `PAYMENT_ENV_ALLOWLIST` | motifs `${env:}` admis en plus des champs des modèles : `NOKASH_*` **le temps de l'import seulement** | vide |
| `PAYMENT_EGRESS_IPS` | IPv4 sortantes fixes du serveur, affichées à l'admin pour la déclaration | vide |
| `PAYMENT_TEMPLATES_DIR` | modèles (`infra/providers/modeles`, monté en lecture seule) | `/run/providers/modeles` |
| `PAYMENT_ROUTING_SALT` | sel du partage par poids entre agrégateurs de même priorité (`HMAC(sel, payment_id)`) : **16 caractères au moins**, secret, identique sur toutes les instances ; sans lui le sel est dérivé du secret des jetons d'accès (rotation de ce secret = nouveau partage, sans effet sur les paiements déjà lancés) | dérivé |
| `PAYMENT_SECRET_GRACE_H` | tolérance des anciennes générations de secret en entrée, **0 à 72 h** | défaut du code |

`check-env.sh` refuse : grâce hors de 0-72, hôte avec schéma ou joker, motif de `PAYMENT_ENV_ALLOWLIST` qui couvre un secret de l'API
(`JWT_*`, `METRICS_TOKEN`...) ou de moins de 5 caractères, IPv4 mal formée, trousseau déclaré mais absent, vide ou aux droits
autres que 400/600. Test : `bash infra/deploy/infomaniak/test-check-env.sh`.

### 10.2 RB-10 Première installation du trousseau
```bash
sudo install -d -m 711 -o root /etc/recallfarm        # 0711 : traversable par l'utilisateur de deploy.sh (sans sudo) ; le FICHIER reste 0400
sudo install -d -m 700 -o 1000 /etc/recallfarm/out    # sortie de la rotation (10.3)
sudo bash infra/scripts/payment-keyring.sh init /etc/recallfarm/payment-keyring.json   # fichier 0400, propriétaire uid 1000 ; la clé n'est JAMAIS affichée
echo 'PAYMENT_KEYRING_HOST_FILE=/etc/recallfarm/payment-keyring.json' >> .env
bash infra/deploy/infomaniak/check-env.sh .env                                         # refuse fichier absent, droits autres que 400, mauvais propriétaire, répertoire non traversable, chemin dans le dépôt
docker compose up -d api                                                               # recréé : le montage change
# GET /v1/admin/payment-secrets/keyring (jeton platform_admin) : kid seulement, ici `kek-AAAA-MM-JJ`
```
**Tout de suite après** : séquestre (10.5). Les sauvegardes du serveur (`pg_dump`, pgBackRest) ne contiennent PAS la clé : c'est voulu
(la base seule ne suffit pas à lire les secrets), mais la clé est donc à conserver à part. Le fichier n'est ni dans le dépôt ni dans
l'archive de `deploy.sh`.

### 10.3 RB-11 Rotation de la clé maîtresse, puis retrait de l'ancienne
Rythme : annuel et après tout départ d'un détenteur (Q-PAY-13, recommandation). Une rotation n'interrompt aucun paiement.
Le script `secrets-rewrap` (S-01) tourne dans un **conteneur à la demande** : `docker compose --profile tools run --rm secrets-rewrap [option]`
(mode `secrets-rewrap` de l'entrypoint, modèle de `purge-scope-history`). Il reçoit le compte propriétaire par `MIGRATION_DATABASE_URL` (variable du
service, issue de `.env` : rien en ligne de commande, rien dans l'historique du shell) et le trousseau monté **le temps de l'opération seulement**.
Sans option : simulation. Prérequis : image construite avec le script compilé (demande à securite-conformite, requests.md).
1. `sudo bash infra/scripts/payment-keyring.sh rotate /etc/recallfarm/payment-keyring.json` : ajoute une clé (`kek-AAAA-MM-JJ`) et la rend active, **garde l'ancienne**. Verrou : une seule opération à la fois.
2. `docker compose up -d --force-recreate api` (le fichier est lu au démarrage).
3. `docker compose --profile tools run --rm secrets-rewrap` (simulation), puis `... secrets-rewrap --apply` : ré-enveloppe les clés de données et **re-signe les HMAC d'intégrité des versions** avec la clé active, dans une transaction ; code 2 si une ligne est altérée ou sous une clé absente.
4. `... secrets-rewrap --usage` doit afficher **0 secret et 0 version** sous l'ancienne clé (`GET /v1/admin/payment-secrets/keyring` aussi).
5. **Avant le retrait : aucun paiement par carte ouvert.** La page de paiement d'un paiement ouvert est scellée avec la clé active dans `payments.raw.redirect_enc` ; `secrets-rewrap` ne la compte pas dans l'usage d'une clé et ne la re-scelle pas. Retirer une clé tant que des paiements carte sont `initie` ou `en_attente` (ou `a_verifier` non purgé) rend leur page illisible au rejeu (le payeur recommence après l'issue du paiement, rien n'est perdu côté argent). Vérifier : `SELECT count(*) FROM payments WHERE raw ? 'redirect_enc';` doit donner 0. Puis `... secrets-rewrap --retire <ancien kid> --out /out/nouveau.json` : écrit, dans `/etc/recallfarm/out/`, un trousseau sans l'ancienne clé ; refuse (code 3) si la clé est active ou encore utilisée.
6. `sudo bash infra/scripts/payment-keyring.sh install /etc/recallfarm/out/nouveau.json /etc/recallfarm/payment-keyring.json` : remplace le trousseau et **supprime** le fichier source (il contenait des clés en clair) ; puis `docker compose up -d --force-recreate api`.
7. Remplacer la copie du séquestre (10.5) et détruire l'ancienne selon la politique du coffre.

Chaque `--apply` et `--retire` est journalisé dans `audit_log` (kid et compteurs, sans valeur). Ne jamais retirer une clé tant que l'étape 4 n'affiche pas 0.
Retour arrière avant l'étape 6 : rien à faire (l'ancienne clé est toujours dans le trousseau, l'API déchiffre avec l'une ou l'autre).

### 10.4 RB-12 Retrait d'un agrégateur, perte ou compromission de la clé
- **Retirer un agrégateur** : `POST /v1/admin/payment-aggregators/<code>/suspend` (motif obligatoire, audit), nouvelle table de routage sans lui ;
  les paiements ouverts restent à ce connecteur jusqu'à leur issue (statut, rappel, remboursement). Garder ses secrets en base tant qu'un paiement est ouvert.
- **Clé perdue** (ni serveur ni séquestre) : tous les secrets sont indéchiffrables, les agrégateurs passent « indisponibles ». Créer un nouveau trousseau
  (`init`), ressaisir chaque secret dans l'admin (nouvelle génération, quatre yeux), puis relancer les tests « connexion ». Aucun paiement n'est perdu.
- **Clé compromise** : rotation (10.3, étapes 1 à 6) immédiate **et** rotation des secrets chez l'agrégateur (les anciennes valeurs sont à considérer comme connues),
  puis ressaisie ; arrêt global `POST /v1/admin/payment-routing/halt` le temps de l'opération si un doute pèse sur les rappels.

### 10.5 Séquestre de la clé maîtresse (Q-PAY-13 : OUVERTE, décision du PO attendue)
Le besoin : la clé n'est pas dans la base, donc **une restauration après sinistre ne la ramène pas** ; la copie doit survivre à la perte de la VM et à celle d'une personne.

| Option | Principe | Pour | Contre |
|---|---|---|---|
| A (recommandation du dossier) | deux détenteurs (PO + responsable exploitation), copie hors ligne **scellée** (papier ou clé USB chiffrée, deux lieux), rotation annuelle et après tout départ | simple, hors de portée d'une compromission du serveur | dépend de deux personnes ; contrôle annuel de lisibilité à planifier |
| B | partage de secret (Shamir 2 sur 3) entre trois détenteurs | aucun détenteur seul ne peut lire ; tolère la perte d'un | outillage et formation à prévoir ; lourd pour un pilote |
| C | coffre de mots de passe de l'équipe (copie chiffrée) | accessible vite, déjà en place | le coffre devient une cible unique ; droits d'accès à encadrer |
| D | coffre externe ou KMS (Vault, KMS d'hébergeur), possible plus tard grâce au `kid` | rotation et audit natifs | dépendance et coût ; reporté par l'ADR-017 (option 4) |

Dans tous les cas : empreinte notée avec la copie (`payment-keyring.sh check` l'affiche), test de lecture **annuel** sur un poste isolé, journal des accès.
Tant que Q-PAY-13 n'est pas tranchée, aucun paiement réel en production sans au moins un séquestre de type A fait.

### 10.6 RB-13 Importer les `NOKASH_*` dans le coffre, tester, PUIS purger `connectors.env` (Q-PAY-19)
Décision du PO : la voie la plus sûre. L'ordre ne se discute pas : **import, test, purge, vérification**. Les clés ne sont jamais affichées ni collées dans un terminal ou un ticket.
1. Préalable : trousseau en place et séquestré (10.2, 10.5). `PAYMENT_ENV_ALLOWLIST=NOKASH_*` et `PAYMENT_ALLOWED_HOSTS=api.nokash.app` dans `.env`, les trois `NOKASH_*` dans `connectors.env` ; `docker compose up -d --force-recreate api`.
2. Import : admin > Agrégateurs > NOKASH > Secrets > « Importer depuis l'environnement » (`POST .../secrets/import-env`). Avant l'import chaque secret est en source `env`, après il est en source `magasin`, génération 1 (valeurs de `SecretStatusView.source` : `magasin`, `env`, `absent`). L'action « Importer depuis l'environnement » est demandée à l'équipe web (requests.md).
3. Descripteur : passer les références du brouillon de `${env:NOKASH_*}` à `${secret:...}` (règle R6), soumettre, faire approuver par un autre administrateur (quatre yeux), activer.
4. **Test OK avec `${secret:}`** : tests « connexion » puis « solde » sur la version active : verts. Sinon **ne pas purger**.
5. Purge, vérifiée par script (aucune valeur affichée, refus sans confirmation du test) :
   ```bash
   CONFIRM_TEST_OK=1 bash infra/scripts/purge-connectors-env.sh NOKASH_
   ```
   Le script retire les lignes `NOKASH_*` de `infra/providers/connectors.env` (sans copie de sauvegarde : ce serait le même secret en clair), recrée `api` et `migrate`, puis vérifie (a) zéro ligne `NOKASH_*` dans le fichier, (b) zéro variable `NOKASH_*` dans la configuration du conteneur et dans `/proc/1/environ`. Il échoue (code 1) à la moindre trace.
6. Retirer `NOKASH_*` de `PAYMENT_ENV_ALLOWLIST` dans `.env`, `docker compose up -d --force-recreate api`, relancer le test « connexion » : il doit rester vert (preuve qu'aucun repli sur l'environnement n'existait).
7. Restes à nettoyer : historique du shell (`history -c`), fichiers d'éditeur (`~`, `.swp`), presse-papiers, toute copie du fichier sur un poste ou dans un message. Sur SSD ou système de fichiers journalisé, l'écrasement (`shred`) n'est pas fiable : **si une copie a pu fuiter, faire tourner les clés chez NOKASH** puis les ressaisir (10.4).

Retour arrière : aucun nécessaire (les clés sont dans le coffre chiffré) ; en cas d'échec du test avant l'étape 5, rien n'a été retiré.

### 10.7 RB-14 Déclarer les IPv4 sortantes fixes chez NOKASH
NOKASH n'accepte, en mode production, que les IPv4 déclarées (`egress_ip_required` du modèle). La sortie est directe depuis le serveur (pas de proxy au pilote, ADR-017 D3).
1. Relever l'adresse réellement vue de l'extérieur, depuis le conteneur : `docker compose exec -T api wget -qO- https://api.ipify.org` (ou un service équivalent de confiance), et la comparer à celle de l'hébergeur ; elle doit être **fixe** (IP réservée chez l'hébergeur). Provisoire : serveur Infomaniak de recette ; en production réelle, serveur au Cameroun (D-01) : **à redéclarer à chaque déménagement**.
2. La saisir dans `PAYMENT_EGRESS_IPS` (affichage à l'admin), recréer `api`.
3. Déclarer l'adresse chez NOKASH (portail ou courriel du compte) pour le **mode production** ; noter la date et la confirmation. Le mode intégration n'a pas cette restriction.
4. Vérifier par un test « connexion » en mode production avant tout paiement ; un refus avec une adresse correcte = déclaration pas encore effective.

Toute seconde instance d'API ou changement de sortie (NAT, VPN) se déclare **avant** d'y router des paiements.

### 10.8 RB-15 Premier paiement Pro réel en production, par l'équipe
Pas avant : RB-10 à RB-14 faits, mode `production` approuvé (quatre yeux), routes actives, Q-PAY-13 tranchée.
1. Prévenir l'astreinte ; vérifier `GET /v1/ready` et l'absence d'alerte paiement ouverte ; agrégateur « actif » et sain dans l'admin.
2. Un membre de l'équipe achète lui-même la formule Pro mensuelle depuis un compte de test réel (mobile money réel).
3. Contrôler dans l'ordre : paiement `confirme` ; **rappel reçu et signature valide** (journal du rappel, sans corps secret) ; droits Pro activés sur le compte ; montant et devise conformes au plan.
4. Rembourser **à la main** (décision PO : remboursements manuels) : console NOKASH, puis `POST /v1/admin/payments/{id}/manual-refund` ; vérifier le droit retiré et la ligne d'audit.
5. Consigner dans le journal d'exploitation : date, identifiant du paiement, résultat de chaque contrôle. En cas d'écart : `POST /v1/admin/payment-aggregators/<code>/suspend` (ou arrêt global), puis analyse ; aucune route vers un autre agrégateur n'est automatique.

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
- **Construction des images sur le poste** : `deploy.sh` (`rf_build`) donne une valeur factice `build-only` à chaque variable obligatoire de
  `docker-compose.yml` (`${X:?}`), car la lecture du compose au build l'exige ; ces valeurs ne vont ni dans les images ni sur le serveur. Toute nouvelle
  variable obligatoire s'y ajoute (test : `bash infra/deploy/infomaniak/test-build-env.sh`, qui échoue sinon ; arrêt du 2026-12-08 à l'étape 1 sur `RF_OWNER_PASSWORD`).
- **Commandes compose faites à la main (OPS-TAG-01)** : `deploy.sh` écrit dans `.env` du serveur, **avant** le démarrage, `TAG=<version>` et
  `COMPOSE_FILE=docker-compose.yml:infra/deploy/infomaniak/docker-compose.infomaniak.yml` (`pin-deployed-tag.sh`, copie `.env.bak-pin` ; test :
  `test-pin-deployed-tag.sh`). `.env` porte donc la **dernière version déployée ou tentée** : un `docker compose up -d api` fait à la main (changement
  de variable, §8) prend cette image et les limites de mémoire. Si un déploiement a échoué (`migrate` en erreur, l'ancienne API tourne encore),
  `.env` vise déjà la nouvelle version : revenir en arrière (ci-dessous) avant toute commande à la main.
  **Tant que ce correctif n'a pas été déployé**, toute commande à la main porte `-f docker-compose.yml -f infra/deploy/infomaniak/docker-compose.infomaniak.yml`
  et `TAG=<version en ligne>` (incident du 2026-12-08 : `docker compose up -d api` seul a relancé l'ancienne image, `/v1/auth/login` en 404 environ
  une minute, postgres, redis et api sans limite de mémoire). Après : `grep -E '^(TAG|COMPOSE_FILE)=' .env` montre les deux lignes.
  **Retour à une version précédente** : `docker image inspect recallfarm/api:<v> recallfarm/web:<v> >/dev/null` (images encore là), puis
  `bash infra/deploy/infomaniak/pin-deployed-tag.sh .env <v> && docker compose up -d --no-build` (ne pas se contenter de `TAG=<v> docker compose up -d` :
  `.env` garderait la version abandonnée pour la commande suivante).

### État au 2026-11-10
- **En ligne : https://recallfarm.com** (certificat Let's Encrypt jusqu'au 2027-02-08, `www` et HTTP redirigés).
- Fichier nginx actif : `/home/ubuntu/recallvet/docker/nginx/ssl/sites/recallfarm.conf` (= `infra/deploy/infomaniak/recallfarm.nginx.conf`) ;
  ligne `include` aussi proposée dans le dépôt RecallVet (branche `chore/nginx-include-sites`).
- **Renouvellement des certificats à rétablir** : le conteneur `recallvet-certbot` est arrêté (sortie 255) ; en attendant :
  `cd recallvet && docker compose -f docker-compose.prod.yml run --rm --entrypoint certbot certbot renew && docker exec recallvet-nginx nginx -s reload`.
