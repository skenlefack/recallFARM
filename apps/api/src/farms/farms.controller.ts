import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Put, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiOperation, ApiParam, ApiProperty, ApiPropertyOptional, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { ArrayMaxSize, IsArray, IsNumber, IsObject, IsOptional, IsString, IsUUID, Matches, MaxLength } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth';
import { PageQuery, paginate } from '../common/pagination';
import { FarmInput, FarmsService } from './farms.service';
import { FarmSettingsErrorView, FarmSettingsView } from './farms.views';

export class FarmCommonDto {
  @ApiPropertyOptional() @IsOptional() @IsString() region?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() locality?: string;
  @ApiPropertyOptional({ example: 'XAF' }) @IsOptional() @Matches(/^[A-Z]{3}$/) currency?: string;
  @ApiPropertyOptional() @IsOptional() @IsNumber() gps_lat?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() gps_lng?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() area_ha?: number;
  @ApiPropertyOptional() @IsOptional() @IsString() manager_name?: string;
  @ApiPropertyOptional({ type: String, nullable: true, description: "Organisation de rattachement. Seul le propriétaire de l'exploitation la change ou la remet à null (403 sinon). PROVISOIRE, Q-SEC-02." }) @IsOptional() @IsUUID() organisation_id?: string | null;
}

export class FarmPatchDto extends FarmCommonDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @MaxLength(200) name?: string;
  @ApiPropertyOptional({ example: ['volaille', 'chien'] }) @IsOptional() @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) speculations?: string[];
  @ApiPropertyOptional({ example: 'CM' }) @IsOptional() @Matches(/^[A-Z]{2}$/) country?: string;
}

export class FarmDto extends FarmCommonDto {
  @ApiProperty() @IsUUID() id: string;
  @ApiProperty() @IsString() @MaxLength(200) name: string;
  @ApiProperty({ example: ['volaille'] }) @IsArray() @ArrayMaxSize(10) @IsString({ each: true }) speculations: string[];
  @ApiProperty({ example: 'CM' }) @Matches(/^[A-Z]{2}$/) country: string;
}

export class FarmsQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() q?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() organisation_id?: string;
}

export class FarmSettingsDto {
  @ApiPropertyOptional({
    description:
      'Reglages de ferme par cle "<kind>:<code>" d un objet de la pile de la ferme, valeur objet, e.g. {"alert_rule:mortalite_journaliere":{"params":{"seuil_mortalite_jour_pct":2}}}. Remplace tous les reglages enregistres. Ferme fermee par defaut (ADR-015) : une propriete n est acceptee que sous une politique explicite non `verrouillee` du pack ; jamais d expression ni d `override` ; 32768 octets au plus une fois serialise. Sinon 422 RG-PAR-01 avec details.rejected.',
  })
  @IsOptional() @IsObject() overrides?: Record<string, Record<string, unknown>>;
  @ApiPropertyOptional() @IsOptional() @IsObject() targets?: Record<string, unknown>;
  @ApiPropertyOptional() @IsOptional() @IsArray() @IsString({ each: true }) dashboard_kpis?: string[];
  @ApiPropertyOptional({ example: { phone: '+237690000111', name: 'Joseph' } }) @IsOptional() @IsObject() oncall_default?: Record<string, unknown>;
}

@ApiTags('farms')
@ApiBearerAuth()
@Controller('farms')
export class FarmsController {
  constructor(private readonly farms: FarmsService) {}

  @Get()
  list(@CurrentUser() user: AuthUser, @Query() q: FarmsQuery) {
    return paginate(q, (o, t) => this.farms.list(user, q, o, t), (f) => this.farms.serialize(f));
  }

  @Post()
  async create(@CurrentUser() user: AuthUser, @Body() dto: FarmDto) {
    return this.farms.serialize(await this.farms.upsert(user, dto as FarmInput));
  }

  @Get(':id')
  async get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.farms.serialize(await this.farms.get(user, id));
  }

  @ApiOperation({ description: "Écriture (01 §3.2) : propriétaire, administrateur ou proprietaire de l'organisation, agent de sa portée, tant que l'éleveur partage l'exploitation avec l'organisation (consentement partage_organisation, le dernier enregistrement par organisation fait foi) ; jamais le vétérinaire ni `support`. Changer `organisation_id` est réservé au propriétaire et exige son consentement pour l'organisation cible (422 RG-CON-01). Q-SEC-02." })
  @Patch(':id')
  async patch(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FarmPatchDto) {
    return this.farms.serialize(await this.farms.patch(user, id, dto));
  }

  @ApiOperation({ description: "Réservé au propriétaire de l'exploitation : ni un agent, ni un gestionnaire de l'organisation, ni `support` ne la supprime (403). Q-SEC-02." })
  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    await this.farms.remove(user, id);
  }

  @ApiOperation({ description: "Lecture : quiconque lit l'exploitation. `rejected` : entrees de `overrides` que la pile en vigueur rejette (inertes, a corriger ou retirer ; ADR-015). `oncall_default` vaut `{}` pour qui ne peut pas le changer. Q-PAR-WF-06." })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: FarmSettingsView })
  @Get(':id/settings')
  settings(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.farms.settings(user, id);
  }

  @ApiOperation({ description: "Seuils et objectifs (overrides, targets, dashboard_kpis) : propriétaire, administrateur de l'organisation et agent dans sa portée. Téléphone d'astreinte (oncall_default) : propriétaire et administrateur seulement (403 pour l'agent). Le vétérinaire et `support` n'écrivent rien. Q-SEC-02. Réglages (`overrides`) contrôlés avant toute écriture (RG-PAR-01, ADR-015, Q-PAR-WF-06) : clé absente de la pile, valeur non objet, expression, taille, puis résolution des packs ; un seul rejet suffit pour refuser tout le corps (rien n'est enregistré) et chaque rejet est journalisé. Réponse 200 : même forme que la lecture." })
  @ApiParam({ name: 'id', format: 'uuid' })
  @ApiOkResponse({ type: FarmSettingsView })
  @ApiUnprocessableEntityResponse({ type: FarmSettingsErrorView, description: 'BUSINESS_RULE RG-PAR-01 (details.rejected : objet_inconnu, valeur_non_objet, expression, trop_volumineux, puis verrouillee, bornee, ajout_seulement du moteur, puis element_invalide) ou VALIDATION_ERROR (corps invalide)' })
  @Put(':id/settings')
  putSettings(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: FarmSettingsDto) {
    return this.farms.putSettings(user, id, dto);
  }
}
