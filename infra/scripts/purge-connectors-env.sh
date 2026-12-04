#!/usr/bin/env bash
# Purge verifiee des secrets d'un agregateur dans infra/providers/connectors.env APRES import et test OK (Q-PAY-19, DEPLOIEMENT 10.6).
#   CONFIRM_TEST_OK=1 bash infra/scripts/purge-connectors-env.sh NOKASH_
# - refuse sans CONFIRM_TEST_OK=1 (l'operateur atteste : import fait, test « connexion » vert avec ${secret:}) ;
# - retire les lignes <PREFIXE>* du fichier (aucune copie de sauvegarde : ce serait le meme secret en clair), droits conserves ;
# - recree api (et migrate, son prealable) pour que leur configuration ne contienne plus ces variables ;
# - VERIFIE : zero ligne dans le fichier, zero variable dans la configuration des conteneurs et dans /proc/1/environ de l'API.
# N'affiche JAMAIS une valeur, seulement des noms de variables et des comptes. Code 1 a la moindre trace restante.
# Variables : CONNECTORS_ENV (defaut infra/providers/connectors.env), COMPOSE (defaut "docker compose"), SKIP_RECREATE=1 (fichier seulement).
set -euo pipefail
PREFIX="${1:-}"
FILE="${CONNECTORS_ENV:-infra/providers/connectors.env}"
COMPOSE="${COMPOSE:-docker compose}"
ko() { echo "[purge-connectors-env] ECHEC : $*" >&2; exit 1; }
ok() { echo "[purge-connectors-env] ok : $*"; }

printf '%s' "$PREFIX" | grep -Eq '^[A-Z][A-Z0-9]*_$' || ko "prefixe attendu en majuscules, terminé par _ (ex. NOKASH_)"
[ "${CONFIRM_TEST_OK:-0}" = 1 ] || ko "refuse sans CONFIRM_TEST_OK=1 : importer les secrets, passer le descripteur en \${secret:} et obtenir un test « connexion » vert AVANT de purger (DEPLOIEMENT 10.6)"
[ -f "$FILE" ] || { ok "$FILE absent : rien a purger"; before=0; }

if [ -f "$FILE" ]; then
  before=$(grep -c "^${PREFIX}" "$FILE" || true)
  T="$(mktemp "$FILE.XXXXXX")"; trap 'rm -f "$T"' EXIT
  chmod --reference="$FILE" "$T" 2>/dev/null || chmod 600 "$T"
  grep -v "^${PREFIX}" "$FILE" > "$T" || true
  mv -f "$T" "$FILE"; trap - EXIT
  after=$(grep -c "^${PREFIX}" "$FILE" || true)
  [ "$after" = 0 ] || ko "$after ligne(s) ${PREFIX}* restent dans $FILE"
  ok "$before ligne(s) ${PREFIX}* retiree(s) de $FILE (aucune copie conservee)"
fi

if [ "${SKIP_RECREATE:-0}" = 1 ]; then ok "recreation et verification des conteneurs ignorees (SKIP_RECREATE=1) : verifier a la main"; exit 0; fi
# shellcheck disable=SC2086
$COMPOSE up -d --force-recreate api >/dev/null || ko "recreation de api"
bad=0
# shellcheck disable=SC2086
for svc in api migrate; do
  for id in $($COMPOSE ps -aq "$svc" 2>/dev/null); do
    n=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id" | cut -d= -f1 | grep -c "^${PREFIX}" || true)
    if [ "$n" != 0 ]; then echo "[purge-connectors-env] $svc : $n variable(s) ${PREFIX}* dans la configuration du conteneur" >&2; bad=1; fi
  done
done
# shellcheck disable=SC2086
p=$($COMPOSE exec -T api sh -c 'tr "\0" "\n" < /proc/1/environ | cut -d= -f1' 2>/dev/null | grep -c "^${PREFIX}" || true)
[ "$p" = 0 ] || { echo "[purge-connectors-env] api : $p variable(s) ${PREFIX}* dans /proc/1/environ" >&2; bad=1; }
[ "$bad" = 0 ] || ko "des variables ${PREFIX}* subsistent : verifier que le fichier env_file est bien infra/providers/connectors.env et qu'aucune variable n'est exportee dans le shell ou .env"
ok "aucune variable ${PREFIX}* dans le fichier, la configuration des conteneurs api/migrate ni /proc/1/environ de l'API"
echo "[purge-connectors-env] OK : relancer le test « connexion » (10.6 etape 6)"
