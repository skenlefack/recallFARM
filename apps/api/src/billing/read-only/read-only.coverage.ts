/**
 * Channels that write without the global guard (no HTTP user, or a decision per change) and must call ReadOnlyPolicy themselves before read-only mode
 * can be enforced (ADR-018, contract x-read-only-policy.service_level). `TRIAL_ENFORCEMENT=on` is REFUSED at start-up while one of them is false: the
 * guard alone would let those channels write freely. The task that wires a channel (BE-03: sync_push; BE-05: inbound, connectors; ingest) flips its flag
 * in the same commit, with its test.
 */
export const READ_ONLY_COVERAGE: Readonly<Record<'sync_push' | 'inbound' | 'connectors' | 'ingest' | 'imports', boolean>> = {
  sync_push: false,
  inbound: false,
  connectors: false,
  ingest: false,
  /** POST /imports as a multipart form: its organisation_id is invisible to a guard, the import service must call ReadOnlyPolicy itself. */
  imports: false,
};

/** Names of the channels not wired yet. */
export function uncoveredChannels(coverage: Readonly<Record<string, boolean>> = READ_ONLY_COVERAGE): string[] {
  return Object.entries(coverage).filter(([, wired]) => !wired).map(([name]) => name);
}
