import { ExecutionContext, Injectable } from '@nestjs/common';
import { ThrottlerGuard } from '@nestjs/throttler';
import { config } from '../../config';

/** Key of the per-user counter: the authenticated user (many admins may share one NAT), else the address. */
export function secretsTracker(req: { user?: { id?: string }; ip?: string }): string {
  return req.user?.id ? `user:${req.user.id}` : `ip:${req.ip ?? ''}`;
}

/** Limit per minute and per user of the secret writes: max(10, THROTTLE_LIMIT / 30) (10 with the default 300). */
export function secretsWriteLimit(throttleLimit: number = config().throttleLimit): number {
  return Math.max(10, Math.floor(throttleLimit / 30));
}

/**
 * Writes of secrets (PUT, import-env) counted PER USER (revue S-04, mineur 5 ; same pattern as StudioThrottler), on top of the global
 * limit per address: a stolen session cannot write in bursts from several addresses.
 */
@Injectable()
export class PaymentSecretsThrottlerGuard extends ThrottlerGuard {
  override async canActivate(context: ExecutionContext): Promise<boolean> {
    const tracker = secretsTracker(context.switchToHttp().getRequest());
    const limit = secretsWriteLimit();
    return this.handleRequest({
      context,
      limit,
      ttl: 60_000,
      blockDuration: 60_000,
      throttler: { name: 'payment-secrets', limit, ttl: 60_000, ignoreUserAgents: [] },
      getTracker: async () => tracker,
      generateKey: (ctx, suffix, name) => this.generateKey(ctx, suffix, name),
    });
  }
}
