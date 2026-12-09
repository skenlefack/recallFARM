# RecallFarm API (`apps/api`)

NestJS 10 · TypeScript strict · TypeORM 0.3 + PostgreSQL 16 · Redis optional · base path **`/v1`**, port **3000**.
Contract: `docs/MVP-SCOPE.md` §4 (+ dossier v2.2 `05`). OpenAPI 3.1: `GET /v1/docs` (UI), `GET /v1/openapi.json` (both OFF in production unless `ENABLE_SWAGGER=1`), exported to `openapi.json`.

## Run locally

```bash
cp .env.example .env            # optional (the app does not read .env itself: export the variables you need). The dev npm scripts (start:dev, seed, migration:*, simulate:iot, openapi) set NODE_ENV=development via scripts/dev-env.cjs ; ABSENT NODE_ENV = production (secure default), so `node dist/main.js` needs NODE_ENV and the production secrets
npm ci
npm run migration:run           # DATABASE_URL (default postgres://recallfarm:recallfarm@localhost:5432/recallfarm)
npm run seed                    # idempotent demo data (can be re-run)
npm run start:dev               # or: npm run build && npm run start
npm run simulate:iot            # optional: live sensor readings (--once, --heatwave)
```

Demo accounts (OTP; with `OTP_DEV_ECHO=true` the code is returned as `dev_code`, all SMS are visible at `GET /v1/dev/outbox`):
`+237690000001` Marthe (Pro, « Ferme de Mfou »), `+237690000002` Aïcha (admin « Coop. avicole du Centre », 312 farms),
`+237690000003` Jean-Marc (`param_author`), `+237690000004` Dr Mbarga (`param_reviewer`, `param_publisher`), `+237690000009` `platform_admin`,
`+237690000005` Paul M. (agent). Demo device keys: `rf-demo-<slug>` (see `src/seed/demo.ts`).

## Scripts

| Script | Purpose |
|---|---|
| `build` / `start` / `start:dev` | compile to `dist/` (incl. `dist/scripts/{migrate,seed,simulate-iot}.js`) / run / watch |
| `test` | unit tests: expression, resolution and reminder engines against `packages/params/vectors/*` (all cases), forms, Wright |
| `test:e2e` | Supertest pilot journey on `TEST_DATABASE_URL` (schema reset + migrations + seed — **destructive**), then the payment contract check (`scripts/e2e.mjs`: real responses captured in `RF_CONTRACT_CAPTURE`, default `var/contract-capture/`, validated against `docs/contracts/paiement-agregateurs.openapi.json`; with `CI=true` a missing capture FAILS) |
| `test:contract` | only the e2e specs that capture (`payment-a02`, `payment-refund-keep`, `payment-routing`), then the same check (`test/contract-fragment.check.mjs`) |
| `migration:run` / `migration:revert` | TypeORM migrations (hand-written, `synchronize` is off) |
| `seed` | demo seed (packs signed, accounts, Marthe's farm, coop with 12 weeks of history) |
| `simulate:iot` | posts telemetry for the demo farm (`API_URL`, `INTERVAL_S`) |
| `openapi` | writes `openapi.json` without a database (deterministic) |
| `lint` | ESLint |

Docker: `docker build -f apps/api/Dockerfile .` from the repo root. Entrypoint: migrations → seed if `SEED_ON_START=true` → `node dist/main.js`;
non-root user, healthcheck `wget /v1/health`, volumes `/app/keys` (Ed25519 key pair, generated on first start) and `/app/var` (exports).

## Environment

See `.env.example` (every variable documented). **Database accounts** (ADR-012, `docs/DEPLOIEMENT.md` §6.6): production uses TWO accounts. `DATABASE_URL` = the least-privilege application role `rf_app` (no superuser, not the table owner, INSERT+SELECT only on `audit_log`); `MIGRATION_DATABASE_URL` = the owner `rf_owner`, used only by `migration:run` / the container entrypoint and dropped before the API starts. In Docker the API no longer loads `.env` (explicit variable list in `docker-compose.yml`; connector secrets in `infra/providers/connectors.env`) and the compose `migrate` one-shot service (same image, `docker-entrypoint.sh migrate`) is the ONLY container that receives the owner credentials; the API container refuses to start if it is given any owner/superuser variable (its PID 1 would keep it readable). `DB_APP_ROLE=rf_app` makes the migration script re-apply the role grants (and `ALTER DEFAULT PRIVILEGES` for future tables) after every run. An append-only table created by a future migration declares itself with `COMMENT ON TABLE x IS 'rf:append-only'`. In production the API refuses to start connected as superuser/owner. e2e with both roles: `TEST_DATABASE_URL` (owner), `TEST_APP_DATABASE_URL` (`rf_app`), `DB_APP_ROLE=rf_app` (see `test/db-harness.ts`). Required in production: `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `METRICS_TOKEN` (Bearer of `GET /v1/metrics`, 16 characters minimum; the API refuses to start without it; the Prometheus `api` job sends the same value, ADR-010).
`REDIS_URL` empty → in-memory locks / OTP rate limit (fine for one instance). `PACKS_DIR` points to `packages/params/packs`.

## Module map (`src/`)

| Folder | Content |
|---|---|
| `params/expr` | hand-written tokenizer + recursive-descent parser + evaluator of the CEL subset (EXPRESSIONS.md), 10 000-op budget |
| `params/engine` | pack resolution with policies/provenance (ENGINES §1), reminder engine + notification plan (§2), form engine |
| `params` | pack storage/signature (Ed25519 over the sha256 of canonical JSON), stack per farm (rollout), `/params/*` |
| `studio` | drafts, validation (schema, expressions, policies), tests (vectors + timeline), four-eyes review/publish (RG-PAR-04), rollback, diff, simulation |
| `users` | OTP auth (3/15 min/number), JWT access/refresh, `/me`, consents, export, deletion request |
| `organisations` | members, Structure dashboard (k-anonymity < 5 farms), org farms / reminders |
| `farms`, `livestock`, `journal` | farms + settings (RG-PAR-01), batches/dogs/animals (form-validated `attributes`), daily logs (409 + alert rules) |
| `health` | health events, reminders materialisation, confirm/snooze/cancel, tasks, certificates (PDF + signed QR), protocols |
| `stock-sales`, `inbox` | stock movements/summary, sales (RG-VEN-02), expenses, pack KPIs + month margin, home inbox |
| `alerts` | alert engine (daily logs, telemetry with `for`, cooldown, escalation 15 min), `/farms/:id/live`, `/ingest/telemetry` |
| `genealogy` | `POST /mating-checks` (Wright path method), pedigree |
| `audit` | `AuditService.record` (trace in the transaction of the action), `atomic`, `SupportAccessInterceptor` (every `support` GET): see « Journal d'audit et conservation » |
| `billing` | plans from packs, checkout, payments, HMAC webhook, subscriptions, signed entitlements (JWS EdDSA) |
| `notifications` | scheduler (J-7/J-1/J/J+3, quiet hours, daily SMS cap, monthly quota, owner's consent: latest `messages_sms` for SMS, plus `messages_whatsapp` for WhatsApp, else app only — E-21), `outbound_messages`, inbound SMS/USSD, `/admin/messages` |
| `sync` | `POST /sync/push` (idempotent by `(id, client_rev)`, field-level LWW, daily-log merge), `GET /sync/pull` (global `sync_version`) |
| `imports-exports`, `misc`, `dev` | CSV import/commit, CSV exports, analytics (catalogue ferme des evenements et de leurs props : `analytics/analytics.service.ts` `EVENT_CATALOGUE` / `EVENT_PROPS`, contrat `analytique-usage` ; desinscription par `PATCH /v1/me analytics_opt_out` -> 403 `ANALYTICS-OPT-OUT`), feature flags, leads, `/health`, `/ready`, dev helpers |

## Providers and simulators

- **SMS** `SMS_PROVIDER=simulator` stores messages (readable at `/v1/dev/outbox`); `http` posts `{from,to,text}` to `SMS_HTTP_URL`;
  `connector` uses any aggregator described in JSON (`PROVIDERS_CONFIG_FILE`, ADR-002, `infra/providers/README.md`).
- **Connectors** `src/connectors/`: declarative SMS / WhatsApp / USSD / mobile-money aggregators; callbacks on
  `/v1/connectors/:name/{sms,dlr,ussd,payment}` (`sms` and `dlr` also as GET; `dlr?channel=whatsapp`);
  `GET /v1/admin/connectors`, `POST /v1/admin/connectors/:name/test-sms`. SMS sends can retry temporary failures
  (`sms.send.retry`, same `{{message_id}}` idempotency key on every attempt) and read the provider error code and
  billed parts (`result.error_code`, one path or a list, `result.segments`); `result.error_message_paths` gives the
  provider's free-text reason of a refusal, masked, cut to 200 characters and logged with the message id (never stored). One send lasts 30 s at most (checked at start-up); the
  notifications pass starts no send that could end after its deadline (lock 55 s - 5 s margin) and stops immediate
  retries for a connector after a 429/5xx in the same pass. 202 = sent but pending (`rf_sms_sent_total{status="pending"}`),
  `unknown_http` = journaled `inconnu` (`status="unknown"`). `KvService.withLock` releases only its own lock
  (compare-and-delete). Ready-made model: `infra/providers/modeles/mboasms.json`.
- **USSD sessions** (`src/connectors/ussd.ts`, `notifications/ussd-session.service.ts`): cumulative or last-input mode,
  state in Redis (`REDIS_URL`) or the `ussd_sessions` table (180 s), screens paged at 160 characters ("0. Suite").
- **Payment operations** (`billing/payment-ops.service.ts`, `payments.scheduler.ts`): status queries for pending payments
  (capped exponential backoff, then `a_verifier`), refunds (`POST /v1/admin/payments/:id/refund`, `audit_log`), daily
  reconciliation (`/v1/admin/payments/reconciliations`). Checkout is idempotent (`id` from the client or `Idempotency-Key`).
  `GET /v1/payments/:id` and `GET /v1/admin/payments/:id` return `events` (journal: `at`, `status`, `source`
  webhook|statut|operateur|client, written by the API when the event is recorded; never the raw aggregator body). Events refused
  (other amount, other currency) are kept with `ignored: true, reason`; the payer view leaves them out. An event sent by another
  connector than the payment's is never written on the payment (warning log + per-connector counter
  `BillingService.foreignEventCounts()`, reset at restart), and an aggregator reference is only looked up among the payments of
  the connector that sends it.
- **Account notices** (BB-04 a, `billing/notices/`, contract `x-account-notices` of `docs/contracts/inscription-essai.openapi.json` 0.5.0): every 15 min
  (`account-notices` cron, lock `scheduler:account-notices`), an e-mail `trial_notice` on the local days `trial.last_day - d` for each d of the pack's
  `trial.notices_days_before_end` (from 08:00 local time, never a missed day caught up), and one `read_only_notice` per read-only period. Verified,
  valid address without a bounce in the last 30 days only; no SMS; no reminders-consent filter. One `outbound_messages` row per (account, template,
  offset) in the window, checked and written under `pg_advisory_xact_lock(1, hashtext('account-notice:<user>'))` (ADR-013). **`TRIAL_ENFORCEMENT=off`:
  nothing is sent**, `rf_account_notices_total{template, outcome="would_send"}` counts what would leave (Q-V3-01); outcomes `sent`, `would_send`,
  `already_sent`, `no_address`, `no_template`. `{{last_day}}` is JJ/MM/AAAA (Q-V3-09).
- **Purge notice** (BB-04 b, `billing/purge-notice/`, `purge-decouverte.criteria.json` 1.3.0 `notice`): `PurgeNoticeSender.sendRun({ run_id, days_before,
  sms_daily_cap, email_daily_cap })`, called by the purge command only (DI-02, wave 4; nothing triggers it in wave 3). SMS to a proven number AND e-mail
  by the address rule, at most once per (account, pass, channel) (`notice_<channel>_at`); `recomputeNoticeSentAt(manager, run_id, user_id?)` keeps only
  delivered channels (`envoye`, `delivre`, or the display acknowledgement `notice_app_at`).
- **Payment aggregators (ADR-017, `src/billing/aggregators/README.md`)**: in connector mode (`PAYMENT_PROVIDER=connector`) the connectors are the
  providers file UNION the aggregators written in the administration (`/v1/admin/payment-aggregators`, `/v1/admin/payment-routing`,
  `/v1/admin/payment-templates`). A NEW payment is routed before its row exists (country then any country, priority, weighted sharing,
  limits, circuit breaker): `422 PAY-SUSPENDED` / `PAY-LIMIT` without a row and without a call, so PAY-OPEN never holds the payer. There is
  **no automatic fallback** to another aggregator: the administrator suspends or changes the priority. A payment stays with the connector
  and descriptor version that initiated it (`payments.connector`, `connector_version`). `POST /v1/admin/payments/:id/manual-refund` records a
  refund made in the aggregator's console (pilot). Settings: `PAYMENT_SECRETS_KEYRING_FILE` (keyring, 0400), `PAYMENT_ALLOWED_HOSTS`,
  `PAYMENT_ENV_ALLOWLIST`, `PAYMENT_TEMPLATES_DIR`, `PAYMENT_ROUTING_SALT` (>= 16 characters, optional: derived from the access-token secret).
- **PAY-RECENT** (PO decision 2026-11-13): a subscription checkout less than `PAYMENT_RECENT_GUARD_MIN` minutes (default 30,
  0 = off, 0..1440 checked at start-up) after a confirmed subscription payment of the same payer answers `409 CONFLICT`
  `details: {rule: 'PAY-RECENT', payment_id, plan, paid_at}`. The client asks the payer and sends the same checkout (same id) with
  `confirm_repeat` = `details.payment_id` of that 409 (the payment shown): accepted, journaled (`events` source `client`, detail `repeat_confirmed`; `audit_log`
  `checkout_repeat_confirmed`, actor_role `payeur` or `gestionnaire_org`). A `confirm_repeat` naming an older payment gets a new
  409 with the current one; without a recent payment it is ignored. The replay of an id is never PAY-RECENT; PAY-OPEN is checked
  first, both again at each try in the insert transaction under a per-payer advisory lock (`lock_timeout` 5 s, then
  `409 PAY-RETRY`). `confirm_repeat` is compared without case. Checkout has its own limit, `CHECKOUT_THROTTLE_LIMIT` per minute
  and **authenticated user** (default 10, each request sends a payment prompt; 429 `RATE_LIMITED`, header `Retry-After-checkout`),
  never per IP: many farmers share a mobile operator NAT (`CheckoutThrottlerGuard`; the global per-IP limit is skipped there).
- **PAY-OPEN (EF-ABO-01)**: one open subscription payment (`initie`, `en_attente`, `a_verifier`) per payer, **whatever the plan**
  (an account has one subscription). A checkout with another id, key or plan meanwhile answers `409 CONFLICT`
  `details: {rule: 'PAY-OPEN', payment_id, status, plan}` (the client follows that payment); the replay of the same id/key is still a
  replay; `id` and `Idempotency-Key` that designate different payments answer 422. Enforced by the partial unique index
  `payments_open_payer_uq` (migration 1761500000005), so concurrent requests give one payment (`409 PAY-RETRY` in the rare case
  where the open payment changes state during the request: try again).
- **Runbook — payments**:
  - *Migration 1761500000005 stops* ("plusieurs paiements d'abonnement ouverts"): it locks `payments` against writes, lists the
    payers with several open payments (id, plan, status) and changes nothing. Settle all but one of each payer's payments (below),
    then run the migration again.
  - *Payment `a_verifier`* (no answer after the status queries, or connector without status query): it blocks every new checkout
    of its payer. List: `GET /v1/admin/payments?status=a_verifier`. First `POST /v1/admin/payments/:id/check` (ops). Without an
    answer from the aggregator, check its statement / back office, then a platform administrator decides with
    `POST /v1/admin/payments/:id/resolve` `{outcome: 'confirme'|'echoue', reason}` (reason >= 5 characters: the evidence seen).
    `confirme` activates the subscription; `echoue` frees the payer. Only from `a_verifier` (409 `PAY-RESOLVE-STATUS` otherwise);
    the decision and its reason are in `audit_log` (`resolve_confirme` / `resolve_echoue`, actor) and the journal (`operateur`).
    If money arrives later on a payment decided `echoue`, the aggregator's confirmation still activates it (a confirmation always
    wins) and flags it `needs_review` (`audit_log` `late_confirm_after_resolve`, event detail `late_confirm_after_resolve`).
    List: `GET /v1/admin/payments?needs_review=true`; check with the payer, refund through `/refund` if they paid twice.
    Once settled, a platform administrator clears it with `POST /v1/admin/payments/:id/reviewed` `{reason}` (`audit_log`
    `reviewed`); a completed refund clears it too. Refused events of another connector: `foreign_payment_events` in
    `GET /v1/admin/connectors` (since start-up).
- **Currency**: always the country pack's (`pays.<CC>.json` → `currency`, or the `plan_price` currency). Without one, `GET /plans`
  answers `422 PAY-CURRENCY`; `/subscriptions/current` gives `price: null` (warning in the log) for a subscription stored without
  currency.
- **WhatsApp**: simulator only. **Push** = journaled (`channel=push`), delivered through `/inbox` and sync.
- **Payments** `PAYMENT_PROVIDER=simulator`: checkout returns `{payment_id, status:"initie", ussd_push:true}` and auto-confirms after
  `PAYMENT_SIM_AUTOCONFIRM_MS` (5 s) through the webhook code path; `POST /v1/dev/payments/:id/confirm|fail` for manual control.
  Simulator webhook: `X-Signature` = hex HMAC-SHA256 of the raw body with `PAYMENT_WEBHOOK_SECRET` (closed when
  `PAYMENT_PROVIDER=connector`: results then arrive only on `/v1/connectors/:name/payment`).
- **IoT**: `POST /v1/ingest/telemetry` with `X-Device-Key`; rules = device config or pack `sensor_profile.default_alert`.
- `/v1/dev/*` exists only when `NODE_ENV !== 'production'`.

## Conventions worth knowing

- Lists `{data, next_cursor}`; errors `{error:{code,message,fields?,details?}}`; money `{amount_minor, currency}`; business dates `YYYY-MM-DD`
  computed in `TZ` (Africa/Douala).
- **Montants sans devise** (migration `MoneyCurrencyCheck1761500000007`): an amount is never stored without its currency, and the code never
  completes one (no `'XAF'` default: farms take the currency of their country pack, imports that of the cooperative's country pack, which
  must equal `organisations.currency`, else 422). CHECK constraints on `health_events (cost_minor, currency)` and
  `stock_movements (unit_cost_minor, currency)`. Runbook: if `up` stops, it lists the rows; set the farm's currency on them
  (`UPDATE ... SET currency = f.currency FROM farms f WHERE f.id = farm_id AND id IN (...)`) and rerun. `down` drops the constraints only.
- Reminder `status` is the stored status (`a_venir|envoye|confirme|manque|annule|clos`); `timing` adds the engine status
  (`en_retard|aujourdhui|a_venir`). Filters accept both, comma-separated.
- Sync pull returns raw table rows in `data` (column names of dossier 03, money as `*_minor` + `currency`); push accepts the REST shapes
  (`unit_price`, `amount`, `cost`, `unit_cost`) or the column shapes. Derived fields (`current_count`, `amount`, `rabies_*`) are ignored.
- **Sync performance (P0.1)**. `POST /sync/push` accepts `Content-Encoding: gzip` (or deflate; 2 MB limit applied after inflating; corrupt body = 422,
  unknown encoding = 415, oversize = 413). Pushes are strictly sequential (no concurrent lanes: writes of one entity read other entities,
  e.g. RG-VEN-02 reads health events). Per change: one lease check, the application by the owning service, one read of the row, one receipt.
  - **What is grouped (safe)**: the caller's receipts of a segment of 50 changes are read with one query; `access.farm` / farm overrides are
    memoised for the duration of the push (`common/request-memo.ts`, deep copies). **One change = one transaction, receipt included
    (Q-SYNC-01, decided)**: the write by the owning service, the `conflict_merge` audit, the batch recount, the alert evaluation, the row read-back and
    the `sync_receipts` insert commit or roll back together. The push opens `DataSource.transaction` and runs the change inside
    `TxContext.run(manager, ...)` (`common/tx-context.ts`, AsyncLocalStorage); the services of `farms`, `livestock`, `health`, `stock-sales`, `journal`,
    `alerts`, `subjects` and `access` read and write through `dbOf(this.ds)` = that manager inside a push change, the DataSource's own manager everywhere
    else, so their signatures and REST behaviour are unchanged. An infrastructure failure (503) at any point leaves nothing behind: the device's resend is
    applied exactly once (a journal merge cannot be counted twice). The lease (`sync_push_locks`) stays outside the transaction (extended and checked
    before it, re-checked by the receipt insert inside it). A rejected change rolls back too. Sole exception: the rare "another push inserted this id
    first" (23505 on the primary key) acknowledges the row written by the other push in a second, receipt-only step.
  - **Pool safety (B1)**: while a change's transaction is open, nothing may ask the pool for a second connection. Every read on the push path
    (entitlements, params overrides and published packs, messaging) goes through `dbOf(this.ds)`; in `NODE_ENV=test` a guard
    (`common/tx-context.ts`) makes any `DataSource.createQueryRunner()` fail loudly (`TX-GUARD`) while a transaction is open, so a forgotten `this.ds` is caught by
    the tests. As a safety net, at most `SYNC_TX_SLOTS` push transactions run at the same time (default `DB_POOL_MAX - 2`, so that webhooks, USSD, OTP and the web keep
    connections); a change waits up to `SYNC_TX_WAIT_MS` (default 2000) for a slot, then the push is answered **503 + `Retry-After`** (nothing is lost: acknowledged
    changes stay acknowledged). Proved by `test/sync-saturation.e2e-spec.ts` (pool of 3, 4 simultaneous pushes of health events: all 200).
  - **External effects (M1)**: inside a push change the alert SMS is written as an `outbound_messages` row `en_file` in the transaction and handed to the provider
    **after the COMMIT** (`TxContext.defer`, `MessagingService.sendWith`): a rolled-back change sends nothing, so a resent change cannot send the same alert twice,
    and no lock is held during the provider's HTTP call. Outside the push (REST, IoT, scheduler) the SMS still leaves right after the write. Known window: a crash between
    the COMMIT and the provider call leaves the row `en_file` (the alert exists, no SMS is resent); there is no dequeuer for `en_file` yet (follow-up).
  - **Currency of money amounts**: a flat `*_minor` amount pushed without `currency` takes the currency of the change's farm; with no farm or no
    currency the change is rejected (`VALIDATION_ERROR`, `fields.currency`), never defaulted.
  - **One push at a time per `(user, device)`** by a lease in `sync_push_locks` (`SYNC_LEASE_MS`, default 120 s; extended before every change; released at
    the end; expires by itself if the process dies). Between two changes no connection is held, but **a change holds one connection from BEGIN to COMMIT** (see the transaction slots below). A second push of the same device is answered at
    once with **409 `SYNC-BUSY`** + `Retry-After` (`error.details.rule`): "retry later", not a rejection; resend the same batch (acknowledged changes
    replay identically). Receipts are only written while the push still owns the lease. No write is started after the local lease deadline (a stall
    longer than the lease ends with 409 and no write), and a **stale write guard** acknowledges without writing a change whose row already holds a
    newer revision (`client_rev`) from the same device.
  - **Database safety nets** (`config.ts`, `.env.example`): `DB_CONNECT_TIMEOUT_MS` (10 s), `DB_STATEMENT_TIMEOUT_MS` (30 s, 57014), `DB_LOCK_TIMEOUT_MS`
    (10 s, 55P03), validated at startup (lock <= statement <= lease / 2), so that a stalled statement ends well before a lease expires. Migrations
    and scripts use their own data source without these timeouts.
  - **Infrastructure failures are never rejections** (`common/infra-errors.ts`: SQLSTATE classes 08, 53, 58, 57014, 57P0x, 40001, 40P01, 55P03, Node socket
    codes, "Client was closed", "Query read timeout", "Driver not Connected", ConnectionNotFoundError): the push stops (receipts already written stay) and
    answers **503** + `Retry-After`; the device resends. There is **no internal retry** of a change (a retry would replay a merge already validated). Only business
    errors and a handled duplicate key become `rejected` entries; an unexpected non-infrastructure error is reported as a `SERVER_ERROR` rejection and logged.
    The same change answered by 503 three times for a statement or lock timeout is then rejected with **`SYNC-STUCK`** (so that one change cannot block the
    queue; per process memory).
  - A duplicate primary key on a row that did not exist when read (another device inserted the id first) is read back as applied; any other unique
    violation is rejected as a retryable `CONFLICT` (no constraint name in the response).
  - Receipts are keyed by `(entity_id, client_rev, user_id, device_id)` and only keep `{id, sync_version, server_field_names}`, no row data. Replay re-reads the
    row and re-checks farm access; receipts of other users or devices are never replayed; `server_fields` are returned at replay only while the row is still at
    the acknowledged `sync_version`; a replayed `conflict` returns the current row as both `server_data` and `merged_data`.
  - `applied[]` carries `sync_version` (of the change itself) and `server_fields` (columns the server computed or normalised). `GET /sync/pull?device_id=<same
    id as the push>&since=N` (N > 0) no longer returns the rows whose current version is the one that user's device received in its own acknowledgement;
    `since=0` always returns everything. A partial change (e.g. `{description}` on an expense) keeps the stored amount.
  - **Measured cost** (bench `npx jest --config test/jest-e2e.config.js --runInBand test/perf`, `SYNC-BENCH` lines): SQL statements per change **without** the lease
    statements (counted apart in `lease_roundtrips_total`) were 15.0 on main and 9.97 with grouped receipts; with one receipt and one row read per change
    they are 10.84 (200 changes; `roundtrips_per_change` in the bench output; 8.8 for an expense, 13 for a daily log, 17 for a health event). This is **measured and documented, not a blocking threshold**: set
    `SYNC_BENCH_MAX_RT` to make the bench fail above a value (the architect decides the value, proposal 11 or 12; the previous ceiling of 10 is no longer met, see Q-SYNC-02).
- **Read-only per change (P1.4 BE-03, D-11 points 4 and 6, contract `inscription-essai` 0.5.0).** `/sync/push` is exempt from the global `ReadOnlyGuard`
  (`SERVICE_LEVEL`) and decides each change in `sync/sync-write-gate.ts` (one `SyncWriteGate` per push, created only when `TRIAL_ENFORCEMENT=on`: off = no
  read, push unchanged). Target of a change: the farm of the existing row, the farm of the subject (acts, daily logs), the `farm_id` of the change for the
  other rows, the organisation of a new farm (member only), else the account; a target the actor cannot reach is left to the service (403/404, never `held`).
  One `ReadOnlyPolicy.decide` per distinct target and action for the whole push, at the server time of the reception, always as a replay
  (`sync_drain_hours` window after `read_only_since`). Refused -> `held[]` (`SyncHeldEntryView`: `id`, `entity`, `error` of ReadOnlyErrorView): nothing
  written, no receipt, no transaction slot; the same change is applied after payment. `rappel_fait`: a NEW `health_events` whose `protocol_step` is a step
  not done and not cancelled of the reminder engine for its subject, whatever its date (D-15, fragment 0.5.4; same disease and protocol when named; no
  `consume_stock`, `stock_movement_id`, cost or currency: `sync_act_restrictions`) is applied and the open reminder row of the
  step is confirmed with `confirmed_via = 'sync'` in the same transaction; the same id already recorded by `POST /reminders/{id}/confirm` is acknowledged
  without effect. `READ_ONLY_COVERAGE.sync_push = true`. Proof: `src/sync/sync-write-gate.spec.ts`, `test/sync-held.e2e-spec.ts`.
  Cost (measured 2026-12-09, 50 changes): the rows of a segment are read ahead in one query per entity and subjects once per push, so the gate adds a
  constant number of SQL round trips (applied push: 306 without the gate, 312 with it; held push: 8 in all); p95 of a held push 404 ms on a Windows +
  Docker Desktop box where a parameterized query costs ~45 ms (an applied 50-change push takes ~9.5 s there with or without the gate).
    **With one transaction per change (Q-SYNC-01)**, same machine and same run: 10.86 before, **11.06** after (200 changes; expense 8.8 and journal 13 unchanged,
    health event 17 -> 19: the BEGIN/COMMIT of the change). Within the ~13 budget set by the orchestrator.
    **P0 sync-api (Q-SYNC-03, budget serveur <= 11 ms par changement)**: statements per change without the lease 11.04 -> **7.99** (expense and sale 8.8 -> 5.8, daily log 13 -> 9;
    health event 19 and task 8.8 unchanged: their services are owned elsewhere), lease statements 2.3 -> 1.2 per change. The lease is checked **once per segment of 50** (and again at half of the
    lease), not before each change: a lease lost in between is still caught before the COMMIT of any later change (the receipt is written in the change's own transaction under
    `FOR SHARE` of the lock row we own, and the share lock keeps a take-over out until that COMMIT), so at most one extra change is attempted and it is rolled back with its receipt.
    `test/sync-roundtrips.e2e-spec.ts` fails above an upper bound of SQL statements per change. `server_fields` no longer carries a null column the device did not send and the row did not hold before (a missing key = unchanged, like the Dart client merges it; a column brought back to null is always sent).
    `SYNC_BENCH_MAX_MS_200` adds a time ceiling. TypeORM pitfall: `query()` of an `UPDATE`/`DELETE ... RETURNING` resolves to `[rows, rowCount]` (never empty),
    read the rows through `WITH x AS (UPDATE ... RETURNING ...) SELECT ... FROM x`.
- **Migration `SyncPushLocks` down (runbook)**: it keeps one receipt per `(entity_id, client_rev)` and prints
  `[SyncPushLocks.down] N duplicate sync_receipts removed`. Those are replay receipts of a second device; after the down, a replay of such a
  change is treated as a new change (field-level merge), never lost. Check N in the migration log before a rollback in production.
- Signatures: pack `hash` = sha256 hex of canonical JSON (sorted keys, no spaces), `signature` = Ed25519 base64url of the UTF-8 `hash`;
  Server PDF (`GET /v1/health-events/:id/certificate`, EF-VAC-06) is kept for web/support/printing; it carries the verification-URL QR and no owner phone, owner name or farm name (GOV-06). The phone builds its own PDF offline (ADR-014). certificate QR = `base64url(json) + "." + base64url(Ed25519(base64url(json)))`; `GET /v1/params/public-key` → `{public_key (raw base64), jwk, pem}`.
- `round(x, n)`: half away from zero after normalising `x·10ⁿ` to 15 significant digits (same as the Dart engine).

## Journal d'audit et conservation (revue securite v5 M11 et M9, loi 2024/017)

- **`audit_log`** (03 §8) est en ajout seul : un trigger refuse UPDATE et TRUNCATE, et DELETE sauf pour une ligne de plus de 5 ans
  (GOV-07, purge nocturne). Migration `1761500000015-AuditLogAppendOnly` (index `entity`, `actor+at`, `farm+at`, `at`, prouves par EXPLAIN dans
  `test/migrations.e2e-spec.ts`). Plan de retour : `down` retire le trigger et les index et garde les lignes ; pour corriger une ligne a la
  main (incident), un operateur fait `down`, corrige, puis `up`.
- **Qui ecrit** : `AuditService.record(entry, manager?)` dans la transaction de l'action (`atomic()` ouvre ou rejoint la transaction ; une erreur
  d'ecriture fait echouer l'action). Dans un `atomic()`, lire et ecrire par `this.db` (`dbOf`), jamais par un depot capture avant.
  Actions tracees : ajout, changement de role et retrait de membre ; suppression de ferme, chien, lot, animal, acte de sante (REST et
  `/sync/push`) ; changement d'`organisation_id` d'une ferme (avant/apres) ; import (commit, annulation) ; export CSV et export de portabilite
  (empreinte du fichier) ; execution d'une suppression de compte ; chaque GET du role `support` (une ligne par requete, ecrite avant la reponse) ;
  chaque ecriture d'un non-proprietaire (agent, gestionnaire) sur une ferme, avec `on_behalf_of_farm_id`. Les ecritures du proprietaire ne sont
  pas tracees (volume) : la ligne porte deja `created_by` et `updated_by`.
- **Contenu** : identifiants, role, codes, comptes. Jamais de telephone, de nom, de texte libre ni d'adresse IP (e2e « aucun numero »).
- **Suppression de compte** (`RetentionService`, nuit, apres 30 jours de retractation), en une transaction : `users.phone = 'supprime:<id>'`, nom et
  courriel effaces ; jetons, OTP, evenements analytiques et prospects du meme numero supprimes ; messages envoyes anonymises ; fermes fermees et
  privees de gerant, lieu, GPS, notes, fournisseurs, clients, astreinte ; fichiers d'export du compte effaces. Gardes : consentements (preuve),
  paiements (10 ans, T-04), journal d'audit (identifiants seuls).
- **Purge nocturne** : exports > `EXPORT_RETENTION_DAYS` (7) dans `EXPORTS_DIR/csv` et `account` (liens `file_uri` et `export_uri` effaces) ;
  journaux d'envoi anonymises a 24 mois ; prospects `LEADS_RETENTION_MONTHS` (13, PROVISOIRE, Q-RET-01) ; evenements
  `ANALYTICS_RETENTION_MONTHS` (24) ; audit 5 ans ; OTP expires depuis 1 jour. Registre : `users/data-registry.ts` (`GET /data-registry`, T-01 a T-11).
- **Sauvegardes** : une donnee supprimee ou anonymisee reste dans les sauvegardes pgBackRest jusqu'a leur expiration (35 jours, dossier 15) ; apres
  une restauration, rejouer `RetentionService.purgeExpiredDeletions`.

## Migration DI-EM-01 : index des e-mails de rappel (029; D-14)
- `outbound_recipient_user_idx (recipient_user_id, channel, queued_at) WHERE recipient_user_id IS NOT NULL` : « dernier e-mail rebondi de ce compte
  dans les 30 jours » (`contact.usable_email` de `docs/contracts/rappels-email.spec.json`). Sans lui, seul `outbound_recipient_idx` (telephone) existe
  et la recherche parcourt toute la table.
- `outbound_alert_channel_idx (alert_event_id, channel) WHERE alert_event_id IS NOT NULL` : idempotence des alertes par (alerte, canal) ; l'idempotence
  des rappels (`reminder_id, plan_offset, channel`) est couverte par `outbound_reminder_idx` depuis InitSchema. Index non UNIQUE : des doublons anciens
  ne doivent pas faire echouer une passe ; la garde reste la lecture sous le verrou de la passe.
- `CREATE INDEX` simple, pas `CONCURRENTLY` (interdit dans la transaction `each` de TypeORM) : quelques centaines de lignes en production, donc
  construction en millisecondes ; ~330 000 e-mails/mois ensuite (deux index de plus a maintenir : chaque insertion d'une ligne d'e-mail ou d'alerte met a jour l'index concerne). Le cout du parcours complet sans index : 11 054 contre 17,5 avec, sur 3 M de lignes. Apres la creation, la migration verifie que l'index est valide et de la bonne definition (un objet de meme nom, invalide ou different, fait echouer le up avec le nom de l'index). Une reconstruction sur grosse table se fait a la main en
  `CONCURRENTLY` (docs/DEPLOIEMENT.md section 5).
- Preuve : `test/outbound-email-indexes-migration.e2e-spec.ts` (up/down/up, forme des index, EXPLAIN avant/apres sur 300 000 lignes ; `EMAIL_IDX_ROWS=3000000`
  pour le volume du lot : parcours d'index, cout 17,5 contre 11 054 avant, parcours sequentiel parallele). Le down laisse les lignes intactes.

## Migration DI-EM-03 : journal d'e-mail sans numero (030; D-14, minimisation)
- `outbound_messages.recipient_phone` nullable + CHECK `outbound_messages_phone_chk (channel = 'email' OR recipient_phone IS NOT NULL)` : une ligne d'e-mail ne
  porte plus de numero ; tout autre canal en exige un (23514). Aucun index nouveau ; les lignes existantes ne changent pas.
- Down : refuse si `rf_backup_outbound.email_phone_filled` existe ; copie les `id` sans numero, ecrit `'***'` (marqueur de la conservation, aucune jointure sur
  `users.phone`), remet NOT NULL. Up suivant : NULL rendu aux `id` de la copie encore a `'***'` sur le canal e-mail, copie supprimee.
- Ordre : mise en production en deux images (A = 030, B = IN-EM-01bis). Retour : le down de 030 se lance avec une image qui contient 030, apres arret de `api` (runbook : docs/DEPLOIEMENT.md 6.8).
- Entite `OutboundMessage.recipient_phone : string | null`. Lecteurs a revoir (IN-EM-01bis) : `notifications/messaging.service.ts` (`record` ecrit encore le numero ;
  l. ~274 filtre `recipient_phone = $1` sur sms/whatsapp, non touche par les NULL), `notifications/inbound.controller.ts` (lit `o.recipient_phone`, lignes sms),
  `dev/dev.controller.ts` (filtre sur sms/whatsapp). Aucun appelant ne cesse de compiler (verifie : `tsc` sans erreur) ; la retention (`recipient_phone = CASE WHEN recipient_phone IS NULL THEN NULL ELSE '***' END`)
  garde NULL pour une ligne d'e-mail et efface son corps (tests dans `test/audit-retention.e2e-spec.ts`).
- Preuve : `test/outbound-email-recipient-migration.e2e-spec.ts` (deux cycles, copie preexistante refusee, 23514, `'***'` apres le down).

## Migrations DI-01 : inscription et essai (026, 027; D-11, ADR-018)
- Ordre de la liste `MIGRATIONS` : ...022, 025, 026, 027. La 025 (`PasswordAuth`) est deja en production : 026 et 027 s'executent apres elle, dans le meme
  ordre en production et sur une base neuve (A-02 point 10 : pas d'horodatage plus ancien que la derniere migration executee ; test « base de production
  (...022 et 025) puis 026 et 027 » dans `test/signup-trial-migration.e2e-spec.ts`).
- 026 : verrou `LOCK TABLE users IN SHARE ROW EXCLUSIVE MODE`, controle des doublons `lower(email)` (identifiants seulement), colonnes, index,
  declencheur `users_email_proof_reset` (la preuve d'adresse suit l'adresse : un changement de `lower(email)` remet `email_verified_at` a NULL sauf si la meme
  instruction pose une nouvelle preuve) et CHECK `users_email_proof_chk` (pas de preuve sans adresse).
- 027 : tables serveur `trial_grants`, `signup_requests`, `outbound_emails`, `account_purge_runs`, `account_purge_items` (CHECK : empreintes hex 64,
  statuts (dont `inconnu`) et langue des e-mails, motifs de purge dont `restaure` (compte restaure par le plan de retour : `exclu` / `restaure`, Q-ESSAI-23), `exclu` <=> motif). Une copie reprise de `rf_backup_trial` dont les CHECK sont plus anciens
  fait refuser le up.
- **Bases ayant deja execute l'ancien code (023, 024)** : `SELECT name FROM typeorm_migrations WHERE name ~ '176150000002[34]$'` ; si une ligne sort :
  1. `npm run migration:revert` avec l'ANCIEN code jusqu'a defaire 023 (le nouveau code ne sait pas defaire 023 et 024) ;
  2. puis `DROP TABLE rf_backup_trial.trial_grants, rf_backup_trial.signup_requests, rf_backup_trial.outbound_emails, rf_backup_trial.account_purge_runs, rf_backup_trial.account_purge_items;`
     (donnees d'essai jetables hors production ; ces copies ont les CHECK de l'ancienne 024 et le up 027 les refuserait). Garder `rf_backup_trial.users_email_verified`
     et `rf_backup_trial.subscriptions_trial_code` : 026 les reprend. Puis `npm run migration:run` avec le nouveau code. Ou recreer la base.
  Si le revert a ete fait avec la PREMIERE version de 023 (8793fa9, code du 5/12), `rf_backup_trial.users_email_verified` n'a pas de colonne `email` : 026 refuse
  (« users_email_verified sans colonne email (code du 5/12) : la supprimer ... »). La supprimer (`DROP TABLE rf_backup_trial.users_email_verified;`, preuve d'adresse
  de dev jetable), puis relancer. 026 refuse aussi, avec les identifiants, un abonnement `essai` sans `trial_code`.
  (Test : « recovery of a base that ran the OLD 024 » dans `test/signup-trial-migration.e2e-spec.ts`.)
- Regle de revue : seule la route qui consomme un jeton `email_verify` ou `password_reset` ecrit `users.email_verified_at` ; aucun autre code de `src` ne
  l'ecrit (test `src/database/email-proof-writers.spec.ts` : cible les ecritures, pas les lectures).
- Retour (down) : copie ou deplacement vers `rf_backup_trial`, jamais de DROP avec donnees ; les demandes d'inscription expirees sont supprimees
  avant la mise de cote. Un down refuse (rien modifie) si `rf_backup_trial` contient deja une copie qu'aucun up n'a reprise ; un up refuse si
  `public.<table>` existe deja. Aucune des deux ne remplace une copie en silence.
- **`outbound_emails.body` : jamais de secret** (code, lien). La colonne est NULLABLE ; les modeles porteurs de secret ne stockent pas leur corps.
  Conservation : 90 jours apres `queued_at` (avis de preavis de purge : 12 mois), puis purge (Q-ESSAI-22, PO 2026-12-08 ; mise en oeuvre : requests.md IN-01).

## Inscription du site (BE-MDP-07, D-13, ADR-018, ADR-020)

Code : `src/users/signup.{controller,service,dto}.ts`, `signup-limits.ts`, `trial-starter.ts`, `auth-emails.ts`, `legal-texts.ts`, `public-catalog.controller.ts`.
Contrats : `docs/contracts/auth-mot-de-passe.openapi.json` 0.2.0 et `inscription-essai.openapi.json` 0.4.0.

- **Parcours** : `register` (202 `lien_envoye`) -> e-mail avec `{PUBLIC_APP_URL}/compte/confirmer#t=<jeton>` -> `email/verify` (cree le compte, demarre
  l'essai, aucune session) -> `login`. Le numero n'est pas prouve : `users.phone_verified_at` reste nul, aucun SMS ne part.
- **Aucun oracle** : meme reponse (contenu, statut, duree) que le numero ou l'adresse existent ou non ; un numero deja pris ne se revele qu'au clic
  (409 SIGNUP-PHONE-TAKEN). Une adresse deja verifiee recoit `auth_account_exists` au lieu du lien.
- **Limites** (valeurs de `SIGNUP_LIMITS`, cles HMAC) : par identifiant (numero, tranche, adresse, domaine) -> 202 silencieux ; par IP, prefixe et budget
  d'e-mails du jour (`mail:budget:24h`, partage avec l'oubli et les renvois) -> 429 `SIGNUP-RATE`. `SIGNUP_EMAIL_DOMAIN_EXEMPT` (liste de domaines,
  defaut : grands fournisseurs) exempte le domaine de SIG-L07.
- **Essai** : port `TRIAL_STARTER` (`trial-starter.ts`), lie dans `UsersModule` (`modules.ts`) a `TrialService` de BB-01 (`useExisting`). Appele dans la transaction qui cree le
  compte (`email_verify`) et dans celle de `otp/verify` (`otp_verify`). Sans fournisseur (tests seulement) : compte cree, `essai_indisponible`. Tests : `test/trial-starter.e2e-spec.ts`.
  Les e2e du harnais `sec-paiement-boot` qui demarrent l'essai eux-memes passent `{ loginWithoutTrial: true }` (le login ne laisse alors aucun essai au compte qu'il cree).
  Echec de l'essai rattrape (`guardedTrial`, f-d : compte cree sans essai) : journalise et compte dans `rf_trial_failures_total{op,kind}` (kind = pepper, unavailable,
  unexpected ; `unexpected` est un bogue a investiguer, a alerter des la premiere occurrence).
- **`POST /v1/me/trial`** (BE-09, `me-trial.controller.ts`, `me-trial.service.ts`, regles pures `me-trial.ts`) : essai d'un compte deja inscrit, source `me_trial` ; 201 / 200
  idempotent / 409 `SIGNUP-TRIAL-USED` / 422 `TRIAL-UNAVAILABLE` (`details.reason`) / 500 sans poivre / 429 au-dela de 10 appels par heure et par compte. En ligne seulement.
  Tests : `me-trial.controller.spec.ts`, `test/me-trial.e2e-spec.ts`.
- **Textes legaux** : `legal-texts.ts` (donnees versionnees ; ajouter une version en tete de la liste d'un type). `text_version` inconnue : 422 `fields.consents`.
- **Numero non prouve** : un compte du site (`phone_verified_at` nul, `email_verified_at` pose) n'est pas connecte par un code (`otp/verify` et `confirmOtp` : 401
  « Code invalide » ; `otp/request` : code leurre) ; aucun SMS ni WhatsApp ne lui part (`MessagingService.send`, statut `ignore`, hors `otp_sms`). Q-BEMDP07-04, Q-BEMDP07-06.
- **Production** : l'inscription est refusee (422 `SIGNUP-LEGAL-DRAFT`) tant qu'un texte legal en vigueur est un brouillon (`legal-texts.ts`, champ `status`) ; le demarrage
  est refuse sans fournisseur `TRIAL_STARTER`. `AUTH_DEV_ECHO_LINKS` (dev_link) est refuse en production et doit etre coupe en recette.
- **Consentements** : `granted_at` est l'instant de la CONFIRMATION du lien (creation du compte), pas celui de l'envoi du formulaire ; la demande garde le choix 24 h au plus.
- **Tests** : `test/signup.e2e-spec.ts` (Postgres et Redis jetables : `TEST_DATABASE_URL`, `TEST_REDIS_URL`).
## Migration DI-03 : inscription par lien et mot de passe (028; D-13, ADR-018)
- 028 (`SignupPassword`, apres 027) : `signup_requests.password_hash` (nullable, CHECK de forme `$algo$...` comme `users_password_hash_format_ck`) ;
  `trial_grants.phone_hmac` et `email_hmac` nullables avec CHECK `trial_grants_one_fingerprint_chk` (`num_nonnulls >= 1`), CHECK de format et UNIQUE de 027 gardes
  (NULL n'entre jamais en conflit). Aucun nouvel index (`password_hash` n'est jamais une cle de filtre). Les colonnes de codes de 027 sont gardees (I-10).
- Retour (down) : refuse, rien modifie, si `rf_backup_password.signup_requests_password` ou `rf_backup_trial.trial_grants_partial` existe deja. Sinon copie des
  seules demandes VIVANTES (`expires_at > now()`, hache non nul) et des lignes partielles de `trial_grants` (`id`, `phone_was_null`, `email_was_null`), puis chaque
  empreinte manquante recoit une empreinte aleatoire propre a la ligne (64 hex, `encode(sha256(gen_random_uuid()::text::bytea), 'hex')` : aucune collision UNIQUE,
  aucun essai bloque), puis `SET NOT NULL`. Le up suivant remet les NULL et les haches pour les seuls `id` encore presents et supprime les copies.
- **Consigne de retour** : un down de 028 n'est sur qu'avec le retour du code d'avant BB-01 ; avec le code de BB-01, `startTrial` inserait des empreintes NULL et
  echouerait (NOT NULL). Ne jamais faire le down seul.
- Test : `test/signup-password-migration.e2e-spec.ts` (up/down/up deux cycles, demande vivante et expiree, lignes partielles, copie preexistante refusee, 23514).

## Exploitation de la vague 3 : migrations 031, 032, 033 et garde-fous (P1.4, revue A-02)
- Runbook : `docs/DEPLOIEMENT.md` 6.10 (ordre, verifications avant et apres, retours) et 6.11 (garde-fous). Rejoue sur base de test le 2026-12-09.
- **032 et BE-MDP-04bis dans la meme image** ; retour de 032 : API arretee, revert de 033 puis 032 avec l'image de la vague 3 (service `migrate`,
  compte proprietaire), puis l'image d'avant la vague 3. Ne jamais toucher `rf_backup_users.account_origin_site` ni son commentaire (date de la copie).
- **Avant le deploiement** : `global.core` 1.3.0 et 1.4.0 libres dans la base (source du depot : 1.4.0, gabarit `auth_password_changed` de BE-MDP-04bis).
- **`TRIAL_ENFORCEMENT` reste `off` en production** : l'API n'empeche plus `on` (couverture `READ_ONLY_COVERAGE` complete) ; `infra/deploy/infomaniak/check-env.sh`
  refuse `on` sans `TRIAL_ENFORCEMENT_ACCORD_PO` (accord ecrit du PO, apres les corrections de la revue globale de la vague 3 : sync MAJ-1/MAJ-2, avis MAJ-3,
  M-1 `/reminders/confirm`).
- **Preavis de purge** : aucun declencheur dans le code ; `accounts:purge-decouverte` = essai a blanc seulement (`TRIAL_GO_LIVE_AT` passe par `-e` a
  `docker compose run`). Les plafonds `PURGE_NOTICE_SMS_DAILY_CAP` / `PURGE_NOTICE_EMAIL_DAILY_CAP` cites par `PurgeNoticePass` ne sont lus nulle part (Q-OPS-V3-01).
- E-mails `trial_notice`, `read_only_notice`, `purge_notice_email` : flux Postmark des rappels (`infra/providers/modeles/postmark.json` 1.2.0).

## Changements de contrat

- 2026-11-30 (fix/P1-v7-audit-retention) — aucun changement d'API. Comportement : `DELETE /me` anonymise le compte a l'execution (apres 30 jours)
  au lieu de le garder avec telephone et nom ; journaux d'envoi anonymises a 24 mois (dossier GOV-07) au lieu de 3 ans.
- 2026-11-13 (fix/P1.2-pay-replay-first) — `POST /v1/subscriptions/checkout` : le rejeu d'un `id` (ou d'une Idempotency-Key)
  est repondu avant les controles du catalogue (formule ou moyen de paiement retire du pack : rejeu, plus 422). L'id du paiement
  d'un autre utilisateur repond `404 NOT_FOUND` (avant : `409 PAY-IDEMPOTENCY`) sauf pour un utilisateur qui peut lire ce
  paiement (co-gestionnaire de l'organisation payeuse, plateforme) : `409 PAY-IDEMPOTENCY`. Le 404 ne revele ni statut, ni
  reference, ni payeur ; l'existence d'un id connu reste perceptible, acceptable avec des UUID v4.
- 2026-11-13 (fix/P1.2-pay-open) — PAY-OPEN par payeur, PAY-RECENT et `confirm_repeat`, `resolve` / `reviewed`, `events`,
  devise du pack pays, limite du checkout par utilisateur : voir « Providers and simulators » ci-dessus.

## Known limitations

- Single-instance caches (resolved packs: 30 s TTL); the global throttler storage is in memory even with Redis (OTP limiter uses Redis).
- Pull cursor (RG-SYN-01, migration 013): `server_version` is bounded by the versions still held by transactions in flight (`rf_sync_safe_cursor()`). The first write of a transaction takes a shared advisory lock keyed by the last version handed out, then calls `nextval`; the function returns `min(last version, lowest locked key of this database)`. No session lock, a pull never blocks a writer, a cancelled statement leaves nothing behind. The invariant and its assumption (`sync_version_seq` CACHE 1, tested) are in the comment of the migration. A long write transaction (an import, a forgotten psql) holds the cursor of every device back: `DB_IDLE_IN_TX_TIMEOUT_MS` (default 60000) closes idle sessions of the API, gauge `rf_sync_cursor_lag` shows the retention, runbook `docs/DEPLOIEMENT.md` (« Curseur de synchro »). Advisory key space: version locks are SHARED locks with a bigint key (`objsubid = 1`); other uses must take exclusive locks or the two-int4 form. The `server_version` returned by push is not a pull cursor. Known limit: the published packs cache (`publishedPacks`, 30 s per instance) can delay a params entry, which `params_manifest` (complete at every pull) makes up for: « never skipped » holds for the synchronised tables, not for that cache.
- Same-day reminders are not yet grouped into one SMS (RG-NOT-02 grouping); quiet hours skip the whole run.
- Publishing a protocol does not proactively recompute existing reminders (they are recomputed at the next write on the subject).
- Telemetry is stored in PostgreSQL (no TimescaleDB); MQTT ingestion is out of scope (HTTP fallback only).
- `provisional_user_id` (OTP verify) is accepted but ignored: no account is merged without proof of possession (security review v5, B1). Invited or imported accounts are claimed by the OTP of their own number.
- Access matrix (PROVISIONAL, Q-SEC-02): `AccessService.canAccessFarm(user, farm, 'read' | 'write' | 'configure' | 'delete')` and `assertOrgManager(user, org, 'read' | 'write')`. `support` is read only; settings (`PUT /farms/:id/settings`) are for the owner and the org admin; the farm itself is deleted and moved (`organisation_id`) by its owner only; nobody grants, edits or removes a role above their own, and the last admin stays. `GET /organisations/:id/members` only returns user_id and phone to managers.

**OTP request budget (SEC-01 C01, BE-07).** `POST /auth/otp/request` sends a real SMS to any number of a served country, so it has a global
budget: `OTP_NEW_NUMBER_SMS_DAILY_CAP` (default 600/day, SIG-L20) counts the SMS sent to numbers WITHOUT an account; beyond it the answer stays
`{ sent: true }` with a stored decoy code and NO SMS (no enumeration). Existing accounts never use it. Per IP (IPv6 /64) and per prefix (IPv4 /24, IPv6 /48):
`OTP_REQ_PER_IP_1H/24H`, `OTP_REQ_PER_PREFIX_1H/24H` (10/30/60/300), 429 for everybody. Counters are atomic (Redis INCR; per-process memory without Redis).
Metrics `rf_otp_request_refusals_total{reason}`, `rf_otp_new_number_sms_total`, `rf_otp_new_number_budget_cap`; alerts `OtpNewNumberBudget80` (80 %) and
`OtpNewNumberBudgetExhausted`. Code: `src/users/otp-abuse.ts`. Table of limits: docs/security/modele-menace-inscription-purge.md (branch feat/P1.4-securite).

**Login codes by e-mail (decision PO 2026-12-06).** `POST /auth/otp/request {phone, channel: "email"}` sends the code to `users.email` of the
account of that number (`channel` defaults to `sms`). No active account, no valid address, no real e-mail adapter in production, or over `OTP_EMAIL_PER_1H/24H` (5/6 per address) = decoy code,
nothing sent, the same answer; never the SMS budget of numbers without an account; IP, prefix and per-number limits are shared by both channels.
Delivery through `EMAIL_PROVIDER` (`simulator` | `connector`: `routing.email` of the providers configuration, `connectors.<id>.email.send`, sender
`email.from` or `EMAIL_FROM`); reference model `infra/providers/modeles/postmark.json`. Journal `outbound_messages` (channel `email`, the account's
phone, never the address), addresses masked in logs (`s***@g***.com`). Addresses are given by `npm run accounts:set-email -- --phone ... --email ...
[--execute]` (`src/users/set-email.ts`, runbook docs/DEPLOIEMENT.md 8.1). Metrics `rf_email_sent_total{provider,status}`, `rf_otp_codes_total{channel,outcome}`.

**Password sign-in (D-13, ADR-020, phase 1: console).** `POST /auth/login {identifier, password}` (identifier = E.164 number OR e-mail address;
same answer as `/auth/otp/verify`), `POST /auth/password/forgot {identifier}` (202 identical in every case; the link goes by e-mail to the address of
an active account), `POST /auth/password/reset {token, password}`, `POST /me/password {current_password?, new_password}`; `GET /me` also returns
`has_password` and `phone_verified`. Code: `src/users/auth-password.service.ts` (flows), `password-hash.ts` (scrypt `$scrypt$v=1$ln=15,r=8,p=3$salt$hash`,
parameters read from the string, re-hash on login when `AUTH_SCRYPT_LN/P` change, `HashGate`: 2 concurrent computations + queue of 20, then 429 `AUTH-BUSY`),
`password-policy.ts` (8..128 code points after NFKC, no composition rule, `common-passwords.ts` = copy of `docs/contracts/mots-de-passe-courants.json`
checked for equality by `password-policy.spec.ts`, refused: the number, the address), `auth-limits.ts` (AUTH-L01..L09, Redis keys = HMAC of the normalised
identifier, never depending on the existence of the account; lock 15/30/60 min at most; a reset starts a new "epoch" that clears L01/L02),
`link-tokens.ts` (32 random bytes base64url, stored SHA-256, single use by `UPDATE ... RETURNING`, 60 min by e-mail, link `PUBLIC_APP_URL` + page + `#t=`).
A password change or reset sets `users.password_changed_at`, revokes every refresh token and the other reset links; the guard (`common/auth.ts`)
refuses (401) an access token whose `iat` precedes it. The token of a login carries `auth_time` (used by `/me/password` for the first password of an old
code account: login of less than 15 min). `OTP_EMAIL_ENABLED=false` turns the e-mail channel of the codes into decoys. Operations command
`npm run accounts:password-link -- (--phone ... | --email ...) [--ttl-min 30] [--execute --operator <name>]` (`src/users/password-link.ts`, runbook
docs/DEPLOIEMENT.md 8.2). Migration `1761500000025-PasswordAuth` (depends on the schema of `main` only, reversible without loss through `rf_backup_password`).
Not in this phase: `register`, `email/verify`, `email/resend` (phase 2), `me/email`, `DELETE /me {password}` (phase 3).

**Releasing a number held by a site account (BE-16, D-15 Q-SEC05-01).** `npm run accounts:release-phone -- --phone <+E.164> [--execute --operator <name>
--ticket <support reference>]` (`src/users/release-phone.ts`, script `src/scripts/release-phone.ts`, production `docker compose exec api node
dist/scripts/release-phone.js ...`; contract `auth-mot-de-passe` `x-operations['accounts:release-phone']`). Dry run by default (account id, number and
address masked, origin, proofs, creation date, codes that would be deleted). Only a site account whose number is not proven (`SITE_ACCOUNT_SQL`), active or
whose deletion is pending; otherwise refused with its reason (`hors_site`, `phone_proven`, `no_account`), nothing written. `--execute` (operator and ticket
required, neither may contain the number): one transaction (`FOR UPDATE`, `users.phone = 'libere:' || id` under the site-account predicate, `otp_codes` of
the number deleted, one `audit_log` line `{field: phone, action: phone_released, source, operator, ticket}` without the number); no session, link, data or
trial fingerprint touched. After the COMMIT: the Redis code counters of the number are ALWAYS reset (`otp:req|reqday|verday|fail|lvl|lock:<number>`,
`KvService` alone; output « compteurs de code remis a zero » or what is left to do), then, for a PROVEN address only, e-mail `auth_phone_released`
(`x-emails`) through `MessagingService` (application context started only then; journal `recipient_phone = '-'`; production without the e-mail
connector: nothing leaves). `accounts:password-link --attest-phone` refuses an account whose `users.phone` is not E.164. A second run finds no account (`no_account`, exit 2). Exit codes: 0, 64 usage, 2 refused,
1 error. The proof of possession of the number is checked by the support before (runbook OPS-06, DEPLOIEMENT.md).

**Accepted risk (OTP lock hijack).** The per-number OTP lock (5 wrong codes: 15 min, 1 h, 24 h) lets a third party who knows a number lock that account by sending wrong codes (targeted denial of service). Proposed mitigation, not coded: lock per number AND per device/IP, and a simple challenge (CAPTCHA/question) on USSD before the 24 h step. Locks are logged (`OTP verrouille`); administration can release an account. See ADR-012.

## Droits, essai et lecture seule (P1.4 vague 2, BB-01 a BB-03, ADR-018, D-11)
- **`EntitlementsService`** (`src/billing/entitlements.service.ts`) : `forUser` / `forFarm` / `forOrganisation` rendent la vue `EntitlementsView` du contrat
  `docs/contracts/inscription-essai.openapi.json` (GET `/v1/me`, GET `/v1/subscriptions/current`), calculee par le moteur `src/params/engine/entitlements.ts`
  (memes vecteurs que le mobile). `writeVerdict` decide une ecriture (annexe C), avec un cache de 60 s par compte, invalide par `invalidate(type, id)`.
- **`TRIAL_ENFORCEMENT`** (`off` par defaut) : `off` calcule les droits sans rien bloquer ; un compte sans droit reste `gratuit` (comportement inchange pour les
  anciennes applications et le mobile v2, qui lit `status = gratuit` ou `enforcement = off` comme « jamais lecture seule »). `on` : fin d'essai = lecture seule.
- **`TrialService.startTrial(user, source, manager, now?)`** (`src/billing/trial.service.ts`) : seul chemin qui ecrit un essai. A appeler DANS la transaction
  qui cree le compte ou confirme l'adresse ; sources `email_verify`, `otp_verify`, `me_trial` ; ne leve jamais pour un refus. `user = { id, phone, email?, country }`.
  Seuls les identifiants prouves (`phone_verified_at`, `email_verified_at`) donnent une empreinte HMAC (poivre `TRIAL_HASH_PEPPER`, voir `trial-fingerprints.ts`).
- **Lecture seule** (`src/billing/read-only/`) : `ReadOnlyGuard` global, enregistre apres `AuthGuard` dans `app.module.ts`. Refus par defaut de toute ecriture
  authentifiee ; exceptions = `read-only.constants.ts` (`ALLOWED_WRITES`, `SERVICE_LEVEL`, `OUT_OF_POLICY_PREFIXES`), comparees a `openapi.json` et au contrat par
  `read-only.contract.spec.ts`. Les services sans utilisateur HTTP (USSD, SMS entrants, `/sync/push`) appellent `ReadOnlyPolicy.assertWritable(ferme, action)` ou `decide(...)`.
  Tests : `test/entitlements-v2.e2e-spec.ts`, `test/read-only.e2e-spec.ts`, `test/billing-trial.e2e-spec.ts` (+ `test/entitlements-v2-028.e2e-spec.ts`, migration 028).
