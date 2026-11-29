#!/bin/sh
# Mesure de couverture (Linux, image de reference). Usage : tool/coverage.sh [fichiers de test...]
# Calcule le % de lignes de coverage/lcov.info, total et par dossier. Aucun fichier exclu.
set -e
flutter pub get >/dev/null
flutter test --coverage "$@"
awk -F: '
/^SF:/{f=substr($0,4)}
/^LF:/{lf[f]=$2}
/^LH:/{lh[f]=$2}
END{
 for(k in lf){ split(k,p,"/"); d=p[1]"/"p[2]; if(p[1]=="lib"&&p[2]=="features")d=d"/"p[3]; if(p[1]=="lib"&&p[2]=="core")d=d;
  L[d]+=lf[k];H[d]+=lh[k];TL+=lf[k];TH+=lh[k]}
 for(d in L) printf "%-28s %5d/%-5d %5.1f%%\n",d,H[d],L[d],100*H[d]/L[d]
 printf "TOTAL %d/%d %.1f%%\n",TH,TL,100*TH/TL
}' coverage/lcov.info | sort
