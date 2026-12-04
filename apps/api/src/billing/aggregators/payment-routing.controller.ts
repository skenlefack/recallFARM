import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayUnique, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/auth';
import { PaymentRoutingService } from './payment-routing.service';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { JournalQuery, ReasonDto } from './aggregator.controller';

const COUNTRY = /^[A-Z]{2}$/;
const METHOD = /^[a-z0-9_]{2,30}$/;
const COVERAGE_KEY = /^[A-Z]{2}:[a-z0-9_]{2,30}$/;

export class RouteDto {
  @ApiPropertyOptional({ type: String, nullable: true, pattern: COUNTRY.source, description: 'null ou absent = tout pays (route par defaut)' })
  @IsOptional()
  @Matches(COUNTRY)
  country?: string | null;
  @ApiProperty({ pattern: METHOD.source, description: 'Code de moyen d’un pack pays publie' }) @Matches(METHOD) method: string;
  @ApiProperty({ description: 'Code de l’agregateur' }) @IsString() @MinLength(2) @MaxLength(41) aggregator: string;
  @ApiProperty({ minimum: 1, maximum: 9, description: '1 = priorite la plus haute' }) @IsInt() @Min(1) @Max(9) priority: number;
  @ApiPropertyOptional({ minimum: 0, maximum: 100, default: 100, description: 'Partage a priorite egale : HMAC(sel serveur, payment_id)' }) @IsOptional() @IsInt() @Min(0) @Max(100) weight?: number;
  @ApiPropertyOptional({ default: true }) @IsOptional() @IsBoolean() enabled?: boolean;
}

export class RoutingSettingsDto {
  @ApiPropertyOptional({ minimum: 30, maximum: 3600, default: 300 }) @IsOptional() @IsInt() @Min(30) @Max(3600) breaker_window_s?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 5 }) @IsOptional() @IsInt() @Min(1) @Max(100) breaker_min_calls?: number;
  @ApiPropertyOptional({ minimum: 10, maximum: 100, default: 50 }) @IsOptional() @IsInt() @Min(10) @Max(100) breaker_failure_ratio_pct?: number;
  @ApiPropertyOptional({ minimum: 10, maximum: 3600, default: 120 }) @IsOptional() @IsInt() @Min(10) @Max(3600) breaker_open_s?: number;
  @ApiPropertyOptional({ minimum: 5, maximum: 25, default: 25, description: 'Delai maximal de l’initiation (une seule tentative)' }) @IsOptional() @IsInt() @Min(5) @Max(25) initiate_budget_s?: number;
}

export class PaymentRoutingDto {
  @ApiProperty({ description: 'payment_config_state.generation lue avec GET (concurrence optimiste)' }) @IsInt() @Min(0) expected_generation: number;
  @ApiProperty({ type: [RouteDto], maxItems: 200 }) @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => RouteDto) routes: RouteDto[];
  @ApiPropertyOptional({ type: RoutingSettingsDto }) @IsOptional() @ValidateNested() @Type(() => RoutingSettingsDto) settings?: RoutingSettingsDto;
  @ApiPropertyOptional({ type: [String], maxItems: 200, uniqueItems: true, pattern: COVERAGE_KEY.source, description: 'Cles PAYS:moyen (pays explicite, jamais *) volontairement laissees sans route ; meme forme que details.uncovered de PAY-ROUTE-COVERAGE.' })
  @IsOptional() @IsArray() @ArrayMaxSize(200) @ArrayUnique() @Matches(COVERAGE_KEY, { each: true }) accept_uncovered?: string[];
  @ApiProperty({ minLength: 3, maxLength: 300, description: 'Motif journalise dans audit_log.' }) @IsString() @MinLength(3) @MaxLength(300) reason: string;
}

/**
 * Routing of the payments (ADR-017 D4, contract docs/contracts/paiement-agregateurs.openapi.json): the table, the global halt. Reading:
 * `platform_admin` and `ops`; writing: ONE `platform_admin` (Q-PAY-06), reason required, audited in `audit_log`.
 */
@ApiTags('billing')
@ApiBearerAuth()
@Controller('admin/payment-routing')
export class PaymentRoutingController {
  constructor(private readonly svc: PaymentRoutingService) {}

  @Get()
  @ApiOperation({ summary: 'Table de routage, reglages du disjoncteur, source (base ou fichier), arret global' })
  get(@CurrentUser() user: AuthUser) {
    return this.svc.get(user);
  }

  @Put()
  @ApiOperation({ summary: 'Remplace la table entiere (concurrence optimiste par generation, motif obligatoire, un administrateur)' })
  replace(@CurrentUser() user: AuthUser, @Body() dto: PaymentRoutingDto) {
    return this.svc.replace(user, dto);
  }

  @Get('journal')
  @ApiOperation({ summary: 'Journal du routage : remplacements de table, arret global et reprise, du plus recent au plus ancien (curseur opaque)' })
  async journal(@CurrentUser() user: AuthUser, @Query() q: JournalQuery) {
    const limit = q.limit ?? 50;
    const offset = decodeCursor(q.cursor);
    const r = await this.svc.journal(user, limit, offset);
    return { data: r.data, next_cursor: r.hasMore ? encodeCursor(offset + limit) : null };
  }

  @Post('halt')
  @HttpCode(200)
  @ApiOperation({ summary: 'Arret global des nouveaux paiements (422 PAY-SUSPENDED) ; rappels, statuts et remboursements continuent' })
  halt(@CurrentUser() user: AuthUser, @Body() dto: ReasonDto) {
    return this.svc.halt(user, dto.reason);
  }

  @Post('resume')
  @HttpCode(200)
  @ApiOperation({ summary: 'Fin de l’arret global' })
  resume(@CurrentUser() user: AuthUser, @Body() dto: ReasonDto) {
    return this.svc.resume(user, dto.reason);
  }
}
