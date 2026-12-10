import { isDeepStrictEqual } from 'util';
import { Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { AccessService } from '../common/access.service';
import { AuthUser, hasPlatformRole } from '../common/auth';
import { todayIn } from '../common/dates';
import { Errors } from '../common/errors';
import { KeysService } from '../common/keys.service';
import { config } from '../config';
import { ParamPack, ParamPackVersion, ParamPublication, ParamReview, ParamTestRun } from '../database/entities';
import { RemindersService } from '../health/reminders.service';
import { evaluate } from '../params/expr';
import { loadVectors } from '../params/engine/packs-loader';
import { computeProtocolReminders, DiseaseInfo, notificationPlan, Protocol, ReminderPlan } from '../params/engine/reminders';
import { getObject, getPath, objectsOfKind, resolvePacks, selectPacks } from '../params/engine/resolution';
import { PackDoc } from '../params/engine/types';
import { compareSemver, isPackVersion } from '../params/engine/semver';
import { loadPacksFromDir } from '../params/engine/packs-loader';
import { latestByCode, speculationIndex } from '../params/engine/entities';
import { MetricsService } from '../metrics/metrics.service';
import { protocolsToRecomputeFrom } from '../params/engine/recompute-scope';
import { ParamsService, RecomputeOutcome } from '../params/params.service';
import { draftCountries, draftStack } from './draft-stack';
import { boundedPatch, contentHash, hasHealthContent, holdsRoleExplicitly, touchesHealthContent } from './studio-guards';
import { countryPhoneIssues, countryTimezoneIssues, diffPacks, rollbackPhoneError, rollbackTimezoneError, resolvableDoc, validatePack, ValidationIssue } from './pack-validation';

const HIGH_LEVELS = ['global', 'filiere', 'pays'];
/** A rollback publishes a version already published once: its protocols were validated then. */
const retiredRollback = (v: ParamPackVersion): boolean => v.status === 'retire';
/**
 * Platform studio roles. `referent_sanitaire` opens the studio beyond a Structure only with an active attestation of
 * PLATFORM scope (revue securite E-3, Q-PARC-SEC-04): see platformStudio(). An expert of a Structure is recognised by
 * his membership of that Structure and an attestation of organisation scope, never by a platform role.
 */
const AUTHOR_ROLES = ['param_author', 'param_publisher', 'referent_sanitaire'];
const REVIEWER_ROLES = ['param_reviewer', 'referent_sanitaire', 'param_publisher'];
/** Same UUID, whatever the case (scope_ref is text, organisation ids are uuid). */
const sameId = (a: string | null | undefined, b: string | null | undefined): boolean => !!a && !!b && a.toLowerCase() === b.toLowerCase();
/** Expert attestation read at review time (expert_attestations, SEC-PARC-07). */
type Attestation = { id: string; quality: string; scope: string; organisation_id: string | null; expires_on: string };

function diseasesAct(resolved: ReturnType<typeof resolvePacks>, code: string): boolean {
  return !!(resolved.objects[`disease:${code}`] as { act?: boolean } | undefined)?.act;
}

function addDaysStr(d: string, n: number): string {
  return new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400_000).toISOString().slice(0, 10);
}

function bumpPatch(v: string): string {
  const [a, b, c] = v.split('.').map(Number);
  return `${a}.${b}.${(c || 0) + 1}`;
}

/**
 * Cases of vectors/expressions.json the shared evaluator fails (studio test `cross_engine`). A case may carry its own
 * `context` (vectors version 2, Q-EXPR-01): its keys replace those of the common context, as engines.spec.ts reads them.
 */
export function expressionVectorFailures(ev: { context: Record<string, unknown>; cases: Array<{ expr: string; context?: Record<string, unknown>; value?: unknown; error?: string }> }) {
  return ev.cases.filter((c) => {
    const r = evaluate(c.expr, { ...ev.context, ...(c.context ?? {}) });
    return c.error ? r.ok || (r as { error: string }).error !== c.error : !r.ok || JSON.stringify(r.value) !== JSON.stringify(c.value);
  });
}

/** Parameter studio: drafts, validation, tests, four-eyes review (RG-PAR-04), publication, rollback (RG-PAR-06). */
@Injectable()
export class StudioService {
  private readonly logger = new Logger('StudioService');

  constructor(
    private readonly ds: DataSource,
    private readonly params: ParamsService,
    private readonly keys: KeysService,
    private readonly access: AccessService,
    private readonly reminders: RemindersService,
    private readonly metrics: MetricsService,
    private readonly audit: AuditService,
  ) {
    // Reminder recomputation scheduled by a source pack published at startup (ADR-007, revue v8 M-2).
    this.params.onRecompute((protocols) => this.recomputeAffectedReminders(protocols));
  }

  private async pack(code: string): Promise<ParamPack> {
    const p = await this.ds.getRepository(ParamPack).findOne({ where: { code } });
    if (!p) throw Errors.notFound('Pack');
    return p;
  }

  private async version(id: string): Promise<{ v: ParamPackVersion; pack: ParamPack }> {
    const v = await this.ds.getRepository(ParamPackVersion).findOne({ where: { id } });
    if (!v) throw Errors.notFound('Version');
    const pack = (await this.ds.getRepository(ParamPack).findOne({ where: { id: v.pack_id } }))!;
    return { v, pack };
  }

  /**
   * Active expert attestations of [user] today (C-01, SEC-PARC-07, 08): status `active`, not expired, verified by another
   * person. Never deduced from a platform role.
   */
  private async attestations(user: AuthUser): Promise<Attestation[]> {
    return this.ds.query(
      `SELECT id, quality, scope, organisation_id::text AS organisation_id, expires_on::text AS expires_on FROM expert_attestations
        WHERE user_id = $1 AND status = 'active' AND verified_by <> user_id AND expires_on >= $2::date
        ORDER BY (scope = 'plateforme') DESC, expires_on DESC`,
      [user.id, todayIn()],
    );
  }

  /**
   * Platform studio access with one of [roles] (revue securite E-3, Q-PARC-SEC-04): a platform role, `platform_admin`
   * included for the param_* roles; `referent_sanitaire` counts only with an active attestation of PLATFORM scope (an
   * expert of a Structure never reaches the base packs or another Structure through this role).
   */
  private async platformStudio(user: AuthUser, roles: string[]): Promise<boolean> {
    const plain = roles.filter((r) => r !== 'referent_sanitaire');
    if (plain.length && hasPlatformRole(user, ...plain)) return true;
    if (!roles.includes('referent_sanitaire') || !holdsRoleExplicitly(user, 'referent_sanitaire')) return false;
    return (await this.attestations(user)).some((a) => a.scope === 'plateforme');
  }

  /** Expert of the Structure [orgId] (Q-PARC-SEC-04): active member of it AND active attestation of organisation scope for it. */
  private async structureExpert(user: AuthUser, orgId: string): Promise<Attestation | null> {
    const att = (await this.attestations(user)).find((a) => a.scope === 'organisation' && sameId(a.organisation_id, orgId)) ?? null;
    if (!att || !(await this.access.membership(user, orgId))) return null;
    return att;
  }

  /**
   * Attestation that makes [user] a referent for [pack] at this instant (RG-PAR-05, C-01): the role `referent_sanitaire`
   * held explicitly with a platform attestation, or (org pack) the expert of that Structure. Null otherwise.
   */
  private async referentAttestation(user: AuthUser, pack: ParamPack): Promise<Attestation | null> {
    if (holdsRoleExplicitly(user, 'referent_sanitaire')) {
      const platform = (await this.attestations(user)).find((a) => a.scope === 'plateforme');
      if (platform) return platform;
    }
    return pack.level === 'org' && pack.scope_ref ? this.structureExpert(user, pack.scope_ref) : null;
  }

  /**
   * Isolation between Structures (Q-PARC-SEC-12, SEC-PARC-02): the pack of an organisation exists only for the platform
   * studio roles and the active members of that organisation. Anyone else gets the 404 of a missing [what] (same answer
   * as an unknown id: no enumeration), before any other check and without writing anything. Base packs are not concerned.
   */
  private async assertVisible(user: AuthUser, pack: ParamPack, what: 'Pack' | 'Version'): Promise<void> {
    if (pack.level !== 'org' || !pack.scope_ref) return;
    if (await this.platformStudio(user, [...AUTHOR_ROLES, ...REVIEWER_ROLES])) return;
    if (!(await this.access.membership(user, pack.scope_ref))) throw Errors.notFound(what);
  }

  /**
   * Org admins may edit their organisation's pack (S09); platform roles edit everything else. Checked on EVERY write,
   * the author's included (C-03, SEC-PARC-05): an author who lost the role or the membership edits nothing any more.
   */
  private async assertCanAuthor(user: AuthUser, pack: ParamPack, what: 'Pack' | 'Version'): Promise<void> {
    await this.assertVisible(user, pack, what);
    if (await this.platformStudio(user, AUTHOR_ROLES)) return;
    if (pack.level === 'org' && pack.scope_ref) {
      await this.access.assertOrgAdmin(user, pack.scope_ref);
      return;
    }
    throw Errors.forbidden('Rôle param_author requis');
  }

  /**
   * Reading and running the studio on [pack] (revue securite v5 M5): a platform studio role (author, reviewer, publisher),
   * the admin or the expert of the organisation: its own organisation's packs, and for the admin the packs of the base (as
   * GET /studio/packs lists them), never the pack of another organisation.
   */
  private async assertCanRead(user: AuthUser, pack: ParamPack, what: 'Pack' | 'Version'): Promise<void> {
    await this.assertVisible(user, pack, what);
    if (await this.platformStudio(user, [...AUTHOR_ROLES, ...REVIEWER_ROLES])) return;
    if (pack.level === 'org' && pack.scope_ref) {
      if (await this.structureExpert(user, pack.scope_ref)) return;
      await this.access.assertOrgAdmin(user, pack.scope_ref);
      return;
    }
    const orgs: Array<{ n: number }> = await this.ds.query(`SELECT count(*)::int AS n FROM memberships WHERE user_id = $1 AND status = 'actif' AND role = 'admin'`, [user.id]);
    if (!orgs[0]?.n) throw Errors.forbidden('Accès au studio réservé');
  }

  /** Everyone who wrote the content of [v] (author and every edit, revue securite v5 M4): none of them reviews or publishes it. */
  private async editors(v: ParamPackVersion): Promise<Set<string>> {
    const rows: Array<{ actor_id: string }> = await this.ds.query(
      `SELECT DISTINCT actor_id FROM param_publications WHERE version_id = $1 AND action = 'edit' AND actor_id IS NOT NULL`,
      [v.id],
    );
    return new Set([...(v.author_id ? [v.author_id] : []), ...rows.map((r) => r.actor_id)]);
  }

  /** Roles held by [user] on [pack] at this instant, for audit_log (SEC-PARC-16): platform roles + role in the Structure. */
  private async roleAt(user: AuthUser, pack: ParamPack): Promise<string> {
    const roles = [...user.platform_roles];
    if (pack.level === 'org' && pack.scope_ref) {
      const m = await this.access.membership(user, pack.scope_ref);
      if (m) roles.push(`${m.role}_structure`);
    }
    return roles.join(',') || 'utilisateur';
  }

  /**
   * One line of audit_log per studio action (C-04, SEC-PARC-16), in the transaction [m] of the action: actor, roles at
   * this instant, Structure (scope_ref), pack, version, action and its hashes (and the bounded diff of an edit).
   */
  private async trail(m: EntityManager, user: AuthUser, pack: ParamPack, v: ParamPackVersion, action: 'create' | 'update', detail: Record<string, unknown>): Promise<void> {
    await this.audit.record(
      {
        entity: 'param_pack_version',
        entity_id: v.id,
        action,
        actor: user,
        actor_role: await this.roleAt(user, pack),
        diff: { pack: pack.code, level: pack.level, scope_ref: pack.scope_ref ?? null, version: v.version, ...detail },
      },
      m,
    );
  }

  /** Content as stored and signed: identity set by the server, `scope_ref` (Structure) included (C-05, SEC-PARC-18). */
  private identity(content: Record<string, unknown>, pack: ParamPack, version: string): Record<string, unknown> {
    return { ...content, pack: pack.code, version, level: pack.level, scope_ref: pack.scope_ref ?? null };
  }

  /** Org packs: review required when the pack or its organisation (settings.review_required) asks for it. */
  private async reviewRequired(pack: ParamPack): Promise<boolean> {
    if (pack.review_required) return true;
    if (pack.level !== 'org' || !pack.scope_ref) return false;
    const rows: Array<{ rr: boolean | null }> = await this.ds.query(`SELECT (settings->>'review_required')::boolean AS rr FROM organisations WHERE id::text = $1`, [pack.scope_ref]);
    return !!rows[0]?.rr;
  }

  async listPacks(user: AuthUser) {
    const rows: Array<Record<string, unknown>> = await this.ds.query(
      `SELECT p.code, p.level, p.scope_ref, p.title, p.review_required,
              (SELECT v.version FROM param_pack_versions v WHERE v.pack_id = p.id AND v.status = 'publie' AND v.rollout IS NULL AND v.version ~ '^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$' ORDER BY string_to_array(v.version, '.')::int[] DESC LIMIT 1) AS published_version,
              (SELECT json_agg(json_build_object('id', v.id, 'version', v.version, 'status', v.status) ORDER BY v.created_at DESC)
                 FROM param_pack_versions v WHERE v.pack_id = p.id AND v.status IN ('brouillon','en_revue','teste')) AS open_versions,
              (SELECT json_build_object('id', v.id, 'version', v.version, 'status', v.status)
                 FROM param_pack_versions v WHERE v.pack_id = p.id AND v.status IN ('brouillon','en_revue','teste') ORDER BY v.created_at DESC LIMIT 1) AS draft,
              (SELECT v.requires FROM param_pack_versions v WHERE v.pack_id = p.id ORDER BY v.created_at DESC LIMIT 1) AS requires,
              (SELECT max(v.updated_at) FROM param_pack_versions v WHERE v.pack_id = p.id) AS updated_at,
              (SELECT count(*)::int FROM farms f WHERE f.deleted_at IS NULL AND (
                  p.level = 'global'
                  OR (p.level = 'pays' AND f.country = p.scope_ref)
                  OR (p.level = 'org' AND f.organisation_id::text = p.scope_ref)
                  OR (p.level = 'filiere' AND EXISTS (SELECT 1 FROM unnest(f.speculations) s
                       WHERE translate(btrim(s, E' \\t\\n\\r'), 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')
                             = ANY(ARRAY(SELECT jsonb_array_elements_text($1::jsonb -> p.code))))))) AS adoption_farms,
              (SELECT count(*)::int FROM jsonb_array_elements((SELECT v.content->'objects' FROM param_pack_versions v WHERE v.pack_id = p.id AND v.status = 'publie' AND v.rollout IS NULL AND v.version ~ '^(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)\\.(0|[1-9][0-9]*)$' ORDER BY string_to_array(v.version, '.')::int[] DESC LIMIT 1))) AS objects
         FROM param_packs p ORDER BY CASE p.level WHEN 'global' THEN 0 WHEN 'filiere' THEN 1 WHEN 'pays' THEN 2 ELSE 3 END, p.code`,
      [JSON.stringify(await this.effectiveAliases())],
    );
    if (await this.platformStudio(user, [...AUTHOR_ROLES, ...REVIEWER_ROLES])) return rows;
    // Admin of a Structure, or expert of a Structure (membership + attestation of that Structure, Q-PARC-SEC-04).
    const memberships: Array<{ organisation_id: string; role: string }> = await this.ds.query(`SELECT organisation_id::text AS organisation_id, role FROM memberships WHERE user_id = $1 AND status = 'actif'`, [user.id]);
    const attested = (await this.attestations(user)).filter((x) => x.scope === 'organisation');
    const admins = memberships.filter((m) => m.role === 'admin').map((m) => m.organisation_id);
    const experts = memberships.filter((m) => attested.some((x) => sameId(x.organisation_id, m.organisation_id))).map((m) => m.organisation_id);
    if (!admins.length && !experts.length) throw Errors.forbidden('Accès au studio réservé');
    // F-5: same rule as reading (assertCanRead): the base packs are listed to an admin of a Structure only, never to an
    // expert of a Structure who cannot read them; org packs of his Structures to both.
    const orgs = [...admins, ...experts];
    return rows.filter((r) => (r.level === 'org' ? orgs.some((o) => sameId(o, r.scope_ref as string | null)) : admins.length > 0));
  }

  /** Effective aliases of each served filiere pack (ENGINES.md §4.1): adoption counted without any coded list. */
  private async effectiveAliases(): Promise<Record<string, string[]>> {
    const served = (await this.params.publishedPacks()).filter((p) => !p.rollout && p.level === 'filiere').map((p) => p.doc);
    return { ...speculationIndex(served).effective };
  }

  async versions(user: AuthUser, code: string) {
    const pack = await this.pack(code);
    await this.assertCanRead(user, pack, 'Pack');
    const list = await this.ds.getRepository(ParamPackVersion).find({ where: { pack_id: pack.id }, order: { created_at: 'DESC' } });
    return list.map((v) => this.serialize(v, pack));
  }

  serialize(v: ParamPackVersion, pack: ParamPack, withContent = false) {
    return {
      id: v.id,
      pack: pack.code,
      level: pack.level,
      version: v.version,
      status: v.status,
      content_hash: v.content_hash,
      signature: v.signature,
      changelog: v.changelog,
      author_id: v.author_id,
      published_by: v.published_by,
      published_at: v.published_at,
      retired_at: v.retired_at,
      rollout: v.rollout,
      created_at: v.created_at,
      updated_at: v.updated_at,
      ...(withContent ? { content: v.content } : {}),
    };
  }

  async get(user: AuthUser, id: string) {
    const { v, pack } = await this.version(id);
    await this.assertCanRead(user, pack, 'Version');
    const reviews: Array<Record<string, unknown>> = await this.ds.query(
      `SELECT r.*, u.full_name AS reviewer_name FROM param_reviews r LEFT JOIN users u ON u.id = r.reviewer_id WHERE r.version_id = $1 ORDER BY r.reviewed_at`,
      [id],
    );
    const tests = await this.ds.getRepository(ParamTestRun).find({ where: { version_id: id }, order: { ran_at: 'DESC' }, take: 10 });
    const names: Array<{ id: string; full_name: string | null }> = await this.ds.query(`SELECT id, full_name FROM users WHERE id = ANY($1)`, [
      [v.author_id, v.published_by].filter(Boolean),
    ]);
    const name = (uid: string | null) => names.find((n) => n.id === uid)?.full_name ?? null;
    return {
      ...this.serialize(v, pack, true),
      author_name: name(v.author_id),
      published_by_name: name(v.published_by),
      rollout_pct: v.status === 'publie' ? (v.rollout?.percent ?? 100) : (v.rollout?.percent ?? null),
      assigned_reviewer_name: /demandée à ([^.]+)/.exec(v.changelog ?? '')?.[1]?.trim() ?? null,
      reviews,
      tests,
      // Forcing requested at publication or rollback (motive, subjects per type), for the reviewer (revue v11 M1).
      force_request: await this.forceRequest(id),
    };
  }

  /**
   * New draft (ENGINES.md §4.5): content of the SERVED version (highest semver published outside rollout; else the
   * highest published or retired), never of a teste / en_revue / brouillon version. Its number is strictly above every
   * version of the base AND the repository source (PACKS_DIR, the one the APK bundles), else 422 `version`.
   */
  async createDraft(user: AuthUser, code: string, body: { version?: string; changelog?: string }) {
    const pack = await this.pack(code);
    await this.assertCanAuthor(user, pack, 'Pack');
    const repo = this.ds.getRepository(ParamPackVersion);
    const all = (await repo.find({ where: { pack_id: pack.id } })).filter((v) => isPackVersion(v.version));
    const highest = (list: ParamPackVersion[]) => list.reduce<ParamPackVersion | null>((b, v) => (!b || compareSemver(v.version, b.version) > 0 ? v : b), null);
    const base = highest(all.filter((v) => v.status === 'publie' && !v.rollout)) ?? highest(all.filter((v) => v.status === 'publie' || v.status === 'retire'));
    if (!base) throw Errors.notFound('Version de base');
    const source = this.sourceVersion(code);
    const top = [...all.map((v) => v.version), ...(source ? [source] : [])].reduce((b, v) => (compareSemver(v, b) > 0 ? v : b));
    const version = body.version ?? bumpPatch(top);
    if (all.some((v) => v.version === version)) throw Errors.conflict(`La version ${version} existe déjà`, { existing_version: version });
    if (compareSemver(version, top) <= 0) {
      throw Errors.validation({ version: `doit être supérieure à ${top} (versions de la base${source ? ` et source du dépôt ${source}` : ''})` });
    }
    const content = this.identity(base.content as Record<string, unknown>, pack, version);
    const v = await this.ds.transaction(async (m) => {
      const r = m.getRepository(ParamPackVersion);
      const row = await r.save(r.create({ pack_id: pack.id, version, status: 'brouillon', content, requires: base.requires, changelog: body.changelog ?? null, author_id: user.id }));
      await this.trail(m, user, pack, row, 'create', { studio_action: 'create', from_version: base.version, hash_before: null, hash_after: contentHash(content) });
      return row;
    });
    return this.serialize(v, pack, true);
  }

  /** Version of [code] in the repository sources (PACKS_DIR), or null (ENGINES.md §4.4 numbering). */
  private sourceVersion(code: string): string | null {
    try {
      const doc = loadPacksFromDir(config().packsDir).find((d) => d.pack === code);
      return doc && isPackVersion(doc.version) ? doc.version : null;
    } catch (e) {
      this.logger.warn(`sources des packs illisibles (${config().packsDir}) : ${(e as Error).message}`);
      return null;
    }
  }

  async patch(user: AuthUser, id: string, body: { content: Record<string, unknown>; changelog?: string }) {
    const { v, pack } = await this.version(id);
    // An authoring role of the pack (platform author roles, manager of the organisation of an org pack), checked for the
    // author too (C-03), and before the status: a version of another Structure answers 404 whatever its status.
    await this.assertCanAuthor(user, pack, 'Version');
    if (v.status !== 'brouillon') throw Errors.business('RG-PAR-03', 'Seul un brouillon est modifiable (contenu publié immuable)', { status: v.status });
    const before = v.content;
    v.content = this.identity(body.content, pack, v.version);
    v.requires = (body.content.requires as Record<string, string>) ?? v.requires;
    if (body.changelog !== undefined) v.changelog = body.changelog;
    const hashes = { hash_before: contentHash(before), hash_after: contentHash(v.content) };
    await this.ds.transaction(async (m) => {
      await m.getRepository(ParamPackVersion).save(v);
      // Every edit is journalled: its author becomes an editor of the version, excluded from its review and publication.
      // The journal keeps WHAT changed (C-04): both hashes here, and the bounded RFC 6902 diff in audit_log.
      await m.getRepository(ParamPublication).save({ version_id: v.id, action: 'edit', actor_id: user.id, reason: JSON.stringify(hashes) });
      await this.trail(m, user, pack, v, 'update', { studio_action: 'edit', ...hashes, ...boundedPatch(before, v.content) });
    });
    return this.serialize(v, pack, true);
  }

  /**
   * Resolution stacks of a draft, one per country it is checked against (draftCountries, documented
   * in ENGINES.md §1): each one inserts the candidate `doc` at its level in place of the same pack.
   * `published` lists every published non-org pack (outside rollouts), for the resolution vectors.
   */
  private async draftStacks(pack: ParamPack, doc: PackDoc): Promise<{ published: PackDoc[]; stacks: Array<{ country: string | null; stackWith: (d: PackDoc) => PackDoc[] }> }> {
    const published = (await this.params.publishedPacks()).filter((p) => !p.rollout).map((p) => p.doc);
    let orgCountry: string | null = null;
    if (pack.level === 'org' && pack.scope_ref) {
      const rows: Array<{ country: string | null }> = await this.ds.query(`SELECT country FROM organisations WHERE id::text = $1`, [pack.scope_ref]);
      orgCountry = rows[0]?.country ?? null;
    }
    const countries = draftCountries(doc, { scopeRef: pack.scope_ref, orgCountry, published, defaultCountry: config().defaultCountry });
    return {
      published: published.filter((p) => p.level !== 'org'),
      stacks: countries.map((country) => ({ country, stackWith: (d: PackDoc) => draftStack(published, d, country) })),
    };
  }

  async validate(user: AuthUser, id: string) {
    const { v, pack } = await this.version(id);
    await this.assertCanRead(user, pack, 'Version');
    const all = await this.params.publishedPacks();
    const published = all.map((p) => ({ pack: p.doc.pack, version: p.doc.version }));
    const doc = v.content as unknown as PackDoc;
    const { stacks } = await this.draftStacks(pack, doc);
    // Served version of the same pack (highest published outside rollouts), the origin of a draft (ENGINES.md §4.5, §7.6).
    const servedSame = latestByCode(all.filter((p) => !p.rollout).map((p) => p.doc)).find((d) => d.pack === doc.pack) ?? null;
    // Checked against every country stack of the draft; errors and warnings are merged (each reported once). One
    // validatePack per stack: it resolves the stack itself and never throws on a malformed draft (revue v8-workflows M1).
    const seen = new Set<string>();
    const errors: ValidationIssue[] = [];
    const stackWarnings: ValidationIssue[] = [];
    const once = (list: ValidationIssue[], into: ValidationIssue[], tag: string) => {
      for (const e of list) {
        const k = tag + JSON.stringify(e);
        if (seen.has(k)) continue;
        seen.add(k);
        into.push(e);
      }
    };
    for (const { stackWith } of stacks) {
      const r = validatePack(doc, { code: pack.code, level: pack.level }, stackWith, published, servedSame);
      once(r.errors, errors, 'e');
      once(r.warnings, stackWarnings, 'w');
    }
    // Phone block of a country pack against every other published country pack (ENGINES.md §3).
    const served = pack.level === 'pays' ? await this.params.countryPack(doc.country ?? pack.scope_ref) : null;
    const phone = countryPhoneIssues(doc, all.map((p) => p.doc), served);
    errors.push(...phone.errors);
    const zone = countryTimezoneIssues(doc, served);
    errors.push(...zone.errors);
    const warnings = [...phone.warnings, ...zone.warnings, ...stackWarnings];
    // Filiere metadata (ENGINES.md §4.5): same function as the import of the sources at startup (readable objects only).
    const filiere = await this.params.filiereCheck(resolvableDoc(doc), { isNew: !['publie', 'retire'].includes(v.status) });
    errors.push(...filiere.errors);
    warnings.push(...filiere.warnings);
    await this.ds.getRepository(ParamTestRun).save({ version_id: v.id, kind: 'schema', passed: errors.length === 0, report: { errors, warnings } });
    // `warnings` / `forcible` only when there are some: the answer of a pack without remark is unchanged ({ valid, errors }).
    return {
      valid: errors.length === 0,
      errors,
      ...(warnings.length ? { warnings } : {}),
      ...(filiere.forcible.length ? { forcible: filiere.forcible, forced_counts: filiere.forcedCounts } : {}),
    };
  }

  /** Runs the shared vectors with the draft in the stack + a protocol timeline simulation. */
  async test(user: AuthUser, id: string) {
    const { v, pack } = await this.version(id);
    await this.assertCanRead(user, pack, 'Version');
    // Vectors and simulations run on the readable objects; the schema run reports the others (revue v8-workflows M1).
    const doc = resolvableDoc(v.content as unknown as PackDoc);
    const { published, stacks } = await this.draftStacks(pack, doc);
    const runs: Array<{ kind: string; passed: boolean; report: Record<string, unknown> }> = [];
    const schema = await this.validate(user, id);
    runs.push({ kind: 'schema', passed: schema.valid, report: { errors: schema.errors } });

    const vdir = config().vectorsDir;
    // Expression vectors: the evaluator is shared, they guard engine parity (cross_engine).
    const ev = loadVectors('expressions', vdir);
    const exprFails = expressionVectorFailures(ev);
    runs.push({ kind: 'cross_engine', passed: exprFails.length === 0, report: { total: ev.cases.length, failed: exprFails.map((c) => c.expr) } });

    // Resolution vectors with the candidate replacing its published version.
    const rv = loadVectors('resolution', vdir);
    const resFails: string[] = [];
    for (const c of rv.cases as any[]) {
      // Every published pack with the candidate: each vector selects its own stack from its farm.
      const stack = selectPacks([...published.filter((p) => p.pack !== doc.pack), doc], c.farm);
      if (c.org_pack) stack.push(c.org_pack);
      const r = resolvePacks(stack, c.farm_settings ?? null);
      const exp = c.expect;
      let ok = true;
      if (exp.param_version && !exp.param_version.split('+').every((p: string) => r.param_version.includes(p.split('@')[0]))) ok = false;
      if (exp.kind_code) {
        const obj = r.objects[exp.kind_code];
        if (!obj) ok = false;
        else
          for (const [k, val] of Object.entries(exp)) {
            if (['kind_code', 'rejected', 'param_version'].includes(k)) continue;
            if (k === 'step_codes') ok &&= JSON.stringify((obj.steps as any[]).map((s) => s.code)) === JSON.stringify(val);
            else if (k === 'step_offsets') ok &&= Object.entries(val as Record<string, number>).every(([code, off]) => (obj.steps as any[]).find((s) => s.code === code)?.offset_days === off);
            else ok &&= JSON.stringify(getPath(obj, k)) === JSON.stringify(val);
          }
      }
      if (exp.rejected) ok &&= JSON.stringify(r.rejected) === JSON.stringify(exp.rejected);
      if (!ok) resFails.push(c.name);
    }
    runs.push({ kind: 'resolution', passed: resFails.length === 0, report: { total: rv.cases.length, failed: resFails } });

    // Reminder vectors (golden) with the candidate in the stack.
    const mv = loadVectors('reminders', vdir);
    const resolvedBy = stacks.map(({ country, stackWith }) => ({ country, resolved: resolvePacks(stackWith(doc)) }));
    const remFails: string[] = [];
    for (const { country, resolved: rc } of resolvedBy) {
      const diseases: Record<string, DiseaseInfo> = {};
      objectsOfKind<DiseaseInfo>(rc, 'disease').forEach((d) => (diseases[d.code] = d));
      for (const c of mv.cases as any[]) {
        // A case names a served protocol or carries its own (`protocol_object`, Q-PAR-WF-08), as vectors/reminders.json is read by engines.spec.ts.
        const proto = (c.protocol_object as Protocol | undefined) ?? getObject<Protocol>(rc, 'vaccination_protocol', c.protocol);
        const out = proto
          ? computeProtocolReminders(proto, c.subject, c.events, c.today, diseases).map(({ step, disease, due_date, status, priority, kind }) => ({ step, disease, due_date, status, priority, kind }))
          : null;
        if (JSON.stringify(out) !== JSON.stringify(c.expected)) remFails.push(resolvedBy.length > 1 && country ? `${c.name} (${country})` : c.name);
      }
    }
    // Simulation on the first country stack (the only one for a country or organisation pack).
    const resolved = resolvedBy[0].resolved;
    runs.push({ kind: 'golden', passed: remFails.length === 0, report: { total: mv.cases.length * resolvedBy.length, failed: remFails } });

    // Timeline simulation of every protocol of the candidate.
    const timelines = objectsOfKind<Protocol>(resolved, 'vaccination_protocol')
      .filter((p) => doc.objects.some((o) => o.kind === 'vaccination_protocol' && o.code === p.code))
      .map((p) => ({ protocol: p.code, timeline: this.timeline(resolved, p, '2026-11-01') }));
    runs.push({ kind: 'simulation', passed: true, report: { timelines } });

    const repo = this.ds.getRepository(ParamTestRun);
    for (const r of runs.slice(1)) await repo.save({ version_id: v.id, kind: r.kind, passed: r.passed, report: r.report });
    const passed = runs.every((r) => r.passed);
    const results = runs.map((r) => ({
      name: r.kind,
      ok: r.passed,
      ...(r.passed ? {} : { message: JSON.stringify((r.report as { failed?: unknown; errors?: unknown }).failed ?? (r.report as { errors?: unknown }).errors) }),
    }));
    return { passed, total: runs.length, results, runs };
  }

  private timeline(resolved: ReturnType<typeof resolvePacks>, p: Protocol, start: string) {
    const diseases: Record<string, DiseaseInfo> = {};
    objectsOfKind<DiseaseInfo>(resolved, 'disease').forEach((d) => (diseases[d.code] = d));
    const plan = objectsOfKind<ReminderPlan>(resolved, 'reminder_plan')[0];
    const subject = { start_date: start, birth_date: start, created_at: start };
    const steps = computeProtocolReminders(p, subject, [], start, diseases);
    // Show the first recurring occurrence as if the anchor step had been done on time.
    if (p.recurring?.after_step) {
      const anchor = steps.find((s) => s.step === p.recurring!.after_step);
      if (anchor) {
        const rec = computeProtocolReminders(p, subject, [{ protocol_step: anchor.step, disease: anchor.disease, event_date: anchor.due_date }], start, diseases).find((s) => s.kind === 'recurrent');
        if (rec) steps.push(rec);
      }
    }
    return steps.map((s) => ({
      step: s.step,
      disease: s.disease,
      label: resolved.i18n.fr?.[s.disease] ?? s.disease,
      due_date: s.due_date,
      day: Math.round((Date.parse(s.due_date) - Date.parse(start)) / 86400_000),
      kind: s.kind,
      priority: s.priority,
      route: s.route ?? null,
      notifications: plan ? notificationPlan(plan, s.due_date, ['rappels_sms']) : [],
    }));
  }

  async simulateProtocol(user: AuthUser, body: { version_id: string; protocol_code: string; birth_or_start_date: string }) {
    const { v, pack } = await this.version(body.version_id);
    await this.assertCanRead(user, pack, 'Version');
    const doc = v.content as unknown as PackDoc;
    const resolved = resolvePacks((await this.draftStacks(pack, doc)).stacks[0].stackWith(doc));
    const p = getObject<Protocol>(resolved, 'vaccination_protocol', body.protocol_code);
    if (!p) throw Errors.notFound('Protocole');
    const timeline = this.timeline(resolved, p, body.birth_or_start_date);
    const plan = objectsOfKind<ReminderPlan>(resolved, 'reminder_plan')[0];
    const steps = (p.steps ?? []) as Array<Record<string, unknown>>;
    const events = timeline.map((t) => {
      const step = steps.find((s) => s.code === t.step);
      const type = (step?.type as string | undefined) ?? (t.disease === 'vermifugation' || (diseasesAct(resolved, t.disease)) ? 'soin' : 'vaccin');
      return {
        step: t.step,
        label: (step?.label as string | undefined) ?? `${t.label}${t.kind === 'recurrent' ? ' (rappel)' : ''}`,
        offset_days: t.day,
        due_date: t.due_date,
        kind: type,
        conditional: !!step?.condition,
        condition: (step?.condition as string | undefined) ?? null,
        after_step: (step?.after_step as string | undefined) ?? (t.kind === 'recurrent' ? (p.recurring?.after_step ?? null) : null),
        priority: t.priority,
        notifications: t.notifications,
      };
    });
    const end = (p as unknown as { end?: { label: string; offset_days: number } }).end;
    if (end) events.push({ step: 'fin', label: end.label, offset_days: end.offset_days, due_date: addDaysStr(body.birth_or_start_date, end.offset_days), kind: 'jalon', conditional: false, condition: null, after_step: null, priority: 'normale', notifications: [] });
    return {
      protocol: p.code,
      reference: p.reference,
      start: body.birth_or_start_date,
      provenance: resolved.provenance[`vaccination_protocol:${p.code}`],
      events,
      reminder_offsets: plan?.offsets_days ?? [],
      withdrawal_applied: !!((p as unknown as Record<string, unknown>).withdrawal_meat || steps.some((s) => s.withdrawal_meat_days || s.withdrawal_meat)),
      timeline,
    };
  }

  async submit(user: AuthUser, id: string) {
    const { v, pack } = await this.version(id);
    await this.assertCanAuthor(user, pack, 'Version'); // the author's role and scope too (C-03)
    if (v.status !== 'brouillon') throw Errors.business('RG-PAR-04', 'Seul un brouillon peut être soumis', { status: v.status });
    const check = await this.validate(user, id);
    // An error that force_entities may lift is decided at publication (four eyes), not at submission.
    const blocking = check.errors.filter((e) => !(check.forcible ?? []).includes(e));
    if (blocking.length) throw Errors.business('RG-PAR-01', 'Le pack ne passe pas la validation', { errors: check.errors });
    v.status = 'en_revue';
    await this.ds.transaction(async (m) => {
      await m.getRepository(ParamPackVersion).save(v);
      // Start of the review round: only approvals given after it count (revue v11 M1).
      await m.getRepository(ParamPublication).save({ version_id: v.id, action: 'submit', actor_id: user.id });
      await this.trail(m, user, pack, v, 'update', { studio_action: 'submit', content_hash: contentHash(v.content) });
    });
    return this.serialize(v, pack);
  }

  async review(user: AuthUser, id: string, body: { decision: string; comments?: string }) {
    const { v, pack } = await this.version(id);
    await this.assertVisible(user, pack, 'Version');
    // A retired version may be approved (status unchanged): approval of a forced rollback to it (ENGINES.md §4.5).
    const retired = v.status === 'retire' && body.decision === 'approuve';
    if (!['en_revue', 'teste'].includes(v.status) && !retired) throw Errors.business('RG-PAR-04', 'La version n’est pas en revue', { status: v.status });
    if ((await this.editors(v)).has(user.id)) {
      // RG-PAR-04: whoever wrote the version (author or any edit) never reviews it, whatever the level.
      throw Errors.business('RG-PAR-04', 'Un auteur ou un éditeur de la version ne peut pas la relire (règle des quatre yeux)');
    }
    // Reviewers: platform studio roles (referent only with a platform attestation, E-3); for an org pack also its admin and
    // the expert of that Structure (membership + attestation of organisation scope, Q-PARC-SEC-04).
    if (!(await this.platformStudio(user, REVIEWER_ROLES))) {
      if (pack.level === 'org' && pack.scope_ref) {
        if (!(await this.structureExpert(user, pack.scope_ref))) await this.access.assertOrgAdmin(user, pack.scope_ref);
      } else throw Errors.forbidden('Rôle param_reviewer requis');
    }
    // RG-PAR-05 (C-01): an approval counts as the referent's only with an attestation read at this instant: platform
    // referent (explicit role, never through platform_admin) or expert of the Structure of the pack.
    const referent = body.decision === 'approuve' ? await this.referentAttestation(user, pack) : null;
    const hash = contentHash(v.content);
    const r = await this.ds.transaction(async (m) => {
      const saved = await m.getRepository(ParamReview).save({ version_id: v.id, reviewer_id: user.id, decision: body.decision, comments: body.comments ?? null });
      // The attestation held when approving is logged with the approved hash: publish() reads it, and a later withdrawal
      // of the attestation does not erase the proof (SEC-PARC-07).
      if (referent) {
        await m.getRepository(ParamPublication).save({
          version_id: v.id,
          action: 'referent_review',
          actor_id: user.id,
          reason: JSON.stringify({ attestation_id: referent.id, quality: referent.quality, scope: referent.scope, organisation_id: referent.organisation_id, expires_on: referent.expires_on, content_hash: hash }),
        });
      }
      if (retired) {
        // Recorded only: the version stays retired until a rollback restores it.
      } else if (body.decision === 'refuse') {
        v.status = 'brouillon';
        await m.getRepository(ParamPackVersion).save(v);
      } else if (body.decision === 'approuve') {
        v.status = 'teste'; // approved, ready to publish
        await m.getRepository(ParamPackVersion).save(v);
      }
      await this.trail(m, user, pack, v, 'update', {
        studio_action: 'review',
        decision: body.decision,
        content_hash: hash,
        attestation: referent ? { id: referent.id, quality: referent.quality, scope: referent.scope } : null,
      });
      return saved;
    });
    return { review: r, version: this.serialize(v, pack) };
  }

  /**
   * Does [v] add, change or remove a mandatory vaccination protocol as the farms RESOLVE it (RG-PAR-05)? The comparison is made on the
   * resolved stack before (published version of the pack, or nothing) and after (this version), country by country: an override
   * that omits `mandatory` still changes the protocol the base pack declared mandatory.
   */
  private async touchesMandatoryProtocol(v: ParamPackVersion, pack: ParamPack): Promise<boolean> {
    const after = resolvableDoc(v.content as unknown as PackDoc);
    const publishedSelf = await this.ds.getRepository(ParamPackVersion).find({ where: { pack_id: pack.id, status: 'publie' } });
    const current = publishedSelf.map((p) => p.content as unknown as PackDoc).sort((x, y) => compareSemver(y.version, x.version))[0];
    const before: PackDoc = current ?? ({ ...after, objects: [] } as PackDoc);
    const { stacks } = await this.draftStacks(pack, after);
    const protocols = (d: PackDoc, stackWith: (d: PackDoc) => PackDoc[]) =>
      new Map(objectsOfKind<{ code: string; mandatory?: unknown }>(resolvePacks(stackWith(d)), 'vaccination_protocol').map((o) => [String(o.code), o]));
    for (const { stackWith } of stacks) {
      const b = protocols(before, stackWith);
      const a = protocols(after, stackWith);
      for (const code of new Set([...a.keys(), ...b.keys()])) {
        const x = b.get(code);
        const y = a.get(code);
        if ((x?.mandatory === true || y?.mandatory === true) && !isDeepStrictEqual(x, y)) return true;
      }
    }
    return false;
  }

  /**
   * Does org version [v] add, change or remove health content (C-02: protocol, disease or health act, medicinal stock item,
   * withdrawal period, antimicrobial...) compared to the highest published version of the same pack (or nothing)?
   */
  private async touchesHealth(v: ParamPackVersion, pack: ParamPack): Promise<boolean> {
    const publishedSelf = await this.ds.getRepository(ParamPackVersion).find({ where: { pack_id: pack.id, status: 'publie' } });
    const current = publishedSelf.map((p) => p.content as unknown as PackDoc).sort((x, y) => compareSemver(y.version, x.version))[0] ?? null;
    return touchesHealthContent(current, v.content as unknown as PackDoc);
  }

  /**
   * `referent_review` lines of [versionId] written with an attestation for one of the content [hashes] (E-1: an approval
   * is worth for the content it saw, never for another), after [since] when given. Unreadable lines never count.
   */
  private async attestedReferentLines(versionId: string, hashes: string[], since: Date | null): Promise<ParamPublication[]> {
    const rows = await this.ds.getRepository(ParamPublication).find({ where: { version_id: versionId, action: 'referent_review' } });
    return rows.filter((p) => {
      if (since && !(p.at > since)) return false;
      try {
        const r = JSON.parse(p.reason ?? 'null') as { attestation_id?: unknown; content_hash?: unknown } | null;
        return typeof r?.attestation_id === 'string' && typeof r.content_hash === 'string' && hashes.includes(r.content_hash);
      } catch (e) {
        this.logger.warn(`referent_review illisible (version ${versionId}) : ${(e as Error).message}`);
        return false;
      }
    });
  }

  /**
   * Approval of the CURRENT round by an attested referent who wrote nothing of [v] (RG-PAR-05, C-01, revue E-1, E-2): the
   * referent line is of this round (after the last submission, edit or refusal), for the exact content about to be published,
   * and its approval was not withdrawn by a later refusal of the same reviewer.
   */
  private async referentApproved(v: ParamPackVersion, editors: Set<string>): Promise<boolean> {
    const since = await this.roundStart(v);
    const approvals = await this.currentApprovals(v);
    const lines = await this.attestedReferentLines(v.id, [contentHash(v.content)], since);
    const referentIds = new Set(lines.map((p) => p.actor_id));
    return approvals.some((a) => !editors.has(a.reviewer_id) && referentIds.has(a.reviewer_id));
  }

  async publish(user: AuthUser, id: string, body: { rollout_pct?: number; force_entities?: { reason: string } }) {
    const { v, pack } = await this.version(id);
    await this.assertVisible(user, pack, 'Version');
    // RG-PAR-04 first: an author never publishes alone a global/filière/pays pack, nor an org pack whose review is required.
    const reviewRequired = HIGH_LEVELS.includes(pack.level) || (await this.reviewRequired(pack));
    const editors = await this.editors(v);
    if (reviewRequired && editors.has(user.id)) {
      throw Errors.business('RG-PAR-04', 'Un auteur ou un éditeur de la version ne peut pas la publier seul (règle des quatre yeux)');
    }
    if (pack.level === 'org' && pack.scope_ref && !hasPlatformRole(user, 'param_publisher')) await this.access.assertOrgAdmin(user, pack.scope_ref);
    else if (pack.level !== 'org' && !hasPlatformRole(user, 'param_publisher')) throw Errors.forbidden('Rôle param_publisher requis');
    if (!['en_revue', 'teste'].includes(v.status) && !(pack.level === 'org' && !reviewRequired && v.status === 'brouillon')) {
      throw Errors.business('RG-PAR-04', 'La version doit être en revue avant publication', { status: v.status });
    }
    if (reviewRequired) {
      const approvals = await this.currentApprovals(v);
      // An approval of the current round by someone who wrote nothing of the version. A version nobody wrote (source
      // proposed at startup, ADR-007): the approving reviewer is not the publisher either.
      if (!approvals.some((a) => !editors.has(a.reviewer_id) && (editors.size > 0 || a.reviewer_id !== user.id))) {
        throw Errors.business(
          'RG-PAR-04',
          v.author_id === null
            ? 'Version proposée par les sources : une relecture approuvée par une autre personne que le publieur est requise'
            : 'Une relecture approuvée par une autre personne que l’auteur est requise',
        );
      }
    }
    // RG-PAR-05 (12 §7): a pack that changes a mandatory health protocol needs the approval of an attested referent.
    // C-02: an org pack that touches any health content needs it too, even when its review is not required (no
    // dispensation, no forcing: force_entities never lifts this error).
    if (!retiredRollback(v)) {
      const mandatory = await this.touchesMandatoryProtocol(v, pack);
      const health = !mandatory && pack.level === 'org' && (await this.touchesHealth(v, pack));
      if ((mandatory || health) && !(await this.referentApproved(v, editors))) {
        throw Errors.business(
          'RG-PAR-05',
          mandatory
            ? 'Ce pack modifie un protocole sanitaire obligatoire : la validation d’un référent sanitaire attesté (rôle referent_sanitaire et attestation d’expert active) est requise'
            : 'Ce pack de Structure modifie un contenu sanitaire (protocole, traitement, antimicrobien, délai d’attente) : il doit être soumis et validé par un référent sanitaire attesté',
        );
      }
    }
    const check = await this.validate(user, id);
    const force = await this.forceEntities(user, check, body.force_entities, v, await this.roundStart(v));
    const rolloutPct = body.rollout_pct !== undefined && body.rollout_pct < 100 ? body.rollout_pct : null;
    // C-05: the signed content names its Structure (scope_ref), set by the server (a version proposed by the sources at
    // startup does not carry it yet); a content signed for one Structure cannot be served as another's.
    const content = v.content as Record<string, unknown>;
    if (content.scope_ref !== (pack.scope_ref ?? null)) v.content = this.identity(content, pack, v.version);
    const { hash, signature } = this.keys.signPack(v.content);
    await this.ds.transaction(async (m) => {
      // Every version of the pack served before this publication (rollouts included): base of the recomputation scope.
      const befores = (await m.getRepository(ParamPackVersion).find({ where: { pack_id: pack.id, status: 'publie' } })).map((p) => p.content as unknown as PackDoc);
      if (rolloutPct === null) {
        await m.getRepository(ParamPackVersion).update({ pack_id: pack.id, status: 'publie' }, { status: 'retire', retired_at: new Date() });
      }
      v.status = 'publie';
      v.content_hash = hash;
      v.signature = signature;
      v.published_by = user.id;
      v.published_at = new Date();
      v.rollout = rolloutPct === null ? null : { percent: rolloutPct };
      await m.getRepository(ParamPackVersion).save(v);
      await m.getRepository(ParamPublication).save({ version_id: v.id, action: rolloutPct === null ? 'publish' : 'rollout_change', actor_id: user.id, reason: rolloutPct === null ? null : `rollout ${rolloutPct}%` });
      if (force) await m.getRepository(ParamPublication).save({ version_id: v.id, action: 'force_entities', actor_id: user.id, reason: force });
      await this.trail(m, user, pack, v, 'update', { studio_action: 'publish', content_hash: hash, rollout_pct: rolloutPct, forced: !!force });
      // Same scope and durable marker as a source publication at startup (revue v9 N-1, s-1).
      await this.params.scheduleRecompute(m, v.id, befores, v.content as unknown as PackDoc);
    });
    this.params.invalidate();
    // The zone of pays.<DEFAULT_COUNTRY> may have changed (ENGINES.md §6, revue R-SPEC-6 m3).
    if (pack.level === 'pays') await this.params.checkDeploymentZone();

    // Background: recompute the open reminders scheduled above (resumed at the next start if interrupted).
    this.params.runPendingRecomputes().catch((e) => this.logger.error(`Reminder recomputation failed: ${(e as Error).message}`));

    return this.serialize(v, pack);
  }

  /**
   * Recomputes the open reminders of the subjects following [protocolCodes] that are still served (a protocol
   * removed from every published pack is skipped: open question Q-PAR-RECOMP-01). Each subject once.
   */
  async recomputeAffectedReminders(protocolCodes: string[]): Promise<RecomputeOutcome> {
    const today = todayIn();
    let codes: string[];
    let subjects: Array<{ subject_type: string; subject_id: string }>;
    try {
      const servedCodes = new Set(
        (await this.params.publishedPacks()).flatMap((p) => p.doc.objects.filter((o) => o.kind === 'vaccination_protocol').map((o) => o.code)),
      );
      codes = protocolCodes.filter((c) => servedCodes.has(c));
      subjects = codes.length
        ? await this.ds.query(
            `SELECT DISTINCT r.subject_type, r.subject_id FROM reminders r
              WHERE r.protocol_code = ANY($1) AND r.status IN ('a_venir', 'envoye') AND r.deleted_at IS NULL`,
            [codes],
          )
        : [];
    } catch (e) {
      // Failure before the loop (lookup of the subjects): the recomputation did not happen at all.
      this.metrics.remindersRecomputeFailures.inc();
      throw e;
    }
    let ok = 0;
    const failed: string[] = [];
    const speciesCache = new Map<string, string | null>();
    for (const s of subjects) {
      try {
        await this.reminders.recompute(s.subject_type, s.subject_id, { today, speciesCache });
        ok++;
        this.metrics.remindersRecomputed.inc({ trigger: 'pack_publish' });
      } catch (e) {
        failed.push(`${s.subject_type}/${s.subject_id}`);
        this.metrics.remindersRecomputeFailures.inc();
        this.logger.warn(`Recompute failed for ${s.subject_type}/${s.subject_id}: ${(e as Error).message}`);
      }
    }
    this.logger.log(`Protocol publish: recomputed reminders for ${ok} subjects, ${failed.length} failed (protocols: ${codes.join(', ')})`);
    return { ok, failed };
  }

  async rollback(user: AuthUser, code: string, body: { to_version: string; reason: string; force_entities?: { reason: string } }) {
    const pack = await this.pack(code);
    await this.assertVisible(user, pack, 'Pack');
    if (pack.level === 'org' && pack.scope_ref && !hasPlatformRole(user, 'param_publisher')) await this.access.assertOrgAdmin(user, pack.scope_ref);
    else if (pack.level !== 'org' && !hasPlatformRole(user, 'param_publisher')) throw Errors.forbidden('Rôle param_publisher requis');
    const repo = this.ds.getRepository(ParamPackVersion);
    const target = await repo.findOne({ where: { pack_id: pack.id, version: body.to_version } });
    if (!target || !target.signature || !['retire', 'publie'].includes(target.status)) {
      throw Errors.business('RG-PAR-06', 'Seule une version déjà publiée peut être rétablie', { to_version: body.to_version });
    }
    // A country pack never goes back to a version without the phone block the served one has (contre-revue v7 B1).
    if (pack.level === 'pays') {
      const servedCountry = await this.params.countryPack(pack.scope_ref);
      const lost = rollbackPhoneError(target.content as unknown as PackDoc, servedCountry) ?? rollbackTimezoneError(target.content as unknown as PackDoc, servedCountry);
      if (lost) throw Errors.validation({ to_version: lost });
    }
    // M-2, F-4: an org version that carries health content, or whose restoration changes or REMOVES the health content
    // served now, is restored only if an attested referent approved that exact content (its hash, or the hash before the
    // server added scope_ref at publication). No forcing.
    const servedOrg =
      pack.level === 'org'
        ? ((await repo.find({ where: { pack_id: pack.id, status: 'publie' } }))
            .filter((p) => !p.rollout && p.id !== target.id)
            .map((p) => p.content as unknown as PackDoc)
            .sort((x, y) => compareSemver(y.version, x.version))[0] ?? null)
        : null;
    if (pack.level === 'org' && (hasHealthContent(target.content as unknown as PackDoc) || touchesHealthContent(servedOrg, target.content as unknown as PackDoc))) {
      const { scope_ref: _scope, ...withoutScope } = target.content as Record<string, unknown>;
      void _scope;
      const lines = await this.attestedReferentLines(target.id, [contentHash(target.content), contentHash(withoutScope)], null);
      if (!lines.length) {
        throw Errors.business('RG-PAR-05', 'Cette version de Structure porte un contenu sanitaire qu’aucun référent sanitaire attesté n’a validé : elle ne peut pas être rétablie', {
          to_version: body.to_version,
        });
      }
    }
    // Filiere metadata of the restored version against what is served (ENGINES.md §4.5, corrections en avant).
    const filiere = await this.params.filiereCheck(target.content as unknown as PackDoc, { isNew: false });
    const force = await this.forceEntities(
      user,
      { valid: filiere.errors.length === 0, errors: filiere.errors, forcible: filiere.forcible, forced_counts: filiere.forcedCounts },
      body.force_entities,
      target,
      target.retired_at ?? target.published_at ?? target.created_at,
    );
    await this.ds.transaction(async (m) => {
      // Versions served before the rollback (rollouts included): base of the recomputation scope (revue v10 M-1).
      const befores = (await m.getRepository(ParamPackVersion).find({ where: { pack_id: pack.id, status: 'publie' } }))
        .filter((p) => p.id !== target.id)
        .map((p) => p.content as unknown as PackDoc);
      await m.getRepository(ParamPackVersion).update({ pack_id: pack.id, status: In(['publie']) }, { status: 'retire', retired_at: new Date() });
      target.status = 'publie';
      target.retired_at = null;
      target.rollout = null;
      target.published_at = new Date();
      target.published_by = user.id;
      await m.getRepository(ParamPackVersion).save(target);
      await m.getRepository(ParamPublication).save({ version_id: target.id, action: 'rollback', actor_id: user.id, reason: body.reason });
      if (force) await m.getRepository(ParamPublication).save({ version_id: target.id, action: 'force_entities', actor_id: user.id, reason: force });
      await this.trail(m, user, pack, target, 'update', { studio_action: 'rollback', content_hash: target.content_hash, forced: !!force });
      // Open reminders follow the restored version, like after a publication (same scope, same durable marker).
      if (befores.length) await this.params.scheduleRecompute(m, target.id, befores, target.content as unknown as PackDoc);
    });
    this.params.invalidate();
    if (pack.level === 'pays') await this.params.checkDeploymentZone();
    this.params.runPendingRecomputes().catch((e) => this.logger.error(`Reminder recomputation failed: ${(e as Error).message}`));
    return this.serialize(target, pack);
  }

  /**
   * Gate of a publication or rollback after its checks (ENGINES.md §4.5): any error refuses it, except the
   * "entity type removed or changed species" errors when [force] is given AND another person than [user] approved
   * version [versionId] (after [since] for a rollback: approval recorded on the target once retired). Returns the
   * `force_entities` journal line (reason, subjects per type, author, approver), or null when nothing is forced.
   */
  private async forceEntities(
    user: AuthUser,
    check: { valid: boolean; errors: ValidationIssue[]; forcible?: ValidationIssue[]; forced_counts?: Record<string, number> },
    force: { reason: string } | undefined,
    version: ParamPackVersion,
    since: Date,
  ): Promise<string | null> {
    if (check.valid) return null;
    const forcible = check.forcible ?? [];
    const blocking = check.errors.filter((e) => !forcible.includes(e));
    if (blocking.length || !force) {
      throw Errors.business('RG-PAR-01', 'Le pack ne passe pas la validation', { errors: check.errors, ...(blocking.length ? {} : { forcible }) });
    }
    // The reviewer approves the forcing knowingly (revue v11 M1): the request (motive, subjects) is recorded and shown with
    // the version (GET /studio/versions/{id}, `force_request`); only an approval given AFTER it, by another person, counts.
    const subjects = check.forced_counts ?? {};
    let request = await this.forceRequest(version.id);
    // A new request only when the motive or the SET of forced types changes: counts move on a live base (dogs pulled by
    // the sync between approval and publication) and the real counts are journalled in force_entities (revue v11).
    const types = (o: Record<string, number>) => JSON.stringify(Object.keys(o).sort());
    if (!request || request.reason !== force.reason || types(request.subjects) !== types(subjects)) {
      const row = await this.ds
        .getRepository(ParamPublication)
        .save({ version_id: version.id, action: 'force_requested', actor_id: user.id, reason: JSON.stringify({ reason: force.reason, subjects }) });
      request = { reason: force.reason, subjects, requested_by: user.id, at: row.at };
    }
    const after = request.at > since ? request.at : since;
    const approvals = await this.ds.getRepository(ParamReview).find({ where: { version_id: version.id, decision: 'approuve' }, order: { reviewed_at: 'DESC' } });
    const approver = approvals.find((a) => a.reviewer_id !== user.id && a.reviewed_at > after);
    if (!approver) {
      throw Errors.business('RG-PAR-04', 'Forçage du retrait d’entité : une approbation par une autre personne (rôle relecteur), donnée après la demande de forçage, est requise', {
        errors: check.errors,
        force_request: request,
      });
    }
    return JSON.stringify({ reason: force.reason, subjects, author: user.id, approver: approver.reviewer_id });
  }

  /** Latest forcing request of a version (motive and subjects shown to the reviewer), or null. */
  private async forceRequest(versionId: string): Promise<{ reason: string; subjects: Record<string, number>; requested_by: string | null; at: Date } | null> {
    const row = await this.ds.getRepository(ParamPublication).findOne({ where: { version_id: versionId, action: 'force_requested' }, order: { at: 'DESC' } });
    if (!row) return null;
    const parsed = JSON.parse(row.reason ?? '{}') as { reason?: string; subjects?: Record<string, number> };
    return { reason: parsed.reason ?? '', subjects: parsed.subjects ?? {}, requested_by: row.actor_id, at: row.at };
  }

  /**
   * Start of the current review round of [v] (revue v11 M1, revue securite E-1): the latest of its last submission, last
   * edit and last refusal, else its creation (source proposed at startup). An org draft edited after an approval (then
   * published directly, review not required) starts a new round: the earlier approval never covers the new content.
   */
  private async roundStart(v: ParamPackVersion): Promise<Date> {
    const last = await this.ds.getRepository(ParamPublication).findOne({ where: { version_id: v.id, action: In(['submit', 'edit']) }, order: { at: 'DESC' } });
    const refused = await this.ds.getRepository(ParamReview).findOne({ where: { version_id: v.id, decision: 'refuse' }, order: { reviewed_at: 'DESC' } });
    return [last?.at, refused?.reviewed_at].reduce<Date>((max, d) => (d && d > max ? d : max), v.created_at);
  }

  /**
   * Approvals of the current review round: an approval of an earlier content never counts, nor one its reviewer
   * withdrew by a later refusal.
   */
  private async currentApprovals(v: ParamPackVersion): Promise<ParamReview[]> {
    const since = await this.roundStart(v);
    const all = await this.ds.getRepository(ParamReview).find({ where: { version_id: v.id } });
    return all.filter(
      (a) => a.decision === 'approuve' && a.reviewed_at > since && !all.some((r) => r.reviewer_id === a.reviewer_id && r.decision === 'refuse' && r.reviewed_at > a.reviewed_at),
    );
  }

  async diff(user: AuthUser, id: string) {
    const { v, pack } = await this.version(id);
    await this.assertCanRead(user, pack, 'Version');
    // Base of the diff = the version served (same rule as ParamsService.pickVersions: highest semver outside rollout).
    const published = (await this.ds.getRepository(ParamPackVersion).find({ where: { pack_id: pack.id, status: 'publie' } }))
      .filter((p) => !p.rollout)
      .reduce<ParamPackVersion | null>((best, p) => (!best || compareSemver(p.version, best.version) > 0 ? p : best), null);
    const raw = diffPacks((published?.content as unknown as PackDoc) ?? null, v.content as unknown as PackDoc);
    const major = raw.some((c) => c.op === '-' || (c.op === '~' && /offset_days|every_days|reference/.test(c.path)));
    const changes = raw.map((c) => ({ op: c.op === '+' ? 'add' : c.op === '-' ? 'remove' : 'change', path: c.path, before: c.from, after: c.to }));
    // Impact = the scope a publication will recompute (revue v10 m-8): same protocolsToRecomputeFrom over the
    // served stack, same subjects (open reminders of those protocols) as recomputeAffectedReminders.
    const served = (await this.params.publishedPacks()).map((p) => p.doc);
    const befores = (await this.ds.getRepository(ParamPackVersion).find({ where: { pack_id: pack.id, status: 'publie' } })).map((p) => p.content as unknown as PackDoc);
    const protocols = protocolsToRecomputeFrom(befores, v.content as unknown as PackDoc, [...served, v.content as unknown as PackDoc], await this.params.farmSettingTargets());
    const subjects = protocols.length
      ? Number(
          (
            await this.ds.query(
              `SELECT count(*)::int AS n FROM (SELECT DISTINCT subject_type, subject_id FROM reminders
                 WHERE protocol_code = ANY($1) AND status IN ('a_venir', 'envoye') AND deleted_at IS NULL) s`,
              [protocols],
            )
          )[0].n,
        )
      : 0;
    return {
      base_version: published?.version ?? null,
      from_version: published?.version ?? null,
      to_version: v.version,
      changes,
      major,
      major_change: major,
      impact: { subjects_recomputed: subjects, protocols },
      generated_on: todayIn(),
    };
  }
}
