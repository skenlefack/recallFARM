/** One typed function per MVP endpoint used by the web app (docs/MVP-SCOPE.md §4). */
import { http, request } from './client';
import type {
  Alert,
  Batch,
  CertificateCheck,
  AdminCheckResult,
  AdminPayment,
  KeepSubscriptionFields,
  CheckoutRequest,
  CheckoutResponse,
  PaymentStatus,
  ReconciliationReport,
  DailyLog,
  Dashboard,
  Dog,
  ExportScope,
  Farm,
  FarmKpis,
  ImportCommitResult,
  ImportResult,
  Me,
  Member,
  Organisation,
  OrgRole,
  OtpRequestResponse,
  PackDiff,
  PackTestRun,
  PackVersion,
  ResolvedParams,
  Page,
  Payment,
  PlansResponse,
  Plan,
  ProtocolSimulation,
  Reminder,
  StudioPack,
  Subscription,
  ValidationResult,
  VerifyResponse,
  PackContent,
} from './types';

/** openapi.json : ForceEntitiesDto (motif de 10 a 1000 caracteres). */
export interface ForceEntities {
  reason: string;
}

/** Studio actions may answer `{ version, review }` instead of the bare version (real API). */
async function asVersion(x: Promise<PackVersion | { version: PackVersion }>): Promise<PackVersion> {
  const r = await x;
  return r && typeof (r as { version?: unknown }).version === 'object' ? (r as { version: PackVersion }).version : (r as PackVersion);
}

/** Accept `{data:[…]}` pages and bare arrays alike (tolerant to API evolution). */
export function listOf<T>(x: Page<T> | T[] | undefined | null): T[] {
  if (!x) return [];
  return Array.isArray(x) ? x : (x.data ?? []);
}

export interface PasswordSent {
  sent: true;
  retry_after_s: number;
  /** Hors production seulement. */
  dev_link?: string;
}

export type OtpChannel = 'sms' | 'email';

export const api = {
  /* auth */
  requestOtp: (phone: string, channel?: OtpChannel) => http.post<OtpRequestResponse>('/auth/otp/request', channel === 'email' ? { phone, channel } : { phone }, { auth: false }),
  verifyOtp: (phone: string, code: string) => http.post<VerifyResponse>('/auth/otp/verify', { phone, code }, { auth: false }),
  /** Connexion (D-13, ADR-020) : identifiant = numero E.164 ou adresse e-mail. Meme reponse que verifyOtp. */
  login: (identifier: string, password: string) => http.post<VerifyResponse>('/auth/login', { identifier, password }, { auth: false }),
  /** Mot de passe oublie : 202 identique dans tous les cas. */
  forgotPassword: (identifier: string) => http.post<PasswordSent>('/auth/password/forgot', { identifier }, { auth: false }),
  /** Reinitialisation : le jeton vient du fragment `#t=` du lien, il est poste dans le corps (jamais en query). */
  resetPassword: (token: string, password: string) => http.post<{ status: 'mot_de_passe_change' }>('/auth/password/reset', { token, password }, { auth: false }),
  me: () => http.get<Me>('/me'),
  /** GET /me avec un jeton explicite, sans toucher a la session de la console. */
  meWith: (accessToken: string) => http.get<Me>('/me', undefined, { bearer: accessToken }),
  patchMe: (body: { name?: string; language?: string }) => http.patch<Me>('/me', body),

  /* public */
  plans: (country?: string) => http.get<PlansResponse | Plan[]>('/plans', country ? { country } : undefined, { auth: false }),
  lead: (body: { phone: string; name?: string; source: string }) => http.post<unknown>('/leads', body, { auth: false }),
  verifyCertificate: (payload: string) => http.get<CertificateCheck>('/certificates/verify', { payload }, { auth: false }),

  /* organisation */
  organisation: (id: string) => http.get<Organisation>(`/organisations/${id}`),
  dashboard: (id: string, q: { week?: string; speculation?: string }) => http.get<Dashboard>(`/organisations/${id}/dashboard`, q),
  orgFarms: (id: string, q?: string) => http.get<Page<Farm>>(`/organisations/${id}/farms`, { q }),
  orgReminders: (id: string, status?: string) => http.get<Page<Reminder>>(`/organisations/${id}/reminders`, { status }),
  members: (id: string) => http.get<Page<Member>>(`/organisations/${id}/members`),
  inviteMember: (id: string, body: { phone: string; role: OrgRole; name?: string }) => http.post<Member>(`/organisations/${id}/members`, body),
  patchMember: (memberId: string, body: { role: OrgRole }) => http.patch<Member>(`/members/${memberId}`, body),
  removeMember: (memberId: string) => http.del<void>(`/members/${memberId}`),

  /* farms */
  farm: (id: string) => http.get<Farm>(`/farms/${id}`),
  batches: (farmId: string) => http.get<Page<Batch>>(`/farms/${farmId}/batches`),
  dogs: (farmId: string) => http.get<Page<Dog>>(`/farms/${farmId}/dogs`),
  dailyLogs: (farmId: string) => http.get<Page<DailyLog>>(`/farms/${farmId}/daily-logs`, { limit: 10 }),
  farmKpis: (farmId: string, period: '7d' | '30d' = '7d') => http.get<FarmKpis>(`/farms/${farmId}/kpis`, { period }),
  reminders: (q: { farm_id?: string; status?: string; due_before?: string }) => http.get<Page<Reminder>>('/reminders', q),
  confirmReminder: (id: string) => http.post<Reminder>(`/reminders/${id}/confirm`, {}),
  snoozeReminder: (id: string, until: string) => http.post<Reminder>(`/reminders/${id}/snooze`, { until }),

  /* alerts */
  /** The API only accepts a single status: multi-status filters are applied client-side. */
  alerts: async (q: { farm_id?: string; status?: string; severity?: string; organisation_id?: string }): Promise<Page<Alert>> => {
    const multi = q.status?.includes(',') ? q.status.split(',') : null;
    const page = await http.get<Page<Alert>>('/alerts', multi ? { ...q, status: undefined } : q);
    return multi ? { ...page, data: listOf(page).filter((a) => multi.includes(a.status)) } : page;
  },
  ackAlert: (id: string) => http.post<Alert>(`/alerts/${id}/ack`, {}),
  resolveAlert: (id: string, body: { cause: string; action: string }) => http.post<Alert>(`/alerts/${id}/resolve`, body),

  /* subscription */
  /** Le serveur choisit sinon la premiere organisation administree : on envoie toujours le payeur actif. */
  currentSubscription: (q: { account_type: 'user' | 'organisation'; account_id: string }) => http.get<Subscription | null>('/subscriptions/current', q),
  /** `body.id` (UUID v4 du client) rend l'appel idempotent (alternative du contrat : en-tete Idempotency-Key). */
  checkout: (body: CheckoutRequest) => http.post<CheckoutResponse>('/subscriptions/checkout', body),
  payment: (id: string) => http.get<Payment>(`/payments/${id}`),

  /* administration des paiements (roles plateforme : lecture ops/support, remboursement platform_admin) */
  adminPayments: (q: { status?: PaymentStatus; limit?: number }) => http.get<Page<AdminPayment>>('/admin/payments', q),
  adminCheckPayment: (id: string) => http.post<AdminCheckResult>(`/admin/payments/${id}/check`, {}),
  adminRefundPayment: (id: string, reason: string, keep?: KeepSubscriptionFields) => http.post<AdminPayment>(`/admin/payments/${id}/refund`, { reason, ...keep }),
  /** Pilote : enregistre un remboursement fait hors RecallFarm (console de l'agregateur). Idempotent par external_ref. */
  adminManualRefund: (id: string, body: { reason: string; external_ref: string; refunded_on: string } & KeepSubscriptionFields) => http.post<AdminPayment>(`/admin/payments/${id}/manual-refund`, body),
  adminReconciliations: (q: { day?: string; limit?: number } = {}) => http.get<Page<ReconciliationReport>>('/admin/payments/reconciliations', q),
  adminReconcile: (day: string) => http.post<ReconciliationReport>('/admin/payments/reconciliations', { day }),

  /* import / export */
  importCsv: (file: File, organisationId: string, kind = 'farmers') => {
    const form = new FormData();
    form.set('kind', kind);
    form.set('organisation_id', organisationId);
    form.set('file', file);
    return request<ImportResult>('POST', '/imports', { form });
  },
  commitImport: (jobId: string) => http.post<ImportCommitResult>(`/imports/${jobId}/commit`, {}),
  exportCsv: (body: { kind: 'csv'; scope: ExportScope; period: string; organisation_id?: string }) =>
    request<Response>('POST', '/exports', { body, raw: true }),

  /* params */
  /** Entites des filieres publiees (sans ferme : la pile du pays de l'utilisateur). */
  resolvedParams: (q: { country?: string } = {}) => http.get<ResolvedParams>('/params/resolved', q),
  packContent: (code: string, version: string) => http.get<{ pack: string; version: string; content: PackContent }>(`/params/packs/${code}/versions/${version}`),

  /* studio */
  studioPacks: () => http.get<Page<StudioPack>>('/studio/packs'),
  packVersions: (code: string) => http.get<Page<PackVersion>>(`/studio/packs/${code}/versions`),
  /** Sans `version`, le serveur propose le numero au-dessus de toutes les versions connues et de la source du depot. */
  createDraft: (code: string, version?: string) => http.post<PackVersion>(`/studio/packs/${code}/versions`, version ? { version } : {}),
  version: (id: string) => http.get<PackVersion>(`/studio/versions/${id}`),
  patchVersion: (id: string, content: PackContent) => asVersion(http.patch(`/studio/versions/${id}`, { content })),
  validateVersion: (id: string) => http.post<ValidationResult>(`/studio/versions/${id}/validate`, {}),
  testVersion: (id: string) => http.post<PackTestRun>(`/studio/versions/${id}/test`, {}),
  submitVersion: (id: string) => asVersion(http.post(`/studio/versions/${id}/submit`, {})),
  reviewVersion: (id: string, body: { decision: 'approuve' | 'refuse'; comments: string }) => asVersion(http.post(`/studio/versions/${id}/reviews`, body)),
  publishVersion: (id: string, rollout_pct?: number, force_entities?: ForceEntities) => asVersion(http.post(`/studio/versions/${id}/publish`, { rollout_pct, ...(force_entities ? { force_entities } : {}) })),
  rollback: (code: string, body: { to_version: string; reason: string; force_entities?: ForceEntities }) => http.post<PackVersion>(`/studio/packs/${code}/rollback`, body),
  diff: (id: string) => http.get<PackDiff>(`/studio/versions/${id}/diff`),
  simulateProtocol: (body: { version_id: string; protocol_code: string; birth_or_start_date: string }) =>
    http.post<ProtocolSimulation>('/studio/simulate-protocol', body),
};

/** Cle de la requete de l'abonnement d'un payeur (organisation active, sinon utilisateur). */
export const subscriptionKey = (accountType: 'user' | 'organisation' | undefined, accountId: string | undefined) => ['subscription', accountType, accountId] as const;
