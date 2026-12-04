/**
 * Serveur simule des agregateurs de paiement (fragment docs/contracts/paiement-agregateurs.openapi.json 0.5.0).
 * Charge seulement avec le transport simule (mode mock et tests) : jamais dans le bundle de production.
 * Les secrets ne sont jamais conserves : seul leur etat l'est (ecriture seule, comme l'API reelle).
 */
import type {
  Aggregator,
  AggregatorTest,
  AggregatorVersion,
  AggregatorCreate,
  JournalEntry,
  PaymentTemplate,
  Route,
  RoutingSettings,
  RoutingView,
  SecretStatus,
  TestKind,
} from '../api/aggregators';
import type { MockUser } from './db';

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

/** Pays connus des packs du simule : la couverture est controlee par « PAYS:moyen » comme sur le serveur (payment-routing.service.ts). */
const PACK_COUNTRIES = ['CM'];

const seedRouting = (): { source: RoutingView['source']; generation: number; routes: Route[]; settings: RoutingSettings; halted: RoutingView['halted'] } => ({
  source: 'fichier',
  generation: 4,
  routes: [
    { country: null, method: 'mtn_momo', aggregator: 'nokash', priority: 5, weight: 100, enabled: true },
    { country: 'CM', method: 'orange_money', aggregator: 'nokash', priority: 5, weight: 100, enabled: true },
    { country: 'CM', method: 'orange_money', aggregator: 'orange_direct', priority: 3, weight: 100, enabled: true },
  ],
  settings: { ...SETTINGS },
  halted: null,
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
let routing = seedRouting();
/** Simule la modification de la table par un autre administrateur (la generation change, une route disparait). */
export function bumpRouting(): void {
  routing = { ...routing, generation: routing.generation + 1, routes: routing.routes.slice(0, -1) };
}
/** Remet les donnees de depart (tests). */
export function resetAggregators(): void {
  db = seed();
  routing = seedRouting();
}

export function registerAggregatorRoutes(on: On, HttpError: HttpErrorCtor, platformRole: (u: MockUser | null, ...r: string[]) => MockUser): void {
  const err = (status: number, code: string, message: string, rule?: string, fields?: Record<string, string>) =>
    new HttpError(status, code, message, fields, rule ? { rule } : undefined);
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

  on('GET', '/admin/payment-aggregators', ({ user }) => {
    platformRole(user, 'ops');
    return { data: Object.values(db).map((r) => summary(r.agg)), next_cursor: null };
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
    const b = body as { id: string; kind: TestKind; version: number; phone?: string };
    const v = r.versions.find((x) => x.version === b.version);
    if (!v) throw err(404, 'NOT_FOUND', 'Version introuvable.');
    if (b.kind === 'paiement_plafonne') {
      if (!u.platform_roles.includes('platform_admin')) throw err(403, 'FORBIDDEN', 'Réservé aux administrateurs.');
      if (v.state !== 'approuvee' && v.state !== 'active') throw err(422, 'BUSINESS_RULE', 'Version non approuvée.', 'PAY-AGG-TEST-UNAPPROVED');
    }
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
    r.agg.state = 'suspendu';
    r.agg.suspended = { at: new Date().toISOString(), by: u.id, reason };
    note(r, u, 'suspension', undefined, reason);
    return r.agg;
  });
  on('POST', '/admin/payment-aggregators/:code/resume', ({ user, body }, p) => {
    const u = platformRole(user);
    const r = find(p.code);
    const reason = reasonOf(body);
    if (!r.versions.some((v) => v.state === 'active')) throw err(409, 'CONFLICT', 'Aucune version active.', 'PAY-AGG-STATE');
    r.agg.state = 'actif';
    r.agg.suspended = null;
    r.agg.unavailable = null;
    note(r, u, 'reprise', undefined, reason);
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
    if (known) return known.agg; // idempotent par id
    if (!/^[a-z0-9][a-z0-9_-]{1,40}$/.test(b.code ?? '')) throw err(422, 'VALIDATION_ERROR', 'Code invalide.', undefined, { code: 'minuscules, chiffres, - et _' });
    if (db[b.code]) throw err(409, 'CONFLICT', 'Ce code est déjà utilisé.', 'PAY-AGG-CODE');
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
    return agg;
  });

  /* --------------------------------------------------------- routage */
  const routingView = (): RoutingView => {
    const live = Object.values(db).filter((r) => r.agg.state !== 'archive');
    const methods = new Set(live.flatMap((r) => r.agg.methods));
    const covered = new Set(routing.routes.filter((x) => x.enabled !== false).map((x) => x.method));
    const warnings = [...methods].filter((m) => !covered.has(m)).sort().map((m) => `Moyen ${m} : aucune route active.`);
    return { source: routing.source, generation: routing.generation, routes: routing.routes, settings: routing.settings, halted: routing.halted, warnings };
  };
  on('GET', '/admin/payment-routing', ({ user }) => {
    platformRole(user, 'ops');
    return routingView();
  });
  on('PUT', '/admin/payment-routing', ({ user, body }) => {
    const u = platformRole(user);
    const b = body as { expected_generation: number; routes: Route[]; settings?: RoutingSettings; accept_uncovered?: string[]; reason: string };
    const reason = reasonOf(body);
    if (b.expected_generation !== routing.generation) throw err(409, 'CONFLICT', 'La table a changé entre-temps.', 'PAY-ROUTE-STALE');
    if (!b.routes.length) throw err(422, 'BUSINESS_RULE', 'La table ne peut pas être vide.', 'PAY-ROUTE-EMPTY');
    const known = new Set(Object.values(db).flatMap((r) => r.agg.methods));
    for (const x of b.routes) {
      if (!db[x.aggregator]) throw err(422, 'BUSINESS_RULE', 'Agrégateur inconnu.', 'PAY-ROUTE-AGGREGATOR');
      if (!known.has(x.method)) throw err(422, 'BUSINESS_RULE', 'Moyen inconnu.', 'PAY-ROUTE-METHOD');
    }
    const seen = new Set<string>();
    for (const x of b.routes) {
      const k = `${x.country ?? '*'}|${x.method}|${x.aggregator}`;
      if (seen.has(k)) throw err(422, 'VALIDATION_ERROR', 'Route en double.', undefined, { routes: `route en double : ${x.country ?? '*'}:${x.method} -> ${x.aggregator}` });
      seen.add(k);
    }
    // comme le serveur : la couverture ne se verifie qu'a la 1re table en base, par « PAYS:moyen » des packs
    if (routing.source !== 'base') {
      const fileMethods = [...new Set(routing.routes.filter((x) => x.enabled !== false).map((x) => x.method))];
      const live = b.routes.filter((x) => x.enabled !== false);
      const uncovered = PACK_COUNTRIES.flatMap((c) => fileMethods.filter((m) => !live.some((x) => x.method === m && (x.country == null || x.country === c)) && !(b.accept_uncovered ?? []).includes(`${c}:${m}`)).map((m) => `${c}:${m}`));
      if (uncovered.length) throw new HttpError(422, 'BUSINESS_RULE', 'Des moyens ne seraient plus couverts.', undefined, { rule: 'PAY-ROUTE-COVERAGE', uncovered });
    }
    routing = { ...routing, source: 'base', generation: routing.generation + 1, routes: b.routes, settings: b.settings ?? routing.settings };
    for (const r of Object.values(db)) note(r, u, 'route_modifiee', undefined, reason);
    return routingView();
  });
  on('POST', '/admin/payment-routing/halt', ({ user, body }) => {
    const u = platformRole(user);
    const reason = reasonOf(body);
    routing.halted = { at: new Date().toISOString(), by: u.id, reason };
    return routingView();
  });
  on('POST', '/admin/payment-routing/resume', ({ user, body }) => {
    platformRole(user);
    reasonOf(body);
    routing.halted = null;
    return routingView();
  });
}
