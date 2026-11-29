#!/bin/sh
# Mesure de couverture des tests Flutter (image de reference Linux, voir README).
#   cd apps/mobile && sh tool/coverage.sh [fichiers de test...]
# Sortie : % de lignes par dossier et total, calcule depuis coverage/lcov.info.
# `flutter test --coverage` n'ecrit dans lcov.info que les fichiers charges par au moins un test :
# les fichiers de lib/ absents du rapport sont donc listes et comptes comme NON couverts
# (lignes de code = lignes non vides hors commentaires), sauf les tables de textes
# i18n (strings_*.dart, constantes sans ligne executable). Aucun autre fichier n'est exclu.
set -e
flutter pub get >/dev/null
flutter test --coverage "$@"
find lib -name '*.dart' | sort > coverage/all_files.txt
awk -F: '/^SF:/{print substr($0,4)}' coverage/lcov.info | sort > coverage/loaded_files.txt
comm -23 coverage/all_files.txt coverage/loaded_files.txt | grep -v 'i18n/strings_' > coverage/unloaded_files.txt || true
{
  awk -F: '
  /^SF:/{f=substr($0,4)}
  /^LF:/{print "L", f, $2}
  /^LH:/{print "H", f, $2}' coverage/lcov.info
  while read -r f; do
    n=$(grep -v '^[[:space:]]*$' "$f" | grep -v '^[[:space:]]*//' | wc -l)
    echo "L $f $n"
    echo "H $f 0"
    echo "U $f $n" >&2
  done < coverage/unloaded_files.txt
} 2>coverage/unloaded_report.txt | awk '
{ k=$2; split(k,p,"/"); d=p[1]"/"p[2]; if(p[2]=="features") d=d"/"p[3];
  if($1=="L"){L[d]+=$3;TL+=$3} else {H[d]+=$3;TH+=$3} }
END{ for(d in L) printf "%-28s %5d/%-5d %5.1f%%\n",d,H[d],L[d],100*H[d]/L[d];
     printf "TOTAL %d/%d %.1f%%\n",TH,TL,100*TH/TL }' | sort
echo "Fichiers non charges (comptes a 0 %) :"
cat coverage/unloaded_report.txt
