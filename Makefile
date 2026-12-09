# Raccourcis RecallFarm. `make help` pour la liste.
SHELL := /bin/bash
COMPOSE := docker compose

.PHONY: help env up down logs ps migrate purge-scope-history seed demo backup restore restore-verify test-backup obs obs-min obs-down test test-api test-web build-mobile clean

help: ## Afficher cette aide
	@grep -E '^[a-zA-Z_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

env: ## Créer .env (secrets aléatoires) et garantir le poivre des essais TRIAL_HASH_PEPPER (jamais remplacé, hors dépôt)
	@test -f .env && echo ".env existe déjà" || ( cp .env.example .env && 	  for k in POSTGRES_PASSWORD RF_OWNER_PASSWORD RF_APP_PASSWORD REDIS_PASSWORD JWT_ACCESS_SECRET JWT_REFRESH_SECRET PAYMENT_WEBHOOK_SECRET INBOUND_SECRET METRICS_TOKEN; do 	    v=$$(openssl rand -hex 24); sed -i "s|^$$k=.*|$$k=$$v|" .env; done && echo ".env créé" )
	@bash infra/deploy/infomaniak/ensure-trial-pepper.sh .env

up: env ## Construire et démarrer la pile
	$(COMPOSE) up -d --build

down: ## Arrêter la pile
	$(COMPOSE) down

logs: ## Suivre les journaux
	$(COMPOSE) logs -f --tail=100

ps: ## État des services
	$(COMPOSE) ps

migrate: ## Rejouer les migrations et les droits du role applicatif (service `migrate`, compte proprietaire)
	$(COMPOSE) run --rm migrate
purge-scope-history: ## Purge de conservation de membership_scope_history (compte proprietaire, cron nocturne de l'hote)
	$(COMPOSE) run --rm migrate purge-scope-history

seed: ## (Re)charger les données de démonstration
	$(COMPOSE) exec api node dist/scripts/seed.js

demo: ## Démarrer aussi le simulateur de capteurs
	$(COMPOSE) --profile demo up -d

backup: ## Démarrer les sauvegardes quotidiennes
	$(COMPOSE) --profile backup up -d backup

restore: ## (retire) restauration guidee : voir docs/DEPLOIEMENT.md §6.3 (PITR) et §6.4 (dump chiffre)
	@echo "make restore est retire : il ecrasait la base de production avec --clean. Suivre docs/DEPLOIEMENT.md 6.3 (PITR) ou 6.4 (dump chiffre)." >&2; exit 1

# Nombre de migrations du code : plancher de la verification (un dump a 1 migration ne passe pas).
MIN_MIGRATIONS ?= $(shell ls apps/api/src/database/migrations/*.ts 2>/dev/null | wc -l)

restore-verify: ## Prouver une sauvegarde dans un PostgreSQL jetable : make restore-verify FILE=recallfarm-....bundle.enc
	@case "$(FILE)" in ""|*/*|*..*|*[!A-Za-z0-9._-]*) echo "FILE=nom-de-fichier requis (dans BACKUP_DIR, sans chemin)"; exit 1;; esac
	@BP=$$(grep -E '^BACKUP_PASSPHRASE_HOST_FILE=' .env 2>/dev/null | tail -1 | cut -d= -f2-); 	  BD=$$(grep -E '^BACKUP_DIR=' .env 2>/dev/null | tail -1 | cut -d= -f2-); 	  MIN_MIGRATIONS=$(MIN_MIGRATIONS) BACKUP_PASSPHRASE_FILE="$$BP" 	  bash infra/scripts/ephemeral-pg.sh verify "$${BD:-./backups}/$(FILE)"

test-backup: ## Test automatique sauvegarde -> restauration (PostgreSQL jetable, Docker requis)
	bash infra/scripts/ephemeral-pg.sh selftest

check-backup-dir: # l'observabilite lit BACKUP_DIR/.metrics : chemin ABSOLU obligatoire
	@BD=$$(grep -E '^BACKUP_DIR=' .env 2>/dev/null | tail -1 | cut -d= -f2-); 	  case "$$BD" in /*|[A-Za-z]:*) ;; *) echo "BACKUP_DIR doit etre un chemin absolu dans .env pour l'observabilite (recu '$$BD') : les alertes de sauvegarde liraient un dossier vide" >&2; exit 1;; esac

obs: check-backup-dir ## Observabilite complete (Prometheus, Alertmanager, Grafana, Loki) : infra/observability/README.md
	docker compose -f infra/observability/docker-compose.observability.yml --env-file .env --profile ui --profile logs up -d

obs-min: check-backup-dir ## Observabilite minimale (Prometheus, Alertmanager, sondes) pour une VM de 2 Go
	docker compose -f infra/observability/docker-compose.observability.yml --env-file .env up -d

obs-down: ## Arreter l'observabilite
	docker compose -f infra/observability/docker-compose.observability.yml --env-file .env --profile ui --profile logs down

test: test-api test-web ## Tous les tests (hors mobile)

test-api: ## Tests de l'API (PostgreSQL local requis)
	cd apps/api && npm ci && npm test && npm run test:e2e

test-web: ## Tests du web
	cd apps/web && npm ci && npm test && npm run build

build-mobile: ## APK de recette (SDK Flutter requis)
	cd apps/mobile && flutter pub get && flutter test && flutter build apk --release --dart-define=API_BASE_URL=$${API_BASE_URL:-https://pilote.recallfarm.app/v1}

clean: ## Supprimer conteneurs ET volumes (données perdues)
	$(COMPOSE) down -v
