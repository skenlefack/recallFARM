import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { KvService } from '../../common/kv.service';
import { config } from '../../config';
import { ParcoursImpactService, type RunSummary } from './parcours-impact.service';

/** Nightly at 03:40 (after the daily aggregation of 03:00 and the purge of 03:17), under the Redis lock of ADR-013: one instance computes. */
@Injectable()
export class ParcoursImpactScheduler {
  private readonly logger = new Logger('ParcoursImpactScheduler');

  constructor(
    private readonly kv: KvService,
    private readonly impact: ParcoursImpactService,
  ) {}

  @Cron('40 3 * * *', { name: 'parcours-impact-snapshots' })
  async tick(): Promise<RunSummary | null> {
    if (!config().schedulerEnabled) return null;
    // Without Redis the lock is per process: two instances would compute at once, so nothing is computed (ADR-013).
    if (this.kv.backend !== 'redis') {
      this.logger.warn(JSON.stringify({ event: 'parcours_impact_skipped', reason: 'no_redis_lock' }));
      return null;
    }
    try {
      return (await this.kv.withLock('scheduler:parcours-impact', 30 * 60_000, () => this.impact.run())) ?? null;
    } catch (e) {
      this.logger.error(`instantanes de l'apport impossibles : ${(e as Error).message}`);
      return null;
    }
  }
}
