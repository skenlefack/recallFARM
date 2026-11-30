#!/bin/sh
# Remplace gosu (binaire Go) : meme interface, `gosu <utilisateur>[:<groupe>] <commande...>`, au-dessus de setpriv (util-linux).
set -e
spec="${1:?usage: gosu utilisateur[:groupe] commande...}"; shift
u="${spec%%:*}"; g=""
case "$spec" in *:*) g="${spec#*:}" ;; esac
entry="$(getent passwd "$u")" || { echo "gosu : utilisateur inconnu : $u" >&2; exit 1; }
HOME="$(echo "$entry" | cut -d: -f6)"; export HOME
if [ -n "$g" ]; then
  exec setpriv --reuid="$u" --regid="$g" --clear-groups -- "$@"
fi
exec setpriv --reuid="$u" --regid="$(echo "$entry" | cut -d: -f4)" --init-groups -- "$@"
