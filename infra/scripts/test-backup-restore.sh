#!/bin/sh
# Test automatique de la chaine sauvegarde -> restauration (a lancer chaque mois : voir
# .github/workflows/restore-drill.yml ; en local : make test-backup).
# Cree une base source jetable avec des donnees (dont PostGIS), sauvegarde chiffree, restaure et verifie ;
# puis verifie que la verification ECHOUE sur : fichier corrompu, mauvaise phrase de passe, ligne manquante.
# Variables : PGHOST PGPORT PGUSER PGPASSWORD (role pouvant creer des bases).
set -eu
SRC="rf_bk_src_$$"; WORK=$(mktemp -d); export BACKUP_DIR="$WORK/b"; D=$(dirname "$0")
printf 'phrase-de-test-%s\n' "$$" > "$WORK/pass"; chmod 600 "$WORK/pass"
export BACKUP_PASSPHRASE_FILE="$WORK/pass"
trap 'psql -X -At -d postgres -c "DROP DATABASE IF EXISTS \"$SRC\"" >/dev/null 2>&1; rm -rf "$WORK"' EXIT
ko() { echo "[test] ECHEC : $*" >&2; exit 1; }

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

PGDATABASE="$SRC" sh "$D/backup.sh"
F=$(ls "$BACKUP_DIR"/*.dump.enc)
MIN_MIGRATIONS=3 sh "$D/restore-verify.sh" "$F" || ko "la restauration nominale doit reussir"

echo "[test] cas negatif 1 : fichier corrompu"
cp "$F" "$F.bak"; printf 'X' | dd of="$F" bs=1 seek=100 conv=notrunc 2>/dev/null
if sh "$D/restore-verify.sh" "$F" >/dev/null 2>&1; then ko "un fichier corrompu a ete accepte"; fi
mv "$F.bak" "$F"

echo "[test] cas negatif 2 : mauvaise phrase de passe"
printf 'mauvaise\n' > "$WORK/bad"
if BACKUP_PASSPHRASE_FILE="$WORK/bad" sh "$D/restore-verify.sh" "$F" >/dev/null 2>&1; then ko "mauvaise phrase acceptee"; fi

echo "[test] cas negatif 3 : le manifeste annonce plus de lignes que la sauvegarde n'en contient"
M="${F%.dump.enc}.manifest"; cp "$M" "$M.bak"; sed -i 's/^table|users|.*/table|users|251/' "$M"
if sh "$D/restore-verify.sh" "$F" >/dev/null 2>&1; then ko "ecart de lignes non detecte"; fi
mv "$M.bak" "$M"

echo "[test] cas negatif 4 : migrations attendues plus nombreuses que restaurees"
if MIN_MIGRATIONS=4 sh "$D/restore-verify.sh" "$F" >/dev/null 2>&1; then ko "migrations manquantes non detectees"; fi

LEFT=$(psql -X -At -d postgres -c "SELECT count(*) FROM pg_database WHERE datname LIKE 'rf_restore_check_%'")
[ "$LEFT" = 0 ] || ko "$LEFT base(s) jetable(s) non nettoyee(s)"
echo "[test] OK : restauration prouvee et 4 cas d'echec detectes"
