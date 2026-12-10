# RecallFarm web

Public site (`/`), certificate check (`/verifier`), organisation admin console (`/admin/*`) and the
parametrisation studio (`/admin/studio/*`). React 18, Vite 5, TypeScript strict, react-router 7,
TanStack Query 5, plain CSS (no UI kit, no chart library), PWA for the admin.

Contract: `docs/MVP-SCOPE.md` §4–§5. Designs reproduced: `docs/design/{Main,Admin,Studio}.dc.html`.

## Quick start

```bash
cd apps/web
npm ci
npm run dev:mock       # http://localhost:5173 — every screen works without the API (fixtures)
npm run dev            # same, but /v1 is proxied to the API (VITE_API_PROXY, default http://localhost:3000)
```

Demo accounts (mock mode, and the API seed): the OTP code is shown on the login screen (`dev_code`).

| Phone | Who | What to look at |
|---|---|---|
| +237 6 90 00 00 02 | Aïcha Nana, admin of « Coop. avicole du Centre » | dashboard, farms, reminders, alerts, subscription, imports, users |
| +237 6 90 00 00 03 | Jean-Marc, `param_author` | studio: edit the `filiere.porcin` 2.0.0 draft, request review, try to publish (four-eyes error) |
| +237 6 90 00 00 04 | Dr Mbarga, reviewer and publisher | studio: approve, then publish 10 / 50 / 100 % |

Mock mode tips: the mobile-money simulator confirms after ~6 s; a number ending in `99` is refused,
one ending in `98` never answers (shows the 2-minute timeout). `/verifier` has a sample certificate button.

## Scripts

| Script | Does |
|---|---|
| `npm run dev` / `dev:mock` | Vite dev server (API proxy / fixtures) |
| `npm run build` | `tsc -b` (strict, zero errors) then production build to `dist/` (fixtures excluded) |
| `npm run build:mock` | production build with fixtures to `dist-mock/` (demos, screenshots) |
| `npm run preview` / `preview:mock` | serve `dist/` / `dist-mock/` on :4173 |
| `npm test` | Vitest (non-interactive): expression vectors, API client, form renderer, pages |
| `npm run lint` | ESLint (typescript-eslint, react-hooks, jsx-a11y), zero warnings |
| `node scripts/screenshots.cjs <out> [designOut]` | Playwright screenshots of the mock preview (and of the design files) |
| `node scripts/gen-assets.cjs` | regenerates PNG icons and `og-image.png` from the logo |

## Environment variables (build time)

| Variable | Default | Role |
|---|---|---|
| `VITE_MOCK` | `0` | `1` = answer every `/v1` call from in-browser fixtures (`src/mocks`, loaded by dynamic import only in this mode) |
| `VITE_API_PROXY` | `http://localhost:3000` | dev only: target of the Vite proxy for `/v1` |
| `VITE_PUBLIC_URL` | `https://recallfarm.app` | canonical and Open Graph URLs in `index.html` |

The app always calls the API with relative URLs (`/v1/...`): same origin behind the gateway.

## Docker

```bash
docker build -f apps/web/Dockerfile -t recallfarm/web .   # context = repo root
```

Multi-stage: `node:22-alpine` build → `nginxinc/nginx-unprivileged:1.27-alpine` (uid 101, port 8080).
`nginx.conf`: SPA fallback, gzip, one-year cache for hashed `/assets/`, no-cache for `index.html` and
`sw.js`, CSP and security headers, `/healthz`, `/v1/` answers 404 (the gateway proxies it to the API).

## Structure

```
src/
  api/          types.ts (contract), client.ts (errors, 401 → refresh → retry once), session.ts, endpoints.ts
  admin/        auth (OTP session, guard), Shell (gradient header + tile sidebar), pages/*
  studio/       StudioShell, Catalogue (S01), Workspace (S02/S03/S04/S07: protocol editor, frise, diff,
                validation circuit, test vectors, mobile form preview)
  pages/public/ Home (Main.dc.html), Verify (/verifier), NotFound
  components/   charts.tsx (SVG line chart, hex coverage map, frise, sparkline, gauge), FormRenderer.tsx,
                ui.tsx (skeletons, empty/error states, dialog, toasts), icons, logo
  lib/          expr.ts (CEL subset, packages/params/EXPRESSIONS.md), format.ts (fr-FR), plans.ts
  mocks/        dev/test fixtures (design data) and a mock transport mirroring the API contract
  styles/       tokens.css (every design token), base, site, admin, studio
```

Accessibility: skip links, visible focus, labelled controls, focus-trapped dialogs (Esc closes),
keyboard menus, `aria-live` for async results, `prefers-reduced-motion`, data tables behind the charts.

## Verified against the real API (apps/api)

The production build was walked through with Playwright behind a gateway serving `dist/` and proxying `/v1`
(dashboard, farms, farm detail, reminders confirm/snooze, alerts, surveillance, checkout, CSV import/export,
invitations, studio as author/reviewer, `/verifier` with a real signed payload, pricing from `/plans`).
Adaptations made for the real shapes: reminder `timing` (engine status) shown instead of the stored `status`;
farm `locality`; `/alerts?organisation_id=`; `/studio/versions/:id/test` returns `passed` as a boolean;
simulation offsets read from `events[].notifications`; inherited labels fetched with
`/params/packs/:code/versions/:version`; axial hex coordinates of the coverage map laid out as a honeycomb.

## Site public : essai, inscription, connexion (P1.4, D-13)
Routes `/inscription`, `/compte/confirmer` (jeton dans `#t=`, efface, aucune session), `/connexion`, `/mot-de-passe-oublie`. Jetons de connexion en memoire seulement (`api/signup.ts`) ; seul `lib/resetOrigin.ts` ecrit en localStorage (le mot « site »). Mocks : `src/mocks/signup.ts` (mode `VITE_MOCK=1` et tests, jamais dans le build de production). Parcours Playwright : `npm run build:mock`, `npx vite preview --outDir dist-mock --port 4173`, puis `BASE_URL=http://localhost:4173 npx playwright test e2e/inscription.spec.ts`. Attention : `.link-btn` (styles/base.css, 44 px) est partage avec la console (`/admin/login`, `/admin/mot-de-passe-oublie`) et `/compte/nouveau-mot-de-passe`.

## Payments (P1.1 / P1.2)

- **Money**: integer in the ISO 4217 minor unit + the currency received from the API, formatted by
  `money(amountMinor, currency)` (`Intl.NumberFormat`, exponent and label from the platform). No default
  currency, no hard-coded « FCFA »; `src/lib/no-hardcoded-currency.test.ts` fails when one appears in `src/`
  (mocks and tests excluded). Prices come from `GET /plans` only (no fallback amounts).
- **Checkout** (`Subscriptions.tsx`): sends `id` = client-made UUID v4 (`newPaymentId`). The same id is kept for any retry
  of the same payment (network error, double tap); a new id is taken after an explicit refusal (`PAY-INIT`, the server
  would replay the same refusal) or when phone/method change (`409 PAY-IDEMPOTENCY`).
  `PAY-PENDING` never re-sends: « Paiement en cours de vérification », the payment is polled. Statuses handled:
  `initie, en_attente, a_verifier, confirme, echoue, remboursement_en_cours, rembourse` (`lib/payment.ts`).
- **Payment tracking** (`admin/paymentTracker.tsx`, mounted in `AdminApp`): one attempt per **paying account** (the active
  organisation, otherwise the user: same rule as the server guard `PAY-OPEN`), followed app-wide (the « Paiement reçu » toast
  arrives on any page). While the outcome is open the attempt is kept so that closing, reloading or navigating never
  creates a 2nd payment; `a_verifier` / `remboursement_en_cours` are followed with a back-off (15 s, 60 s, 5 min counted from
  entering review), no background polling past 2 min; 403/404 stop the tracking. Switching organisation shows the other
  payer's attempt (kept under its own key); its announcement resumes when you switch back.
  - **What is stored, and why**: `localStorage` `rf.payment.v1.<userId>.<payerId>` (the payer id is in the key, not in the
    value) holds only non-personal data (`id, ownerId, paymentId, plan, planName, period, method, amount, sentAt, unsent,
    unknown, existing, subSnap, subKnown`, masked phone `••••••11`; no phone number). The full request body (needed by
    « Réessayer » with the same id) lives in `sessionStorage` `rf.payment.body.v1.<userId>.<payerId>` only. All `rf.payment.*`
    keys are purged on sign-out and on session expiry. Other tabs are followed through the `storage` event; an empty event
    never clears a tracked payment (it re-queries it and lets the normal flow conclude), and an attempt cleared elsewhere is
    never rewritten. A response arriving after a sign-out, an account/payer switch, an abandon or a replaced attempt is
    ignored (`ownerId`, `payerId`, attempt `id`). Storage errors only log a `console.warn`; tracking stays in memory.
  - `409 PAY-OPEN` (`details: { payment_id, status, plan }`): the account already has an open payment, whatever the plan;
    the screen says so with that plan and follows it, the announcement names `details.plan`.
  - `409 PAY-RETRY`: another payment of this payer just finished. Never a plain refusal: the screen shows a dedicated text, the
    subscription is reloaded and « Payer » stays disabled until it is back (same check as after an abandon).
  - `409 PAY-RECENT` (`details: { payment_id, plan, paid_at }`): a payment of this payer was confirmed a few minutes ago. A
    dedicated screen says « Vous venez de payer la formule X il y a N min » with the time (country time zone when the API
    exposes `timezone` in `/plans`, otherwise the device's), the subscription is reloaded, nothing is ever re-sent
    automatically. « Garder ma formule » sends nothing; « Payer quand même » re-sends the SAME checkout (same id, same body)
    with `confirm_repeat: <details.payment_id>`. A 2nd `PAY-RECENT` with another `payment_id` shows the screen again with
    the new payment.
    « Payer quand même » is also gated on the subscription being reloaded, and the recent screen stays displayed (busy,
    « Envoi… ») while it is sent. `confirm_repeat` must be a UUID: a `PAY-RECENT` whose `payment_id` is not one is treated like
    `PAY-RETRY`. « Il y a N min » is whole minutes, refreshed every minute, corrected by the `Date` header of the 409 when the
    device clock is off. The screen is dropped (and the subscription reloaded) once the server window is over: 30 min,
    mirror of the default `PAYMENT_RECENT_GUARD_MIN` (not exposed by the API). `confirm_repeat` lives in memory only: « Réessayer »
    in the same tab re-sends it, after a reload the re-send goes without it and the server answers `PAY-RECENT` again or replays.
  - **Payer is gated on the subscription**: « Payer » and the plan buttons stay disabled until `GET /subscriptions/current`
    (always called with the active payer's `account_type` / `account_id`: the server would otherwise pick the first
    administered organisation) succeeded and is not refetching. If it fails: « Vérification impossible » + « Réessayer la
    vérification », never an enabled « Payer ». The result of a post-abandon / `PAY-RETRY` check is attached to the account, the
    payer and a generation counter: it is ignored (no toast) after a sign-out, an expiry or a switch.
  - `unsent` (network, 5xx, timeout): no new checkout for any plan; only « Réessayer » (same id, same body; each retry refreshes
    `sentAt` so other tabs see an active send). « Abandonner » after 3 failed retries, or when the body is gone (another tab) and
    the last send is older than 2 min (before that: « peut-être en cours d'envoi dans un autre onglet »).
  - **Assumed limit**: `PAY-OPEN` covers a payment that is still open, **not one that was already confirmed**. So an
    abandon (here or in another tab) and a `PAY-RETRY` never promise anything: they reload the subscription, say whether it
    changed since the send (`subSnap`, `subKnown`) and ask the farmer to check the current plan before paying again.
  - No server error text is shown in the checkout: known rules and a generic message are translated (`lib/i18n-payments.ts`).
- **Administration** (`/admin/paiements`, `pages/Payments.tsx`): list filtered by status, detail with history, « Interroger »
  (`ops`), « Rembourser » with a reason (`platform_admin` only), daily reconciliation reports and manual run
  (`platform_admin`). Rights mirror `admin-payments.controller.ts` (`paymentRights`). Texts: `lib/i18n-payments.ts` (fr + en keys).
- **Payment aggregators** (ADR-017, fragment `docs/contracts/paiement-agregateurs.openapi.json` **0.6.1**, task A-02;
  `/admin/agregateurs`, `/admin/routage`, `/admin/notifications`): list (file connectors are read-only rows: badge, no link, no
  action; an admin row that replaces one says `masks_file_connector`), page (write-only secrets, versions with four eyes, tests,
  journal), **creation from a template** (`CreateAggregator.tsx`: only parameters are typed; 409 `PAY-AGG-CODE` `reason: base`
  shows the error on the code field, `reason: fichier` asks to confirm the replacement of the file connector then resends the
  same request with `mask_file_connector: true`), **routing by country and method** (`pages/PaymentRouting.tsx`: **priority 1 =
  highest, goes first**, rows sorted by increasing priority, weight, active; countries and methods are chosen in `countries`
  (labels of the pack, « Tous les pays » = null); the file routing (`file_routing`, masked rows flagged) is a read-only table shown
  when `source = fichier`; coverage losses use the contract rule (only when the database has no active route; non-masked file
  routes x countries; keys `COUNTRY:method`, never `*`; sent as is in `accept_uncovered`; after a 422 `details.uncovered` is
  authoritative); `warnings` are structured (`RoutingWarningView`), one fr/en text per code, `message` as fallback; routing journal
  from `GET /admin/payment-routing/journal`), **global stop / resume**, per-aggregator stop, **admin notifications** (header badge
  polled every 60 s with `limit=1` while the tab is visible, list page, mark read by ids or all), **« Remboursement manuel »** and
  « Rembourser » (both with « Garder l'abonnement » = `keep_subscription` + mandatory `keep_reason`; the payment detail shows
  `subscription_effect`) and **tests** (`paiement_plafonne` hidden for `ops`; 429 `PAY-AGG-TEST-RATE` blocks the buttons for the
  `Retry-After` delay; `PAY-AGG-TEST-KIND` / `redirection` explained). **No automatic fallback** (Q-PAY-18). The web does **not**
  send `X-RF-Client-Capabilities` (Q-PAY-33) until Q-WEB-PAY-05 (card checkout on the site) is delivered; a test asserts it.
  Rights: `aggregatorRights` (read: `platform_admin` + `ops`; write: `platform_admin`; `support` and no role: nothing).
  Texts: `admin/aggregators/*i18n*.ts` (fr + en, same keys, enforced by a test). No country, currency or amount is written in the
  screens (mocks excluded, and never in the production bundle). The mock (`src/mocks/aggregators.ts`) follows the fragment: file
  routing, packs, `PAY-ROUTE-COVERAGE` rule, 5 tests/min with `Retry-After`, notifications per recipient; `resetAggregators('fichier')`
  starts with no route in the database.
- **Tests**: vitest + testing-library for every screen and state (loading, empty, error, forbidden); axe-core on each screen
  (`src/test/a11y.ts`, ADR-005); Playwright `e2e/admin-paiements.spec.ts` against the mock build
  (`SHOT_DIR=<dir>` saves screenshots).

## Studio : metadonnees, forcage et filieres (R-SPEC-10, Q-PAR-SPEC-01)

- Section `Metadonnees` du studio (packs filiere et pays) : `speculations` (liste ordonnee, la premiere est canonique),
  `entities` (type, espece parmi les `species_profile` de la pile, maladie et duree de validite), `timezone` pour un pays.
  Enregistrement par `PATCH /studio/versions/:id` (contenu complet) ; erreurs et avertissements de ENGINES.md §4.5 affiches.
- Nouveau brouillon : numero facultatif, propose par le serveur au-dessus de la base et de la source du depot.
- Forcage du retrait d'entite (publication et retour arriere) : case + motif (10 a 1000 caracteres, `force_entities`) ;
  l'ecran de relecture affiche `force_request` (motif, sujets par type, demandeur, date) avant « Approuver ».
- Filtres du tableau de bord : `GET /params/resolved` (`entities`) puis alias canonique du pack ; la maladie n'est jamais envoyee
  (defaut cote serveur). Le serveur simule lit ses filieres des packs (`src/mocks/filieres.ts`).
- Les textes passent par `lib/i18n.ts` (`lib/i18n-studio.ts`, fr et en) ; le libelle d'une maladie vient de l'i18n des packs (`lib/labels.ts`).
- Hors perimetre : types de production par defaut (`FarmDetail`, `Workspace`) = Q-PAR-SPEC-02.

## Studio des parcours (WEB-PARC-01, D-17)

Console des parcours d'elevage sous `/admin/studio/parcours` (liste), `/p/:id` (ouvre la version en cours), `/v/:versionId/:section` (editeur : `general`, `phases`, `taches`, `sanitaire`, `alimentation`, `biosecurite`, `normes`, `seuils`, `objectifs`, `budget`, `parametres`, `sources` ; outils : `relecture`, `versions`, `historique`, `simulation`) et `/structure` (derivation et verrous).

- Contrat : `docs/contracts/parcours.openapi.json` 0.2.x ; types et appels dans `src/api/parcours.ts` ; `src/api/parcours.contract.test.ts` compare listes fermees, cles du document, chemins et textes au contrat et au schema.
- Mock (mode `VITE_MOCK=1` et tests) : `src/mocks/parcours.ts` rejoue machine d'etats, quatre yeux, empreinte et marques « a valider » ; jamais dans le bundle de production. Un expert y est un utilisateur `param_reviewer` (`u-mbarga`), un auteur `param_author` (`u-jeanmarc`), un administrateur de Structure `u-aicha`.
- Enregistrement : PATCH du document complet avec `expected_content_hash` (500 ms apres la derniere frappe) ; 409 `PARC-EMPREINTE` -> « Ce brouillon a changé… » ; les droits reels viennent de `allowed_actions`, le serveur revalide toujours.
- Securite : textes rendus en texte brut (jamais `dangerouslySetInnerHTML`), liens de sources en https seulement, marques « a valider » non effacables par l'auteur, montants en entiers d'unite mineure + devise lue des donnees (jamais « FCFA » en dur : `lib/no-hardcoded-currency.test.ts`).
- Textes : `src/studio/parcours/i18n.ts` (cles `parc.*`, FR et EN).

## API assumptions beyond MVP-SCOPE.md

Typed in `src/api/types.ts` (marked ASSUMPTION) and mirrored by `src/mocks/server.ts`:

- `GET /organisations/:id` → `{ plan, farmers_count }` for the sidebar card.
- Dashboard: `confirmed_rate` / `target_rate` / `avg_mortality_pct` in percent (ratios 0..1 also accepted);
  optional `kpis.mortality_threshold_pct`, `coverage.window_days`, `coverage.cells[].q,r,farms` (hex position),
  `todo[].farm_id`, `todo[].severity ∈ critique|elevee|info`, `pending_change: {summary, reviewer_name}`.
- `GET /organisations/:id/farms` items add `owner_name, owner_phone, has_smartphone, last_sync_at,
  open_reminders, overdue_reminders, open_alerts`.
- `GET /organisations/:id/reminders` and `/reminders`: `status` accepts a comma list; items carry
  `farm_name, subject_ref, label`; statuses include engine-derived `en_retard`, `aujourdhui`, `a_venir`.
- `GET /alerts` without `farm_id` is scoped to the caller's organisation; items carry `farm_name, title, message`.
- `GET /farms/:id/kpis` → `{ period, kpis:[{code,label,value,unit,status:'ok'|'amber'|'red',subject_name}], margin:{month,revenue,expenses,margin} }`.
- `GET /farms/:id/daily-logs` items carry `subject_name`; `?limit=` honoured.
- `GET /plans` → `{data:[{code,name,rank,features,quotas,price:{monthly:Money|null,yearly:Money|null,from?}|null}]}`
  (flat `monthly_minor`/`yearly_minor` also accepted; `price: null` = « sur devis »).
- `GET /payments/:id` statuses: `initie | en_attente | confirme | echoue | rembourse` (enum of dossier 03).
- `GET /subscriptions/current` → `{plan, period, status, started_at, expires_at, grace_until, account_type}`.
- `POST /imports` multipart (`file`, `kind=farmers`, `organisation_id`) → adds `preview` (parsed rows) and
  `total_rows`; error `row` numbers are file line numbers (header = 1). `POST /imports/:id/commit` → `{created, updated, skipped}`.
- `POST /exports {kind, scope, period: '7d'|'30d'|'90d'|'365d', organisation_id}` → `text/csv` with `Content-Disposition`.
- Members: `{id, user_id, name, phone, role, status, joined_at, last_seen_at}`; `POST` accepts `name`.
- `GET /certificates/verify` may add `reason` when `valid: false`; malformed payload → 422 `VALIDATION_ERROR`.
- Studio: `GET /studio/versions/:id` (not listed in MVP-SCOPE) returns the version **with** `content`,
  `author_id, author_name, reviews[], rollout_pct, assigned_reviewer_name?`; `GET /studio/packs` rows
  `{code, level, title, published_version, draft:{id,version,status}|null, requires, adoption_farms, updated_at}`;
  diff `{base_version, changes:[{op:add|remove|change, path, before?, after?}], major, impact:{subjects_recomputed}}`;
  simulation `{events:[{step,label,offset_days,due_date,kind:vaccin|soin|jalon,conditional,after_step}], reminder_offsets, withdrawal_applied}`;
  test run `{passed, total, results:[{name, ok, message?}]}`; validate errors use paths `objects[i].steps[j].field`.
  Four-eyes violations (review or publish by the author) → 422 `BUSINESS_RULE` with `details.rule = "RG-PAR-04"`;
  version statuses `brouillon → en_revue → teste (approved) → publie`.
- Protocol steps may carry `label, short_label, type: vaccin|soin, condition (CEL), after_step` and
  `override.offset_days {policy:'bornee', min, max}` (country bounds); protocols may carry `title, validator, end:{label, offset_days}, withdrawal_meat`.

## Parcours : attestations d'expert et vue Structure (WEB-PARC-02, D-17)
- `/admin/experts` (`src/admin/experts/`) : attestations d'expert, reservees a `platform_admin` (C09). Le numero du justificatif est en
  ecriture seule : champ masque, jamais relu ni affiche.
- `/admin/parcours` (`src/org/parcours/`) : vue Structure (C10) : verrous (`param_locks` d'une surcharge, resserrer seulement),
  apport agrege et ajustements des membres. Une cellule masquee (moins de 5 fermes) ne rend aucun nom ni valeur ; `logic.ts`
  (`isPublished`, `isAggregatePublished`) refuse aussi une cellule publiee sous le seuil.
- Contrat : `docs/contracts/parcours.openapi.json` 0.2.0 ; client `src/api/parcoursConsole.ts`, mock `src/mocks/parcours.ts`.

- Navigateurs : le masque du numéro du justificatif (`-webkit-text-security`) n'est pas reconnu par tous les Firefox ; dans ce cas le champ s'affiche en clair pendant la saisie seulement (jamais après l'envoi). Il n'est volontairement pas en `type=password` (gestionnaires de mots de passe).
