import { Body, Controller, Get, Inject, HttpCode, HttpStatus, Param, ParseIntPipe, Patch, Post, Put, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateIf, ValidateNested } from 'class-validator';
import type { Response } from 'express';
import { AuthUser, CurrentUser, hasPlatformRole } from '../../common/auth';
import { AppError, Errors } from '../../common/errors';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { AggregatorTestService } from './aggregator-tests.service';
import { AggregatorService } from './aggregator.service';
import { MoneyDto } from '../../health/dto';
import { PAYMENT_TEMPLATES, PaymentTemplateView, TemplateSourcePort } from './aggregator.types';

const CODE = /^[a-z0-9][a-z0-9_-]{1,40}$/;
const MODES = ['integration', 'production'] as const;

export class AggregatorCreateDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') id: string;
  @ApiProperty({ pattern: CODE.source }) @Matches(CODE) code: string;
  @ApiProperty({ minLength: 2, maxLength: 80 }) @IsString() @MinLength(2) @MaxLength(80) label: string;
  @ApiProperty({ enum: ['modele', 'fichier', 'vide'] }) @IsIn(['modele', 'fichier', 'vide']) source: 'modele' | 'fichier' | 'vide';
  @ApiPropertyOptional() @ValidateIf((o: AggregatorCreateDto) => o.source === 'modele') @IsString() template_code?: string;
  @ApiPropertyOptional() @ValidateIf((o: AggregatorCreateDto) => o.source === 'fichier') @IsString() file_connector?: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string', maxLength: 500 } }) @IsOptional() @IsObject() params?: Record<string, string>;
  @ApiPropertyOptional({ default: false, description: 'A mettre a true pour creer en base un code deja porte par un connecteur du fichier : des la creation (meme en brouillon) ce connecteur n’est plus servi et ses moyens ferment jusqu’a l’activation et l’ecriture de la table (D1). Sans lui : 409 PAY-AGG-CODE, details.reason = fichier.' })
  @IsOptional() @IsBoolean() mask_file_connector?: boolean;
}

export class AggregatorPatchDto {
  @ApiProperty({ minLength: 2, maxLength: 80 }) @IsString() @MinLength(2) @MaxLength(80) label: string;
}

export class AggregatorVersionCreateDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') id: string;
  @ApiPropertyOptional({ minimum: 1, description: 'Version a copier (defaut : l’active)' }) @IsOptional() @IsInt() @Min(1) based_on?: number;
  @ApiPropertyOptional({ type: 'object' }) @IsOptional() @IsObject() descriptor?: Record<string, unknown>;
  @ApiPropertyOptional({ enum: MODES }) @IsOptional() @IsIn(MODES) mode?: 'integration' | 'production';
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string', maxLength: 500 } }) @IsOptional() @IsObject() params?: Record<string, string>;
}

export class AggregatorVersionUpdateDto {
  @ApiProperty({ type: 'object' }) @IsObject() descriptor: Record<string, unknown>;
  @ApiPropertyOptional({ enum: MODES }) @IsOptional() @IsIn(MODES) mode?: 'integration' | 'production';
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string', maxLength: 500 } }) @IsOptional() @IsObject() params?: Record<string, string>;
}

export class ReasonDto {
  @ApiProperty({ minLength: 3, maxLength: 300, description: 'Motif journalise dans audit_log.' }) @IsString() @MinLength(3) @MaxLength(300) reason: string;
}

export class ApproveDto {
  @ApiPropertyOptional({ maxLength: 500 }) @IsOptional() @IsString() @MaxLength(500) comment?: string;
}

export class RejectDto {
  @ApiProperty({ minLength: 3, maxLength: 500 }) @IsString() @MinLength(3) @MaxLength(500) comment: string;
}

/** Contract AggregatorTestDto. Unknown fields are refused by the global pipe (whitelist + forbid). */
export class AggregatorTestDto {
  @ApiProperty({ format: 'uuid' }) @IsUUID('4') id: string;
  @ApiProperty({ enum: ['connexion', 'solde', 'paiement_plafonne'] }) @IsIn(['connexion', 'solde', 'paiement_plafonne']) kind: 'connexion' | 'solde' | 'paiement_plafonne';
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) version: number;
  @ApiPropertyOptional({ pattern: '^[A-Z]{2}$', description: 'Pays d’un pack publie (variable {{country}})' }) @IsOptional() @Matches(/^[A-Z]{2}$/) country?: string;
  @ApiPropertyOptional({ pattern: '^[a-z0-9_]{2,30}$' }) @IsOptional() @Matches(/^[a-z0-9_]{2,30}$/) method?: string;
  @ApiPropertyOptional({ pattern: '^\\+[1-9]\\d{7,14}$' }) @IsOptional() @Matches(/^\+[1-9]\d{7,14}$/) phone?: string;
  @ApiPropertyOptional({ type: MoneyDto }) @IsOptional() @ValidateNested() @Type(() => MoneyDto) amount?: MoneyDto;
}

export class JournalQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: 200, default: 50 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
  @ApiPropertyOptional({ description: 'Curseur opaque (next_cursor)' }) @IsOptional() @IsString() cursor?: string;
}

/** Templates of PAYMENT_TEMPLATES_DIR (contract PaymentTemplates_list): what can be created without writing code. Reading: platform_admin and ops. */
@ApiTags('billing')
@ApiBearerAuth()
@Controller('admin/payment-templates')
export class PaymentTemplatesController {
  constructor(@Inject(PAYMENT_TEMPLATES) private readonly templates: TemplateSourcePort) {}

  @Get()
  @ApiOperation({ summary: 'Modeles disponibles (fichiers de PAYMENT_TEMPLATES_DIR) : champs a saisir, hotes, moyens, variables de repli (jamais leur valeur)' })
  list(@CurrentUser() user: AuthUser): { data: PaymentTemplateView[] } {
    if (!hasPlatformRole(user, 'ops')) throw Errors.forbidden();
    return { data: this.templates.list() };
  }
}

/**
 * Aggregators of payment (ADR-017 D9): list, sheet, versions and their cycle, suspension, journal. Contract:
 * docs/contracts/paiement-agregateurs.openapi.json. Reading: platform roles `platform_admin` and `ops`; writing: `platform_admin`.
 * Secrets (S-04), tests (I-07) and the routing table (B-04) are other routes of the same family, owned elsewhere.
 */
@ApiTags('billing')
@ApiBearerAuth()
@Controller('admin/payment-aggregators')
export class AggregatorController {
  constructor(private readonly svc: AggregatorService, private readonly tests: AggregatorTestService) {}

  @Get()
  @ApiOperation({ summary: 'Liste : etat, sante, defaut, moyens couverts, source' })
  list(@CurrentUser() user: AuthUser) {
    return this.svc.list(user);
  }

  @Post()
  @ApiOperation({ summary: 'Cree un agregateur (brouillon v1) depuis un modele ou vide. Idempotent par id.' })
  async create(@CurrentUser() user: AuthUser, @Body() dto: AggregatorCreateDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.svc.create(user, dto);
    res.status(r.created ? HttpStatus.CREATED : HttpStatus.OK);
    return r.view;
  }

  @Get(':code')
  @ApiOperation({ summary: 'Fiche : parametres, etat des secrets (jamais leur valeur), URL de rappel, hotes, version active' })
  get(@CurrentUser() user: AuthUser, @Param('code') code: string) {
    return this.svc.get(user, code);
  }

  @Patch(':code')
  @ApiOperation({ summary: 'Change le libelle (sans effet sur l’execution)' })
  rename(@CurrentUser() user: AuthUser, @Param('code') code: string, @Body() dto: AggregatorPatchDto) {
    return this.svc.rename(user, code, dto.label);
  }

  @Get(':code/versions')
  @ApiOperation({ summary: 'Historique des versions (plus recente d’abord)' })
  versions(@CurrentUser() user: AuthUser, @Param('code') code: string) {
    return this.svc.versions(user, code);
  }

  @Post(':code/versions')
  @ApiOperation({ summary: 'Nouveau brouillon (copie de based_on, ou descripteur fourni). Un seul brouillon ouvert. Idempotent par id.' })
  createVersion(@CurrentUser() user: AuthUser, @Param('code') code: string, @Body() dto: AggregatorVersionCreateDto) {
    return this.svc.createVersion(user, code, dto);
  }

  @Get(':code/versions/:version')
  @ApiOperation({ summary: 'Version : descripteur, empreinte, generations de secrets, approbations, tests, diff avec la version active' })
  version(@CurrentUser() user: AuthUser, @Param('code') code: string, @Param('version', ParseIntPipe) version: number) {
    return this.svc.version(user, code, version);
  }

  @Put(':code/versions/:version')
  @ApiOperation({ summary: 'Modifie un brouillon (refus si soumise ou plus loin)' })
  updateVersion(@CurrentUser() user: AuthUser, @Param('code') code: string, @Param('version', ParseIntPipe) version: number, @Body() dto: AggregatorVersionUpdateDto) {
    return this.svc.updateVersion(user, code, version, dto);
  }

  @Post(':code/versions/:version/submit')
  @HttpCode(200)
  @ApiOperation({ summary: 'brouillon -> soumise : validation, secrets definis, test « connexion » reussi sur cette empreinte' })
  submit(@CurrentUser() user: AuthUser, @Param('code') code: string, @Param('version', ParseIntPipe) version: number) {
    return this.svc.submit(user, code, version);
  }

  @Post(':code/versions/:version/approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'soumise -> approuvee, par un administrateur qui n’a ni ecrit la version ni defini ses secrets (quatre yeux, RG-PAR-04)' })
  approve(@CurrentUser() user: AuthUser, @Param('code') code: string, @Param('version', ParseIntPipe) version: number, @Body() dto: ApproveDto) {
    return this.svc.approve(user, code, version, dto.comment);
  }

  @Post(':code/versions/:version/reject')
  @HttpCode(200)
  @ApiOperation({ summary: 'soumise -> brouillon, avec commentaire' })
  reject(@CurrentUser() user: AuthUser, @Param('code') code: string, @Param('version', ParseIntPipe) version: number, @Body() dto: RejectDto) {
    return this.svc.reject(user, code, version, dto.comment);
  }

  @Post(':code/versions/:version/activate')
  @HttpCode(200)
  @ApiOperation({ summary: 'approuvee -> active (l’ancienne active -> retiree) ; incremente la generation de configuration' })
  activate(@CurrentUser() user: AuthUser, @Param('code') code: string, @Param('version', ParseIntPipe) version: number, @Body() dto: ReasonDto) {
    return this.svc.activate(user, code, version, dto.reason);
  }

  @Get(':code/tests')
  @ApiOperation({ summary: 'Tests passes (rapports masques : jamais de message ni de corps de l’agregateur). platform_admin et ops.' })
  testsList(@CurrentUser() user: AuthUser, @Param('code') code: string) {
    return this.tests.list(user, code);
  }

  @Post(':code/tests')
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Lance un test. connexion (sonde, sans argent) et solde : platform_admin ou ops, toute version. paiement_plafonne (vrai paiement, purpose test, exclu des droits, montant <= plafond du mode) : platform_admin seul, version approuvee ou active. 5 tests par minute et par administrateur (429). 422 : PAY-AGG-TEST-KIND, PAY-AGG-TEST-UNAPPROVED, PAY-AGG-ENV-FORBIDDEN, PAY-LIMIT.',
  })
  async runTest(@CurrentUser() user: AuthUser, @Param('code') code: string, @Body() dto: AggregatorTestDto, @Res({ passthrough: true }) res: Response) {
    try {
      return await this.tests.run(user, code, dto);
    } catch (e) {
      // 429 PAY-AGG-TEST-RATE: the delay is also the Retry-After header (seconds, at least 1).
      if (e instanceof AppError && e.code === 'RATE_LIMITED') res.setHeader('Retry-After', String(e.extra.details?.retry_after_s ?? 1));
      throw e;
    }
  }

  @Post(':code/suspend')
  @HttpCode(200)
  @ApiOperation({ summary: 'Arret d’urgence : plus aucun nouveau paiement par cet agregateur. Rappels, statuts et remboursements continuent.' })
  suspend(@CurrentUser() user: AuthUser, @Param('code') code: string, @Body() dto: ReasonDto) {
    return this.svc.suspend(user, code, dto.reason);
  }

  @Post(':code/resume')
  @HttpCode(200)
  @ApiOperation({ summary: 'Reprise sur la version active deja approuvee' })
  resume(@CurrentUser() user: AuthUser, @Param('code') code: string, @Body() dto: ReasonDto) {
    return this.svc.resume(user, code, dto.reason);
  }

  @Get(':code/journal')
  @ApiOperation({ summary: 'Journal (audit_log, entity = payment_aggregator), pagine' })
  async journal(@CurrentUser() user: AuthUser, @Param('code') code: string, @Query() q: JournalQuery) {
    const limit = q.limit ?? 50;
    const offset = decodeCursor(q.cursor);
    const r = await this.svc.journal(user, code, limit, offset);
    return { data: r.data, next_cursor: r.hasMore ? encodeCursor(offset + limit) : null };
  }
}
