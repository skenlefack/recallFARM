/**
 * Agregateurs de paiement configurables : types et appels, d'apres le fragment
 * docs/contracts/paiement-agregateurs.openapi.json (0.5.0, ADR-017). Aucune valeur de secret n'est jamais lue ici :
 * l'API ne la renvoie pas, et `setSecret` ne la garde nulle part.
 */
import { http, request } from './client';

export type AggregatorState = 'brouillon' | 'actif' | 'suspendu' | 'archive';
export type VersionState = 'brouillon' | 'soumise' | 'approuvee' | 'active' | 'retiree';
export type AggregatorMode = 'integration' | 'production';
export type BreakerState = 'ferme' | 'ouvert' | 'demi_ouvert' | 'inconnu';
export type OutcomeClass = 'accepte' | 'refus_sur' | 'indisponible' | 'inconnu';
export type TestKind = 'connexion' | 'solde' | 'paiement_plafonne';
export type UnavailableReason = 'cle_maitresse_absente' | 'integrite_invalide' | 'secret_indechiffrable' | 'rechargement_echoue';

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
  routed_for: string[];
  is_default: boolean;
  health: Health;
  foreign_payment_events?: number;
  shadowed_by_admin?: boolean;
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

/** Route du fragment : country null = tout pays. Priorite 1-9 (la plus haute passe d'abord), poids 0-100 a priorite egale. */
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

export interface RoutingView {
  source: 'base' | 'fichier' | 'aucune';
  generation: number;
  routes: Route[];
  settings: RoutingSettings;
  halted: { at?: string; by?: string; reason?: string } | null;
  warnings?: string[];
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
};
