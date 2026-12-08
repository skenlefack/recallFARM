import { Controller, Post, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser } from '../common/auth';
import { MeTrialService } from './me-trial.service';

/**
 * BE-09 (EF-ABO-01, Q-SEC01-01) : POST /v1/me/trial, operation Trial_start du contrat inscription-essai.openapi.json 0.4.0. Les corps des
 * reponses (EntitlementsView, TrialUnavailableErrorView, ErrorView) viennent du fragment a l'export (scripts/export-openapi.ts).
 * Permis en lecture seule (ALLOWED_WRITES, BB-02). En ligne seulement : le mobile ne la met jamais en file.
 */
@ApiTags('billing')
@ApiBearerAuth()
@Controller('me')
export class TrialController {
  constructor(private readonly trials: MeTrialService) {}

  @Post('trial')
  @ApiResponse({ status: 201, description: 'Essai demarre par cet appel.' })
  @ApiResponse({ status: 200, description: "Essai deja en cours sur ce compte : meme etat, rien d'ecrit (idempotence)." })
  @ApiResponse({ status: 401, description: 'UNAUTHENTICATED' })
  @ApiResponse({ status: 409, description: 'CONFLICT details.rule SIGNUP-TRIAL-USED : un essai a deja ete accorde a une empreinte prouvee de ce compte (numero ou adresse), ou un abonnement paye est en cours.' })
  @ApiResponse({ status: 422, description: 'BUSINESS_RULE details.rule TRIAL-UNAVAILABLE, details.reason pays_sans_essai | aucun_identifiant_prouve | compte_inconnu | fenetre_impossible.' })
  @ApiResponse({ status: 429, description: 'RATE_LIMITED : plus de 10 appels par heure pour ce compte.' })
  @ApiResponse({ status: 500, description: "SERVER_ERROR : erreur d'exploitation (poivre d'empreinte absent ou invalide), journalisee ; jamais un 422." })
  async start(@CurrentUser() user: AuthUser, @Res({ passthrough: true }) res: Response) {
    const { status, view } = await this.trials.start(user.id);
    res.status(status);
    return view;
  }
}
