import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { config } from '../config';

/**
 * Limits of the heavy studio routes (revue securite v5 M5): validate and simulate resolve every country stack, test
 * replays every shared vector and writes param_test_runs. Counted per authenticated user (many users share one mobile
 * operator NAT), on top of the global limit per IP. Limits derive from THROTTLE_LIMIT (300 by default: validate and
 * simulate 20, test 5 per minute and per user).
 */
abstract class StudioThrottler extends ThrottlerGuard {
  protected abstract readonly throttlerName: string;
  protected abstract limit(): number;

  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const req = context.switchToHttp().getRequest<{ user?: { id?: string }; ip?: string }>();
    const tracker = req.user?.id ? `user:${req.user.id}` : `ip:${req.ip ?? ''}`;
    const limit = this.limit();
    return this.handleRequest({
      context,
      limit,
      ttl: 60_000,
      blockDuration: 60_000,
      throttler: { name: this.throttlerName, limit, ttl: 60_000, ignoreUserAgents: [] },
      getTracker: async () => tracker,
      generateKey: (ctx, suffix, name) => this.generateKey(ctx, suffix, name),
    });
  }
}

/** validate and simulate-protocol. */
@Injectable()
export class StudioRunThrottlerGuard extends StudioThrottler {
  protected readonly throttlerName = 'studio-run';
  protected limit(): number {
    return Math.max(20, Math.floor(config().throttleLimit / 15));
  }
}

/** test (every vector, written run reports). */
@Injectable()
export class StudioTestThrottlerGuard extends StudioThrottler {
  protected readonly throttlerName = 'studio-test';
  protected limit(): number {
    return Math.max(5, Math.floor(config().throttleLimit / 60));
  }
}
