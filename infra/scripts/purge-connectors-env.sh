#!/usr/bin/env bash
# Purge verifiee des secrets d'un agregateur dans infra/providers/connectors.env APRES import et test OK (Q-PAY-19, DEPLOIEMENT 10.6).
#   CONFIRM_TEST_OK=1 bash infra/scripts/purge-connectors-env.sh NOKASH_
# - refuse sans CONFIRM_TEST_OK=1 (l'operateur atteste : import fait, test « connexion » vert avec ${secret:}) ;
# - retire les lignes <PREFIXE>* (aussi `export PREFIXE...=` et lignes indentees) ; aucune copie de sauvegarde (ce serait le meme secret en clair) ;
#   proprietaire, groupe et droits conserves ; le fichier n'est remplace que si la lecture a reussi (grep : codes 0 et 1 seulement) et si
#   lignes restantes = lignes avant - lignes retirees ; sync avant et apres le remplacement ;
# - recree api (et migrate, son prealable) pour que leur configuration ne contienne plus ces variables ;
# - VERIFIE : zero ligne dans le fichier, zero variable dans la configuration des conteneurs et dans /proc/1/environ de l'API.
# N'affiche JAMAIS une valeur, seulement des noms de variables et des comptes. Code 1 a la moindre trace restante ou au moindre doute.
# Variables : CONNECTORS_ENV (defaut infra/providers/connectors.env), COMPOSE (defaut "docker compose"), SKIP_RECREATE=1 (fichier seulement).
set -euo pipefail
PREFIX="${1:-}"
FILE="${CONNECTORS_ENV:-infra/providers/connectors.env}"
COMPOSE="${COMPOSE:-docker compose}"
ko() { echo "[purge-connectors-env] ECHEC : $*" >&2; exit 1; }
ok() { echo "[purge-connectors-env] ok : $*"; }
# Motif d'une ligne a retirer : `NOM=`, `export NOM=`, avec ou sans indentation.
PAT="^[[:space:]]*(export[[:space:]]+)?${PREFIX}"

# grep : 0 = trouve, 1 = rien, 2 ou plus = ERREUR de lecture : jamais traite comme « zero ligne ».
count() { local n rc=0; n=$(grep -Ec "$2" "$1") || rc=$?; [ "$rc" -le 1 ] || ko "lecture de $1 impossible (grep code $rc)"; echo "$n"; }

printf '%s' "$PREFIX" | grep -Eq '^[A-Z][A-Z0-9]*_$' || ko "prefixe attendu en majuscules, termine par _ (ex. NOKASH_)"
[ "${CONFIRM_TEST_OK:-0}" = 1 ] || ko "refuse sans CONFIRM_TEST_OK=1 : importer les secrets, passer le descripteur en \${secret:} et obtenir un test « connexion » vert AVANT de purger (DEPLOIEMENT 10.6)"

if [ ! -e "$FILE" ]; then
  ok "$FILE absent : rien a purger"
else
  [ -f "$FILE" ] && [ -r "$FILE" ] || ko "$FILE n'est pas un fichier lisible"
  total=$(count "$FILE" '')
  before=$(count "$FILE" "$PAT")
  T="$(mktemp "$FILE.XXXXXX")"; trap 'rm -f "$T"' EXIT
  rc=0; grep -Ev "$PAT" "$FILE" > "$T" || rc=$?
  [ "$rc" -le 1 ] || ko "lecture de $FILE impossible (grep code $rc) : fichier laisse intact"
  kept=$(count "$T" '')
  [ "$kept" -eq $((total - before)) ] || ko "incoherence ($total lignes, $before a retirer, $kept gardees) : fichier laisse intact"
  [ "$(count "$T" "$PAT")" = 0 ] || ko "des lignes ${PREFIX}* subsisteraient : fichier laisse intact"
  chown --reference="$FILE" "$T" 2>/dev/null || true
  chmod --reference="$FILE" "$T" 2>/dev/null || chmod 600 "$T"
  sync "$T" 2>/dev/null || sync
  mv -f "$T" "$FILE"; trap - EXIT
  sync "$FILE" 2>/dev/null || sync
  [ "$(count "$FILE" "$PAT")" = 0 ] || ko "lignes ${PREFIX}* encore presentes dans $FILE"
  ok "$before ligne(s) ${PREFIX}* retiree(s) de $FILE (aucune copie conservee)"
fi

if [ "${SKIP_RECREATE:-0}" = 1 ]; then ok "recreation et verification des conteneurs ignorees (SKIP_RECREATE=1) : verifier a la main"; exit 0; fi
# shellcheck disable=SC2086
$COMPOSE up -d --force-recreate api >/dev/null || ko "recreation de api"
bad=0
for svc in api migrate; do
  # shellcheck disable=SC2086
  ids=$($COMPOSE ps -aq "$svc") || ko "compose ps $svc a echoue : verification impossible"
  for id in $ids; do
    env_names=$(docker inspect --format '{{range .Config.Env}}{{println .}}{{end}}' "$id") || ko "docker inspect $svc a echoue : verification impossible"
    n=$(printf '%s\n' "$env_names" | cut -d= -f1 | grep -c "^${PREFIX}" || true)
    if [ "$n" != 0 ]; then echo "[purge-connectors-env] $svc : $n variable(s) ${PREFIX}* dans la configuration du conteneur" >&2; bad=1; fi
  done
done
# Le code de retour de `exec` compte : une API arretee ou un exec refuse ne vaut pas « zero variable ».
# shellcheck disable=SC2086
penv=$($COMPOSE exec -T api sh -c 'tr "\0" "\n" < /proc/1/environ | cut -d= -f1') || ko "lecture de /proc/1/environ de l'API impossible (API arretee ?) : verification non concluante"
[ -n "$penv" ] || ko "/proc/1/environ vide : verification non concluante"
p=$(printf '%s\n' "$penv" | grep -c "^${PREFIX}" || true)
[ "$p" = 0 ] || { echo "[purge-connectors-env] api : $p variable(s) ${PREFIX}* dans /proc/1/environ" >&2; bad=1; }
[ "$bad" = 0 ] || ko "des variables ${PREFIX}* subsistent : verifier que le fichier env_file est bien infra/providers/connectors.env et qu'aucune variable n'est exportee dans le shell ou .env"
ok "aucune variable ${PREFIX}* dans le fichier, la configuration des conteneurs api/migrate ni /proc/1/environ de l'API"
echo "[purge-connectors-env] OK : relancer le test « connexion » (10.6 etape 6)"
