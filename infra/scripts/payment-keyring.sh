#!/usr/bin/env bash
# Trousseau de la cle maitresse (KEK) des secrets d'agregateurs de paiement (ADR-017 D2, docs/DEPLOIEMENT.md 10).
#   payment-keyring.sh init    <fichier>            cree le trousseau (une cle active) ; refuse s'il existe deja
#   payment-keyring.sh rotate  <fichier>            ajoute une cle, la rend active, GARDE les anciennes (re-enveloppement avant retrait)
#   payment-keyring.sh install <nouveau> <fichier>  remplace le trousseau par celui que `secrets-rewrap --retire <kid> --out <nouveau>` a ecrit
#   payment-keyring.sh check   <fichier>            verifie forme et droits (400 ou 600), affiche l'empreinte de chaque cle
# RETRAIT d'une cle : fait par apps/api/scripts/secrets-rewrap.ts (--retire), qui verifie en base que la cle n'est plus utilisee
# (secrets + versions = 0) ; ce script ne duplique pas cette logique, il n'installe que le fichier produit.
# JAMAIS de cle sur la sortie : seuls les kid et des empreintes (SHA-256 tronque, inexploitable) sont affiches.
# FORMAT rf-keyring-v1 (source : apps/api/src/common/security/secret-box.ts, S-01) :
#   {"format":"rf-keyring-v1","active":"<kid>","keys":[{"kid":"<kid>","key":"<32 octets aleatoires, base64 standard, 44 caracteres>"}]}
#   kid : /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/ ; ici kek-AAAA-MM-JJ (suffixe -2, -3... si deja pris). 0400 exige (l'API tolere 0440/0600/0640, nous non), proprietaire uid 1000.
# Fichier cree en umask 077 puis chmod 400. Proprietaire : KEYRING_OWNER_UID (defaut 1000 = utilisateur `node` de l'image API) si root ou sudo.
set -euo pipefail
umask 077
PY="$(command -v python3 || command -v python || true)"
[ -n "$PY" ] || { echo "ERREUR : python3 requis" >&2; exit 1; }
cmd="${1:-}"; F="${2:-}"; F2="${3:-}"
if [ -z "$cmd" ] || [ -z "$F" ]; then sed -n '2,6p' "$0" >&2; exit 2; fi
KEYRING_OWNER_UID="${KEYRING_OWNER_UID:-1000}"
KEYRING_FORMAT="rf-keyring-v1"
KEYRING_KEY_BYTES=32

# La cle neuve est lue sur stdin (jamais en argument ni dans l'environnement : /proc la montrerait).
# $1 fichier existant ou "" ; $2 fichier de sortie. Affiche le kid actif.
python_add() {
  "$PY" -I -c '
import base64, datetime, json, re, sys
src, out, fmt = sys.argv[1:4]
key = sys.stdin.read().strip()
doc = json.load(open(src, encoding="utf-8")) if src else {"format": fmt, "active": None, "keys": []}
if len(key) != 44 or len(base64.b64decode(key, validate=True)) != 32:
    sys.exit("cle de longueur inattendue")
base = "kek-" + datetime.date.today().isoformat()
kids = {k["kid"] for k in doc["keys"]}
kid, n = base, 1
while kid in kids:
    n += 1
    kid = "%s-%d" % (base, n)
if not re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", kid):
    sys.exit("kid invalide")
doc["keys"].append({"kid": kid, "key": key})
doc["active"] = kid
with open(out, "w", encoding="utf-8", newline="\n") as f:
    json.dump({"format": doc["format"], "active": doc["active"], "keys": doc["keys"]}, f, indent=2)
    f.write("\n")
print(kid)
' "$1" "$2" "$KEYRING_FORMAT"
}

# $1 = fichier pret, $2 = destination, $3 = new (creation exclusive : ln atomique, echoue si la destination existe) ou replace (mv -f, sous verrou)
finalize() {
  chmod 400 "$1"
  if [ "$(id -u)" = 0 ]; then chown "$KEYRING_OWNER_UID:$KEYRING_OWNER_UID" "$1"
  elif command -v sudo >/dev/null 2>&1 && sudo -n true 2>/dev/null; then sudo chown "$KEYRING_OWNER_UID:$KEYRING_OWNER_UID" "$1"
  else echo "ATTENTION : proprietaire inchange (pas root) : le fichier doit appartenir a l'uid $KEYRING_OWNER_UID pour que l'API le lise (chmod 400)." >&2; fi
  if [ "${3:-replace}" = new ]; then
    ln "$1" "$2" || { rm -f "$1"; echo "REFUS : $2 existe deja (creation exclusive : jamais d'ecrasement)" >&2; exit 1; }
    rm -f "$1"
  else
    mv -f "$1" "$2"
  fi
}

# Verrou exclusif sur <fichier>.lock pour rotate et install (deux operateurs en meme temps ne se marchent pas dessus).
lock() {
  command -v flock >/dev/null 2>&1 || { echo "ERREUR : flock requis (util-linux)" >&2; exit 1; }
  exec 9>"$1.lock"; flock -n 9 || { echo "REFUS : une autre operation sur le trousseau est en cours ($1.lock)" >&2; exit 1; }
}

report() { # kid, empreinte de chaque cle, jamais la cle
  "$PY" -I -c '
import hashlib, json, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
for k in d["keys"]:
    print("%s%s empreinte=%s" % (k["kid"], " (active)" if k["kid"] == d["active"] else "", hashlib.sha256(k["key"].encode()).hexdigest()[:12]))
' "$1"
}

validate() { # forme verifiee comme le fait secret-box.ts (parseKeyringText, Keyring.fromJson)
  "$PY" -I -c '
import base64, json, re, sys
d = json.load(open(sys.argv[1], encoding="utf-8"))
assert d.get("format") == "rf-keyring-v1", "format"
assert isinstance(d.get("keys"), list) and d["keys"], "au moins une cle"
kids = [k["kid"] for k in d["keys"]]
assert all(re.fullmatch(r"[A-Za-z0-9][A-Za-z0-9_-]{0,63}", k) for k in kids), "kid invalide"
assert len(set(kids)) == len(kids), "kid en double"
keys = [k["key"] for k in d["keys"]]
assert all(re.fullmatch(r"[A-Za-z0-9+/]{43}=", k) and len(base64.b64decode(k, validate=True)) == 32 for k in keys), "cle : 32 octets en base64"
assert len(set(keys)) == len(keys), "meme cle sous deux kid"
assert d.get("active") in kids, "cle active absente du trousseau"
' "$1" || { echo "ECHEC : trousseau invalide" >&2; exit 1; }
}

newkey() { openssl rand -base64 "$KEYRING_KEY_BYTES" | tr -d '\n'; }

case "$cmd" in
  init)
    [ ! -e "$F" ] || { echo "REFUS : $F existe deja (jamais ecrase : sans cette cle, tous les secrets d'agregateurs sont perdus). Utiliser rotate." >&2; exit 1; }
    T="$(mktemp "$F.XXXXXX")"; trap 'rm -f "$T"' EXIT
    newkey | python_add "" "$T" >/dev/null
    finalize "$T" "$F" new; trap - EXIT
    echo "trousseau cree : $F (0400)"; report "$F"
    echo "A FAIRE MAINTENANT : sequestre de la copie (docs/DEPLOIEMENT.md 10.5, Q-PAY-13) ; sans elle, une restauration perd tous les secrets d'agregateurs."
    ;;
  rotate)
    [ -s "$F" ] || { echo "REFUS : $F absent ou vide (utiliser init)" >&2; exit 1; }
    lock "$F"; validate "$F"
    T="$(mktemp "$F.XXXXXX")"; trap 'rm -f "$T"' EXIT
    kid="$(newkey | python_add "$F" "$T")"
    finalize "$T" "$F"; trap - EXIT
    echo "cle $kid ajoutee et ACTIVE ; les anciennes restent pour dechiffrer. Suite : redemarrer l'API, secrets-rewrap --apply, puis --retire (DEPLOIEMENT 10.3)."; report "$F"
    ;;
  install)
    [ -s "$F" ] && [ -s "$F2" ] || { echo "usage : install <nouveau trousseau> <fichier en service>" >&2; exit 2; }
    lock "$F2"; validate "$F"
    T="$(mktemp "$F2.XXXXXX")"; trap 'rm -f "$T"' EXIT
    cp "$F" "$T"
    finalize "$T" "$F2" replace; trap - EXIT
    rm -f "$F"   # le .new.json produit par secrets-rewrap --retire contenait des cles en clair : supprime des l'installation
    echo "trousseau installe : $F2 (0400) ; fichier source supprime. Redemarrer l'API."; report "$F2"
    ;;
  check)
    [ -s "$F" ] || { echo "ECHEC : $F absent ou vide" >&2; exit 1; }
    st="$(stat -c '%a %u' "$F" 2>/dev/null || stat -f '%Lp %u' "$F" 2>/dev/null || true)"
    [ -n "$st" ] || { echo "ECHEC : droits illisibles (stat a echoue) sur $F" >&2; exit 1; }
    mode="${st% *}"
    [ "$mode" = 400 ] || { echo "ECHEC : droits $mode sur $F (400 attendu)" >&2; exit 1; }
    [ "${st#* }" = "$KEYRING_OWNER_UID" ] || { echo "ECHEC : proprietaire uid ${st#* } sur $F (uid $KEYRING_OWNER_UID attendu : celui de l'utilisateur node de l'API)" >&2; exit 1; }
    validate "$F"
    echo "trousseau valide ($mode)"; report "$F"
    ;;
  *) echo "commande inconnue : $cmd" >&2; exit 2 ;;
esac
