import { Body, Controller, Get, Header, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, Equals, IsArray, IsBoolean, IsInt, IsOptional, IsString, Matches, Max, Min } from 'class-validator';
import { AuthUser, CurrentUser } from '../../common/auth';
import { decodeCursor, encodeCursor } from '../../common/pagination';
import { AdminNotificationsService } from './admin-notifications.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export class NotificationsQuery {
  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit?: number;
  @ApiPropertyOptional({ description: 'Curseur opaque (next_cursor)' }) @IsOptional() @IsString() cursor?: string;
  @ApiPropertyOptional({ default: false }) @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() unread_only?: boolean;
}

export class NotificationsReadDto {
  @ApiPropertyOptional({ type: [String], minItems: 1, maxItems: 100, uniqueItems: true, description: 'Ids des siennes seulement (les autres sont ignores sans erreur)' })
  @IsOptional() @IsArray() @ArrayMinSize(1) @ArrayMaxSize(100) @ArrayUnique() @Matches(UUID, { each: true }) ids?: string[];
  @ApiPropertyOptional({ enum: [true], description: 'Toutes les siennes (exclusif avec ids)' }) @IsOptional() @Equals(true) all?: true;
}

/** Notifications of the administrators (Q-PAY-28): a change made by ANOTHER administrator, own rows only, never cached. */
@ApiTags('billing')
@ApiBearerAuth()
@Controller('admin/notifications')
export class AdminNotificationsController {
  constructor(private readonly svc: AdminNotificationsService) {}

  @Get()
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'Notifications dont l’appelant est le destinataire, de la plus recente a la plus ancienne, et nombre de non lues (badge : limit=1)' })
  async list(@CurrentUser() user: AuthUser, @Query() q: NotificationsQuery) {
    const limit = q.limit ?? 20;
    const offset = decodeCursor(q.cursor);
    const r = await this.svc.list(user, { limit, offset, unreadOnly: q.unread_only === true });
    return { data: r.data, unread_count: r.unread_count, next_cursor: r.hasMore ? encodeCursor(offset + limit) : null };
  }

  @Post('read')
  @HttpCode(200)
  @ApiOperation({ summary: 'Marque comme lues des notifications de l’appelant (ids) ou toutes (all). Idempotent ; rend le nombre de non lues restantes.' })
  read(@CurrentUser() user: AuthUser, @Body() dto: NotificationsReadDto) {
    return this.svc.markRead(user, dto);
  }
}
