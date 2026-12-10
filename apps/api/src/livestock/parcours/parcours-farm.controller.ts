import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Post, Query, Res } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { AuthUser, CurrentUser } from '../../common/auth';
import { Errors } from '../../common/errors';
import {
  AdjustmentDto,
  BaselineDto,
  CatalogueQuery,
  CloseDto,
  EnrollmentDto,
  EnrollmentListQuery,
  FarmReportQuery,
  ImpactQuery,
  PageOnlyQuery,
  StartDatePreviewDto,
  TaskEntryDto,
  TasksQuery,
  UpgradeDto,
} from './parcours.dto';
import { ParcoursFarmService } from './parcours-farm.service';
import { langOf } from './parcours-rules';

/** Farm operations of docs/contracts/parcours.openapi.json 0.2.x (tags FarmParcours, Enrollments, Adjustments, Tasks, Report, Baselines, Impact). */
@ApiTags('parcours')
@ApiBearerAuth()
@Controller()
export class ParcoursFarmController {
  constructor(private readonly svc: ParcoursFarmService) {}

  @Get('farms/:farmId/parcours-catalogue')
  @ApiOperation({ operationId: 'FarmParcours_catalogue', summary: 'Parcours publies proposes a la ferme (ses speculations, globaux + sa Structure active)' })
  catalogue(@CurrentUser() u: AuthUser, @Param('farmId', ParseUUIDPipe) farmId: string, @Query() q: CatalogueQuery, @Headers('accept-language') lang?: string) {
    return this.svc.catalogue(u, farmId, q, langOf(lang));
  }

  @Get('farms/:farmId/parcours-manifest')
  @ApiOperation({ operationId: 'FarmParcours_manifest', summary: 'Manifeste signe : catalogue + versions epinglees par les lots ouverts (archivees comprises)' })
  manifest(@CurrentUser() u: AuthUser, @Param('farmId', ParseUUIDPipe) farmId: string) {
    return this.svc.manifest(u, farmId);
  }

  @Get('farms/:farmId/parcours-documents/:versionId')
  @ApiOperation({ operationId: 'FarmParcours_document', summary: 'Enveloppe signee d une version presente dans le manifeste de la ferme' })
  document(@CurrentUser() u: AuthUser, @Param('farmId', ParseUUIDPipe) farmId: string, @Param('versionId', ParseUUIDPipe) versionId: string) {
    return this.svc.document(u, farmId, versionId);
  }

  @Get('farms/:farmId/parcours-enrollments')
  @ApiOperation({ operationId: 'Enrollments_list', summary: 'Inscriptions de la ferme' })
  listEnrollments(@CurrentUser() u: AuthUser, @Param('farmId', ParseUUIDPipe) farmId: string, @Query() q: EnrollmentListQuery) {
    return this.svc.listEnrollments(u, farmId, q);
  }

  @Post('farms/:farmId/parcours-enrollments')
  @ApiOperation({ operationId: 'Enrollments_create', summary: 'Choisir un parcours a l ouverture d un lot ou d un cycle (idempotent par id)' })
  @ApiResponse({ status: 200, description: 'Deja cree (rejoue)' })
  @ApiResponse({ status: 409, description: 'Identifiant deja utilise par une autre exploitation' })
  async createEnrollment(@CurrentUser() u: AuthUser, @Param('farmId', ParseUUIDPipe) farmId: string, @Body() dto: EnrollmentDto, @Res({ passthrough: true }) res: Response) {
    const r = await this.svc.createEnrollment(u, farmId, dto);
    res.status(r.created ? 201 : 200);
    return this.svc.enrollmentView(r.enr, r.farm);
  }

  @Get('parcours-enrollments/:enrollmentId')
  @ApiOperation({ operationId: 'Enrollments_get', summary: 'Inscription' })
  getEnrollment(@CurrentUser() u: AuthUser, @Param('enrollmentId', ParseUUIDPipe) id: string) {
    return this.svc.getEnrollment(u, id);
  }

  @Post('parcours-enrollments/:enrollmentId/close')
  @HttpCode(200)
  @ApiOperation({ operationId: 'Enrollments_close', summary: 'Clore le lot sur ce parcours (taches non closes : sans_objet)' })
  close(@CurrentUser() u: AuthUser, @Param('enrollmentId', ParseUUIDPipe) id: string, @Body() dto: CloseDto) {
    return this.svc.close(u, id, dto);
  }

  @Post('parcours-enrollments/:enrollmentId/upgrade')
  @HttpCode(200)
  @ApiOperation({ operationId: 'Enrollments_upgrade', summary: 'Accepter la nouvelle version proposee (journal rejoue sur la nouvelle version)' })
  @ApiResponse({ status: 409, description: 'PARC-BASCULE-INDISPONIBLE : bascule pas encore disponible (colonnes switched_*)' })
  upgrade(@CurrentUser() u: AuthUser, @Param('enrollmentId', ParseUUIDPipe) id: string, @Body() dto: UpgradeDto) {
    return this.svc.upgrade(u, id, dto.version_id);
  }

  @Post('parcours-enrollments/:enrollmentId/start-date-preview')
  @HttpCode(200)
  @ApiOperation({ operationId: 'Enrollments_startDatePreview', summary: 'Apercu AVANT validation d un deplacement de la date de demarrage (D-17 P-14) ; aucune ecriture' })
  startDatePreview(@CurrentUser() u: AuthUser, @Param('enrollmentId', ParseUUIDPipe) id: string, @Body() dto: StartDatePreviewDto) {
    return this.svc.startDatePreview(u, id, dto);
  }

  @Get('parcours-enrollments/:enrollmentId/adjustments')
  @ApiOperation({ operationId: 'Adjustments_list', summary: 'Journal des ajustements (visible par la ferme)' })
  listAdjustments(@CurrentUser() u: AuthUser, @Param('enrollmentId', ParseUUIDPipe) id: string, @Query() q: PageOnlyQuery) {
    return this.svc.listAdjustments(u, id, q);
  }

  @Post('parcours-enrollments/:enrollmentId/adjustments')
  @HttpCode(201)
  @ApiOperation({ operationId: 'Adjustments_create', summary: 'Ajouter une entree au journal (jugee a la reception avec la version suivie et les verrous en vigueur)' })
  @ApiResponse({ status: 409, description: 'Meme id, contenu different' })
  async createAdjustment(@CurrentUser() u: AuthUser, @Param('enrollmentId', ParseUUIDPipe) id: string, @Body() dto: AdjustmentDto) {
    const r = await this.svc.appendAdjustment(u, id, dto);
    // Refused by the engine: the entry is KEPT in the journal (outcome refuse, SEC-PARC-29), the answer says why (x-rules).
    if (r.refusal) throw Errors.business('PARC-AJUSTEMENT', 'Ajustement refusé', { reason: r.refusal.reason, current_value: r.refusal.current_value, adjustment_id: dto.id });
    return this.svc.adjustmentView(r.row);
  }

  @Get('parcours-enrollments/:enrollmentId/tasks')
  @ApiOperation({ operationId: 'Tasks_list', summary: 'Occurrences generees et statuts (calcul serveur, identique au mobile)' })
  tasks(@CurrentUser() u: AuthUser, @Param('enrollmentId', ParseUUIDPipe) id: string, @Query() q: TasksQuery) {
    return this.svc.tasks(u, id, q);
  }

  @Post('parcours-enrollments/:enrollmentId/task-entries')
  @HttpCode(200)
  @ApiOperation({ operationId: 'Tasks_record', summary: 'Realiser, annuler ou reporter une occurrence' })
  @ApiResponse({ status: 409, description: 'PARC-ENTREE-CONFLIT : meme id d entree, contenu different' })
  record(@CurrentUser() u: AuthUser, @Param('enrollmentId', ParseUUIDPipe) id: string, @Body() dto: TaskEntryDto) {
    return this.svc.recordEntry(u, id, dto);
  }

  @Get('parcours-enrollments/:enrollmentId/report')
  @ApiOperation({ operationId: 'Report_enrollment', summary: 'Rapport d execution du lot' })
  enrollmentReport(@CurrentUser() u: AuthUser, @Param('enrollmentId', ParseUUIDPipe) id: string) {
    return this.svc.enrollmentReport(u, id);
  }

  @Get('farms/:farmId/parcours-report')
  @ApiOperation({ operationId: 'Report_farm', summary: 'Rapport d execution de la ferme par periode' })
  farmReport(@CurrentUser() u: AuthUser, @Param('farmId', ParseUUIDPipe) farmId: string, @Query() q: FarmReportQuery) {
    return this.svc.farmReport(u, farmId, q);
  }

  @Get('farms/:farmId/baselines')
  @ApiOperation({ operationId: 'Baselines_list', summary: 'Situations de depart' })
  listBaselines(@CurrentUser() u: AuthUser, @Param('farmId', ParseUUIDPipe) farmId: string) {
    return this.svc.listBaselines(u, farmId);
  }

  @Post('farms/:farmId/baselines')
  @HttpCode(201)
  @ApiOperation({ operationId: 'Baselines_upsert', summary: 'Saisir la situation de depart (formulaire farm_baseline, idempotent par id)' })
  upsertBaseline(@CurrentUser() u: AuthUser, @Param('farmId', ParseUUIDPipe) farmId: string, @Body() dto: BaselineDto) {
    return this.svc.upsertBaseline(u, farmId, dto);
  }

  @Get('farms/:farmId/parcours-impact')
  @ApiOperation({ operationId: 'Impact_farm', summary: 'Apport : avant / maintenant et reel / objectif' })
  impact(@CurrentUser() u: AuthUser, @Param('farmId', ParseUUIDPipe) farmId: string, @Query() q: ImpactQuery, @Headers('accept-language') lang?: string) {
    return this.svc.farmImpact(u, farmId, q.speculation, langOf(lang));
  }
}
