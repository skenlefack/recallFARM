import { CanActivate, createParamDecorator, ExecutionContext, Injectable, SetMetadata } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { randomUUID } from 'crypto';
import { jwtVerify, SignJWT } from 'jose';
import { DataSource } from 'typeorm';
import { config } from '../config';
import { User } from '../database/entities';
import { Errors } from './errors';

export interface AuthUser {
  id: string;
  phone: string;
  platform_roles: string[];
  /** Moment (seconds) of the login that opened this session; null for a token obtained by /auth/refresh (ADR-020 S). */
  auth_time?: number | null;
}

export const IS_PUBLIC = 'rf:public';
export const PLATFORM_ROLES = 'rf:platform_roles';

/** Route needs no authentication. */
export const Public = () => SetMetadata(IS_PUBLIC, true);
/** Route requires one of these platform roles (platform_admin always passes). */
export const PlatformRoles = (...roles: string[]) => SetMetadata(PLATFORM_ROLES, roles);

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): AuthUser => {
  return ctx.switchToHttp().getRequest().user;
});

function ttlToSeconds(ttl: string): number {
  const m = /^(\d+)([smhd])?$/.exec(ttl.trim());
  if (!m) return 900;
  const n = Number(m[1]);
  return n * ({ s: 1, m: 60, h: 3600, d: 86400 } as Record<string, number>)[m[2] ?? 's'];
}

@Injectable()
export class TokenService {
  private enc(secret: string) {
    return new TextEncoder().encode(secret);
  }

  accessTtlS(): number {
    return ttlToSeconds(config().jwtAccessTtl);
  }

  refreshTtlS(): number {
    return ttlToSeconds(config().jwtRefreshTtl);
  }

  /**
   * `authTime` (seconds): moment of the login that opened the session (claim `auth_time`, ADR-020 S). Given by the login routes
   * (password, code); absent from the tokens of /auth/refresh, which prove no new authentication.
   */
  async signAccess(u: AuthUser, authTime?: number): Promise<string> {
    return new SignJWT({ phone: u.phone, roles: u.platform_roles, typ: 'access', ...(authTime === undefined ? {} : { auth_time: authTime }) })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(u.id)
      .setIssuedAt()
      .setIssuer('recallfarm')
      .setExpirationTime(`${this.accessTtlS()}s`)
      .sign(this.enc(config().jwtAccessSecret));
  }

  async signRefresh(userId: string): Promise<{ token: string; jti: string; expiresAt: Date }> {
    const jti = randomUUID();
    const ttl = this.refreshTtlS();
    const token = await new SignJWT({ typ: 'refresh' })
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(userId)
      .setJti(jti)
      .setIssuedAt()
      .setIssuer('recallfarm')
      .setExpirationTime(`${ttl}s`)
      .sign(this.enc(config().jwtRefreshSecret));
    return { token, jti, expiresAt: new Date(Date.now() + ttl * 1000) };
  }

  async verifyAccess(token: string): Promise<{ sub: string; phone: string; roles: string[]; iat: number; authTime: number | null }> {
    try {
      const { payload } = await jwtVerify(token, this.enc(config().jwtAccessSecret), { issuer: 'recallfarm' });
      if (payload.typ !== 'access' || !payload.sub) throw new Error('bad type');
      return {
        sub: payload.sub,
        phone: String(payload.phone),
        roles: (payload.roles as string[]) ?? [],
        iat: payload.iat ?? 0,
        authTime: typeof payload.auth_time === 'number' ? payload.auth_time : null,
      };
    } catch {
      throw Errors.unauthenticated('Jeton invalide ou expiré');
    }
  }

  async verifyRefresh(token: string): Promise<{ sub: string; jti: string; iat: number }> {
    try {
      const { payload } = await jwtVerify(token, this.enc(config().jwtRefreshSecret), { issuer: 'recallfarm' });
      if (payload.typ !== 'refresh' || !payload.sub || !payload.jti) throw new Error('bad type');
      return { sub: payload.sub, jti: payload.jti, iat: payload.iat ?? 0 };
    } catch {
      throw Errors.unauthenticated('Jeton de rafraîchissement invalide');
    }
  }
}

/** Global guard: JWT bearer authentication + platform role check. */
@Injectable()
export class AuthGuard implements CanActivate {
  private readonly lastSeen = new Map<string, number>();

  constructor(
    private readonly reflector: Reflector,
    private readonly tokens: TokenService,
    private readonly ds: DataSource,
  ) {}

  async canActivate(ctx: ExecutionContext): Promise<boolean> {
    const handlers = [ctx.getHandler(), ctx.getClass()];
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC, handlers);
    const req = ctx.switchToHttp().getRequest();
    const header: string | undefined = req.headers?.authorization;
    if (isPublic) {
      // Optional authentication on public routes.
      if (header?.startsWith('Bearer ')) {
        try {
          req.user = await this.resolveUser(header.slice(7));
        } catch {
          /* ignore */
        }
      }
      return true;
    }
    if (!header?.startsWith('Bearer ')) throw Errors.unauthenticated();
    const user = await this.resolveUser(header.slice(7));
    req.user = user;
    const roles = this.reflector.getAllAndOverride<string[]>(PLATFORM_ROLES, handlers);
    if (roles?.length && !hasPlatformRole(user, ...roles)) {
      throw Errors.forbidden('Rôle insuffisant');
    }
    return true;
  }

  private async resolveUser(token: string): Promise<AuthUser> {
    const claims = await this.tokens.verifyAccess(token);
    const user = await this.ds.getRepository(User).findOne({ where: { id: claims.sub } });
    if (!user || user.account_status === 'cloture' || user.account_status === 'suspendu') throw Errors.unauthenticated('Compte inactif');
    // ADR-020 S: a password change or reset closes every session opened before it (whole seconds: the new pair issued in the same second stays valid).
    if (user.password_changed_at && claims.iat < Math.floor(user.password_changed_at.getTime() / 1000)) throw Errors.unauthenticated('Session expirée, reconnectez-vous');
    const last = this.lastSeen.get(user.id) ?? 0;
    if (Date.now() - last > 5 * 60_000) {
      this.lastSeen.set(user.id, Date.now());
      void this.ds.query(`UPDATE users SET last_active_at = now() WHERE id = $1`, [user.id]).catch(() => undefined);
    }
    return { id: user.id, phone: user.phone, platform_roles: user.platform_roles ?? [], auth_time: claims.authTime };
  }
}

/**
 * Expert roles that `platform_admin` never inherits (C-01, SEC-PARC-07, MP-PARC-05): held only when given explicitly, and proved
 * by an expert attestation where it matters (studio).
 */
export const NEVER_INHERITED: readonly string[] = ['referent_sanitaire', 'expert_elevage'];

/** Does `platform_admin` stand for one of [roles] (none given = platform_admin itself)? Never for an expert role alone. */
function adminCovers(roles: readonly string[]): boolean {
  return roles.length === 0 || roles.some((r) => !NEVER_INHERITED.includes(r));
}

/** [u] holds one of [roles], or is `platform_admin` and one of them is not an expert role (NEVER_INHERITED). */
export function hasPlatformRole(u: AuthUser | undefined, ...roles: string[]): boolean {
  if (!u) return false;
  return (u.platform_roles.includes('platform_admin') && adminCovers(roles)) || roles.some((r) => u.platform_roles.includes(r));
}
