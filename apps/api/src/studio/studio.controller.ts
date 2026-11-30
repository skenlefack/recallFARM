import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOkResponse, ApiParam, ApiProperty, ApiPropertyOptional, ApiTags, ApiTooManyRequestsResponse, ApiUnprocessableEntityResponse, getSchemaPath } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth';
import { PACK_VERSION } from '../params/engine/semver';
import { StudioService } from './studio.service';
import { StudioRunThrottlerGuard, StudioTestThrottlerGuard } from './studio-throttler.guard';

export class CreateDraftDto {
  @ApiPropertyOptional({ example: '1.0.1' }) @IsOptional() @Matches(PACK_VERSION, { message: 'version MAJOR.MINOR.PATCH numérique attendue (ex. 1.2.0)' }) version?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) changelog?: string;
}

export class PatchVersionDto {
  @ApiProperty({ type: 'object', additionalProperties: true }) @IsObject() content: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(2000) changelog?: string;
}

export class ReviewDto {
  @ApiProperty({ enum: ['approuve', 'refuse', 'commentaire'] }) @IsIn(['approuve', 'refuse', 'commentaire']) decision: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(4000) comments?: string;
}

/** Lifts the error "entity type removed or changed species while subjects use it" (ENGINES.md §4.5, four eyes). */
export class ForceEntitiesDto {
  @ApiProperty({ minLength: 10, maxLength: 1000, example: 'Entite dog deplacee vers filiere.b, sujets repris par le repli' })
  @IsString() @MinLength(10) @MaxLength(1000) reason: string;
}

/** Forcing request recorded by the first forced publication or rollback attempt, shown to the reviewer (ENGINES.md §4.5). */
export class ForceRequestView {
  @ApiProperty({ example: 'Entite dog deplacee vers filiere.b' }) reason: string;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'integer' }, example: { dog: 41 }, description: 'Sujets concernes par type au moment de la demande (les comptes reels sont journalises a la publication)' })
  subjects: Record<string, number>;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) requested_by: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) at: string;
}

const FORCE_REQUEST_REF = { $ref: getSchemaPath(ForceRequestView) };

/** One issue of a validation (path in the pack, message for the author). */
export class ValidationIssueDto {
  @ApiProperty({ example: 'objects[2].when' }) path: string;
  @ApiProperty({ example: 'condition obligatoire' }) message: string;
}

/** Answer of POST /studio/versions/{id}/validate (StudioService.validate). */
export class ValidationResultDto {
  @ApiProperty({ description: 'Aucune erreur (les erreurs forcables comptent)' }) valid: boolean;
  @ApiProperty({ type: [ValidationIssueDto] }) errors: ValidationIssueDto[];
  @ApiPropertyOptional({ type: [ValidationIssueDto], description: 'Avertissements non bloquants ; absent s il n y en a pas' }) warnings?: ValidationIssueDto[];
  @ApiPropertyOptional({ type: [ValidationIssueDto], description: "Erreurs de retrait d'entite que force_entities peut lever (aussi dans errors) ; absent s'il n'y en a pas (ENGINES.md §4.5)" })
  forcible?: ValidationIssueDto[];
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'integer' }, example: { dog: 41 }, description: 'Sujets concernes par type, present avec forcible' })
  forced_counts?: Record<string, number>;
}

const ISSUES = { type: 'array', items: { $ref: getSchemaPath(ValidationIssueDto) } };

/**
 * Schema of the validation answer, written out (same properties as ValidationResultDto, checked by the contract test) so
 * that a client reading the response schema finds its properties without resolving a $ref.
 */
const VALIDATION_RESPONSE = {
  type: 'object',
  required: ['valid', 'errors'],
  properties: {
    valid: { type: 'boolean' },
    errors: ISSUES,
    warnings: { ...ISSUES, description: "Absent s'il n'y en a pas" },
    forcible: { ...ISSUES, description: "Erreurs de retrait d'entite que force_entities peut lever (aussi dans errors) ; absent s'il n'y en a pas" },
    forced_counts: { type: 'object', additionalProperties: { type: 'integer' }, description: 'Sujets concernes par type, present avec forcible' },
  },
};

/** Version of the studio: documented here for its forcing request only (the rest of the payload is open). */
const VERSION_RESPONSE = {
  type: 'object',
  additionalProperties: true,
  required: ['force_request'],
  properties: { force_request: { oneOf: [FORCE_REQUEST_REF, { type: 'null' }], description: 'Derniere demande de forcage (motif, sujets, demandeur) ; null sans demande' } },
};

/** 422 of a publication or rollback: business rule (RG-PAR-01, RG-PAR-04) with its details. */
const PUBLICATION_422 = {
  description: "Regle metier : RG-PAR-01 (erreurs de validation ; `forcible` si seules des erreurs de retrait d'entite restent) ou RG-PAR-04 (quatre yeux ; `force_request` : demande de forcage a faire approuver)",
  schema: {
    type: 'object',
    required: ['error'],
    properties: {
      error: {
        type: 'object',
        required: ['code', 'message'],
        additionalProperties: true,
        properties: {
          code: { type: 'string', example: 'BUSINESS_RULE' },
          message: { type: 'string' },
          details: {
            type: 'object',
            additionalProperties: true,
            properties: {
              rule: { type: 'string', enum: ['RG-PAR-01', 'RG-PAR-04', 'RG-PAR-06'] },
              errors: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, message: { type: 'string' } } } },
              forcible: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, message: { type: 'string' } } } },
              force_request: FORCE_REQUEST_REF,
            },
          },
        },
      },
    },
  },
};

const FORCE_DESCRIPTION =
  "Force la publication malgre l'erreur « type d'entite retire ou change d'espece » (ENGINES.md §4.5) ; exige l'approbation d'une autre personne de role relecteur (publication : relecture de la version ; retour arriere : relecture de la version cible enregistree apres son retrait). Trace : ligne force_entities de param_publications. Aucune autre erreur ne se force.";

export class PublishDto {
  @ApiPropertyOptional({ example: 10, description: 'Progressive rollout percentage (RG-PAR-07); omit or 100 for everyone' })
  @IsOptional() @IsInt() @Min(1) @Max(100) rollout_pct?: number;
  @ApiPropertyOptional({ type: ForceEntitiesDto, description: FORCE_DESCRIPTION }) @IsOptional() @ValidateNested() @Type(() => ForceEntitiesDto) force_entities?: ForceEntitiesDto;
}

export class RollbackDto {
  @ApiProperty({ example: '1.0.0' }) @Matches(PACK_VERSION, { message: 'version MAJOR.MINOR.PATCH numérique attendue (ex. 1.2.0)' }) to_version: string;
  @ApiProperty() @IsString() @MaxLength(1000) reason: string;
  @ApiPropertyOptional({ type: ForceEntitiesDto, description: FORCE_DESCRIPTION }) @IsOptional() @ValidateNested() @Type(() => ForceEntitiesDto) force_entities?: ForceEntitiesDto;
}

export class SimulateProtocolDto {
  @ApiProperty() @IsUUID() version_id: string;
  @ApiProperty({ example: 'protocole_a' }) @IsString() protocol_code: string;
  @ApiProperty({ example: '2026-11-01' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) birth_or_start_date: string;
}

@ApiExtraModels(ForceRequestView, ValidationIssueDto, ValidationResultDto)
@ApiTags('studio')
@ApiBearerAuth()
@Controller('studio')
export class StudioController {
  constructor(private readonly studio: StudioService) {}

  @Get('packs')
  async packs(@CurrentUser() u: AuthUser) {
    return { data: await this.studio.listPacks(u), next_cursor: null };
  }

  @Get('packs/:code/versions')
  async versions(@CurrentUser() u: AuthUser, @Param('code') code: string) {
    return { data: await this.studio.versions(u, code), next_cursor: null };
  }

  @Post('packs/:code/versions')
  createDraft(@CurrentUser() u: AuthUser, @Param('code') code: string, @Body() dto: CreateDraftDto) {
    return this.studio.createDraft(u, code, dto);
  }

  @Post('packs/:code/rollback')
  @HttpCode(200)
  @ApiUnprocessableEntityResponse(PUBLICATION_422)
  rollback(@CurrentUser() u: AuthUser, @Param('code') code: string, @Body() dto: RollbackDto) {
    return this.studio.rollback(u, code, dto);
  }

  @Get('versions/:id')
  @ApiOkResponse({ description: 'Version, revues, tests et demande de forcage', schema: VERSION_RESPONSE })
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.studio.get(u, id);
  }

  @Patch('versions/:id')
  patch(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchVersionDto) {
    return this.studio.patch(u, id, dto);
  }

  @Post('versions/:id/validate')
  @HttpCode(200)
  @UseGuards(StudioRunThrottlerGuard)
  @ApiTooManyRequestsResponse({ description: 'RATE_LIMITED : trop de validations ou simulations par utilisateur et par minute' })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ description: 'Resultat de la validation (schema, surcharges, telephone, fuseau, metadonnees filiere)', schema: VALIDATION_RESPONSE })
  validate(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string): Promise<ValidationResultDto> {
    return this.studio.validate(u, id);
  }

  @Post('versions/:id/test')
  @HttpCode(200)
  @UseGuards(StudioTestThrottlerGuard)
  @ApiTooManyRequestsResponse({ description: 'RATE_LIMITED : trop de jeux de tests par utilisateur et par minute' })
  @ApiOkResponse({ description: 'Resultats des jeux de tests (schema, moteurs croises, resolution, dores, simulation)' })
  test(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.studio.test(u, id);
  }

  @Post('versions/:id/submit')
  @HttpCode(200)
  submit(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.studio.submit(u, id);
  }

  @Post('versions/:id/reviews')
  review(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewDto) {
    return this.studio.review(u, id, dto);
  }

  @Post('versions/:id/publish')
  @HttpCode(200)
  @ApiUnprocessableEntityResponse(PUBLICATION_422)
  publish(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PublishDto) {
    return this.studio.publish(u, id, dto);
  }

  @Get('versions/:id/diff')
  diff(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.studio.diff(u, id);
  }

  @Post('simulate-protocol')
  @HttpCode(200)
  @UseGuards(StudioRunThrottlerGuard)
  @ApiTooManyRequestsResponse({ description: 'RATE_LIMITED : trop de validations ou simulations par utilisateur et par minute' })
  @ApiOkResponse({ description: 'Calendrier simule du protocole' })
  simulate(@CurrentUser() u: AuthUser, @Body() dto: SimulateProtocolDto) {
    return this.studio.simulateProtocol(u, dto);
  }
}
