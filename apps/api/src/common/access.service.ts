import { Injectable } from '@nestjs/common';
import { dbOf } from './tx-context';
import { DataSource } from 'typeorm';
import { Farm, Membership } from '../database/entities';
import { AuthUser, hasPlatformRole } from './auth';
import { Errors } from './errors';
import { RequestMemo } from './request-memo';

export const ORG_MANAGER_ROLES = ['admin', 'proprietaire', 'veterinaire'];

export type FarmAction = 'read' | 'write' | 'configure' | 'delete';
export type OrgAction = 'read' | 'write';

/** Membership role rank: nobody grants, edits or removes a role above their own (Q-SEC-01). */
export const ROLE_RANK: Record<string, number> = { admin: 4, proprietaire: 3, veterinaire: 2, agent: 1, membre: 1, prestataire: 1 };

/** Role and scope checks: platform roles, membership roles, farm ownership and agent scope (05 §22). */
@Injectable()
export class AccessService {
  private get db() {
    return dbOf(this.ds);
  }

  constructor(private readonly ds: DataSource) {}

  /** Farms the user works on directly: owned + agent scope (+ every org farm for org managers when asked). */
  async farmIds(user: AuthUser, opts: { includeOrgManaged?: boolean } = {}): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.db.query(
      `SELECT f.id FROM farms f
        WHERE f.deleted_at IS NULL AND (
          f.owner_id = $1 OR EXISTS (
            SELECT 1 FROM memberships m
             WHERE m.user_id = $1 AND m.deleted_at IS NULL AND m.status = 'actif' AND m.organisation_id = f.organisation_id
               AND ((m.role = 'agent' AND m.farmer_scope ? f.id::text) OR ($2::boolean AND m.role = ANY($3)))
          ))
        ORDER BY f.created_at`,
      [user.id, !!opts.includeOrgManaged, ORG_MANAGER_ROLES],
    );
    return rows.map((r) => r.id);
  }

  /**
   * Role x action matrix (PROVISIONAL, least privilege, to be validated by the PO: Q-SEC-01).
   * - read: owner, `support` (platform, read only), org managers, agents in their scope.
   * - write: owner, org managers (admin, proprietaire, veterinaire), agents in their scope. Never `support`.
   * - configure (settings: on-call phone, thresholds): owner and org `admin` only.
   * - delete (the farm itself): owner only.
   */
  async canAccessFarm(user: AuthUser, farm: Farm, action: FarmAction): Promise<boolean> {
    if (farm.owner_id === user.id) return true;
    if (action === 'delete') return false;
    if (action === 'read' && hasPlatformRole(user, 'support')) return true;
    if (!farm.organisation_id) return false;
    const m = await this.db.getRepository(Membership).findOne({
      where: { user_id: user.id, organisation_id: farm.organisation_id, status: 'actif' },
    });
    if (!m) return false;
    if (action === 'configure') return m.role === 'admin';
    if (ORG_MANAGER_ROLES.includes(m.role)) return true;
    return m.role === 'agent' && (m.farmer_scope ?? []).includes(farm.id);
  }

  /** Same check from a farm id: false when the farm does not exist or is out of scope (never throws on denial). */
  async canAccessFarmId(user: AuthUser, farmId: string, action: FarmAction): Promise<boolean> {
    const f = await this.db.getRepository(Farm).findOne({ where: { id: farmId } });
    return !!f && (await this.canAccessFarm(user, f, action));
  }

  /** Loads a farm and checks access for `action` (404 when unknown, 403 when out of scope). Memoised inside `RequestMemo.run` (sync push). */
  async farm(user: AuthUser, farmId: string, action: FarmAction): Promise<Farm> {
    const farm = await RequestMemo.get(`farm:${user.id}:${farmId}:${action}`, async () => {
      const f = await this.db.getRepository(Farm).findOne({ where: { id: farmId } });
      if (!f) throw Errors.notFound('Exploitation');
      if (!(await this.canAccessFarm(user, f, action))) throw Errors.forbidden("Cette exploitation n'est pas dans votre périmètre");
      return f;
    });
    // Each caller gets its own deep copy: a service that mutates the farm (or its jsonb fields) must not leak into the next change.
    return Object.assign(Object.create(Object.getPrototypeOf(farm)) as Farm, structuredClone(farm));
  }

  async membership(user: AuthUser, organisationId: string): Promise<Membership | null> {
    return this.db.getRepository(Membership).findOne({ where: { user_id: user.id, organisation_id: organisationId, status: 'actif' } });
  }

  async assertOrgMember(user: AuthUser, organisationId: string): Promise<Membership | null> {
    if (hasPlatformRole(user, 'support')) return null;
    const m = await this.membership(user, organisationId);
    if (!m) throw Errors.forbidden("Vous n'êtes pas membre de cette organisation");
    return m;
  }

  /** Org manager check. `support` passes for reads only (read-only platform role, Q-SEC-01); writes are the default. */
  async assertOrgManager(user: AuthUser, organisationId: string, action: OrgAction = 'write'): Promise<Membership | null> {
    if (action === 'read' && hasPlatformRole(user, 'support')) return null;
    const m = await this.membership(user, organisationId);
    if (!m || !ORG_MANAGER_ROLES.includes(m.role)) throw Errors.forbidden("Rôle d'administration de l'organisation requis");
    return m;
  }
}
