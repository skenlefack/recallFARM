/**
 * Channels that write without the global guard (no HTTP user, or a decision per change) and must call ReadOnlyPolicy themselves before read-only mode
 * can be enforced (ADR-018, contract x-read-only-policy.service_level). `TRIAL_ENFORCEMENT=on` is REFUSED at start-up while one of them is false: the
 * guard alone would let those channels write freely. The task that wires a channel (BE-03: sync_push; BE-05: inbound, connectors; DI-05: imports)
 * flips its flag in the same commit, with its test. Devices (`/v1/ingest/`) are NOT a channel: out of policy by contract (amendement d'ADR-018, BB-06).
 */
export type CoverageChannel = 'sync_push' | 'inbound' | 'connectors' | 'imports';

export const READ_ONLY_COVERAGE: Readonly<Record<CoverageChannel, boolean>> = {
  sync_push: false,
  inbound: false,
  connectors: false,
  /** POST /imports as a multipart form: its organisation_id is invisible to a guard, the import service must call ReadOnlyPolicy itself. */
  imports: false,
};

/**
 * HTTP entry of each channel (route prefix of apps/api/openapi.json). `inbound` and `connectors` are out of policy for the guard (system routes) but carry
 * farmer entries (USSD, SMS) checked at service level; `sync_push` and `imports` are behind the guard but decide per change or per body.
 */
export const COVERAGE_ENTRY: Readonly<Record<CoverageChannel, string>> = {
  sync_push: '/v1/sync/push',
  inbound: '/v1/inbound/',
  connectors: '/v1/connectors/',
  imports: '/v1/imports',
};

/**
 * Prefixes of x-read-only-policy.out_of_policy that carry NO farmer entry, so no service-level check: platform roles, outside production, the
 * aggregator, and devices (a measure is not an entry and feeds the alerts; a device quota is checked at enrolment, a farmer route behind the guard).
 * Every out-of-policy prefix is either here or the entry of a channel above (read-only.coverage.spec.ts).
 */
export const OUT_OF_POLICY_WITHOUT_ENTRY: readonly string[] = ['/v1/admin/', '/v1/studio/', '/v1/dev/', '/v1/payments/webhook', '/v1/ingest/'];

/** Names of the channels not wired yet. */
export function uncoveredChannels(coverage: Readonly<Record<string, boolean>> = READ_ONLY_COVERAGE): string[] {
  return Object.entries(coverage).filter(([, wired]) => !wired).map(([name]) => name);
}
