import { Body, Controller, Get, HttpCode, Post, Query, Res, ServiceUnavailableException } from '@nestjs/common';
import type { Response } from 'express';
import { ApiBearerAuth, ApiHeader, ApiOkResponse, ApiOperation, ApiResponse, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, IsArray, IsIn, IsInt, IsObject, IsOptional, IsString, IsUUID, Max, MaxLength, Min, ValidateNested } from 'class-validator';
import { AuthUser, CurrentUser } from '../common/auth';
import { AppError } from '../common/errors';
import { PULL_ENTITIES, SyncService } from './sync.service';

export class ChangeDto {
  @ApiProperty({ example: 'daily_logs' }) @IsString() entity: string;
  @ApiProperty({ enum: ['upsert', 'delete'] }) @IsIn(['upsert', 'delete']) op: 'upsert' | 'delete';
  @ApiProperty() @IsUUID() id: string;
  @ApiProperty({ example: 1 }) @IsInt() @Min(0) client_rev: number;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true }) @IsOptional() @IsObject() data?: Record<string, unknown>;
}

export class PushDto {
  @ApiProperty({ example: 'android-7f3a' }) @IsString() @MaxLength(100) device_id: string;
  @ApiProperty({ type: [ChangeDto] }) @IsArray() @ArrayMaxSize(200) @ValidateNested({ each: true }) @Type(() => ChangeDto) changes: ChangeDto[];
}

export class AppliedDto {
  @ApiProperty() id: string;
  @ApiProperty({ description: 'Version serveur de la ligne après application.' }) sync_version: number;
  @ApiPropertyOptional({
    type: 'object',
    additionalProperties: true,
    description:
      "Champs que le serveur a calculés ou normalisés et que l'appareil n'a pas envoyés tels quels (effectif, attributs normalisés, horodatages, version des paramètres...). À fusionner dans la ligne locale : le pull ne renvoie plus à l'appareil ses propres changements. Une clé absente signifie « colonne inchangée » pour l'appareil (il fusionne les clés reçues dans sa ligne locale). Une colonne nulle n'est omise que si l'appareil ne l'a pas envoyée et que la ligne serveur ne la détenait pas avant l'écriture ; une colonne ramenée à null est toujours renvoyée. Ces colonnes sont dérivées par le serveur : le client ne doit jamais les écrire dans un push comme des saisies.",
  })
  server_fields?: Record<string, unknown>;
}

export class ConflictDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) server_data: Record<string, unknown>;
  @ApiProperty({ type: 'object', additionalProperties: true }) merged_data: Record<string, unknown>;
}

export class RejectedDto {
  @ApiProperty() id: string;
  @ApiProperty({ type: 'object', additionalProperties: true }) error: Record<string, unknown>;
}

export class PushResultDto {
  @ApiProperty({ type: [AppliedDto] }) applied: AppliedDto[];
  @ApiProperty({ type: [ConflictDto] }) conflicts: ConflictDto[];
  @ApiProperty({ type: [RejectedDto] }) rejected: RejectedDto[];
  @ApiProperty() server_version: number;
}

export class PullResultDto {
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true }, description: 'Changes { entity, op, id, sync_version, data }' }) changes: Array<Record<string, unknown>>;
  @ApiProperty() server_version: number;
  @ApiProperty() has_more: boolean;
  @ApiProperty({
    type: [String],
    format: 'uuid',
    description:
      "Fermes d'autrui que l'appelant (agent ou vétérinaire) a pu recevoir et ne voit plus (EF-CON-02) : consentement de l'éleveur retiré, adhésion de l'éleveur ou de l'appelant retirée, agent sorti de sa portée ou n'ayant plus le rôle d'agent, ferme supprimée par son propriétaire ou détachée de l'organisation (ou déplacée) depuis le dernier pull. Calcul sans état serveur : un agent ne se voit nommer que des fermes de sa portée (gardée dans l'adhésion, ou retirée par un changement tracé), jamais une ferme hors portée ; un vétérinaire que des fermes dont le partage vétérinaire était en vigueur pendant son adhésion. La liste peut nommer des fermes que l'appareil n'a jamais reçues (la purge est sans effet pour elles). Variante « sans fuite par construction » à étudier, non codée : le téléphone envoie les ids des fermes qu'il détient et le serveur répond par celles qu'il ne montre plus. Jamais une ferme dont l'appelant est propriétaire. L'appareil supprime ses lignes locales de ces fermes (la ferme et tout ce qui porte son farm_id). Toujours vide quand since = 0 ; bornée à 1000 ; renvoyée à chaque pull tant que la cause demeure (sauf suppression et détachement, signalés au pull qui suit le changement).",
  })
  revoked_farm_ids: string[];
  @ApiPropertyOptional({ type: 'array', items: { type: 'object', additionalProperties: true } }) params_manifest?: Array<Record<string, unknown>>;
}

export class PullQuery {
  @ApiPropertyOptional({ default: 0 }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) since?: number;
  @ApiPropertyOptional({ example: 'batches,dogs,daily_logs,reminders,params', description: `Comma-separated: ${PULL_ENTITIES.join(', ')}` })
  @IsOptional() @IsString() entities?: string;
  @ApiPropertyOptional({ default: 500 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(1000) limit?: number;
  @ApiPropertyOptional({
    example: 'android-7f3a',
    description:
      "Identifiant de l'appareil (le même que dans le push). Quand il est fourni et que since > 0, le serveur ne renvoie pas les changements que cet appareil a poussés et dont il a déjà reçu la version exacte dans l'accusé de réception du push ; les champs calculés par le serveur sont dans `applied[].server_fields`.",
  })
  @IsOptional() @IsString() @MaxLength(100) device_id?: string;
}

@ApiTags('sync')
@ApiBearerAuth()
@Controller('sync')
export class SyncController {
  constructor(private readonly sync: SyncService) {}

  @Post('push')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Envoyer des changements (200 au plus par lot)',
    description:
      "Rejouable : même (id, client_rev) = même résultat. Le corps JSON peut être compressé : envoyer `Content-Encoding: gzip` (recommandé en 2G ; taille décompressée limitée à 2 Mo). Sans cet en-tête, le corps est du JSON brut. Dans la réponse 200, `rejected[].error.code` vaut `SYNC-STUCK` quand un même changement a dépassé trois fois le délai de la base (57014 / 55P03) : refus définitif de ce seul changement, le reste du lot est traité.",
  })
  @ApiHeader({ name: 'Content-Encoding', required: false, description: 'gzip si le corps est compressé.', schema: { type: 'string', enum: ['gzip'] } })
  @ApiOkResponse({ type: PushResultDto })
  @ApiResponse({
    status: 409,
    description:
      "SYNC-BUSY (`error.details.rule`) : une synchronisation de cet appareil est déjà en cours (par exemple un renvoi pendant que le premier envoi est traité). Réponse immédiate avec `Retry-After` (secondes). Ce n'est pas un rejet : réessayer plus tard avec le même lot, les changements déjà appliqués sont rejoués à l'identique.",
    headers: { 'Retry-After': { description: 'Secondes avant de réessayer.', schema: { type: 'integer' } } },
  })
  @ApiResponse({
    status: 503,
    description:
      "Panne d'infrastructure (base saturée ou indisponible) : le push est interrompu, `Retry-After` en secondes. Ce n'est jamais un rejet de changement : les changements acquittés avant l'interruption sont rejoués à l'identique, les autres ne figurent dans aucune liste. Réessayer plus tard avec le même lot.",
    headers: { 'Retry-After': { description: 'Secondes avant de réessayer.', schema: { type: 'integer' } } },
  })
  async push(@CurrentUser() u: AuthUser, @Body() dto: PushDto, @Res({ passthrough: true }) res: Response) {
    try {
      return await this.sync.push(u, dto.device_id, dto.changes);
    } catch (e) {
      if (e instanceof AppError && (e.getResponse() as { error?: { details?: { rule?: string; retry_after_s?: number } } }).error?.details?.rule === 'SYNC-BUSY') {
        res.setHeader('Retry-After', String((e.getResponse() as { error: { details: { retry_after_s?: number } } }).error.details.retry_after_s ?? 5));
      }
      if (e instanceof ServiceUnavailableException) res.setHeader('Retry-After', '5');
      throw e;
    }
  }

  @Get('pull')
  @ApiOkResponse({ type: PullResultDto })
  pull(@CurrentUser() u: AuthUser, @Query() q: PullQuery) {
    const entities = q.entities ? q.entities.split(',').map((s) => s.trim()).filter(Boolean) : [...PULL_ENTITIES];
    return this.sync.pull(u, q.since ?? 0, entities, q.limit ?? 500, q.device_id);
  }
}
