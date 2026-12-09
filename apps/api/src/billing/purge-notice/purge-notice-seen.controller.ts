import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiProperty, ApiResponse, ApiTags } from '@nestjs/swagger';
import { IsUUID } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/auth';
import { PurgeNoticeSeenService } from './purge-notice-seen.service';

/** PurgeNoticeSeenDto of the fragment: only `run_id`, a UUID v4 (any other field: 422 VALIDATION_ERROR, global pipe). */
export class PurgeNoticeSeenDto {
  @ApiProperty({ format: 'uuid', pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$', description: 'Passe de purge du message affiche (rendue avec le message de preavis, GET /v1/me purge_notice.run_id).' })
  @IsUUID('4')
  run_id: string;
}

/**
 * BB-04 (c): POST /v1/me/purge-notice/seen, operation PurgeNotice_seen of docs/contracts/inscription-essai.openapi.json 0.5.0 (responses merged from the
 * fragment at export; the class name gives its operationId). 204 for every valid body: no 404, no oracle on a pass or an item. Allowed in read-only mode (ALLOWED_WRITES, BB-02).
 */
@ApiTags('billing')
@ApiBearerAuth()
@Controller('me/purge-notice')
export class PurgeNoticeController {
  constructor(private readonly seenService: PurgeNoticeSeenService) {}

  @Post('seen')
  @HttpCode(204)
  @ApiOperation({ summary: "Accuser l'affichage du message de preavis de suppression" })
  @ApiResponse({ status: 204, description: 'Toujours, pour un corps valide.' })
  @ApiResponse({ status: 401, description: 'UNAUTHENTICATED' })
  @ApiResponse({ status: 422, description: 'VALIDATION_ERROR : run_id absent ou pas un UUID.' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED : plus de 30 appels par heure pour ce compte.' })
  async seen(@CurrentUser() user: AuthUser, @Body() body: PurgeNoticeSeenDto): Promise<void> {
    await this.seenService.seen(user.id, body.run_id);
  }
}
