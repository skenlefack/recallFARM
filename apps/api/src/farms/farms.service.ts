import { Injectable } from '@nestjs/common';
import { dbOf } from '../common/tx-context';
import { DataSource, In } from 'typeorm';
import { EntitlementsService } from '../billing/entitlements.service';
import { AuditService } from '../audit/audit.service';
import { AccessService, orgSharedFarm } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { Errors } from '../common/errors';
import { Farm, FarmSettings } from '../database/entities';
import { resolvePacks } from '../params/engine/resolution';
import { protocolIssues } from '../params/engine/reminders';
import { PackDoc } from '../params/engine/types';
import { FarmSettingRejection, farmSettingsRejections } from '../params/farm-settings-check';
import { FARM_REJECTIONS_MAX } from './farms.views';
import { FORBIDDEN_KEYS, forbiddenKeyPaths } from '../common/forbidden-keys';
import { ParamsService } from '../params/params.service';
import { WriteOpts } from '../health/health-events.service';

export interface FarmInput {
  id: string;
  name: string;
  speculations: string[];
  country: string;
  region?: string | null;
  locality?: string | null;
  currency?: string | null;
  gps_lat?: number | null;
  gps_lng?: number | null;
  area_ha?: number | null;
  manager_name?: string | null;
  organisation_id?: string | null;
}

@Injectable()
export class FarmsService {
  private get db() {
    return dbOf(this.ds);
  }

  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessService,
    private readonly entitlements: EntitlementsService,
    private readonly params: ParamsService,
    private readonly audit: AuditService,
  ) {}

  serialize(f: Farm) {
    return {
      id: f.id,
      name: f.name,
      speculations: f.speculations,
      country: f.country,
      region: f.region,
      locality: f.locality,
      currency: f.currency,
      gps_lat: f.gps_lat,
      gps_lng: f.gps_lng,
      area_ha: f.area_ha,
      manager_name: f.manager_name,
      organisation_id: f.organisation_id,
      owner_id: f.owner_id,
      created_at: f.created_at,
      updated_at: f.updated_at,
      deleted_at: f.deleted_at,
      sync_version: Number(f.sync_version),
      client_rev: f.client_rev,
    };
  }

  async list(user: AuthUser, q: { organisation_id?: string; q?: string }, offset: number, take: number): Promise<Farm[]> {
    let ids: string[];
    if (q.organisation_id) {
      await this.access.assertOrgManager(user, q.organisation_id, 'read');
      const rows: Array<{ id: string }> = await this.db.query(`SELECT f.id FROM farms f WHERE f.organisation_id = $1 AND f.deleted_at IS NULL AND ${orgSharedFarm('f')}`, [q.organisation_id]);
      ids = rows.map((r) => r.id);
    } else {
      ids = await this.access.farmIds(user);
    }
    if (!ids.length) return [];
    const qb = this.db.getRepository(Farm).createQueryBuilder('f').where({ id: In(ids) });
    if (q.q) qb.andWhere('(f.name ILIKE :q OR f.locality ILIKE :q)', { q: `%${q.q}%` });
    return qb.orderBy('f.created_at', 'ASC').skip(offset).take(take).getMany();
  }

  private validate(input: FarmInput): void {
    const fields: Record<string, string> = {};
    if (!input.speculations?.length) fields.speculations = 'au moins une spéculation';
    if (input.gps_lat !== undefined && input.gps_lat !== null && (input.gps_lat < -90 || input.gps_lat > 90)) fields.gps_lat = 'latitude invalide';
    if (input.gps_lng !== undefined && input.gps_lng !== null && (input.gps_lng < -180 || input.gps_lng > 180)) fields.gps_lng = 'longitude invalide';
    if (Object.keys(fields).length) throw Errors.validation(fields);
  }

  async upsert(user: AuthUser, input: FarmInput, opts: WriteOpts = {}): Promise<Farm> {
    this.validate(input);
    const repo = this.db.getRepository(Farm);
    const existing = await repo.findOne({ where: { id: input.id }, withDeleted: true });
    if (existing) {
      // A farm deleted by its owner is not restored by anyone else (revue securite v5 m2).
      if (existing.deleted_at && existing.owner_id !== user.id) throw Errors.notFound('Exploitation');
      if (!(await this.access.canAccessFarm(user, existing, 'write'))) throw Errors.forbidden();
      // Only the owner attaches the farm to an organisation, moves it or detaches it (PROVISIONAL, Q-SEC-02, revue securite v5 M1).
      const target = input.organisation_id === undefined ? existing.organisation_id : input.organisation_id;
      if ((target ?? null) !== (existing.organisation_id ?? null) && existing.owner_id !== user.id) {
        throw Errors.forbidden("Seul le propriétaire peut rattacher l'exploitation à une organisation ou l'en détacher");
      }
    } else {
      const ent = await this.entitlements.forUser(user.id, false);
      const owned: Array<{ n: number }> = await this.db.query(`SELECT count(*)::int AS n FROM farms WHERE owner_id = $1 AND deleted_at IS NULL`, [user.id]);
      const max = ent.quotas.farms ?? 1;
      if (owned[0].n >= max) throw Errors.quota(`Votre formule ${ent.plan} permet ${max} exploitation(s)`, { quota: 'farms', max, required_plan: 'pro' });
    }
    // Only the values added to the stored row are checked, through the packs (ENGINES.md §4.1, revue v11 M2), after the
    // access control (a foreign farm never reveals its stored values through a 422).
    const farmCountry = input.country ?? existing?.country; // a PATCH may carry `country: undefined`
    const unknown = await this.params.unknownSpeculations(input.speculations, farmCountry, existing?.speculations);
    if (unknown.length) throw Errors.validation({ speculations: await this.params.speculationError(unknown, farmCountry) });
    if (input.organisation_id && input.organisation_id !== existing?.organisation_id) {
      // The requester is the owner here (a new farm, or the owner of the existing one: see above).
      const m = await this.access.membership(user, input.organisation_id);
      if (!m) throw Errors.forbidden("Vous n'êtes pas membre de cette organisation");
      // Attaching a farm needs the owner's consent for this organisation (EF-CON-02, RG-CON-01): the consent first, then the attachment.
      if (!(await this.access.hasConsent(user.id, input.organisation_id))) {
        throw Errors.business('RG-CON-01', "Le consentement de partage avec cette organisation est requis avant le rattachement", { scope: 'partage_organisation', organisation_id: input.organisation_id });
      }
    }
    let currency = input.currency ?? existing?.currency;
    if (!currency) {
      const pays = (await this.params.publishedPacks()).find((p) => p.doc.pack === `pays.${input.country}`);
      // The currency comes from the country pack; without one, refuse rather than invent it.
      if (typeof pays?.doc.currency !== 'string') throw Errors.validation({ country: `aucune devise connue pour le pays ${input.country}` });
      currency = pays.doc.currency;
    }
    const previousOrganisation = existing?.organisation_id ?? null; // `row` is `existing` and is about to change
    const row = existing ?? repo.create({ id: input.id, owner_id: user.id, created_by: user.id });
    Object.assign(row, {
      name: input.name,
      speculations: input.speculations,
      country: input.country,
      region: input.region ?? null,
      locality: input.locality ?? null,
      currency,
      gps_lat: input.gps_lat ?? null,
      gps_lng: input.gps_lng ?? null,
      area_ha: input.area_ha ?? null,
      manager_name: input.manager_name ?? null,
      organisation_id: input.organisation_id === undefined ? (existing?.organisation_id ?? null) : input.organisation_id,
      updated_by: user.id,
      deleted_at: null,
      last_device_id: opts.deviceId ?? null,
      client_rev: Math.max(existing?.client_rev ?? 0, opts.clientRev ?? 0),
    });
    await this.audit.atomic(async () => {
      await this.db.getRepository(Farm).save(row);
      // Attaching, moving or detaching a farm is a sharing decision (loi 2024/017): traced with before and after (ids only).
      const from = previousOrganisation;
      const to = row.organisation_id ?? null;
      if (from !== to) await this.audit.recordOnFarm(user, row, { entity: 'farms', entity_id: row.id, action: 'update', diff: { organisation_id: { from, to } } });
      else await this.audit.recordWrite(user, row, 'farms', row.id, !!existing);
    });
    return (await repo.findOne({ where: { id: row.id } }))!;
  }

  get(user: AuthUser, id: string): Promise<Farm> {
    return this.access.farm(user, id, 'read');
  }

  async patch(user: AuthUser, id: string, patch: Partial<FarmInput>): Promise<Farm> {
    const farm = await this.access.farm(user, id, 'write');
    return this.upsert(user, { ...(this.serialize(farm) as unknown as FarmInput), ...patch, id });
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    // Owner only: an agent or an org manager cannot delete the farm (PROVISIONAL, Q-SEC-02).
    const farm = await this.access.farm(user, id, 'delete_farm');
    await this.audit.atomic(async () => {
      await this.db.getRepository(Farm).softDelete({ id });
      await this.audit.recordOnFarm(user, farm, { entity: 'farms', entity_id: id, action: 'delete' });
    });
  }

  /**
   * Rejections of [overrides] against the stack of [farm] (ADR-015): the keys that reach the prototype chain first
   * (`verrouillee` on the path, whatever the policy), else the shared check of the route; no resolution if empty.
   */
  private async rejections(farm: Farm, overrides: Record<string, Record<string, unknown>> | null | undefined): Promise<FarmSettingRejection[]> {
    if (!overrides || !Object.keys(overrides).length) return [];
    const forbidden: FarmSettingRejection[] = [];
    for (const [key, value] of Object.entries(overrides)) {
      const [kind, code = ''] = key.split(':');
      const paths = forbiddenKeyPaths(value);
      if (FORBIDDEN_KEYS.includes(key)) forbidden.push({ kind, code, property: null, by_pack: 'ferme', reason: 'objet_inconnu' });
      for (const property of paths) forbidden.push({ kind, code, property, by_pack: 'ferme', reason: 'verrouillee' });
    }
    if (forbidden.length) return forbidden.slice(0, FARM_REJECTIONS_MAX);
    const stack = (await this.params.stackFor(farm)).map((p) => p.doc);
    const rejected = farmSettingsRejections(overrides, stack);
    if (rejected.length) return rejected;
    return this.inertProtocolElements(stack, overrides);
  }

  /**
   * A protocol element the farm adds or changes that the reminder engine would ignore (rule 8, `protocolIssues`: `{code, route}` without
   * `offset_days` and `disease`) would be accepted and do nothing, and warn at every recomputation (contre-revue n5). Refused here:
   * only the issues the farm setting adds to the served protocol count. Reason `bornee` (value outside what the engine accepts), the
   * closest of the contract; a dedicated reason is asked of the architect (requests.md).
   */
  private inertProtocolElements(stack: PackDoc[], overrides: Record<string, Record<string, unknown>>): FarmSettingRejection[] {
    const keys = Object.keys(overrides).filter((k) => k.startsWith('vaccination_protocol:'));
    if (!keys.length) return [];
    const served = resolvePacks(stack).objects;
    const merged = resolvePacks(stack, overrides).objects;
    const sig = (i: { step: string | null; field: string }) => `${i.step ?? ''}|${i.field}`;
    const out: FarmSettingRejection[] = [];
    for (const key of keys) {
      const known = new Set(protocolIssues(served[key]).map(sig));
      const [kind, code = ''] = key.split(':');
      for (const issue of protocolIssues(merged[key])) {
        if (known.has(sig(issue))) continue;
        const property = issue.field.startsWith('recurring') ? issue.field : issue.step ? `steps.${issue.step}.${issue.field}` : `steps.${issue.field}`;
        out.push({ kind, code, property, by_pack: 'ferme', reason: 'bornee' });
      }
    }
    return out.slice(0, FARM_REJECTIONS_MAX);
  }

  /**
   * The key received for each rejection (journal `object_ref`, m3): the whole key, `message_template:<code>:<channel>:<lang>` included.
   * A rejection only carries kind and code; when several keys share them, each candidate is checked alone against the same stack.
   */
  private async objectRefs(farm: Farm, overrides: Record<string, Record<string, unknown>>, rejected: FarmSettingRejection[]): Promise<string[]> {
    const keys = Object.keys(overrides);
    const stack = (await this.params.stackFor(farm)).map((p) => p.doc);
    const same = (a: FarmSettingRejection, b: FarmSettingRejection) => a.property === b.property && a.reason === b.reason;
    const partsOf = (k: string) => {
      const [kind, code = ''] = k.split(':');
      return { kind, code };
    };
    const alone = new Map<string, FarmSettingRejection[]>();
    const out: string[] = [];
    for (const r of rejected.slice(0, FARM_REJECTIONS_MAX)) {
      if (r.kind === null) {
        out.push('overrides');
        continue;
      }
      const cands = keys.filter((k) => partsOf(k).kind === r.kind && partsOf(k).code === r.code);
      let key = cands[0];
      if (cands.length > 1) {
        key = cands.find((k) => {
          if (!alone.has(k)) alone.set(k, forbiddenKeyPaths(overrides[k]).length ? [] : farmSettingsRejections({ [k]: overrides[k] }, stack));
          return alone.get(k)!.some((x) => same(x, r));
        }) ?? cands[0];
      }
      out.push(key ?? (r.code ? `${r.kind}:${r.code}` : r.kind));
    }
    return out;
  }

  /** The view of GET and PUT: never the raw entity; the on-call phone only for those who may change it (minimisation, revue securite m-f). */
  private async view(user: AuthUser, farm: Farm, s: FarmSettings | null) {
    const overrides = s?.overrides ?? {};
    const oncall = (await this.access.canAccessFarm(user, farm, 'oncall')) ? (s?.oncall_default ?? {}) : {};
    return {
      farm_id: farm.id,
      overrides,
      targets: s?.targets ?? {},
      dashboard_kpis: s?.dashboard_kpis ?? [],
      oncall_default: oncall,
      ...(s?.updated_at ? { updated_at: s.updated_at } : {}),
      rejected: await this.rejections(farm, overrides),
    };
  }

  async settings(user: AuthUser, farmId: string) {
    const farm = await this.access.farm(user, farmId, 'read');
    return this.view(user, farm, await this.db.getRepository(FarmSettings).findOne({ where: { farm_id: farmId } }));
  }

  /** PUT /farms/:id/settings — out-of-bounds overrides are refused (RG-PAR-01). */
  async putSettings(user: AuthUser, farmId: string, body: { overrides?: Record<string, Record<string, unknown>>; targets?: Record<string, unknown>; dashboard_kpis?: string[]; oncall_default?: Record<string, unknown> }) {
    // Thresholds and objectives: owner, org admin, agent in scope (CLM). The on-call phone: owner and org admin only (01 §3.2, Q-SEC-02).
    const farm = await this.access.farm(user, farmId, 'thresholds');
    if (body.oncall_default !== undefined) await this.access.farm(user, farmId, 'oncall');
    if (body.overrides) {
      const rejected = await this.rejections(farm, body.overrides);
      if (rejected.length) {
        const refs = await this.objectRefs(farm, body.overrides, rejected);
        await this.db.query(
          `INSERT INTO param_override_events (farm_id, object_ref, property, attempted_value, policy, by_pack)
           SELECT $1, x->>'object_ref', x->>'property', NULL, x->>'reason', 'ferme' FROM jsonb_array_elements($2::jsonb) x`,
          [farmId, JSON.stringify(rejected.slice(0, FARM_REJECTIONS_MAX).map((r, i) => ({ object_ref: refs[i], property: r.property ?? '', reason: r.reason })))],
        );
        throw Errors.business('RG-PAR-01', 'Surcharge hors des bornes autorisées', { rejected });
      }
    }
    const repo = this.db.getRepository(FarmSettings);
    const cur = (await repo.findOne({ where: { farm_id: farmId } })) ?? repo.create({ farm_id: farmId });
    if (body.overrides) cur.overrides = body.overrides;
    if (body.targets) cur.targets = body.targets;
    if (body.dashboard_kpis) cur.dashboard_kpis = body.dashboard_kpis;
    if (body.oncall_default) cur.oncall_default = body.oncall_default;
    const saved = await repo.save(cur);
    return this.view(user, farm, saved);
  }
}
