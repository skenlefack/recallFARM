import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiExtraModels, ApiOperation, ApiOkResponse, ApiProperty, ApiPropertyOptional, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { CoverageCellMaskedView, CoverageCellShownView, DashboardErrorView, DashboardView } from './organisations.views';
import { IsArray, IsIn, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth';
import { Errors } from '../common/errors';
import { decodeCursor, encodeCursor, PageQuery } from '../common/pagination';
import { OrganisationsService } from './organisations.service';

/** Codes and aliases of the packs: ASCII, snake case (ENGINES §4: 1 to 50 characters, may start with a digit; letters of either case accepted, aliases are normalised server side). */
const SNAKE_ASCII = /^[A-Za-z0-9_]{1,50}$/;

export class DashboardQuery {
  @ApiPropertyOptional({ example: '2026-W44' }) @IsOptional() @Matches(/^\d{4}-W\d{2}$/) week?: string;
  @ApiPropertyOptional({ description: 'Alias de spéculation déclaré par un pack filière (tous ses alias sont retenus)', example: 'speculation_a' }) @IsOptional() @IsString() @MaxLength(64) @Matches(SNAKE_ASCII) speculation?: string;
  @ApiPropertyOptional({ description: 'Code de maladie. Absent : première maladie à déclaration obligatoire des packs servis dont l’espèce est portée par une entité de la filière retenue (toutes les filières sans filtre) ; aucune : 422 fields.disease', example: 'maladie_a' }) @IsOptional() @IsString() @MaxLength(64) @Matches(SNAKE_ASCII) disease?: string;
}

export class OrgFarmsQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(100) q?: string;
}

export class OrgRemindersQuery extends PageQuery {
  @ApiPropertyOptional({ description: 'ouvert|en_retard|aujourdhui|a_venir|envoye|confirme|annule' }) @IsOptional() @IsString() status?: string;
}

export class AddMemberDto {
  @ApiProperty({ example: '+237690000123' }) @IsString() phone: string;
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(120) name?: string;
  @ApiProperty({ enum: ['proprietaire', 'membre', 'agent', 'veterinaire', 'admin', 'prestataire'] }) @IsString() role: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsUUID('4', { each: true }) farmer_scope?: string[];
}

export class PatchMemberDto {
  @ApiPropertyOptional() @IsOptional() @IsString() role?: string;
  @ApiPropertyOptional({ type: [String] }) @IsOptional() @IsArray() @IsUUID('4', { each: true }) farmer_scope?: string[];
  @ApiPropertyOptional({ enum: ['invite', 'actif', 'retire'] }) @IsOptional() @IsIn(['invite', 'actif', 'retire']) status?: string;
}

async function page<T>(q: PageQuery, fetch: (offset: number, take: number) => Promise<T[]>) {
  const limit = q.limit ?? 50;
  const offset = decodeCursor(q.cursor);
  const rows = await fetch(offset, limit + 1);
  return { data: rows.slice(0, limit), next_cursor: rows.length > limit ? encodeCursor(offset + limit) : null };
}

@ApiExtraModels(CoverageCellMaskedView, CoverageCellShownView)
@ApiTags('organisations')
@ApiBearerAuth()
@Controller()
export class OrganisationsController {
  constructor(private readonly orgs: OrganisationsService) {}

  @Get('organisations/:id')
  get(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.orgs.get(u, id);
  }

  @ApiOperation({ description: "Gestionnaires de l'organisation (admin, proprietaire) et rôle plateforme `support` : toute la liste avec user_id et phone. Tout autre membre, le vétérinaire compris : uniquement sa propre ligne (jamais le user_id ni le téléphone d'un autre) ; le nombre de membres est dans GET /organisations/{id}." })
  @Get('organisations/:id/members')
  members(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: PageQuery) {
    return page(q, (o, t) => this.orgs.members(u, id, o, t));
  }

  @ApiOperation({ description: "Gestionnaires d'organisation (admin, proprietaire) seulement, le vétérinaire n'en est pas un (01 §3.2). Personne n'accorde un rôle supérieur au sien (admin > proprietaire > veterinaire > agent, membre, prestataire) : 403. `support` est en lecture seule : 403." })
  @Post('organisations/:id/members')
  addMember(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: AddMemberDto) {
    return this.orgs.addMember(u, id, dto);
  }

  @ApiOperation({ description: "403 : rôle supérieur au sien (cible ou rôle demandé), modification de sa propre adhésion, `support`. 409 : le dernier admin actif ne peut être ni rétrogradé ni retiré." })
  @Patch('members/:id')
  patchMember(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: PatchMemberDto) {
    return this.orgs.patchMember(u, id, dto);
  }

  @ApiOperation({ description: "403 : retrait d'un rôle supérieur au sien (seul un admin retire un admin), `support`. 409 : le dernier admin actif ne peut être retiré." })
  @Delete('members/:id')
  @HttpCode(204)
  async removeMember(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.orgs.removeMember(u, id);
  }

  @Get('organisations/:id/dashboard')
  @ApiOkResponse({ type: DashboardView })
  @ApiUnprocessableEntityResponse({ type: DashboardErrorView, description: 'VALIDATION_ERROR : fields.disease (aucune maladie par defaut ou maladie inconnue des packs resolus), fields.week, fields.id (identifiant d organisation qui n est pas un UUID)' })
  dashboard(@CurrentUser() u: AuthUser, @Param('id', new ParseUUIDPipe({ exceptionFactory: () => Errors.validation({ id: 'UUID attendu' }) })) id: string, @Query() q: DashboardQuery) {
    return this.orgs.dashboard(u, id, q.week, q.speculation, q.disease);
  }

  @Get('organisations/:id/farms')
  farms(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: OrgFarmsQuery) {
    return page(q, (o, t) => this.orgs.farms(u, id, q.q, o, t));
  }

  @Get('organisations/:id/reminders')
  reminders(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Query() q: OrgRemindersQuery) {
    return page(q, (o, t) => this.orgs.reminders(u, id, q.status, o, t));
  }
}
