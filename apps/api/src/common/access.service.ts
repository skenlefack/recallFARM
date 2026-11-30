import { Injectable } from '@nestjs/common';
import { dbOf } from './tx-context';
import { DataSource } from 'typeorm';
import { Farm, Membership } from '../database/entities';
import { AuthUser, hasPlatformRole } from './auth';
import { Errors } from './errors';
import { RequestMemo } from './request-memo';

/** Org-level managers (members, import/export, dashboards). The vétérinaire is NOT one (01 §3.2, RG-VTR-01). */
export const ORG_MANAGER_ROLES = ['admin', 'proprietaire'];

/**
 * Farm actions (01 §3.2 matrix; C = create, L = read, M = modify, S = delete):
 * - read / write: cheptel, journal, santé (lecture), tâches, reproduction, projection (L, CLM);
 * - read_finance / write_finance: stocks, ventes, dépenses, trésorerie (the vétérinaire has no right at all);
 * - write_health: acts of health (the vétérinaire: "L + actes");
 * - delete: the content (dogs, batches, animals, acts, logs): "S" is for the owner and the org admin, never the agent;
 * - thresholds: farm parameters (seuils, objectifs): CLM for the agent in scope;
 * - oncall: on-call phone ("CLMS + astreinte"): owner and org admin only;
 * - delete_farm: the farm itself, owner only.
 */
export type FarmAction = 'read' | 'write' | 'read_finance' | 'write_finance' | 'write_health' | 'delete' | 'thresholds' | 'oncall' | 'delete_farm';
export type OrgAction = 'read' | 'write';

const COMMON: FarmAction[] = ['read', 'read_finance', 'write', 'write_finance', 'write_health', 'thresholds'];
/** What an org membership role grants on a farm shared with the organisation (and in scope for an agent). */
const ROLE_ACTIONS: Record<string, FarmAction[]> = {
  admin: [...COMMON, 'delete', 'oncall'],
  proprietaire: COMMON,
  agent: COMMON,
  veterinaire: ['read', 'write_health'],
};

/** Consent scope that opens a farm to a membership role (03 §8: the latest record per user, scope and organisation counts). */
export const consentScopeOf = (role: string): string => (role === 'veterinaire' ? 'partage_veterinaire' : 'partage_organisation');

/**
 * SQL: the farm `f` (alias) whose owner has an active consent (latest record per user, scope, organisation: granted, not revoked)
 * for the organisation of the farm and the scope `scopeSql`, and who is still an active member of that organisation (a removed member
 * cuts the sharing at once; the farm stays attached and the sharing resumes if they are readmitted and consent). The single rule behind org_shared_farms (access, dashboard, exports, alerts).
 */
export const sharedWith = (f: string, scopeSql: string): string =>
  `(EXISTS (SELECT 1 FROM (SELECT DISTINCT ON (c.user_id, c.scope, c.organisation_id) c.granted, c.revoked_at FROM consents c
            WHERE c.user_id = ${f}.owner_id AND c.scope = ${scopeSql} AND c.organisation_id = ${f}.organisation_id
            ORDER BY c.user_id, c.scope, c.organisation_id, c.created_at DESC, c.granted ASC, c.id DESC) l
          WHERE l.granted AND l.revoked_at IS NULL)
   AND EXISTS (SELECT 1 FROM memberships om WHERE om.user_id = ${f}.owner_id AND om.organisation_id = ${f}.organisation_id AND om.status = 'actif' AND om.deleted_at IS NULL))`;
/** Farms of an organisation shared by their owner (partage_organisation): `f` must be the farms alias. */
export const orgSharedFarm = (f = 'f'): string => `(${f}.organisation_id IS NOT NULL AND ${sharedWith(f, "'partage_organisation'")})`;

/** Membership role rank: nobody grants, edits or removes a role above their own (Q-SEC-02). */
export const ROLE_RANK: Record<string, number> = { admin: 4, proprietaire: 3, veterinaire: 2, agent: 1, membre: 1, prestataire: 1 };

/** Role and scope checks: platform roles, membership roles, farm ownership, agent scope and owner's consent (05 §22, 01 §3.2). */
@Injectable()
export class AccessService {
  private get db() {
    return dbOf(this.ds);
  }

  constructor(private readonly ds: DataSource) {}

  /**
   * Farms the user works on directly: owned, plus the farms shared with an organisation of the user by consent
   * (agent in scope, vétérinaire with partage_veterinaire, and every org farm for org managers when asked).
   * `finance: true` leaves out what the role cannot read in stocks and sales (the vétérinaire).
   */
  async farmIds(user: AuthUser, opts: { includeOrgManaged?: boolean; finance?: boolean } = {}): Promise<string[]> {
    const rows: Array<{ id: string }> = await this.db.query(
      `SELECT f.id FROM farms f
        WHERE f.deleted_at IS NULL AND (
          f.owner_id = $1 OR (f.organisation_id IS NOT NULL AND EXISTS (
            SELECT 1 FROM memberships m
             WHERE m.user_id = $1 AND m.deleted_at IS NULL AND m.status = 'actif' AND m.organisation_id = f.organisation_id
               AND ((m.role = 'agent' AND m.farmer_scope ? f.id::text) OR ($2::boolean AND m.role = ANY($3)) OR (m.role = 'veterinaire' AND NOT $4::boolean))
               AND ${sharedWith('f', "CASE WHEN m.role = 'veterinaire' THEN 'partage_veterinaire' ELSE 'partage_organisation' END")}
          )))
        ORDER BY f.created_at`,
      [user.id, !!opts.includeOrgManaged, ORG_MANAGER_ROLES, !!opts.finance],
    );
    return rows.map((r) => r.id);
  }

  /** Does the owner of the farm currently share it with its organisation for this membership role (latest consent record)? */
  async isOrgShared(farm: Farm, role = 'admin'): Promise<boolean> {
    if (!farm.organisation_id) return false;
    const rows: unknown[] = await RequestMemo.get(`shared:${farm.id}:${farm.organisation_id}:${consentScopeOf(role)}`, () =>
      this.db.query(`SELECT 1 FROM farms f WHERE f.id = $1 AND ${sharedWith('f', '$2')}`, [farm.id, consentScopeOf(role)]),
    );
    return rows.length > 0;
  }

  /** Latest consent record of `ownerId` for (scope, organisation): granted and not revoked (03 §8, ConsentService.active). */
  async hasConsent(ownerId: string, organisationId: string, scope = 'partage_organisation'): Promise<boolean> {
    const rows: unknown[] = await this.db.query(
      `SELECT 1 FROM (SELECT $1::uuid AS owner_id, $2::uuid AS organisation_id) f WHERE ${sharedWith('f', '$3')}`,
      [ownerId, organisationId, scope],
    );
    return rows.length > 0;
  }

  /**
   * Role x action matrix of the dossier (01 §3.2), the owner's consent included (EF-CON-02, RG-VTR-01).
   * - owner: everything. A farm is deleted by its owner only (`delete_farm`).
   * - org roles (admin, proprietaire, agent in scope, veterinaire): see ROLE_ACTIONS, and only while the owner shares the farm
   *   with the organisation (partage_organisation; partage_veterinaire for the vétérinaire). A withdrawal takes effect at once.
   * - `support` (platform): read only, and only the farms their owner shares with an organisation (PROVISIONAL, Q-SEC-02 R2-f).
   */
  async canAccessFarm(user: AuthUser, farm: Farm, action: FarmAction): Promise<boolean> {
    if (farm.owner_id === user.id) return true;
    if (action === 'delete_farm' || !farm.organisation_id) return false;
    if (hasPlatformRole(user, 'support') && (action === 'read' || action === 'read_finance') && (await this.isOrgShared(farm))) return true;
    const m = await this.db.getRepository(Membership).findOne({
      where: { user_id: user.id, organisation_id: farm.organisation_id, status: 'actif' },
    });
    if (!m || !(ROLE_ACTIONS[m.role] ?? []).includes(action)) return false;
    if (m.role === 'agent' && !(m.farmer_scope ?? []).includes(farm.id)) return false;
    return this.isOrgShared(farm, m.role);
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

  /**
   * A line deleted by someone is not brought back by a role without the right to delete (D2): the agent and the vétérinaire
   * neither restore a subject deleted by the owner (REST or /sync/push), nor undo its deletion with a stale copy.
   */
  async assertMayRestore(user: AuthUser, farm: Farm, existing: { deleted_at?: Date | string | null } | null | undefined): Promise<void> {
    if (!existing?.deleted_at) return;
    if (!(await this.canAccessFarm(user, farm, 'delete'))) {
      throw Errors.conflict('Cette ligne a été supprimée : elle ne peut être rétablie que par le propriétaire ou l’administrateur', { rule: 'DELETED' });
    }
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

  /** Org manager check (admin, proprietaire). `support` passes for reads only; writes are the default. */
  async assertOrgManager(user: AuthUser, organisationId: string, action: OrgAction = 'write'): Promise<Membership | null> {
    if (action === 'read' && hasPlatformRole(user, 'support')) return null;
    const m = await this.membership(user, organisationId);
    if (!m || !ORG_MANAGER_ROLES.includes(m.role)) throw Errors.forbidden("Rôle d'administration de l'organisation requis");
    return m;
  }

  /**
   * Surveillance (campagnes, tableau de bord) : « L » for the agent (inside their scope), CLMS for the org admin (01 §3.2).
   * `scope` is null for the managers and `support` (every shared farm), the farmer_scope for an agent.
   */
  async assertOrgSurveillance(user: AuthUser, organisationId: string): Promise<{ scope: string[] | null }> {
    if (hasPlatformRole(user, 'support')) return { scope: null };
    const m = await this.membership(user, organisationId);
    if (m && ORG_MANAGER_ROLES.includes(m.role)) return { scope: null };
    if (m && m.role === 'agent') return { scope: (m.farmer_scope ?? []).filter((id) => /^[0-9a-f-]{36}$/i.test(id)) };
    throw Errors.forbidden("Rôle d'administration de l'organisation requis");
  }

  /** Org admin only: the organisation's packs are reserved to the « Admin org. » (01 §3.2, 12 §7). */
  async assertOrgAdmin(user: AuthUser, organisationId: string): Promise<void> {
    const m = await this.membership(user, organisationId);
    if (!m || m.role !== 'admin') throw Errors.forbidden("Réservé à l'administrateur de l'organisation");
  }
}
