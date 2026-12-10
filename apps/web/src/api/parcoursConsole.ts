/**
 * Parcours d'elevage, vues de la console (WEB-PARC-02) : attestations d'expert, apport agrege et ajustements des
 * membres d'une Structure, verrous. Types d'apres docs/contracts/parcours.openapi.json 0.2.0 (D-17 P-12, P-13).
 * Fichier separe du client partage : le studio (WEB-PARC-01) a le sien.
 */
import { http, request } from './client';

export type UUID = string;

/** Montant : entier en unite mineure ISO 4217 + devise. Jamais de flottant, jamais de devise par defaut. */
export interface Money {
  amount_minor: number;
  currency: string;
}

/* ------------------------------------------------- attestations d'expert */

export type ExpertQuality = 'veterinaire' | 'zootechnicien';
export type AttestationScope = 'plateforme' | 'organisation';
export type AttestationStatus = 'active' | 'expiree' | 'retiree';

export interface ExpertAttestationView {
  id: UUID;
  user_id: UUID;
  quality: ExpertQuality;
  country: string;
  scope: AttestationScope;
  organisation_id?: UUID | null;
  verified_by: UUID;
  verified_at: string;
  expires_on: string;
  status: AttestationStatus;
  revoked_reason?: string | null;
  /** Noms lisibles de la console (R-WEB02-01) ; jamais le numero du justificatif. */
  user_name?: string | null;
  verified_by_name?: string | null;
  organisation_name?: string | null;
}

export interface ExpertAttestationDto {
  id: UUID;
  user_id: UUID;
  quality: ExpertQuality;
  country: string;
  scope: AttestationScope;
  organisation_id?: UUID;
  /** Ecriture seule : numero d'inscription a l'Ordre ou du diplome. Jamais relu, jamais affiche. */
  credential_ref: string;
  expires_on: string;
  display_consent: boolean;
}

export interface AccountHit {
  id: UUID;
  display_name: string;
  phone_masked: string | null;
  country: string | null;
  has_attestation?: boolean;
}

export interface RevokeEffects {
  fraud: boolean;
  versions_suspended: number;
  enrollments_affected: number;
  farms_affected: number;
  versions: { version_id: UUID; stamp: string; title?: string | null }[];
}

export interface Page<T> {
  data: T[];
  next_cursor: string | null;
}

export interface RevokeDto {
  reason: string;
  fraud: boolean;
}

/* ------------------------------------------------------ apport agrege */

export type Evolution = 'amelioration' | 'stable' | 'degradation' | 'inconnu';
export type Gap = 'atteint' | 'proche' | 'ecart' | 'inconnu';

export interface ImpactIndicator {
  kpi: string;
  label?: string | null;
  /** Fermes distinctes qui ont fourni cette valeur (agregats de Structure) ; sous 5, valeurs et libelle nuls. */
  contributors?: number | null;
  kind: 'nombre' | 'montant';
  direction: 'max' | 'min';
  before: number | Money | null;
  now: number | Money | null;
  target?: number | Money | null;
  evolution: Evolution;
  gap?: Gap;
  provisional?: boolean;
}

export interface OrgImpactCell {
  period: string;
  speculation: string;
  parcours: string | null;
  parcours_label?: string | null;
  /** Toujours present : les 3 classes sont rendues pour chaque parcours, masquees au besoin (DI-PARC-02). */
  observance_class: 'faible' | 'moyenne' | 'forte';
  masked: boolean;
  /** Proprietaires distincts consentants (pas des fermes, pas une somme de lots) ; null si masquee. */
  contributors: number | null;
  indicators: ImpactIndicator[] | null;
  on_time_bp: number | null;
  on_time_contributors?: number | null;
}

export interface OrgImpactView {
  organisation_id: UUID;
  k_min: 5;
  generated_at: string;
  cells: OrgImpactCell[];
}

export interface ExecutionStats {
  on_time_bp: number | null;
  on_time_contributors: number | null;
  late_mean_tenths: number | null;
  late_contributors: number | null;
  share_contributors: number | null;
  critical_missed_bp: number | null;
  grave_bp: number | null;
  grave_contributors?: number | null;
  adjusted_bp: number | null;
  by_status_bp: Partial<Record<string, number>>;
}

export interface OrgExecutionRow {
  period: string;
  speculation: string;
  parcours: string | null;
  parcours_label?: string | null;
  masked: boolean;
  contributors: number | null;
  stats: ExecutionStats | null;
}

export interface OrgExecutionView {
  organisation_id: UUID;
  k_min: 5;
  generated_at: string;
  rows: OrgExecutionRow[];
}

export interface OrgAdjustmentAggregate {
  param: string;
  param_label?: string | null;
  /** Fermes distinctes qui ont ajuste ce parametre (base de la mediane) ; sous 5, mediane nulle. */
  contributors?: number | null;
  /** Proprietaires distincts inscrits au parcours sur la periode (base du taux) ; null si masque. */
  share_contributors: number | null;
  masked: boolean;
  median: number | Money | null;
  share_adjusted_bp: number | null;
}

export interface OrgAdjustmentByFarm {
  farm_id: UUID;
  adjusted_params: string[];
  reminders_off?: number;
  personal_tasks?: number;
}

export interface OrgAdjustmentsView {
  /** Page suivante de by_farm (500 au plus par page) ; null a la derniere. */
  next_cursor?: string | null;
  organisation_id: UUID;
  k_min: 5;
  aggregate: OrgAdjustmentAggregate[];
  by_farm: OrgAdjustmentByFarm[];
}

/* ------------------------------------------- messages et quotas (C10) */

export interface OrgMessagingDto {
  reminders: {
    before_open_days: number;
    at_close: boolean;
    after_close_days: number;
    escalation?: { after_close_days: number; to: ('organisation' | 'veterinaire')[]; critical_only: boolean } | null;
  };
  limits: { external_per_farm_day: number; max_relances_per_task: number; quiet_hours: { from: string; to: string } };
  monthly_budget?: Money | null;
}

export interface OrgMessagingView {
  organisation_id: UUID;
  effective: OrgMessagingDto;
  ceilings: { external_per_farm_day: number; max_relances_per_task: number; quiet_hours_default: { from?: string; to?: string } };
  source: { level: 'pays' | 'org'; pack_version: string | null; status: 'brouillon' | 'en_revue' | 'teste' | 'publie' | null; draft_version_id?: UUID | null };
  usage: {
    month: string;
    by_channel: { channel: 'sms' | 'whatsapp' | 'voix' | 'email'; messages: number; cost: Money }[];
    total_cost: Money;
    budget: Money | null;
    budget_used_bp: number | null;
    refused: number;
  };
}

/* --------------------------------------------- verrous (surcharge d'une Structure) */

export interface ParamBounds {
  code: string;
  type: 'integer' | 'decimal' | 'money' | 'choice';
  adjustable: boolean;
  sanitary?: boolean;
  label_key: string;
  unit?: string;
  min?: number;
  max?: number;
  values?: string[];
  default?: number | string;
  by_currency?: Record<string, { default?: number; min?: number; max?: number }>;
}

export interface ParamLock {
  code: string;
  adjustable?: false;
  min?: number;
  max?: number;
  value?: number | string;
}

/** Ce que cet ecran lit d'un document de parcours ; le reste du document est renvoye tel quel a l'enregistrement. */
export interface ParcoursDocLite {
  code?: string;
  params?: ParamBounds[];
  param_locks?: ParamLock[];
  i18n?: Record<string, Record<string, string>>;
  [k: string]: unknown;
}

export interface OverlayResolution {
  base_version_id: UUID | null;
  base_stamp: string | null;
  base_incompatible: boolean;
  content: ParcoursDocLite;
  stamp: string;
  rejected: { property: string; reason: string }[];
}

export interface VersionLite {
  /** Noms des vues studio (minimisation F6) : absents -> on affiche la qualite ou le role, jamais l'identifiant. */
  author_name?: string | null;
  resolution?: OverlayResolution | null;
  id: UUID;
  parcours_id: UUID;
  version: string;
  status: 'brouillon' | 'en_revision' | 'valide' | 'publie' | 'archive';
  content: ParcoursDocLite;
  content_hash: string;
}

export interface ParcoursLite {
  id: UUID;
  code: string;
  level: 'global' | 'org';
  organisation_id?: UUID;
  speculation: string;
  mode: 'nouveau' | 'surcharge' | 'copie' | 'duplication';
  title: string;
  published_version: string | null;
  open_version: { id: UUID; version: string; status: VersionLite['status'] } | null;
  base_incompatible?: boolean;
}

export const parcoursConsole = {
  attestations: (q: { status?: AttestationStatus; cursor?: string | null } = {}) =>
    http.get<Page<ExpertAttestationView>>('/admin/expert-attestations', { status: q.status, cursor: q.cursor ?? undefined, limit: 50 }),
  searchAccounts: (q: string) => http.post<{ data: AccountHit[] }>('/admin/accounts/search', { q }), // terme dans le corps, jamais dans l URL
  revokePreview: (id: UUID, fraud: boolean) => http.get<RevokeEffects>(`/admin/expert-attestations/${id}/revoke-preview`, { fraud }),
  attest: (dto: ExpertAttestationDto) => http.post<ExpertAttestationView>('/admin/expert-attestations', dto),
  revoke: (id: UUID, dto: RevokeDto) => http.post<ExpertAttestationView>(`/admin/expert-attestations/${id}/revoke`, dto),

  orgImpact: (orgId: UUID, period: string, speculation?: string) => http.get<OrgImpactView>(`/organisations/${orgId}/parcours-impact`, { period, speculation }),
  orgExecution: (orgId: UUID, period: string, speculation?: string) => http.get<OrgExecutionView>(`/organisations/${orgId}/parcours-execution`, { period, speculation }),
  orgAdjustments: (orgId: UUID, period: string, parcours?: string, cursor?: string | null) => http.get<OrgAdjustmentsView>(`/organisations/${orgId}/parcours-adjustments`, { period, parcours, cursor: cursor ?? undefined }),

  messaging: (orgId: UUID, month?: string) => http.get<OrgMessagingView>(`/organisations/${orgId}/parcours-messaging`, { month }),
  putMessaging: (orgId: UUID, dto: OrgMessagingDto) => request<OrgMessagingView>('PUT', `/organisations/${orgId}/parcours-messaging`, { body: dto }),

  parcoursList: (level: 'global' | 'org') => http.get<Page<ParcoursLite>>('/studio/parcours', { level, limit: 100 }),
  parcoursDetail: (id: UUID) => http.get<{ parcours: ParcoursLite; versions: VersionLite[] }>(`/studio/parcours/${id}`),
  version: (id: UUID) => http.get<VersionLite>(`/studio/parcours-versions/${id}`),
  patchVersion: (id: UUID, body: { content: ParcoursDocLite; expected_content_hash: string; changelog?: string }) => http.patch<VersionLite>(`/studio/parcours-versions/${id}`, body),
};
