import { Injectable } from '@nestjs/common';
import type { AggregatorHttp } from '../../connectors/aggregator/aggregator-http';
import type { AggregatorSource } from '../../connectors/aggregator/source';
import { PaymentRegistry } from './aggregator.registry';

/**
 * The aggregators of the database as the payment provider and the callback route see them (`AGGREGATOR_SOURCE`, ADR-017 D1, D5). A thin,
 * synchronous view of the registry: whoever uses it has just awaited `refresh()` (callbacks) or the priming of the provider (payments).
 */
@Injectable()
export class RegistryAggregatorSource implements AggregatorSource {
  constructor(private readonly registry: PaymentRegistry) {}

  async refresh(): Promise<void> {
    await this.registry.current();
  }

  /** True for a code that exists in the database, whatever its state: the file never answers for it. */
  knows(code: string): boolean {
    return this.registry.knows(code);
  }

  /**
   * The client of the EXACT version asked: never another one, and NEVER the current one by default. A payment without a version for a code
   * the database holds (a row that predates the registry) is served by no client; the status poll then flags it `a_verifier`. Null:
   * no version asked, suspended, unavailable, not loaded.
   */
  client(code: string, version?: number | null): AggregatorHttp | null {
    if (version === undefined || version === null) return null;
    return this.registry.peek(code, version)?.agg ?? null;
  }

  /** Callback check: the active version, then the retired ones an open payment still refers to (D5). */
  inboundCandidates(code: string): AggregatorHttp[] {
    return this.registry.verifiersSync(code).flatMap((c) => (c.agg ? [c.agg] : []));
  }

  /** The active version as the registry last read it: the only one that verifies callbacks for every payment of the code (m-9). */
  activeVersion(code: string): number | null {
    return this.registry.activeVersionSync(code);
  }

  codes(): string[] {
    return this.registry.codes();
  }
}
