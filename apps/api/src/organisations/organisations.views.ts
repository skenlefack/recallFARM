import { ApiProperty, ApiPropertyOptional, getSchemaPath } from '@nestjs/swagger';

/**
 * Response of GET /organisations/{id}/dashboard (OrganisationsService.dashboard), described for the contract tests
 * (revue R-SPEC-5 m2). Coverage cells under K farms are masked (RG-SUR-02): no rate, no farm count.
 */
export class DashboardOrganisationView {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty() name: string;
}

export class DashboardPeriodView {
  @ApiProperty({ example: '2026-11-23' }) from: string;
  @ApiProperty({ example: '2026-11-29' }) to: string;
}

export class DashboardKpisView {
  @ApiProperty({ type: Number, nullable: true, description: 'Taux de rappels confirmes de la semaine (%), null sans rappel du' }) confirmed_rate: number | null;
  @ApiProperty({ type: Number, nullable: true }) confirmed_rate_delta_pts: number | null;
  @ApiProperty() target_rate: number;
  @ApiProperty() confirmed: number;
  @ApiProperty() due: number;
  @ApiProperty() active_farmers_7d: number;
  @ApiProperty() total_farmers: number;
  @ApiProperty() farmers_without_smartphone: number;
  @ApiProperty() overdue_reminders: number;
  @ApiProperty() overdue_j3: number;
  @ApiProperty({ type: Number, nullable: true }) avg_mortality_pct: number | null;
  @ApiProperty() batches_over_threshold: number;
  @ApiProperty() mortality_threshold_pct: number;
}

export class DashboardWeekView {
  @ApiProperty({ example: '2026-W48' }) week: string;
  @ApiProperty() due: number;
  @ApiProperty() confirmed: number;
}

/** Cell under k_min farms (RG-SUR-02): neither rate nor farm count, by contract. */
export class CoverageCellMaskedView {
  @ApiProperty({ description: 'Localite' }) zone: string;
  @ApiProperty({ type: 'null', description: 'Toujours null : taux cache' }) rate: null;
  @ApiProperty({ allOf: [{ type: 'boolean', enum: [true] }] }) masked: true;
  @ApiProperty() q: number;
  @ApiProperty() r: number;
}

/** Cell of k_min farms or more: rate and farm count shown. */
export class CoverageCellShownView {
  @ApiProperty({ description: 'Localite' }) zone: string;
  @ApiProperty({ description: 'Taux de couverture (%)' }) rate: number;
  @ApiProperty({ allOf: [{ type: 'boolean', enum: [false] }] }) masked: false;
  @ApiProperty() q: number;
  @ApiProperty() r: number;
  @ApiProperty({ description: 'Nombre de fermes (au moins k_min)' }) farms: number;
}

export type CoverageCellView = CoverageCellMaskedView | CoverageCellShownView;

export class DashboardCoverageView {
  @ApiProperty({ example: 'maladie_a', description: 'Maladie couverte : ?disease=, sinon celle tiree des packs servis' }) disease: string;
  @ApiProperty() disease_label: string;
  @ApiProperty() period_days: number;
  @ApiProperty() window_days: number;
  @ApiProperty({ description: 'Seuil de k-anonymat (RG-SUR-02)' }) k_min: number;
  @ApiProperty({
    type: 'array',
    items: { oneOf: [{ $ref: getSchemaPath(CoverageCellMaskedView) }, { $ref: getSchemaPath(CoverageCellShownView) }] },
    description: 'Cellule masquee (moins de k_min fermes : rate null, sans farms) ou visible (rate et farms), RG-SUR-02',
  })
  cells: CoverageCellView[];
}

export class DashboardTodoView {
  @ApiProperty({ format: 'uuid' }) id: string;
  @ApiProperty({ enum: ['critique', 'elevee', 'info'] }) severity: string;
  @ApiProperty({ type: String, format: 'uuid', nullable: true }) farm_id: string | null;
  @ApiProperty({ type: String, nullable: true }) farm_name: string | null;
  @ApiProperty({ type: String, nullable: true }) reason: string | null;
  @ApiProperty({ type: String, format: 'date-time' }) since: string;
  @ApiProperty() since_label: string;
  @ApiProperty() action: string;
}

export class DashboardParamView {
  @ApiProperty() pack: string;
  @ApiProperty() version: string;
  @ApiProperty({ enum: ['publie', 'en_revue', 'teste', 'brouillon'] }) status: string;
}

export class DashboardPendingChangeView {
  @ApiProperty({ format: 'uuid' }) version_id: string;
  @ApiProperty() pack: string;
  @ApiProperty() version: string;
  @ApiProperty() status: string;
  @ApiProperty({ type: String, nullable: true }) summary: string | null;
  @ApiProperty({ type: String, nullable: true }) reviewer_name: string | null;
}

export class DashboardSmsView {
  @ApiProperty() used: number;
  @ApiProperty() quota: number;
}

export class DashboardView {
  @ApiProperty({ type: DashboardOrganisationView }) organisation: DashboardOrganisationView;
  @ApiProperty({ example: '2026-W48' }) week: string;
  @ApiProperty({ type: DashboardPeriodView }) period: DashboardPeriodView;
  @ApiProperty({ type: String, nullable: true, description: 'Filtre ?speculation= (alias), null sans filtre' }) speculation: string | null;
  @ApiProperty({ type: DashboardKpisView }) kpis: DashboardKpisView;
  @ApiProperty({ type: [DashboardWeekView], description: '12 semaines, la plus ancienne d abord' }) weekly: DashboardWeekView[];
  @ApiProperty({ type: DashboardCoverageView }) coverage: DashboardCoverageView;
  @ApiProperty({ type: [DashboardTodoView] }) todo: DashboardTodoView[];
  @ApiProperty({ type: [DashboardParamView] }) params: DashboardParamView[];
  @ApiPropertyOptional({ type: DashboardPendingChangeView, description: 'Version du pack de l organisation en cours de revue ; absent sinon' }) pending_change?: DashboardPendingChangeView;
  @ApiProperty({ type: DashboardSmsView }) sms: DashboardSmsView;
}

export class DashboardFieldsErrorView {
  @ApiProperty({ example: 'VALIDATION_ERROR' }) code: string;
  @ApiProperty() message: string;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'string' },
    example: { disease: 'aucune maladie à déclaration obligatoire pour cette filière : précisez la maladie' },
    description: 'fields.disease : aucune maladie par defaut tiree des packs, ou maladie hors des packs resolus ; fields.week : semaine mal formee',
  })
  fields: Record<string, string>;
}

export class DashboardErrorView {
  @ApiProperty({ type: DashboardFieldsErrorView }) error: DashboardFieldsErrorView;
}
