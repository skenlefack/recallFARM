import { Body, Controller, Delete, Get, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Req, Res } from '@nestjs/common';
import { ApiExtraModels, ApiForbiddenResponse, getSchemaPath, ApiTooManyRequestsResponse, ApiAcceptedResponse, ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiProperty, ApiPropertyOptional, ApiTags } from '@nestjs/swagger';
import { PageQuery } from '../common/pagination';
import type { Request, Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { IsBoolean, IsIn, IsOptional, IsString, IsUUID, Length, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';
import { AuthUser, CurrentUser, Public } from '../common/auth';
import { Errors } from '../common/errors';
import { config } from '../config';
import { AuthPasswordService } from './auth-password.service';
import { ChangePasswordDto, IdentifierDto, RAW_PASSWORD_GUARD, LoginDto, PasswordResetDto, PasswordResetView, SentView } from './auth-password.dto';
import { AuthService, OTP_CHANNELS, OtpChannel } from './auth.service';
import { DATA_REGISTRY } from './data-registry';
import { CLIENT_CONSENT_CHANNELS, CONSENT_CHANNELS, CONSENT_SCOPES, EXPORT_CSV_TABLES, UsersService } from './users.service';

export class OtpRequestDto {
  @ApiProperty({ example: '+237690000001' }) @IsString() @MaxLength(20) phone: string;
  @ApiPropertyOptional({
    enum: OTP_CHANNELS,
    default: 'sms',
    description:
      "Canal du code : sms (defaut) ou email (adresse du compte de ce numero). La reponse est la meme dans tous les cas : elle ne dit ni si le compte existe ni s'il a une adresse. Sans compte ou sans adresse, rien n'est envoye.",
  })
  @IsOptional()
  @IsIn(OTP_CHANNELS)
  channel?: OtpChannel;
}

/** Answer of POST /auth/otp/request: identical whatever the account, its address or the channel (no enumeration). */
export class OtpRequestView {
  @ApiProperty({ example: true, description: 'Toujours true (meme sans compte, sans adresse, ou code leurre)' }) sent: boolean;
  @ApiProperty({ type: 'integer', example: 60, description: 'Secondes avant de proposer un nouvel envoi' }) retry_after_s: number;
  @ApiPropertyOptional({ example: '123456', description: 'Developpement seulement (OTP_DEV_ECHO, interdit en production) : le code, quand un vrai code a ete emis' }) dev_code?: string;
}

export class OtpVerifyDto {
  @ApiProperty({ example: '+237690000001' }) @IsString() @MaxLength(20) phone: string;
  @ApiProperty({ example: '123456' }) @Matches(/^\d{6}$/) code: string;
  @ApiPropertyOptional({ description: 'Deprecated and ignored: an identifier is no proof of possession, so no account is merged. Accounts created by an invitation or an import are claimed by the OTP of their own number; offline data reaches the account through /sync/push.' }) @IsOptional() @IsUUID() provisional_user_id?: string;
}

export class RefreshDto {
  @ApiProperty() @IsString() refresh_token: string;
}

export class PatchMeDto {
  @ApiPropertyOptional() @IsOptional() @IsString() @Length(1, 120) name?: string;
  @ApiPropertyOptional({ enum: ['fr', 'en'] }) @IsOptional() @IsIn(['fr', 'en', 'wo', 'bm', 'dyu', 'ff', 'mos', 'ln', 'sw', 'sg', 'ewo', 'mg']) language?: string;
  @ApiPropertyOptional() @IsOptional() @Matches(/^[A-Z]{3}$/) default_currency?: string;
  @ApiPropertyOptional({ example: 'SN', description: 'Pays du compte (ISO 3166 alpha-2) : un pack pays publie' }) @IsOptional() @Matches(/^[A-Z]{2}$/) country?: string;
  @ApiPropertyOptional({
    description: 'EF-ANA-01 (analytique-usage 0.1.0) : true, plus aucun evenement de mesure d usage enregistre pour ce compte (403 ANALYTICS-OPT-OUT) ; false, reprise. Modele de refus (defaut false).',
  })
  @ValidateIf((_, v) => v !== undefined) // null is refused (422), never written to a NOT NULL column
  @IsBoolean()
  analytics_opt_out?: boolean;
}

/** PurgeNoticeView (inscription-essai 0.5.0, BE-14) : preavis de suppression du compte gratuit en cours. Aucune donnee du compte, aucun motif. */
export class PurgeNoticeView {
  @ApiProperty({
    format: 'uuid',
    pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$',
    description: 'Passe de purge (account_purge_runs.id) : a renvoyer tel quel dans POST /v1/me/purge-notice/seen.',
  })
  run_id: string;
  @ApiProperty({
    format: 'date',
    pattern: String.raw`^\d{4}-\d{2}-\d{2}$`,
    example: '2027-01-15',
    description: 'Date metier (YYYY-MM-DD, fuseau du pays du compte) avant laquelle le compte ne sera pas supprime : (notice_sent_at, ou maintenant) + notice.days_before jours.',
  })
  delete_not_before: string;
}

export class ExportQuery {
  @ApiPropertyOptional({ enum: ['json', 'csv'], default: 'json' }) @IsOptional() @IsIn(['json', 'csv']) format?: 'json' | 'csv';
  @ApiPropertyOptional({ enum: EXPORT_CSV_TABLES, description: 'CSV : partie de l export (obligatoire avec format=csv)' })
  @IsOptional()
  @IsIn(EXPORT_CSV_TABLES as unknown as string[])
  table?: string;
}

export class ConsentDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() id?: string;
  @ApiProperty({ enum: CONSENT_SCOPES }) @IsIn(CONSENT_SCOPES) scope: string;
  @ApiProperty() @IsBoolean() granted: boolean;
  @ApiProperty({ example: '2026-10' }) @IsString() @MaxLength(40) text_version: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() organisation_id?: string;
  @ApiPropertyOptional() @IsOptional() @IsUUID() farm_id?: string;
  @ApiPropertyOptional({
    enum: CLIENT_CONSENT_CHANNELS,
    description: 'Canal declare par le client (defaut app). web est ecrit par le serveur seulement (creation d un compte par le site) : refuse ici (422 fields.channel).',
  })
  @IsOptional()
  @IsIn(CLIENT_CONSENT_CHANNELS)
  channel?: string;
}

/** A consent line (dossier 03, EF-CON-01). */
export class ConsentView {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ format: 'uuid' }) user_id: string;
  @ApiProperty({ enum: CONSENT_SCOPES }) scope: string;
  @ApiProperty() granted: boolean;
  @ApiProperty({ example: '2026-10' }) text_version: string;
  @ApiProperty({ enum: CONSENT_CHANNELS }) channel: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) organisation_id: string | null;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) farm_id: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) granted_at: string;
  @ApiProperty({ type: String, format: 'date-time', nullable: true, description: 'Date du retrait (consentement refuse ou retire)' }) revoked_at: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) created_at: string;
}

export class ConsentsPageView {
  @ApiProperty({ type: [ConsentView], description: 'Plus recent d abord : created_at decroissant, puis id decroissant' }) data: ConsentView[];
  @ApiProperty({ type: String, nullable: true, description: 'Curseur opaque de la page suivante ; null : derniere page' }) next_cursor: string | null;
}

export class DeleteMeDto {
  @ApiPropertyOptional({ description: 'Compte SANS mot de passe : code recu par SMS (POST /auth/otp/request), preuve de possession du numero avant de programmer la suppression' })
  @IsOptional()
  @Matches(/^\d{6}$/)
  otp_code?: string;

  @ApiPropertyOptional({ format: 'password', writeOnly: true, minLength: 1, description: 'Compte AVEC mot de passe : obligatoire (403 AUTH-CURRENT-PASSWORD si faux, limite AUTH-L06)' })
  @IsOptional()
  @IsString()
  @MinLength(1) // revue A2 : chaine vide = 422, jamais un 500
  @MaxLength(RAW_PASSWORD_GUARD)
  password?: string;
}

@ApiTags('auth')
@Controller('auth')
export class AuthController {
  constructor(
    private readonly auth: AuthService,
    private readonly passwords: AuthPasswordService,
  ) {}

  /** D-13 : connexion par numero ou adresse e-mail et mot de passe. Reponse = celle de /auth/otp/verify. */
  @Public()
  @Throttle({ default: { limit: () => Math.max(20, Math.floor(config().throttleLimit / 15)), ttl: 60_000 } })
  @Post('login')
  @HttpCode(200)
  @ApiOperation({ summary: 'Se connecter avec un numero ou une adresse e-mail et un mot de passe' })
  login(@Body() dto: LoginDto, @Req() req: Request) {
    return this.passwords.login(dto.identifier, dto.password, req.ip);
  }

  @Public()
  @Throttle({ default: { limit: () => Math.max(10, Math.floor(config().throttleLimit / 30)), ttl: 60_000 } })
  @Post('password/forgot')
  @HttpCode(202)
  @ApiOperation({ summary: 'Recevoir un lien de reinitialisation par e-mail' })
  @ApiAcceptedResponse({ type: SentView })
  forgotPassword(@Body() dto: IdentifierDto, @Req() req: Request): Promise<SentView> {
    return this.passwords.forgot(dto.identifier, req.ip);
  }

  @Public()
  @Throttle({ default: { limit: () => Math.max(10, Math.floor(config().throttleLimit / 30)), ttl: 60_000 } })
  @Post('password/reset')
  @HttpCode(200)
  @ApiOperation({ summary: 'Choisir un nouveau mot de passe avec le jeton du lien' })
  @ApiOkResponse({ type: PasswordResetView })
  resetPassword(@Body() dto: PasswordResetDto, @Req() req: Request): Promise<PasswordResetView> {
    return this.passwords.reset(dto.token, dto.password, req.ip);
  }

  @Public()
  @Throttle({ default: { limit: () => Math.max(10, Math.floor(config().throttleLimit / 30)), ttl: 60_000 } })
  @Post('otp/request')
  @HttpCode(200)
  @ApiOperation({ deprecated: true, summary: 'Demander un code de connexion (deprecie : D-13, anciennes applications et recuperation des comptes sans e-mail)' })
  @ApiOkResponse({ type: OtpRequestView })
  request(@Body() dto: OtpRequestDto, @Req() req: Request): Promise<OtpRequestView> {
    return this.auth.requestOtp(dto.phone, req.ip, dto.channel ?? 'sms');
  }

  @Public()
  @Throttle({ default: { limit: () => Math.max(20, Math.floor(config().throttleLimit / 15)), ttl: 60_000 } })
  @Post('otp/verify')
  @HttpCode(200)
  @ApiOperation({ deprecated: true, summary: 'Verifier un code de connexion (deprecie : D-13, anciennes applications et recuperation des comptes sans e-mail)' })
  verify(@Body() dto: OtpVerifyDto, @Req() req: Request) {
    return this.auth.verifyOtp(dto.phone, dto.code, dto.provisional_user_id, req.ip);
  }

  @Public()
  @Post('refresh')
  @HttpCode(200)
  refresh(@Body() dto: RefreshDto) {
    return this.auth.refresh(dto.refresh_token);
  }

  @Public()
  @Post('logout')
  @HttpCode(200)
  logout(@Body() dto: RefreshDto) {
    return this.auth.logout(dto.refresh_token);
  }
}

@ApiTags('rgpd')
@Controller()
export class DataRegistryController {
  @Public()
  @Get('data-registry')
  registry() {
    return { data: DATA_REGISTRY };
  }
}

@ApiTags('me')
@ApiBearerAuth()
@Controller('me')
export class MeController {
  constructor(
    private readonly users: UsersService,
    private readonly auth: AuthService,
    private readonly passwords: AuthPasswordService,
  ) {}

  @Get()
  @ApiExtraModels(PurgeNoticeView)
  @ApiOkResponse({
    description: 'Profil du compte (id, phone, name, language, country, default_currency, platform_roles, has_password, phone_verified, email_verified, memberships, farms, entitlements) et purge_notice (BE-14).',
    schema: {
      type: 'object',
      additionalProperties: true,
      required: ['purge_notice'],
      properties: {
        purge_notice: {
          oneOf: [{ $ref: getSchemaPath(PurgeNoticeView) }, { type: 'null' }],
          description: 'Preavis de suppression du compte gratuit en cours (x-purge-notice-source) ; null hors preavis ou si le compte est devenu actif pendant le preavis.',
        },
      },
    },
  })
  me(@CurrentUser() u: AuthUser) {
    return this.users.me(u.id);
  }

  /** EF-CON-03 : export JSON (defaut) ou CSV d'une partie (`format=csv&table=farms`). */
  @Get('export')
  @ApiProduces('application/json', 'text/csv')
  async fullExport(@CurrentUser() u: AuthUser, @Query() q: ExportQuery, @Res({ passthrough: true }) res: Response) {
    if (q.format !== 'csv') return this.users.fullExport(u.id);
    if (!q.table) throw Errors.validation({ table: 'obligatoire avec format=csv' });
    res.setHeader('content-type', 'text/csv; charset=utf-8');
    res.setHeader('content-disposition', `attachment; filename="recallfarm-${q.table}.csv"`);
    return this.users.csvExport(u.id, q.table);
  }

  @Patch()
  patch(@CurrentUser() u: AuthUser, @Body() dto: PatchMeDto) {
    return this.users.patch(u, dto);
  }

  /** D-13 : changer son mot de passe (ou creer le premier d'un ancien compte par code). Rend une nouvelle paire pour l'appareil courant. */
  @Post('password')
  @HttpCode(200)
  @ApiOperation({ summary: 'Changer (ou creer) son mot de passe' })
  changePassword(@CurrentUser() u: AuthUser, @Body() dto: ChangePasswordDto) {
    return this.passwords.changePassword(u, dto);
  }

  @Get('consents')
  @ApiOkResponse({ type: ConsentsPageView, description: 'Consentements du compte, plus recent d abord (created_at DESC, id DESC), pages de `limit` (50 par defaut, 500 au plus) suivies par next_cursor' })
  async consents(@CurrentUser() u: AuthUser, @Query() q: PageQuery) {
    return this.users.consentsPage(u, q);
  }

  @Post('consents')
  @ApiCreatedResponse({ type: ConsentView })
  addConsent(@CurrentUser() u: AuthUser, @Body() dto: ConsentDto) {
    return this.users.addConsent(u, dto);
  }

  @Post('export')
  @HttpCode(202)
  exportData(@CurrentUser() u: AuthUser) {
    return this.users.requestExport(u);
  }

  @Get('requests/:id')
  request(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.users.request(u, id);
  }

  @Post('requests/:id/cancel')
  @HttpCode(200)
  cancel(@CurrentUser() u: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.users.cancelRequest(u, id);
  }

  @Delete()
  @HttpCode(202)
  @ApiForbiddenResponse({ description: 'AUTH-CURRENT-PASSWORD : mot de passe faux (compte avec mot de passe).' })
  @ApiTooManyRequestsResponse({ description: 'AUTH-RATE : 5 echecs en 15 min (AUTH-L06) ; retry_after_s.' })
  async remove(@CurrentUser() u: AuthUser, @Body() dto: DeleteMeDto) {
    // Compte avec mot de passe : le mot de passe est la preuve ; sans : le code du numero (anciens comptes).
    const proof = await this.passwords.assertDeletionProof(u, dto);
    if (proof === 'otp') {
      if (!dto.otp_code) throw Errors.validation({ otp_code: 'obligatoire : code recu par SMS' });
      await this.auth.confirmOtp(u.phone, dto.otp_code);
    }
    return this.users.requestDeletion(u);
  }

  @Post('delete/cancel')
  @HttpCode(200)
  cancelDeletion(@CurrentUser() u: AuthUser) {
    return this.users.cancelDeletion(u);
  }
}
