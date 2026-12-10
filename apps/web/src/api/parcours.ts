/**
 * Client type du programme Parcours (WEB-PARC-01) : types et appels alignes sur docs/contracts/parcours.openapi.json 0.2.0
 * (D-17 P-1 a P-13) et packages/params/schemas/parcours.schema.json. Les statuts et les actions sont des listes fermees du contrat :
 * le client n'envoie jamais un statut, seulement une action (x-transitions). Teste par parcours.contract.test.ts.
 */
import { http } from './client';
import type { Money, OverlayResolution as ConsoleOverlay, Page, ParamLock } from './parcoursConsole';

export type { Money, Page, ParamLock };

export type UUID = string;
export type Semver = string;

export type ParcoursStatus = 'brouillon' | 'en_revision' | 'valide' | 'publie' | 'archive';
export const PARCOURS_STATUSES: readonly ParcoursStatus[] = ['brouillon', 'en_revision', 'valide', 'publie', 'archive'];
export type ParcoursAction = 'soumettre' | 'valider' | 'refuser' | 'renvoyer' | 'publier' | 'archiver' | 'suspendre' | 'lever_suspension' | 'retour_arriere';
export const PARCOURS_ACTIONS: readonly ParcoursAction[] = ['soumettre', 'valider', 'refuser', 'renvoyer', 'publier', 'archiver', 'suspendre', 'lever_suspension', 'retour_arriere'];
export type UpgradeMode = 'nouveaux_lots' | 'proposee' | 'imposee_sanitaire';
export type Difficulty = 'facile' | 'moyen' | 'exigeant';
export type SubjectType = 'batch' | 'dog' | 'animal';
export type ParcoursLevel = 'global' | 'org';
export type ParcoursMode = 'nouveau' | 'surcharge' | 'copie' | 'duplication';

export interface Issue {
  path: string;
  code: string;
  message: string;
}

/* ------------------------------------------------------------- document */

export interface Provenance {
  origin: 'humain' | 'source' | 'ia';
  tool?: string;
  date?: string;
}
export interface Window {
  before_days: number;
  after_days: number;
}
export interface WindowAdjust {
  before_max: number;
  after_max: number;
}
export interface Reminder {
  enabled: boolean;
  channel_class?: 'app' | 'externe';
  farm_can_disable?: boolean;
}
export type MeasureType = 'aucune' | 'nombre' | 'decimal' | 'booleen' | 'texte' | 'photo';
export type MeasureLink = 'aucun' | 'daily_log' | 'health_event' | 'weighing' | 'stock_movement';
export interface Measure {
  type: MeasureType;
  unit?: string;
  min?: number;
  max?: number;
  link?: MeasureLink;
  label_key?: string;
}

/** Champs communs des elements sources (sources par valeur, marque « a valider », provenance). */
export interface Sourced {
  sources: string[];
  field_sources?: Record<string, string[]>;
  a_valider?: boolean;
  provenance?: Provenance;
}

export interface PhaseDoc extends Sourced {
  code: string;
  from_day: number;
  to_day: number;
  label_key: string;
  goal_key?: string;
}
export interface TaskDoc extends Sourced {
  code: string;
  phase?: string;
  day?: number;
  day_param?: string;
  /** Ecart ajoute a la valeur du parametre (jour = valeur + ecart) ; seulement avec `day_param`. */
  day_param_offset?: number;
  every_days?: number;
  from_day?: number;
  to_day?: number;
  window?: Window;
  window_adjust?: WindowAdjust;
  late_limit_days?: number;
  category: string;
  critical?: boolean;
  sanitary?: boolean;
  reminder?: Reminder;
  measure?: Measure;
  label_key: string;
}
export interface HealthStepDoc extends Sourced {
  code: string;
  disease: string;
  offset_days: number;
  /** Variante : jour donne par un parametre (exclusif de offset_days) ; non editee par la console pour l'instant. */
  day_param?: string;
  day_param_offset?: number;
  window?: Window;
  route?: string;
  stock_item?: string;
  withdrawal_meat_days?: number;
  withdrawal_eggs_days?: number;
  withdrawal_milk_days?: number;
  critical?: boolean;
  label_key: string;
  late_limit_days?: number;
}
export interface FeedingDoc extends Sourced {
  code: string;
  phase: string;
  stock_item: string;
  ration_g_per_subject_day?: number;
  water_ml_per_subject_day?: number;
  ration_pct_biomass?: number;
  note_key?: string;
}
export interface BiosecurityDoc extends Sourced {
  code: string;
  phase?: string;
  checklist?: string;
  critical?: boolean;
  label_key: string;
}
export interface CurvePoint {
  day: number;
  value: number;
}
export interface KpiDoc extends Sourced {
  code: string;
  kpi: string;
  unit?: string;
  direction: 'max' | 'min';
  target?: number;
  curve?: CurvePoint[];
  tolerance_pct?: number;
  baseline?: boolean;
  provisional?: boolean;
}
export interface AlertDoc extends Sourced {
  code: string;
  kpi: string;
  op: '>' | '>=' | '<' | '<=';
  threshold?: number;
  threshold_curve?: CurvePoint[];
  severity: 'info' | 'attention' | 'critique';
  phases?: string[];
  propose?: 'disease_signal' | 'task' | 'service_request';
  label_key?: string;
  blocks?: ('ventes' | 'mouvements')[];
}
/** Montants d'un parametre « money » : entiers en unite mineure, par code de devise ISO 4217 (jamais de devise par defaut). */
export interface MoneyBounds {
  default: number;
  min?: number;
  max?: number;
}
export type ParamType = 'integer' | 'decimal' | 'money' | 'choice';
export interface ParamDoc extends Sourced {
  code: string;
  type: ParamType;
  default?: number | string;
  min?: number;
  max?: number;
  values?: string[];
  by_currency?: Record<string, MoneyBounds>;
  adjustable: boolean;
  unit?: string;
  label_key: string;
  /** Entier >= 1 : integer en unites, money en unite mineure, decimal en milliemes (schema). */
  step?: number;
  sanitary?: boolean;
}
export interface BudgetLineDoc extends Sourced {
  code: string;
  kind: 'cout' | 'recette';
  basis: 'sujet_initial' | 'sujet_final' | 'lot';
  quantity?: number;
  quantity_param?: string;
  unit?: string;
  price_param: string;
  label_key: string;
}
export interface SourceDoc {
  code: string;
  kind: 'fao' | 'minepia' | 'omsa' | 'institut' | 'fabricant' | 'structure' | 'autre';
  title: string;
  publisher: string;
  year: number;
  url?: string;
  note?: string;
}
export interface ParcoursDocument {
  kind: 'parcours';
  code: string;
  version: Semver;
  level: ParcoursLevel;
  speculation?: string;
  production_type?: string;
  subject?: { type: SubjectType; species: string };
  title_key?: string;
  summary_key?: string;
  duration_days?: number;
  difficulte?: Difficulty;
  lead_days?: number;
  anchor?: { type: 'debut' | 'cible'; target_day?: number; label_key?: string };
  milestones?: MilestoneDoc[];
  upgrade?: UpgradeMode;
  a_valider?: boolean;
  start_date_adjust?: { max_days_before: number; max_days_after: number };
  allow_personal_tasks?: boolean;
  base?: { code: string; version_range: string };
  derived_from?: { code: string; version: Semver; content_hash: string };
  param_locks?: ParamLock[];
  phases?: PhaseDoc[];
  tasks?: TaskDoc[];
  health_steps?: HealthStepDoc[];
  feeding?: FeedingDoc[];
  biosecurity?: BiosecurityDoc[];
  kpis?: KpiDoc[];
  alerts?: AlertDoc[];
  params?: ParamDoc[];
  budget_lines?: BudgetLineDoc[];
  budget_loss_param?: string;
  sources?: SourceDoc[];
  override?: Record<string, unknown>;
  i18n?: Record<string, Record<string, string>>;
}

/* ---------------------------------------------------------------- views */

export interface Attestation {
  /** null sans accord de diffusion : l'ecran affiche la qualite seule (« Valide par un veterinaire », D-17 P-13). */
  validator_display: string | null;
  quality: 'veterinaire' | 'zootechnicien';
  validated_at: string;
  content_hash: string;
}

export interface ParcoursSummary {
  id: UUID;
  code: string;
  level: ParcoursLevel;
  organisation_id?: UUID;
  speculation: string;
  subject_type?: SubjectType;
  mode: ParcoursMode;
  title: string;
  published_version: Semver | null;
  open_version: { id: UUID; version: Semver; status: ParcoursStatus } | null;
  suspended?: boolean;
  base_incompatible?: boolean;
  updated_at: string;
}

/** Surcharge d'une Structure : document resolu avec le parent, calcule a la lecture, jamais stocke ni editable (contrat 0.2.x). */
export type OverlayResolution = Omit<ConsoleOverlay, 'content' | 'rejected'> & {
  content: ParcoursDocument;
  rejected: { property: string; reason: 'verrouillee' | 'bornee' | 'ajout_seulement' | 'desserrement' | 'inconnu' }[];
};

/** Identifiant d'une marque a_valider : liste du document et code ; la marque du document lui-meme est { list: null, code: null }. */
export interface MarkerRef {
  list: 'phases' | 'tasks' | 'health_steps' | 'feeding' | 'biosecurity' | 'kpis' | 'alerts' | 'params' | 'budget_lines' | 'milestones' | null;
  code: string | null;
}

export interface MilestoneDoc {
  code: string;
  day: number;
  max_shift_days: number;
  label_key: string;
  sources?: string[];
  provenance?: Provenance;
  a_valider?: boolean;
}

export interface MilestoneDoc {
  code: string;
  day: number;
  max_shift_days: number;
  label_key: string;
  sources?: string[];
  provenance?: Provenance;
  a_valider?: boolean;
}

export interface ParcoursVersionView {
  id: UUID;
  parcours_id: UUID;
  version: Semver;
  status: ParcoursStatus;
  suspended?: boolean;
  content: ParcoursDocument;
  content_hash: string;
  author_id: UUID | null;
  editors: UUID[];
  /** COMPTE des marques restantes ; la liste est `marked`. */
  markers: number;
  marked?: MarkerRef[];
  attestation?: Attestation | null;
  stamp?: string;
  upgrade?: UpgradeMode;
  changelog?: string | null;
  published_at?: string | null;
  archived_at?: string | null;
  created_at: string;
  updated_at?: string;
  allowed_actions?: ParcoursAction[];
  /** Surcharge org seulement (null sinon). */
  resolution?: OverlayResolution | null;
}

export interface ValidationResult {
  valid: boolean;
  errors: Issue[];
  warnings: Issue[];
}

export interface CreateParcoursDto {
  id: UUID;
  version_id?: UUID;
  level: ParcoursLevel;
  organisation_id?: UUID;
  mode: ParcoursMode;
  code: string;
  title: string;
  speculation?: string;
  source_version_id?: UUID;
  content?: ParcoursDocument;
}
export interface NewVersionDto {
  id: UUID;
  version?: Semver;
  changelog?: string;
}
export interface PatchVersionDto {
  content: ParcoursDocument;
  expected_content_hash: string;
  changelog?: string;
}
export interface TransitionDto {
  action: ParcoursAction;
  content_hash: string;
  comment?: string;
  reason?: string;
  acknowledged_markers?: 'tous' | MarkerRef[];
  to_version_id?: UUID;
  upgrade?: UpgradeMode;
}
export interface TransitionRecord {
  id: UUID;
  version_id: UUID;
  action: ParcoursAction | 'creer' | 'editer' | 'importer';
  from: ParcoursStatus | null;
  to: ParcoursStatus;
  actor_id: UUID;
  actor_name?: string;
  actor_roles: string[];
  organisation_id?: UUID | null;
  at: string;
  reason?: string | null;
  content_hash_before: string | null;
  content_hash_after: string;
  diff?: unknown[] | null;
}
export interface DiffOperation {
  op: 'add' | 'remove' | 'replace' | 'move';
  path: string;
  from?: string;
  value?: unknown;
}
export interface DiffView {
  from: Semver;
  to: Semver;
  operations: DiffOperation[];
  summary: Record<string, { added?: string[]; removed?: string[]; changed?: string[] }>;
  sanitary_changed?: boolean;
}
export interface SimulateDto {
  start_date: string;
  start_day?: number;
  today: string;
  count: number;
  currency: string;
  journal?: unknown[];
  organisation_id?: UUID;
}
export type OccurrenceStatus = 'a_venir' | 'en_cours' | 'realisee_dans_les_delais' | 'realisee_hors_delais' | 'non_realisee' | 'annulee' | 'sans_objet' | 'reportee';
export interface TaskOccurrence {
  key: string;
  code: string;
  n?: number;
  kind: 'tache' | 'soin' | 'perso';
  day: number;
  due_date: string;
  window_start: string;
  window_end: string;
  phase?: string | null;
  critical: boolean;
  category?: string;
  reminder?: 'aucun' | 'app' | 'externe' | 'protocole';
  ajuste: boolean;
  status: OccurrenceStatus;
  reason?: string;
  done_date?: string;
  ecart_jours?: number;
  trop_tard?: boolean;
  reportee?: boolean;
  rattrapable?: boolean;
}
/** Le contrat type ces trois blocs « object » : forme lue par la console (hypothese, voir questions.md Q-WEB-PARC-03). */
export interface SimulationReminder {
  date: string;
  code: string;
  kind: string;
  channel: string;
}
export interface SimulationView {
  phase: { code: string | null; day: number };
  occurrences: TaskOccurrence[];
  budget: { currency: string; costs: number; revenues: number; margin: number; margin_per_subject?: number | null };
  reminders: SimulationReminder[];
  adjustments: { ignored: number; orphan: number };
}

export interface ListFilters {
  level?: ParcoursLevel;
  speculation?: string;
  status?: ParcoursStatus;
  limit?: number;
  cursor?: string;
}

/** Suit `next_cursor` jusqu'au bout (au plus `maxPages` pages) : aucune liste n'est tronquee en silence. */
export async function allPages<T>(fetchPage: (cursor?: string) => Promise<Page<T> | T[]>, maxPages = 100): Promise<T[]> {
  const out: T[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < maxPages; i++) {
    const page = await fetchPage(cursor);
    if (Array.isArray(page)) return page;
    out.push(...page.data);
    if (!page.next_cursor) return out;
    cursor = page.next_cursor;
  }
  return out;
}

/** Une ligne par appel du contrat (studio). */
export const parcoursApi = {
  list: (f: ListFilters = {}) => http.get<Page<ParcoursSummary>>('/studio/parcours', { ...f }),
  listAll: (f: Omit<ListFilters, 'cursor'> = {}) => allPages((cursor) => parcoursApi.list({ ...f, ...(cursor ? { cursor } : {}) })),
  create: (dto: CreateParcoursDto) => http.post<ParcoursVersionView>('/studio/parcours', dto),
  get: (parcoursId: UUID) => http.get<{ parcours: ParcoursSummary; versions: ParcoursVersionView[] }>(`/studio/parcours/${parcoursId}`),
  newVersion: (parcoursId: UUID, dto: NewVersionDto) => http.post<ParcoursVersionView>(`/studio/parcours/${parcoursId}/versions`, dto),
  diff: (parcoursId: UUID, from: Semver, to: Semver) => http.get<DiffView>(`/studio/parcours/${parcoursId}/diff`, { from, to }),
  version: (versionId: UUID) => http.get<ParcoursVersionView>(`/studio/parcours-versions/${versionId}`),
  patch: (versionId: UUID, dto: PatchVersionDto) => http.patch<ParcoursVersionView>(`/studio/parcours-versions/${versionId}`, dto),
  remove: (versionId: UUID) => http.del<void>(`/studio/parcours-versions/${versionId}`),
  validate: (versionId: UUID) => http.post<ValidationResult>(`/studio/parcours-versions/${versionId}/validate`, {}),
  transition: (versionId: UUID, dto: TransitionDto) => http.post<ParcoursVersionView>(`/studio/parcours-versions/${versionId}/transitions`, dto),
  history: (versionId: UUID, cursor?: string) => http.get<Page<TransitionRecord>>(`/studio/parcours-versions/${versionId}/history`, cursor ? { cursor } : undefined),
  historyAll: (versionId: UUID) => allPages((cursor) => parcoursApi.history(versionId, cursor)),
  simulate: (versionId: UUID, dto: SimulateDto) => http.post<SimulationView>(`/studio/parcours-versions/${versionId}/simulate`, dto),
};
