import { CanActivate, ExecutionContext, Injectable } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { AuthUser, IS_PUBLIC } from '../../common/auth';
import { isExempt, WRITE_METHODS } from './read-only.constants';
import { ORDINARY_WRITE, ReadOnlyPolicy } from './read-only.policy';
import { CONDITIONALLY_EXEMPT, WriteTargetResolver } from './write-target';

/** Header of a replay of a write made before the end of the rights (mobile queued actions): `X-RF-Replay: 1` (the web never sends it). */
export const REPLAY_HEADER = 'x-rf-replay';

/**
 * Global guard, registered AFTER AuthGuard (ADR-018, D-11 points 4 and 6): in read-only mode every write (POST, PUT, PATCH, DELETE) of an authenticated
 * user is refused with 403 PLAN_REQUIRED / SUB-READ-ONLY, except the closed list of read-only.constants.ts (and the prefixes out of policy). Reads are never
 * looked at. With TRIAL_ENFORCEMENT=off it returns at once: no read, nothing blocked.
 */
@Injectable()
export class ReadOnlyGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly policy: ReadOnlyPolicy,
    private readonly targets: WriteTargetResolver,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    if (!this.policy.enforced) return true;
    const req = ctx.switchToHttp().getRequest();
    if (!WRITE_METHODS.includes(req.method)) return true;
    if (this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, [ctx.getHandler(), ctx.getClass()])) return true;
    const user: AuthUser | undefined = req.user;
    if (!user) return true;
    const route: string = req.route?.path ?? req.path;
    if (isExempt(req.method, route, req.body)) return true;
    const target = await this.targets.resolve(user, { route, params: req.params ?? {}, body: req.body });
    // No reachable target (the service answers 403/404), or a conditional exemption granted on the state read (DI-05bis): through.
    if (!target || target === CONDITIONALLY_EXEMPT) return true;
    await this.policy.assertTarget(target, ORDINARY_WRITE, { replay: req.headers?.[REPLAY_HEADER] === '1' });
    return true;
  }
}
