#!/usr/bin/env bash
# Prouve purge-connectors-env.sh avec un faux docker : refus sans confirmation, purge sans fuite, verification qui detecte une trace.
#   bash infra/scripts/test-purge-connectors-env.sh
set -euo pipefail
S="$(cd "$(dirname "$0")" && pwd)/purge-connectors-env.sh"; T="$(mktemp -d)"; trap 'rm -rf "$T"' EXIT
ko() { echo "[test-purge] ECHEC : $*" >&2; exit 1; }
ok() { echo "[test-purge] ok : $*"; }
SECRET1="VALEUR_SECRETE_AAAAAAAAAAAAAAAAAAAAAAAA"; SECRET2="VALEUR_SECRETE_BBBBBBBBBBBBBBBBBBBBBBBB"
mkenv() { printf 'AUTRE_VAR=garde-moi\nNOKASH_I_SPACE_KEY=%s\nNOKASH_APP_SPACE_KEY=%s\n' "$SECRET1" "$SECRET2" > "$T/connectors.env"; chmod 600 "$T/connectors.env"; }
export CONNECTORS_ENV="$T/connectors.env"

# faux compose / docker : l'etat des conteneurs est dans $T/state (liste de noms de variables vus par le conteneur)
mkdir -p "$T/bin"
cat > "$T/bin/fakecompose" <<'EOS'
#!/bin/sh
case "$1" in
  up) cp "$FAKE_ENV_AFTER" "$FAKE_STATE" ;;
  ps) echo cid1 ;;
  exec) [ "${FAKE_EXEC_FAIL:-0}" = 1 ] && exit 1; cat "$FAKE_STATE" ;;
esac
EOS
cat > "$T/bin/docker" <<'EOS'
#!/bin/sh
# docker inspect --format ... <id> : renvoie "NOM=valeur" (la valeur est factice : le script ne doit garder que les noms)
sed 's/$/=x/' "$FAKE_STATE"
EOS
REALGREP="$(command -v grep)"
cat > "$T/bin/grep" <<EOS
#!/bin/sh
[ "\${FAKE_GREP_FAIL:-0}" = 1 ] && exit 2
exec "$REALGREP" "\$@"
EOS
chmod +x "$T/bin/fakecompose" "$T/bin/docker" "$T/bin/grep"
export PATH="$T/bin:$PATH" COMPOSE="fakecompose" FAKE_STATE="$T/state" FAKE_ENV_AFTER="$T/after"

mkenv
if bash "$S" NOKASH_ >/dev/null 2>&1; then ko "purge acceptee sans CONFIRM_TEST_OK=1"; fi
[ "$(grep -c '^NOKASH_' "$CONNECTORS_ENV")" = 2 ] || ko "le fichier a ete touche sans confirmation"; ok "refus sans CONFIRM_TEST_OK=1, fichier intact"
if CONFIRM_TEST_OK=1 bash "$S" nokash >/dev/null 2>&1; then ko "prefixe invalide accepte"; fi
if CONFIRM_TEST_OK=1 bash "$S" "" >/dev/null 2>&1; then ko "prefixe vide accepte"; fi; ok "prefixe invalide ou vide refuse"

# purge reussie : le conteneur recree n'a plus de NOKASH_
printf 'AUTRE_VAR\nNODE_ENV\n' > "$T/after"; : > "$T/state"
out="$(CONFIRM_TEST_OK=1 bash "$S" NOKASH_ 2>&1)" || ko "purge refusee : $out"
printf '%s' "$out" | grep -q "$SECRET1\|$SECRET2" && ko "une valeur secrete est affichee"
[ "$(grep -c '^NOKASH_' "$CONNECTORS_ENV")" = 0 ] && grep -q '^AUTRE_VAR=garde-moi' "$CONNECTORS_ENV" || ko "purge incorrecte du fichier"
ls "$T" | grep -q 'connectors.env\.' && ko "copie ou fichier temporaire laisse"
grep -rq "$SECRET1" "$T" && ko "valeur secrete retrouvee quelque part apres la purge"
ok "purge : lignes retirees, autres variables gardees, aucune valeur affichee ni copie laissee"

# un conteneur qui garde NOKASH_ (ex. variable exportee dans le shell) : echec
mkenv; printf 'AUTRE_VAR\nNOKASH_I_SPACE_KEY\n' > "$T/after"
if CONFIRM_TEST_OK=1 bash "$S" NOKASH_ >/dev/null 2>"$T/err"; then ko "trace dans le conteneur non detectee"; fi
grep -q 'NOKASH_' "$T/err" && ! grep -q "$SECRET1" "$T/err" || ko "message d'echec attendu (noms seulement)"
ok "verification : une variable NOKASH_ restante dans le conteneur fait echouer (sans valeur dans le message)"

# lignes `export` et indentees retirees aussi
printf 'AUTRE_VAR=garde
export NOKASH_I_SPACE_KEY=%s
   NOKASH_APP_SPACE_KEY=%s
	export   NOKASH_NK=%s
AUTRE2=ok' "$SECRET1" "$SECRET2" "$SECRET1" > "$CONNECTORS_ENV"
printf 'AUTRE_VAR
' > "$T/after"
CONFIRM_TEST_OK=1 bash "$S" NOKASH_ >/dev/null 2>&1 || ko "purge des lignes export/indentees"
[ "$(grep -c NOKASH_ "$CONNECTORS_ENV")" = 0 ] && grep -q '^AUTRE2=ok' "$CONNECTORS_ENV" && grep -q '^AUTRE_VAR=garde' "$CONNECTORS_ENV" || ko "lignes export/indentees ou derniere ligne sans saut de ligne"
ok "export NOM=, lignes indentees retirees ; derniere ligne sans saut de ligne gardee"

# erreur de lecture (grep code 2) : le fichier N'EST PAS remplace
mkenv; cp "$CONNECTORS_ENV" "$T/avant"
if FAKE_GREP_FAIL=1 CONFIRM_TEST_OK=1 SKIP_RECREATE=1 bash "$S" NOKASH_ >/dev/null 2>&1; then ko "erreur de lecture traitee comme succes"; fi
cmp -s "$CONNECTORS_ENV" "$T/avant" || ko "fichier modifie malgre l'erreur de lecture"
ok "grep code 2 : echec, fichier intact"

# exec en echec (API arretee) : verification non concluante = echec
mkenv; printf 'AUTRE_VAR
' > "$T/after"
if FAKE_EXEC_FAIL=1 CONFIRM_TEST_OK=1 bash "$S" NOKASH_ >/dev/null 2>&1; then ko "echec de compose exec traite comme succes"; fi
ok "compose exec en echec : verification non concluante, echec"

# fichier absent : rien a purger, la verification des conteneurs a quand meme lieu
rm -f "$CONNECTORS_ENV"; printf 'AUTRE_VAR\n' > "$T/after"
CONFIRM_TEST_OK=1 bash "$S" NOKASH_ >/dev/null 2>&1 || ko "fichier absent doit passer si les conteneurs sont propres"; ok "fichier absent"
echo "[test-purge] OK"
