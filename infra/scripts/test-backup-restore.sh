#!/bin/sh
# Test automatique de la chaine sauvegarde -> restauration. A lancer sur un PostgreSQL JETABLE :
#   make test-backup   (ephemeral-pg.sh selftest)   ou   workflow restore-drill.yml (service postgis du job).
# Variables : PGHOST PGPORT PGUSER PGPASSWORD (role pouvant creer des bases) et RESTORE_TARGET_EPHEMERAL=1.
# Chaque cas d'echec verifie la CAUSE attendue (message), pas seulement un code de retour non nul.
set -eu
SRC="rf_bk_src_$$"; WORK=$(mktemp -d); D=$(dirname "$0")
export BACKUP_DIR="$WORK/b" RESTORE_TARGET_EPHEMERAL=1
printf 'phrase-de-test-%s\n' "$$" > "$WORK/pass"; chmod 600 "$WORK/pass"
trap 'psql -X -At -d postgres -c "DROP DATABASE IF EXISTS \"$SRC\" WITH (FORCE)" >/dev/null 2>&1; rm -rf "$WORK" /tmp/rce_rf_test' EXIT
n=0; ko() { echo "[test] ECHEC : $*" >&2; exit 1; }; ok() { n=$((n+1)); echo "[test] ok $n : $*"; }
# attend l'echec d'une commande ET un motif dans sa sortie
refuse() { motif="$1"; shift; if out=$("$@" 2>&1); then echo "$out" >&2; ko "la commande aurait du echouer ($motif)"; fi
  echo "$out" | grep -q -- "$motif" || { echo "$out" >&2; ko "echec pour une autre cause que '$motif'"; }; }
backup() { PGDATABASE="$SRC" BACKUP_PASSPHRASE_FILE="$WORK/pass" sh "$D/backup.sh" "$@"; }
repack() { # repack ARCHIVE REPERTOIRE : refait l'archive (et son empreinte) depuis REPERTOIRE
  tar -cf "$1" -C "$2" db.dump manifest "${3:-}" 2>/dev/null || tar -cf "$1" -C "$2" db.dump manifest
  ( cd "$(dirname "$1")" && sha256sum "$(basename "$1")" > "$(basename "$1").sha256" ); }

psql -X -At -d postgres -c "CREATE DATABASE \"$SRC\"" >/dev/null
psql -X -q -d "$SRC" -v ON_ERROR_STOP=1 >/dev/null <<'SQL'
CREATE EXTENSION IF NOT EXISTS postgis;
CREATE TABLE typeorm_migrations (id serial PRIMARY KEY, timestamp bigint NOT NULL, name varchar NOT NULL);
INSERT INTO typeorm_migrations (timestamp, name) VALUES (1,'InitSchema1'),(2,'Second2'),(3,'Third3');
CREATE TABLE users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), phone text NOT NULL);
INSERT INTO users (phone) SELECT '+2376900' || lpad(g::text,5,'0') FROM generate_series(1,250) g;
CREATE TABLE farms (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text, location geography(Point,4326));
INSERT INTO farms (name, location) SELECT 'Ferme ' || g, ST_SetSRID(ST_MakePoint(9.7 + g/100.0, 4.05), 4326) FROM generate_series(1,40) g;
SQL

# 1. nominal chiffre : aucun clair dans BACKUP_DIR, metriques ecrites, restauration prouvee
# Un GRANT vers un role ABSENT de la base jetable (comme rf_app en production, dont la cible de verification n'a pas les roles) :
# sans --no-privileges, pg_restore --exit-on-error echouerait (revue m6).
GR="rf_absent_role_$$"
psql -X -At -d postgres -c "CREATE ROLE \"$GR\"" >/dev/null
psql -X -At -d "$SRC" -c "GRANT SELECT ON users TO \"$GR\"" >/dev/null
backup
psql -X -At -d "$SRC" -c "REVOKE ALL ON users FROM \"$GR\"" >/dev/null; psql -X -At -d postgres -c "DROP ROLE \"$GR\"" >/dev/null
F=$(ls "$BACKUP_DIR"/*.bundle.enc)
[ "$(ls "$BACKUP_DIR" | grep -c -E '\.dump$|\.manifest$|\.part$|\.tar$')" = 0 ] || ko "fichier en clair ou partiel dans BACKUP_DIR"
[ "$(stat -c %a "$F")" = 600 ] || ko "archive pas en 0600 : $(stat -c %a "$F")"
grep -q '^rf_backup_last_attempt_success 1' "$BACKUP_DIR/.metrics/recallfarm_backup.prom" || ko "metrique de succes absente"
MIN_MIGRATIONS=3 BACKUP_PASSPHRASE_FILE="$WORK/pass" sh "$D/restore-verify.sh" "$F" || ko "la restauration nominale doit reussir"
ok "nominal : archive chiffree 0600, pas de clair, metriques, restauration verifiee (3 tables, extension postgis) malgre un GRANT vers un role absent de la cible (--no-privileges)"

# 2. archive corrompue
cp "$F" "$F.bak"; printf 'X' | dd of="$F" bs=1 seek=100 conv=notrunc 2>/dev/null
refuse "empreinte SHA-256 differente" sh "$D/restore-verify.sh" "$F"
mv "$F.bak" "$F"; ok "archive corrompue refusee (empreinte)"

# 2b. .sha256 qui nomme une autre archive saine (N9) : refuse
cp "$F" "$WORK/autre.bundle.enc"; ( cd "$WORK" && sha256sum autre.bundle.enc > autre.bundle.enc.sha256 )
cp "$F.sha256" "$F.sha256.bak"; sed "s/^[0-9a-f]*/$(cut -d' ' -f1 "$WORK/autre.bundle.enc.sha256")/" "$F.sha256" > "$F.sha256.x"
printf 'X' | dd of="$F" bs=1 seek=50 conv=notrunc 2>/dev/null; cp "$F.sha256.x" "$F.sha256"
refuse "empreinte SHA-256 differente" env BACKUP_PASSPHRASE_FILE="$WORK/pass" sh "$D/restore-verify.sh" "$F"
mv "$F.sha256.bak" "$F.sha256"; cp "$WORK/autre.bundle.enc" "$F"; ok "empreinte d'une autre archive saine refusee"

# 3. mauvaise phrase de passe
printf 'mauvaise\n' > "$WORK/bad"
refuse "authentification (HMAC) invalide" env BACKUP_PASSPHRASE_FILE="$WORK/bad" sh "$D/restore-verify.sh" "$F"
ok "mauvaise phrase de passe"

# 3b. alteration CIBLEE du chiffre avec .sha256 recalcule par l'attaquant : seul le HMAC (authentifie) l'arrete
cp "$F" "$F.orig"; printf 'Y' | dd of="$F" bs=1 seek=200 conv=notrunc 2>/dev/null
( cd "$(dirname "$F")" && sha256sum "$(basename "$F")" > "$(basename "$F").sha256" )
refuse "authentification (HMAC) invalide" env BACKUP_PASSPHRASE_FILE="$WORK/pass" sh "$D/restore-verify.sh" "$F"
mv "$F.orig" "$F"; ( cd "$(dirname "$F")" && sha256sum "$(basename "$F")" > "$(basename "$F").sha256" )
# 3c. HMAC absent : refuse
mv "$F.hmac" "$F.hmac.bak"; refuse "authentification (HMAC) absente" env BACKUP_PASSPHRASE_FILE="$WORK/pass" sh "$D/restore-verify.sh" "$F"; mv "$F.hmac.bak" "$F.hmac"
ok "chiffrement authentifie : alteration avec .sha256 recalcule et HMAC absent refuses avant dechiffrement"

# 4. migrations attendues plus nombreuses
refuse "migrations restaurees (3) inferieures a l'attendu (4)" env MIN_MIGRATIONS=4 BACKUP_PASSPHRASE_FILE="$WORK/pass" sh "$D/restore-verify.sh" "$F"
ok "migrations manquantes"

# 5. refus hors base jetable
refuse "doit tourner sur un PostgreSQL jetable" env RESTORE_TARGET_EPHEMERAL=0 BACKUP_PASSPHRASE_FILE="$WORK/pass" sh "$D/restore-verify.sh" "$F"
ok "refus de verifier sur une base non declaree jetable"

# 6. chiffrement obligatoire (B2, M1) : phrase absente / vide / repertoire / production
rm -rf "$WORK/b2"; mkdir -p "$WORK/dirpass"; : > "$WORK/empty"
for p in "$WORK/inexistant" "$WORK/empty" "$WORK/dirpass"; do
  refuse "Chiffrement obligatoire" env BACKUP_DIR="$WORK/b2" PGDATABASE="$SRC" BACKUP_PASSPHRASE_FILE="$p" sh "$D/backup.sh"
done
refuse "Chiffrement obligatoire" env BACKUP_DIR="$WORK/b2" PGDATABASE="$SRC" NODE_ENV=production BACKUP_ALLOW_PLAINTEXT=1 sh "$D/backup.sh"
[ -z "$(ls -A "$WORK/b2" 2>/dev/null | grep -v '^\.metrics$')" ] || ko "des fichiers ont ete ecrits malgre le refus : $(ls -A "$WORK/b2")"
ok "sans phrase valide (absente, vide, repertoire, production) : refus et RIEN d'ecrit dans BACKUP_DIR"

# 7. echec du chiffrement apres le dump : aucun clair ne reste (B2)
rm -rf "$WORK/b3"; printf 'x\n' > "$WORK/p"; mkdir -p "$WORK/fakebin"
printf '#!/bin/sh\necho "openssl simule en echec" >&2\nexit 1\n' > "$WORK/fakebin/openssl"; chmod +x "$WORK/fakebin/openssl"
refuse "chiffrement" env PATH="$WORK/fakebin:$PATH" BACKUP_DIR="$WORK/b3" PGDATABASE="$SRC" BACKUP_PASSPHRASE_FILE="$WORK/p" sh "$D/backup.sh"
[ -z "$(ls -A "$WORK/b3" | grep -v '^\.metrics$')" ] || ko "fichier laisse apres un echec de chiffrement : $(ls -A "$WORK/b3")"
grep -q '^rf_backup_last_attempt_success 0' "$WORK/b3/.metrics/recallfarm_backup.prom" || ko "echec non enregistre dans les metriques"
ok "echec de chiffrement : aucun fichier laisse, echec enregistre pour l'alerte"

# 8. mode clair explicite hors production + manifeste piege (B1)
rm -rf "$WORK/b4" "$WORK/forge"; mkdir "$WORK/forge"
OUT=$(BACKUP_DIR="$WORK/b4" PGDATABASE="$SRC" BACKUP_ALLOW_PLAINTEXT=1 sh "$D/backup.sh" 2>&1) || { echo "$OUT" >&2; ko "mode clair explicite en echec"; }
echo "$OUT" | grep -q "NON chiffree" || ko "avertissement de clair absent"
P=$(ls "$WORK/b4"/*.bundle); tar -xf "$P" -C "$WORK/forge"
cp "$WORK/forge/manifest" "$WORK/manifest.ok"
sed -i 's/^table|users|.*/table|users; COPY (SELECT 1) TO PROGRAM $$touch \/tmp\/rce_rf_test$$; SELECT 1 FROM users|250/' "$WORK/forge/manifest"
repack "$P" "$WORK/forge"; rm -f /tmp/rce_rf_test
refuse "manifeste invalide" sh "$D/restore-verify.sh" "$P"
[ ! -e /tmp/rce_rf_test ] || ko "INJECTION : la commande du manifeste a ete executee"
cp "$WORK/manifest.ok" "$WORK/forge/manifest"; echo x > "$WORK/forge/evil"
repack "$P" "$WORK/forge" evil
refuse "contenu d'archive inattendu" sh "$D/restore-verify.sh" "$P"
ok "manifeste piege (COPY TO PROGRAM) refuse sans execution ; archive avec fichier en trop refusee"

# 9. ecart de lignes (manifeste altere mais valide) et extension manquante (M4)
rm -f "$WORK/forge/evil"
sed 's/^table|users|.*/table|users|251/' "$WORK/manifest.ok" > "$WORK/forge/manifest"; repack "$P" "$WORK/forge"
refuse "differente(s) du manifeste" sh "$D/restore-verify.sh" "$P"
{ cat "$WORK/manifest.ok"; echo "ext|extension_inexistante"; } > "$WORK/forge/manifest"; repack "$P" "$WORK/forge"
refuse "extension extension_inexistante absente" sh "$D/restore-verify.sh" "$P"
ok "ecart de lignes et extension manquante detectes"

# 10. rotation : fichiers anciens du repertoire supprimes, sous-repertoires intacts ; retention invalide refusee
mkdir -p "$WORK/b4/archives"; touch -d '60 days ago' "$WORK/b4/recallfarm-vieux.bundle.enc" "$WORK/b4/archives/recallfarm-garde.bundle.enc"
BACKUP_DIR="$WORK/b4" PGDATABASE="$SRC" BACKUP_ALLOW_PLAINTEXT=1 BACKUP_RETENTION_DAYS=35 sh "$D/backup.sh" >/dev/null 2>&1
[ ! -e "$WORK/b4/recallfarm-vieux.bundle.enc" ] || ko "ancien fichier non supprime"
[ -e "$WORK/b4/archives/recallfarm-garde.bundle.enc" ] || ko "la rotation a supprime un sous-repertoire"
refuse "BACKUP_RETENTION_DAYS doit etre un entier" env BACKUP_DIR="$WORK/b4" PGDATABASE="$SRC" BACKUP_ALLOW_PLAINTEXT=1 BACKUP_RETENTION_DAYS=abc sh "$D/backup.sh"
ok "rotation limitee au repertoire ; retention invalide refusee avant tout dump"

# 11. post-restore-sync-seq.sh (RG-SYN-01) : la sequence avance de last_value + marge, jamais en arriere
psql -X -q -d "$SRC" -c "CREATE SEQUENCE sync_version_seq; SELECT setval('sync_version_seq', 500)" >/dev/null
OUT=$(PGDATABASE="$SRC" SYNC_SEQ_MARGIN=1000 sh "$D/post-restore-sync-seq.sh" 2>&1) || { echo "$OUT" >&2; ko "post-restore-sync-seq"; }
[ "$(psql -X -At -d "$SRC" -c "SELECT last_value FROM sync_version_seq")" = 1500 ] || ko "sequence attendue a 1500 : $OUT"
refuse "doivent etre des entiers" env PGDATABASE="$SRC" SYNC_SEQ_MARGIN="1;DROP" sh "$D/post-restore-sync-seq.sh"
refuse "doit etre >= 1" env PGDATABASE="$SRC" SYNC_SEQ_MARGIN=0 sh "$D/post-restore-sync-seq.sh"
[ "$(psql -X -At -d "$SRC" -c "SELECT last_value FROM sync_version_seq")" = 1500 ] || ko "marge nulle : la sequence a bouge"
ok "post-restore : sync_version_seq 500 -> 1500 (marge 1000), marge non numerique et marge 0 refusees"

LEFT=$(psql -X -At -d postgres -c "SELECT count(*) FROM pg_database WHERE datname LIKE 'rf_restore_check_%'")
[ "$LEFT" = 0 ] || ko "$LEFT base(s) jetable(s) non nettoyee(s)"
echo "[test] OK : $n groupes de cas, tous verifies par leur cause"
