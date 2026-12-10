/**
 * DTOs of the farm side of the breeding paths, strictly as docs/contracts/parcours.openapi.json 0.2.x (whitelist and
 * forbidNonWhitelisted come from the global pipe: an unknown field is a 422 VALIDATION_ERROR).
 */
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { plainToInstance, Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateBy,
  ValidateNested,
  ValidationOptions,
  validateSync,
} from 'class-validator';
import { flatten } from '../../common/validation-options';
import { PARCOURS_REASONS, PARCOURS_STATUSES } from '../../params/engine/parcours';

export const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?Z$/;
export const SNAKE = /^[a-z0-9_]{1,50}$/;
export const SUBJECT_TYPES = ['batch', 'dog', 'animal'] as const;
export const ENROLLMENT_STATUSES = ['en_cours', 'clos', 'abandonne'] as const;
export const ADJUSTMENT_TYPES = ['param', 'start_date', 'task_window', 'task_add', 'task_remove', 'reminder_off', 'reminder_on', 'milestone', 'revert'] as const;
export const ENTRY_STATES = ['fait', 'annule', 'reporte', 'retire'] as const;
export const LINK_KINDS = ['daily_log', 'health_event', 'weighing', 'stock_movement'] as const;
const KEY = /^[a-z0-9_]{1,50}#[0-9]{1,5}$/;
const PERSO = /^f_[a-z0-9_]{1,48}$/;
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
/** A real calendar date: an impossible one (month 13, 30 February) is refused, never thrown (Date of an invalid string has no ISO form). */
const realDate = (v: unknown): boolean => {
  if (typeof v !== 'string' || !DATE.test(v)) return false;
  const t = Date.parse(`${v}T00:00:00Z`);
  return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
};

/** Strict business date `YYYY-MM-DD` that exists (no 30 February). */
export function IsBusinessDate(opts?: ValidationOptions) {
  return ValidateBy({ name: 'isBusinessDate', validator: { validate: realDate, defaultMessage: () => 'date attendue (AAAA-MM-JJ)' } }, opts);
}

/** UTC instant `...Z` (millisecond precision at most), a real one. */
export function IsInstant(opts?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'isInstant',
      validator: { validate: (v) => typeof v === 'string' && INSTANT.test(v) && realDate(v.slice(0, 10)) && !Number.isNaN(Date.parse(v)), defaultMessage: () => 'horodatage UTC attendu (AAAA-MM-JJTHH:MM:SSZ)' },
    },
    opts,
  );
}

/** `task` of an adjustment: a task code, or a personal task `{ code f_*, label 1..280, ... }` (AdjustmentDto). */
function IsTaskRef(opts?: ValidationOptions) {
  const ALLOWED = new Set(['code', 'label', 'day', 'every_days', 'from_day', 'to_day', 'window', 'category']);
  const ok = (v: unknown): boolean => {
    if (typeof v === 'string') return SNAKE.test(v);
    if (!isObj(v)) return false;
    if (Object.keys(v).some((k) => !ALLOWED.has(k))) return false;
    if (typeof v.code !== 'string' || !PERSO.test(v.code)) return false;
    if (typeof v.label !== 'string' || v.label.length < 1 || v.label.length > 280) return false;
    for (const k of ['day', 'from_day', 'to_day']) if (v[k] !== undefined && !Number.isInteger(v[k])) return false;
    if (v.every_days !== undefined && !(Number.isInteger(v.every_days) && (v.every_days as number) >= 1 && (v.every_days as number) <= 365)) return false;
    // Window of a personal task: exactly { before_days, after_days }, integers 0..30 (ENGINES.md §9.4).
    if (v.window !== undefined) {
      const w = v.window;
      if (!isObj(w) || Object.keys(w).some((k) => k !== 'before_days' && k !== 'after_days')) return false;
      for (const k of ['before_days', 'after_days']) if (!(Number.isInteger(w[k]) && (w[k] as number) >= 0 && (w[k] as number) <= 30)) return false;
    }
    if (v.category !== undefined && !(typeof v.category === 'string' && SNAKE.test(v.category))) return false;
    return true;
  };
  return ValidateBy({ name: 'isTaskRef', validator: { validate: ok, defaultMessage: () => 'code de tache, ou tache personnelle { code f_*, label 1..280 }' } }, opts);
}

/** `value` of a param adjustment: a finite number, a choice code (text of 50 at most), or a Money (integer minor units + ISO currency). */
function IsAdjustmentValue(opts?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'isAdjustmentValue',
      validator: {
        validate: (v) =>
          (typeof v === 'number' && Number.isFinite(v)) ||
          (typeof v === 'string' && v.length >= 1 && v.length <= 50) ||
          (isObj(v) && Object.keys(v).length === 2 && Number.isSafeInteger(v.amount_minor) && typeof v.currency === 'string' && /^[A-Z]{3}$/.test(v.currency)),
        defaultMessage: () => 'nombre, code de choix (50 caracteres au plus) ou montant { amount_minor, currency }',
      },
    },
    opts,
  );
}

/** `value` of a task entry: number, boolean or text of 280 characters at most. */
function IsEntryValue(opts?: ValidationOptions) {
  return ValidateBy(
    {
      name: 'isEntryValue',
      validator: {
        validate: (v) => (typeof v === 'number' && Number.isFinite(v)) || typeof v === 'boolean' || (typeof v === 'string' && v.length <= 280),
        defaultMessage: () => 'nombre, booleen ou texte de 280 caracteres au plus',
      },
    },
    opts,
  );
}

// ---- Queries -------------------------------------------------------------------------------------------------------------

export class CatalogueQuery {
  @ApiPropertyOptional({ pattern: SNAKE.source }) @IsOptional() @Matches(SNAKE) speculation?: string;
  @ApiPropertyOptional({ enum: SUBJECT_TYPES }) @IsOptional() @IsIn(SUBJECT_TYPES) subject_type?: (typeof SUBJECT_TYPES)[number];
}

export class EnrollmentListQuery {
  @ApiPropertyOptional({ enum: SUBJECT_TYPES }) @IsOptional() @IsIn(SUBJECT_TYPES) subject_type?: (typeof SUBJECT_TYPES)[number];
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() subject_id?: string;
  @ApiPropertyOptional({ enum: ENROLLMENT_STATUSES }) @IsOptional() @IsIn(ENROLLMENT_STATUSES) status?: (typeof ENROLLMENT_STATUSES)[number];
  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) cursor?: string;
}

export class PageOnlyQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) cursor?: string;
}

export class TasksQuery {
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsBusinessDate() from?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsBusinessDate() to?: string;
  @ApiPropertyOptional({ enum: PARCOURS_STATUSES }) @IsOptional() @IsIn(PARCOURS_STATUSES) status?: string;
}

export class FarmReportQuery {
  @ApiProperty({ format: 'date' }) @IsBusinessDate() from: string;
  @ApiProperty({ format: 'date' }) @IsBusinessDate() to: string;
  @ApiPropertyOptional({ pattern: SNAKE.source }) @IsOptional() @Matches(SNAKE) speculation?: string;
}

export class ImpactQuery {
  @ApiProperty({ pattern: SNAKE.source }) @Matches(SNAKE) speculation: string;
}

// ---- Bodies --------------------------------------------------------------------------------------------------------------

export class EnrollmentDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id: string;
  @ApiProperty({ enum: SUBJECT_TYPES }) @IsIn(SUBJECT_TYPES) subject_type: (typeof SUBJECT_TYPES)[number];
  @ApiProperty({ format: 'uuid' }) @IsUUID() subject_id: string;
  @ApiProperty({ format: 'uuid' }) @IsUUID() version_id: string;
  @ApiPropertyOptional({ format: 'uuid', nullable: true }) @IsOptional() @IsUUID() org_version_id?: string | null;
  @ApiProperty({ format: 'date' }) @IsBusinessDate() start_date: string;
  @ApiPropertyOptional({ minimum: -90, maximum: 3649, default: 0 }) @IsOptional() @IsInt() @Min(-90) @Max(3649) start_day?: number;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsBusinessDate() target_date?: string;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() parent_enrollment_id?: string;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) client_rev: number;
}

export class CloseDto {
  @ApiProperty({ format: 'date' }) @IsBusinessDate() closed_on: string;
  @ApiProperty({ enum: PARCOURS_REASONS }) @IsIn(PARCOURS_REASONS) reason: (typeof PARCOURS_REASONS)[number];
}

export class StartDatePreviewDto {
  @ApiProperty({ format: 'date' }) @IsBusinessDate() date: string;
  @ApiPropertyOptional({ format: 'date-time', description: 'Defaut : maintenant.' }) @IsOptional() @IsInstant() at?: string;
}

export class UpgradeDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() version_id: string;
}

export class AdjustmentDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id: string;
  @ApiProperty({ enum: ADJUSTMENT_TYPES }) @IsIn(ADJUSTMENT_TYPES) type: (typeof ADJUSTMENT_TYPES)[number];
  @ApiProperty({ format: 'date-time' }) @IsInstant() at: string;
  @ApiPropertyOptional({ pattern: SNAKE.source }) @IsOptional() @Matches(SNAKE) code?: string;
  @ApiPropertyOptional({ description: 'Valeur du parametre : nombre fini, texte de 50 caracteres au plus (choix) ou Money { amount_minor entier, currency } ; bornes jugees par le moteur.' })
  @IsOptional()
  @IsAdjustmentValue()
  value?: unknown;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsBusinessDate() date?: string;
  @ApiPropertyOptional() @IsOptional() @IsTaskRef() task?: string | Record<string, unknown>;
  @ApiPropertyOptional({ minimum: 0, maximum: 365 }) @IsOptional() @IsInt() @Min(0) @Max(365) before_days?: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 365 }) @IsOptional() @IsInt() @Min(0) @Max(365) after_days?: number;
  @ApiPropertyOptional({ format: 'uuid' }) @IsOptional() @IsUUID() target?: string;
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MaxLength(100) device_id?: string;
  /** readOnly in the contract: accepted from a device that echoes a pulled row, always replaced by the server's reception instant. */
  @ApiPropertyOptional({ format: 'date-time', readOnly: true }) @IsOptional() @IsInstant() received_at?: string;
}

export class WindowSnapshotDto {
  @ApiProperty({ format: 'date' }) @IsBusinessDate() start: string;
  @ApiProperty({ format: 'date' }) @IsBusinessDate() end: string;
  @ApiProperty({ format: 'date' }) @IsBusinessDate() due: string;
}

export class EntryLinkDto {
  @ApiProperty({ enum: LINK_KINDS }) @IsIn(LINK_KINDS) kind: (typeof LINK_KINDS)[number];
  @ApiProperty({ format: 'uuid' }) @IsUUID() id: string;
}

export class TaskEntryDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id: string;
  @ApiProperty({ pattern: KEY.source }) @Matches(KEY) key: string;
  @ApiProperty({ enum: ENTRY_STATES }) @IsIn(ENTRY_STATES) state: (typeof ENTRY_STATES)[number];
  @ApiProperty({ format: 'date-time' }) @IsInstant() at: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsBusinessDate() done_date?: string;
  @ApiPropertyOptional({ format: 'date' }) @IsOptional() @IsBusinessDate() new_date?: string;
  @ApiPropertyOptional({ enum: PARCOURS_REASONS }) @IsOptional() @IsIn(PARCOURS_REASONS) reason?: (typeof PARCOURS_REASONS)[number];
  @ApiPropertyOptional({ maxLength: 280 }) @IsOptional() @IsString() @MaxLength(280) note?: string;
  @ApiPropertyOptional() @IsOptional() @IsEntryValue() value?: number | boolean | string;
  @ApiPropertyOptional({ type: EntryLinkDto }) @IsOptional() @IsObject() @ValidateNested() @Type(() => EntryLinkDto) link?: EntryLinkDto;
  @ApiPropertyOptional({ maxLength: 200 }) @IsOptional() @IsString() @MaxLength(200) proof_ref?: string;
  @ApiPropertyOptional({ type: WindowSnapshotDto, description: 'Recalculee par le serveur a la reception.' })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => WindowSnapshotDto)
  window_snapshot?: WindowSnapshotDto;
}

export class MoneyDto {
  @ApiProperty() @IsInt() amount_minor: number;
  @ApiProperty({ pattern: '^[A-Z]{3}$' }) @Matches(/^[A-Z]{3}$/) currency: string;
}

export class BaselineDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID() id: string;
  @ApiProperty({ pattern: SNAKE.source }) @Matches(SNAKE) speculation: string;
  @ApiPropertyOptional({ pattern: SNAKE.source }) @IsOptional() @Matches(SNAKE) production_type?: string;
  @ApiProperty({ type: 'object', additionalProperties: true, description: 'Champs du formulaire farm_baseline : nombres ou Money, 30 au plus.' })
  @IsObject()
  @ValidateBy({
    name: 'isBaselineAttributes',
    validator: {
      validate: (v) =>
        isObj(v) &&
        Object.keys(v).length <= 30 &&
        Object.entries(v).every(
          ([k, x]) =>
            SNAKE.test(k) &&
            ((typeof x === 'number' && Number.isFinite(x)) ||
              (isObj(x) && Object.keys(x).length === 2 && Number.isSafeInteger(x.amount_minor) && typeof x.currency === 'string' && /^[A-Z]{3}$/.test(x.currency))),
        ),
      defaultMessage: () => 'au plus 30 champs, chacun un nombre ou un montant { amount_minor, currency }',
    },
  })
  attributes: Record<string, number | { amount_minor: number; currency: string }>;
  @ApiProperty({ minimum: 1, maximum: 36 }) @IsInt() @Min(1) @Max(36) period_months: number;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) client_rev: number;
}

/** Same checks as the pipe for an object received by the synchronisation (no global pipe there): path -> message, empty when valid. */
export function dtoErrors<T extends object>(cls: new () => T, plain: unknown, extraAllowed: string[] = []): Record<string, string> {
  if (!isObj(plain)) return { '': 'objet attendu' };
  const body = Object.fromEntries(Object.entries(plain).filter(([k]) => !extraAllowed.includes(k)));
  const inst = plainToInstance(cls, body);
  return flatten(validateSync(inst as object, { whitelist: true, forbidNonWhitelisted: true }));
}
