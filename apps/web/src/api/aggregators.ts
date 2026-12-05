/**
 * Agregateurs de paiement configurables : types et appels, d'apres le fragment
 * docs/contracts/paiement-agregateurs.openapi.json (0.6.0, ADR-017, A-02). Aucune valeur de secret n'est jamais lue ici :
 * l'API ne la renvoie pas, et `setSecret` ne la garde nulle part.
 */
import { http, request } from './client';

export type AggregatorState = 'brouillon' | 'actif' | 'suspendu' | 'archive';
export type VersionState = 'brouillon' | 'soumise' | 'approuvee' | 'active' | 'retiree';
export type AggregatorMode = 'integration' | 'production';
export type BreakerState = 'ferme' | 'ouvert' | 'demi_ouvert' | 'inconnu';
export type OutcomeClass = 'accepte' | 'refus_sur' | 'indisponible' | 'inconnu';
export type TestKind = 'connexion' | 'solde' | 'paiement_plafonne';
export type UnavailableReason = 'cle_maitresse_absente' | 'integrite_invalide' | 'secret_indechiffrable' | 'descripteur_invalide' | 'rechargement_echoue';

export interface Health {
  breaker: BreakerState;
  failures_window?: number;
  calls_window?: number;
  last_failure_at?: string | null;
  last_success_at?: string | null;
  opened_until?: string | null;
}

export interface AggregatorSummary {
  code: string;
  label: string;
  source: 'admin' | 'fichier';
  state: AggregatorState;
  mode?: AggregatorMode | null;
  active_version?: number | null;
  pending_version?: number | null;
  methods: string[];
  /** Cles « PAYS:moyen » des routes actives (« * » = tout pays) ; ligne fichier : « *:moyen » tant que le fichier est en vigueur. */
  routed_for: string[];
  is_default: boolean;
  health: Health;
  foreign_payment_events?: number;
  /** Ligne admin seulement : un connecteur du fichier porte le meme code et n'est plus servi (ADR-017 D1). */
  masks_file_connector?: boolean;
  unavailable?: { reason: UnavailableReason; since?: string } | null;
}

export interface SecretStatus {
  name: string;
  defined: boolean;
  source: 'magasin' | 'env' | 'absent';
  required?: boolean;
  generation?: number | null;
  pending_generation?: number | null;
  kid?: string | null;
  set_at?: string | null;
  set_by?: string | null;
  hint?: string | null;
}

export interface Aggregator extends AggregatorSummary {
  id: string;
  template?: { code: string; version: string } | null;
  callback_urls: Record<string, string>;
  hosts: { host: string; allowed: boolean }[];
  egress_ips?: string[];
  secrets: SecretStatus[];
  params: Record<string, string>;
  suspended?: { at?: string; by?: string; reason?: string } | null;
  balance?: { amount_minor: number; currency: string; at: string } | null;
}

export interface TestStep {
  name: string;
  ok: boolean;
  http_status?: number;
  outcome?: OutcomeClass;
  latency_ms?: number;
  rule_index?: number | null;
  error?: 'delai' | 'reseau' | 'garde_sortie' | 'reference_absente' | 'cle_maitresse_absente' | null;
}

export interface AggregatorTest {
  id: string;
  kind: TestKind;
  version: number;
  sha256: string;
  passed: boolean;
  ran_at: string;
  ran_by: string;
  payment_id?: string | null;
  /** true seulement sur un rapport `paiement_plafonne` RELU du paiement (aucun rapport enregistre ; duree non mesuree) : contrat 0.6.5. */
  replayed?: true;
  steps: TestStep[];
}

export interface VersionSummary {
  version: number;
  state: VersionState;
  sha256: string;
  mode?: AggregatorMode;
  created_at: string;
  created_by: string;
  approved_by?: string | null;
  activated_at?: string | null;
  retired_at?: string | null;
  integrity_kid?: string;
  integrity_ok?: boolean;
}

export interface DiffEntry {
  path: string;
  op: 'ajout' | 'retrait' | 'modif';
  before?: unknown;
  after?: unknown;
}

export interface AggregatorVersion extends VersionSummary {
  /** Descripteur sans aucune valeur secrete (references seulement). */
  descriptor: Record<string, unknown>;
  params?: Record<string, string>;
  secret_generations: Record<string, number>;
  editors: string[];
  reviews: { reviewer_id: string; decision: 'approuve' | 'renvoye'; comment?: string; at: string }[];
  tests: AggregatorTest[];
  diff_from_active?: DiffEntry[] | null;
  validation_errors?: string[];
}

export interface JournalEntry {
  at: string;
  action: string;
  actor_id: string | null;
  actor_role?: string | null;
  /** Nom affiche de l'auteur : absent du contrat 0.6.3 (demande W-A02-15) ; utilise s'il est donne. */
  actor_name?: string | null;
  version?: number | null;
  reason?: string | null;
  diff?: Record<string, unknown> | null;
}

export interface AggregatorTestRequest {
  id: string;
  kind: TestKind;
  version: number;
  country?: string;
  method?: string;
  phone?: string;
  amount?: { amount_minor: number; currency: string };
}

/** Route du fragment : country null = tout pays. Priorite 1-9 : 1 = la plus haute, passe en premier (0.6.0) ; poids 0-100 a priorite egale. */
export interface Route {
  country?: string | null;
  method: string;
  aggregator: string;
  priority: number;
  weight?: number;
  enabled?: boolean;
}

export interface RoutingSettings {
  breaker_window_s?: number;
  breaker_min_calls?: number;
  breaker_failure_ratio_pct?: number;
  breaker_open_s?: number;
  initiate_budget_s?: number;
}

/** Route du fichier des fournisseurs (routing.payment) : lecture seule, jamais modifiable par l'API. */
export interface FileRoute {
  /** null = tout pays (le fichier actuel ne connait pas les pays). */
  country: string | null;
  method: string;
  /** Code du connecteur du fichier. */
  connector: string;
  /** Vrai quand un agregateur de meme code existe en base : la route ne sert rien. */
  shadowed: boolean;
}

/** Pays d'un pack publie et ses moyens de paiement (libelles du pack, affiches tels quels). */
export interface CountryMethods {
  country: string;
  pack_version: string;
  methods: { code: string; label: string }[];
}

export type RoutingWarningCode = 'aucune_route' | 'moyen_non_couvert' | 'route_fichier_masquee' | 'agregateur_inutilisable';

/** Avertissement du routage : texte traduit par `code`, `message` (francais) en repli pour un code inconnu. */
export interface RoutingWarning {
  code: RoutingWarningCode | (string & {});
  country: string | null;
  method: string | null;
  aggregator: string | null;
  message: string;
}

export interface RoutingView {
  source: 'base' | 'fichier' | 'aucune';
  generation: number;
  /** Lignes de payment_routes (base) seulement : le routage du fichier est dans `file_routing`. */
  routes: Route[];
  file_routing: FileRoute[];
  countries: CountryMethods[];
  settings: RoutingSettings;
  halted: { at?: string; by?: string; reason?: string } | null;
  warnings: RoutingWarning[];
}

export type RoutingJournalAction = 'routage_remplace' | 'arret_global' | 'reprise_globale';

/** Entree du journal du routage (audit_log, entity payment_routing). `diff` de routage_remplace : {reason, avant, apres, parametres}. */
export interface RoutingJournalEntry {
  at: string;
  action: RoutingJournalAction | (string & {});
  actor_id: string | null;
  actor_role?: string | null;
  actor_name?: string | null;
  reason?: string | null;
  diff?: Record<string, unknown> | null;
}

export interface RoutingUpdate {
  expected_generation: number;
  routes: Route[];
  settings?: RoutingSettings;
  accept_uncovered?: string[];
  reason: string;
}

export interface TemplateField {
  name: string;
  kind: 'secret' | 'param';
  label: string;
  help?: string;
  required: boolean;
  required_in_modes?: AggregatorMode[];
  env?: string;
  env_present?: boolean;
}

export interface PaymentTemplate {
  code: string;
  version: string;
  label: string;
  description?: string;
  docs_url?: string;
  hosts: string[];
  modes: AggregatorMode[];
  methods: string[];
  egress_ip_required?: boolean;
  notes?: string[];
  fields: TemplateField[];
}

export interface AggregatorCreate {
  id: string;
  code: string;
  label: string;
  source: 'modele' | 'fichier' | 'vide';
  template_code?: string;
  file_connector?: string;
  params?: Record<string, string>;
  /** A mettre a true pour creer un code deja porte par un connecteur du fichier : ce connecteur n'est plus servi des la creation. */
  mask_file_connector?: boolean;
}

export interface ManualRefund {
  reason: string;
  external_ref: string;
  /** Date metier YYYY-MM-DD (fuseau du pays). */
  refunded_on: string;
}

type List<T> = { data: T[]; next_cursor?: string | null };
const base = (code: string) => `/admin/payment-aggregators/${encodeURIComponent(code)}`;
const ver = (code: string, v: number) => `${base(code)}/versions/${v}`;

export const aggApi = {
  list: () => http.get<List<AggregatorSummary>>('/admin/payment-aggregators'),
  get: (code: string) => http.get<Aggregator>(base(code)),
  versions: (code: string) => http.get<List<VersionSummary>>(`${base(code)}/versions`),
  version: (code: string, v: number) => http.get<AggregatorVersion>(ver(code, v)),
  createDraft: (code: string, body: { id: string; based_on?: number }) => http.post<AggregatorVersion>(`${base(code)}/versions`, body),
  updateDraft: (code: string, v: number, body: { descriptor: Record<string, unknown>; mode?: AggregatorMode }) =>
    request<AggregatorVersion>('PUT', ver(code, v), { body }),
  submit: (code: string, v: number) => http.post<AggregatorVersion>(`${ver(code, v)}/submit`),
  approve: (code: string, v: number, comment?: string) => http.post<AggregatorVersion>(`${ver(code, v)}/approve`, comment ? { comment } : {}),
  reject: (code: string, v: number, comment: string) => http.post<AggregatorVersion>(`${ver(code, v)}/reject`, { comment }),
  activate: (code: string, v: number, reason: string) => http.post<AggregatorVersion>(`${ver(code, v)}/activate`, { reason }),
  secrets: (code: string) => http.get<List<SecretStatus>>(`${base(code)}/secrets`),
  /** Ecriture seule : la valeur part dans la requete et n'est conservee nulle part (reponse 204). */
  setSecret: (code: string, name: string, body: { version: number; value: string }) => request<void>('PUT', `${base(code)}/secrets/${encodeURIComponent(name)}`, { body }),
  /** Import unique des variables d'environnement declarees par le modele vers le coffre, rattache a un brouillon. Reponse sans valeur. */
  importEnv: (code: string, body: { version: number; names: string[] }) => http.post<List<SecretStatus>>(`${base(code)}/secrets/import-env`, body),
  tests: (code: string) => http.get<List<AggregatorTest>>(`${base(code)}/tests`),
  runTest: (code: string, body: AggregatorTestRequest) => http.post<AggregatorTest>(`${base(code)}/tests`, body),
  suspend: (code: string, reason: string) => http.post<Aggregator>(`${base(code)}/suspend`, { reason }),
  resume: (code: string, reason: string) => http.post<Aggregator>(`${base(code)}/resume`, { reason }),
  templates: () => http.get<List<PaymentTemplate>>('/admin/payment-templates'),
  create: (body: AggregatorCreate) => http.post<Aggregator>('/admin/payment-aggregators', body),
  journal: (code: string, cursor?: string) => http.get<List<JournalEntry>>(`${base(code)}/journal`, { cursor }),
};

export const VERSION_STATES: VersionState[] = ['brouillon', 'soumise', 'approuvee', 'active', 'retiree'];

export const routingApi = {
  get: () => http.get<RoutingView>('/admin/payment-routing'),
  put: (body: RoutingUpdate) => request<RoutingView>('PUT', '/admin/payment-routing', { body }),
  halt: (reason: string) => http.post<RoutingView>('/admin/payment-routing/halt', { reason }),
  resume: (reason: string) => http.post<RoutingView>('/admin/payment-routing/resume', { reason }),
  journal: (cursor?: string) => http.get<List<RoutingJournalEntry>>('/admin/payment-routing/journal', { cursor }),
};

/** Changement du paiement fait par un AUTRE administrateur (fragment 0.6.1, Q-PAY-28) ; le detail est au journal concerne. */
export interface AdminNotification {
  id: string;
  action: 'routage_remplace' | 'arret_global' | 'reprise_globale' | 'suspension' | 'reprise' | 'activation' | (string & {});
  entity: 'payment_routing' | 'payment_aggregator' | (string & {});
  aggregator: string | null;
  version: number | null;
  actor_id: string | null;
  actor_name: string | null;
  reason: string | null;
  created_at: string;
  read_at: string | null;
}

export interface NotificationsPage {
  data: AdminNotification[];
  unread_count: number;
  next_cursor: string | null;
}

export const notificationsApi = {
  /** Les siennes seulement, de la plus recente a la plus ancienne ; `limit: 1` suffit pour le badge. */
  list: (q: { unread_only?: boolean; cursor?: string; limit?: number } = {}) => http.get<NotificationsPage>('/admin/notifications', q),
  /** Marque des notifications (ids) ou toutes (all) ; rend le nombre de non lues restantes. Idempotent. */
  read: (body: { ids: string[] } | { all: true }) => http.post<{ unread_count: number }>('/admin/notifications/read', body),
};
