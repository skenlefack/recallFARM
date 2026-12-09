#!/usr/bin/env bash
# Refuse un .env de production dangereux (revue securite M8) ; ne montre JAMAIS la valeur d'un secret.
#   check-env.sh <fichier .env> [--fix-missing]
# Refuse : OTP_DEV_ECHO=true ; SEED_ON_START=true sans ALLOW_DEMO_SEED=1 ; secret vide, d'exemple (CHANGE_ME, change-me...) ou trop
# court (JWT_*, PAYMENT_WEBHOOK_SECRET, INBOUND_SECRET : 32 caracteres ; METRICS_TOKEN : 16 ; mots de passe : 16) ; secrets identiques.
# Refuse aussi TRIAL_ENFORCEMENT=on en production sans TRIAL_ENFORCEMENT_ACCORD_PO (accord ecrit du PO, DEPLOIEMENT 6.11), et une
# SIGNUP_CUTOVER_AT illisible ou repetee (ISO UTC avec Z, date reelle ; DEPLOIEMENT 6.13).
# --fix-missing : ajoute (openssl rand -hex 24) les secrets ABSENTS du fichier (serveur deja installe) mais ne touche jamais une valeur existante.
set -uo pipefail
ENV="${1:?fichier .env}"; FIX="${2:-}"
[ -f "$ENV" ] || { echo "ERREUR : $ENV introuvable" >&2; exit 1; }
val() { sed -n "s/^$1=//p" "$ENV" | tail -1 | sed 's/^["'"'"']//; s/["'"'"']$//'; }
bad=0
err() { echo "REFUSE : $*" >&2; bad=1; }
EXAMPLE='change[-_]?me|dev-only|example|exemple|placeholder'
declare -A MIN=( [JWT_ACCESS_SECRET]=32 [JWT_REFRESH_SECRET]=32 [PAYMENT_WEBHOOK_SECRET]=32 [METRICS_TOKEN]=16 [POSTGRES_PASSWORD]=16 [REDIS_PASSWORD]=16 [RF_OWNER_PASSWORD]=16 [RF_APP_PASSWORD]=16 )
OPTIONAL_MIN=( INBOUND_SECRET:32 RF_MONITOR_PASSWORD:16 )
if [ "$FIX" = --fix-missing ]; then
  for k in "${!MIN[@]}"; do grep -q "^$k=" "$ENV" || { echo "$k=$(openssl rand -hex 24)" >> "$ENV"; echo "secret ajoute : $k"; }; done
fi
seen=""
check_secret() { # nom min obligatoire
  local v; v=$(val "$1")
  if [ -z "$v" ]; then [ "$3" = 1 ] && err "$1 vide ou absent"; return; fi
  [ "${#v}" -ge "$2" ] || err "$1 : $2 caracteres au moins (recu ${#v})"
  if printf '%s' "$v" | grep -Eqi "$EXAMPLE"; then err "$1 : valeur d'exemple (CHANGE_ME...) : generer avec openssl rand -hex 24"; fi
  case "$seen" in *"|$v|"*) err "$1 est identique a un autre secret (un secret par usage)" ;; esac
  seen="$seen|$v|"
}
for k in "${!MIN[@]}"; do check_secret "$k" "${MIN[$k]}" 1; done
for o in "${OPTIONAL_MIN[@]}"; do check_secret "${o%%:*}" "${o##*:}" 0; done
low() { printf '%s' "$(val "$1")" | tr 'A-Z' 'a-z'; }
[ "$(low OTP_DEV_ECHO)" != true ] || err "OTP_DEV_ECHO=true : le code OTP serait renvoye par l'API (n'importe qui se connecte avec un numero connu)"
if [ "$(low SEED_ON_START)" = true ] && [ "$(val ALLOW_DEMO_SEED)" != 1 ]; then
  err "SEED_ON_START=true sans ALLOW_DEMO_SEED=1 : le seed cree des comptes de demonstration connus (recette fictive seulement)"
fi
if [ "$(low SEED_ON_START)" = true ] && [ "$(val ALLOW_DEMO_SEED)" = 1 ] && ! printf '%s' "$(val DEMO_ADMIN_PHONE)" | grep -Eq '^\+[1-9][0-9]{7,14}$'; then
  err "ALLOW_DEMO_SEED=1 exige DEMO_ADMIN_PHONE (numero E.164 qui vous appartient) : aucun numero reel n'est code en dur"
fi
# SEC-01 C01 (BE-07) : TRUST_PROXY_HOPS=0 fait lire l'adresse du gateway (172.x) comme celle du client : un seul prefixe /24 pour tout le monde,
# les limites par IP et prefixe de /auth/otp/request bloqueraient tous les utilisateurs. Derriere nginx : 1 (defaut).
[ "$(val TRUST_PROXY_HOPS)" != 0 ] || err "TRUST_PROXY_HOPS=0 : toutes les requetes auraient l'adresse du gateway et partageraient les limites par IP (connexion bloquee pour tous) ; derriere nginx, 1 (ou retirer la variable)"
[ "$(val NODE_ENV)" != production ] || [ -n "$(val TZ)" ] || err "TZ absent (obligatoire en production)"
[ "$(val NODE_ENV)" != production ] || printf '%s' "$(val PUBLIC_VERIFY_URL)" | grep -Eq '^https://[^/ ]+' || err "PUBLIC_VERIFY_URL absent ou pas en https (obligatoire en production : le QR des certificats est fige)"
[ "$(val NODE_ENV)" != production ] || ! printf '%s' "$(val PUBLIC_VERIFY_URL)" | grep -Eiq '^https://([^/]*\.)?example\.' || err "PUBLIC_VERIFY_URL est une valeur d'exemple (example.*) : mettre le vrai domaine"
[ "$(val RF_MIGRATION_IN_PROGRESS)" != 1 ] || err "RF_MIGRATION_IN_PROGRESS=1 dans le .env : migration Debian 12 en cours (DEPLOIEMENT 6.5), aucun deploiement normal. Le retirer en A.11 / B.6"
[ "$(val RF_COLLATION_MIGRATION)" != 1 ] || err "RF_COLLATION_MIGRATION=1 reste dans le .env : il desactive le verrou de collation de l'image (rf-entrypoint). Le retirer apres rf-mark-glibc (DEPLOIEMENT 6.5)"
# Volume postgres de la migration Debian 12 (DEPLOIEMENT 6.5, chemin A) : sans PGDATA_VOLUME dans .env, compose rouvrirait l'ANCIEN volume (donnees d'avant la bascule).
if command -v docker >/dev/null 2>&1 && docker volume inspect recallfarm_pgdata_deb12 >/dev/null 2>&1 && [ -z "$(val PGDATA_VOLUME)" ]; then
  err "le volume recallfarm_pgdata_deb12 existe (chemin A) mais PGDATA_VOLUME est absent du .env : compose rouvrirait l'ancien volume (donnees perimees). Ajouter PGDATA_VOLUME=recallfarm_pgdata_deb12 (et PITR_STANZA=recallfarm-deb12)"
fi
# Codes de connexion par e-mail (decision PO 2026-12-06) : memes regles que l'API au demarrage (config.ts), vues avant le deploiement.
ep=$(val EMAIL_PROVIDER)
case "$ep" in ''|simulator|connector) ;; *) err "EMAIL_PROVIDER : simulator ou connector (recu une autre valeur)" ;; esac
ef=$(val EMAIL_FROM)
if [ -n "$ef" ]; then printf '%s' "$ef" | grep -Eq '^[A-Za-z0-9._%+-]{1,64}@[A-Za-z0-9-]+(\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,24}$' || err "EMAIL_FROM : adresse e-mail simple attendue (ex. no-reply@recallfarm.com), sans nom affiche"; fi
e1=$(val OTP_EMAIL_PER_1H); e24=$(val OTP_EMAIL_PER_24H)
if [ -n "$e1" ]; then printf '%s' "$e1" | grep -Eq '^[0-9]+$' && [ "$e1" -ge 1 ] && [ "$e1" -le 1000 ] || err "OTP_EMAIL_PER_1H : entier de 1 a 1000"; fi
if [ -n "$e24" ]; then printf '%s' "$e24" | grep -Eq '^[0-9]+$' && [ "$e24" -ge 1 ] && [ "$e24" -le 10000 ] || err "OTP_EMAIL_PER_24H : entier de 1 a 10000"; fi
if printf '%s' "${e1:-5}" | grep -Eq '^[0-9]+$' && printf '%s' "${e24:-6}" | grep -Eq '^[0-9]+$' && [ "${e1:-5}" -gt "${e24:-6}" ]; then err "OTP_EMAIL_PER_1H ne peut pas depasser OTP_EMAIL_PER_24H (defaut 6)"; fi
# En production sans connecteur, aucun e-mail ne part : les codes demandes par e-mail sont des leurres (avertissement, pas un refus).
if [ "$(val NODE_ENV)" = production ] && [ "$ep" != connector ]; then
  echo "ATTENTION : EMAIL_PROVIDER n'est pas connector en production : aucun code de connexion ne part par e-mail (leurres). Voir DEPLOIEMENT 8.1" >&2
fi
# Connexion par mot de passe (D-13, ADR-020) : memes regles que l'API au demarrage (config.ts), vues avant le deploiement.
# PUBLIC_APP_URL : adresse des pages de lien (/compte/nouveau-mot-de-passe#t=...) ; absente, l'API retomberait sur http://localhost:8080 dans les e-mails.
if [ "$(val NODE_ENV)" = production ]; then
  printf '%s' "$(val PUBLIC_APP_URL)" | grep -Eq '^https://[^/ ]+' || err "PUBLIC_APP_URL absent ou pas en https (obligatoire en production : les liens de mot de passe y renvoient et le jeton ne doit jamais passer en clair)"
  ! printf '%s' "$(val PUBLIC_APP_URL)" | grep -Eiq '^https://([^/]*\.)?(example|exemple)\.' || err "PUBLIC_APP_URL est une valeur d'exemple (example.*) : mettre le vrai domaine du site"
fi
[ "$(low AUTH_DEV_ECHO_LINKS)" != true ] || err "AUTH_DEV_ECHO_LINKS=true : le lien de reinitialisation serait renvoye par l'API (n'importe qui prendrait le compte d'un identifiant connu)"
case "$(low OTP_EMAIL_ENABLED)" in ''|true|false|1|0|yes|no|on|off) ;; *) err "OTP_EMAIL_ENABLED : true ou false (canal e-mail des codes ; false des que les administrateurs ont un mot de passe, DEPLOIEMENT 8.2)" ;; esac
bounded_int() { # nom min max
  local v; v=$(val "$1"); [ -z "$v" ] && return
  printf '%s' "$v" | grep -Eq '^[0-9]+$' && [ "$v" -ge "$2" ] && [ "$v" -le "$3" ] || err "$1 : entier de $2 a $3"
}
bounded_int AUTH_SCRYPT_LN 14 17
bounded_int AUTH_SCRYPT_P 1 16
bounded_int AUTH_HASH_CONCURRENCY 1 16
bounded_int AUTH_HASH_QUEUE 0 1000
# Le jeton du fournisseur d'e-mail est un secret de connecteur : dans infra/providers/connectors.env, jamais dans .env (non transmis a l'API).
[ -z "$(val POSTMARK_SERVER_TOKEN)" ] || err "POSTMARK_SERVER_TOKEN dans .env : le mettre dans infra/providers/connectors.env (seul fichier de secrets des connecteurs lu par l'API)"
# Agregateurs de paiement (ADR-017 D2, D3) : aucune valeur secrete dans .env, mais des garde-fous sur ce qui elargit la surface.
g=$(val PAYMENT_SECRET_GRACE_H)
if [ -n "$g" ]; then printf '%s' "$g" | grep -Eq '^[0-9]+$' && [ "$g" -le 72 ] || err "PAYMENT_SECRET_GRACE_H : entier de 0 a 72 (heures), plafond de l'ADR-017 (recu une valeur hors plage ou non numerique)"; fi
h=$(val PAYMENT_ALLOWED_HOSTS)
if [ -n "$h" ]; then
  printf '%s' "$h" | grep -Eq '^[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?(,[A-Za-z0-9]([A-Za-z0-9.-]*[A-Za-z0-9])?)*$' || err "PAYMENT_ALLOWED_HOSTS : noms d'hote exacts separes par des virgules, sans schema, chemin, port ni joker"
fi
a=$(val PAYMENT_ENV_ALLOWLIST)
if [ -n "$a" ]; then
  printf '%s' "$a" | grep -Eq '^[A-Z][A-Z0-9_]*\*?(,[A-Z][A-Z0-9_]*\*?)*$' || err "PAYMENT_ENV_ALLOWLIST : noms ou prefixes en majuscules (ex. NOKASH_*), jamais un joker seul"
  # chaque motif est confronte aux variables sensibles connues : `JWT_*`, mais aussi `J*` ou `JWT_ACCESS_SECRET`, sont refuses
  for pat in $(printf '%s' "$a" | tr ',' ' '); do
    case "$pat" in *'*') [ "${#pat}" -ge 5 ] || err "PAYMENT_ENV_ALLOWLIST : le motif $pat est trop court (5 caracteres dont le * au moins, ex. NOKASH_*)" ;; esac
    for sens in JWT_ACCESS_SECRET JWT_REFRESH_SECRET PAYMENT_WEBHOOK_SECRET INBOUND_SECRET METRICS_TOKEN SMS_HTTP_TOKEN DATABASE_URL REDIS_URL POSTGRES_PASSWORD RF_OWNER_PASSWORD RF_APP_PASSWORD REDIS_PASSWORD MIGRATION_DATABASE_URL GRAFANA_ADMIN_PASSWORD SMTP_PASSWORD PITR_SECRETS_FILE; do
      # shellcheck disable=SC2254
      case "$sens" in $pat) err "PAYMENT_ENV_ALLOWLIST : le motif $pat couvre $sens (secret ou variable d'exploitation) : un descripteur pourrait l'exfiltrer" ;; esac
    done
  done
fi
e=$(val PAYMENT_EGRESS_IPS)
if [ -n "$e" ]; then
  printf '%s' "$e" | grep -Eq '^([0-9]{1,3}\.){3}[0-9]{1,3}(,([0-9]{1,3}\.){3}[0-9]{1,3})*$' || err "PAYMENT_EGRESS_IPS : adresses IPv4 separees par des virgules"
fi
k=$(val PAYMENT_KEYRING_HOST_FILE)
if [ -n "$k" ]; then
  # Le repertoire doit etre traversable par l'utilisateur du deploiement (ubuntu, sans sudo) : 0711 ; le FICHIER reste 0400 pour l'uid de l'API.
  kd=$(dirname "$k")
  if [ ! -x "$kd" ]; then err "PAYMENT_KEYRING_HOST_FILE : le repertoire $kd n'est pas traversable par cet utilisateur (chmod 711 : le fichier, lui, reste en 0400)"
  elif [ ! -s "$k" ]; then err "PAYMENT_KEYRING_HOST_FILE=$k est absent ou vide : les agregateurs de paiement seraient indisponibles (bash infra/scripts/payment-keyring.sh init, ou restaurer depuis le sequestre)"
  else
    ks=$(stat -c '%a %u' "$k" 2>/dev/null || stat -f '%Lp %u' "$k" 2>/dev/null || true)
    if [ -z "$ks" ]; then err "PAYMENT_KEYRING_HOST_FILE : droits illisibles (stat a echoue) : controle impossible, deploiement refuse"
    else
      [ "${ks% *}" = 400 ] || err "PAYMENT_KEYRING_HOST_FILE : droits ${ks% *} (400 attendu : la cle maitresse ne doit etre lisible que par son proprietaire)"
      [ "${ks#* }" = "${KEYRING_OWNER_UID:-1000}" ] || err "PAYMENT_KEYRING_HOST_FILE : proprietaire uid ${ks#* } (uid ${KEYRING_OWNER_UID:-1000} attendu, celui de l'utilisateur node de l'API : sinon l'API ne peut pas lire le fichier)"
    fi
    kreal=$(realpath "$k" 2>/dev/null || readlink -f "$k" 2>/dev/null || true)
    if [ -z "$kreal" ]; then err "PAYMENT_KEYRING_HOST_FILE : chemin reel introuvable (realpath a echoue)"
    else
      repo=$(cd "$(dirname "$0")/../../.." && pwd -P)
      case "$kreal" in "$repo"/*|"$(pwd -P)"/*) err "PAYMENT_KEYRING_HOST_FILE est dans le depot : la cle maitresse doit rester hors depot" ;; esac
    fi
  fi
fi
if [ -n "$h" ] && printf '%s' "$h" | tr ',' '
' | grep -Eq '^[0-9]+(\.[0-9]+){3}$|^[0-9]+$|^0[xX]'; then
  echo "ATTENTION : PAYMENT_ALLOWED_HOSTS contient un litteral IP : une garde sur nom d'hote n'a pas de sens pour une adresse (utiliser le nom DNS de l'agregateur)" >&2
fi
[ "$(val NODE_ENV)" != production ] || [ -z "$(val PAYMENT_ALLOWED_HOSTS)" ] || [ -n "$k" ] || echo "NOTE : PAYMENT_ALLOWED_HOSTS defini sans PAYMENT_KEYRING_HOST_FILE : les agregateurs en base resteront indisponibles (PAY-SUSPENDED)" >&2
# Poivre des empreintes d'essai (ADR-018) : memes regles que l'API au demarrage (apps/api/src/billing/trial-fingerprints.ts, trialPepperConfigProblem).
# Obligatoire sauf NODE_ENV development ou test (voir plus bas). La valeur n'est JAMAIS affichee.
TRIAL_EXAMPLE='change[-_]?me|dev-only|example|exemple|placeholder|secret123|password|votre|your[-_]'
trial_b64_problem() { # valeur -> raison sur stdout, vide si utilisable (jamais la valeur)
  local v="$1" n
  if ! printf '%s' "$v" | grep -Eq '^[A-Za-z0-9+/]+={0,2}$' || [ $(( ${#v} % 4 )) -ne 0 ]; then echo "pas du base64 strict (alphabet standard, rembourrage =, sans espace)"; return; fi
  if [ "$(printf '%s' "$v" | base64 -d 2>/dev/null | base64 | tr -d '\n')" != "$v" ]; then echo "base64 non canonique"; return; fi
  n=$(printf '%s' "$v" | base64 -d 2>/dev/null | wc -c | tr -d ' ')
  if [ "$n" -lt 32 ]; then echo "$n octets, 32 au moins"; return; fi
  if printf '%s' "$v" | grep -Eqi "$TRIAL_EXAMPLE" || printf '%s' "$v" | base64 -d 2>/dev/null | grep -aEqi "$TRIAL_EXAMPLE"; then echo "valeur d'exemple"; return; fi
}
# Lecture comme docker compose : toute definition `[espaces][export ]NOM[espaces]=` (la derniere gagne), CR final, espaces et guillemets autour retires.
TRIAL_CR=$(printf '\015')
env_re() { printf '^[[:space:]]*(export[[:space:]]+)?%s[[:space:]]*=' "$1"; }
env_count() { LC_ALL=C grep -acE "$(env_re "$1")" "$ENV" || true; }
env_get() { { LC_ALL=C grep -aE "$(env_re "$1")" "$ENV" || true; } | tail -1 | LC_ALL=C sed -E "s/$(env_re "$1")//" | tr -d "$TRIAL_CR" | LC_ALL=C sed -E 's/^[[:space:]]+//; s/[[:space:]]+$//; s/^"(.*)"$/\1/; s/^'"'"'(.*)'"'"'$/\1/'; }
LC_ALL=C tr -d '\000' < "$ENV" | cmp -s - "$ENV" || err "$ENV contient un octet NUL (fichier UTF-16 ou abime ?) : docker compose le lirait mal"
# Fail-closed comme apps/api/src/common/env.ts : seul NODE_ENV (espaces retires, minuscules) = development ou test dispense du poivre ;
# absent, vide, `prod`, `staging`, `Production`... = production.
trial_env=$(env_get NODE_ENV | tr 'A-Z' 'a-z')
if [ "$trial_env" != development ] && [ "$trial_env" != test ]; then
  for k in TRIAL_HASH_PEPPER TRIAL_HASH_KEY_ID TRIAL_HASH_PEPPERS_PREVIOUS; do
    c=$(env_count "$k"); [ "$c" -le 1 ] || err "$k est defini $c fois (docker compose prendrait la derniere) : n'en garder qu'une definition"
  done
  tp=$(env_get TRIAL_HASH_PEPPER); tid=$(env_get TRIAL_HASH_KEY_ID); tid="${tid:-k1}"
  hint="generer avec : bash infra/deploy/infomaniak/ensure-trial-pepper.sh .env (etape manuelle, DEPLOIEMENT 6.8)"
  if [ -z "$tp" ]; then err "TRIAL_HASH_PEPPER absent : l'API refuserait de demarrer ; $hint"
  else why=$(trial_b64_problem "$tp"); [ -z "$why" ] || err "TRIAL_HASH_PEPPER invalide : $why ; $hint"; fi
  printf '%s' "$tid" | grep -Eq '^[A-Za-z0-9._-]{1,32}$' || err "TRIAL_HASH_KEY_ID invalide (1 a 32 caracteres : lettres, chiffres, . _ -)"
  prev=$(env_get TRIAL_HASH_PEPPERS_PREVIOUS); accepted=""
  if [ -n "$prev" ]; then
    IFS=',' read -r -a parts <<< "$prev"
    for part in "${parts[@]}"; do
      part=$(printf '%s' "$part" | sed 's/^[[:space:]]*//; s/[[:space:]]*$//'); [ -n "$part" ] || continue
      pid="${part%%:*}"; rest="${part#*:}"; [ "$rest" != "$part" ] || rest=""
      pval="${rest%%:*}"; extra=""; [ "$pval" = "$rest" ] || extra=1
      lbl="$pid"; printf '%s' "$pid" | grep -Eq '^[A-Za-z0-9._-]{1,32}$' || lbl='?'
      why=""
      if [ "$lbl" = '?' ]; then why="identifiant invalide"
      elif [ -z "$pval" ] || [ -n "$extra" ]; then why="forme id:base64 attendue"
      elif [ "$pid" = "$tid" ] || case ",$accepted," in *",$pid,"*) true ;; *) false ;; esac; then why="identifiant deja pris"
      else why=$(trial_b64_problem "$pval"); fi
      if [ -n "$why" ]; then err "TRIAL_HASH_PEPPERS_PREVIOUS invalide : cle $lbl ($why)"; else accepted="$accepted,$pid"; fi
    done
  fi
fi
# Garde-fou de la vague 3 (DEPLOIEMENT 6.11) : l'API n'empeche plus TRIAL_ENFORCEMENT=on (READ_ONLY_COVERAGE entierement branchee). En production, `on`
# exige TRIAL_ENFORCEMENT_ACCORD_PO = reference de l'accord ECRIT du PO, a poser seulement quand les corrections de la revue globale de la vague 3
# (sync MAJ-1/MAJ-2, avis MAJ-3, M-1 /reminders/confirm), OPS-03 et MS-05 sont en production. Valeur lue comme l'API (config.ts) : espaces retires, casse ignoree.
te=$(env_get TRIAL_ENFORCEMENT | tr 'A-Z' 'a-z')
case "$te" in
  ''|off) ;;
  on)
    if [ "$trial_env" != development ] && [ "$trial_env" != test ]; then
      ta=$(env_get TRIAL_ENFORCEMENT_ACCORD_PO)
      if [ -z "$ta" ]; then
        err "TRIAL_ENFORCEMENT=on sans TRIAL_ENFORCEMENT_ACCORD_PO : la fin d'essai bloquerait les ecritures des eleveurs ; il faut l'accord ecrit du PO et les corrections de la revue globale de la vague 3 deployees (DEPLOIEMENT 6.11). Remettre off ou retirer la variable"
      elif ! printf '%s' "$ta" | grep -Eq '^[A-Za-z0-9._/-]{6,64}$' || ! printf '%s' "$ta" | grep -q '[0-9]'; then
        err "TRIAL_ENFORCEMENT_ACCORD_PO : reference de l'accord ecrit du PO attendue (6 a 64 caracteres A-Z a-z 0-9 . _ / -, avec sa date, ex. PO-2027-01-15)"
      else
        echo "NOTE : TRIAL_ENFORCEMENT=on (accord du PO : $ta) : fin d'essai en lecture seule et avis de compte envoyes (DEPLOIEMENT 6.11)" >&2
      fi
    fi ;;
  *) err "TRIAL_ENFORCEMENT invalide (off ou on) : l'API refuserait de demarrer" ;;
esac
# OPS-06 (DEPLOIEMENT 6.13) : ouverture de l'inscription publique. L'API (config.ts parseCutoverAt) traite une valeur illisible comme ABSENTE sans rien
# dire : register reste ferme et aucun compte n'est d'avant P1.4. Meme format strict : AAAA-MM-JJTHH:MM:SS[.f a .fff]Z ; en plus, une vraie date
# du calendrier (le JS de l'API lirait 2026-02-30 comme le 2 mars). Controle dans tous les environnements : une faute de frappe n'est jamais voulue.
c=$(env_count SIGNUP_CUTOVER_AT); [ "$c" -le 1 ] || err "SIGNUP_CUTOVER_AT est defini $c fois (docker compose prendrait la derniere) : n'en garder qu'une definition"
sc=$(env_get SIGNUP_CUTOVER_AT)
if [ -n "$sc" ]; then
  if ! printf '%s' "$sc" | LC_ALL=C grep -Eq '^[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}(\.[0-9]{1,3})?Z$'; then
    err "SIGNUP_CUTOVER_AT illisible : instant UTC attendu au format AAAA-MM-JJTHH:MM:SSZ (ex. 2026-12-15T08:00:00Z, Z majuscule, sans decalage) ; l'API la traiterait comme absente (DEPLOIEMENT 6.13)"
  else
    y=$((10#${sc:0:4})); mo=$((10#${sc:5:2})); d=$((10#${sc:8:2})); h=$((10#${sc:11:2})); mi=$((10#${sc:14:2})); s=$((10#${sc:17:2}))
    dim=31
    case "$mo" in 4|6|9|11) dim=30 ;; 2) if (( (y % 4 == 0 && y % 100 != 0) || y % 400 == 0 )); then dim=29; else dim=28; fi ;; esac
    if (( mo < 1 || mo > 12 || d < 1 || d > dim || h > 23 || mi > 59 || s > 59 )); then
      err "SIGNUP_CUTOVER_AT : date ou heure impossible ($sc) : verifier le jour du mois et l'heure (00 a 23) (DEPLOIEMENT 6.13)"
    elif [[ "${sc:0:19}" < "$(date -u +%Y-%m-%dT%H:%M:%S)" ]] || [ "${sc:0:19}" = "$(date -u +%Y-%m-%dT%H:%M:%S)" ]; then
      echo "NOTE : SIGNUP_CUTOVER_AT=$sc (passee) : inscription publique OUVERTE si les textes legaux sont valides ; comptes crees avant = d'avant P1.4 (DEPLOIEMENT 6.13)" >&2
    else
      echo "NOTE : SIGNUP_CUTOVER_AT=$sc (a venir) : inscription publique fermee jusqu'a cet instant, puis ouverte sans redemarrage (DEPLOIEMENT 6.13)" >&2
    fi
  fi
fi
if [ "$bad" = 1 ]; then echo "Deploiement refuse : corriger $ENV (aucune valeur n'est affichee)." >&2; exit 1; fi
echo ".env verifie : secrets valides, pas d'echo OTP, pas de seed de demonstration"
