#!/bin/sh
# Entree du conteneur Alertmanager : rend + valide la configuration (repli sans canal fautif), puis lance le service.
# Pas de gossip : une seule instance, port de cluster ferme (--cluster.listen-address vide).
set -eu
sh /usr/local/bin/render-checked.sh
exec /bin/alertmanager --config.file=/alertmanager/alertmanager.yml --storage.path=/alertmanager --cluster.listen-address= "$@"
