#!/bin/sh
# Entree du conteneur Alertmanager : rend la configuration depuis l'environnement puis lance le service.
set -eu
sh /usr/local/bin/render-config.sh
exec /bin/alertmanager --config.file=/alertmanager/alertmanager.yml --storage.path=/alertmanager "$@"
