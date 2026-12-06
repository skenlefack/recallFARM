import { Body, Controller, Get, Headers, HttpCode, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiHeader, ApiProperty, ApiPropertyOptional, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { timingSafeEqual } from 'crypto';
import { IsIn, IsOptional, IsString, IsUUID, MaxLength } from 'class-validator';
import { DataSource } from 'typeorm';
import { AccessService, orgSharedFarm } from '../common/access.service';
import { AuthUser, CurrentUser, hasPlatformRole, Public } from '../common/auth';
import { Errors } from '../common/errors';
import { decodeCursor, encodeCursor, PageQuery } from '../common/pagination';
import { config } from '../config';
import { ussdOptions } from '../connectors/ussd';
import { InboundService } from './inbound.service';
import { UssdSessionService } from './ussd-session.service';

export class InboundSmsDto {
  @ApiProperty({ example: '+237690000001', description: 'E.164, ou numero national du pays DEFAULT_COUNTRY si son pack pays porte un bloc phone (sinon ignore, reponse 200)' }) @IsString() @MaxLength(20) from: string;
  @ApiProperty({ example: 'OK 4821' }) @IsString() @MaxLength(500) text: string;
}

export class InboundUssdDto {
  @ApiProperty() @IsString() @MaxLength(100) session_id: string;
  @ApiProperty({ example: '+237690000001', description: 'E.164, ou numero national du pays DEFAULT_COUNTRY si son pack pays porte un bloc phone (sinon ignore, reponse 200)' }) @IsString() @MaxLength(20) phone: string;
  @ApiProperty({ example: '', description: 'Accumulated input, e.g. "2*4821"' }) @IsString() @MaxLength(200) text: string;
}

export class MessagesQuery extends PageQuery {
  @ApiPropertyOptional() @IsOptional() @IsString() status?: string;
  @ApiPropertyOptional({ enum: ['sms', 'whatsapp', 'push', 'email'] }) @IsOptional() @IsIn(['sms', 'whatsapp', 'push', 'email']) channel?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() from?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() organisation_id?: string;
}

/** Inbound channels: SMS confirmation "OK <code>" and the pilot USSD menu (02 E80, EF-NOT-05). */
@ApiTags('notifications')
@Controller()
export class InboundController {
  constructor(
    private readonly ds: DataSource,
    private readonly access: AccessService,
    private readonly inbound: InboundService,
    private readonly sessions: UssdSessionService,
  ) {}

  private checkSecret(secret?: string) {
    const cfg = config();
    const expected = cfg.inboundSecret;
    if (!expected) {
      // Open only in development: in production an unset secret closes the endpoints.
      if (cfg.production) throw Errors.unauthenticated('Secret d’intégration non configuré');
      return;
    }
    const given = Buffer.from(secret ?? '');
    const want = Buffer.from(expected);
    if (given.length !== want.length || !timingSafeEqual(given, want)) throw Errors.unauthenticated('Secret d’intégration invalide');
  }

  @Public()
  @SkipThrottle()
  @ApiHeader({ name: 'X-Inbound-Secret', required: false })
  @Post('inbound/sms')
  @ApiOkResponse({ description: 'SMS traite (handled, reminder_id, reply). Numero non E.164 apres normalisation : { handled: false, reminder_id: null, reply: null }, journalise, aucune reponse envoyee.' })
  @HttpCode(200)
  async sms(@Headers('x-inbound-secret') secret: string | undefined, @Body() dto: InboundSmsDto) {
    this.checkSecret(secret);
    const from = await this.inbound.inboundPhone(dto.from, 'from');
    if (!from) return { handled: false, reminder_id: null, reply: null };
    return this.inbound.handleSms(from, dto.text);
  }

  @Public()
  @SkipThrottle()
  @ApiHeader({ name: 'X-Inbound-Secret', required: false })
  @Post('inbound/ussd')
  @ApiOkResponse({ description: 'Ecran USSD (response: CON|END ...). Numero non E.164 apres normalisation : END et un texte court, journalise.' })
  @HttpCode(200)
  async ussd(@Headers('x-inbound-secret') secret: string | undefined, @Body() dto: InboundUssdDto) {
    this.checkSecret(secret);
    // Generic entry point: cumulative input, 160-character screens paged with "0. Suite".
    const phone = await this.inbound.inboundPhone(dto.phone, 'phone');
    if (!phone) return { response: 'END RecallFarm : numéro non reconnu. Réessayez depuis votre téléphone habituel.' };
    const screen = await this.sessions.hop('inbound', dto.session_id, phone, dto.text, ussdOptions());
    return { response: `${screen.end ? 'END' : 'CON'} ${screen.text}` };
  }

  /** Outbound journal: platform admins see everything, organisation managers see their members. */
  @ApiBearerAuth()
  @Get('admin/messages')
  async messages(@CurrentUser() user: AuthUser, @Query() q: MessagesQuery) {
    const limit = q.limit ?? 50;
    const offset = decodeCursor(q.cursor);
    const params: unknown[] = [];
    const where: string[] = [];
    if (!hasPlatformRole(user, 'support', 'ops')) {
      if (!q.organisation_id) throw Errors.forbidden('organisation_id requis');
      await this.access.assertOrgManager(user, q.organisation_id, 'read');
    }
    if (q.organisation_id) {
      params.push(q.organisation_id);
      where.push(`(o.organisation_id = $${params.length} OR o.recipient_user_id IN (SELECT user_id FROM memberships WHERE organisation_id = $${params.length}))`);
      // A message to the owner of a farm of this organisation that is not (or no longer) shared: the text speaks of that farm (D1).
      where.push(`NOT EXISTS (SELECT 1 FROM farms f WHERE f.owner_id = o.recipient_user_id AND f.organisation_id = $${params.length} AND f.deleted_at IS NULL AND NOT ${orgSharedFarm('f')})`);
      // A message about a farm (reminder, alert) only while its owner shares the farm with the organisation (D1).
      where.push(`(o.reminder_id IS NULL OR EXISTS (SELECT 1 FROM reminders r JOIN farms f ON f.id = r.farm_id WHERE r.id = o.reminder_id AND ${orgSharedFarm('f')}))`);
      where.push(`(o.alert_event_id IS NULL OR EXISTS (SELECT 1 FROM alert_events a LEFT JOIN farms f ON f.id = a.farm_id WHERE a.id = o.alert_event_id AND (a.farm_id IS NULL OR ${orgSharedFarm('f')})))`);
    }
    if (q.status) {
      params.push(q.status);
      where.push(`o.status = $${params.length}`);
    }
    if (q.channel) {
      params.push(q.channel);
      where.push(`o.channel = $${params.length}`);
    }
    if (q.from) {
      params.push(q.from);
      where.push(`o.queued_at >= $${params.length}::timestamptz`);
    }
    params.push(offset, limit + 1);
    const rows = await this.ds.query(
      `SELECT o.id, o.reminder_id, o.alert_event_id, o.recipient_user_id, o.recipient_phone, o.channel, o.template_code, o.lang,
              CASE WHEN o.template_code IN ('otp_sms', 'otp_email') THEN NULL ELSE o.body END AS body, o.status, o.plan_offset, o.provider_ref, o.cost_minor, o.currency,
              o.queued_at, o.sent_at, o.delivered_at, o.error_code
         FROM outbound_messages o ${where.length ? `WHERE ${where.join(' AND ')}` : ''}
        ORDER BY o.queued_at DESC OFFSET $${params.length - 1} LIMIT $${params.length}`,
      params,
    );
    return { data: rows.slice(0, limit), next_cursor: rows.length > limit ? encodeCursor(offset + limit) : null };
  }
}
