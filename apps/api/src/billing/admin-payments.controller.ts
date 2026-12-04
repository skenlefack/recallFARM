import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiConflictResponse, ApiExtraModels, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiParam, ApiProperty, ApiPropertyOptional, ApiTags, ApiUnprocessableEntityResponse } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import { AuthUser, CurrentUser, hasPlatformRole } from '../common/auth';
import { Errors } from '../common/errors';
import { AdminPaymentListView, AdminPaymentView, BILLING_EXTRA_MODELS, ErrorView, PAYMENT_STATUSES, PaymentCheckView, PaymentRefundView, ReconciliationListView, ReconciliationReportView } from './billing.views';
import { PaymentOpsService } from './payment-ops.service';

const STATUSES = PAYMENT_STATUSES;

export class AdminPaymentsQuery {
  @ApiPropertyOptional({ enum: STATUSES, description: '"a_verifier" : paiements dont le fournisseur n’a pas donne l’issue' })
  @IsOptional()
  @IsIn(STATUSES)
  status?: string;
  @ApiPropertyOptional({ enum: ['true', 'false'], description: 'true : seulement les paiements a revoir (needs_review)' })
  @IsOptional()
  @IsIn(['true', 'false'])
  needs_review?: 'true' | 'false';
  @ApiPropertyOptional({ minimum: 1, maximum: 200 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(200) limit?: number;
}

/** Commercial gesture: keep the subscription despite the refund (Q-PAY-29). `keep_reason` is required WITH it and refused WITHOUT it. */
export class KeepSubscriptionDto {
  // NO default value: the validation pipe would put `false` back and a retry could not tell "absent" (= the recorded choice) from a choice.
  @ApiPropertyOptional({ description: 'Geste commercial : garder l’abonnement malgre le remboursement (Q-PAY-29). Fixe a la PREMIERE demande (absent alors = false) ; sur une relance ou un rejeu, absent = choix enregistre, fourni et different = 409 PAY-REFUND-KEEP-CHANGED. Exige keep_reason quand il vaut true.' }) @IsOptional() @IsBoolean() keep_subscription?: boolean;
  @ApiPropertyOptional({ minLength: 3, maxLength: 300, description: 'Motif du geste commercial, obligatoire avec keep_subscription, interdit sans.' }) @IsOptional() @IsString() @MinLength(3) @MaxLength(300) keep_reason?: string;
}

/** 422 VALIDATION_ERROR when the reason of the gesture is missing, or given without the gesture. */
export function assertKeepChoice(dto: KeepSubscriptionDto): void {
  if (dto.keep_subscription === true && !dto.keep_reason) throw Errors.validation({ keep_reason: 'obligatoire avec keep_subscription' });
  if (dto.keep_subscription !== true && dto.keep_reason !== undefined) throw Errors.validation({ keep_reason: 'interdit sans keep_subscription' });
}

export class RefundDto extends KeepSubscriptionDto {
  @ApiProperty({ example: 'Double paiement constate par le support', minLength: 5, maxLength: 300 }) @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class ManualRefundDto extends KeepSubscriptionDto {
  @ApiProperty({ example: 'Remboursement fait dans la console NOKASH', minLength: 3, maxLength: 300, description: 'Motif journalise dans audit_log.' }) @IsString() @MinLength(3) @MaxLength(300) reason: string;
  @ApiProperty({ example: 'NK-REF-2026-0001', minLength: 3, maxLength: 100, description: 'Reference du versement chez l’agregateur ; rend l’enregistrement idempotent' }) @IsString() @MinLength(3) @MaxLength(100) external_ref: string;
  @ApiProperty({ example: '2026-12-04', description: 'Date metier AAAA-MM-JJ (fuseau du pays du paiement), pas dans le futur' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) refunded_on: string;
}

export class ReviewedDto {
  @ApiProperty({ example: 'Payeur contacte : un seul debit, rien a rembourser', minLength: 5, maxLength: 300 }) @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class ResolveDto {
  @ApiProperty({ enum: ['confirme', 'echoue'], description: 'confirme : active l’abonnement ; echoue : libere le payeur (PAY-OPEN)' })
  @IsIn(['confirme', 'echoue'])
  outcome: 'confirme' | 'echoue';
  @ApiProperty({ example: 'Releve Orange Money du 12/11 : debit constate', minLength: 5, maxLength: 300 }) @IsString() @MinLength(5) @MaxLength(300) reason: string;
}

export class ReconcileDto {
  @ApiProperty({ example: '2026-11-09', description: 'Jour metier (fuseau du pays)' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) day: string;
}

export class ReconciliationsQuery {
  @ApiPropertyOptional({ example: '2026-11-09' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) day?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 366 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(366) limit?: number;
}

/**
 * Payment administration (M6, P1.2): payments to check, refunds, daily reconciliation.
 * Reading: platform roles ops and support; refunds, operator decisions and manual runs: platform administrators.
 */
@ApiExtraModels(...BILLING_EXTRA_MODELS)
@ApiTags('billing')
@ApiBearerAuth()
@Controller('admin/payments')
export class AdminPaymentsController {
  constructor(private readonly ops: PaymentOpsService) {}

  @Get()
  @ApiOperation({ summary: 'Paiements (filtre par statut, ex. a_verifier)' })
  @ApiOkResponse({ type: AdminPaymentListView })
  list(@CurrentUser() user: AuthUser, @Query() q: AdminPaymentsQuery) {
    if (!hasPlatformRole(user, 'ops', 'support')) throw Errors.forbidden();
    return this.ops.list(q.status, q.limit, q.needs_review === undefined ? undefined : q.needs_review === 'true');
  }

  @Get('reconciliations')
  @ApiOperation({ summary: 'Rapports de rapprochement quotidien fournisseur ↔ base' })
  @ApiOkResponse({ type: ReconciliationListView })
  reports(@CurrentUser() user: AuthUser, @Query() q: ReconciliationsQuery) {
    if (!hasPlatformRole(user, 'ops', 'support')) throw Errors.forbidden();
    return this.ops.reports(q.day, q.limit);
  }

  @Post('reconciliations')
  @HttpCode(200)
  @ApiOperation({ summary: 'Relance le rapprochement d’un jour (remplace le rapport existant)' })
  @ApiOkResponse({ type: ReconciliationReportView })
  reconcile(@CurrentUser() user: AuthUser, @Body() dto: ReconcileDto) {
    if (!hasPlatformRole(user)) throw Errors.forbidden();
    return this.ops.reconcile(dto.day);
  }

  @Get(':id')
  @ApiOperation({ summary: 'Detail d’un paiement avec son journal d’evenements (date, statut, source)' })
  @ApiOkResponse({ type: AdminPaymentView })
  @ApiParam({ name: 'id', format: 'uuid' })
  get(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    if (!hasPlatformRole(user, 'ops', 'support')) throw Errors.forbidden();
    return this.ops.get(id);
  }

  @Post(':id/check')
  @HttpCode(200)
  @ApiOperation({ summary: 'Interroge tout de suite le fournisseur sur un paiement en attente ou a verifier' })
  @ApiOkResponse({ type: PaymentCheckView })
  @ApiParam({ name: 'id', format: 'uuid' })
  check(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string) {
    if (!hasPlatformRole(user, 'ops')) throw Errors.forbidden();
    return this.ops.checkNow(id);
  }

  @Post(':id/resolve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Tranche un paiement « a_verifier » sans issue du fournisseur (administrateur plateforme ; journalise dans audit_log)' })
  @ApiOkResponse({ type: AdminPaymentView })
  @ApiForbiddenResponse({ type: ErrorView, description: 'Reserve a platform_admin (ops et support : 403)' })
  @ApiConflictResponse({ type: ErrorView, description: 'PAY-RESOLVE-STATUS : le paiement n’est pas (ou plus) « a_verifier » ; details.status = statut actuel' })
  @ApiParam({ name: 'id', format: 'uuid' })
  resolve(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ResolveDto) {
    if (!user.platform_roles.includes('platform_admin')) throw Errors.forbidden();
    const reason = dto.reason.trim();
    if (reason.length < 5) throw Errors.validation({ reason: 'au moins 5 caracteres hors espaces' });
    return this.ops.resolve(user, id, dto.outcome, reason);
  }

  @Post(':id/reviewed')
  @HttpCode(200)
  @ApiOperation({ summary: 'Marque revu un paiement « needs_review » (administrateur plateforme ; motif journalise dans audit_log)' })
  @ApiOkResponse({ type: AdminPaymentView })
  @ApiForbiddenResponse({ type: ErrorView, description: 'Reserve a platform_admin (ops et support : 403)' })
  @ApiConflictResponse({ type: ErrorView, description: 'PAY-REVIEW-STATUS : le paiement n’est pas a revoir (needs_review faux)' })
  @ApiParam({ name: 'id', format: 'uuid' })
  reviewed(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ReviewedDto) {
    if (!user.platform_roles.includes('platform_admin')) throw Errors.forbidden();
    const reason = dto.reason.trim();
    if (reason.length < 5) throw Errors.validation({ reason: 'au moins 5 caracteres hors espaces' });
    return this.ops.reviewed(user, id, reason);
  }

  @Post(':id/manual-refund')
  @HttpCode(200)
  @ApiOperation({ summary: 'Enregistre un remboursement fait hors RecallFarm (console de l’agregateur) : confirme -> rembourse, sans appel ; idempotent par external_ref (pilote, decision PO 2026-12-04)' })
  @ApiOkResponse({ type: AdminPaymentView })
  @ApiConflictResponse({ type: ErrorView, description: 'PAY-REFUND-MANUAL-CONFLICT : deja rembourse avec une autre reference' })
  @ApiUnprocessableEntityResponse({ type: ErrorView, description: 'PAY-REFUND-STATUS : seul un paiement confirme est remboursable' })
  @ApiParam({ name: 'id', format: 'uuid' })
  manualRefund(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: ManualRefundDto) {
    if (!user.platform_roles.includes('platform_admin')) throw Errors.forbidden();
    assertKeepChoice(dto);
    return this.ops.manualRefund(user, id, dto);
  }

  @Post(':id/refund')
  @HttpCode(200)
  @ApiOperation({ summary: 'Rembourse un paiement confirme (journalise ; une relance ne rembourse jamais deux fois)' })
  @ApiOkResponse({ type: PaymentRefundView })
  @ApiParam({ name: 'id', format: 'uuid' })
  refund(@CurrentUser() user: AuthUser, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RefundDto) {
    if (!hasPlatformRole(user)) throw Errors.forbidden();
    assertKeepChoice(dto);
    return this.ops.refund(user, id, dto.reason, dto);
  }
}
