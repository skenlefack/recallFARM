import { Injectable, Logger } from '@nestjs/common';
import { dbOf } from '../common/tx-context';
import { randomInt, randomUUID } from 'crypto';
import { DataSource, EntityManager, In, QueryFailedError } from 'typeorm';
import { AppError } from '../common/errors';
import { isInfrastructureError } from '../common/infra-errors';
import { EntitlementsService } from '../billing/entitlements.service';
import { addDays, daysBetween, todayIn } from '../common/dates';
import { Farm, HealthEvent, Reminder } from '../database/entities';
import {
  ComputedReminder, computeManualReminders, computeProtocolReminders, notificationPlan, protocolIssues, timing,
} from '../params/engine/reminders';
import { Resolved } from '../params/engine/types';
import { ParamsService } from '../params/params.service';
import { todayOfFarm } from './date-tolerance';
import { SubjectInfo, SubjectsService } from './subjects.service';

export const OPEN_STATUSES = ['a_venir', 'envoye'];

/** Materialises the reminder engine output (ENGINES.md §2) into the `reminders` table. */
@Injectable()
export class RemindersService {
  private readonly logger = new Logger(RemindersService.name);
  /** Farm + protocol + issues already warned about (one line per farm and protocol, not one per recompute). Bounded. */
  private readonly warned = new Set<string>();
  private get db() {
    return dbOf(this.ds);
  }

  constructor(
    private readonly ds: DataSource,
    private readonly params: ParamsService,
    private readonly subjects: SubjectsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  /** Engine output for a subject (pure computation, nothing persisted). */
  /**
   * [skipped] (out): codes of the protocols the engine failed on unexpectedly (logged `error`, protocol skipped, the others computed):
   * `recompute` leaves their open reminders as they are instead of closing them as « hors protocole » (Q-PAR-WF-08 (3)).
   */
  async compute(subject: SubjectInfo, farm: Farm, today = todayIn(), resolved?: Resolved, known?: HealthEvent[], skipped?: Set<string>): Promise<ComputedReminder[]> {
    const r = resolved ?? (await this.params.resolveFarm(farm));
    const diseases = this.params.diseases(r);
    const events = known ?? (await this.db.getRepository(HealthEvent).find({ where: { subject_type: subject.type, subject_id: subject.id } }));
    const engineEvents = events.map((e) => ({ protocol_step: e.protocol_step, disease: e.disease, event_date: e.event_date, next_due: e.next_due }));
    const engineSubject = { type: subject.type, start_date: subject.start_date, birth_date: subject.birth_date, created_at: subject.created_date };
    const out: ComputedReminder[] = [];
    for (const p of this.params.protocols(r, subject.species, subject.production_type)) {
      this.warnIssues(farm.id, p);
      try {
        out.push(...computeProtocolReminders(p, engineSubject, engineEvents, today, diseases));
      } catch (e) {
        // One protocol in error never takes the others down. Identifiers and the error type only: no personal data.
        skipped?.add(p.code);
        this.logger.error(`recalcul des rappels : protocole ${String(p.code).slice(0, 60)} saute (ferme ${farm.id}, sujet ${subject.type}/${subject.id}) : ${(e as Error)?.name ?? 'Error'}`);
      }
    }
    out.push(...computeManualReminders(engineEvents, today, diseases));
    return out;
  }

  /** `warn` once per farm and protocol while its invalid elements (rule 8) do not change; no personal data (codes of the pack, fields). */
  private warnIssues(farmId: string, protocol: unknown): void {
    const issues = protocolIssues(protocol);
    if (!issues.length) return;
    const text = issues.slice(0, 20).map((i) => `${String(i.step ?? '-').slice(0, 40)}.${i.field}`).join(', ');
    const key = `${farmId}|${issues[0].protocol}|${text}`;
    if (this.warned.has(key)) return;
    if (this.warned.size > 5000) this.warned.clear();
    this.warned.add(key);
    this.logger.warn(`reglage de protocole invalide, element ignore : ferme ${farmId}, protocole ${String(issues[0].protocol).slice(0, 60)} (${issues.length}) : ${text}`);
  }

  /** Source of the 4-digit short codes; replaceable in tests (deterministic round-trip counts). */
  randomCode: () => number = () => randomInt(1000, 10000);

  private async shortCode(m: EntityManager, ownerId: string): Promise<string> {
    for (let i = 0; i < 20; i++) {
      const code = String(this.randomCode());
      const rows = await m.query(
        `SELECT 1 FROM reminders r JOIN farms f ON f.id = r.farm_id
          WHERE f.owner_id = $1 AND r.short_code = $2 AND r.status IN ('a_venir','envoye') LIMIT 1`,
        [ownerId, code],
      );
      if (!rows.length) return code;
    }
    return String(randomInt(10000, 100000));
  }

  /** Recomputes and upserts open reminders for one subject. Returns the open reminders. */
  /**
   * [opts.subject] / [opts.farm]: what the caller has just read in the same transaction (the sync push: spares two lookups).
   * [opts.open] = false: the open reminders are not read back at the end (the sync push does not return them).
   */
  async recompute(
    subjectType: string,
    subjectId: string,
    opts: { today?: string; manager?: EntityManager; speciesCache?: Map<string, string | null>; subject?: SubjectInfo; farm?: Farm; open?: boolean; tolerant?: boolean } = {},
  ): Promise<Reminder[]> {
    if (!opts.tolerant) return this.recomputeNow(subjectType, subjectId, opts);
    try {
      return await this.recomputeNow(subjectType, subjectId, opts);
    } catch (e) {
      // A device write (sync push, USSD): an unexpected failure of the recomputation never rejects the act (Q-PAR-WF-08 (3), RG-SYN-01).
      // A business error, a database error (the transaction is no longer usable) and an infrastructure failure keep their course.
      if (e instanceof AppError || e instanceof QueryFailedError || isInfrastructureError(e)) throw e;
      this.logger.error(`recalcul des rappels en echec, sujet ${subjectType}/${subjectId} en recompute_pending : ${(e as Error)?.name ?? 'Error'}`);
      await (opts.manager ?? this.db).query(
        `INSERT INTO reminder_recompute_pending (subject_type, subject_id, farm_id, last_error) VALUES ($1, $2, $3, $4)
         ON CONFLICT (subject_type, subject_id) DO UPDATE SET attempts = reminder_recompute_pending.attempts + 1, last_error = EXCLUDED.last_error`,
        [subjectType, subjectId, opts.farm?.id ?? opts.subject?.farm_id ?? null, ((e as Error)?.name ?? 'Error').slice(0, 80)],
      );
      return [];
    }
  }

  /**
   * Recomputes the subjects left in `recompute_pending` (oldest first, [limit] at a time), removes the marker of those that succeed;
   * a failing one stays (attempts + 1). Background job, after listen (bootstrap.startBackgroundJobs). Returns the number settled.
   */
  async retryPendingRecomputes(limit = 200): Promise<number> {
    const rows: Array<{ subject_type: string; subject_id: string }> = await this.db.query(
      `SELECT subject_type, subject_id FROM reminder_recompute_pending ORDER BY since LIMIT $1`,
      [limit],
    );
    let settled = 0;
    for (const r of rows) {
      try {
        await this.recomputeNow(r.subject_type, r.subject_id, {});
        await this.db.query(`DELETE FROM reminder_recompute_pending WHERE subject_type = $1 AND subject_id = $2`, [r.subject_type, r.subject_id]);
        settled++;
      } catch (e) {
        this.logger.error(`recompute_pending : ${r.subject_type}/${r.subject_id} toujours en echec : ${(e as Error)?.name ?? 'Error'}`);
        await this.db.query(`UPDATE reminder_recompute_pending SET attempts = attempts + 1, last_error = $3 WHERE subject_type = $1 AND subject_id = $2`, [r.subject_type, r.subject_id, ((e as Error)?.name ?? 'Error').slice(0, 80)]);
      }
    }
    return settled;
  }

  private async recomputeNow(
    subjectType: string,
    subjectId: string,
    opts: { today?: string; manager?: EntityManager; speciesCache?: Map<string, string | null>; subject?: SubjectInfo; farm?: Farm; open?: boolean },
  ): Promise<Reminder[]> {
    const m = opts.manager ?? this.db;
    const subject = opts.subject ?? (await this.subjects.load(subjectType, subjectId, { withDeleted: true, speciesCache: opts.speciesCache }));
    const repo = m.getRepository(Reminder);
    const farm = opts.farm ?? (await m.getRepository(Farm).findOne({ where: { id: subject.farm_id }, withDeleted: true }));
    if (!farm) return [];
    const today = opts.today ?? (await todayOfFarm(this.params, farm));
    const existing = await repo.find({ where: { subject_type: subject.type, subject_id: subject.id, status: In(OPEN_STATUSES) } });
    if ((subject.entity as { deleted_at?: Date | null }).deleted_at || (subject.entity as { status?: string }).status === 'terminee') {
      for (const e of existing) {
        e.status = 'clos';
        e.cancel_reason = 'sujet retiré';
      }
      await repo.save(existing);
      return [];
    }
    const resolved = await this.params.resolveFarm(farm);
    const events = await m.getRepository(HealthEvent).find({ where: { subject_type: subject.type, subject_id: subject.id } });
    const skipped = new Set<string>();
    const computed = await this.compute(subject, farm, today, resolved, events, skipped);
    // Entitlements only serve the notification plan of the computed reminders: not read when there is none.
    const ent = computed.length ? await this.entitlements.forFarm(farm) : null;
    const plan = this.params.reminderPlan(resolved);
    const byStep = new Map(existing.map((e) => [e.step ?? '', e]));
    const keep = new Set<string>();
    const toSave: Reminder[] = [];

    for (const c of computed) {
      const channelPlan = plan && ent ? notificationPlan(plan, c.due_date, ent.features) : [];
      const cur = byStep.get(c.step);
      if (cur && cur.due_date !== c.due_date) {
        // Same step with a new date (recurrence moved by a new act): close the old occurrence.
        const doneAct = events.find((e) => e.disease === c.disease && e.event_date >= addDays(cur.due_date, -30));
        if (doneAct) {
          cur.status = 'confirme';
          cur.confirmed_at = cur.confirmed_at ?? new Date();
          cur.health_event_id = cur.health_event_id ?? doneAct.id;
          cur.confirmed_via = cur.confirmed_via ?? 'acte';
          await repo.save(cur);
          byStep.delete(c.step);
        }
      }
      const target = byStep.get(c.step);
      if (target) {
        keep.add(target.id);
        target.due_date = c.due_date;
        target.priority = c.priority;
        target.kind = c.kind;
        target.disease = c.disease;
        target.protocol_code = c.protocol ?? null;
        target.channel_plan = channelPlan;
        target.subject_ref = subject.label;
        target.param_version = resolved.param_version;
        toSave.push(target);
      } else {
        const r = repo.create({
          id: randomUUID(),
          farm_id: farm.id,
          source_type: 'health_event',
          subject_type: subject.type,
          subject_id: subject.id,
          subject_ref: subject.label,
          protocol_code: c.protocol ?? null,
          step: c.step,
          disease: c.disease,
          kind: c.kind,
          due_date: c.due_date,
          priority: c.priority,
          status: 'a_venir',
          channel_plan: channelPlan,
          short_code: await this.shortCode(m, farm.owner_id),
          param_version: resolved.param_version,
        });
        toSave.push(r);
      }
    }
    for (const e of existing) {
      if (keep.has(e.id) || !byStep.has(e.step ?? '')) continue;
      if (e.protocol_code && skipped.has(e.protocol_code)) continue; // protocol in error: its open reminders stay as they are
      const done = events.find((ev) => ev.protocol_step === e.step || (e.kind !== 'protocole' && ev.disease === e.disease && ev.event_date >= addDays(e.due_date, -30)));
      if (done) {
        e.status = 'confirme';
        e.confirmed_at = e.confirmed_at ?? new Date();
        e.health_event_id = e.health_event_id ?? done.id;
        e.confirmed_via = e.confirmed_via ?? 'acte';
      } else {
        e.status = 'clos';
        e.cancel_reason = 'hors protocole';
      }
      toSave.push(e);
    }
    // Save closed rows before inserting new ones (partial unique index on open steps).
    const closing = toSave.filter((r) => !OPEN_STATUSES.includes(r.status));
    const open = toSave.filter((r) => OPEN_STATUSES.includes(r.status));
    if (closing.length) await repo.save(closing);
    if (open.length) await repo.save(open);
    if (opts.open === false) return [];
    return repo.find({ where: { subject_type: subject.type, subject_id: subject.id, status: In(OPEN_STATUSES) }, order: { due_date: 'ASC' } });
  }

  serialize(r: Reminder, today = todayIn()) {
    const open = OPEN_STATUSES.includes(r.status);
    return {
      id: r.id,
      farm_id: r.farm_id,
      source_type: r.source_type,
      subject_type: r.subject_type,
      subject_id: r.subject_id,
      subject_ref: r.subject_ref,
      protocol_code: r.protocol_code,
      step: r.step,
      protocol_step: r.kind === 'protocole' ? r.step : null,
      disease: r.disease,
      kind: r.kind,
      due_date: r.due_date,
      days_until: daysBetween(today, r.due_date),
      status: r.status,
      timing: open ? timing(r.due_date, today) : null,
      priority: r.priority,
      short_code: r.short_code,
      channel_plan: r.channel_plan,
      sent_at: r.sent_at,
      confirmed_at: r.confirmed_at,
      confirmed_via: r.confirmed_via,
      snoozed_until: r.snoozed_until,
      cancel_reason: r.cancel_reason,
      health_event_id: r.health_event_id,
      param_version: r.param_version,
      created_at: r.created_at,
      updated_at: r.updated_at,
      sync_version: Number(r.sync_version),
    };
  }
}
