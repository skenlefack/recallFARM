#!/bin/sh
# Genere la cible de sonde publique (https://<domaine>/v1/ready) lue par file_sd, puis lance Prometheus.
# OBS_PUBLIC_PROBE_URL vide : aucune sonde publique (l'alerte ProbeAbsent ne la couvre pas : voir README).
set -eu
mkdir -p /prometheus/probes
case "${OBS_PUBLIC_PROBE_URL:-}" in
  "") echo '[]' > /prometheus/probes/public.json
      echo "[prometheus] AVERTISSEMENT : OBS_PUBLIC_PROBE_URL vide : seule la sonde interne api:3000 est active (gateway, TLS et DNS non sondes)" >&2 ;;
  https://?*|http://?*)
      # Caracteres qui casseraient le JSON : refus.
      if printf '%s' "$OBS_PUBLIC_PROBE_URL" | grep -q '[^A-Za-z0-9:/._?=&%~-]'; then echo "[prometheus] OBS_PUBLIC_PROBE_URL contient un caractere interdit" >&2; exit 1; fi
      printf '[{"targets":["%s"],"labels":{"layer":"public"}}]\n' "$OBS_PUBLIC_PROBE_URL" > /prometheus/probes/public.json ;;
  *) echo "[prometheus] OBS_PUBLIC_PROBE_URL doit commencer par https:// (ou http://)" >&2; exit 1 ;;
esac
# Jeton de GET /v1/metrics : meme valeur que METRICS_TOKEN de l'API, ecrit dans un fichier 0600 du volume de
# donnees (credentials_file de prometheus.yml) : le secret n'apparait ni dans la configuration ni dans le depot.
umask 077
printf '%s' "${METRICS_TOKEN:-}" > /prometheus/metrics_token
[ -n "${METRICS_TOKEN:-}" ] || echo "[prometheus] AVERTISSEMENT : METRICS_TOKEN vide : la cible api (/v1/metrics) sera refusee (401) en production" >&2
exec /bin/prometheus "$@"
