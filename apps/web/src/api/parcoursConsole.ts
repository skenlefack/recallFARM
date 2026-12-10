/**
 * Parcours d'elevage, vues de la console (WEB-PARC-02) : attestations d'expert, apport agrege et ajustements des
 * membres d'une Structure, verrous. Types d'apres docs/contracts/parcours.openapi.json 0.2.0 (D-17 P-12, P-13).
 * Fichier separe du client partage : le studio (WEB-PARC-01) a le sien.
 */
import { http } from './client';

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
  /**
   * Noms lisibles : NON PRESENTS dans le contrat 0.2.0 (demande d'ajout dans docs/plan/requests.md, R-WEB02-01).
   * Tant qu'ils manquent, l'ecran affiche l'identifiant abrege.
   */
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
  observance_class?: 'faible' | 'moyenne' | 'forte';
  masked: boolean;
  farms: number | null;
  indicators: ImpactIndicator[] | null;
  on_time_bp: number | null;
}

export interface OrgImpactView {
  organisation_id: UUID;
  k_min: 5;
  generated_at: string;
  cells: OrgImpactCell[];
}

export interface OrgAdjustmentAggregate {
  param: string;
  farms: number | null;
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
  organisation_id: UUID;
  k_min: 5;
  aggregate: OrgAdjustmentAggregate[];
  by_farm: OrgAdjustmentByFarm[];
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

export interface VersionLite {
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
  attest: (dto: ExpertAttestationDto) => http.post<ExpertAttestationView>('/admin/expert-attestations', dto),
  revoke: (id: UUID, dto: RevokeDto) => http.post<ExpertAttestationView>(`/admin/expert-attestations/${id}/revoke`, dto),

  orgImpact: (orgId: UUID, period: string, speculation?: string) => http.get<OrgImpactView>(`/organisations/${orgId}/parcours-impact`, { period, speculation }),
  orgAdjustments: (orgId: UUID, period: string, parcours?: string) => http.get<OrgAdjustmentsView>(`/organisations/${orgId}/parcours-adjustments`, { period, parcours }),

  parcoursList: (level: 'global' | 'org') => http.get<Page<ParcoursLite>>('/studio/parcours', { level, limit: 100 }),
  parcoursDetail: (id: UUID) => http.get<{ parcours: ParcoursLite; versions: VersionLite[] }>(`/studio/parcours/${id}`),
  version: (id: UUID) => http.get<VersionLite>(`/studio/parcours-versions/${id}`),
  patchVersion: (id: UUID, body: { content: ParcoursDocLite; expected_content_hash: string; changelog?: string }) => http.patch<VersionLite>(`/studio/parcours-versions/${id}`, body),
};
