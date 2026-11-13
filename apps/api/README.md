# RecallFarm API (`apps/api`)

NestJS 10 · TypeScript strict · TypeORM 0.3 + PostgreSQL 16 · Redis optional · base path **`/v1`**, port **3000**.
Contract: `docs/MVP-SCOPE.md` §4 (+ dossier v2.2 `05`). OpenAPI 3.1: `GET /v1/docs` (UI), `GET /v1/openapi.json`, exported to `openapi.json`.

## Run locally

```bash
cp .env.example .env            # optional: every variable has a dev default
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
| `test:e2e` | Supertest pilot journey on `TEST_DATABASE_URL` (schema reset + migrations + seed — **destructive**) |
| `migration:run` / `migration:revert` | TypeORM migrations (hand-written, `synchronize` is off) |
| `seed` | demo seed (packs signed, accounts, Marthe's farm, coop with 12 weeks of history) |
| `simulate:iot` | posts telemetry for the demo farm (`API_URL`, `INTERVAL_S`) |
| `openapi` | writes `openapi.json` without a database (deterministic) |
| `lint` | ESLint |

Docker: `docker build -f apps/api/Dockerfile .` from the repo root. Entrypoint: migrations → seed if `SEED_ON_START=true` → `node dist/main.js`;
non-root user, healthcheck `wget /v1/health`, volumes `/app/keys` (Ed25519 key pair, generated on first start) and `/app/var` (exports).

## Environment

See `.env.example` (every variable documented). Required in production: `JWT_ACCESS_SECRET`, `JWT_REFRESH_SECRET`, `PAYMENT_WEBHOOK_SECRET`.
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
| `billing` | plans from packs, checkout, payments, HMAC webhook, subscriptions, signed entitlements (JWS EdDSA) |
| `notifications` | scheduler (J-7/J-1/J/J+3, quiet hours, daily SMS cap, monthly quota), `outbound_messages`, inbound SMS/USSD, `/admin/messages` |
| `sync` | `POST /sync/push` (idempotent by `(id, client_rev)`, field-level LWW, daily-log merge), `GET /sync/pull` (global `sync_version`) |
| `imports-exports`, `misc`, `dev` | CSV import/commit, CSV exports, analytics, feature flags, leads, `/health`, `/ready`, dev helpers |

## Providers and simulators

- **SMS** `SMS_PROVIDER=simulator` stores messages (readable at `/v1/dev/outbox`); `http` posts `{from,to,text}` to `SMS_HTTP_URL`;
  `connector` uses any aggregator described in JSON (`PROVIDERS_CONFIG_FILE`, ADR-002, `infra/providers/README.md`).
- **Connectors** `src/connectors/`: declarative SMS / WhatsApp / USSD / mobile-money aggregators; callbacks on
  `/v1/connectors/:name/{sms,dlr,ussd,payment}` (`sms` and `dlr` also as GET; `dlr?channel=whatsapp`);
  `GET /v1/admin/connectors`, `POST /v1/admin/connectors/:name/test-sms`.
- **USSD sessions** (`src/connectors/ussd.ts`, `notifications/ussd-session.service.ts`): cumulative or last-input mode,
  state in Redis (`REDIS_URL`) or the `ussd_sessions` table (180 s), screens paged at 160 characters ("0. Suite").
- **Payment operations** (`billing/payment-ops.service.ts`, `payments.scheduler.ts`): status queries for pending payments
  (capped exponential backoff, then `a_verifier`), refunds (`POST /v1/admin/payments/:id/refund`, `audit_log`), daily
  reconciliation (`/v1/admin/payments/reconciliations`). Checkout is idempotent (`id` from the client or `Idempotency-Key`).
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
- Reminder `status` is the stored status (`a_venir|envoye|confirme|manque|annule|clos`); `timing` adds the engine status
  (`en_retard|aujourdhui|a_venir`). Filters accept both, comma-separated.
- Sync pull returns raw table rows in `data` (column names of dossier 03, money as `*_minor` + `currency`); push accepts the REST shapes
  (`unit_price`, `amount`, `cost`, `unit_cost`) or the column shapes. Derived fields (`current_count`, `amount`, `rabies_*`) are ignored.
- **Sync performance (P0.1)**. `POST /sync/push` accepts `Content-Encoding: gzip` (or deflate; 2 MB limit applied after inflating; corrupt body = 422,
  unknown encoding = 415, oversize = 413). Pushes are strictly sequential (no concurrent lanes: writes of one entity read other entities,
  e.g. RG-VEN-02 reads health events). Per change: one lease check, the application by the owning service, one read of the row, one receipt.
  - **What is grouped (safe)**: the caller's receipts of a segment of 50 changes are read with one query; `access.farm` / farm overrides are
    memoised for the duration of the push (`common/request-memo.ts`, deep copies). **What is not grouped**: each change is acknowledged by its own
    receipt right after it is applied (window "applied without receipt" = one change, like on main), because the services write without a
    shared transaction. A change replayed after an interruption is therefore applied again at most once more (see Q-SYNC-01 in
    `docs/plan/questions.md`: a journal merge interrupted between its write and its receipt can be merged twice, proved by a known-red `it.failing`).
  - **One push at a time per `(user, device)`** by a lease in `sync_push_locks` (`SYNC_LEASE_MS`, default 120 s; extended before every change; released at
    the end; expires by itself if the process dies). No database connection is held while a push runs. A second push of the same device is answered at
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
    `SYNC_BENCH_MAX_MS_200` adds a time ceiling. TypeORM pitfall: `query()` of an `UPDATE`/`DELETE ... RETURNING` resolves to `[rows, rowCount]` (never empty),
    read the rows through `WITH x AS (UPDATE ... RETURNING ...) SELECT ... FROM x`.
- **Migration `SyncPushLocks` down (runbook)**: it keeps one receipt per `(entity_id, client_rev)` and prints
  `[SyncPushLocks.down] N duplicate sync_receipts removed`. Those are replay receipts of a second device; after the down, a replay of such a
  change is treated as a new change (field-level merge), never lost. Check N in the migration log before a rollback in production.
- Signatures: pack `hash` = sha256 hex of canonical JSON (sorted keys, no spaces), `signature` = Ed25519 base64url of the UTF-8 `hash`;
  certificate QR = `base64url(json) + "." + base64url(Ed25519(base64url(json)))`; `GET /v1/params/public-key` → `{public_key (raw base64), jwk, pem}`.
- `round(x, n)`: half away from zero after normalising `x·10ⁿ` to 15 significant digits (same as the Dart engine).

## Known limitations

- Single-instance caches (resolved packs: 30 s TTL); the global throttler storage is in memory even with Redis (OTP limiter uses Redis).
- Pull ordering relies on a sequence: a long concurrent transaction may commit a lower `sync_version` after a pull (rare; clients re-pull).
- Same-day reminders are not yet grouped into one SMS (RG-NOT-02 grouping); quiet hours skip the whole run.
- Publishing a protocol does not proactively recompute existing reminders (they are recomputed at the next write on the subject).
- Telemetry is stored in PostgreSQL (no TimescaleDB); MQTT ingestion is out of scope (HTTP fallback only).
- `provisional_user_id` (OTP verify) and `otp_code` (DELETE /me) are accepted but not used yet.
