import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Put, Query, Res } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiHeader, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMinSize, ArrayUnique, IsArray, IsBoolean, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, Max, Min, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth';
import { Errors } from '../common/errors';
import { preferredLang } from './parcours-labels';
import { ParcoursOrgService } from './parcours-org.service';

const PERIOD = /^\d{4}-(Q[1-4]|S[12])$/;
const SLUG = /^[a-z0-9_]{1,50}$/;
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const uuid = () => new ParseUUIDPipe({ exceptionFactory: () => Errors.validation({ orgId: 'UUID attendu' }) });

export class OrgImpactQuery {
  @ApiProperty({ example: '2026-Q4' }) @IsString() @Matches(PERIOD) period: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG) speculation?: string;
}

export class OrgAdjustmentsQuery {
  @ApiProperty({ example: '2026-Q4' }) @IsString() @Matches(PERIOD) period: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @Matches(SLUG) parcours?: string;
  @ApiPropertyOptional({ description: 'Page suivante de by_farm : valeur de l en-tete X-Next-Cursor de la page precedente (500 fermes par page)' }) @IsOptional() @IsUUID() cursor?: string;
}

export class OrgMessagingQuery {
  @ApiPropertyOptional({ example: '2026-12' }) @IsOptional() @IsString() @Matches(/^\d{4}-(0[1-9]|1[0-2])$/) month?: string;
}

class EscalationDto {
  @ApiProperty() @IsInt() @Min(0) @Max(30) after_close_days: number;
  @ApiProperty({ type: [String], enum: ['organisation', 'veterinaire'] }) @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsIn(['organisation', 'veterinaire'], { each: true }) to: string[];
  @ApiProperty() @IsBoolean() critical_only: boolean;
}

class RemindersDto {
  @ApiProperty() @IsInt() @Min(0) @Max(30) before_open_days: number;
  @ApiProperty() @IsBoolean() at_close: boolean;
  @ApiProperty() @IsInt() @Min(0) @Max(30) after_close_days: number;
  @ApiPropertyOptional({ type: EscalationDto, nullable: true }) @IsOptional() @ValidateNested() @Type(() => EscalationDto) escalation?: EscalationDto | null;
}

class QuietHoursDto {
  @ApiProperty({ example: '20:00' }) @IsString() @Matches(HHMM) from: string;
  @ApiProperty({ example: '07:00' }) @IsString() @Matches(HHMM) to: string;
}

/** Ceilings (2 per farm and day, 3 relaunches) are checked by the service: 422 PARC-QUOTA-PLAFOND with details.issues, not a field error. */
class LimitsDto {
  @ApiProperty({ maximum: 2 }) @IsInt() @Min(0) external_per_farm_day: number;
  @ApiProperty({ maximum: 3 }) @IsInt() @Min(0) max_relances_per_task: number;
  @ApiProperty({ type: QuietHoursDto }) @ValidateNested() @Type(() => QuietHoursDto) quiet_hours: QuietHoursDto;
}

class OrgBudgetMoneyDto {
  @ApiProperty() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) amount_minor: number;
  @ApiProperty({ example: 'XAF' }) @IsString() @Matches(/^[A-Z]{3}$/) currency: string;
}

export class OrgMessagingDto {
  @ApiProperty({ type: RemindersDto }) @ValidateNested() @Type(() => RemindersDto) reminders: RemindersDto;
  @ApiProperty({ type: LimitsDto }) @ValidateNested() @Type(() => LimitsDto) limits: LimitsDto;
  @ApiPropertyOptional({ type: OrgBudgetMoneyDto, nullable: true }) @IsOptional() @ValidateNested() @Type(() => OrgBudgetMoneyDto) monthly_budget?: OrgBudgetMoneyDto | null;
}

/** Structure views of the breeding paths (docs/contracts/parcours.openapi.json: Impact_org, Adjustments_org, OrgMessaging_get, OrgMessaging_put). */
@ApiTags('organisations')
@ApiBearerAuth()
@Controller()
export class ParcoursOrgController {
  constructor(private readonly svc: ParcoursOrgService) {}

  @Get('organisations/:orgId/parcours-impact')
  @ApiOperation({ operationId: 'Impact_org', summary: 'Apport agrege pour la Structure (k >= 5 fermes consentantes), lu dans les instantanes nocturnes' })
  @ApiHeader({ name: 'Accept-Language', required: false })
  impact(@CurrentUser() u: AuthUser, @Param('orgId', uuid()) orgId: string, @Query() q: OrgImpactQuery, @Headers('accept-language') lang?: string) {
    return this.svc.impact(u, orgId, q.period, q.speculation, preferredLang(lang));
  }

  @Get('organisations/:orgId/parcours-execution')
  @ApiOperation({ operationId: 'Execution_org', summary: 'Execution agregee des parcours (taux au pas de 500 et medianes, k >= 5 proprietaires), lue dans les instantanes nocturnes' })
  @ApiHeader({ name: 'Accept-Language', required: false })
  execution(@CurrentUser() u: AuthUser, @Param('orgId', uuid()) orgId: string, @Query() q: OrgImpactQuery, @Headers('accept-language') lang?: string) {
    return this.svc.execution(u, orgId, q.period, q.speculation, preferredLang(lang));
  }

  @Get('organisations/:orgId/parcours-adjustments')
  @ApiOperation({ operationId: 'Adjustments_org', summary: 'Ajustements des membres : agreges (instantane), ou par ferme sous consentement et dans le farmer_scope d un agent' })
  @ApiHeader({ name: 'Accept-Language', required: false })
  async adjustments(
    @CurrentUser() u: AuthUser,
    @Param('orgId', uuid()) orgId: string,
    @Query() q: OrgAdjustmentsQuery,
    @Res({ passthrough: true }) res: Response,
    @Headers('accept-language') lang?: string,
  ) {
    const { nextCursor, ...view } = await this.svc.adjustments(u, orgId, q.period, q.parcours, preferredLang(lang), q.cursor);
    if (nextCursor) res.setHeader('X-Next-Cursor', nextCursor);
    return view;
  }

  @Get('organisations/:orgId/parcours-messaging')
  @ApiOperation({ operationId: 'OrgMessaging_get', summary: 'Messages et quotas de la Structure : regles, plafonds P-12, consommation et cout du mois' })
  messaging(@CurrentUser() u: AuthUser, @Param('orgId', uuid()) orgId: string, @Query() q: OrgMessagingQuery) {
    return this.svc.messaging(u, orgId, q.month);
  }

  @Put('organisations/:orgId/parcours-messaging')
  @ApiOperation({ operationId: 'OrgMessaging_put', summary: 'Ecrit task_tracking_policy dans le BROUILLON du pack org (publication par le studio des packs)' })
  putMessaging(@CurrentUser() u: AuthUser, @Param('orgId', uuid()) orgId: string, @Body() dto: OrgMessagingDto) {
    return this.svc.putMessaging(u, orgId, dto);
  }
}
