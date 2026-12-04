import { randomUUID } from 'crypto';
import { Injectable } from '@nestjs/common';
import { KvService } from '../../common/kv.service';

/**
 * Circuit breaker per aggregator (ADR-017 D4). Counts `indisponible` and `inconnu` outcomes (delay, 5xx, unknown answer) in a fixed window
 * kept in Redis (`KvService.hit`), or per instance without Redis (dette documented in the ADR). Open: new payments of this aggregator fail
 * fast (422 PAY-SUSPENDED) instead of waiting for the delay, WITHOUT being sent anywhere else (Q-PAY-18). After `open_s` one trial
 * payment is let through (half-open): success closes, failure opens again.
 */
export interface BreakerSettings {
  breaker_window_s: number;
  breaker_min_calls: number;
  breaker_failure_ratio_pct: number;
  breaker_open_s: number;
  /** Delay of one initiation: the trial lock must outlast it, or a second trial could start while the first still runs. */
  initiate_budget_s?: number;
}

export type BreakerState = 'ferme' | 'ouvert' | 'demi_ouvert';

export interface BreakerHealth {
  breaker: BreakerState | 'inconnu';
  failures_window: number;
  calls_window: number;
  opened_until: string | null;
}

/** Outcome classes of an initiation (contract OutcomeClass). Only the last two count against the aggregator. */
export type OutcomeClass = 'accepte' | 'refus_sur' | 'indisponible' | 'inconnu';
export const FAILURE_CLASSES: readonly OutcomeClass[] = ['indisponible', 'inconnu'];

@Injectable()
export class PaymentBreaker {
  constructor(private readonly kv: KvService) {}

  private key(connector: string, what: string): string {
    return `pay:brk:${connector}:${what}`;
  }

  /**
   * Is a new payment of this aggregator admitted? `ouvert`: no. `demi_ouvert`: yes, and this payment is THE trial (one at a time).
   * The open marker holds the end of the open period (epoch ms); once past, the first caller takes the trial lock. The lock is OWNED: it
   * holds a unique value, returned as `trial`, and only that value releases it (compare-and-delete). A trial that outlived its lock never
   * frees the lock of the trial that followed (R-01 minor 1).
   */
  async admit(connector: string, s: BreakerSettings): Promise<{ state: BreakerState; trial: string | null }> {
    const until = await this.kv.get(this.key(connector, 'open'));
    if (until === null) return { state: 'ferme', trial: null };
    if (Number(until) > Date.now()) return { state: 'ouvert', trial: null };
    const token = randomUUID();
    const took = await this.kv.setNx(this.key(connector, 'trial'), token, this.trialMs(s));
    return took ? { state: 'demi_ouvert', trial: token } : { state: 'ouvert', trial: null };
  }

  /** Records the class of an initiation. Opens the breaker when the window holds enough calls and too many failures. */
  async record(connector: string, outcome: OutcomeClass, s: BreakerSettings, admitted: BreakerState = 'ferme', trial: string | null = null): Promise<void> {
    const failed = FAILURE_CLASSES.includes(outcome);
    if (admitted === 'demi_ouvert') {
      // Only our own trial lock is dropped; the verdict of the trial is applied whatever (it is a real answer of the aggregator).
      if (trial) await this.kv.delIfEquals(this.key(connector, 'trial'), trial);
      if (failed) {
        await this.open(connector, s);
        return;
      }
      for (const w of ['open', 'calls', 'fails']) await this.kv.del(this.key(connector, w));
      return;
    }
    const windowMs = s.breaker_window_s * 1000;
    const calls = await this.kv.hit(this.key(connector, 'calls'), windowMs);
    if (!failed) return;
    const fails = await this.kv.hit(this.key(connector, 'fails'), windowMs);
    if (calls.count >= s.breaker_min_calls && fails.count * 100 >= calls.count * s.breaker_failure_ratio_pct) await this.open(connector, s);
  }

  /** How long one trial may hold the lock: at least one initiation (budget + 5 s) and at least the open period. */
  private trialMs(s: BreakerSettings): number {
    return Math.max(s.breaker_open_s, (s.initiate_budget_s ?? 25) + 5, 10) * 1000;
  }

  private async open(connector: string, s: BreakerSettings): Promise<void> {
    const until = Date.now() + s.breaker_open_s * 1000;
    // A new period starts from zero: the failures that opened it must not count again against the next trial window.
    await this.kv.del(this.key(connector, 'calls'));
    await this.kv.del(this.key(connector, 'fails'));
    // The marker outlives its end by one period so that the half-open trial can find it.
    await this.kv.set(this.key(connector, 'open'), String(until), s.breaker_open_s * 1000 + this.trialMs(s));
  }

  /** A trial payment that never reached the aggregator: the trial lock is dropped so that the next payment can be the trial. */
  async release(connector: string, trial: string | null): Promise<void> {
    if (trial) await this.kv.delIfEquals(this.key(connector, 'trial'), trial);
  }

  /** Back to closed (a trial succeeded, or an administrator resumed the aggregator). */
  async reset(connector: string): Promise<void> {
    for (const w of ['open', 'trial', 'calls', 'fails']) await this.kv.del(this.key(connector, w));
  }

  async health(connector: string): Promise<BreakerHealth> {
    const [until, calls, fails] = await Promise.all([this.kv.get(this.key(connector, 'open')), this.kv.get(this.key(connector, 'calls')), this.kv.get(this.key(connector, 'fails'))]);
    const base = { failures_window: Number(fails ?? 0), calls_window: Number(calls ?? 0) };
    if (until === null) return { breaker: 'ferme', ...base, opened_until: null };
    const end = Number(until);
    if (end > Date.now()) return { breaker: 'ouvert', ...base, opened_until: new Date(end).toISOString() };
    return { breaker: 'demi_ouvert', ...base, opened_until: null };
  }
}
