/**
 * Serveur simule des agregateurs de paiement (fragment docs/contracts/paiement-agregateurs.openapi.json 0.6.0, ADR-017 A-02).
 * Charge seulement avec le transport simule (mode mock et tests) : jamais dans le bundle de production.
 * Les secrets ne sont jamais conserves : seul leur etat l'est (ecriture seule, comme l'API reelle).
 */
import type {
  Aggregator,
  AdminNotification,
  AggregatorSummary,
  AggregatorTest,
  AggregatorVersion,
  AggregatorCreate,
  CountryMethods,
  FileRoute,
  JournalEntry,
  PaymentTemplate,
  Route,
  RoutingJournalEntry,
  RoutingSettings,
  RoutingView,
  RoutingWarning,
  SecretStatus,
  TestKind,
} from '../api/aggregators';
import type { MockUser } from './db';
import { newPaymentId } from '../lib/payment';

type HttpErrorCtor = new (status: number, code: string, message: string, fields?: Record<string, string>, details?: Record<string, unknown>) => Error;
type Ctx = { query: URLSearchParams; body: unknown; user: MockUser | null };
type On = (method: string, pattern: string, h: (ctx: Ctx, p: Record<string, string>) => unknown) => void;

interface Rec {
  agg: Aggregator;
  versions: AggregatorVersion[];
  tests: AggregatorTest[];
  journal: JournalEntry[];
}

const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const A1 = 'u-super';
const A2 = 'u-admin2';

/** Empreinte simulee (pas cryptographique) : 64 caracteres hexadecimaux stables pour un meme texte. */
export function fakeSha(text: string): string {
  let h = 2166136261;
  let out = '';
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < text.length; j++) h = Math.imul(h ^ (text.charCodeAt(j) + i), 16777619);
    out += (h >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}

const descriptor = (extra: Record<string, unknown> = {}): Record<string, unknown> => ({
  base_url: 'https://api.nokash.example',
  inbound_auth: { type: 'hmac', secret: '${secret:i_space_key}' },
  payment: { path: '/v1/payment', method: 'POST' },
  ...extra,
});

function ver(version: number, state: AggregatorVersion['state'], by: string, extra: Partial<AggregatorVersion> = {}): AggregatorVersion {
  const d = descriptor({ label: `Version ${version}` });
  return {
    version,
    state,
    sha256: fakeSha(JSON.stringify(d)),
    mode: 'production',
    created_at: ago(60 * 24 * (4 - version)),
    created_by: by,
    approved_by: null,
    activated_at: null,
    retired_at: null,
    integrity_kid: 'k1',
    integrity_ok: true,
    descriptor: d,
    params: {},
    secret_generations: {},
    editors: [by],
    reviews: [],
    tests: [],
    diff_from_active: null,
    validation_errors: [],
    ...extra,
  };
}

const secret = (name: string, extra: Partial<SecretStatus> = {}): SecretStatus => ({ name, defined: false, source: 'absent', required: true, generation: null, pending_generation: null, kid: null, set_at: null, set_by: null, hint: null, ...extra });

function seed(): Record<string, Rec> {
  const base = (code: string, label: string, extra: Partial<Aggregator>): Aggregator => ({
    id: `00000000-0000-4000-8000-0000000a${code.length}00`,
    code,
    label,
    source: 'admin',
    state: 'actif',
    mode: 'production',
    active_version: null,
    pending_version: null,
    methods: [],
    routed_for: [],
    is_default: false,
    health: { breaker: 'inconnu' },
    template: null,
    callback_urls: { payment: `https://api.recallfarm.example/v1/connectors/${code}/payment` },
    hosts: [{ host: 'api.nokash.example', allowed: true }],
    egress_ips: ['196.200.10.20'],
    secrets: [],
    params: {},
    suspended: null,
    balance: null,
    unavailable: null,
    ...extra,
  });
  const nokashV2 = ver(2, 'active', A2, { approved_by: A1, activated_at: ago(2000), secret_generations: { i_space_key: 2 }, reviews: [{ reviewer_id: A1, decision: 'approuve', at: ago(2100) }] });
  const nokashV3 = ver(3, 'soumise', A1, { mode: 'production', secret_generations: { i_space_key: 3 } });
  nokashV3.descriptor = descriptor({ label: 'Version 3', timeout_ms: 15000 });
  nokashV3.sha256 = fakeSha(JSON.stringify(nokashV3.descriptor));
  nokashV3.diff_from_active = [
    { path: 'label', op: 'modif', before: 'Version 2', after: 'Version 3' },
    { path: 'timeout_ms', op: 'ajout', after: 15000 },
  ];
  nokashV3.tests = [
    { id: '00000000-0000-4000-8000-000000000f01', kind: 'connexion', version: 3, sha256: nokashV3.sha256, passed: true, ran_at: ago(30), ran_by: A1, payment_id: null, steps: [{ name: 'probe', ok: true, http_status: 200, outcome: 'accepte', latency_ms: 240 }] },
  ];
  const orangeV1 = ver(1, 'active', A2, { approved_by: A1, activated_at: ago(5000), mode: 'integration', reviews: [{ reviewer_id: A1, decision: 'approuve', at: ago(5100) }] });
  const essaiV1 = ver(1, 'brouillon', A1, { mode: 'integration' });
  essaiV1.validation_errors = [];
  return {
    nokash: {
      agg: base('nokash', 'NOKASH', {
        active_version: 2,
        pending_version: 3,
        methods: ['mtn_momo', 'orange_money', 'carte'],
        routed_for: ['*:mtn_momo', 'CM:orange_money'],
        is_default: true,
        health: { breaker: 'ferme', failures_window: 0, calls_window: 42, last_success_at: ago(3), last_failure_at: ago(900) },
        template: { code: 'nokash', version: '1' },
        masks_file_connector: true,
        callback_urls: { payment: 'https://api.recallfarm.example/v1/connectors/nokash/payment', refund: 'https://api.recallfarm.example/v1/connectors/nokash/refund' },
        hosts: [
          { host: 'api.nokash.example', allowed: true },
          { host: 'pay.nokash.example', allowed: false },
        ],
        secrets: [
          secret('i_space_key', { defined: true, source: 'magasin', generation: 2, pending_generation: 3, kid: 'k1', set_at: ago(40), set_by: A1, hint: 'a1b2' }),
          secret('x_nk_integration', { defined: true, source: 'env' }),
        ],
        params: { merchant: 'recallfarm', currency: 'XAF' },
        balance: { amount_minor: 1250000, currency: 'XAF', at: ago(120) },
      }),
      versions: [nokashV3, nokashV2, ver(1, 'retiree', A2, { approved_by: A1, retired_at: ago(2000) })],
      tests: nokashV3.tests.slice(),
      journal: [
        { at: ago(30), action: 'test', actor_id: A1, actor_role: 'platform_admin', version: 3 },
        { at: ago(40), action: 'secret_defini', actor_id: A1, actor_role: 'platform_admin', version: 3, diff: { secret: { nom: 'i_space_key', generation: 3, kid: 'k1' } } },
        { at: ago(2000), action: 'activation', actor_id: A1, actor_role: 'platform_admin', version: 2, reason: 'Passage en production' },
      ],
    },
    orange_direct: {
      agg: base('orange_direct', 'Orange direct', {
        state: 'suspendu',
        mode: 'integration',
        active_version: 1,
        methods: ['orange_money'],
        routed_for: [],
        health: { breaker: 'ouvert', failures_window: 9, calls_window: 12, last_failure_at: ago(2), opened_until: new Date(Date.now() + 90_000).toISOString() },
        suspended: { at: ago(90), by: A1, reason: 'Pannes répétées' },
        unavailable: { reason: 'secret_indechiffrable', since: ago(95) },
        secrets: [secret('api_key', { defined: true, source: 'magasin', generation: 1, kid: 'k0', set_at: ago(6000), set_by: A2 })],
      }),
      versions: [orangeV1],
      tests: [],
      journal: [{ at: ago(90), action: 'suspension', actor_id: A1, actor_role: 'platform_admin', reason: 'Pannes répétées' }],
    },
    essai: {
      agg: base('essai', 'Essai', {
        state: 'brouillon',
        mode: null,
        pending_version: 1,
        methods: ['mtn_momo'],
        secrets: [secret('api_key'), secret('env_key', { defined: true, source: 'env' })],
        health: { breaker: 'inconnu' },
      }),
      versions: [essaiV1],
      tests: [],
      journal: [{ at: ago(300), action: 'creation', actor_id: A1, actor_role: 'platform_admin', version: 1 }],
    },
  };
}

const SETTINGS: RoutingSettings = { breaker_window_s: 300, breaker_min_calls: 5, breaker_failure_ratio_pct: 50, breaker_open_s: 120, initiate_budget_s: 25 };

/**
 * Pays des packs publies et leurs moyens (libelles du pack) : la couverture et la validation des routes se font par
 * « PAYS:moyen » comme sur le serveur. Donnees de demonstration, jamais dans le bundle de production.
 */
const COUNTRIES: CountryMethods[] = [
  {
    country: 'CM',
    pack_version: '1.2.0',
    methods: [
      { code: 'mtn_momo', label: 'MTN Mobile Money' },
      { code: 'orange_money', label: 'Orange Money' },
      { code: 'carte', label: 'Carte bancaire' },
    ],
  },
  {
    country: 'SN',
    pack_version: '1.0.0',
    methods: [
      { code: 'orange_money', label: 'Orange Money' },
      { code: 'wave', label: 'Wave' },
    ],
  },
];

/** Moyens a redirection ou a saisie du payeur (carte) : non testables par paiement_plafonne au pilote (422 PAY-AGG-TEST-KIND, reason redirection). */
const PAYER_INPUT_METHODS = ['carte'];

/** routing.payment du fichier des fournisseurs : country toujours null (le fichier ne connait pas les pays). `shadowed` se calcule sur la base. */
const FILE_ROUTING: Omit<FileRoute, 'shadowed'>[] = [
  { country: null, method: 'mtn_momo', connector: 'campay' },
  { country: null, method: 'orange_money', connector: 'campay' },
  { country: null, method: 'carte', connector: 'nokash' },
];
const FILE_CONNECTORS = new Set(FILE_ROUTING.map((f) => f.connector));

type RoutingState = { generation: number; routes: Route[]; settings: RoutingSettings; halted: RoutingView['halted']; journal: RoutingJournalEntry[] };

/** `base` : trois routes en base (cas courant) ; `fichier` : aucune route en base, le routage du fichier est en vigueur. */
const seedRouting = (mode: 'base' | 'fichier'): RoutingState => ({
  generation: 4,
  routes:
    mode === 'base'
      ? [
          { country: null, method: 'mtn_momo', aggregator: 'nokash', priority: 1, weight: 100, enabled: true },
          { country: 'CM', method: 'orange_money', aggregator: 'nokash', priority: 2, weight: 100, enabled: true },
          { country: 'CM', method: 'orange_money', aggregator: 'orange_direct', priority: 1, weight: 100, enabled: true },
        ]
      : [],
  settings: { ...SETTINGS },
  halted: null,
  journal: [
    { at: ago(60 * 24), action: 'reprise_globale', actor_id: A1, actor_role: 'platform_admin', reason: 'Incident clos', diff: { reason: 'Incident clos' } },
    { at: ago(60 * 25), action: 'arret_global', actor_id: A1, actor_role: 'platform_admin', reason: 'Incident chez un agrégateur', diff: { reason: 'Incident chez un agrégateur' } },
    {
      at: ago(60 * 24 * 5),
      action: 'routage_remplace',
      actor_id: A2,
      actor_role: 'platform_admin',
      reason: 'Première table',
      diff: { reason: 'Première table', avant: [], apres: [{ country: null, method: 'mtn_momo', aggregator: 'nokash', priority: 1, weight: 100, enabled: true }], parametres: SETTINGS },
    },
  ],
});

/** Modele de demonstration : decrit un agregateur par ses champs, sans aucune valeur de secret. */
const TEMPLATES: PaymentTemplate[] = [
  {
    code: 'nokash',
    version: '1',
    label: 'NOKASH',
    description: 'Mobile money et carte via une seule intégration.',
    docs_url: 'https://docs.nokash.example',
    hosts: ['api.nokash.example'],
    modes: ['integration', 'production'],
    methods: ['mtn_momo', 'orange_money', 'carte'],
    egress_ip_required: true,
    notes: ['Déclarez l’adresse IP sortante du serveur chez l’agrégateur.'],
    fields: [
      { name: 'i_space_key', kind: 'secret', label: 'Clé de l’espace', help: 'Fournie par l’agrégateur.', required: true, env: 'NOKASH_I_SPACE_KEY', env_present: true },
      { name: 'merchant', kind: 'param', label: 'Identifiant marchand', required: true },
      { name: 'note', kind: 'param', label: 'Note libre', required: false },
    ],
  },
];

let db = seed();
/** Notifications d'administration (fragment 0.6.1) : une ligne par destinataire, jamais l'auteur du changement. */
const ADMINS: Record<string, string> = { 'u-super': 'Super admin', 'u-admin2': 'Second admin', 'u-ops': 'Équipe exploitation' };
const seedNotifications = (): (AdminNotification & { to: string })[] => [
  { id: '00000000-0000-4000-8000-0000000000c3', to: 'u-super', action: 'activation', entity: 'payment_aggregator', aggregator: 'nokash', version: 2, actor_id: A2, actor_name: ADMINS[A2], reason: 'Passage en production', created_at: ago(30), read_at: null },
  { id: '00000000-0000-4000-8000-0000000000c2', to: 'u-super', action: 'arret_global', entity: 'payment_routing', aggregator: null, version: null, actor_id: A2, actor_name: ADMINS[A2], reason: 'Incident chez un agrégateur', created_at: ago(60 * 25), read_at: null },
  { id: '00000000-0000-4000-8000-0000000000c1', to: 'u-super', action: 'reprise_globale', entity: 'payment_routing', aggregator: null, version: null, actor_id: A2, actor_name: ADMINS[A2], reason: 'Incident clos', created_at: ago(60 * 24), read_at: ago(60 * 20) },
];
let notifications = seedNotifications();
let routing = seedRouting('base');
let testRuns = new Map<string, number[]>();
/** Essais payes dont le rapport n'est pas encore ecrit (appel en vol, 504) et rapports relus du paiement (contrat 0.6.5) : poses par les tests. */
const testsInFlight = new Set<string>();
const testsReplayed = new Set<string>();
/** Simule un essai paye encore en cours cote serveur : le meme id repond 409 PAY-AGG-TEST-IN-PROGRESS. */
export function simulateTestInFlight(id: string, on = true): void {
  if (on) testsInFlight.add(id);
  else testsInFlight.delete(id);
}
/** Simule un rapport jamais enregistre : le meme id rend le rapport RELU du paiement (`replayed: true`, duree 0). */
export function simulateTestReplayed(id: string): void {
  testsReplayed.add(id);
}
/** Simule la modification de la table par un autre administrateur (la generation change, une route disparait). */
export function bumpRouting(): void {
  routing = { ...routing, generation: routing.generation + 1, routes: routing.routes.slice(0, -1) };
}
/** Remet les donnees de depart (tests). `fichier` : aucune route en base, le routage du fichier est en vigueur. */
export function resetAggregators(routingMode: 'base' | 'fichier' = 'base'): void {
  db = seed();
  routing = seedRouting(routingMode);
  testRuns = new Map();
  testsInFlight.clear();
  testsReplayed.clear();
  notifications = seedNotifications();
}

export function registerAggregatorRoutes(on: On, HttpError: HttpErrorCtor, platformRole: (u: MockUser | null, ...r: string[]) => MockUser): void {
  const err = (status: number, code: string, message: string, rule?: string, fields?: Record<string, string>, details?: Record<string, unknown>) =>
    new HttpError(status, code, message, fields, rule || details ? { ...(rule ? { rule } : {}), ...details } : undefined);
  const find = (code: string): Rec => {
    const r = db[code];
    if (!r) throw err(404, 'NOT_FOUND', 'Agrégateur introuvable.');
    return r;
  };
  const findVer = (r: Rec, n: string): AggregatorVersion => {
    const v = r.versions.find((x) => x.version === Number(n));
    if (!v) throw err(404, 'NOT_FOUND', 'Version introuvable.');
    return v;
  };
  const note = (r: Rec, u: MockUser, action: JournalEntry['action'], version?: number, reason?: string) =>
    r.journal.unshift({ at: new Date().toISOString(), action, actor_id: u.id, actor_role: 'platform_admin', version: version ?? null, reason: reason ?? null });
  /** Notifie les AUTRES administrateurs (Q-PAY-28) : une ligne par destinataire, ecrite avec le changement. */
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
  /** `limit` du fragment : entier de 1 a 100, sinon 422 (VALIDATION_ERROR, fields.limit). */
  const limitOf = (query: URLSearchParams, dflt: number): number => {
    const raw = query.get('limit');
    if (raw === null) return dflt;
    const n = Number(raw);
    if (!/^\d+$/.test(raw) || n < 1 || n > 100) throw err(422, 'VALIDATION_ERROR', 'limit invalide.', undefined, { limit: 'entier de 1 a 100' });
    return n;
  };
  const notify = (u: MockUser, action: string, entity: string, extra: { aggregator?: string; version?: number | null; reason?: string | null } = {}) => {
    for (const to of Object.keys(ADMINS).filter((x) => x !== u.id)) {
      notifications.unshift({ id: newPaymentId(), to, action, entity, aggregator: extra.aggregator ?? null, version: extra.version ?? null, actor_id: u.id, actor_name: ADMINS[u.id] ?? null, reason: extra.reason ?? null, created_at: new Date().toISOString(), read_at: null });
    }
  };
  const summary = (a: Aggregator) => {
    const { id: _i, template: _t, callback_urls: _c, hosts: _h, egress_ips: _e, secrets: _s, params: _p, suspended: _su, balance: _b, ...s } = a;
    return s;
  };
  const reasonOf = (body: unknown, field = 'reason', max = 300): string => {
    const v = String((body as Record<string, unknown>)?.[field] ?? '').trim();
    if (v.length < 3 || v.length > max) throw err(422, 'VALIDATION_ERROR', 'Texte invalide.', undefined, { [field]: `entre 3 et ${max} caractères` });
    return v;
  };
  const touch = (r: Rec) => {
    const pend = r.versions.find((v) => ['brouillon', 'soumise', 'approuvee'].includes(v.state));
    r.agg.pending_version = pend?.version ?? null;
    r.agg.active_version = r.versions.find((v) => v.state === 'active')?.version ?? null;
  };
  const withDiff = (r: Rec, v: AggregatorVersion): AggregatorVersion => {
    const act = r.versions.find((x) => x.state === 'active');
    if (!act || act === v) return { ...v, diff_from_active: act ? [] : null };
    const keys = new Set([...Object.keys(act.descriptor), ...Object.keys(v.descriptor)]);
    const diff: NonNullable<AggregatorVersion['diff_from_active']> = [];
    for (const k of keys) {
      const a = act.descriptor[k];
      const b = v.descriptor[k];
      if (JSON.stringify(a) === JSON.stringify(b)) continue;
      diff.push(a === undefined ? { path: k, op: 'ajout', after: b } : b === undefined ? { path: k, op: 'retrait', before: a } : { path: k, op: 'modif', before: a, after: b });
    }
    return { ...v, diff_from_active: diff };
  };
  const viewVer = (r: Rec, v: AggregatorVersion) => withDiff(r, { ...v, tests: r.tests.filter((t) => t.version === v.version) });

  /** Routage du fichier avec `shadowed` : vrai quand un agregateur de meme code existe en base (tout etat). */
  const fileRouting = (): FileRoute[] => FILE_ROUTING.map((f) => ({ ...f, shadowed: !!db[f.connector] }));
  const activeRoutes = () => routing.routes.filter((x) => x.enabled !== false);
  const sourceOf = (): RoutingView['source'] => (activeRoutes().length ? 'base' : fileRouting().some((f) => !f.shadowed) ? 'fichier' : 'aucune');
  /** Une ligne par connecteur du fichier NON masque, en lecture seule (source fichier, ni fiche ni action). */
  const fileRows = (): AggregatorSummary[] =>
    [...FILE_CONNECTORS]
      .filter((c) => !db[c])
      .map((code) => {
        const methods = FILE_ROUTING.filter((f) => f.connector === code).map((f) => f.method);
        const inForce = sourceOf() === 'fichier';
        return { code, label: code, source: 'fichier', state: 'actif', mode: null, active_version: null, pending_version: null, methods, routed_for: inForce ? methods.map((m) => `*:${m}`) : [], is_default: inForce, health: { breaker: 'inconnu' }, unavailable: null };
      });
  on('GET', '/admin/payment-aggregators', ({ user }) => {
    platformRole(user, 'ops');
    return { data: [...Object.values(db).map((r) => summary(r.agg)), ...fileRows()], next_cursor: null };
  });
  on('GET', '/admin/payment-aggregators/:code', ({ user }, p) => {
    platformRole(user, 'ops');
    return find(p.code).agg;
  });
  on('GET', '/admin/payment-aggregators/:code/versions', ({ user }, p) => {
    platformRole(user, 'ops');
    return { data: find(p.code).versions.map(({ descriptor: _d, params: _p, secret_generations: _g, editors: _e, reviews: _r, tests: _t, diff_from_active: _f, validation_errors: _v, ...s }) => s) };
  });
  on('POST', '/admin/payment-aggregators/:code/versions', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    if (r.versions.some((v) => ['brouillon', 'soumise', 'approuvee'].includes(v.state))) throw err(409, 'CONFLICT', 'Un brouillon est déjà ouvert.', 'PAY-AGG-DRAFT-OPEN');
    const from = r.versions.find((v) => v.version === (body as { based_on?: number }).based_on) ?? r.versions.find((v) => v.state === 'active') ?? r.versions[0];
    const n = Math.max(0, ...r.versions.map((v) => v.version)) + 1;
    const d = from ? { ...from.descriptor } : descriptor();
    const v: AggregatorVersion = { ...ver(n, 'brouillon', u.id, { mode: from?.mode }), descriptor: d, sha256: fakeSha(JSON.stringify(d)), created_at: new Date().toISOString() };
    r.versions.unshift(v);
    touch(r);
    note(r, u, 'creation', n);
    return viewVer(r, v);
  });
  on('GET', '/admin/payment-aggregators/:code/versions/:version', ({ user }, p) => {
    platformRole(user, 'ops');
    const r = find(p.code);
    return viewVer(r, findVer(r, p.version));
  });
  on('PUT', '/admin/payment-aggregators/:code/versions/:version', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const v = findVer(r, p.version);
    if (v.state !== 'brouillon') throw err(409, 'CONFLICT', 'Seul un brouillon se modifie.', 'PAY-AGG-STATE');
    const b = body as { descriptor?: Record<string, unknown>; mode?: AggregatorVersion['mode'] };
    const d = b.descriptor ?? {};
    const base = String(d.base_url ?? '');
    if (!base.startsWith('https://')) throw err(422, 'VALIDATION_ERROR', 'Descripteur invalide.', 'PAY-AGG-INVALID', { base_url: 'https obligatoire (R4)' });
    if (/"(password|api_key|secret)":"(?!\$\{)/.test(JSON.stringify(d))) throw err(422, 'VALIDATION_ERROR', 'Descripteur invalide.', 'PAY-AGG-LITERAL-SECRET', { descriptor: 'valeur secrète en clair (R3)' });
    v.descriptor = d;
    if (b.mode) v.mode = b.mode;
    v.sha256 = fakeSha(JSON.stringify(d));
    if (!v.editors.includes(u.id)) v.editors.push(u.id);
    note(r, u, 'brouillon_modifie', v.version);
    return viewVer(r, v);
  });
  on('POST', '/admin/payment-aggregators/:code/versions/:version/submit', ({ user }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const v = findVer(r, p.version);
    if (v.state !== 'brouillon') throw err(409, 'CONFLICT', 'Seul un brouillon se soumet.', 'PAY-AGG-STATE');
    if (r.agg.secrets.some((s) => s.required && !s.defined && s.source !== 'env')) throw err(422, 'BUSINESS_RULE', 'Des secrets requis ne sont pas définis.', 'PAY-AGG-SECRET-MISSING');
    if (!r.tests.some((t) => t.version === v.version && t.kind === 'connexion' && t.passed && t.sha256 === v.sha256)) throw err(422, 'BUSINESS_RULE', 'Un test de connexion réussi est requis sur cette version.', 'PAY-AGG-TEST-REQUIRED');
    v.state = 'soumise';
    note(r, u, 'soumission', v.version);
    return viewVer(r, v);
  });
  on('POST', '/admin/payment-aggregators/:code/versions/:version/approve', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const v = findVer(r, p.version);
    if (v.state !== 'soumise') throw err(409, 'CONFLICT', 'Seule une version soumise s’approuve.', 'PAY-AGG-STATE');
    const setters = r.agg.secrets.filter((s) => s.pending_generation).map((s) => s.set_by);
    if (v.editors.includes(u.id) || setters.includes(u.id)) throw err(422, 'BUSINESS_RULE', 'Une autre personne doit approuver.', 'PAY-AGG-4YEUX');
    v.state = 'approuvee';
    v.approved_by = u.id;
    v.reviews.push({ reviewer_id: u.id, decision: 'approuve', comment: (body as { comment?: string })?.comment, at: new Date().toISOString() });
    note(r, u, 'approbation', v.version);
    return viewVer(r, v);
  });
  on('POST', '/admin/payment-aggregators/:code/versions/:version/reject', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const v = findVer(r, p.version);
    if (v.state !== 'soumise') throw err(409, 'CONFLICT', 'Seule une version soumise se renvoie.', 'PAY-AGG-STATE');
    const comment = reasonOf(body, 'comment', 500);
    v.state = 'brouillon';
    v.reviews.push({ reviewer_id: u.id, decision: 'renvoye', comment, at: new Date().toISOString() });
    note(r, u, 'renvoi', v.version, comment);
    return viewVer(r, v);
  });
  on('POST', '/admin/payment-aggregators/:code/versions/:version/activate', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const v = findVer(r, p.version);
    if (v.state !== 'approuvee') throw err(409, 'CONFLICT', 'Seule une version approuvée s’active.', 'PAY-AGG-STATE');
    const reason = reasonOf(body);
    for (const o of r.versions) if (o.state === 'active') Object.assign(o, { state: 'retiree', retired_at: new Date().toISOString() });
    v.state = 'active';
    v.activated_at = new Date().toISOString();
    r.agg.state = r.agg.state === 'suspendu' ? 'suspendu' : 'actif';
    r.agg.mode = v.mode ?? null;
    for (const s of r.agg.secrets) if (s.pending_generation) Object.assign(s, { generation: s.pending_generation, pending_generation: null });
    touch(r);
    note(r, u, 'activation', v.version, reason);
    notify(u, 'activation', 'payment_aggregator', { aggregator: r.agg.code, version: v.version, reason });
    return viewVer(r, v);
  });
  on('GET', '/admin/payment-aggregators/:code/secrets', ({ user }, p) => {
    platformRole(user, 'ops');
    return { data: find(p.code).agg.secrets };
  });
  on('PUT', '/admin/payment-aggregators/:code/secrets/:name', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const b = body as { version?: number; value?: string };
    const v = r.versions.find((x) => x.version === b.version);
    if (!v || v.state !== 'brouillon') throw err(409, 'CONFLICT', 'Le secret se rattache à un brouillon.', 'PAY-AGG-STATE');
    if (!b.value) throw err(422, 'VALIDATION_ERROR', 'Valeur invalide.', 'PAY-AGG-SECRET-FORMAT', { value: 'requise' });
    const s = r.agg.secrets.find((x) => x.name === p.name);
    if (!s) throw err(404, 'NOT_FOUND', 'Secret inconnu pour ce modèle.');
    // la valeur n'est jamais conservee : seuls l'etat et l'indice autorise (>= 16 caracteres) le sont
    Object.assign(s, {
      defined: true,
      source: 'magasin',
      pending_generation: (s.generation ?? 0) + 1,
      generation: s.generation ?? null,
      kid: 'k1',
      set_at: new Date().toISOString(),
      set_by: u.id,
      hint: b.value.length >= 16 ? b.value.slice(-4) : null,
    });
    v.secret_generations[p.name] = (s.generation ?? 0) + 1;
    if (!v.editors.includes(u.id)) v.editors.push(u.id);
    note(r, u, 'secret_defini', v.version);
    return undefined;
  });
  on('POST', '/admin/payment-aggregators/:code/secrets/import-env', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const b = body as { version?: number; names?: string[] };
    const v = r.versions.find((x) => x.version === b.version);
    if (!v || v.state !== 'brouillon') throw err(409, 'CONFLICT', 'L’import se rattache à un brouillon.', 'PAY-AGG-STATE');
    const names = b.names ?? [];
    for (const n of names) if (!r.agg.secrets.some((s) => s.name === n && s.source === 'env' && s.defined)) throw err(422, 'BUSINESS_RULE', 'Variable absente.', 'PAY-AGG-ENV-MISSING');
    for (const n of names) {
      const s = r.agg.secrets.find((x) => x.name === n)!;
      Object.assign(s, { source: 'magasin', pending_generation: (s.generation ?? 0) + 1, kid: 'k1', set_at: new Date().toISOString(), set_by: u.id, hint: null });
      v.secret_generations[n] = s.pending_generation as number;
    }
    if (!v.editors.includes(u.id)) v.editors.push(u.id);
    note(r, u, 'secret_importe', v.version);
    return { data: r.agg.secrets };
  });
  on('GET', '/admin/payment-aggregators/:code/tests', ({ user }, p) => {
    platformRole(user, 'ops');
    return { data: find(p.code).tests.slice().sort((a, b) => b.ran_at.localeCompare(a.ran_at)) };
  });
  on('POST', '/admin/payment-aggregators/:code/tests', ({ user, body }, p) => {
    const u = platformRole(user, 'ops');
    const r = find(p.code);
    const b = body as { id: string; kind: TestKind; version: number; country?: string; method?: string; phone?: string; amount?: unknown };
    const v = r.versions.find((x) => x.version === b.version);
    if (!v) throw err(404, 'NOT_FOUND', 'Version introuvable.');
    if (b.kind === 'paiement_plafonne') {
      if (!u.platform_roles.includes('platform_admin')) throw err(403, 'FORBIDDEN', 'Réservé aux administrateurs.');
      const missing: Record<string, string> = {};
      for (const f of ['country', 'method', 'amount'] as const) if (!b[f]) missing[f] = 'requis pour un test payant';
      if (Object.keys(missing).length) throw err(422, 'VALIDATION_ERROR', 'Champs invalides.', undefined, missing);
      if (v.state !== 'approuvee' && v.state !== 'active') throw err(422, 'BUSINESS_RULE', 'Version non approuvée.', 'PAY-AGG-TEST-UNAPPROVED');
      if (PAYER_INPUT_METHODS.includes(b.method as string)) throw err(422, 'BUSINESS_RULE', 'Ce moyen ne se teste pas ainsi.', 'PAY-AGG-TEST-KIND', undefined, { reason: 'redirection' });
    }
    const owner = Object.values(db).find((x) => x.tests.some((t) => t.id === b.id));
    const replay = owner?.tests.find((x) => x.id === b.id);
    if (owner && replay) {
      if (owner !== r || replay.kind !== b.kind || replay.version !== b.version) throw err(409, 'CONFLICT', 'Cet identifiant sert déjà à un autre test.', 'PAY-AGG-ID');
      return replay; // idempotent par id : meme rapport, pas un test de plus
    }
    // 5 tests par minute et par administrateur (x-rate-limit du fragment)
    const now = Date.now();
    const recent = (testRuns.get(u.id) ?? []).filter((at) => now - at < 60_000);
    if (recent.length >= 5) {
      const wait = Math.max(1, Math.ceil((recent[0] + 60_000 - now) / 1000));
      return new Response(JSON.stringify({ error: { code: 'RATE_LIMITED', message: 'Trop de tests.', details: { rule: 'PAY-AGG-TEST-RATE', retry_after_s: wait } } }), {
        status: 429,
        headers: { 'Content-Type': 'application/json', 'Retry-After': String(wait) },
      });
    }
    // apres tous les controles du runner (limiteur compris) : essai paye encore en cours ou rapport relu du paiement (contrat 0.6.5)
    if (b.kind === 'paiement_plafonne' && testsInFlight.has(b.id)) throw err(409, 'CONFLICT', 'Essai en cours.', 'PAY-AGG-TEST-IN-PROGRESS', undefined, { payment_id: b.id });
    if (b.kind === 'paiement_plafonne' && testsReplayed.has(b.id)) {
      return { id: b.id, kind: b.kind, version: b.version, sha256: v.sha256, passed: true, ran_at: new Date().toISOString(), ran_by: u.id, payment_id: b.id, replayed: true, steps: [{ name: 'pre', ok: true }, { name: 'initiate', ok: true, http_status: 200, outcome: 'accepte' as const, latency_ms: 0 }] } satisfies AggregatorTest;
    }
    testRuns.set(u.id, [...recent, now]);
    const steps = b.kind === 'connexion' ? [{ name: 'probe', ok: true, http_status: 200, outcome: 'accepte' as const, latency_ms: 180 }] : b.kind === 'solde' ? [{ name: 'balance', ok: true, http_status: 200, latency_ms: 210 }] : [{ name: 'pre', ok: true }, { name: 'initiate', ok: true, http_status: 200, outcome: 'accepte' as const, latency_ms: 900 }];
    const t: AggregatorTest = { id: b.id, kind: b.kind, version: b.version, sha256: v.sha256, passed: true, ran_at: new Date().toISOString(), ran_by: u.id, payment_id: null, steps };
    r.tests.unshift(t);
    note(r, u, 'test', b.version);
    return t;
  });
  on('POST', '/admin/payment-aggregators/:code/suspend', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const reason = reasonOf(body);
    if (r.agg.state === 'suspendu') return r.agg; // deja suspendu : idempotent, ni journal ni notification
    r.agg.state = 'suspendu';
    r.agg.suspended = { at: new Date().toISOString(), by: u.id, reason };
    note(r, u, 'suspension', undefined, reason);
    notify(u, 'suspension', 'payment_aggregator', { aggregator: r.agg.code, reason });
    return r.agg;
  });
  on('POST', '/admin/payment-aggregators/:code/resume', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const reason = reasonOf(body);
    if (r.agg.state !== 'suspendu') return r.agg; // rien a reprendre : ni journal ni notification
    if (!r.versions.some((v) => v.state === 'active')) throw err(409, 'CONFLICT', 'Aucune version active.', 'PAY-AGG-STATE');
    r.agg.state = 'actif';
    r.agg.suspended = null;
    r.agg.unavailable = null;
    note(r, u, 'reprise', undefined, reason);
    notify(u, 'reprise', 'payment_aggregator', { aggregator: r.agg.code, reason });
    return r.agg;
  });
  on('GET', '/admin/payment-aggregators/:code/journal', ({ user, query }, p) => {
    platformRole(user, 'ops');
    const all = find(p.code).journal;
    const from = Number(query.get('cursor') ?? 0);
    const next = from + 20;
    return { data: all.slice(from, next), next_cursor: next < all.length ? String(next) : null };
  });
  /* ------------------------------------------------ modeles, creation */
  on('GET', '/admin/payment-templates', ({ user }) => {
    platformRole(user, 'ops');
    return { data: TEMPLATES };
  });
  on('POST', '/admin/payment-aggregators', ({ user, body }) => {
    const u = platformRole(user);
    const b = body as AggregatorCreate;
    const known = Object.values(db).find((r) => r.agg.id === b.id);
    if (known && known.agg.code !== b.code) throw err(409, 'CONFLICT', 'Cet identifiant sert déjà à un autre agrégateur.', 'PAY-AGG-ID');
    if (known) return known.agg; // idempotent par id
    if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(b.code ?? '')) throw err(422, 'VALIDATION_ERROR', 'Code invalide.', undefined, { code: 'minuscules, chiffres, - et _' });
    if (b.source === 'fichier') throw err(422, 'VALIDATION_ERROR', 'Import non livré.', 'PAY-AGG-INVALID', { source: 'non livré au pilote' });
    // code deja en base (tout etat) : reason base ; code d'un connecteur du fichier : reason fichier, sauf mask_file_connector
    if (db[b.code]) throw err(409, 'CONFLICT', 'Ce code est déjà utilisé.', 'PAY-AGG-CODE', undefined, { reason: 'base' });
    const masks = FILE_CONNECTORS.has(b.code);
    if (masks && b.mask_file_connector !== true) throw err(409, 'CONFLICT', 'Ce code est celui d’un connecteur du fichier.', 'PAY-AGG-CODE', undefined, { reason: 'fichier' });
    const tpl = b.source === 'modele' ? TEMPLATES.find((x) => x.code === b.template_code) : undefined;
    if (b.source === 'modele' && !tpl) throw err(422, 'VALIDATION_ERROR', 'Modèle inconnu.', undefined, { template_code: 'modèle inconnu' });
    const d = descriptor({ label: b.label });
    const draft = ver(1, 'brouillon', u.id, { mode: undefined, descriptor: d, sha256: fakeSha(JSON.stringify(d)) });
    const agg: Aggregator = {
      id: b.id,
      code: b.code,
      label: b.label,
      source: 'admin',
      state: 'brouillon',
      mode: null,
      active_version: null,
      pending_version: 1,
      methods: tpl?.methods ?? [],
      routed_for: [],
      is_default: false,
      health: { breaker: 'inconnu' },
      template: tpl ? { code: tpl.code, version: tpl.version } : null,
      ...(masks ? { masks_file_connector: true } : {}),
      callback_urls: { payment: `https://api.recallfarm.example/v1/connectors/${b.code}/payment` },
      hosts: (tpl?.hosts ?? []).map((host) => ({ host, allowed: true })),
      egress_ips: [],
      secrets: (tpl?.fields ?? []).filter((f) => f.kind === 'secret').map((f) => secret(f.name, { required: f.required })),
      params: b.params ?? {},
      suspended: null,
      balance: null,
      unavailable: null,
    };
    db[b.code] = { agg, versions: [draft], tests: [], journal: [] };
    note(db[b.code], u, 'creation', 1);
    return new Response(JSON.stringify(agg), { status: 201, headers: { 'Content-Type': 'application/json' } }); // cree : 201 (un rejeu rend 200)
  });

  /* --------------------------------------------------------- routage */
  /** Avertissements du fragment 0.6.0 (RoutingWarningView), calcules sur l'etat courant. */
  const warningsOf = (source: RoutingView['source']): RoutingWarning[] => {
    const out: RoutingWarning[] = [];
    const w = (code: string, country: string | null, method: string | null, aggregator: string | null, message: string) => out.push({ code, country, method, aggregator, message });
    if (source === 'aucune') {
      w('aucune_route', null, null, null, 'Aucune route : le checkout est fermé (422 PAY-SUSPENDED) tant que la table n’est pas écrite.');
      return out;
    }
    const file = fileRouting();
    for (const c of COUNTRIES) {
      for (const m of c.methods) {
        const covered =
          source === 'base'
            ? activeRoutes().some((r) => r.method === m.code && (r.country == null || r.country === c.country))
            : file.some((f) => !f.shadowed && f.method === m.code && (f.country == null || f.country === c.country));
        if (!covered) w('moyen_non_couvert', c.country, m.code, null, `${c.country} · ${m.code} : aucune route utilisable.`);
      }
    }
    if (source === 'fichier') for (const f of file.filter((x) => x.shadowed)) w('route_fichier_masquee', f.country, f.method, f.connector, `La route du fichier ${f.method} vers ${f.connector} est masquée.`);
    for (const r of activeRoutes()) {
      const rec = db[r.aggregator];
      if (rec && (rec.agg.state !== 'actif' || !rec.agg.active_version || rec.agg.unavailable)) w('agregateur_inutilisable', r.country ?? null, r.method, r.aggregator, `${r.aggregator} est inutilisable.`);
    }
    return out;
  };
  const routingView = (): RoutingView => {
    const source = sourceOf();
    return { source, generation: routing.generation, routes: routing.routes, file_routing: fileRouting(), countries: COUNTRIES, settings: routing.settings, halted: routing.halted, warnings: warningsOf(source) };
  };
  const logRouting = (u: MockUser, action: RoutingJournalEntry['action'], reason: string, diff: Record<string, unknown>) =>
    {
      routing.journal.unshift({ at: new Date().toISOString(), action, actor_id: u.id, actor_role: 'platform_admin', reason, diff: { reason, ...diff } });
      notify(u, action, 'payment_routing', { reason });
    }
  on('GET', '/admin/payment-routing', ({ user }) => {
    platformRole(user, 'ops');
    return routingView();
  });
  on('GET', '/admin/payment-routing/journal', ({ user, query }) => {
    platformRole(user, 'ops');
    const from = Number(query.get('cursor') ?? 0);
    if (!Number.isInteger(from) || from < 0) throw err(422, 'VALIDATION_ERROR', 'Curseur illisible.', undefined, { cursor: 'illisible' });
    const next = from + limitOf(query, 50);
    return { data: routing.journal.slice(from, next), next_cursor: next < routing.journal.length ? String(next) : null };
  });
  on('PUT', '/admin/payment-routing', ({ user, body }) => {
    const u = platformRole(user);
    const b = body as { expected_generation: number; routes: Route[]; settings?: RoutingSettings; accept_uncovered?: string[]; reason: string };
    const reason = reasonOf(body);
    if (b.expected_generation !== routing.generation) throw err(409, 'CONFLICT', 'La table a changé entre-temps.', 'PAY-ROUTE-STALE', undefined, { generation: routing.generation });
    const accepted0 = b.accept_uncovered ?? [];
    if (accepted0.length > 200 || new Set(accepted0).size !== accepted0.length || accepted0.some((k) => typeof k !== 'string' || !/^[A-Z]{2}:[a-z0-9_]{2,30}$/.test(k))) throw err(422, 'VALIDATION_ERROR', 'accept_uncovered invalide.', undefined, { accept_uncovered: 'cles PAYS:moyen uniques (jamais *)' });
    const live = b.routes.filter((x) => x.enabled !== false);
    if (!live.length) throw err(422, 'BUSINESS_RULE', 'La table doit garder au moins une route active.', 'PAY-ROUTE-EMPTY');
    for (const x of b.routes) {
      // moyen du pack du pays ; pour « tout pays » : d'un pack quelconque
      const packs = x.country == null ? COUNTRIES : COUNTRIES.filter((c) => c.country === x.country);
      if (!packs.some((c) => c.methods.some((m) => m.code === x.method))) throw err(422, 'BUSINESS_RULE', 'Moyen absent du pack.', 'PAY-ROUTE-METHOD', undefined, { country: x.country ?? null, method: x.method });
      const rec = db[x.aggregator];
      if (!rec || rec.agg.state === 'archive') throw err(422, 'BUSINESS_RULE', 'Agrégateur inconnu ou archivé.', 'PAY-ROUTE-AGGREGATOR', undefined, { aggregator: x.aggregator });
    }
    const seen = new Set<string>();
    for (const x of b.routes) {
      const k = `${x.country ?? '*'}|${x.method}|${x.aggregator}`;
      if (seen.has(k)) throw err(422, 'VALIDATION_ERROR', 'Route en double.', undefined, { routes: `route en double : ${x.country ?? '*'}:${x.method} -> ${x.aggregator}` });
      seen.add(k);
    }
    // regle du fragment : couverture controlee seulement si la base n'a AUCUNE route active ; routes du fichier masquees ignorees
    if (activeRoutes().length === 0) {
      const accepted = new Set(b.accept_uncovered ?? []);
      const uncovered = new Set<string>();
      for (const c of COUNTRIES) {
        for (const f of fileRouting().filter((x) => !x.shadowed && (x.country == null || x.country === c.country) && c.methods.some((m) => m.code === x.method))) {
          const key = `${c.country}:${f.method}`;
          if (!live.some((x) => x.method === f.method && (x.country == null || x.country === c.country)) && !accepted.has(key)) uncovered.add(key);
        }
      }
      if (uncovered.size) throw err(422, 'BUSINESS_RULE', 'Des moyens ne seraient plus couverts.', 'PAY-ROUTE-COVERAGE', undefined, { uncovered: [...uncovered].sort() });
    }
    const norm = (rs: Route[]) => JSON.stringify(rs.map((x) => [x.country ?? null, x.method, x.aggregator, x.priority, x.weight ?? 100, x.enabled ?? true]).sort());
    if (norm(b.routes) === norm(routing.routes) && JSON.stringify(b.settings ?? routing.settings) === JSON.stringify(routing.settings)) return routingView(); // table identique : rien n'est ecrit, ni journal ni notification
    const avant = routing.routes;
    routing = { ...routing, generation: routing.generation + 1, routes: b.routes, settings: b.settings ?? routing.settings };
    logRouting(u, 'routage_remplace', reason, { avant, apres: b.routes, parametres: routing.settings });
    return routingView();
  });
  on('POST', '/admin/payment-routing/halt', ({ user, body }) => {
    const u = platformRole(user);
    const reason = reasonOf(body);
    if (routing.halted) return routingView(); // deja arrete : ni journal ni notification
    routing.halted = { at: new Date().toISOString(), by: u.id, reason };
    logRouting(u, 'arret_global', reason, {});
    return routingView();
  });
  /* ---------------------------------------------- notifications (0.6.1) */
  on('GET', '/admin/notifications', ({ user, query }) => {
    const u = platformRole(user, 'ops');
    const mine = notifications.filter((n) => n.to === u.id);
    const from = Number(query.get('cursor') ?? 0);
    if (!Number.isInteger(from) || from < 0) throw err(422, 'VALIDATION_ERROR', 'Curseur illisible.', undefined, { cursor: 'illisible' });
    const limit = limitOf(query, 20);
    const list = query.get('unread_only') === 'true' ? mine.filter((n) => !n.read_at) : mine;
    const data = list.slice(from, from + limit).map(({ to: _to, ...n }) => n);
    return new Response(JSON.stringify({ data, unread_count: mine.filter((n) => !n.read_at).length, next_cursor: from + limit < list.length ? String(from + limit) : null }), {
      status: 200,
      headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
    });
  });
  on('POST', '/admin/notifications/read', ({ user, body }) => {
    const u = platformRole(user, 'ops');
    const b = (body ?? {}) as { ids?: unknown; all?: unknown };
    const hasIds = Array.isArray(b.ids);
    if (hasIds === (b.all === true)) throw err(422, 'VALIDATION_ERROR', 'ids ou all, pas les deux.', undefined, { ids: 'ids ou all: true' });
    if (hasIds && ((b.ids as unknown[]).length < 1 || (b.ids as unknown[]).length > 100 || (b.ids as unknown[]).some((x) => typeof x !== 'string' || !UUID_RE.test(x)) || new Set(b.ids as string[]).size !== (b.ids as unknown[]).length)) throw err(422, 'VALIDATION_ERROR', 'ids invalides.', undefined, { ids: '1 a 100 identifiants UUID uniques' });
    const now = new Date().toISOString();
    // les siennes seulement : l'id d'un autre destinataire ou inconnu est ignore, sans erreur
    for (const n of notifications) if (n.to === u.id && !n.read_at && (b.all === true || (b.ids as string[]).includes(n.id))) n.read_at = now;
    return { unread_count: notifications.filter((n) => n.to === u.id && !n.read_at).length };
  });
  on('POST', '/admin/payment-routing/resume', ({ user, body }) => {
    const u = platformRole(user);
    const reason = reasonOf(body);
    if (!routing.halted) return routingView(); // rien a reprendre : ni journal ni notification
    routing.halted = null;
    logRouting(u, 'reprise_globale', reason, {});
    return routingView();
  });
}
