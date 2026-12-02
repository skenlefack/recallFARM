import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { KvService } from '../common/kv.service';
import { config } from '../config';
import { RemindersService } from './reminders.service';

/**
 * Takes up the subjects whose reminder recomputation failed while their act was pushed (« recalcul en attente par sujet »,
 * Q-PAR-WF-08 (3), R1): every 10 minutes, under a Redis lock when available (model: PaymentsScheduler). Several instances stay safe
 * without Redis too: each subject is claimed FOR UPDATE SKIP LOCKED in its own transaction. Also run once at startup (bootstrap).
 */
@Injectable()
export class ReminderRecomputeScheduler {
  private readonly logger = new Logger('ReminderRecomputeScheduler');

  constructor(
    private readonly kv: KvService,
    private readonly reminders: RemindersService,
  ) {}

  @Cron(CronExpression.EVERY_10_MINUTES, { name: 'reminder-recompute-pending' })
  async tick(): Promise<number | null> {
    if (!config().schedulerEnabled) return null;
    try {
      const n = await this.kv.withLock('scheduler:reminder-recompute-pending', 9 * 60_000, () => this.reminders.retryPendingRecomputes());
      if (n) this.logger.log(`recalcul en attente par sujet : ${n} sujet(s) repris`);
      return n ?? null;
    } catch (e) {
      this.logger.error(`reprise du recalcul en attente impossible : ${(e as Error).message}`);
      return null;
    }
  }
}
