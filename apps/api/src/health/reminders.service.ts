import { Injectable, Logger } from '@nestjs/common';
import { dbOf, TxContext } from '../common/tx-context';
import { randomInt, randomUUID } from 'crypto';
import { DataSource, EntityManager, In, QueryFailedError } from 'typeorm';
import { AppError } from '../common/errors';
import { config } from '../config';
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
  /** Subjects this instance put in `reminder_recompute_pending` (bounded), with the `marked_at` it wrote: the only markers a sync recomputation deletes on success, and only that very version. */
  private readonly markedHere = new Map<string, string>();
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
    if (!opts.tolerant) {
      // The committed version of the marker, read BEFORE the acts: only that version is deleted afterwards (revue v9 M1). A push that
      // rewrites the marker meanwhile (an act this recomputation did not see) changes `marked_at`, so its marker survives. No clock involved.
      const seen = await this.readMark(subjectType, subjectId, opts.manager);
      const r = await this.recomputeNow(subjectType, subjectId, opts);
      if (seen) await this.clearPending(subjectType, subjectId, seen, opts.manager);
      return r;
    }
    try {
      const r = await this.recomputeNow(subjectType, subjectId, opts);
      // The sync push has a budget of SQL round trips per change: it deletes only the marker version this instance wrote (no read); any other
      // one is settled by the periodic retry (10 min), which recomputes the subject anyway.
      const mine = this.markedHere.get(`${subjectType}/${subjectId}`);
      if (mine) {
        this.markedHere.delete(`${subjectType}/${subjectId}`);
        await this.clearPending(subjectType, subjectId, mine, opts.manager);
      }
      return r;
    } catch (e) {
      // A device write (sync push, USSD): an unexpected failure of the recomputation never rejects the act (Q-PAR-WF-08 (3), RG-SYN-01).
      // A business error, a database error (the transaction is no longer usable) and an infrastructure failure keep their course.
      if (e instanceof AppError || e instanceof QueryFailedError || isInfrastructureError(e)) throw e;
      this.logger.error(`recalcul des rappels en echec, sujet ${subjectType}/${subjectId} : recalcul en attente par sujet : ${(e as Error)?.name ?? 'Error'}`);
      if (this.markedHere.size > 5000) this.markedHere.clear();
      // Reminder rows written before the error stay in the transaction of the act: the retry recomputes the whole subject.
      const written: Array<{ marked_at: string }> = await (opts.manager ?? this.db).query(
        `INSERT INTO reminder_recompute_pending (subject_type, subject_id, farm_id, last_error) VALUES ($1, $2, $3, $4)
         ON CONFLICT (subject_type, subject_id) DO UPDATE SET marked_at = clock_timestamp(),
           attempts = CASE WHEN reminder_recompute_pending.abandoned_at IS NULL THEN reminder_recompute_pending.attempts + 1 ELSE 1 END,
           last_error = EXCLUDED.last_error, next_attempt_at = now(), abandoned_at = NULL
         RETURNING marked_at::text AS marked_at`,
        [subjectType, subjectId, opts.farm?.id ?? opts.subject?.farm_id ?? null, ((e as Error)?.name ?? 'Error').slice(0, 80)],
      );
      if (written[0]) this.markedHere.set(`${subjectType}/${subjectId}`, written[0].marked_at);
      return [];
    }
  }

  /** The committed `marked_at` of the subject's marker, as text (microseconds kept), or null when there is none. */
  private async readMark(subjectType: string, subjectId: string, manager?: EntityManager): Promise<string | null> {
    const rows: Array<{ marked_at: string }> = await (manager ?? this.db).query(
      `SELECT marked_at::text AS marked_at FROM reminder_recompute_pending WHERE subject_type = $1 AND subject_id = $2`,
      [subjectType, subjectId],
    );
    return rows[0]?.marked_at ?? null;
  }

  /**
   * A recomputation that succeeded settles the subject (R6): deletes its marker by primary key, but only the version [markedAt] it saw
   * (or wrote) before reading the acts. A push that fails meanwhile (marker not yet committed, act not seen) sets a new `marked_at`, so
   * its marker survives the DELETE that waited for its COMMIT (revue v9 M1, cloture n1). No clock: equality on a value read from the table.
   */
  private async clearPending(subjectType: string, subjectId: string, markedAt: string, manager?: EntityManager): Promise<void> {
    await (manager ?? this.db).query(`DELETE FROM reminder_recompute_pending WHERE subject_type = $1 AND subject_id = $2 AND marked_at = $3::timestamptz`, [
      subjectType,
      subjectId,
      markedAt,
    ]);
  }

  /**
   * Takes up the subjects of `reminder_recompute_pending` that are due (`next_attempt_at`, oldest first, [limit] per run). One transaction
   * per subject: the row is taken `FOR UPDATE SKIP LOCKED` (another instance or run skips it, a push that fails meanwhile waits for the
   * COMMIT and writes a fresh marker), recomputed, then deleted. A failure rolls the subject back and doubles its delay (10 min, capped at
   * 24 h); after RECOMPUTE_MAX_RETRIES tries it is `abandoned_at` (kept, visible in the gauge and the alert). Returns the number settled.
   */
  async retryPendingRecomputes(limit = 200): Promise<number> {
    const rows: Array<{ subject_type: string; subject_id: string }> = await this.db.query(
      `SELECT subject_type, subject_id FROM reminder_recompute_pending WHERE next_attempt_at <= now() AND abandoned_at IS NULL ORDER BY next_attempt_at LIMIT $1`,
      [limit],
    );
    let settled = 0;
    for (const r of rows) {
      try {
        const { result, after } = await TxContext.transaction(this.ds, async () => {
          const m = dbOf(this.ds);
          const locked: Array<{ attempts: number }> = await m.query(
            `SELECT attempts FROM reminder_recompute_pending WHERE subject_type = $1 AND subject_id = $2 AND abandoned_at IS NULL FOR UPDATE SKIP LOCKED`,
            [r.subject_type, r.subject_id],
          );
          if (!locked.length) return false;
          await this.recomputeNow(r.subject_type, r.subject_id, {});
          await m.query(`DELETE FROM reminder_recompute_pending WHERE subject_type = $1 AND subject_id = $2 AND attempts = $3`, [r.subject_type, r.subject_id, locked[0].attempts]);
          return true;
        });
        await after();
        if (result) settled++;
      } catch (e) {
        await this.failPending(r.subject_type, r.subject_id, e);
      }
    }
    return settled;
  }

  /** The retry of a subject failed (its transaction is rolled back): attempts + 1, delay doubled, abandoned after RECOMPUTE_MAX_RETRIES. */
  private async failPending(subjectType: string, subjectId: string, e: unknown): Promise<void> {
    const name = ((e as Error)?.name ?? 'Error').slice(0, 80);
    const [rows]: [Array<{ abandoned_at: Date | null; attempts: number }>, number] = await this.db.query(
      `UPDATE reminder_recompute_pending
          SET attempts = attempts + 1, last_error = $3,
              next_attempt_at = now() + LEAST(interval '10 minutes' * power(2, attempts), interval '24 hours'),
              abandoned_at = CASE WHEN attempts + 1 >= $4 THEN now() ELSE NULL END
        WHERE subject_type = $1 AND subject_id = $2
        RETURNING abandoned_at, attempts`,
      [subjectType, subjectId, name, config().recomputeMaxRetries],
    );
    if (rows[0]?.abandoned_at) this.logger.error(`recalcul en attente par sujet : ${subjectType}/${subjectId} abandonne apres ${rows[0].attempts} essai(s) (${name}), ligne gardee`);
    else this.logger.error(`recalcul en attente par sujet : ${subjectType}/${subjectId} toujours en echec (${name})`);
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
