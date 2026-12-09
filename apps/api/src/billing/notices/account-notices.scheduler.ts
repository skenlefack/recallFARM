import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { KvService } from '../../common/kv.service';
import { config } from '../../config';
import { AccountNoticesService, NoticePassResult } from './account-notices.service';

/** Lock of the pass (one instance at a time); the per-account advisory lock still guards a pass that outlives it (ADR-013). */
export const ACCOUNT_NOTICES_LOCK = 'scheduler:account-notices';
const LOCK_TTL_MS = 10 * 60_000;

/**
 * Account notices (BB-04 a): every 15 minutes, so that the notice of the day leaves shortly after 08:00 local time in every country of the deployment.
 * Nothing is sent while TRIAL_ENFORCEMENT=off (the pass only counts `would_send`, Q-V3-01).
 */
@Injectable()
export class AccountNoticesScheduler {
  private readonly logger = new Logger('AccountNoticesScheduler');

  constructor(
    private readonly kv: KvService,
    private readonly notices: AccountNoticesService,
  ) {}

  @Cron('*/15 * * * *', { name: 'account-notices' })
  async tick(now = new Date()): Promise<NoticePassResult | null> {
    if (!config().schedulerEnabled) return null;
    try {
      const r = await this.kv.withLock(ACCOUNT_NOTICES_LOCK, LOCK_TTL_MS, () => this.notices.run(now));
      if (r && (Object.keys(r.trial_notice).length || Object.keys(r.read_only_notice).length)) this.logger.log(`avis de compte : ${JSON.stringify(r)}`);
      return r ?? null;
    } catch (e) {
      this.logger.error(`avis de compte impossibles : ${(e as Error).message}`);
      return null;
    }
  }
}
