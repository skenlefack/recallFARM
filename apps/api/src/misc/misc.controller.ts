import { Body, Controller, Get, HttpCode, Ip, Post, ServiceUnavailableException } from '@nestjs/common';
import { ApiAcceptedResponse, ApiBearerAuth, ApiBody, ApiForbiddenResponse, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { SkipThrottle, Throttle } from '@nestjs/throttler';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsISO8601, IsObject, IsOptional, IsString, Matches, MaxLength, ValidateNested } from 'class-validator';
import { createHash } from 'crypto';
import { DataSource } from 'typeorm';
import { analyticsBatchErrors, analyticsInsert, EVENT_CATALOGUE } from '../analytics/analytics.service';
import { EntitlementsService } from '../billing/entitlements.service';
import { AuthUser, CurrentUser, Public } from '../common/auth';
import { AppError, Errors } from '../common/errors';
import { globalValidationPipe } from '../common/validation-options';
import { KvService } from '../common/kv.service';
import { E164, normalisePhone, phoneFormatError } from '../common/text';
import { FeatureFlag, Lead, User } from '../database/entities';

/** UTC date-time of the device (ISO 8601 with time and zone), as `format: date-time` of the fragment. */
const DATE_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/;

/** One event of the closed catalogue (analytique-usage 0.1.0, AnalyticsEventDto): its props are checked per event (EVENT_PROPS). */
export class AnalyticsEventDto {
  @ApiProperty({ enum: EVENT_CATALOGUE, example: 'reminder_confirmed' }) @IsIn(EVENT_CATALOGUE) name: string;
  @ApiProperty({ format: 'date-time', description: 'Horodatage UTC de l evenement sur l appareil (ISO 8601).' }) @IsISO8601({ strict: true }) @Matches(DATE_TIME) ts: string;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description: 'Props de l evenement, liste fermee par evenement (EVENT_PROPS ; fragment analytique-usage) : cle inconnue ou valeur hors regle -> 422.',
  })
  @IsOptional()
  @IsObject()
  props?: Record<string, unknown>;
}

export class AnalyticsDto {
  @ApiPropertyOptional({ deprecated: true, description: 'Transition 0.1.0 : accepte et IGNORE (jamais enregistre) ; refuse a partir de la version minimale suivante de l application.' })
  @IsOptional()
  @IsString()
  @MaxLength(128)
  device_id_hash?: string;
  @ApiProperty({ type: [AnalyticsEventDto], minItems: 1, maxItems: 200 }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => AnalyticsEventDto) events: AnalyticsEventDto[];
}

export class AnalyticsAcceptedView {
  @ApiProperty({ type: 'integer', minimum: 0, maximum: 200 }) accepted: number;
}

export class LeadDto {
  @ApiProperty({ example: '+237690001234' }) @IsString() @MaxLength(20) phone: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) name?: string;
  @ApiProperty({ example: 'site_public' }) @IsString() @MaxLength(60) source: string;
}

@ApiTags('misc')
@Controller()
export class MiscController {
  constructor(
    private readonly ds: DataSource,
    private readonly kv: KvService,
    private readonly entitlements: EntitlementsService,
  ) {}

  @Public()
  @SkipThrottle()
  @Get('health')
  health() {
    return { status: 'ok', service: 'recallfarm-api', time: new Date().toISOString() };
  }

  @Public()
  @SkipThrottle()
  @Get('ready')
  async ready() {
    let db = 'ok';
    try {
      await this.ds.query('SELECT 1');
    } catch {
      db = 'down';
    }
    const redis = await this.kv.ping();
    const ok = db === 'ok' && redis !== 'down';
    if (!ok) throw new ServiceUnavailableException(`not ready (db=${db}, redis=${redis})`);
    return { status: 'ready', db, redis };
  }

  /**
   * EF-ANA-01 (analytique-usage 0.1.0). Order: (1) opted-out account -> 403 ANALYTICS-OPT-OUT before any validation (the body is taken raw,
   * so the global ValidationPipe does not run first); (2) the WHOLE batch against AnalyticsDto then the props of each event -> 422, nothing
   * stored; (3) one multi-row INSERT (atomic). `device_id_hash` is ignored (x-transition).
   */
  @ApiBearerAuth()
  @Post('analytics/events')
  @HttpCode(202)
  @ApiOperation({ summary: "Envoyer un lot d'evenements de mesure d'usage" })
  @ApiBody({ type: AnalyticsDto })
  @ApiAcceptedResponse({ type: AnalyticsAcceptedView })
  @ApiForbiddenResponse({ description: 'FORBIDDEN, rule ANALYTICS-OPT-OUT : compte desinscrit, rien n est enregistre.' })
  @ApiUnprocessableEntityResponse({ description: 'VALIDATION_ERROR : lot refuse en entier (fields : events[i].name, events[i].props.cle...).' })
  async analytics(@CurrentUser() user: AuthUser, @Body() body: unknown): Promise<AnalyticsAcceptedView> {
    const [u]: Array<{ analytics_opt_out: boolean }> = await this.ds.query(`SELECT analytics_opt_out FROM users WHERE id = $1`, [user.id]);
    if (u?.analytics_opt_out) {
      throw new AppError('FORBIDDEN', "Mesure d'usage désactivée pour ce compte", { details: { rule: 'ANALYTICS-OPT-OUT' } });
    }
    const dto = (await globalValidationPipe().transform(body, { type: 'body', metatype: AnalyticsDto })) as AnalyticsDto;
    const fields = analyticsBatchErrors(dto.events);
    if (Object.keys(fields).length) throw Errors.validation(fields, 'Evenements invalides');
    const q = analyticsInsert(user.id, dto.events);
    await this.ds.query(q.sql, q.params);
    return { accepted: dto.events.length };
  }

  @ApiBearerAuth()
  @Get('feature-flags')
  async flags(@CurrentUser() user: AuthUser) {
    const u = (await this.ds.getRepository(User).findOne({ where: { id: user.id } }))!;
    const ent = await this.entitlements.forUser(user.id, false);
    const flags = await this.ds.getRepository(FeatureFlag).find();
    const bucket = parseInt(createHash('sha256').update(user.id).digest('hex').slice(0, 8), 16) % 100;
    const out: Record<string, boolean> = {};
    for (const f of flags) {
      const r = f.rules ?? {};
      out[f.key] =
        f.enabled &&
        (!r.countries || r.countries.includes(u.country)) &&
        (!r.plans || (ent.plan !== null && r.plans.includes(ent.plan))) &&
        (r.percent === undefined || bucket < r.percent);
    }
    return { flags: out };
  }

  /** "Être rappelé" form of the public site. */
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Post('leads')
  @HttpCode(201)
  async lead(@Body() dto: LeadDto, @Ip() ip: string) {
    // No country on the public form: E.164 only (a national number would need a coded calling code).
    const phone = normalisePhone(dto.phone);
    if (!E164.test(phone)) throw Errors.validation({ phone: phoneFormatError() });
    const l = await this.ds.getRepository(Lead).save({ phone, name: dto.name ?? null, source: dto.source, ip_hash: createHash('sha256').update(ip ?? '').digest('hex').slice(0, 16) });
    return { id: l.id, received: true };
  }
}
