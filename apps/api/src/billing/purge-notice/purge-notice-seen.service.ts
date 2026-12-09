import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Errors } from '../../common/errors';
import { KvService } from '../../common/kv.service';
import { TxContext } from '../../common/tx-context';
import { recomputeNoticeSentAt } from './purge-notice.sender';

/** x-rate-limits.per_account of PurgeNotice_seen: 30 per hour and account. */
export const PURGE_NOTICE_SEEN_LIMIT = 30;
export const PURGE_NOTICE_SEEN_WINDOW_MS = 3_600_000;
/** Passes whose message is shown (x-purge-notice-source.non_null_when); a closed pass takes no acknowledgement. */
const OPEN_RUN_STATUSES = ['preavis', 'attente', 'execution'];
const OPEN_ITEM_STATUSES = ['a_traiter', 'reporte'];

/**
 * BB-04 (c), POST /v1/me/purge-notice/seen (fragment inscription-essai 0.5.0, PurgeNotice_seen; purge-decouverte notice.delivery.app_ack): the display
 * of the purge notice is acknowledged for THE ACCOUNT OF THE TOKEN (never one of the body). One conditional UPDATE (`notice_app_at IS NULL`, open pass,
 * open item); then `notice_sent_at` of that item is recomputed (the application channel is delivered). An unknown run, another person's, already
 * acknowledged or closed: no effect and the same answer (no oracle). Allowed in read-only mode (ALLOWED_WRITES).
 */
@Injectable()
export class PurgeNoticeSeenService {
  constructor(
    private readonly ds: DataSource,
    private readonly kv: KvService,
  ) {}

  /** True when this call set the timestamp (for the tests and the journal; never in the response). */
  async seen(userId: string, runId: string): Promise<boolean> {
    const hit = await this.kv.hit(`purge-notice-seen:${userId}`, PURGE_NOTICE_SEEN_WINDOW_MS);
    if (hit.count > PURGE_NOTICE_SEEN_LIMIT) throw Errors.rateLimited(Math.max(1, Math.ceil(hit.ttlMs / 1000)));
    const { result } = await TxContext.transaction(this.ds, async () => {
      const m = TxContext.current()!;
      const res: unknown = await m.query(
        `UPDATE account_purge_items i SET notice_app_at = now(), updated_at = now()
           FROM account_purge_runs r
          WHERE i.run_id = $1 AND i.user_id = $2 AND i.notice_app_at IS NULL AND r.id = i.run_id
            AND r.status = ANY($3::text[]) AND i.status = ANY($4::text[])
          RETURNING i.id`,
        [runId, userId, OPEN_RUN_STATUSES, OPEN_ITEM_STATUSES],
      );
      // pg through TypeORM answers [rows, count] for an UPDATE ... RETURNING.
      const rows = Array.isArray(res) && Array.isArray(res[0]) ? res[0] : res;
      const updated = Array.isArray(rows) && rows.length > 0;
      if (updated) await recomputeNoticeSentAt(m, runId, userId);
      return updated;
    });
    return result;
  }
}
