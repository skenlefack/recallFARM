/**
 * Read-only mode (ADR-018, D-11, contract x-read-only-policy 0.4.0): what the global ReadOnlyGuard lets through. Refusal is the DEFAULT for any
 * write (POST, PUT, PATCH, DELETE) of an authenticated user; this closed list is the exception, tested against apps/api/openapi.json
 * (src/billing/read-only/read-only.contract.spec.ts). No decorator is placed in the controllers of other modules.
 */

export const WRITE_METHODS: readonly string[] = ['POST', 'PUT', 'PATCH', 'DELETE'];

export interface RouteRule {
  method: string;
  /** Route pattern with `{param}` (OpenAPI) or `:param` (Nest): both are read the same. */
  path: string;
  why: string;
  /** Body fields the exception covers (PATCH /v1/me): a body with any other field is NOT exempt and goes through the rights like any write. */
  fields?: readonly string[];
}

/** Writes always permitted in read-only mode (x-read-only-policy.allowed_writes). */
export const ALLOWED_WRITES: readonly RouteRule[] = [
  { method: 'POST', path: '/v1/auth/register', why: 'inscription' },
  { method: 'POST', path: '/v1/auth/email/verify', why: "confirmation de l'adresse" },
  { method: 'POST', path: '/v1/auth/email/resend', why: 'renvoi du lien' },
  { method: 'POST', path: '/v1/auth/login', why: 'connexion' },
  { method: 'POST', path: '/v1/auth/password/forgot', why: 'mot de passe oublie' },
  { method: 'POST', path: '/v1/auth/password/reset', why: 'mot de passe oublie' },
  { method: 'POST', path: '/v1/me/password', why: 'securite du compte' },
  { method: 'POST', path: '/v1/me/email', why: "profil : ajouter ou changer son adresse" },
  { method: 'POST', path: '/v1/auth/otp/request', why: 'connexion' },
  { method: 'POST', path: '/v1/auth/otp/verify', why: 'connexion' },
  { method: 'POST', path: '/v1/auth/refresh', why: 'session' },
  { method: 'POST', path: '/v1/auth/logout', why: 'session' },
  { method: 'PATCH', path: '/v1/me', why: 'profil : seuls language, name et analytics_opt_out (desinscription de la mesure d usage, EF-ANA-01, BB-07) ; country et default_currency sont refuses (403 SUB-READ-ONLY)', fields: ['language', 'name', 'analytics_opt_out'] },
  { method: 'POST', path: '/v1/me/consents', why: "retrait d'un consentement toujours possible (loi 2024/017, EF-CON-02)" },
  { method: 'POST', path: '/v1/me/export', why: 'export des donnees (D-11, EF-CON-03)' },
  { method: 'POST', path: '/v1/exports', why: 'export des donnees (D-11)' },
  { method: 'DELETE', path: '/v1/me', why: 'suppression du compte (EF-CON-04)' },
  { method: 'POST', path: '/v1/me/requests/{id}/cancel', why: "annulation d'une demande d'export ou de suppression" },
  { method: 'POST', path: '/v1/me/delete/cancel', why: 'retractation de la suppression' },
  { method: 'POST', path: '/v1/subscriptions/checkout', why: 'payer pour sortir de la lecture seule' },
  { method: 'POST', path: '/v1/analytics/events', why: "mesure d'usage (pas une donnee d'elevage)" },
  { method: 'POST', path: '/v1/parcours-enrollments/{enrollmentId}/start-date-preview', why: 'apercu sans ecriture (parcours.openapi.json, D-17 P-14) : lecture portee par POST' },
  { method: 'DELETE', path: '/v1/members/{id}', why: "retrait d'un membre ou depart d'une organisation (revue M-4)" },
  {
    method: 'POST',
    path: '/v1/reminders/{id}/confirm',
    why: "rappel fait (D-11 point 6, sante publique) ; en lecture seule le service applique ReadOnlyPolicy (rappel_fait du pack) et refuse cout, stock, id existant, autre maladie",
  },
  { method: 'POST', path: '/v1/alerts/{id}/ack', why: 'securite des animaux : prendre en compte une alerte reste possible (decision m11)' },
  { method: 'POST', path: '/v1/alerts/{id}/resolve', why: 'securite des animaux : clore une alerte reste possible (decision m11)' },
  { method: 'POST', path: '/v1/me/purge-notice/seen', why: "accuse d'affichage du preavis de suppression (D-11 point 10) : jamais bloque par la lecture seule" },
  { method: 'POST', path: '/v1/me/trial', why: "demarrer l'essai pour sortir de la lecture seule (Q-SEC01-01)" },
  { method: 'POST', path: '/v1/imports/{id}/cancel', why: "annulation, dans les 24 h, d'un import deja valide : ne retire que ce que cet import a cree (revue globale vague 3, BB-07-bis)" },
];

/**
 * x-read-only-policy.conditional_exemptions (fragment inscription-essai, DI-05bis, BB-07-bis): routes the guard lets through ONLY in a state it reads itself
 * (never the body nor a header). Closed list: the replay of the commit of an import already `importe` (idempotent answer, nothing written); any other
 * commit stays refused. The state is read by WriteTargetResolver (write-target.ts) in the query that finds the organisation of the job.
 */
export const CONDITIONAL_EXEMPTIONS: readonly RouteRule[] = [
  { method: 'POST', path: '/v1/imports/{id}/commit', why: "rejeu d'une validation deja faite (import_jobs.status = 'importe') : reponse idempotente, aucune ecriture" },
];

/** Routes decided per change by their service, never as a whole by the guard (x-read-only-policy.service_level and .replay): `held[]` of the push. */
export const SERVICE_LEVEL: readonly RouteRule[] = [{ method: 'POST', path: '/v1/sync/push', why: 'held[] par changement (BE-03), ReadOnlyPolicy dans le service' }];

/** Prefixes outside the policy (x-read-only-policy.out_of_policy). */
export const OUT_OF_POLICY_PREFIXES: readonly string[] = [
  '/v1/admin/', '/v1/studio/', '/v1/dev/', '/v1/payments/webhook', '/v1/connectors/', '/v1/inbound/', '/v1/ingest/',
];

/** `{id}` and `:id` become `{}`: the same route written either way. */
export const normalisePath = (path: string): string => path.replace(/\{[^}/]+\}/g, '{}').replace(/:[A-Za-z_][A-Za-z0-9_]*/g, '{}').replace(/\/+$/, '');

const key = (method: string, path: string): string => `${method.toUpperCase()} ${normalisePath(path)}`;
const ALLOWED = new Map(ALLOWED_WRITES.map((r) => [key(r.method, r.path), r]));
const SERVICE = new Set(SERVICE_LEVEL.map((r) => key(r.method, r.path)));

/**
 * Whether the guard lets this write through without looking at the rights. An exception with `fields` (PATCH /v1/me) covers a body made of those fields
 * only: any other key (country, default_currency...) leaves the exception. [body] is the parsed JSON body; a body that is not an object has no key.
 */
export function isExempt(method: string, route: string, body?: unknown): boolean {
  const k = key(method, route);
  const rule = ALLOWED.get(k);
  if (rule) {
    if (!rule.fields) return true;
    const keys = body !== null && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body) : [];
    return keys.every((f) => rule.fields?.includes(f));
  }
  return SERVICE.has(k) || OUT_OF_POLICY_PREFIXES.some((p) => route.startsWith(p));
}
