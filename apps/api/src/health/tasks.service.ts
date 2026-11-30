import { Injectable } from '@nestjs/common';
import { dbOf } from '../common/tx-context';
import { randomUUID } from 'crypto';
import { DataSource } from 'typeorm';
import { AccessService } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { addDays, isDateString, todayIn } from '../common/dates';
import { Errors } from '../common/errors';
import { Task } from '../database/entities';
import { SyncWriteOpts } from './health-events.service';
import { persistRow } from './persist-row';

export const TASK_CATEGORIES = ['alimentation', 'eau', 'hygiene', 'pesee', 'reproduction', 'biosecurite', 'stock', 'traite', 'economie', 'suivi', 'autre'];

export interface TaskInput {
  id: string;
  title: string;
  category?: string;
  due_date: string;
  subject_type?: string | null;
  subject_id?: string | null;
  template_id?: string | null;
  recurrence?: string | null;
  assignee_user_id?: string | null;
  notes?: string | null;
  status?: string;
}

/** Interval in days of a minimal RRULE (FREQ=DAILY|WEEKLY;INTERVAL=n) or "every_days:n". */
export function recurrenceDays(rule: string | null | undefined): number | null {
  if (!rule) return null;
  const every = /^every_days:(\d+)$/.exec(rule);
  if (every) return Number(every[1]);
  const freq = /FREQ=(DAILY|WEEKLY|MONTHLY)/.exec(rule)?.[1];
  if (!freq) return null;
  const interval = Number(/INTERVAL=(\d+)/.exec(rule)?.[1] ?? 1);
  return interval * (freq === 'DAILY' ? 1 : freq === 'WEEKLY' ? 7 : 30);
}

@Injectable()
export class TasksService {
  private get db() {
    return dbOf(this.ds);
  }

  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessService,
  ) {}

  async list(user: AuthUser, farmId: string, status?: string): Promise<Task[]> {
    await this.access.farm(user, farmId, 'read');
    const where: Record<string, unknown> = { farm_id: farmId };
    if (status) where.status = status;
    return this.db.getRepository(Task).find({ where, order: { due_date: 'ASC' } });
  }

  async upsert(user: AuthUser, farmId: string, input: TaskInput, opts: SyncWriteOpts = {}): Promise<Task> {
    await this.write(user, farmId, input, opts);
    return (await this.db.getRepository(Task).findOne({ where: { id: input.id } }))!;
  }

  /** Sync push: the same write, with the row read by the push and nothing read back. */
  async upsertForSync(user: AuthUser, farmId: string, input: TaskInput, opts: SyncWriteOpts): Promise<{ id: string }> {
    await this.write(user, farmId, input, opts);
    return { id: input.id };
  }

  private async write(user: AuthUser, farmId: string, input: TaskInput, opts: SyncWriteOpts): Promise<void> {
    const farm = await this.access.farm(user, farmId, 'write');
    const fields: Record<string, string> = {};
    if (!isDateString(input.due_date)) fields.due_date = 'date attendue (AAAA-MM-JJ)';
    if (input.category && !TASK_CATEGORIES.includes(input.category)) fields.category = 'catégorie inconnue';
    if (input.status && !['a_faire', 'fait', 'annule'].includes(input.status)) fields.status = 'statut inconnu';
    if (Object.keys(fields).length) throw Errors.validation(fields);
    const repo = this.db.getRepository(Task);
    const existing = (opts.existing !== undefined ? opts.existing : await repo.findOne({ where: { id: input.id }, withDeleted: true })) as Record<string, unknown> | null;
    if (existing && existing.farm_id !== farmId) throw Errors.conflict('Identifiant déjà utilisé', { existing_id: existing.id });
    await this.access.assertMayRestore(user, farm, existing as { deleted_at?: Date | null } | null);
    const status = input.status ?? (existing?.status as string | undefined) ?? 'a_faire';
    const patch: Record<string, unknown> = {
      title: input.title,
      category: input.category ?? (existing?.category as string | undefined) ?? 'autre',
      due_date: input.due_date,
      subject_type: input.subject_type ?? null,
      subject_id: input.subject_id ?? null,
      template_id: input.template_id ?? null,
      recurrence: input.recurrence ?? null,
      assignee_user_id: input.assignee_user_id ?? null,
      notes: input.notes ?? null,
      status,
      updated_by: user.id,
      deleted_at: null,
      last_device_id: opts.deviceId ?? null,
      client_rev: Math.max((existing?.client_rev as number | undefined) ?? 0, opts.clientRev ?? 0),
    };
    if (status === 'fait' && !existing?.done_at) patch.done_at = new Date();
    await persistRow(repo, existing, input.id, { farm_id: farmId, created_by: user.id }, patch);
  }

  async done(user: AuthUser, id: string): Promise<{ task: Task; next: Task | null }> {
    const repo = this.db.getRepository(Task);
    const t = await repo.findOne({ where: { id } });
    if (!t) throw Errors.notFound('Tâche');
    await this.access.farm(user, t.farm_id, 'write');
    if (t.status === 'fait') return { task: t, next: null };
    t.status = 'fait';
    t.done_at = new Date();
    t.updated_by = user.id;
    await repo.save(t);
    let next: Task | null = null;
    const every = recurrenceDays(t.recurrence);
    if (every) {
      const base = t.due_date > todayIn() ? t.due_date : todayIn();
      next = await repo.save(
        repo.create({
          id: randomUUID(), farm_id: t.farm_id, template_id: t.template_id, subject_type: t.subject_type, subject_id: t.subject_id,
          title: t.title, category: t.category, due_date: addDays(base, every), recurrence: t.recurrence, assignee_user_id: t.assignee_user_id,
          status: 'a_faire', created_by: user.id,
        }),
      );
    }
    return { task: (await repo.findOne({ where: { id } }))!, next };
  }
}
