#!/usr/bin/env bash
# Demarrage a froid par etape (ENF de performance : < 3 s sur appareil 2 Go).
#
# Usage : measure_startup.sh <apk> [runs=5] [serial]
#   ADB=/chemin/vers/adb (defaut : adb du PATH)
#
# APK debug ou profile uniquement : la release n'ecrit pas le journal [startup].
# Methode : installation, premier lancement non compte (creation de la base, packs),
# puis N lancements a froid (`am force-stop` puis `am start -W`). Pour chaque lancement :
#   - TotalTime (Android) : demarrage du processus -> premier dessin de l'activite ;
#   - les lignes `[startup]` (StartupTrace, temps depuis l'entree de main()) ;
#   - proc->main, proc->first_frame, proc->ready : ecarts entre le journal `Start proc`
#     d'ActivityManager et les lignes `[startup]` (horloge de l'appareil, logcat -v epoch).
# `ready` = premier ecran de l'application affiche (initialisation terminee).
set -euo pipefail
APK="${1:?apk}"
RUNS="${2:-5}"
SERIAL="${3:-}"
ADB="${ADB:-adb}"
A=("$ADB")
[ -n "$SERIAL" ] && A=("$ADB" -s "$SERIAL")
PKG=app.recallfarm.recallfarm
ACT="$PKG/.MainActivity"

"${A[@]}" uninstall "$PKG" >/dev/null 2>&1 || true
"${A[@]}" install "$APK" >/dev/null
"${A[@]}" shell pm clear "$PKG" >/dev/null
echo "device: $("${A[@]}" shell getprop ro.product.model | tr -d '\r') API $("${A[@]}" shell getprop ro.build.version.sdk | tr -d '\r'), RAM $("${A[@]}" shell cat /proc/meminfo | head -1 | tr -s ' ' | cut -d' ' -f2) kB"
echo "apk: $APK ($(wc -c <"$APK") octets)"

wait_ready() {
  for _ in $(seq 1 120); do
    if "${A[@]}" logcat -d -s flutter:I 2>/dev/null | grep -q '\[startup\] ready'; then return 0; fi
    sleep 0.5
  done
  echo "  (pas de ligne [startup] ready en 60 s)"
}

"${A[@]}" logcat -c
"${A[@]}" shell am start -W -n "$ACT" >/dev/null
wait_ready
sleep 3

for i in $(seq 1 "$RUNS"); do
  "${A[@]}" shell am force-stop "$PKG"
  sleep 2
  "${A[@]}" logcat -c
  t=$("${A[@]}" shell am start -W -n "$ACT" | tr -d '\r' | awk -F': ' '/TotalTime/{print $2}')
  wait_ready
  log=$("${A[@]}" logcat -d -v epoch -b main,system | tr -d '\r')
  echo "run $i: TotalTime ${t} ms"
  echo "$log" | grep -o '\[startup\].*' | sed 's/^/  /'
  echo "$log" | awk -v pkg="$PKG" '
    /Start proc/ && index($0, ":" pkg "/") && !p { p = $1 }
    /\[startup\] main @/ && !m { m = $1 }
    /\[startup\] first_frame @/ && !f { f = $1 }
    /\[startup\] ready @/ && !r { r = $1 }
    END {
      if (p) printf "  proc->main %d ms, proc->first_frame %d ms, proc->ready %d ms\n", (m-p)*1000, (f-p)*1000, (r-p)*1000
      else print "  (journal Start proc absent)"
    }'
  sleep 2
done
