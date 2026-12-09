import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Req, Res, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiBody, ApiConflictResponse, ApiCreatedResponse, ApiExtraModels, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiParam, ApiProperty, ApiTooManyRequestsResponse, ApiPropertyOptional, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import { IsEmail, IsIn, IsInt, IsOptional, IsString, IsUUID, Matches, MaxLength, MinLength } from 'class-validator';
import type { Request, Response } from 'express';
import { AuthUser, CurrentUser, Public } from '../common/auth';
import { Errors } from '../common/errors';
import { forbiddenKeyPaths } from '../common/forbidden-keys';
import { UnvalidatedBody } from '../common/unvalidated-body.decorator';
import { globalValidationPipe } from '../common/validation-options';
import { config } from '../config';
import { BillingService, parseCapabilities } from './billing.service';
import { CheckoutThrottlerGuard } from './checkout-throttler.guard';
import { BILLING_EXTRA_MODELS, CheckoutConflictView, CheckoutResultView, CurrentSubscriptionV2View, ErrorView, PaymentView, PlansView } from './billing.views';

export class CheckoutDto {
  @ApiPropertyOptional({
    description: 'UUID v4 cree par le client (recommande) : un nouvel envoi avec le meme id renvoie le meme paiement, sans second prelevement',
    format: 'uuid',
  })
  @IsOptional()
  @IsUUID('4')
  id?: string;
  @ApiProperty({ enum: ['user', 'organisation'] }) @IsIn(['user', 'organisation']) account_type: 'user' | 'organisation';
  @ApiProperty() @IsUUID() account_id: string;
  @ApiProperty({ example: 'pro' }) @IsString() plan: string;
  @ApiProperty({ enum: ['monthly', 'yearly'] }) @IsIn(['monthly', 'yearly']) period: 'monthly' | 'yearly';
  @ApiProperty({ example: 'orange_money', description: 'Code d’un moyen de paiement du pack pays (GET /plans → payment_methods)' })
  @Matches(/^[a-z0-9_]{2,30}$/)
  method: string;
  @ApiProperty({ example: '+237690000001' }) @Matches(/^\+[1-9]\d{7,14}$/) phone: string;
  @ApiPropertyOptional({
    format: 'uuid',
    description:
      'Apres une reponse 409 PAY-RECENT : details.payment_id recu, pour confirmer payer encore en connaissance de ce paiement (meme checkout, meme id). Accepte seulement s’il designe le paiement confirme le plus recent du payeur dans la fenetre (sinon nouveau 409 PAY-RECENT) ; ignore s’il n’y a pas de paiement recent. Note dans le journal et audit_log',
  })
  @IsOptional()
  @Matches(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, { message: 'details.payment_id du 409 PAY-RECENT (UUID)' })
  confirm_repeat?: string;
  @ApiPropertyOptional({
    minLength: 2,
    maxLength: 120,
    description:
      'Exige si le moyen route declare payer_fields payer_name (carte) ; normalise au serveur (ex. « Helene N Guessan ») puis envoye a l’agregateur ; jamais conserve ni journalise. Ignore pour les autres moyens.',
  })
  @IsOptional()
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  payer_name?: string;
  @ApiPropertyOptional({ format: 'email', maxLength: 254, description: 'Idem payer_email (prerempli par le client depuis le compte si connu).' })
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  payer_email?: string;
}

export class WebhookDto {
  @ApiPropertyOptional() @IsOptional() @IsUUID() payment_id?: string;
  @ApiPropertyOptional() @IsOptional() @IsString() provider_ref?: string;
  @ApiProperty({ example: 'confirme' }) @IsString() status: string;
  @ApiPropertyOptional() @IsOptional() @IsInt() fees_minor?: number;
}

export class PlansQuery {
  @ApiPropertyOptional({ example: 'CM' }) @IsOptional() @Matches(/^[A-Z]{2}$/) country?: string;
}

export class CurrentSubQuery {
  @ApiPropertyOptional({ enum: ['user', 'organisation'] }) @IsOptional() @IsIn(['user', 'organisation']) account_type?: 'user' | 'organisation';
  @ApiPropertyOptional() @IsOptional() @IsUUID() account_id?: string;
}

const CAPABILITIES_HEADER = 'X-RF-Client-Capabilities';

@ApiExtraModels(...BILLING_EXTRA_MODELS)
@ApiTags('billing')
@Controller()
export class BillingController {
  constructor(private readonly billing: BillingService) {}

  @Public()
  @ApiOkResponse({ type: PlansView })
  @ApiUnprocessableEntityResponse({ type: ErrorView, description: 'PAY-CURRENCY : aucune devise parametree pour ce pays (pack pays)' })
  @Get('plans')
  @ApiHeader({ name: CAPABILITIES_HEADER, required: false, description: 'Capacites de paiement du client (payer_fields, redirect), separees par des virgules, sans casse, jetons inconnus ignores. Un moyen qui exige une capacite absente n’est pas propose. La reponse varie selon cet en-tete (Vary).' })
  plans(@Query() q: PlansQuery, @Headers(CAPABILITIES_HEADER) capabilities: string | undefined, @Res({ passthrough: true }) res: Response) {
    // Without ?country=, the country of the deployment (DEFAULT_COUNTRY), never a country written in the code.
    const country = q.country ?? config().defaultCountry;
    if (!country) throw Errors.validation({ country: 'obligatoire (ou DEFAULT_COUNTRY dans la configuration)' });
    // The answer depends on the header: no cache may serve one client's list to another.
    res.vary(CAPABILITIES_HEADER);
    return this.billing.plans(country, parseCapabilities(capabilities));
  }

  @ApiBearerAuth()
  @ApiHeader({ name: 'idempotency-key', required: false, description: 'Alternative a `id` (1 a 100 caracteres) : meme cle, meme paiement' })
  @ApiCreatedResponse({ type: CheckoutResultView, description: 'Paiement lance, ou rejeu (replayed: true) du meme id / de la meme Idempotency-Key' })
  @ApiConflictResponse({
    type: CheckoutConflictView,
    description:
      'PAY-RECENT : un paiement d’abonnement du meme payeur a ete confirme il y a moins de PAYMENT_RECENT_GUARD_MIN minutes ; details.payment_id, details.plan, details.paid_at ; pour payer encore, renvoyer le meme checkout avec confirm_repeat = details.payment_id. PAY-OPEN (EF-ABO-01) : un paiement d’abonnement du meme payeur est encore ouvert (initie, en_attente ou a_verifier), quelle que soit la formule ; details.payment_id, details.status et details.plan le designent, le client le suit au lieu de payer une seconde fois. PAY-IDEMPOTENCY : le meme id sert deja a une autre demande de ce meme utilisateur. PAY-RETRY : le paiement ouvert vient de changer d’etat, ou un autre checkout du meme payeur est en cours (attente du verrou > 5 s) : reessayer.',
  })
  @ApiUnprocessableEntityResponse({ type: ErrorView, description: 'Champs invalides (dont id et Idempotency-Key qui ne designent pas le meme paiement), PAY-INIT (refus du fournisseur) ou PAY-PENDING (issue inconnue, details.payment_id a suivre)' })
  @ApiNotFoundResponse({
    type: ErrorView,
    description:
      'L’id designe le paiement d’un autre utilisateur qui n’a pas le droit de le lire : ni statut, ni reference, ni payeur ne sont reveles ; l’existence d’un id connu reste perceptible, acceptable avec des UUID v4. Un utilisateur qui peut lire ce paiement (co-gestionnaire de l’organisation payeuse, plateforme) recoit 409 PAY-IDEMPOTENCY. Le rejeu d’un id de l’utilisateur est repondu avant les controles du catalogue (formule ou moyen retire du pack).',
  })
  @ApiTooManyRequestsResponse({ type: ErrorView, description: 'RATE_LIMITED : trop de demandes de paiement par utilisateur (CHECKOUT_THROTTLE_LIMIT par minute et par utilisateur authentifie, 10 par defaut ; jamais par IP : plusieurs eleveurs partagent le NAT d’un operateur mobile) ; reessayer apres la minute en cours' })
  // A payment prompt per request: its own limit per user (not per IP), instead of the general one.
  @SkipThrottle()
  @UseGuards(CheckoutThrottlerGuard)
  @Post('subscriptions/checkout')
  @ApiHeader({ name: CAPABILITIES_HEADER, required: false, description: 'Capacites de paiement du client (payer_fields, redirect). Un moyen qui en exige une absente : 422 PAY-CLIENT-CAPABILITY (details.method, details.missing).' })
  checkout(@CurrentUser() user: AuthUser, @Body() dto: CheckoutDto, @Headers('idempotency-key') key?: string, @Headers(CAPABILITIES_HEADER) capabilities?: string) {
    if (key !== undefined && !/^[\x21-\x7e]{1,100}$/.test(key)) throw Errors.validation({ 'Idempotency-Key': '1 a 100 caracteres visibles' });
    return this.billing.checkout(user, { ...dto, ...(key ? { idempotency_key: key } : {}), capabilities: parseCapabilities(capabilities) });
  }

  @ApiBearerAuth()
  @ApiOkResponse({ type: CurrentSubscriptionV2View })
  @Get('subscriptions/current')
  current(@CurrentUser() user: AuthUser, @Query() q: CurrentSubQuery) {
    return this.billing.current(user, q.account_type, q.account_id);
  }

  @ApiBearerAuth()
  @ApiOkResponse({ type: PaymentView })
  @ApiParam({ name: 'id', format: 'uuid' })
  @Get('payments/:id')
  payment(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    return this.billing.getPayment(user, id);
  }

  /** Aggregator webhook: HMAC-SHA256 of the raw body (hex) in X-Signature. */
  @Public()
  @SkipThrottle()
  @HttpCode(200)
  @ApiBody({ type: WebhookDto })
  @Post('payments/webhook')
  async webhook(@Req() req: Request & { rawBody?: Buffer }, @Headers('x-signature') signature: string | undefined, @UnvalidatedBody() body: Record<string, unknown>) {
    // With connectors, results arrive only on /connectors/:name/payment, tied to the connector (m13).
    if (config().paymentProvider === 'connector') throw Errors.notFound('Route');
    if (!this.billing.verifySignature(req.rawBody, signature)) throw Errors.unauthenticated('Signature invalide');
    // The signature first: a payload refused before it would be retried forever by the provider (revue v9 m4). Then the usual checks.
    if (forbiddenKeyPaths(body).length) throw Errors.validation({ body: 'clé interdite' });
    const dto = (await globalValidationPipe().transform(body, { type: 'body', metatype: WebhookDto })) as WebhookDto;
    return this.billing.applyResult(dto);
  }
}
