import { Injectable } from '@nestjs/common';
import { dbOf, TxContext } from '../common/tx-context';
import { randomUUID } from 'crypto';
import { DataSource, EntityManager, In } from 'typeorm';
import { AuditService } from '../audit/audit.service';
import { ORDINARY_WRITE, ReadOnlyPolicy } from '../billing/read-only';
import { AccessService, FarmAction } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { isDateString, todayIn } from '../common/dates';
import { Errors } from '../common/errors';
import { money } from '../common/pagination';
import { HealthEvent, Reminder, StockMovement } from '../database/entities';
import { validateForm } from '../params/engine/forms';
import { ParamsService } from '../params/params.service';
import { isNonZeroCost } from './act-restrictions';
import { latestEntryDate } from './date-tolerance';
import { persistRow } from './persist-row';
import { OPEN_STATUSES, RemindersService } from './reminders.service';
import { SubjectsService } from './subjects.service';

export const EVENT_TYPES = ['vaccination', 'traitement', 'deparasitage', 'vitamines', 'desinfection', 'depistage', 'soin_neonatal'];

export interface HealthEventInput {
  id: string;
  subject_type: string;
  subject_id: string;
  event_type: string;
  disease?: string | null;
  product?: string | null;
  product_batch_no?: string | null;
  dose_route?: string | null;
  event_date: string;
  next_due?: string | null;
  withdrawal_meat_until?: string | null;
  withdrawal_milk_until?: string | null;
  withdrawal_eggs_until?: string | null;
  protocol_id?: string | null;
  protocol_step?: string | null;
  cost?: { amount_minor: number; currency: string } | null;
  performed_by?: string | null;
  campaign_id?: string | null;
  active_substance_code?: string | null;
  quantity_value?: number | null;
  quantity_unit?: string | null;
  doses_count?: number | null;
  notes?: string | null;
  consume_stock?: { item_id: string; quantity: number } | null;
  attributes?: Record<string, unknown>;
}

export interface WriteOpts {
  deviceId?: string | null;
  clientRev?: number;
}

/** Write options of the sync push: the row the push has already read (raw columns; null = absent) spares one lookup. */
export interface SyncWriteOpts extends WriteOpts {
  existing?: Record<string, unknown> | null;
}

/** Action of `entitlement_policy.read_only_allowed_actions` a confirmation is (contract x-read-only-policy.allowed_actions). */
const REMINDER_DONE = 'rappel_fait';

/**
 * In read-only mode a confirmation may only record the act the reminder imposes (contract allowed_actions.rappel_fait: « sujet et maladie imposes par le
 * rappel ») : the field of [body] that goes beyond it, or null. A stock consumption and a cost are ordinary writes; an id that already exists would rewrite
 * another act; another disease is a free act. [idExists]: an act with `body.id` is stored (deleted ones included). Pure.
 */
export function readOnlyConfirmExcess(body: Partial<HealthEventInput>, reminderDisease: string | null, idExists: boolean): string | null {
  if (body.consume_stock) return 'consume_stock';
  if (isNonZeroCost(body.cost)) return 'cost';
  if (idExists) return 'id';
  if (body.disease && reminderDisease && body.disease !== reminderDisease) return 'disease';
  return null;
}

/** [o] without its `undefined` values (a key present with `undefined` would win in a spread). Pure. */
export function definedOnly<T extends object>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

@Injectable()
export class HealthEventsService {
  private get db() {
    return dbOf(this.ds);
  }

  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessService,
    private readonly subjects: SubjectsService,
    private readonly reminders: RemindersService,
    private readonly params: ParamsService,
    private readonly audit: AuditService,
    private readonly readOnly: ReadOnlyPolicy,
  ) {}

  /**
   * Read-only rule of a confirmation (D-11 point 6, revue BE-03 M-1). The route is an exception of the global guard, so the rule is applied here, on the
   * farm of the reminder: rights live (or replay inside the window) -> unchanged; read-only -> the pack must permit `rappel_fait`, and the body may only
   * carry the act the reminder imposes (readOnlyConfirmExcess), else 403 PLAN_REQUIRED / SUB-READ-ONLY and nothing is written.
   */
  private async assertConfirmWritable(farm: { id: string; owner_id: string; organisation_id: string | null; country: string }, reminderDisease: string | null, body: Partial<HealthEventInput>, replay: boolean): Promise<void> {
    const target = { farm: { id: farm.id, owner_id: farm.owner_id, organisation_id: farm.organisation_id, country: farm.country } };
    const ordinary = await this.readOnly.decide(target, ORDINARY_WRITE, { replay });
    if (ordinary.allowed) return;
    const action = await this.readOnly.decide(target, REMINDER_DONE, { replay });
    if (!action.allowed) throw ReadOnlyPolicy.error(action);
    const idExists = !!body.id && !!(await this.db.getRepository(HealthEvent).findOne({ where: { id: body.id }, withDeleted: true, select: { id: true } }));
    const excess = readOnlyConfirmExcess(body, reminderDisease, idExists);
    if (excess) throw ReadOnlyPolicy.error(ordinary);
  }

  serialize(e: HealthEvent) {
    const { cost_minor, currency, ...rest } = e;
    return { ...rest, cost: money(cost_minor, currency), sync_version: Number(e.sync_version) };
  }

  async list(user: AuthUser, q: { subject_type?: string; subject_id?: string; farm_id?: string; limit: number; offset: number }) {
    let farmIds: string[];
    if (q.subject_type && q.subject_id) {
      const s = await this.subjects.load(q.subject_type, q.subject_id);
      await this.access.farm(user, s.farm_id, 'read');
      farmIds = [s.farm_id];
    } else if (q.farm_id) {
      await this.access.farm(user, q.farm_id, 'read');
      farmIds = [q.farm_id];
    } else {
      farmIds = await this.access.farmIds(user);
    }
    if (!farmIds.length) return [];
    const where: Record<string, unknown> = { farm_id: In(farmIds) };
    if (q.subject_type) where.subject_type = q.subject_type;
    if (q.subject_id) where.subject_id = q.subject_id;
    return this.db.getRepository(HealthEvent).find({ where, order: { event_date: 'DESC', created_at: 'DESC' }, skip: q.offset, take: q.limit });
  }

  async get(user: AuthUser, id: string, action: FarmAction = 'read'): Promise<HealthEvent> {
    const e = await this.db.getRepository(HealthEvent).findOne({ where: { id } });
    if (!e) throw Errors.notFound('Acte');
    await this.access.farm(user, e.farm_id, action);
    return e;
  }

  /** Create or idempotent upsert (05 §7). Recomputes the subject's reminders. */
  async upsert(user: AuthUser, input: HealthEventInput, opts: WriteOpts = {}) {
    const w = await this.write(user, input, opts, false);
    const reminders = await this.reminders.recompute(w.subject.type, w.subject.id, { subject: w.subject, farm: w.farm });
    const saved = (await this.db.getRepository(HealthEvent).findOne({ where: { id: input.id } }))!;
    return { ...this.serialize(saved), reminders: reminders.map((r) => this.reminders.serialize(r)) };
  }

  /**
   * Sync push (one transaction per change, Q-SYNC-01; throws outside a TxContext transaction): same validations and effects (reminders recomputed), without the
   * round trips the push does not need: the row read by the push, no savepoint, no SELECT-before-save, no read-back.
   */
  async upsertForSync(user: AuthUser, input: HealthEventInput, opts: SyncWriteOpts): Promise<{ id: string }> {
    // The act and its stock movement are only atomic inside the change's transaction (no savepoint of its own here).
    if (!TxContext.current()) throw new Error('upsertForSync exige la transaction du changement (TxContext)');
    const w = await this.write(user, input, opts, true);
    await this.reminders.recompute(w.subject.type, w.subject.id, { subject: w.subject, farm: w.farm, open: false, tolerant: true });
    return { id: input.id };
  }

  private async write(user: AuthUser, input: HealthEventInput, opts: SyncWriteOpts, forSync: boolean) {
    const subject = await this.subjects.load(input.subject_type, input.subject_id);
    const farm = await this.access.farm(user, subject.farm_id, 'write_health');
    // A stock movement is a stock write (the vétérinaire has none, 01 §3.2): refused rather than ignored, so that nobody believes the stock was decremented (m-h).
    if (input.consume_stock && !(await this.access.canAccessFarm(user, farm, 'write_finance'))) {
      throw Errors.forbidden('Votre rôle ne permet pas de décompter le stock : retirez consume_stock');
    }
    const resolved = await this.params.resolveFarm(farm);
    const fields: Record<string, string> = {};
    if (!EVENT_TYPES.includes(input.event_type)) fields.event_type = 'type d’acte inconnu';
    if (!isDateString(input.event_date)) fields.event_date = 'date attendue (AAAA-MM-JJ)';
    else if (input.event_date > (await latestEntryDate(this.params, farm.country))) fields.event_date = 'date future interdite';
    if (input.disease && !this.params.diseases(resolved)[input.disease]) fields.disease = 'maladie inconnue du référentiel';
    for (const k of ['next_due', 'withdrawal_meat_until', 'withdrawal_milk_until', 'withdrawal_eggs_until'] as const) {
      if (input[k] && !isDateString(input[k])) fields[k] = 'date attendue (AAAA-MM-JJ)';
    }
    let protocolId = input.protocol_id ?? null;
    if (input.protocol_step) {
      const protocols = this.params.protocols(resolved, subject.species, subject.production_type);
      const owner = protocols.find((p) => (protocolId ? p.code === protocolId : true) && p.steps.some((s) => s.code === input.protocol_step));
      if (!owner) fields.protocol_step = 'étape inconnue pour ce sujet';
      else {
        protocolId = owner.code;
        if (!input.disease) input.disease = owner.steps.find((s) => s.code === input.protocol_step)!.disease;
      }
    }
    const form = this.params.form(resolved, 'health_event', subject.species);
    if (form) {
      const r = validateForm(form, input as never, (v) => ({ subject: subject.ctx, event: v }));
      Object.assign(fields, r.errors);
    }
    if (Object.keys(fields).length) throw Errors.validation(fields);

    const repo = this.db.getRepository(HealthEvent);
    const existing = (opts.existing !== undefined ? opts.existing : await repo.findOne({ where: { id: input.id }, withDeleted: true })) as Record<string, unknown> | null;
    await this.access.assertMayRestore(user, farm, existing as { deleted_at?: Date | null } | null);
    if (existing && (existing.subject_id !== input.subject_id || existing.farm_id !== farm.id)) {
      throw Errors.conflict('Identifiant déjà utilisé pour un autre sujet', { existing_id: existing.id });
    }
    const patch = {
      farm_id: farm.id,
      subject_type: subject.type,
      subject_id: subject.id,
      event_type: input.event_type,
      disease: input.disease ?? null,
      product: input.product ?? null,
      product_batch_no: input.product_batch_no ?? null,
      dose_route: input.dose_route ?? null,
      event_date: input.event_date,
      next_due: input.next_due ?? null,
      withdrawal_meat_until: input.withdrawal_meat_until ?? null,
      withdrawal_milk_until: input.withdrawal_milk_until ?? null,
      withdrawal_eggs_until: input.withdrawal_eggs_until ?? null,
      protocol_id: protocolId,
      protocol_step: input.protocol_step ?? null,
      cost_minor: input.cost?.amount_minor ?? null,
      currency: input.cost?.currency ?? (input.cost ? farm.currency : null),
      performed_by: input.performed_by ?? null,
      campaign_id: input.campaign_id ?? null,
      active_substance_code: input.active_substance_code ?? null,
      quantity_value: input.quantity_value ?? null,
      quantity_unit: input.quantity_unit ?? null,
      doses_count: input.doses_count ?? null,
      notes: input.notes ?? null,
      attributes: { ...((existing?.attributes as Record<string, unknown> | undefined) ?? {}), ...(input.attributes ?? {}) },
      param_version: resolved.param_version,
      updated_by: user.id,
      deleted_at: null,
      last_device_id: opts.deviceId ?? null,
      client_rev: Math.max((existing?.client_rev as number | undefined) ?? 0, opts.clientRev ?? 0),
    };
    const save = async (m: EntityManager) => {
      await persistRow(m.getRepository(HealthEvent), existing, input.id, { created_by: user.id }, patch);
      await this.audit.recordWrite(user, farm, 'health_events', input.id, !!existing, m);
      if (input.consume_stock && !existing?.stock_movement_id) {
        const mv = m.getRepository(StockMovement).create({
          id: randomUUID(),
          farm_id: farm.id,
          item_id: input.consume_stock.item_id,
          movement_date: input.event_date,
          direction: 'sortie',
          quantity: input.consume_stock.quantity,
          subject_type: subject.type,
          subject_id: subject.id,
          health_event_id: input.id,
          notes: `Acte ${input.event_type}${input.disease ? ` ${input.disease}` : ''}`,
          created_by: user.id,
        });
        await m.getRepository(StockMovement).save(mv);
        await m.getRepository(HealthEvent).update(input.id, { stock_movement_id: mv.id });
      }
    };
    // In a sync change the transaction is already open (a nested one would only add SAVEPOINT / RELEASE round trips).
    if (forSync) await save(this.db);
    else await this.db.transaction(save);
    return { subject, farm };
  }

  async remove(user: AuthUser, id: string): Promise<void> {
    const e = await this.get(user, id, 'delete');
    await this.audit.atomic(async () => {
      await this.db.getRepository(HealthEvent).softDelete({ id: e.id });
      await this.reminders.recompute(e.subject_type, e.subject_id);
      await this.audit.recordOnFarm(user, await this.access.farm(user, e.farm_id, 'delete'), { entity: 'health_events', entity_id: e.id, action: 'delete' });
    });
  }

  /** POST /reminders/:id/confirm — closes the reminder and plans the next occurrence (05 §7). */
  async confirmReminder(user: AuthUser, reminderId: string, given: Partial<HealthEventInput> = {}, via = 'app', opts: { replay?: boolean } = {}) {
    // The validated DTO carries its absent optional fields as `undefined` keys: dropped, so that they never override the reminder's own step, protocol,
    // disease and act type below (an act recorded without its step left the step open, and no event_type gave 422).
    const body = definedOnly(given);
    const repo = this.db.getRepository(Reminder);
    const r = await repo.findOne({ where: { id: reminderId } });
    if (!r) throw Errors.notFound('Rappel');
    const farm = await this.access.farm(user, r.farm_id, 'write_health');
    if (r.status === 'confirme') return { reminder: this.reminders.serialize(r), health_event: null, next: [] };
    if (!OPEN_STATUSES.includes(r.status)) throw Errors.business('RG-VAC-02', 'Ce rappel n’est plus ouvert', { status: r.status });
    await this.assertConfirmWritable(farm, r.disease, body, !!opts.replay);
    if (!r.subject_type || !r.subject_id) {
      // Reminder without a subject (imported history, farm-level reminder): confirmed without recording an act.
      r.status = 'confirme';
      r.confirmed_at = new Date();
      r.confirmed_by = user.id;
      r.confirmed_via = via;
      await repo.save(r);
      return { reminder: this.reminders.serialize((await repo.findOne({ where: { id: r.id } }))!), health_event: null, next: [] };
    }
    const eventInput: HealthEventInput = {
      id: body.id ?? randomUUID(),
      event_type: body.event_type ?? 'vaccination',
      disease: body.disease ?? r.disease,
      event_date: body.event_date ?? todayIn(),
      protocol_id: body.protocol_id ?? (r.kind === 'protocole' ? r.protocol_code : null),
      protocol_step: body.protocol_step ?? (r.kind === 'protocole' ? r.step : null),
      ...body,
      // After the spread: the confirmed reminder keeps its own subject (a body cannot close it with an act on another subject).
      subject_type: r.subject_type,
      subject_id: r.subject_id,
    } as HealthEventInput;
    r.status = 'confirme';
    r.confirmed_at = new Date();
    r.confirmed_by = user.id;
    r.confirmed_via = via;
    r.health_event_id = eventInput.id;
    await repo.save(r);
    try {
      const ev = await this.upsert(user, eventInput);
      const fresh = (await repo.findOne({ where: { id: r.id } }))!;
      const { reminders, ...event } = ev;
      return { reminder: this.reminders.serialize(fresh), health_event: event, next: reminders };
    } catch (e) {
      // Restore the reminder when the act could not be recorded.
      await repo.update({ id: r.id }, { status: 'a_venir', confirmed_at: null, confirmed_by: null, confirmed_via: null, health_event_id: null });
      throw e;
    }
  }
}
