#!/usr/bin/env bash
# Trousseau de la cle maitresse (KEK) des secrets d'agregateurs de paiement (ADR-017 D2, docs/DEPLOIEMENT.md 10).
#   payment-keyring.sh init   <fichier>         cree le trousseau (une cle active "k1") ; refuse s'il existe deja
#   payment-keyring.sh rotate <fichier>         ajoute une cle, la rend active, GARDE les anciennes (re-enveloppement avant retrait)
#   payment-keyring.sh retire <fichier> <kid>   retire une cle NON active (seulement si GET /v1/admin/payment-secrets/keyring dit 0 usage)
#   payment-keyring.sh check  <fichier>         verifie forme et droits (400 ou 600), affiche l'empreinte de chaque cle
# JAMAIS de cle sur la sortie : seuls les kid et des empreintes (SHA-256 tronque, inexploitable) sont affiches.
# FORMAT (provisoire, a aligner sur S-01 / feat/P1.2-securite-conformite ; seuls KEYRING_FORMAT_VERSION et le code python ci-dessous changent) :
#   {"version":1,"active":"k1","keys":[{"kid":"k1","key":"<base64, 32 octets>","created":"AAAA-MM-JJ"}]}
# Fichier cree en umask 077 puis chmod 400. Proprietaire : KEYRING_OWNER_UID (defaut 1000 = utilisateur `node` de l'image API) si root ou sudo.
set -euo pipefail
umask 077
PY="$(command -v python3 || command -v python || true)"
[ -n "$PY" ] || { echo "ERREUR : python3 requis" >&2; exit 1; }
cmd="${1:-}"; F="${2:-}"; KID_ARG="${3:-}"
if [ -z "$cmd" ] || [ -z "$F" ]; then sed -n '2,8p' "$0" >&2; exit 2; fi
KEYRING_OWNER_UID="${KEYRING_OWNER_UID:-1000}"
KEYRING_FORMAT_VERSION=1
KEYRING_KEY_BYTES=32

# La cle neuve est lue sur stdin (jamais en argument ni dans l'environnement : /proc la montrerait).
# $1 fichier existant ou "" ; $2 fichier de sortie ; $3 mode (init|rotate|retire) ; $4 kid a retirer. Affiche le kid actif.
python_merge() {
  "$PY" -I -c '
import base64, datetime, json, sys
src, out, mode, kid_arg, ver = sys.argv[1:6]
key = sys.stdin.read().strip()
doc = json.load(open(src, encoding="utf-8")) if src else {"version": int(ver), "active": None, "keys": []}
keys = doc["keys"]
if mode in ("init", "rotate"):
    n = 1 + max([int(k["kid"][1:]) for k in keys if k["kid"][:1] == "k" and k["kid"][1:].isdigit()] or [0])
    kid = "k%d" % n
    if len(base64.b64decode(key)) != 32:
        sys.exit("cle de longueur inattendue")
    keys.append({"kid": kid, "key": key, "created": datetime.date.today().isoformat()})
    doc["active"] = kid
elif mode == "retire":
    if kid_arg == doc["active"]:
        sys.exit("REFUS : la cle active ne se retire pas")
    if kid_arg not in [k["kid"] for k in keys]:
        sys.exit("REFUS : kid inconnu")
    doc["keys"] = [k for k in keys if k["kid"] != kid_arg]
with open(out, "w", encoding="utf-8", newline="\n") as f:
    json.dump(doc, f, separators=(",", ":"))
    f.write("\n")
print(doc["active"])
' "$1" "$2" "$3" "$4" "$KEYRING_FORMAT_VERSION"
}

# $1 = fichier temporaire pret ; installe atomiquement en 0400, proprietaire de l'API si possible
finalize() {
  chmod 400 "$1"
  if [ "$(id -u)" = 0 ]; then chown "$KEYRING_OWNER_UID:$KEYRING_OWNER_UID" "$1"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then sudo chown "$KEYRING_OWNER_UID:$KEYRING_OWNER_UID" "$1"
  else echo "ATTENTION : proprietaire inchange (pas root) : le fichier doit appartenir a l'uid $KEYRING_OWNER_UID pour que l'API le lise (chmod 400)." >&2; fi
  mv -f "$1" "$F"
}

report() { # kid, creation et empreinte de chaque cle, jamais la cle
  "$PY" -I -c '
import hashlib, json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
for k in d["keys"]:
    print("%s%s cree=%s empreinte=%s" % (k["kid"], " (active)" if k["kid"] == d["active"] else "", k["created"], hashlib.sha256(k["key"].encode()).hexdigest()[:12]))
' "$F"
}

newkey() { openssl rand -base64 "$KEYRING_KEY_BYTES" | tr -d '\n'; }

case "$cmd" in
  init)
    [ ! -e "$F" ] || { echo "REFUS : $F existe deja (jamais ecrase : sans cette cle, tous les secrets d'agregateurs sont perdus). Utiliser rotate." >&2; exit 1; }
    T="$(mktemp "$F.XXXXXX")"; trap 'rm -f "$T"' EXIT
    newkey | python_merge "" "$T" init "" >/dev/null
    finalize "$T"; trap - EXIT
    echo "trousseau cree : $F (0400)"; report
    echo "A FAIRE MAINTENANT : sequestre de la copie (docs/DEPLOIEMENT.md 10.4, Q-PAY-13) ; sans elle, une restauration perd tous les secrets d'agregateurs."
    ;;
  rotate)
    [ -s "$F" ] || { echo "REFUS : $F absent ou vide (utiliser init)" >&2; exit 1; }
    [ -w "$(dirname "$F")" ] || { echo "REFUS : repertoire de $F non inscriptible" >&2; exit 1; }
    T="$(mktemp "$F.XXXXXX")"; trap 'rm -f "$T"' EXIT
    kid="$(newkey | python_merge "$F" "$T" rotate "")"
    finalize "$T"; trap - EXIT
    echo "cle $kid ajoutee et ACTIVE ; les anciennes restent pour dechiffrer. Suite : redemarrer l'API, secrets:rewrap, puis retire (DEPLOIEMENT 10.3)."; report
    ;;
  retire)
    [ -s "$F" ] && [ -n "$KID_ARG" ] || { echo "usage : retire <fichier> <kid>" >&2; exit 2; }
    T="$(mktemp "$F.XXXXXX")"; trap 'rm -f "$T"' EXIT
    echo "" | python_merge "$F" "$T" retire "$KID_ARG" >/dev/null
    finalize "$T"; trap - EXIT
    echo "cle $KID_ARG retiree"; report
    ;;
  check)
    [ -s "$F" ] || { echo "ECHEC : $F absent ou vide" >&2; exit 1; }
    mode="$(stat -c %a "$F" 2>/dev/null || stat -f %Lp "$F")"
    case "$mode" in 400|600) ;; *) echo "ECHEC : droits $mode sur $F (400 attendu)" >&2; exit 1 ;; esac
    "$PY" -I -c '
import base64, json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
assert d.get("version") == 1 and d["keys"], "format"
assert d["active"] in [k["kid"] for k in d["keys"]], "cle active absente"
assert len({k["kid"] for k in d["keys"]}) == len(d["keys"]), "kid en double"
assert all(len(base64.b64decode(k["key"])) == 32 for k in d["keys"]), "longueur de cle"
' "$F" || { echo "ECHEC : trousseau invalide" >&2; exit 1; }
    echo "trousseau valide ($mode)"; report
    ;;
  *) echo "commande inconnue : $cmd" >&2; exit 2 ;;
esac
