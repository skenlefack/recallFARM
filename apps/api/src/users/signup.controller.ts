import { Body, Controller, HttpCode, Post, Req, UseGuards } from '@nestjs/common';
import { ApiAcceptedResponse, ApiExtraModels, ApiOkResponse, ApiOperation, ApiUnprocessableEntityResponse, ApiTags } from '@nestjs/swagger';
import { Throttle } from '@nestjs/throttler';
import type { Request } from 'express';
import { Public } from '../common/auth';
import { config } from '../config';
import { IdentifierDto, SentView } from './auth-password.dto';
import { EmailVerifiedView, EmailVerifyDto, LinkPreviewView, RegisterAcceptedView, RegisterDto } from './signup.dto';
import { SignupOpenGuard } from './signup-open.guard';
import { SignupService } from './signup.service';

/** D-13 : inscription du site par mot de passe et lien e-mail (aucun SMS, aucune session). Contrat : docs/contracts/auth-mot-de-passe.openapi.json. */
@ApiTags('auth')
@Controller('auth')
export class SignupController {
  constructor(private readonly signup: SignupService) {}

  @Public()
  @UseGuards(SignupOpenGuard)
  @Throttle({ default: { limit: () => Math.max(10, Math.floor(config().throttleLimit / 30)), ttl: 60_000 } })
  @Post('register')
  @HttpCode(202)
  @ApiOperation({ operationId: 'Auth_register', summary: "S'inscrire (telephone, e-mail, mot de passe) : lien de confirmation par e-mail" })
  @ApiAcceptedResponse({ type: RegisterAcceptedView })
  @ApiUnprocessableEntityResponse({ description: 'SIGNUP-CLOSED (inscription fermee, meme reponse quel que soit le corps) ; VALIDATION_ERROR ; AUTH-PASSWORD-POLICY.' })
  register(@Body() dto: RegisterDto, @Req() req: Request): Promise<RegisterAcceptedView> {
    return this.signup.register(dto, req.ip);
  }

  @Public()
  @Throttle({ default: { limit: () => Math.max(10, Math.floor(config().throttleLimit / 30)), ttl: 60_000 } })
  @Post('email/verify')
  @HttpCode(200)
  @ApiOperation({ operationId: 'Auth_verifyEmail', summary: 'Confirmer une adresse par le jeton du lien' })
  @ApiOkResponse({ description: 'apercu : LinkPreviewView ; confirmer ou refuser : EmailVerifiedView.', type: EmailVerifiedView })
  @ApiExtraModels(LinkPreviewView)
  verifyEmail(@Body() dto: EmailVerifyDto, @Req() req: Request): Promise<EmailVerifiedView | LinkPreviewView> {
    return this.signup.verifyEmail(dto, req.ip);
  }

  @Public()
  @Throttle({ default: { limit: () => Math.max(10, Math.floor(config().throttleLimit / 30)), ttl: 60_000 } })
  @Post('email/resend')
  @HttpCode(202)
  @ApiOperation({ operationId: 'Auth_resendEmail', summary: "Renvoyer le lien de confirmation d'une inscription en attente" })
  @ApiAcceptedResponse({ type: SentView })
  resendEmail(@Body() dto: IdentifierDto, @Req() req: Request): Promise<SentView> {
    return this.signup.resend(dto.identifier, req.ip);
  }
}
