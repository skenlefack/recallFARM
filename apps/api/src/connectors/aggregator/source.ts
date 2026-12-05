/**
 * Port between the registry of database aggregators (B-02, backend-economie-reseau: file ∪ database, generation, versions
 * kept for open payments, unavailable aggregator) and the execution engine of this folder (integrations).
 *
 * B-02 builds one AggregatorHttp per loaded version with `createAggregatorClient` and binds AGGREGATOR_SOURCE. The payment
 * provider (payment.providers.ts) and the callback route (connectors.controller.ts) only read through this port.
 */
import { createEgressFetch, EgressFetch } from '../../common/security/egress-guard';
import { RestrictedResolver } from '../ref-resolver';
import { AggregatorHttp } from './aggregator-http';
import type { AggregatorDescriptor, AggregatorMode } from './descriptor.types';

export interface AggregatorSource {
  /** Rereads the registry when its cache (2 s) has expired; called before `knows` on the paths that cannot be async afterwards (callbacks). */
  refresh?(): Promise<void>;
  /**
   * True when `code` exists in the database, WHATEVER its state (draft, suspended, unavailable, retired). The database wins
   * over a file connector of the same name (ADR-017 D1): when `knows` is true and `client` gives null, the call is refused
   * (initiation, status, refund: definitive, no call; callback: 401), never sent to the file registry.
   */
  knows(code: string): boolean;
  /**
   * Client of `code` at EXACTLY `version` (the version recorded on a payment); never another version, never the active one by default.
   * Null when `version` is absent (null or undefined: a payment without a recorded version for a code of the database is served by no
   * client and the status poll flags it `a_verifier`, ADR-017 D5), and when the aggregator is unknown, the version is not loaded, the
   * aggregator is suspended for this use, or unavailable (key, integrity, decryption: D1).
   */
  client(code: string, version?: number | null): AggregatorHttp | null;
  /** Callback check: the active version first, then the retired versions still referenced by open payments (D5). */
  inboundCandidates(code: string): AggregatorHttp[];
  /**
   * Active version of `code` (null: none). A callback verified by any OTHER candidate is accepted only for the payment that version launched
   * (m-9). Absent (a test source): the first candidate counts as the active one.
   */
  activeVersion?(code: string): number | null;
  /** Codes of the loaded aggregators (daily reconciliation). */
  codes(): string[];
}

export const AGGREGATOR_SOURCE = 'AGGREGATOR_SOURCE';

export interface CreateAggregatorClientOptions {
  code: string;
  version: number;
  mode: AggregatorMode | null;
  descriptor: AggregatorDescriptor;
  /** From the template file (agregateur-modele.schema.json). */
  template: { secret_paths: readonly string[]; fields: ReadonlyArray<{ env?: string }> };
  /** Decrypted secrets of the version by field name (S-01); may throw KeyringUnavailableError. */
  secrets: (name: string) => string | undefined;
  params?: Readonly<Record<string, string>>;
  /** Parsed PAYMENT_ENV_ALLOWLIST (parseEnvAllowlist). */
  envAllowlist?: readonly string[];
  /** Read once for admitted names only (R1); typically process.env. */
  envSource?: Readonly<Record<string, string | undefined>>;
  /** Default: createEgressFetch({}) with PAYMENT_ALLOWED_HOSTS (D3). Tests inject a fake server. */
  fetch?: EgressFetch;
  now?: () => number;
}

/** One execution client per loaded version, with the restricted resolver (R1, R9) and the egress guard (D3). */
export function createAggregatorClient(o: CreateAggregatorClientOptions): AggregatorHttp {
  const refs = new RestrictedResolver({
    secretPaths: o.template.secret_paths,
    templateEnv: o.template.fields.map((f) => f.env).filter((e): e is string => !!e),
    envAllowlist: o.envAllowlist,
    envSource: o.envSource,
    secrets: o.secrets,
    params: o.params,
  });
  return new AggregatorHttp({ code: o.code, version: o.version, mode: o.mode, descriptor: o.descriptor, refs, fetch: o.fetch ?? createEgressFetch({}), now: o.now });
}
