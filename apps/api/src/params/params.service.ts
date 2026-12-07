import { Injectable, Logger } from '@nestjs/common';
import { createHash } from 'crypto';
import { DataSource, EntityManager } from 'typeorm';
import { canonicalJson, KeysService } from '../common/keys.service';
import { RequestMemo } from '../common/request-memo';
import { dbOf } from '../common/tx-context';
import { configuredTz, deploymentZone, isTimeZone, setDeploymentZoneFromPack } from '../common/dates';
import { Errors } from '../common/errors';
import { config } from '../config';
import { Farm, FarmSettings, ParamPack, ParamPackVersion, ParamPublication } from '../database/entities';
import { FormDef } from './engine/forms';
import { countryPhoneOf, PackPhone } from './phone';
import { FiliereIssues, filiereMetadataIssues } from '../studio/filiere-metadata';
import { loadPacksFromDir } from './engine/packs-loader';
import { compareSemver, isPackVersion } from './engine/semver';
import { protocolsToRecomputeFrom } from './engine/recompute-scope';
import { DiseaseInfo, Protocol, ReminderPlan } from './engine/reminders';
import { READ_ONLY_ACTIONS } from './engine/entitlements';
import { getObject, objectsOfKind, resolvePacks, selectPacks } from './engine/resolution';
import {
  aliasesOf,
  coverageSpeculations,
  compareCode,
  computeEntities,
  defaultDisease,
  ENTITY_TYPES,
  EntityOf,
  entityOf,
  latestByCode,
  normalise,
  SPECIES_COLUMN_TYPES,
  SpeculationIndex,
  speculationIndex,
  speculationsForSpecies,
  subjectParamVersion,
} from './engine/entities';
import { FarmSettingsOverrides, PackDoc, ParamObject, Resolved } from './engine/types';

/** Outcome of a recomputation: subjects recomputed, subjects that failed (`type/id`). */
export interface RecomputeOutcome {
  ok: number;
  failed: string[];
}

/** Refusal message of [unknown] speculations given the [accepted] values (ParamsService.acceptedSpeculations). */
export function speculationMessage(unknown: string[], accepted: string[]): string {
  return `spéculation inconnue : ${unknown.join(', ')} (valeurs acceptées : ${accepted.join(', ')})`;
}

/**
 * Activities without a filiere, tolerated as farm speculations by ADR-011 until Q-PAR-SPEC-03 is decided (they are
 * neither species nor countries). Nothing else is accepted without a pack.
 */
const ACTIVITY_SPECULATIONS: readonly string[] = ['cooperative', 'veterinaire'];

/** Canonical fingerprint of a pack content (same canonical JSON as the signature, KeysService.signPack). */
function fingerprint(content: unknown): string {
  return createHash('sha256').update(canonicalJson(content)).digest('hex');
}

/** Table of the subjects of each entity type of the data model (neutral, ENGINES.md §4). */
const SUBJECT_TABLES: Record<string, string> = { batch: 'batches', dog: 'dogs', animal: 'animals' };

/** Lease of a claimed recomputation job (another instance takes it over after it expires). */
const RECOMPUTE_LEASE_MIN = 30;

export interface PublishedPack {
  versionId: string;
  doc: PackDoc;
  level: string;
  scopeRef: string | null;
  hash: string;
  signature: string;
  rollout: { percent?: number; farm_ids?: string[] } | null;
  syncVersion: number;
}

export interface FarmLike {
  id?: string;
  country?: string | null;
  speculations?: string[] | null;
  organisation_id?: string | null;
}

export interface PackManifestEntry {
  pack: string;
  version: string;
  level: string;
  hash: string;
  signature: string;
  sync_version: number;
}

export interface PlanInfo {
  code: string;
  rank: number;
  features: string[];
  quotas: Record<string, number>;
  /** Plan kept for the history but never offered nor granted (ADR-018, ADR-007). */
  retired?: boolean;
}

/** Trial of the packs with its effective rights (ParamsService.trial, ADR-018). */
export interface TrialInfo {
  code: string;
  /** Reference plan (not retired). */
  plan: string;
  duration_days: number;
  quota_period: 'essai';
  /** Features of the plan minus exclude_features. */
  features: string[];
  /** Quotas of the plan replaced by those of the trial, counted over the whole trial. */
  quotas: Record<string, number>;
  notices_days_before_end: number[];
  label_key: string | null;
}

/** Entitlement policy of the packs (ParamsService.entitlementPolicy, ADR-018). */
export interface EntitlementPolicyInfo {
  code: string;
  sync_drain_hours: number;
  read_only_allowed_actions: string[];
  grace_days: number;
}

/** Parameter packs: storage, signature, applicable stack per farm and resolution with provenance. */
@Injectable()
export class ParamsService {
  private readonly logger = new Logger('Params');

  private get db() {
    return dbOf(this.ds);
  }
  private published: PublishedPack[] | null = null;
  private loadedAt = 0;
  private readonly cache = new Map<string, Resolved>();
  /** lastPhoneBlock results by "pack@served version", for the published list they were read with (contre-revue v8 m-2). */
  private readonly phoneFallbacks = new Map<string, { loadedAt: number; phone: PackPhone | null }>();

  constructor(
    private readonly ds: DataSource,
    private readonly keys: KeysService,
  ) {}

  invalidate(): void {
    this.published = null;
    this.cache.clear();
    this.phoneFallbacks.clear();
  }

  /** Recomputes the open reminders of [protocols] (StudioService.recomputeAffectedReminders). */
  private recomputer: ((protocols: string[]) => Promise<RecomputeOutcome>) | null = null;

  onRecompute(recomputer: (protocols: string[]) => Promise<RecomputeOutcome>): void {
    this.recomputer = recomputer;
  }

  /**
   * Schedules, in the publication transaction [m], the recomputation of the open reminders affected when [after]
   * (version [versionId]) replaces every served version [befores] of its pack, rollouts included (ADR-007, revues
   * v8 M-2, v9 N-1, v10 m-4): durable marker `recompute_pending`
   * listing the protocols, looked up in the whole served stack. Returns them (none: no marker).
   */
  async scheduleRecompute(m: EntityManager, versionId: string, befores: PackDoc[], after: PackDoc): Promise<string[]> {
    const rows: Array<{ content: PackDoc }> = await m.query(`SELECT content FROM param_pack_versions WHERE status = 'publie'`);
    const protocols = protocolsToRecomputeFrom(befores, after, [...rows.map((r) => r.content), ...befores, after], await this.farmSettingTargets(m));
    if (protocols.length) await m.getRepository(ParamPublication).save({ version_id: versionId, action: 'recompute_pending', reason: JSON.stringify(protocols) });
    return protocols;
  }

  /** Object keys ("<kind>:<code>") targeted by at least one farm setting (Q-PAR-WF-06: scope of a policy-only change). */
  async farmSettingTargets(m: EntityManager | DataSource = this.ds): Promise<Set<string>> {
    const rows: Array<{ key: string }> = await m.query(
      `SELECT DISTINCT k AS key FROM farm_settings s CROSS JOIN LATERAL jsonb_object_keys(CASE WHEN jsonb_typeof(s.overrides) = 'object' THEN s.overrides ELSE '{}'::jsonb END) AS k`,
    );
    return new Set(rows.map((r) => r.key));
  }

  /**
   * Runs the scheduled reminder recomputations (`recompute_pending` without a later `recompute_done` or
   * `recompute_failed` for the same version), oldest first. Called in the background after listen
   * (bootstrap.startBackgroundJobs) and after a studio publication; resumed at the next start when interrupted
   * or when a subject failed (`recompute_partial` lists them, the marker stays open). Several instances: each job
   * is claimed under a transaction-level advisory lock with a lease (`recompute_claimed`, RECOMPUTE_LEASE_MIN
   * minutes), so no connection is held during the recomputation; an expired lease (crashed instance) is taken
   * over. Never blocks the startup. Returns the number of subjects recomputed.
   */
  async runPendingRecomputes(): Promise<number> {
    if (!this.recomputer) return 0;
    const jobs: Array<{ id: string; version_id: string; reason: string; pack: string; version: string; partials: number }> = await this.ds.query(
      `SELECT pub.id, pub.version_id, pub.reason, v.content->>'pack' AS pack, v.version,
              (SELECT count(*)::int FROM param_publications x WHERE x.version_id = pub.version_id AND x.action = 'recompute_partial' AND x.at >= pub.at) AS partials
         FROM param_publications pub
         JOIN param_pack_versions v ON v.id = pub.version_id
        WHERE pub.action = 'recompute_pending'
          AND NOT EXISTS (SELECT 1 FROM param_publications d WHERE d.version_id = pub.version_id
                           AND d.action IN ('recompute_done', 'recompute_failed') AND d.at >= pub.at)
        ORDER BY pub.at`,
    );
    let total = 0;
    for (const job of jobs) {
      if (!(await this.claimRecompute(job.version_id))) continue;
      if (job.partials >= config().recomputeMaxRetries) {
        // Bounded retries (revue v10 m-6): a subject failing for good no longer replays the whole job forever.
        this.logger.error(`${job.pack}@${job.version} : recalcul des rappels abandonne apres ${job.partials} passage(s) en echec (RECOMPUTE_MAX_RETRIES)`);
        await this.ds.getRepository(ParamPublication).save({ version_id: job.version_id, action: 'recompute_failed', reason: `abandonne apres ${job.partials} passage(s) partiel(s)` });
        continue;
      }
      let protocols: string[];
      try {
        const parsed: unknown = JSON.parse(job.reason);
        if (!Array.isArray(parsed) || !parsed.every((c) => typeof c === 'string')) throw new Error('liste de protocoles attendue');
        protocols = parsed;
      } catch (e) {
        // An unreadable marker never blocks the next ones (revue v9 m-5).
        this.logger.error(`${job.pack}@${job.version} : marqueur de recalcul illisible (${(e as Error).message}) : abandonne`);
        await this.ds.getRepository(ParamPublication).save({ version_id: job.version_id, action: 'recompute_failed', reason: `marqueur illisible : ${job.reason}`.slice(0, 1000) });
        continue;
      }
      try {
        const { ok, failed } = await this.recomputer(protocols);
        total += ok;
        if (failed.length) {
          // Not settled: the marker stays open and the whole job is resumed at the next run (revue v9 m-1).
          this.logger.error(`${job.pack}@${job.version} : ${failed.length} sujet(s) en echec du recalcul, repris au prochain passage`);
          await this.ds.getRepository(ParamPublication).save({ version_id: job.version_id, action: 'recompute_partial', reason: JSON.stringify({ ok, failed }).slice(0, 10_000) });
        } else {
          await this.ds.getRepository(ParamPublication).save({ version_id: job.version_id, action: 'recompute_done', reason: `${ok} sujet(s) recalcule(s)` });
        }
      } catch (e) {
        this.logger.error(`${job.pack}@${job.version} : recalcul des rappels en echec, repris au prochain passage : ${(e as Error).message}`);
        await this.ds
          .getRepository(ParamPublication)
          .save({ version_id: job.version_id, action: 'recompute_partial', reason: JSON.stringify({ error: (e as Error).message }).slice(0, 10_000) })
          .catch((err) => this.logger.error(`marqueur de recalcul non ecrit : ${(err as Error).message}`));
      }
    }
    return total;
  }

  /** Claims a recomputation job (lease) under a transaction-level advisory lock; false when another run holds it. */
  private async claimRecompute(versionId: string): Promise<boolean> {
    return this.ds.transaction(async (m) => {
      const [lock] = await m.query(`SELECT pg_try_advisory_xact_lock(hashtext('rf:param-recompute')) AS ok`);
      if (!lock.ok) return false;
      // A claim holds until its run writes an outcome (partial / done / failed) or its lease expires (crash).
      const held = await m.query(
        `SELECT 1 FROM param_publications c WHERE c.version_id = $1 AND c.action = 'recompute_claimed' AND c.at > now() - make_interval(mins => $2)
            AND NOT EXISTS (SELECT 1 FROM param_publications o WHERE o.version_id = c.version_id
                             AND o.action IN ('recompute_partial', 'recompute_done', 'recompute_failed') AND o.at >= c.at)
          LIMIT 1`,
        [versionId, RECOMPUTE_LEASE_MIN],
      );
      if (held.length) return false;
      await m.getRepository(ParamPublication).save({ version_id: versionId, action: 'recompute_claimed', reason: `pid ${process.pid}` });
      return true;
    });
  }

  /**
   * Loads source packs from PACKS_DIR into the database (published + signed), or proposes them to the studio
   * (status teste) when a studio publication is served (ADR-007). Idempotent. Returns the versions inserted.
   */
  async ensureSourcePacks(): Promise<number> {
    const docs = loadPacksFromDir(config().packsDir);
    // Explicit startup error, before installing anything: a version outside MAJOR.MINOR.PATCH would be
    // ordered differently by the API and the mobile (ADR-007, Q-PAR-SEMVER-01).
    const invalid = docs.filter((d) => !isPackVersion(d.version)).map((d) => `${d.pack}@${String(d.version)}`);
    if (invalid.length) {
      throw new Error(`Packs sources refuses (${config().packsDir}) : version MAJOR.MINOR.PATCH numerique attendue pour ${invalid.join(', ')}`);
    }
    // Pre-pass (ENGINES.md §4.4-§4.5): a (code, version) already in the database is never imported again; with a
    // different content (canonical fingerprint, the one signed) it is an error of the deployment, journalled. A source
    // still proposed (teste) above the served version is recalled at every start (revue v11 m3).
    const fresh: PackDoc[] = [];
    for (const doc of docs) {
      const rows: Array<{ content: unknown; status: string }> = await this.ds.query(
        `SELECT v.content, v.status FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = $1 AND v.version = $2`,
        [doc.pack, doc.version],
      );
      if (!rows.length) {
        fresh.push(doc);
        continue;
      }
      if (fingerprint(rows[0].content) !== fingerprint(doc)) {
        this.logger.error(`${doc.pack}@${doc.version} : meme version, contenu different : donner un numero libre a la source (rien n'est importe)`);
      } else if (rows[0].status === 'teste') {
        const served = (await this.releasedVersions(doc.pack)).filter((r) => r.status === 'publie' && !r.rollout).map((r) => r.version);
        const top = served.sort(compareSemver).at(-1);
        if (!top || compareSemver(doc.version, top) > 0) {
          this.logger.warn(`${doc.pack}@${doc.version} : source toujours proposee au studio (statut teste), non publiee ; version servie : ${top ?? 'aucune'}`);
        }
      }
    }

    // Fate of every new source BEFORE any comparison (revue v11 M3): older than a released version (ignored), behind a
    // studio publication (proposed), or candidate to publication. Candidates are then checked against the published
    // packs and the OTHER candidates only, until no new error appears: a source that fails is compared as absent (its
    // served version counts again), and every candidate it was hiding a conflict for fails in turn.
    type Fate = { kind: 'older'; newer: string } | { kind: 'studio'; byStudio: string[] } | { kind: 'errors'; list: string } | { kind: 'publish' };
    const fates = new Map<PackDoc, Fate>();
    for (const doc of fresh) {
      const released = await this.releasedVersions(doc.pack);
      const newer = released.filter((r) => compareSemver(r.version, doc.version) > 0).map((r) => r.version);
      const byStudio = released.filter((r) => r.status === 'publie' && r.published_by !== null).map((r) => (r.rollout ? `${r.version} (deploiement progressif)` : r.version));
      if (newer.length) fates.set(doc, { kind: 'older', newer: newer.sort(compareSemver).at(-1)! });
      else if (byStudio.length) fates.set(doc, { kind: 'studio', byStudio });
      else if (!Array.isArray(doc.objects) || !doc.objects.every((o) => typeof o === 'object' && o !== null && !Array.isArray(o))) {
        fates.set(doc, { kind: 'errors', list: 'objects : liste d objets attendue' });
      } else if (doc.level === 'pays' && doc.timezone !== undefined && !isTimeZone(doc.timezone)) {
        // Same rule as the studio (ENGINES.md §6): an unknown or non-canonical zone is never published at startup.
        fates.set(doc, { kind: 'errors', list: `timezone : fuseau IANA canonique attendu (${String(doc.timezone)})` });
      } else fates.set(doc, { kind: 'publish' });
    }
    for (let changed = true; changed; ) {
      changed = false;
      const publishing = fresh.filter((d) => fates.get(d)!.kind === 'publish');
      for (const doc of publishing) {
        let list: string;
        try {
          const issues = await this.filiereCheck(doc, { isNew: true, sources: publishing.filter((d) => d !== doc) });
          list = issues.errors.map((e) => `${e.path} : ${e.message}`).join(' ; ');
        } catch (e) {
          // A malformed source never stops the startup (revue v11 m2): kept out of service, journalled.
          list = `controle impossible : ${(e as Error).message}`;
        }
        if (list) {
          fates.set(doc, { kind: 'errors', list });
          changed = true;
        }
      }
    }

    let inserted = 0;
    for (const doc of fresh) {
      const fate = fates.get(doc)!;
      if (fate.kind === 'older') {
        this.logger.log(`${doc.pack}@${doc.version} : source plus ancienne que la version publiee (${fate.newer}) : ignoree`);
        continue;
      }
      await this.ds.transaction(async (m) => {
        let pack = await m.getRepository(ParamPack).findOne({ where: { code: doc.pack } });
        if (!pack) {
          pack = await m.getRepository(ParamPack).save(
            m.getRepository(ParamPack).create({
              code: doc.pack,
              level: doc.level,
              scope_ref: doc.level === 'pays' ? (doc.country ?? doc.pack.split('.')[1]) : doc.level === 'filiere' ? doc.pack.split('.')[1] : null,
              title: doc.pack,
              review_required: doc.level !== 'org',
            }),
          );
        }
        const proposed = (changelog: string) =>
          m.getRepository(ParamPackVersion).save(
            m.getRepository(ParamPackVersion).create({
              pack_id: pack!.id,
              version: doc.version,
              status: 'teste',
              content: doc as unknown as Record<string, unknown>,
              requires: doc.requires ?? {},
              changelog: changelog.slice(0, 4000),
            }),
          );
        if (fate.kind === 'errors') {
          // Same metadata checks as the studio (ENGINES.md §4.5): an error keeps the source out of service, never forced.
          await proposed(`Import depuis packages/params/packs, NON publie (controles de publication) : ${fate.list}`);
          this.logger.error(`${doc.pack}@${doc.version} : source NON publiee, controles de publication en erreur (statut teste) : ${fate.list}`);
          inserted++;
          return;
        }
        if (fate.kind === 'studio') {
          // A version published by the studio (complete or progressive rollout) is served: a deployment never undoes it
          // (ADR-007, revue v7 M-A). The source is only proposed to the studio (status teste, four-eyes publication).
          await proposed(`Import depuis packages/params/packs, non publie : ${fate.byStudio.join(', ')} publiee par le studio. A relire et publier au studio.`);
          this.logger.error(
            `${doc.pack}@${doc.version} : source NON publiee, version(s) publiee(s) par le studio servie(s) : ${fate.byStudio.join(', ')} ; proposee au studio (statut teste), a relire et publier`,
          );
          inserted++;
          return;
        }
        const served = await m.getRepository(ParamPackVersion).find({ where: { pack_id: pack.id, status: 'publie' } });
        // Only source imports so far: same rule as a full studio publication, journalled.
        const now = new Date();
        for (const old of served) {
          await m.getRepository(ParamPublication).save({ version_id: old.id, action: 'retire', reason: `source ${doc.pack}@${doc.version} publiee au demarrage` });
        }
        await m.getRepository(ParamPackVersion).update({ pack_id: pack.id, status: 'publie' }, { status: 'retire', retired_at: now });
        const { hash, signature } = this.keys.signPack(doc);
        const v = await m.getRepository(ParamPackVersion).save(
          m.getRepository(ParamPackVersion).create({
            pack_id: pack.id,
            version: doc.version,
            status: 'publie',
            content: doc as unknown as Record<string, unknown>,
            content_hash: hash,
            signature,
            requires: doc.requires ?? {},
            changelog: 'Import initial depuis packages/params/packs',
            published_at: now,
          }),
        );
        await m.getRepository(ParamPublication).save({ version_id: v.id, action: 'publish', reason: 'seed' });
        // Durable marker, run after listen (runPendingRecomputes), resumed if the process stops before the end.
        // First install of a pack (nothing served before): no recomputation, accepted limit documented in ADR-007
        // (revue v10 m-9: a new filiere/org pack redefining a disease or plan only applies at the next act).
        if (served.length) await this.scheduleRecompute(m, v.id, served.map((o) => o.content as unknown as PackDoc), doc);
        inserted++;
      });
    }
    if (inserted) this.invalidate();
    await this.checkDeploymentZone();
    return inserted;
  }

  /** `timezone` of the served country pack of [country] when it is a zone known to the runtime, else null. */
  async packTimezone(country: string | null | undefined): Promise<string | null> {
    const zone = (await this.countryPack(country))?.timezone;
    return isTimeZone(zone) ? zone : null;
  }

  /**
   * Time zone of the business dates of [country] (ENGINES.md §6): `timezone` of its served pack, else the deployment's
   * (deploymentZone). Callers: Q-PAR-SPEC-04.
   */
  async countryTimezone(country: string | null | undefined): Promise<string> {
    return (await this.packTimezone(country)) ?? deploymentZone();
  }

  /**
   * Deployment time zone once the packs are read (ENGINES.md §6): without TZ (outside production), the pack of
   * DEFAULT_COUNTRY, else UTC with a warning; a TZ different from that pack is an error in the journal.
   */
  async checkDeploymentZone(): Promise<void> {
    const country = config().defaultCountry;
    const packZone = country ? await this.packTimezone(country) : null;
    const tz = configuredTz();
    if (tz) {
      if (packZone && packZone !== tz) this.logger.error(`TZ=${tz} differe du fuseau du pack pays.${country} (${packZone}) : dates metier du deploiement et du pays decalees`);
      return;
    }
    setDeploymentZoneFromPack(packZone);
    if (packZone) this.logger.log(`TZ absente : fuseau du deploiement = ${packZone} (pack pays.${country})`);
    else this.logger.warn(`TZ absente et aucun fuseau dans le pack de DEFAULT_COUNTRY${country ? ` (${country})` : ''} : dates metier en UTC`);
  }

  /** Published or retired versions of a pack (status, rollout, published_by), for the fate of a source. */
  private async releasedVersions(code: string): Promise<Array<{ version: string; status: string; rollout: unknown; published_by: string | null }>> {
    return this.ds.query(
      `SELECT v.version, v.status, v.rollout, v.published_by FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id
        WHERE p.code = $1 AND v.status IN ('publie', 'retire')`,
      [code],
    );
  }

  async publishedPacks(): Promise<PublishedPack[]> {
    // Short TTL so that publications made by another instance are picked up.
    if (this.published && Date.now() - this.loadedAt < 30_000) return this.published;
    if (this.published) this.cache.clear();
    const rows: Array<ParamPackVersion & { level: string; scope_ref: string | null }> = await this.db.query(
      `SELECT v.*, p.level, p.scope_ref FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id
        WHERE v.status = 'publie' ORDER BY p.code, v.published_at`,
    );
    this.published = rows.map((r) => ({
      versionId: r.id,
      doc: r.content as unknown as PackDoc,
      level: r.level,
      scopeRef: r.scope_ref,
      hash: r.content_hash ?? '',
      signature: r.signature ?? '',
      rollout: r.rollout,
      syncVersion: Number(r.sync_version),
    }));
    this.loadedAt = Date.now();
    return this.published;
  }

  private bucket(farmId: string, pack: string): number {
    return parseInt(createHash('sha256').update(`${pack}:${farmId}`).digest('hex').slice(0, 8), 16) % 100;
  }

  /** Picks, for each pack code, the published version applicable to the farm (progressive rollout RG-PAR-07). */
  private pickVersions(all: PublishedPack[], farmId?: string): PublishedPack[] {
    const byCode = new Map<string, PublishedPack[]>();
    for (const p of all) byCode.set(p.doc.pack, [...(byCode.get(p.doc.pack) ?? []), p]);
    const out: PublishedPack[] = [];
    for (const versions of byCode.values()) {
      // Highest semver outside progressive rollout, as on the mobile (not the latest published_at).
      const base = versions.filter((v) => !v.rollout).reduce<PublishedPack | undefined>((best, v) => (!best || compareSemver(v.doc.version, best.doc.version) > 0 ? v : best), undefined);
      const rollouts = versions.filter((v) => v.rollout);
      let chosen = base;
      for (const r of rollouts) {
        const inPilot = farmId && (r.rollout!.farm_ids?.includes(farmId) || (r.rollout!.percent !== undefined && this.bucket(farmId, r.doc.pack) < r.rollout!.percent));
        if (inPilot || !base) chosen = r;
      }
      if (chosen) out.push(chosen);
    }
    return out;
  }

  async stackFor(farm: FarmLike): Promise<PublishedPack[]> {
    const picked = this.pickVersions(await this.publishedPacks(), farm.id);
    const docs = picked.map((p) => p.doc);
    const orgPacks = farm.organisation_id ? picked.filter((p) => p.level === 'org' && p.scopeRef === farm.organisation_id).map((p) => p.doc.pack) : [];
    const ordered = selectPacks(docs, farm, orgPacks);
    return ordered.map((d) => picked.find((p) => p.doc === d)!);
  }

  /**
   * Published country pack of [country] that applies when no farm is in context: the latest version
   * outside any progressive rollout (same choice as pickVersions without a farm). Null when none.
   */
  async countryPack(country: string | null | undefined): Promise<PackDoc | null> {
    if (!country) return null;
    const picked = this.pickVersions(await this.publishedPacks());
    return picked.find((p) => p.level === 'pays' && (p.doc.country ?? p.scopeRef) === country)?.doc ?? null;
  }

  /** Phone rules (`phone` block) of a country's published pack; null without pack or block: E.164 only. */
  async countryPhone(country: string | null | undefined): Promise<PackPhone | null> {
    const doc = await this.countryPack(country);
    // Same fallback as countryOfPhone (contre-revue v8 m-1): national numbers keep their calling code.
    return doc ? countryPhoneOf(doc) ?? (await this.lastPhoneBlock(doc.pack, doc.version)) : null;
  }

  /**
   * Country whose published pack's calling code prefixes an E.164 number (longest code wins), or null.
   * Two packs with the same code (refused by the studio, m6): the first by country code, with a warning.
   */
  async countryOfPhone(e164: string): Promise<string | null> {
    const picked = this.pickVersions(await this.publishedPacks()).filter((p) => p.level === 'pays');
    let best: { code: string; countries: string[] } | null = null;
    for (const p of picked) {
      const phone = countryPhoneOf(p.doc) ?? (await this.lastPhoneBlock(p.doc.pack, p.doc.version));
      const country = p.doc.country ?? p.scopeRef;
      if (!phone || !country || !e164.startsWith(`+${phone.calling_code}`)) continue;
      if (!best || phone.calling_code.length > best.code.length) best = { code: phone.calling_code, countries: [country] };
      else if (phone.calling_code.length === best.code.length && !best.countries.includes(country)) best.countries.push(country);
    }
    if (!best) return null;
    const countries = [...best.countries].sort();
    if (countries.length > 1) this.logger.warn(`indicatif +${best.code} porte par plusieurs packs pays (${countries.join(', ')}) : ${countries[0]} retenu`);
    return countries[0];
  }

  /**
   * Phone block of the highest published or retired version of a country pack that has a valid one, when the
   * served version has none (rollback to a version older than the block, publication without it): the calling
   * code of a country does not vanish with a pack version (contre-revue v7 B1). Logged as a warning.
   */
  private async lastPhoneBlock(pack: string, servedVersion: string): Promise<PackPhone | null> {
    const key = `${pack}@${servedVersion}`;
    const hit = this.phoneFallbacks.get(key);
    if (hit && hit.loadedAt === this.loadedAt) return hit.phone;
    const phone = await this.readLastPhoneBlock(pack, servedVersion);
    this.phoneFallbacks.set(key, { loadedAt: this.loadedAt, phone });
    return phone;
  }

  private async readLastPhoneBlock(pack: string, servedVersion: string): Promise<PackPhone | null> {
    const rows: Array<{ content: PackDoc }> = await this.db.query(
      `SELECT v.content FROM param_pack_versions v JOIN param_packs p ON p.id = v.pack_id WHERE p.code = $1 AND v.status IN ('publie', 'retire')`,
      [pack],
    );
    let best: { version: string; phone: PackPhone } | null = null;
    for (const r of rows) {
      if (r.content?.pack !== pack || !isPackVersion(r.content.version)) continue;
      const phone = countryPhoneOf(r.content);
      if (phone && (!best || compareSemver(r.content.version, best.version) > 0)) best = { version: r.content.version, phone };
    }
    if (best) this.logger.warn(`${pack}@${servedVersion} servi sans bloc phone : indicatif repris de ${pack}@${best.version}`);
    return best?.phone ?? null;
  }

  async farmOverrides(farmId: string): Promise<FarmSettingsOverrides | null> {
    const s = await RequestMemo.get(`overrides:${farmId}`, () => this.db.getRepository(FarmSettings).findOne({ where: { farm_id: farmId } }));
    return s && Object.keys(s.overrides ?? {}).length ? structuredClone(s.overrides) : null; // copy: the memoised row is shared inside one push
  }

  async resolve(farm: FarmLike, overrides?: FarmSettingsOverrides | null): Promise<Resolved> {
    return this.resolveStack(await this.stackFor(farm), overrides);
  }

  private resolveStack(stack: PublishedPack[], overrides?: FarmSettingsOverrides | null): Resolved {
    const key = `${stack.map((p) => `${p.doc.pack}@${p.doc.version}`).join('+')}|${JSON.stringify(overrides ?? null)}`;
    const hit = this.cache.get(key);
    if (hit) return hit;
    const r = resolvePacks(
      stack.map((p) => p.doc),
      overrides ?? null,
    );
    if (this.cache.size > 500) this.cache.clear();
    this.cache.set(key, r);
    return r;
  }

  async resolveFarm(farm: Farm): Promise<Resolved> {
    return this.resolve(farm, await this.farmOverrides(farm.id));
  }

  /**
   * Publication checks of a filiere pack's metadata (ENGINES.md §4.5), shared by the studio and ensureSourcePacks.
   * [sources] = other sources of the same startup (they replace the served version of their pack in the comparison).
   * Reads the served versions (outside rollouts) and the usage counts through [m] (inside a transaction) or the pool.
   */
  async filiereCheck(doc: PackDoc, opts: { isNew: boolean; sources?: PackDoc[]; m?: EntityManager }): Promise<FiliereIssues> {
    const empty = { isNew: opts.isNew, served: null, others: [], speciesProfiles: [], diseases: [], farmsByAlias: {}, subjectsByType: {} };
    if (doc.level !== 'filiere') return filiereMetadataIssues(doc, empty);
    const q = (sql: string) => (opts.m ?? this.db).query(sql);
    const rows: Array<{ content: PackDoc }> = await q(`SELECT v.content FROM param_pack_versions v WHERE v.status = 'publie' AND v.rollout IS NULL`);
    const served = latestByCode(rows.map((r) => r.content).filter((d) => d && typeof d.pack === 'string' && isPackVersion(d.version)));
    const sources = (opts.sources ?? []).filter((d) => d.pack !== doc.pack);
    const current = [...served.filter((d) => d.pack !== doc.pack && !sources.some((x) => x.pack === d.pack)), ...sources];
    const before = served.find((d) => d.pack === doc.pack) ?? null;
    // Species and diseases of the STACK (revue v11 m4): present in the resolution of the stack without farm of every
    // served country (globals, every filiere with the candidate, the country pack); no country pack: globals + filieres.
    const withDoc = [...current, doc];
    const countries = withDoc.filter((d) => d.level === 'pays');
    const stacks = (countries.length ? countries : [null]).map((c) => [
      ...withDoc.filter((d) => d.level === 'global').sort((a, b) => compareCode(a.pack, b.pack)),
      ...withDoc.filter((d) => d.level === 'filiere').sort((a, b) => compareCode(a.pack, b.pack)),
      ...(c ? [c] : []),
    ]);
    const resolvedStacks = stacks.map((st) => resolvePacks(st));
    const codes = (kind: string) => {
      const per = resolvedStacks.map((r) => new Set(objectsOfKind(r, kind).map((o) => o.code)));
      return [...per[0]].filter((c) => per.every((set) => set.has(c)));
    };
    const farmsByAlias: Record<string, number> = {};
    for (const r of (await q(`SELECT speculations, count(*)::int AS n FROM farms WHERE deleted_at IS NULL GROUP BY speculations`)) as Array<{ speculations: string[] | null; n: number }>) {
      for (const a of new Set((r.speculations ?? []).map(normalise))) farmsByAlias[a] = (farmsByAlias[a] ?? 0) + r.n;
    }
    const subjectsByType: Record<string, number> = {};
    if (before) {
      const was = computeEntities([before], null).entities;
      const now = computeEntities([doc], null).entities;
      const availableBefore = [...current, before];
      const availableAfter = [...current, doc];
      // One resolution per group of farms (country, speculations) and side, shared by the entity types (revue v11 m5).
      const resolutions = new Map<string, { before: ReturnType<typeof resolvePacks>; after: ReturnType<typeof resolvePacks> }>();
      const resolutionsOf = (g: { country: string | null; speculations: string[] | null }) => {
        const key = JSON.stringify([g.country, g.speculations]);
        let hit = resolutions.get(key);
        if (!hit) {
          hit = { before: resolvePacks(selectPacks(availableBefore, g)), after: resolvePacks(selectPacks(availableAfter, g)) };
          resolutions.set(key, hit);
        }
        return hit;
      };
      for (const type of ENTITY_TYPES.filter((t) => was[t] && now[t]?.species !== was[t].species)) {
        const groups: Array<{ country: string | null; speculations: string[] | null; n: number }> = await q(
          `SELECT f.country, f.speculations, count(*)::int AS n FROM ${SUBJECT_TABLES[type]} s JOIN farms f ON f.id = s.farm_id
            WHERE s.deleted_at IS NULL AND f.deleted_at IS NULL GROUP BY f.country, f.speculations`,
        );
        let n = 0;
        for (const g of groups) {
          const r = resolutionsOf(g);
          const mine = (res: ReturnType<typeof resolvePacks>, available: PackDoc[]) => entityOf(type, g, res, available)?.pack?.startsWith(`${doc.pack}@`) ?? false;
          if (mine(r.before, availableBefore) || mine(r.after, availableAfter)) n += g.n;
        }
        subjectsByType[type] = n;
      }
    }
    return filiereMetadataIssues(doc, {
      isNew: opts.isNew,
      served: before,
      others: current.filter((d) => d.level === 'filiere'),
      speciesProfiles: codes('species_profile'),
      diseases: codes('disease'),
      farmsByAlias,
      subjectsByType,
    });
  }

  /**
   * Alias index of the filiere packs (ENGINES.md §4.1): versions chosen for [farm] (progressive rollouts
   * included), or, without a farm, the versions served outside any rollout (stack without farm).
   */
  /**
   * Values of [values] refused as farm speculations (ENGINES.md §4.1, revue v11 M2), as given: only the values ADDED to
   * [stored] are checked, both sides normalised (a stored value is never refused, so an offline modification of an
   * old farm is kept). Accepted: an alias of the served filiere packs, the code of a species_profile of the stack
   * without farm of [country], or an activity (ACTIVITY_SPECULATIONS, Q-PAR-SPEC-03).
   */
  async unknownSpeculations(values: string[], country: string | null | undefined, stored: string[] | null = []): Promise<string[]> {
    const kept = new Set((stored ?? []).map(normalise));
    const added = values.filter((v) => !kept.has(normalise(v)));
    if (!added.length) return [];
    const index = await this.speculationIndex();
    const profiles = country ? new Set(objectsOfKind(await this.resolveBase(country), 'species_profile').map((o) => o.code)) : new Set<string>();
    return added.filter((v) => {
      const n = normalise(v);
      return !index.aliases[n] && !profiles.has(n) && !ACTIVITY_SPECULATIONS.includes(n);
    });
  }

  /**
   * Refusal message of [unknown] speculations, built from the data (no table): canonical aliases of the served
   * filiere packs, species_profile codes of the stack without farm of [country], activities.
   */
  async speculationError(unknown: string[], country: string | null | undefined): Promise<string> {
    return speculationMessage(unknown, await this.acceptedSpeculations(country));
  }

  /** Accepted values for a new speculation (canonical aliases, species_profile codes of the stack, activities), from the data. */
  async acceptedSpeculations(country: string | null | undefined): Promise<string[]> {
    const index = await this.speculationIndex();
    const profiles = country ? objectsOfKind(await this.resolveBase(country), 'species_profile').map((o) => o.code) : [];
    return [...new Set([...Object.keys(index.canonical).sort(compareCode).map((p) => index.canonical[p]), ...profiles, ...ACTIVITY_SPECULATIONS])];
  }

  async speculationIndex(farm?: FarmLike | null): Promise<SpeculationIndex> {
    return speculationIndex(this.pickVersions(await this.publishedPacks(), farm?.id).filter((p) => p.level === 'filiere').map((p) => p.doc));
  }

  /**
   * Species (and validity rule) of an entity [type] for [farm] (ENGINES.md §4.3): the farm's resolution, the
   * fallback filieres (type without species column), the first speculation that is a species_profile; else null.
   * [resolved] = the farm's resolution when the caller already has it. The caller tries a provided column first.
   */
  async entityOf(type: string, farm: FarmLike, resolved?: Resolved): Promise<EntityOf> {
    const r = resolved ?? (await this.resolve(farm, farm.id ? await this.farmOverrides(farm.id) : null));
    const available = this.pickVersions(await this.publishedPacks(), farm.id).map((p) => p.doc);
    return entityOf(type, farm, r, available);
  }

  /** param_version recorded for a subject whose entity is [entity] (RG-PAR-03, ENGINES.md §4.3): fallback pack appended. */
  subjectParamVersion(resolved: Resolved, entity: EntityOf): string {
    return subjectParamVersion(resolved.param_version, entity);
  }

  /** Effective aliases of [speculation] among the packs served without farm (organisation filters, ENGINES.md §4.1). */
  async aliasesOf(speculation: string): Promise<string[]> {
    return aliasesOf(speculation, await this.speculationIndex());
  }

  /** Aliases of the served filiere packs one of whose entities carries one of [species] (declared or implicit). */
  async speculationsForSpecies(species: string[]): Promise<string[]> {
    const filieres = this.pickVersions(await this.publishedPacks()).filter((p) => p.level === 'filiere').map((p) => p.doc);
    return speculationsForSpecies(species, filieres);
  }

  /** Population of the organisation coverage map (ENGINES.md §4.1): depends on the disease only; null = every farm. */
  async coverageSpeculations(species: string[]): Promise<string[] | null> {
    const filieres = this.pickVersions(await this.publishedPacks()).filter((p) => p.level === 'filiere').map((p) => p.doc);
    return coverageSpeculations(species, filieres);
  }

  /** Default disease of an organisation dashboard (ENGINES.md §4.1); null when none (caller: 422 fields.disease). */
  async defaultDisease(speculation: string | null | undefined, country: string, organisationId?: string | null): Promise<string | null> {
    const stack = await this.baseStack(country, organisationId);
    const filieres = this.pickVersions(await this.publishedPacks()).filter((p) => p.level === 'filiere').map((p) => p.doc);
    return defaultDisease(speculation, this.resolveStack(stack), filieres);
  }

  /**
   * Stack used when no farm is in context (Q-PAR-PHONE-03): every published global pack, then EVERY
   * published filière pack (ordered by pack code), then the country pack of [country], then the
   * organisation pack of [organisationId] if any. The code names no species and no country: the
   * country is mandatory (422 when empty) and comes from the caller's context (see contextCountry).
   * Versions are chosen as without a farm: latest outside any progressive rollout.
   */
  async baseStack(country: string, organisationId?: string | null): Promise<PublishedPack[]> {
    if (!country) throw Errors.validation({ country: 'pays obligatoire pour résoudre les paramètres sans exploitation' });
    const picked = this.pickVersions(await this.publishedPacks());
    const levelOf = (level: string) => picked.filter((p) => p.level === level).sort((a, b) => (a.doc.pack < b.doc.pack ? -1 : 1)); // one picked version per pack code
    return [
      ...levelOf('global'),
      ...levelOf('filiere'),
      ...picked.filter((p) => p.level === 'pays' && (p.doc.country ?? p.scopeRef) === country),
      ...(organisationId ? picked.filter((p) => p.level === 'org' && p.scopeRef === organisationId) : []),
    ];
  }

  /** Resolution without farm: see baseStack. */
  async resolveBase(country: string, organisationId?: string | null): Promise<Resolved> {
    return this.resolveStack(await this.baseStack(country, organisationId));
  }

  /** Country of an account (users.country), or null when unknown. */
  async userCountry(userId: string): Promise<string | null> {
    const rows: Array<{ country: string | null }> = await this.db.query(`SELECT country FROM users WHERE id = $1`, [userId]);
    return rows[0]?.country || null;
  }

  /**
   * Country of a request without farm: the explicit one (query parameter), else the account's country
   * (users.country), else the deployment's DEFAULT_COUNTRY; 422 when none is known. Never a coded country.
   */
  async contextCountry(opts: { explicit?: string | null; userId?: string | null }): Promise<string> {
    const country = opts.explicit || (opts.userId ? await this.userCountry(opts.userId) : null) || config().defaultCountry;
    if (!country) throw Errors.validation({ country: 'obligatoire (pays du compte, paramètre country ou DEFAULT_COUNTRY dans la configuration)' });
    return country;
  }

  // ---- Typed accessors ------------------------------------------------------------------

  diseases(r: Resolved): Record<string, DiseaseInfo & Record<string, unknown>> {
    const out: Record<string, DiseaseInfo & Record<string, unknown>> = {};
    for (const d of objectsOfKind<DiseaseInfo & Record<string, unknown>>(r, 'disease')) out[d.code] = d;
    return out;
  }

  /** Every resolved plan, retired ones included (ADR-007: a retired plan stays readable for the history). */
  plans(r: Resolved): PlanInfo[] {
    return objectsOfKind<PlanInfo>(r, 'plan').sort((a, b) => a.rank - b.rank);
  }

  /** Plans that can be offered or granted: those not marked `retired` in the packs (ADR-018, m-4). */
  offeredPlans(r: Resolved): PlanInfo[] {
    return this.plans(r).filter((p) => p.retired !== true);
  }

  /**
   * The trial of the resolved stack (object `trial`, ADR-018, D-11) with its effective rights: features of the reference
   * plan minus `exclude_features`, quotas of the plan replaced by those of the trial (counted over the whole trial,
   * `quota_period: essai`). null when the packs declare no trial, when the reference plan is unknown or retired (never a
   * right on a retired plan), when the duration is outside 1-30, or when the stack holds several trials (refused by the
   * studio). Every null of a declared trial is logged as an error, never guessed.
   */
  trial(r: Resolved): TrialInfo | null {
    const all = objectsOfKind<ParamObject>(r, 'trial');
    if (all.length > 1) {
      this.logger.error(`plusieurs objets trial dans la pile ${r.param_version} (${all.map((t) => t.code).sort().join(', ')}) : aucun essai`);
      return null;
    }
    const t = all[0];
    if (!t) return null;
    // A trial declared but unusable is a pack error: logged (revue m-2), never guessed.
    const refuse = (why: string): null => {
      this.logger.error(`essai ${t.code} de la pile ${r.param_version} : ${why} : aucun essai`);
      return null;
    };
    const known = typeof t.plan === 'string' ? this.plans(r).find((p) => p.code === t.plan) : undefined;
    if (!known) return refuse(`formule de référence ${String(t.plan)} inconnue`);
    if (known.retired === true) return refuse(`formule de référence ${known.code} retirée`);
    const plan = known;
    if (!Number.isInteger(t.duration_days) || (t.duration_days as number) < 1 || (t.duration_days as number) > 30) {
      return refuse(`durée ${String(t.duration_days)} hors 1-30 jours`);
    }
    const exclude = Array.isArray(t.exclude_features) ? (t.exclude_features as string[]) : [];
    const own = (t.quotas ?? {}) as Record<string, number>;
    return {
      code: t.code,
      plan: plan.code,
      duration_days: t.duration_days as number,
      quota_period: 'essai',
      features: plan.features.filter((f) => !exclude.includes(f)),
      quotas: { ...plan.quotas, ...own },
      notices_days_before_end: Array.isArray(t.notices_days_before_end) ? (t.notices_days_before_end as number[]) : [],
      label_key: typeof t.label_key === 'string' ? t.label_key : null,
    };
  }

  /**
   * The entitlement policy of the resolved stack (object `entitlement_policy`, ADR-018): replay window, actions permitted
   * in read-only mode (restricted to the closed list known to the engine) and grace of a paid subscription (RG-ABO-01).
   * An absent or invalid value counts as 0 (no window, no grace) and an absent policy gives null: nothing is invented in
   * the code; global.core carries every value. Several policies (first code kept) and a value brought to 0 are logged.
   */
  entitlementPolicy(r: Resolved): EntitlementPolicyInfo | null {
    const all = objectsOfKind<ParamObject>(r, 'entitlement_policy').sort((a, b) => compareCode(a.code, b.code));
    const p = all[0];
    if (!p) return null;
    // Pack errors (refused by the studio) are logged (revue m-2): several policies, a value brought to 0.
    if (all.length > 1) {
      this.logger.error(`plusieurs objets entitlement_policy dans la pile ${r.param_version} (${all.map((x) => x.code).join(', ')}) : ${p.code} retenue`);
    }
    const int = (field: 'sync_drain_hours' | 'grace_days', max: number): number => {
      const v = p[field];
      if (Number.isInteger(v) && (v as number) >= 0 && (v as number) <= max) return v as number;
      this.logger.error(`politique ${p.code} de la pile ${r.param_version} : ${field} ${String(v)} hors 0-${max}, compté 0`);
      return 0;
    };
    const actions = Array.isArray(p.read_only_allowed_actions) ? p.read_only_allowed_actions : [];
    return {
      code: p.code,
      sync_drain_hours: int('sync_drain_hours', 168),
      read_only_allowed_actions: READ_ONLY_ACTIONS.filter((a) => actions.includes(a)),
      grace_days: int('grace_days', 60),
    };
  }

  form(r: Resolved, appliesTo: string, species?: string | null): FormDef | undefined {
    const forms = objectsOfKind<FormDef>(r, 'form').filter((f) => f.applies_to === appliesTo);
    return forms.find((f) => !species || !f.species || f.species === species) ?? undefined;
  }

  protocols(r: Resolved, species: string, productionType?: string | null): Protocol[] {
    return objectsOfKind<Protocol>(r, 'vaccination_protocol').filter(
      (p) => p.species === species && (!p.production_type || !productionType || p.production_type === productionType),
    );
  }

  alertRules(r: Resolved, source: string): Array<ParamObject & { when: string; severity: string; params?: Record<string, unknown> }> {
    return objectsOfKind<ParamObject & { when: string; severity: string; params?: Record<string, unknown>; source?: string }>(r, 'alert_rule').filter(
      (a) => a.source === source,
    );
  }

  reminderPlan(r: Resolved): ReminderPlan | undefined {
    return objectsOfKind<ReminderPlan>(r, 'reminder_plan')[0];
  }

  template(r: Resolved, code: string, channel: string, lang: string): string | undefined {
    const t =
      r.objects[`message_template:${code}:${channel}:${lang}`] ?? r.objects[`message_template:${code}:${channel}:fr`];
    return t?.text as string | undefined;
  }

  /** E-mail template of the packs (channel `email`): subject and text in [lang], else in French (ADR-018, signup and trial notices). */
  emailTemplate(r: Resolved, code: string, lang: string): { subject: string; text: string } | undefined {
    const t = r.objects[`message_template:${code}:email:${lang}`] ?? r.objects[`message_template:${code}:email:fr`];
    return t && typeof t.subject === 'string' && typeof t.text === 'string' ? { subject: t.subject, text: t.text } : undefined;
  }

  label(r: Resolved, code: string | null | undefined, lang = 'fr'): string {
    if (!code) return '';
    return r.i18n[lang]?.[code] ?? r.i18n.fr?.[code] ?? code;
  }

  get<T = ParamObject>(r: Resolved, kind: string, code: string): T | undefined {
    return getObject<T>(r, kind, code);
  }

  /**
   * Manifest of the packs applicable to a farm: its stack, plus the filiere packs that provide the fallback entity
   * of a type without species column absent from its stack (ENGINES.md §4.3), so that the phone computes the same.
   */
  async manifest(farm: FarmLike): Promise<PackManifestEntry[]> {
    const stack = await this.stackFor(farm);
    const picked = this.pickVersions(await this.publishedPacks(), farm.id);
    const resolved = this.resolveStack(stack);
    const fallback = computeEntities(latestByCode(picked.map((p) => p.doc), 'filiere'), resolved).entities;
    const extra: PublishedPack[] = [];
    for (const type of ENTITY_TYPES) {
      if (SPECIES_COLUMN_TYPES.includes(type) || resolved.entities[type] || !fallback[type]) continue;
      const p = picked.find((x) => `${x.doc.pack}@${x.doc.version}` === fallback[type].pack);
      if (p && !stack.includes(p) && !extra.includes(p)) extra.push(p);
    }
    return this.manifestOf([...stack, ...extra]);
  }

  /** Manifest of the base stack of a country (no farm in context, see baseStack). */
  async baseManifest(country: string): Promise<PackManifestEntry[]> {
    return this.manifestOf(await this.baseStack(country));
  }

  private manifestOf(stack: PublishedPack[]): PackManifestEntry[] {
    return stack.map((p) => ({
      pack: p.doc.pack,
      version: p.doc.version,
      level: p.level,
      hash: p.hash,
      signature: p.signature,
      sync_version: p.syncVersion,
    }));
  }
}
