/**
 * Serveur simule du studio des parcours (WEB-PARC-01), aligne sur docs/contracts/parcours.openapi.json 0.2.0.
 * Charge seulement avec le transport simule (mode mock et tests) : jamais dans le bundle de production.
 * Il rejoue les regles que le serveur imposera (MP-PARC-04) : machine d'etats x-transitions, quatre yeux, empreinte, marques « a valider »
 * non effacables par l'auteur, 404 identique hors portee. Hypothese de demonstration : un « expert attesté » est un utilisateur
 * qui porte param_reviewer ; les attestations reelles viennent du serveur (voir docs/plan/questions.md).
 */
import type {
  CreateParcoursDto,
  MarkerRef,
  DiffView,
  Issue,
  ParcoursAction,
  ParcoursDocument,
  ParcoursStatus,
  ParcoursSummary,
  ParcoursVersionView,
  PatchVersionDto,
  SimulateDto,
  SimulationView,
  TaskOccurrence,
  TransitionDto,
  TransitionRecord,
  ValidationResult,
} from '../api/parcours';
import { budgetPreview, countToValidate, SECTION_LIST } from '../studio/parcours/model';
import { ORG_ID, addDays, uid, type MockUser } from './db';
import { PARCOURS_MOCK_IDS, resetOrgParcoursMock } from './parcoursOrg';

export { PARCOURS_MOCK_IDS };

type HttpErrorCtor = new (status: number, code: string, message: string, fields?: Record<string, string>, details?: Record<string, unknown>) => Error;
type Ctx = { query: URLSearchParams; body: unknown; user: MockUser | null };
type On = (method: string, pattern: string, h: (ctx: Ctx, p: Record<string, string>) => unknown) => void;

const AUTHOR = 'u-jeanmarc';

export function fakeHash(text: string): string {
  let h = 2166136261;
  let out = '';
  for (let i = 0; i < 8; i++) {
    for (let j = 0; j < text.length; j++) h = Math.imul(h ^ (text.charCodeAt(j) + i), 16777619);
    out += (h >>> 0).toString(16).padStart(8, '0');
  }
  return out;
}
const hashOf = (c: ParcoursDocument) => fakeHash(JSON.stringify(c));
const ago = (h: number) => new Date(Date.now() - h * 3_600_000).toISOString();

/* --------------------------------------------------------------- donnees */

const SRC = {
  EST: { code: 'estimation_marche', kind: 'autre', title: 'Estimation de marche, a confirmer par l expert', publisher: 'Equipe parametrage', year: 2026 },
  COBB22: { code: 'cobb_guide_2022', kind: 'fabricant', title: 'Guide d elevage poulet de chair', publisher: 'Cobb-Vantress', year: 2022, url: 'https://www.cobb-vantress.com/guide' },
  OMSA: { code: 'omsa_code_6_5', kind: 'omsa', title: 'Code sanitaire pour les animaux terrestres, chapitre 6.5', publisher: 'OMSA (WOAH)', year: 2023, url: 'https://www.woah.org/code' },
  SPC: { code: 'spc_2022', kind: 'minepia', title: 'Prix moyens des intrants avicoles', publisher: 'MINEPIA', year: 2022 },
} as const;

function chairDoc(version: string, level: 'global' | 'org' = 'global'): ParcoursDocument {
  const e = ['estimation_marche'];
  const doc: ParcoursDocument = {
    kind: 'parcours',
    code: 'poulet_chair_45j',
    version,
    level,
    speculation: 'volaille',
    production_type: 'chair',
    subject: { type: 'batch', species: 'poulet' },
    title_key: 'parcours.titre',
    summary_key: 'parcours.resume',
    duration_days: 45,
    difficulte: 'moyen',
    lead_days: 21,
    upgrade: 'nouveaux_lots',
    a_valider: true,
    start_date_adjust: { max_days_before: 30, max_days_after: 90 },
    allow_personal_tasks: true,
    phases: [
      { code: 'preparation', from_day: -21, to_day: -1, label_key: 'phase.preparation', goal_key: 'phase.preparation.but', sources: ['omsa_code_6_5'], a_valider: true },
      { code: 'demarrage', from_day: 0, to_day: 13, label_key: 'phase.demarrage', goal_key: 'phase.demarrage.but', sources: ['cobb_guide_2022'] },
      { code: 'croissance', from_day: 14, to_day: 34, label_key: 'phase.croissance', sources: e },
      { code: 'finition', from_day: 35, to_day: 44, label_key: 'phase.finition', sources: e },
      { code: 'vente_vide', from_day: 45, to_day: 59, label_key: 'phase.vente_vide', sources: e },
    ],
    milestones: [{ code: 'jalon_vente', day: 45, max_shift_days: 3, label_key: 'jalon.vente', sources: e, a_valider: true }],
    tasks: [
      { code: 'lavage_desinfection', phase: 'preparation', day: -21, window: { before_days: 7, after_days: 3 }, category: 'biosecurite', critical: true, reminder: { enabled: true, channel_class: 'externe' }, measure: { type: 'texte' }, label_key: 'tache.lavage', sources: e, a_valider: true },
      { code: 'prechauffage', phase: 'preparation', day: -1, window: { before_days: 0, after_days: 0 }, category: 'ambiance', critical: true, reminder: { enabled: true }, measure: { type: 'decimal', unit: '°C', min: 0, max: 45 }, label_key: 'tache.prechauffage', sources: ['cobb_guide_2022'] },
      { code: 'reception_poussins', phase: 'demarrage', day: 0, window: { before_days: 0, after_days: 0 }, category: 'effectif', critical: true, reminder: { enabled: true }, measure: { type: 'nombre', link: 'daily_log' }, label_key: 'tache.reception', sources: e },
      { code: 'pesee_hebdo', phase: 'demarrage', every_days: 7, from_day: 7, to_day: 44, window: { before_days: 1, after_days: 1 }, window_adjust: { before_max: 2, after_max: 2 }, category: 'pesee', critical: false, reminder: { enabled: true, channel_class: 'app', farm_can_disable: true }, measure: { type: 'decimal', unit: 'g', min: 0, max: 6000, link: 'weighing' }, label_key: 'tache.pesee', sources: e, field_sources: { window: e, every_days: ['cobb_guide_2022'] }, a_valider: true },
      { code: 'aliment_croissance', phase: 'croissance', day_param: 'jour_bascule_croissance', window: { before_days: 2, after_days: 2 }, category: 'alimentation', critical: false, reminder: { enabled: true }, measure: { type: 'aucune' }, label_key: 'tache.bascule', sources: ['cobb_guide_2022'] },
      { code: 'vente', phase: 'finition', day_param: 'age_vente_j', window: { before_days: 10, after_days: 3 }, category: 'vente', critical: false, reminder: { enabled: true }, measure: { type: 'nombre' }, label_key: 'tache.vente', sources: e },
    ],
    health_steps: [
      { code: 'nd_bi_j0', disease: 'newcastle', offset_days: 0, window: { before_days: 0, after_days: 1 }, route: 'nebulisation', withdrawal_meat_days: 0, critical: true, label_key: 'soin.nd_bi', sources: e, a_valider: true },
      { code: 'gumboro_j12', disease: 'gumboro', offset_days: 12, window: { before_days: 2, after_days: 2 }, route: 'eau_de_boisson', withdrawal_meat_days: 0, critical: true, label_key: 'soin.gumboro', sources: ['omsa_code_6_5'], a_valider: true },
    ],
    feeding: [
      { code: 'ration_demarrage', phase: 'demarrage', stock_item: 'aliment_demarrage', ration_g_per_subject_day: 40, water_ml_per_subject_day: 80, sources: ['cobb_guide_2022'] },
      { code: 'ration_croissance', phase: 'croissance', stock_item: 'aliment_croissance', ration_g_per_subject_day: 115, sources: e, a_valider: true },
    ],
    biosecurity: [
      { code: 'pediluve', phase: 'demarrage', critical: true, label_key: 'bio.pediluve', sources: ['omsa_code_6_5'] },
      { code: 'registre_visiteurs', label_key: 'bio.visiteurs', sources: ['omsa_code_6_5'] },
    ],
    kpis: [
      { code: 'mortalite', kpi: 'mortalite_cumulee', unit: '%', direction: 'max', target: 5, tolerance_pct: 20, baseline: true, sources: e },
      { code: 'poids_moyen', kpi: 'poids_moyen_g', unit: 'g', direction: 'min', curve: [{ day: 7, value: 170 }, { day: 42, value: 2300 }], tolerance_pct: 10, sources: e, a_valider: true },
    ],
    alerts: [
      { code: 'mortalite_par_age', kpi: 'mortalite', op: '>', threshold_curve: [{ day: 0, value: 1 }, { day: 14, value: 2.5 }, { day: 44, value: 5 }], severity: 'attention', label_key: 'alerte.mortalite_par_age', sources: e },
      { code: 'mortalite_critique', kpi: 'mortalite', op: '>=', threshold: 8, severity: 'critique', propose: 'disease_signal', blocks: ['ventes', 'mouvements'], label_key: 'alerte.mortalite_critique', sources: ['omsa_code_6_5'] },
    ],
    params: [
      { code: 'age_vente_j', type: 'integer', default: 45, min: 35, max: 56, adjustable: true, unit: 'j', label_key: 'param.age_vente', sources: e },
      { code: 'jour_bascule_croissance', type: 'integer', default: 14, min: 10, max: 18, adjustable: false, unit: 'j', label_key: 'param.bascule', sources: ['cobb_guide_2022'] },
      { code: 'mortalite_cible_pct', type: 'decimal', default: 5, min: 2, max: 10, adjustable: true, unit: '%', label_key: 'param.mortalite', sources: e },
      { code: 'densite_finale', type: 'decimal', default: version === '1.0.0' ? 10 : 16, min: 6, max: 14, adjustable: true, unit: '/m²', label_key: 'param.densite', sources: e },
      { code: 'duree_vide_sanitaire_j', type: 'integer', default: 21, min: 14, max: 60, adjustable: true, unit: 'j', label_key: 'param.vide', sources: e },
      { code: 'delai_retrait_j', type: 'integer', default: 5, min: 5, max: 5, adjustable: false, sanitary: true, unit: 'j', label_key: 'param.retrait', sources: ['omsa_code_6_5'] },
      { code: 'aliment_total_kg', type: 'decimal', default: 4.25, min: 3, max: 6, adjustable: false, unit: 'kg', label_key: 'param.aliment', sources: ['cobb_guide_2022'] },
      { code: 'prix_poussin', type: 'money', by_currency: { XAF: { default: 500, min: 200, max: 1500 } }, adjustable: true, unit: 'unité', label_key: 'param.prix_poussin', sources: ['spc_2022'] },
      { code: 'prix_aliment_kg', type: 'money', by_currency: { XAF: { default: 425, min: 200, max: 900 } }, adjustable: true, unit: 'kg', label_key: 'param.prix_aliment', sources: ['spc_2022'] },
      { code: 'prix_vente_poulet', type: 'money', by_currency: { XAF: { default: 3000, min: 1500, max: 7000 } }, adjustable: true, unit: 'unité', label_key: 'param.prix_vente', sources: ['spc_2022'] },
    ],
    budget_lines: [
      { code: 'poussins', kind: 'cout', basis: 'sujet_initial', quantity: 1, unit: 'pièce', price_param: 'prix_poussin', label_key: 'budget.poussins', sources: ['spc_2022'] },
      { code: 'aliment', kind: 'cout', basis: 'sujet_initial', quantity_param: 'aliment_total_kg', unit: 'kg', price_param: 'prix_aliment_kg', label_key: 'budget.aliment', sources: ['spc_2022'] },
      { code: 'vente', kind: 'recette', basis: 'sujet_final', quantity: 1, unit: 'pièce', price_param: 'prix_vente_poulet', label_key: 'budget.vente', sources: ['spc_2022'] },
    ],
    budget_loss_param: 'mortalite_cible_pct',
    sources: Object.values(SRC).map((s) => ({ ...s })) as ParcoursDocument['sources'],
    i18n: {
      fr: {
        'parcours.titre': 'Poulet de chair en 45 jours',
        'parcours.resume': 'Bande de poulets de chair, de la préparation du bâtiment à la vente.',
        'phase.preparation': 'Préparation',
        'phase.preparation.but': 'Bâtiment lavé, désinfecté, vide fait, préchauffé',
        'phase.demarrage': 'Démarrage',
        'phase.demarrage.but': 'Poids à 7 jours et mortalité de départ',
        'phase.croissance': 'Croissance',
        'phase.finition': 'Finition',
        'phase.vente_vide': 'Vente et vide sanitaire',
        'jalon.vente': 'Jalon de vente',
        'tache.lavage': 'Laver et désinfecter le bâtiment',
        'tache.prechauffage': 'Préchauffer le bâtiment 24 h',
        'tache.reception': 'Recevoir et compter les poussins',
        'tache.pesee': 'Peser 10 oiseaux',
        'tache.bascule': "Passer à l'aliment croissance",
        'tache.vente': 'Vendre la bande',
        'soin.nd_bi': 'Newcastle + bronchite',
        'soin.gumboro': 'Gumboro',
        'bio.pediluve': 'Pédiluve à l’entrée',
        'bio.visiteurs': 'Registre des visiteurs',
        'alerte.mortalite_par_age': "Mortalité plus haute que prévu pour l'âge",
        'alerte.mortalite_critique': 'Mortalité très forte',
        'param.age_vente': 'Âge de vente',
        'param.bascule': "Jour du passage à l'aliment croissance",
        'param.mortalite': 'Mortalité prévue',
        'param.densite': 'Densité en fin de bande',
        'param.vide': 'Durée du vide sanitaire',
        'param.retrait': 'Délai de retrait',
        'param.aliment': 'Aliment par oiseau',
        'param.prix_poussin': "Prix d'un poussin",
        'param.prix_aliment': "Prix de l'aliment",
        'param.prix_vente': "Prix de vente d'un poulet",
        'budget.poussins': 'Poussins',
        'budget.aliment': 'Aliment',
        'budget.vente': 'Vente de poulets',
      },
      en: { 'parcours.titre': 'Broiler chicken, 45 days', 'tache.pesee': 'Weigh 10 birds', 'phase.preparation': 'Preparation' },
    },
  };
  if (level === 'org') {
    doc.base = { code: 'poulet_chair_45j', version_range: '^1.0.0' };
    doc.param_locks = [
      { code: 'age_vente_j', min: 38, max: 45 },
      { code: 'densite_finale', min: 6, max: 12 },
    ];
  }
  return doc;
}

/** Document de surcharge seul (decision de l'architecte) : `base`, `param_locks`, elements ajoutes ; jamais les parametres du parent. */
function overlayDoc(version: string): ParcoursDocument {
  return {
    kind: 'parcours',
    code: 'poulet_chair_45j',
    version,
    level: 'org',
    base: { code: 'poulet_chair_45j', version_range: '^1.0.0' },
    param_locks: [{ code: 'duree_vide_sanitaire_j', adjustable: false, value: 21 }],
  };
}

function miniDoc(code: string, title: string, speculation: string, version: string, subject: 'batch' | 'dog' | 'animal' = 'batch'): ParcoursDocument {
  return {
    kind: 'parcours',
    code,
    version,
    level: 'global',
    speculation,
    subject: { type: subject, species: speculation },
    title_key: 't',
    duration_days: 90,
    upgrade: 'nouveaux_lots',
    phases: [{ code: 'debut', from_day: 0, to_day: 89, label_key: 'p.debut', sources: ['estimation_marche'] }],
    tasks: [{ code: 'controle', phase: 'debut', day: 7, category: 'suivi', label_key: 'k.controle', sources: ['estimation_marche'] }],
    params: [],
    sources: [{ ...SRC.EST }] as ParcoursDocument['sources'],
    i18n: { fr: { t: title, 'p.debut': 'Début', 'k.controle': 'Contrôle de suivi' } },
  };
}

interface Rec {
  summary: ParcoursSummary;
  versions: ParcoursVersionView[];
}
const recs: Rec[] = [];
const history = new Map<string, TransitionRecord[]>();

function mkVersion(id: string, parcoursId: string, status: ParcoursStatus, content: ParcoursDocument, extra: Partial<ParcoursVersionView> = {}): ParcoursVersionView {
  return {
    id,
    parcours_id: parcoursId,
    version: content.version,
    status,
    content,
    content_hash: hashOf(content),
    author_id: AUTHOR,
    editors: [AUTHOR],
    markers: countToValidate(content),
    attestation: null,
    upgrade: 'nouveaux_lots',
    changelog: null,
    created_at: ago(24 * 8),
    ...extra,
  };
}

function seed() {
  recs.length = 0;
  history.clear();
  const add = (id: string, code: string, spec: string, level: 'global' | 'org', mode: ParcoursSummary['mode'], versions: ParcoursVersionView[], extra: Partial<ParcoursSummary> = {}) => {
    const pub = versions.find((v) => v.status === 'publie');
    const open = versions.find((v) => v.status !== 'publie' && v.status !== 'archive') ?? null;
    const title = versions[0].content.i18n?.fr?.[versions[0].content.title_key ?? 't'] ?? code;
    recs.push({
      summary: {
        id, code, level, speculation: spec, subject_type: versions[0].content.subject?.type, mode, title,
        published_version: pub?.version ?? null,
        open_version: open ? { id: open.id, version: open.version, status: open.status as 'brouillon' } : null,
        updated_at: ago(24), ...(level === 'org' ? { organisation_id: ORG_ID } : {}), ...extra,
      },
      versions,
    });
    for (const v of versions) history.set(v.id, [{ id: uid(), version_id: v.id, action: 'creer', from: null, to: 'brouillon', actor_id: AUTHOR, actor_name: 'Jean-Marc Ekotto', actor_roles: ['param_author'], at: v.created_at, content_hash_before: null, content_hash_after: v.content_hash }]);
  };
  const att = { validator_display: 'Dr Aline Ngono', quality: 'veterinaire' as const, validated_at: ago(24 * 30), content_hash: '' };
  const v100 = chairDoc('1.0.0');
  const v100v = mkVersion(PARCOURS_MOCK_IDS.versionGlobal, PARCOURS_MOCK_IDS.parcoursGlobal, 'publie', { ...v100, a_valider: false, phases: v100.phases!.map((p) => ({ ...p, a_valider: false })), tasks: v100.tasks!.map((t) => ({ ...t, a_valider: false })), health_steps: v100.health_steps!.map((h) => ({ ...h, a_valider: false })), feeding: v100.feeding!.map((f) => ({ ...f, a_valider: false })), kpis: v100.kpis!.map((k) => ({ ...k, a_valider: false })) }, { published_at: ago(24 * 30), allowed_actions: [] });
  v100v.attestation = { ...att, content_hash: v100v.content_hash };
  const v110 = mkVersion('pv-chair-110', PARCOURS_MOCK_IDS.parcoursGlobal, 'brouillon', chairDoc('1.1.0'), { created_at: ago(48) });
  add(PARCOURS_MOCK_IDS.parcoursGlobal, 'poulet_chair_45j', 'volaille', 'global', 'nouveau', [v100v, v110]);
  add('p-pondeuse', 'pondeuse_78s', 'volaille', 'global', 'nouveau', [mkVersion('pv-pondeuse-010', 'p-pondeuse', 'en_revision', { ...miniDoc('pondeuse_78s', 'Poule pondeuse 78 semaines', 'volaille', '0.1.0'), a_valider: true, tasks: [{ code: 'controle', day: 7, category: 'suivi', label_key: 'k.controle', sources: ['estimation_marche'], a_valider: true }] })]);
  const local = mkVersion('pv-local-100', 'p-local', 'valide', miniDoc('local_ameliore_84j', 'Poulet local amélioré en 84 jours', 'volaille', '1.0.0'));
  local.attestation = { ...att, content_hash: local.content_hash };
  add('p-local', 'local_ameliore_84j', 'volaille', 'global', 'nouveau', [local]);
  const coop = mkVersion(PARCOURS_MOCK_IDS.versionOrg, PARCOURS_MOCK_IDS.parcoursOrg, 'brouillon', overlayDoc('1.0.0'), { editors: ['u-aicha'], author_id: 'u-aicha' });
  add(PARCOURS_MOCK_IDS.parcoursOrg, 'poulet_chair_45j', 'volaille', 'org', 'surcharge', [coop]);
  add('p-repro', 'reproduction_portee', 'canin', 'global', 'nouveau', [mkVersion('pv-repro-010', 'p-repro', 'brouillon', { ...miniDoc('reproduction_portee', 'Élevage canin : reproduction et portée', 'canin', '0.1.0', 'dog'), a_valider: true })]);
  const adulte = mkVersion('pv-adulte-100', 'p-adulte', 'publie', miniDoc('adulte_annuel', "Suivi d'un chien adulte", 'canin', '1.0.0', 'dog'));
  adulte.attestation = { ...att, content_hash: adulte.content_hash };
  add('p-adulte', 'adulte_annuel', 'canin', 'global', 'nouveau', [adulte]);
  const pension = mkVersion('pv-pension-090', 'p-pension', 'archive', miniDoc('sejour_pension_dressage', 'Séjour en pension ou en dressage', 'canin', '0.9.0', 'dog'));
  pension.attestation = { ...att, content_hash: pension.content_hash };
  add('p-pension', 'sejour_pension_dressage', 'canin', 'global', 'nouveau', [pension], { published_version: '0.9.0' });
  const porc = mkVersion('pv-porc-100', 'p-porc', 'publie', miniDoc('porc_engraissement', "Porc d'engraissement", 'porcins', '1.0.0'), { suspended: true });
  porc.attestation = { ...att, content_hash: porc.content_hash };
  add('p-porc', 'porc_engraissement', 'porcins', 'global', 'nouveau', [porc], { suspended: true });
  add('p-tilapia', 'tilapia_etang_6m', 'poisson', 'global', 'nouveau', [mkVersion('pv-tilapia-010', 'p-tilapia', 'brouillon', { ...miniDoc('tilapia_etang_6m', 'Tilapia en étang, 6 mois', 'poisson', '0.1.0'), a_valider: true })]);
  for (const r of recs) for (const v of r.versions) v.allowed_actions = [];
}
seed();
/** Remet les donnees de demonstration a l'etat initial (tests). */
export function resetParcoursMock(): void {
  seed();
  resetOrgParcoursMock();
}
export const mockParcours = { recs, history };

/* ----------------------------------------------------------------- droits */

const has = (u: MockUser, r: string) => (u.platform_roles as string[]).includes(r);
const isAuthor = (u: MockUser) => has(u, 'param_author') || has(u, 'param_publisher');
const isPublisher = (u: MockUser) => has(u, 'param_publisher');
const isExpert = (u: MockUser) => has(u, 'param_reviewer');
const orgAdmin = (u: MockUser) => u.memberships.some((m) => m.organisation_id === ORG_ID && m.role === 'admin');
const platformReader = (u: MockUser) => isAuthor(u) || isExpert(u) || has(u, 'platform_admin');

function visible(r: Rec, u: MockUser): boolean {
  // surcharge org : membres de la Structure, et l'expert attesté qui la valide (hypothese de demonstration : param_reviewer)
  if (r.summary.level === 'org') return r.summary.organisation_id === ORG_ID && (isExpert(u) || u.memberships.some((m) => m.organisation_id === ORG_ID));
  if (platformReader(u)) return true;
  return orgAdmin(u) && r.summary.published_version !== null;
}

function actions(v: ParcoursVersionView, rec: Rec, u: MockUser): ParcoursAction[] {
  const editor = v.editors.includes(u.id) || v.author_id === u.id;
  const org = rec.summary.level === 'org';
  const writer = org ? orgAdmin(u) : isAuthor(u);
  const out: ParcoursAction[] = [];
  if (v.status === 'brouillon' && writer) out.push('soumettre');
  if (v.status === 'en_revision') {
    // valider : un expert non editeur, a tout niveau (SEC-PARC-10, 12) ; l'administrateur de Structure ne valide jamais
    if (isExpert(u) && !editor) out.push('valider');
    if (isExpert(u) || isPublisher(u)) out.push('refuser');
  }
  if (v.status === 'valide') {
    // publier : au niveau global jamais un editeur ; au niveau org l'administrateur auteur PEUT publier (Q-MP04-03)
    if (org ? orgAdmin(u) : isPublisher(u) && !editor) out.push('publier');
    if (isExpert(u) || isPublisher(u)) out.push('renvoyer');
  }
  if (v.status === 'publie' && isPublisher(u)) out.push('archiver', v.suspended ? 'lever_suspension' : 'suspendre');
  if (v.status === 'archive' && isPublisher(u) && v.attestation) out.push('retour_arriere');
  return out;
}
/** Controle des verrous du MOCK, ecrit a part du code teste (model.lockViolations) : pas de circularite. */
function mockLockRejects(parentParams: NonNullable<ParcoursDocument['params']>, locks: NonNullable<ParcoursDocument['param_locks']>): { code: string; reason: 'inconnu' | 'desserrement' }[] {
  const out: { code: string; reason: 'inconnu' | 'desserrement' }[] = [];
  for (const l of locks) {
    const p = parentParams.find((x) => x.code === l.code);
    if (!p) {
      out.push({ code: l.code, reason: 'inconnu' });
      continue;
    }
    const bounds = p.by_currency ? Object.values(p.by_currency)[0] : p;
    const lo = bounds?.min;
    const hi = bounds?.max;
    if ((l.min !== undefined && lo !== undefined && l.min < lo) || (l.max !== undefined && hi !== undefined && l.max > hi)) out.push({ code: l.code, reason: 'desserrement' });
  }
  return out;
}

/** Resolution de la surcharge avec le parent global publie (bornes du parent lisibles ; rejets du moteur). */
function resolve(v: ParcoursVersionView, rec: Rec): ParcoursVersionView['resolution'] {
  if (rec.summary.level !== 'org' || !v.content.base) return null;
  const parent = recs.find((r) => r.summary.level === 'global' && r.summary.code === v.content.base?.code)?.versions.find((x) => x.status === 'publie');
  if (!parent) return { base_version_id: null, base_stamp: null, base_incompatible: true, content: v.content, stamp: `org:${v.content.code}@${v.version}`, rejected: [] };
  const rejected = mockLockRejects(parent.content.params ?? [], v.content.param_locks ?? []).map((x) => ({ property: `param_locks.${x.code}`, reason: x.reason }));
  return { base_version_id: parent.id, base_stamp: `global:${parent.content.code}@${parent.version}`, base_incompatible: false, content: { ...parent.content, param_locks: v.content.param_locks }, stamp: `global:${parent.content.code}@${parent.version}+org:${v.content.code}@${v.version}`, rejected };
}
const view = (v: ParcoursVersionView, rec: Rec, u: MockUser): ParcoursVersionView => ({ ...v, markers: countToValidate(v.content), marked: markerRefs(v.content), allowed_actions: actions(v, rec, u), resolution: resolve(v, rec) });

/* ----------------------------------------------------------------- moteur */

export function checkDocument(doc: ParcoursDocument): ValidationResult {
  const errors: Issue[] = [];
  const warnings: Issue[] = [];
  const params = new Map((doc.params ?? []).map((p) => [p.code, p]));
  const sources = new Set((doc.sources ?? []).map((s) => s.code));
  const duration = doc.duration_days ?? 3650;
  for (const p of doc.params ?? []) {
    if (p.type === 'integer' || p.type === 'decimal') {
      if (typeof p.default === 'number' && p.min !== undefined && p.max !== undefined && (p.default < p.min || p.default > p.max))
        errors.push({ path: `params[${p.code}].default`, code: 'param_default_out_of_range', message: `Le défaut (${p.default}) est hors des bornes ${p.min} – ${p.max}.` });
    }
    if (p.type === 'money') for (const [cur, b] of Object.entries(p.by_currency ?? {})) if (!Number.isInteger(b.default)) errors.push({ path: `params[${p.code}].by_currency.${cur}.default`, code: 'montant_non_entier', message: 'Montant en entier d’unité mineure.' });
    if (p.sanitary && p.adjustable) errors.push({ path: `params[${p.code}].adjustable`, code: 'param_sanitaire_ajustable', message: 'Un paramètre sanitaire ne peut pas être ajustable.' });
  }
  for (const t of doc.tasks ?? []) {
    if (t.day_param) {
      const p = params.get(t.day_param);
      if (!p) errors.push({ path: `tasks[${t.code}].day_param`, code: 'param_inconnu', message: `Le paramètre ${t.day_param} n’existe pas.` });
      else if (p.max !== undefined && p.max > duration - 1 && t.phase === 'finition')
        errors.push({ path: `tasks[${t.code}].day_param`, code: 'task_range_invalid', message: `La tâche « ${t.code} » peut tomber après la fin du parcours (borne max de ${p.code} : ${p.max}).` });
    }
    for (const s of t.sources) if (!sources.has(s)) errors.push({ path: `tasks[${t.code}].sources`, code: 'source_inconnue', message: `Source ${s} absente de la liste.` });
  }
  const phases = [...(doc.phases ?? [])].sort((a, b) => a.from_day - b.from_day);
  phases.forEach((p, i) => {
    if (p.to_day < p.from_day) errors.push({ path: `phases[${p.code}]`, code: 'phase_invalide', message: 'La fin précède le début.' });
    if (i > 0 && p.from_day <= phases[i - 1].to_day) errors.push({ path: `phases[${p.code}].from_day`, code: 'phase_chevauchement', message: 'Phases contiguës, sans chevauchement.' });
  });
  for (const h of doc.health_steps ?? []) {
    if ((h.withdrawal_meat_days ?? 0) > 0 && h.sources.length === 0) errors.push({ path: `health_steps[${h.code}].withdrawal_meat_days`, code: 'source_sanitaire_requise', message: 'Valeur sanitaire sans source.' });
  }
  if ((doc.health_steps ?? []).length === 0 && (doc.speculation ?? '') !== '') warnings.push({ path: 'health_steps', code: 'protocole_vide', message: 'Aucun protocole sanitaire : un vétérinaire devra le confirmer.' });
  return { valid: errors.length === 0, errors, warnings };
}

type Item = { code: string; a_valider?: boolean };
const LIST_KEYS = [...(Object.values(SECTION_LIST) as string[]), 'milestones'];
function lists(doc: ParcoursDocument): [string, Item[]][] {
  return LIST_KEYS.map((k) => [k, (doc as unknown as Record<string, Item[] | undefined>)[k] ?? []]);
}
/** Marques a_valider restantes, dans l'ordre du document : MarkerRef (marque du document : { list: null, code: null }). */
export function markerRefs(doc: ParcoursDocument): MarkerRef[] {
  const out: MarkerRef[] = doc.a_valider ? [{ list: null, code: null }] : [];
  for (const [k, items] of lists(doc)) for (const it of items) if (it.a_valider) out.push({ list: k as MarkerRef['list'], code: it.code });
  return out;
}
const same = (a: MarkerRef, b: MarkerRef) => a.list === b.list && a.code === b.code;
function clearMarkers(doc: ParcoursDocument, refs: MarkerRef[]): ParcoursDocument {
  const next = structuredClone(doc) as ParcoursDocument & Record<string, unknown>;
  if (refs.some((r) => r.list === null)) next.a_valider = false;
  for (const [k, items] of lists(next)) for (const it of items) if (refs.some((r) => r.list === k && r.code === it.code)) it.a_valider = false;
  return next;
}

export function diffDocuments(a: ParcoursDocument, b: ParcoursDocument): DiffView {
  const summary: DiffView['summary'] = {};
  const operations: DiffView['operations'] = [];
  const A = a as unknown as Record<string, Item[] | undefined>;
  const B = b as unknown as Record<string, Item[] | undefined>;
  for (const k of Object.values(SECTION_LIST) as string[]) {
    const la = A[k] ?? [];
    const lb = B[k] ?? [];
    const added = lb.filter((x) => !la.some((y) => y.code === x.code)).map((x) => x.code);
    const removed = la.filter((x) => !lb.some((y) => y.code === x.code)).map((x) => x.code);
    const changed = lb.filter((x) => la.some((y) => y.code === x.code && JSON.stringify(y) !== JSON.stringify(x))).map((x) => x.code);
    for (const c of added) operations.push({ op: 'add', path: `/${k}/${c}`, value: lb.find((x) => x.code === c) });
    for (const c of removed) operations.push({ op: 'remove', path: `/${k}/${c}` });
    for (const c of changed) {
      const x = la.find((y) => y.code === c) as unknown as Record<string, unknown>;
      const y = lb.find((z) => z.code === c) as unknown as Record<string, unknown>;
      for (const f of new Set([...Object.keys(x), ...Object.keys(y)])) if (JSON.stringify(x[f]) !== JSON.stringify(y[f])) operations.push({ op: 'replace', path: `/${k}/${c}/${f}`, value: y[f] });
    }
    if (added.length || removed.length || changed.length) summary[k] = { added, removed, changed };
  }
  const sanitary = ['health_steps', 'biosecurity'].some((k) => summary[k]) || (summary.tasks?.added ?? []).concat(summary.tasks?.changed ?? []).some((c) => (B.tasks as unknown as { code: string; critical?: boolean; sanitary?: boolean }[]).find((t) => t.code === c && (t.critical || t.sanitary)));
  return { from: a.version, to: b.version, operations, summary, sanitary_changed: !!sanitary };
}

/* --------------------------------------------------------------- simulation */

export function simulate(doc: ParcoursDocument, dto: SimulateDto): SimulationView {
  const params = new Map((doc.params ?? []).map((p) => [p.code, p]));
  const out: TaskOccurrence[] = [];
  const startDay = dto.start_day ?? 0;
  const push = (code: string, n: number, day: number, w: { before_days: number; after_days: number } | undefined, critical: boolean, kind: 'tache' | 'soin', phase?: string) => {
    const due = addDays(dto.start_date, day - startDay);
    const ws = addDays(due, -(w?.before_days ?? 0));
    const we = addDays(due, w?.after_days ?? 0);
    const status: TaskOccurrence['status'] = we < dto.today ? 'non_realisee' : ws <= dto.today ? 'en_cours' : 'a_venir';
    out.push({ key: `${code}#${n}`, code, n, kind, day, due_date: due, window_start: ws, window_end: we, phase: phase ?? null, critical, ajuste: false, status, ...(status === 'non_realisee' ? { rattrapable: true } : {}) });
  };
  for (const t of doc.tasks ?? []) {
    if (t.every_days) {
      let n = 1;
      for (let d = t.from_day ?? 0; d <= (t.to_day ?? doc.duration_days ?? 0); d += t.every_days) push(t.code, n++, d, t.window, !!t.critical, 'tache', t.phase);
    } else {
      const d = t.day ?? (t.day_param ? Number(params.get(t.day_param)?.default ?? 0) : 0);
      push(t.code, 1, d, t.window, !!t.critical, 'tache', t.phase);
    }
  }
  for (const h of doc.health_steps ?? []) push(h.code, 1, h.offset_days, h.window, !!h.critical, 'soin');
  out.sort((a, b) => a.due_date.localeCompare(b.due_date) || a.key.localeCompare(b.key));
  const b = budgetPreview(doc, dto.currency, dto.count);
  const day = Math.round((Date.parse(dto.today) - Date.parse(dto.start_date)) / 86_400_000) + startDay;
  const phase = (doc.phases ?? []).find((p) => day >= p.from_day && day <= p.to_day);
  const reminders = out
    .filter((o) => o.window_start >= dto.today && o.window_start <= addDays(dto.today, 7))
    .map((o) => ({ date: o.window_start, code: o.code, kind: 'ouverture', channel: o.critical ? 'externe' : 'app' }));
  return { phase: { code: phase?.code ?? null, day }, occurrences: out, budget: { currency: dto.currency, costs: b.costs ?? 0, revenues: b.revenues ?? 0, margin: b.margin ?? 0, margin_per_subject: b.perSubject }, reminders, adjustments: { ignored: 0, orphan: 0 } };
}

/* --------------------------------------------------------------- routes */

/** Pagination par curseur (decalage) : `limit` (50 par defaut) et `cursor` du contrat. */
function paginate<T>(all: T[], query: URLSearchParams): { data: T[]; next_cursor: string | null } {
  const limit = Math.min(200, Math.max(1, Number(query.get('limit')) || 50));
  const start = Number(query.get('cursor')) || 0;
  const data = all.slice(start, start + limit);
  return { data, next_cursor: start + limit < all.length ? String(start + limit) : null };
}

export function registerParcoursRoutes(on: On, HttpError: HttpErrorCtor, need: (u: MockUser | null) => MockUser): void {
  const E = (s: number, c: string, m: string, details?: Record<string, unknown>) => new HttpError(s, c, m, undefined, details);
  const nf = () => E(404, 'NOT_FOUND', 'Élément introuvable.');
  const findRec = (id: string, u: MockUser) => {
    const r = recs.find((x) => x.summary.id === id);
    if (!r || !visible(r, u)) throw nf();
    return r;
  };
  const findVer = (id: string, u: MockUser) => {
    for (const r of recs) {
      const v = r.versions.find((x) => x.id === id);
      if (v) {
        if (!visible(r, u)) throw nf();
        if (r.summary.level === 'global' && v.status !== 'publie' && !platformReader(u)) throw nf();
        return { r, v };
      }
    }
    throw nf();
  };
  const log = (v: ParcoursVersionView, u: MockUser, action: TransitionRecord['action'], from: ParcoursStatus | null, to: ParcoursStatus, before: string | null, reason?: string) => {
    const list = history.get(v.id) ?? [];
    list.push({ id: uid(), version_id: v.id, action, from, to, actor_id: u.id, actor_name: u.name, actor_roles: u.platform_roles as string[], at: new Date().toISOString(), reason: reason ?? null, content_hash_before: before, content_hash_after: v.content_hash });
    history.set(v.id, list);
  };
  const refresh = (r: Rec) => {
    const pub = r.versions.find((v) => v.status === 'publie');
    const open = r.versions.find((v) => v.status !== 'publie' && v.status !== 'archive');
    r.summary = { ...r.summary, published_version: pub?.version ?? r.summary.published_version, open_version: open ? { id: open.id, version: open.version, status: open.status as 'brouillon' } : null, suspended: pub?.suspended ?? false, updated_at: new Date().toISOString() };
  };

  on('GET', '/studio/parcours', ({ query, user }) => {
    const u = need(user);
    if (!platformReader(u) && !orgAdmin(u)) throw E(403, 'PARC-ROLE', 'Rôle insuffisant.');
    const level = query.get('level');
    const spec = query.get('speculation');
    const status = query.get('status');
    const data = recs
      .filter((r) => visible(r, u))
      .filter((r) => (!level || r.summary.level === level) && (!spec || r.summary.speculation === spec))
      .filter((r) => !status || r.versions.some((v) => v.status === status))
      .map((r) => r.summary);
    return paginate(data, query);
  });

  on('POST', '/studio/parcours', ({ body, user }) => {
    const u = need(user);
    const dto = body as CreateParcoursDto;
    if (dto.level === 'global' && dto.mode !== 'surcharge' && !isAuthor(u)) throw E(403, 'PARC-ROLE', 'Rôle insuffisant.');
    if ((dto.level === 'org' || dto.mode === 'surcharge') && !orgAdmin(u)) throw E(403, 'PARC-ROLE', 'Rôle insuffisant.');
    const same = recs.find((r) => r.summary.id === dto.id);
    if (same) return same.versions[0];
    if (!/^[a-z0-9_]{1,50}$/.test(dto.code)) throw E(422, 'VALIDATION_ERROR', 'Code invalide.');
    if (dto.level === 'org' && !u.memberships.some((m) => m.organisation_id === dto.organisation_id && m.role === 'admin')) throw E(422, 'VALIDATION_ERROR', 'organisation_id : la Structure de l’appelant est requise.', { organisation_id: 'requis' });
    let src: ParcoursVersionView | undefined;
    if (dto.source_version_id) src = findVer(dto.source_version_id, u).v;
    if (dto.mode === 'surcharge' && recs.some((r) => r.summary.level === 'org' && r.summary.code === dto.code && r.summary.organisation_id === ORG_ID)) throw E(409, 'PARC-CODE-PRIS', 'Ce parcours est déjà adapté par votre Structure.');
    if (dto.mode !== 'surcharge' && recs.some((r) => r.summary.code === dto.code && r.summary.level === dto.level)) throw E(409, 'PARC-CODE-PRIS', 'Ce code est déjà pris.');
    const content: ParcoursDocument = structuredClone(dto.content ?? src?.content ?? miniDoc(dto.code, dto.title, dto.speculation ?? 'autre', '0.1.0'));
    content.code = dto.code;
    content.level = dto.level;
    content.version = '0.1.0';
    if (dto.mode === 'surcharge' && src) {
      // le document stocke ne contient QUE la surcharge
      const only: ParcoursDocument = { kind: 'parcours', code: dto.code, version: '0.1.0', level: 'org', base: { code: src.content.code, version_range: `^${src.version}` }, param_locks: [] };
      Object.assign(content, { ...only });
      for (const k of Object.keys(content)) if (!(k in only)) delete (content as unknown as Record<string, unknown>)[k];
    }
    if (dto.mode === 'copie' && src) content.derived_from = { code: src.content.code, version: src.version, content_hash: src.content_hash };
    const vid = dto.version_id ?? uid();
    const v = mkVersion(vid, dto.id, 'brouillon', content, { author_id: u.id, editors: [u.id], created_at: new Date().toISOString() });
    recs.push({
      summary: { id: dto.id, code: dto.code, level: dto.level, ...(dto.level === 'org' ? { organisation_id: ORG_ID } : {}), speculation: content.speculation ?? 'autre', subject_type: content.subject?.type, mode: dto.mode, title: dto.title, published_version: null, open_version: { id: vid, version: '0.1.0', status: 'brouillon' }, updated_at: new Date().toISOString() },
      versions: [v],
    });
    log(v, u, 'creer', null, 'brouillon', null);
    return view(v, recs[recs.length - 1], u);
  });

  on('GET', '/studio/parcours/:parcoursId', ({ user }, p) => {
    const u = need(user);
    const r = findRec(p.parcoursId, u);
    return { parcours: r.summary, versions: r.versions.filter((v) => r.summary.level === 'org' || platformReader(u) || v.status === 'publie').map((v) => view(v, r, u)) };
  });

  on('POST', '/studio/parcours/:parcoursId/versions', ({ body, user }, p) => {
    const u = need(user);
    const r = findRec(p.parcoursId, u);
    const dto = body as { id: string; version?: string; changelog?: string };
    if (r.versions.some((v) => v.id === dto.id)) return view(r.versions.find((v) => v.id === dto.id)!, r, u);
    if (r.versions.some((v) => v.status === 'brouillon' || v.status === 'en_revision' || v.status === 'valide')) throw E(409, 'PARC-BROUILLON-OUVERT', 'Une version est déjà ouverte.');
    const base = [...r.versions].reverse().find((v) => v.status === 'publie') ?? r.versions[r.versions.length - 1];
    const [maj, min] = base.version.split('.').map(Number);
    const content = { ...structuredClone(base.content), version: dto.version ?? `${maj}.${min + 1}.0` };
    const v = mkVersion(dto.id, r.summary.id, 'brouillon', content, { author_id: u.id, editors: [u.id], created_at: new Date().toISOString(), changelog: dto.changelog ?? null });
    r.versions.push(v);
    refresh(r);
    log(v, u, 'creer', null, 'brouillon', null);
    return view(v, r, u);
  });

  on('GET', '/studio/parcours/:parcoursId/diff', ({ query, user }, p) => {
    const u = need(user);
    const r = findRec(p.parcoursId, u);
    const a = r.versions.find((v) => v.version === query.get('from'));
    const b = r.versions.find((v) => v.version === query.get('to'));
    if (!a || !b) throw nf();
    return diffDocuments(a.content, b.content);
  });

  on('GET', '/studio/parcours-versions/:versionId', ({ user }, p) => {
    const u = need(user);
    const { r, v } = findVer(p.versionId, u);
    return view(v, r, u);
  });

  on('PATCH', '/studio/parcours-versions/:versionId', ({ body, user }, p) => {
    const u = need(user);
    const { r, v } = findVer(p.versionId, u);
    const dto = body as PatchVersionDto;
    const writer = r.summary.level === 'org' ? orgAdmin(u) : isAuthor(u);
    if (!writer) throw E(403, 'PARC-ROLE', 'Rôle insuffisant.');
    if (v.status !== 'brouillon') throw E(422, 'PARC-IMMUABLE', 'Une version figée ne se modifie pas : créez une nouvelle version.');
    if (dto.expected_content_hash !== v.content_hash) throw E(409, 'PARC-EMPREINTE', 'Ce brouillon a changé depuis votre ouverture.');
    // SEC-PARC-23 : l'auteur ne retire jamais une marque « a valider » (contrat : 422 PARC-PROVENANCE)
    const after = markerRefs(dto.content);
    if (markerRefs(v.content).some((m) => !after.some((x) => same(x, m)) && (m.list === null || lists(dto.content).some(([k, items]) => k === m.list && items.some((x) => x.code === m.code))))) {
      throw E(422, 'PARC-PROVENANCE', 'Seul l’expert efface une marque « à valider ».', { rule: 'marqueur_non_effacable' });
    }
    if (JSON.stringify(dto.content).length > 256 * 1024) throw E(413, 'PARC-TAILLE', 'Le parcours est trop volumineux.');
    // surcharge : un verrou qui desserre ou inconnu est rejete (ENGINES §9.3) ; le brouillon est enregistre sans lui
    let rejectedOut: { property: string; reason: 'desserrement' | 'inconnu' | 'verrouillee' }[] = [];
    if (r.summary.level === 'org' && dto.content.param_locks) {
      const parent = recs.find((x) => x.summary.level === 'global' && x.summary.code === dto.content.base?.code)?.versions.find((x) => x.status === 'publie');
      const bad = mockLockRejects(parent?.content.params ?? [], dto.content.param_locks);
      rejectedOut = bad.map((x) => ({ property: `param_locks.${x.code}`, reason: x.reason }));
      dto.content = { ...dto.content, param_locks: dto.content.param_locks.filter((l) => !bad.some((x) => x.code === l.code)) };
    }
    const prev = v.content_hash;
    v.content = dto.content;
    v.content_hash = hashOf(dto.content);
    v.markers = countToValidate(dto.content);
    if (!v.editors.includes(u.id)) v.editors.push(u.id);
    if (dto.changelog !== undefined) v.changelog = dto.changelog;
    v.updated_at = new Date().toISOString();
    log(v, u, 'editer', 'brouillon', 'brouillon', prev);
    refresh(r);
    const out = view(v, r, u);
    return rejectedOut.length && out.resolution ? { ...out, resolution: { ...out.resolution, rejected: rejectedOut } } : out;
  });

  on('DELETE', '/studio/parcours-versions/:versionId', ({ user }, p) => {
    const u = need(user);
    const { r, v } = findVer(p.versionId, u);
    if (v.status !== 'brouillon') throw E(422, 'PARC-IMMUABLE', 'Seul un brouillon se supprime.');
    if (!(r.summary.level === 'org' ? orgAdmin(u) : isAuthor(u))) throw E(403, 'PARC-ROLE', 'Rôle insuffisant.');
    r.versions = r.versions.filter((x) => x.id !== v.id);
    if (r.versions.length === 0) recs.splice(recs.indexOf(r), 1);
    else refresh(r);
    return undefined;
  });

  on('POST', '/studio/parcours-versions/:versionId/validate', ({ user }, p) => {
    const u = need(user);
    return checkDocument(findVer(p.versionId, u).v.content);
  });

  on('POST', '/studio/parcours-versions/:versionId/transitions', ({ body, user }, p) => {
    const u = need(user);
    const { r, v } = findVer(p.versionId, u);
    const dto = body as TransitionDto;
    if (!actions(v, r, u).includes(dto.action)) {
      const editor = v.editors.includes(u.id) || v.author_id === u.id;
      if ((dto.action === 'valider' || (dto.action === 'publier' && r.summary.level === 'global')) && editor) throw E(422, 'PARC-QUATRE-YEUX', 'L’auteur ne peut pas valider ni publier sa propre version.', { rule: 'quatre_yeux' });
      if (dto.action === 'valider') throw E(422, 'PARC-EXPERT-REQUIS', 'Une attestation d’expert active est requise.', { rule: 'expert_requis' });
      if (!['soumettre', 'valider', 'refuser', 'renvoyer', 'publier', 'archiver', 'suspendre', 'lever_suspension', 'retour_arriere'].includes(dto.action)) throw E(422, 'VALIDATION_ERROR', 'Action inconnue.');
      throw E(403, 'PARC-ROLE', 'Action non permise dans cet état.');
    }
    if (dto.content_hash !== v.content_hash) throw E(409, 'PARC-EMPREINTE', 'Le contenu a changé depuis votre lecture.');
    if (['refuser', 'renvoyer', 'archiver', 'suspendre', 'lever_suspension', 'retour_arriere'].includes(dto.action) && (dto.reason ?? '').trim().length < 10) throw E(422, 'VALIDATION_ERROR', 'Motif de 10 caractères au moins.', { reason: 'motif requis' } as never);
    const from = v.status;
    const before = v.content_hash;
    const check = checkDocument(v.content);
    switch (dto.action) {
      case 'soumettre':
        if (!check.valid) throw E(422, 'PARC-INVALIDE', 'Le contrôle du moteur échoue.', { issues: check.errors });
        v.status = 'en_revision';
        break;
      case 'valider': {
        if (!check.valid) throw E(422, 'PARC-INVALIDE', 'Le contrôle du moteur échoue.', { issues: check.errors });
        const all = markerRefs(v.content);
        const ack = dto.acknowledged_markers === 'tous' ? all : (dto.acknowledged_markers ?? []);
        const left = all.filter((m) => !ack.some((x) => same(x, m)));
        if (left.length > 0) throw E(422, 'PARC-A-VALIDER', `${left.length} points « à valider » restent ouverts.`, { rule: 'a_valider_ouverts' });
        v.content = clearMarkers(v.content, all);
        v.content_hash = hashOf(v.content);
        v.markers = 0;
        v.attestation = { validator_display: has(u, 'platform_admin') ? null : u.name, quality: 'veterinaire', validated_at: new Date().toISOString(), content_hash: v.content_hash };
        v.status = 'valide';
        break;
      }
      case 'refuser':
      case 'renvoyer':
        v.status = 'brouillon';
        v.attestation = null;
        break;
      case 'publier': {
        if (markerRefs(v.content).length > 0) throw E(422, 'PARC-A-VALIDER', 'Des points « à valider » restent.', { rule: 'a_valider_ouverts' });
        for (const o of r.versions) if (o.status === 'publie') o.status = 'archive';
        v.status = 'publie';
        v.upgrade = dto.upgrade ?? 'nouveaux_lots';
        v.published_at = new Date().toISOString();
        break;
      }
      case 'archiver':
        v.status = 'archive';
        v.archived_at = new Date().toISOString();
        break;
      case 'suspendre':
        v.suspended = true;
        break;
      case 'lever_suspension':
        v.suspended = false;
        break;
      case 'retour_arriere': {
        const target = r.versions.find((x) => x.id === dto.to_version_id) ?? v;
        for (const o of r.versions) if (o.status === 'publie') o.status = 'archive';
        target.status = 'publie';
        break;
      }
    }
    log(v, u, dto.action, from, v.status, before, dto.reason ?? dto.comment);
    refresh(r);
    return view(v, r, u);
  });

  on('GET', '/studio/parcours-versions/:versionId/history', ({ user, query }, p) => {
    const u = need(user);
    findVer(p.versionId, u);
    return paginate([...(history.get(p.versionId) ?? [])].reverse(), query);
  });

  on('POST', '/studio/parcours-versions/:versionId/simulate', ({ body, user }, p) => {
    const u = need(user);
    const { v } = findVer(p.versionId, u);
    const dto = body as SimulateDto;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(dto.start_date) || !/^\d{4}-\d{2}-\d{2}$/.test(dto.today) || !Number.isInteger(dto.count) || dto.count < 1) throw E(422, 'VALIDATION_ERROR', 'Entrée invalide.');
    return simulate(v.content, dto);
  });

}
