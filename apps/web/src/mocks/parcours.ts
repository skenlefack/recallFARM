/**
 * Serveur simule des vues Parcours de la console (docs/contracts/parcours.openapi.json 0.2.0) : attestations d'expert,
 * apport agrege et ajustements des membres, studio (liste et version) pour les verrous. Charge seulement avec le
 * transport simule (mode mock et tests) : jamais dans le bundle de production.
 * Le masquage k >= 5 est applique ICI comme le fera le serveur : une cellule masquee ne porte aucune valeur.
 */
import type { MockUser } from './db';
import { ORG_ID } from './db';
import { fakeSha } from './aggregators';
import type {
  AccountHit,
  ExpertAttestationView,
  OrgMessagingDto,
  OrgMessagingView,
  RevokeEffects,
  OrgAdjustmentsView,
  OrgImpactCell,
  OrgImpactView,
  ParcoursLite,
  VersionLite,
} from '../api/parcoursConsole';

type HttpErrorCtor = new (status: number, code: string, message: string, fields?: Record<string, string>, details?: Record<string, unknown>) => Error;
type Ctx = { query: URLSearchParams; body: unknown; user: MockUser | null };
type On = (method: string, pattern: string, h: (ctx: Ctx, p: Record<string, string>) => unknown) => void;

const K_MIN = 5;
const dayAgo = (n: number) => new Date(Date.now() - n * 86_400_000).toISOString();
const dayAhead = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const ids = {
  aline: '11111111-1111-4111-8111-111111111111',
  paul: '22222222-2222-4222-8222-222222222222',
  kouam: '33333333-3333-4333-8333-333333333333',
  biyong: '44444444-4444-4444-8444-444444444444',
  rose: '55555555-5555-4555-8555-555555555555',
  parcoursGlobal: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1',
  parcoursOrg: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2',
  versionGlobal: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1',
  versionOrg: 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2',
};
export const PARCOURS_MOCK_IDS = ids;

function seedAttestations(): ExpertAttestationView[] {
  return [
    { id: ids.aline, user_id: ids.aline, user_name: 'Dr Aline Ngono', quality: 'veterinaire', country: 'CM', scope: 'plateforme', organisation_id: null, verified_by: 'u-super', verified_by_name: 'Super admin', verified_at: dayAgo(8), expires_on: dayAhead(720), status: 'active' },
    { id: ids.rose, user_id: ids.rose, user_name: 'Dr Rose Atangana', quality: 'veterinaire', country: 'CM', scope: 'plateforme', organisation_id: null, verified_by: 'u-admin2', verified_by_name: 'Second admin', verified_at: dayAgo(700), expires_on: dayAhead(12), status: 'active' },
    { id: ids.paul, user_id: ids.paul, user_name: 'Paul Tchoffo', quality: 'zootechnicien', country: 'CM', scope: 'organisation', organisation_id: ORG_ID, organisation_name: 'Coop. avicole du Centre', verified_by: 'u-admin2', verified_by_name: 'Second admin', verified_at: dayAgo(22), expires_on: dayAhead(708), status: 'active' },
    { id: ids.kouam, user_id: ids.kouam, user_name: 'Dr Kouam Fotso', quality: 'veterinaire', country: 'CM', scope: 'plateforme', organisation_id: null, verified_by: 'u-admin2', verified_by_name: 'Second admin', verified_at: dayAgo(740), expires_on: dayAgo(5).slice(0, 10), status: 'expiree' },
    { id: ids.biyong, user_id: ids.biyong, user_name: 'X. Biyong', quality: 'zootechnicien', country: 'CM', scope: 'plateforme', organisation_id: null, verified_by: 'u-super', verified_by_name: 'Super admin', verified_at: dayAgo(100), expires_on: dayAhead(630), status: 'retiree', revoked_reason: 'Justificatif falsifié.' },
  ];
}

/** Cellules brutes (nombre de fermes consentantes reel) ; le masquage se decide a l'envoi. */
const RAW_CELLS = [
  { speculation: 'aviculture', parcours: 'Parcours A', obs: 'forte' as const, owners: 14, on_time: 9000, before: 8.1, now: 4.0, margin: 270 },
  { speculation: 'aviculture', parcours: 'Parcours A', obs: 'moyenne' as const, owners: 9, on_time: 7000, before: 7.8, now: 5.6, margin: 190 },
  { speculation: 'aviculture', parcours: 'Parcours A', obs: 'faible' as const, owners: 3, on_time: 3000, before: 9.5, now: 9.9, margin: 20 },
  { speculation: 'aviculture', parcours: 'Parcours B', obs: 'forte' as const, owners: 2, on_time: 5000, before: 6, now: 5, margin: 50 },
  { speculation: 'aviculture', parcours: 'Parcours B', obs: 'moyenne' as const, owners: 1, on_time: 5000, before: 6, now: 5, margin: 50 },
  { speculation: 'aviculture', parcours: 'Parcours B', obs: 'faible' as const, owners: 4, on_time: 5000, before: 6, now: 5, margin: 50 },
];

function impact(period: string, speculation: string | null): OrgImpactView {
  const cells: OrgImpactCell[] = RAW_CELLS.filter((c) => !speculation || c.speculation === speculation).map((c) => {
    if (c.owners < K_MIN) {
      // masquee : AUCUNE valeur (ni nom de parcours, ni classe, ni nombre de fermes)
      return { period, speculation: c.speculation, parcours: null, parcours_label: null, observance_class: c.obs, masked: true, contributors: null, indicators: null, on_time_bp: null, on_time_contributors: null };
    }
    return {
      period,
      speculation: c.speculation,
      parcours: c.parcours.toLowerCase().replace(' ', '_'),
      parcours_label: c.parcours,
      observance_class: c.obs,
      masked: false,
      contributors: c.owners,
      on_time_bp: c.on_time,
      on_time_contributors: c.owners,
      indicators: [
        { kpi: 'mortalite_pct', label: 'Mortalité (%)', contributors: c.owners, kind: 'nombre', direction: 'min', before: c.before, now: c.now, evolution: 'amelioration' },
        { kpi: 'marge_par_sujet', label: 'Marge par sujet', contributors: c.owners, kind: 'montant', direction: 'max', before: { amount_minor: c.margin - 90, currency: 'XAF' }, now: { amount_minor: c.margin, currency: 'XAF' }, evolution: 'amelioration', provisional: true },
      ],
    };
  });
  return { organisation_id: ORG_ID, k_min: 5, generated_at: new Date().toISOString(), cells };
}

function adjustments(): OrgAdjustmentsView {
  return {
    organisation_id: ORG_ID,
    k_min: 5,
    aggregate: [
      { param: 'age_vente_j', param_label: 'Âge de vente', share_contributors: 31, contributors: 18, masked: false, median: 42, share_adjusted_bp: 6000 },
      { param: 'prix_vente_poulet', param_label: 'Prix de vente d’un poulet', share_contributors: 23, contributors: 19, masked: false, median: { amount_minor: 3200, currency: 'XAF' }, share_adjusted_bp: 8000 },
      { param: 'reminder_off', param_label: 'Rappel coupé', share_contributors: 12, contributors: 2, masked: false, median: null, share_adjusted_bp: 1500 },
      { param: 'densite_finale', param_label: null, share_contributors: null, contributors: null, masked: true, median: null, share_adjusted_bp: null },
    ],
    by_farm: [
      { farm_id: 'c1c1c1c1-0001-4000-8000-000000000001', adjusted_params: ['age_vente_j', 'prix_vente_poulet'], reminders_off: 1, personal_tasks: 2 },
      { farm_id: 'c1c1c1c1-0002-4000-8000-000000000002', adjusted_params: ['age_vente_j'], reminders_off: 0, personal_tasks: 0 },
    ],
  };
}

const GLOBAL_DOC = {
  kind: 'parcours',
  code: 'poulet_chair_45j',
  level: 'global',
  i18n: {
    fr: { 'param.age_vente_j': 'Âge de vente', 'param.duree_vide_sanitaire_j': 'Durée du vide sanitaire', 'param.prix_poussin': "Prix d'un poussin", 'param.densite_finale': 'Densité en fin de bande', 'param.delai_retrait_j': 'Délai de retrait' },
    en: { 'param.age_vente_j': 'Selling age', 'param.duree_vide_sanitaire_j': 'Downtime length', 'param.prix_poussin': 'Chick price', 'param.densite_finale': 'Final density', 'param.delai_retrait_j': 'Withdrawal period' },
  },
  params: [
    { code: 'age_vente_j', type: 'integer', adjustable: true, label_key: 'param.age_vente_j', unit: 'j', min: 35, max: 56, default: 42 },
    { code: 'duree_vide_sanitaire_j', type: 'integer', adjustable: true, label_key: 'param.duree_vide_sanitaire_j', unit: 'j', min: 14, max: 60, default: 21 },
    { code: 'prix_poussin', type: 'money', adjustable: true, label_key: 'param.prix_poussin', by_currency: { XAF: { default: 450, min: 200, max: 1500 } } },
    { code: 'densite_finale', type: 'decimal', adjustable: true, label_key: 'param.densite_finale', unit: '/m²', min: 6, max: 14, default: 10 },
    { code: 'delai_retrait_j', type: 'integer', adjustable: false, sanitary: true, label_key: 'param.delai_retrait_j', unit: 'j', min: 5, max: 5, default: 5 },
  ],
};

const freshOrgVersion = (): VersionLite => {
  const content: VersionLite['content'] = { kind: 'parcours', code: 'poulet_chair_45j', level: 'org', param_locks: [{ code: 'duree_vide_sanitaire_j', adjustable: false, value: 21 }] };
  return { id: ids.versionOrg, parcours_id: ids.parcoursOrg, version: '1.0.0', status: 'brouillon', content, content_hash: fakeSha(JSON.stringify(content)) };
};
let attestations = seedAttestations();
let orgVersion = freshOrgVersion();
/** Remet les donnees simulees a l'etat initial (tests). */
export function resetParcoursMock(): void {
  attestations = seedAttestations();
  orgVersion = freshOrgVersion();
  messaging = freshMessaging();
}

const ACCOUNTS: AccountHit[] = [
  { id: '66666666-6666-4666-8666-666666666666', display_name: 'Dr Marie Essomba', phone_masked: '+237 6•• •• •• 01', country: 'CM', has_attestation: false },
  { id: '77777777-7777-4777-8777-777777777777', display_name: 'Marc Essomba', phone_masked: '+237 6•• •• •• 02', country: 'CM', has_attestation: true },
  { id: 'u-super', display_name: 'Super admin', phone_masked: '+237 6•• •• •• 09', country: 'CM' },
];

const freshMessaging = (): OrgMessagingDto => ({
  reminders: { before_open_days: 2, at_close: true, after_close_days: 3, escalation: null },
  limits: { external_per_farm_day: 2, max_relances_per_task: 3, quiet_hours: { from: '20:00', to: '07:00' } },
  monthly_budget: { amount_minor: 50000, currency: 'XAF' },
});
let messaging = freshMessaging();
const messagingView = (): OrgMessagingView => ({
  organisation_id: ORG_ID,
  effective: messaging,
  ceilings: { external_per_farm_day: 2, max_relances_per_task: 3, quiet_hours_default: { from: '20:00', to: '07:00' } },
  source: { level: 'org', pack_version: '1.0.0', status: 'publie', draft_version_id: null },
  usage: {
    month: new Date().toISOString().slice(0, 7),
    by_channel: [
      { channel: 'sms', messages: 412, cost: { amount_minor: 20600, currency: 'XAF' } },
      { channel: 'whatsapp', messages: 96, cost: { amount_minor: 4800, currency: 'XAF' } },
    ],
    total_cost: { amount_minor: 25400, currency: 'XAF' },
    budget: messaging.monthly_budget ?? null,
    budget_used_bp: messaging.monthly_budget ? Math.round((25400 / messaging.monthly_budget.amount_minor) * 10_000) : null,
    refused: 3,
  },
});

type Lock = NonNullable<VersionLite['content']['param_locks']>[number];
const GLOBAL_PARAMS = GLOBAL_DOC.params as { code: string; type: string; min?: number; max?: number }[];
/** Rejets de verrous (ENGINES.md 9.3) : inconnu ou desserrement ; le verrou rejete n'est pas applique. */
function rejects(locks: Lock[]): { property: string; reason: string }[] {
  const out: { property: string; reason: string }[] = [];
  for (const l of locks) {
    const b = GLOBAL_PARAMS.find((x) => x.code === l.code);
    if (!b) out.push({ property: `param_locks.${l.code}`, reason: 'inconnu' });
    else if ((l.min !== undefined && b.min !== undefined && l.min < b.min) || (l.max !== undefined && b.max !== undefined && l.max > b.max)) out.push({ property: `param_locks.${l.code}`, reason: 'desserrement' });
  }
  return out;
}
function withResolution(v: VersionLite): VersionLite {
  return { ...v, resolution: { base_version_id: ids.versionGlobal, base_stamp: 'global:poulet_chair_45j@1.0.0', base_incompatible: false, content: { ...(GLOBAL_DOC as unknown as VersionLite['content']), param_locks: v.content.param_locks ?? [] }, stamp: 'global:poulet_chair_45j@1.0.0+org:poulet_chair_45j@1.0.0', rejected: rejects(v.content.param_locks ?? []) } };
}

export function registerParcoursRoutes(on: On, HttpError: HttpErrorCtor, platformRole: (u: MockUser | null, ...roles: string[]) => MockUser): void {

  const globalParcours: ParcoursLite = { id: ids.parcoursGlobal, code: 'poulet_chair_45j', level: 'global', speculation: 'aviculture', mode: 'nouveau', title: 'Poulet de chair en 45 jours', published_version: '1.0.0', open_version: null };
  const orgParcours = (): ParcoursLite => ({ id: ids.parcoursOrg, code: 'poulet_chair_45j', level: 'org', organisation_id: ORG_ID, speculation: 'aviculture', mode: 'surcharge', title: 'Poulet de chair en 45 jours', published_version: null, open_version: { id: orgVersion.id, version: orgVersion.version, status: orgVersion.status } });
  const globalVersion: VersionLite = { id: ids.versionGlobal, parcours_id: ids.parcoursGlobal, version: '1.0.0', status: 'publie', content: GLOBAL_DOC as unknown as VersionLite['content'], content_hash: fakeSha('global') };

  const memberRole = (u: MockUser | null, orgId: string): string => {
    const x = u;
    if (!x) throw new HttpError(401, 'UNAUTHENTICATED', 'Jeton absent ou invalide.');
    const m = x.memberships.find((y) => y.organisation_id === orgId);
    if (!m) throw new HttpError(404, 'NOT_FOUND', 'Élément introuvable.'); // autre Structure : meme reponse que « inexistant » (SEC-PARC-02)
    return m.role;
  };
  const allow = (role: string, ...roles: string[]) => {
    if (!roles.includes(role)) throw new HttpError(403, 'PARC-ROLE', "Vous n'avez pas accès à cette fonction.");
  };

  /* ---- attestations d'expert (platform_admin seulement) */
  on('GET', '/admin/expert-attestations', ({ user, query }) => {
    platformRole(user, 'platform_admin');
    const status = query.get('status');
    return { data: attestations.filter((a) => !status || a.status === status), next_cursor: null };
  });
  on('POST', '/admin/expert-attestations', ({ user, body }) => {
    const u = platformRole(user, 'platform_admin');
    const b = (body ?? {}) as Record<string, unknown>;
    if (b.user_id === u.id) throw new HttpError(422, 'PARC-AUTO-ATTRIBUTION', "Un administrateur ne peut pas attester son propre compte.", undefined, { rule: 'PARC-AUTO-ATTRIBUTION' });
    if (typeof b.credential_ref !== 'string' || b.credential_ref.length < 3) throw new HttpError(422, 'VALIDATION_ERROR', 'Entrée invalide.', { credential_ref: 'entre 3 et 100 caractères' });
    const max = new Date(); max.setFullYear(max.getFullYear() + 2);
    if (typeof b.expires_on !== 'string' || b.expires_on > max.toISOString().slice(0, 10)) throw new HttpError(422, 'VALIDATION_ERROR', 'Entrée invalide.', { expires_on: 'deux ans au plus' });
    const existing = attestations.find((a) => a.id === b.id);
    if (existing) return existing; // idempotent
    // la reference du justificatif est gardee cote serveur seulement : jamais renvoyee
    const view: ExpertAttestationView = {
      id: String(b.id),
      user_id: String(b.user_id),
      quality: b.quality as ExpertAttestationView['quality'],
      country: String(b.country),
      scope: b.scope as ExpertAttestationView['scope'],
      organisation_id: (b.organisation_id as string | undefined) ?? null,
      verified_by: u.id,
      verified_by_name: u.name,
      verified_at: new Date().toISOString(),
      expires_on: String(b.expires_on),
      status: 'active',
    };
    attestations = [view, ...attestations];
    return view;
  });
  on('POST', '/admin/expert-attestations/:id/revoke', ({ user, body }, p) => {
    platformRole(user, 'platform_admin');
    const b = (body ?? {}) as { reason?: unknown; fraud?: unknown };
    if (typeof b.reason !== 'string' || b.reason.trim().length < 10 || typeof b.fraud !== 'boolean') throw new HttpError(422, 'VALIDATION_ERROR', 'Entrée invalide.', { reason: 'au moins 10 caractères' });
    const a = attestations.find((x) => x.id === p.id);
    if (!a) throw new HttpError(404, 'NOT_FOUND', 'Élément introuvable.');
    a.status = 'retiree';
    a.revoked_reason = b.reason.trim();
    return a;
  });

  on('POST', '/admin/accounts/search', ({ user, body }) => {
    platformRole(user, 'platform_admin');
    const q = String((body as { q?: unknown } | null)?.q ?? '').trim().toLowerCase();
    if (q.length < 3) throw new HttpError(422, 'VALIDATION_ERROR', 'Entrée invalide.', { q: '3 caractères au moins' });
    return { data: ACCOUNTS.filter((a) => a.display_name.toLowerCase().includes(q)).slice(0, 10) };
  });
  on('GET', '/admin/expert-attestations/:id/revoke-preview', ({ user, query }, p) => {
    platformRole(user, 'platform_admin');
    if (!attestations.some((x) => x.id === p.id)) throw new HttpError(404, 'NOT_FOUND', 'Élément introuvable.');
    const fraud = query.get('fraud') === 'true';
    const eff: RevokeEffects = fraud
      ? { fraud, versions_suspended: 1, enrollments_affected: 37, farms_affected: 12, versions: [{ version_id: ids.versionGlobal, stamp: 'global:poulet_chair_45j@1.0.0', title: 'Poulet de chair en 45 jours' }] }
      : { fraud, versions_suspended: 0, enrollments_affected: 0, farms_affected: 0, versions: [] };
    return eff;
  });

  on('GET', '/organisations/:orgId/parcours-messaging', ({ user }, p) => {
    allow(memberRole(user, p.orgId), 'admin');
    return messagingView();
  });
  on('PUT', '/organisations/:orgId/parcours-messaging', ({ user, body }, p) => {
    allow(memberRole(user, p.orgId), 'admin');
    const b = body as OrgMessagingDto;
    const issues: { path: string; code: string; message: string }[] = [];
    if (b.limits.external_per_farm_day > 2) issues.push({ path: 'limits.external_per_farm_day', code: 'plafond', message: 'Au plus 2 messages externes par ferme et par jour.' });
    if (b.limits.max_relances_per_task > 3) issues.push({ path: 'limits.max_relances_per_task', code: 'plafond', message: 'Au plus 3 relances par tâche.' });
    if (issues.length) throw new HttpError(422, 'PARC-QUOTA-PLAFOND', 'Plafond dépassé.', undefined, { issues });
    messaging = b;
    return messagingView();
  });

  /* ---- apport et ajustements d'une Structure */
  on('GET', '/organisations/:orgId/parcours-impact', ({ user, query }, p) => {
    allow(memberRole(user, p.orgId), 'admin', 'veterinaire');
    const period = query.get('period');
    if (!period || !/^\d{4}-(Q[1-4]|S[12])$/.test(period)) throw new HttpError(422, 'VALIDATION_ERROR', 'Entrée invalide.', { period: 'période attendue (ex. 2026-S2)' });
    return impact(period, query.get('speculation'));
  });
  on('GET', '/organisations/:orgId/parcours-adjustments', ({ user, query }, p) => {
    const role = memberRole(user, p.orgId);
    allow(role, 'admin', 'agent');
    if (!/^\d{4}-(Q[1-4]|S[12])$/.test(query.get('period') ?? '')) throw new HttpError(422, 'VALIDATION_ERROR', 'Entrée invalide.', { period: 'période attendue (ex. 2026-S2)' });
    return adjustments();
  });

  /* ---- studio : seulement ce que l'ecran des verrous lit et ecrit */
  on('GET', '/studio/parcours', ({ user, query }) => {
    if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Jeton absent ou invalide.');
    if (query.get('level') === 'global') {
      // la liste globale n'est pas servie a un administrateur de Structure (portee)
      if (!user.platform_roles.some((r) => ['platform_admin', 'param_author', 'param_publisher'].includes(r))) throw new HttpError(403, 'PARC-ROLE', "Vous n'avez pas accès à cette fonction.");
      return { data: [globalParcours], next_cursor: null };
    }
    return { data: user.memberships.some((m) => m.organisation_id === ORG_ID) ? [orgParcours()] : [], next_cursor: null };
  });
  on('GET', '/studio/parcours/:id', ({ user }, p) => {
    if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Jeton absent ou invalide.');
    if (p.id === ids.parcoursGlobal) return { parcours: globalParcours, versions: [globalVersion] };
    if (p.id === ids.parcoursOrg) return { parcours: orgParcours(), versions: [orgVersion] };
    throw new HttpError(404, 'NOT_FOUND', 'Élément introuvable.');
  });
  on('GET', '/studio/parcours-versions/:id', ({ user }, p) => {
    if (!user) throw new HttpError(401, 'UNAUTHENTICATED', 'Jeton absent ou invalide.');
    if (p.id === ids.versionOrg) return withResolution(orgVersion);
    if (p.id === ids.versionGlobal) return globalVersion;
    throw new HttpError(404, 'NOT_FOUND', 'Élément introuvable.');
  });
  on('PATCH', '/studio/parcours-versions/:id', ({ user, body }, p) => {
    const role = memberRole(user, ORG_ID);
    allow(role, 'admin');
    if (p.id !== ids.versionOrg) throw new HttpError(404, 'NOT_FOUND', 'Élément introuvable.');
    const b = (body ?? {}) as { content?: VersionLite['content']; expected_content_hash?: string };
    if (b.expected_content_hash !== orgVersion.content_hash) throw new HttpError(409, 'PARC-EMPREINTE', 'Ce brouillon a changé depuis votre ouverture.');
    if (!b.content) throw new HttpError(422, 'VALIDATION_ERROR', 'Entrée invalide.', { content: 'requis' });
    const rejectedOut = rejects(b.content.param_locks ?? []);
    const rej = new Set(rejectedOut.map((r) => r.property));
    const kept = (b.content.param_locks ?? []).filter((l) => !rej.has(`param_locks.${l.code}`));
    b.content = { ...b.content, param_locks: kept };
    orgVersion = { ...orgVersion, content: b.content, content_hash: fakeSha(JSON.stringify(b.content)) };
    const out = withResolution(orgVersion);
    return { ...out, resolution: out.resolution ? { ...out.resolution, rejected: rejectedOut } : out.resolution };
  });
}
