import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';

/**
 * Contract of GET and PUT /farms/{id}/settings (Q-PAR-WF-06 point 3, ADR-015, RG-PAR-01). Documentation only: the
 * behaviour is in FarmsService (settings, putSettings). Written by the architect before the code (contract first).
 */

/** Reasons of a rejected farm setting: those of the resolution engine (ENGINES.md §1), then those of the route. */
export const FARM_SETTING_REJECTION_REASONS = [
  'verrouillee',
  'bornee',
  'ajout_seulement',
  'objet_inconnu',
  'valeur_non_objet',
  'expression',
  'trop_volumineux',
  'element_invalide',
] as const;

/** Maximum size of `overrides`, serialised as JSON (UTF-8 bytes), before any resolution. */
export const FARM_OVERRIDES_MAX_BYTES = 32768;

/** Maximum number of rejections returned (and journaled in param_override_events) per request. */
export const FARM_REJECTIONS_MAX = 100;

export class FarmSettingRejectionView {
  @ApiProperty({
    type: String,
    nullable: true,
    description: "Partie de la cle avant le premier `:` (comme le moteur). null seulement pour `trop_volumineux`.",
    example: 'vaccination_protocol',
  })
  kind: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description: "Partie de la cle entre le premier et le deuxieme `:` (chaine vide si la cle n'a pas de `:`). null seulement pour `trop_volumineux`.",
    example: 'chien_cm',
  })
  code: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    description:
      "Propriete refusee, chemin pointe comme le moteur (`recurring`, `params.seuil_mortalite_jour_pct`, `steps.rage_m3.offset_days`, `override`) ; pour `expression`, chemin de la cle d'expression dans la valeur envoyee (elements de liste par `code`, sinon par indice) ; pour `element_invalide`, `<liste>.<code de l'element>.<champ>` (`steps.s9.offset_days`, code vide : `steps..code`). null pour `objet_inconnu`, `valeur_non_objet` (tout l'objet) et `trop_volumineux` (tous les reglages).",
    example: 'recurring',
  })
  property: string | null;

  @ApiProperty({ description: 'Niveau qui a tente la surcharge : toujours `ferme` pour cette route', example: 'ferme' })
  by_pack: string;

  @ApiProperty({
    enum: FARM_SETTING_REJECTION_REASONS,
    description:
      "Moteur (ENGINES.md §1, regle « ferme fermee par defaut » d'ADR-015 : sans politique explicite non `verrouillee`, une propriete est refusee `verrouillee` ; `override` pose par une ferme : `verrouillee`) : `verrouillee`, `bornee`, `ajout_seulement`. Route, controles faits AVANT la resolution des packs : `objet_inconnu` (cle absente de la pile resolue de la ferme), `valeur_non_objet` (valeur qui n'est pas un objet JSON : nombre, texte, liste, null), `expression` (cle d'expression a n'importe quelle profondeur, quelle que soit la politique : `when`, `warn`, `expr`, `guard`, `visible_if`, `required_if`, liste EXPRESSION_PROPERTIES de studio/pack-validation.ts), `trop_volumineux` (`overrides` serialise en JSON depasse 32768 octets UTF-8). `element_invalide` : element ajoute par la ferme et accepte par les politiques, mais inutilisable par le moteur de rappels (ENGINES.md §2 regle 8 : `protocolIssues` non vide). Ex. une etape sans `offset_days` ni `disease`. Rien n'est enregistre.",
  })
  reason: string;
}

/** Settings of a farm (GET 200 and PUT 200). */
export class FarmSettingsView {
  @ApiProperty({ format: 'uuid' }) farm_id: string;

  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'object', additionalProperties: true },
    description: 'Reglages enregistres, tels quels (jamais reecrits par le serveur, meme si la pile les rejette maintenant : voir `rejected`)',
  })
  overrides: Record<string, Record<string, unknown>>;

  @ApiProperty({ type: 'object', additionalProperties: true }) targets: Record<string, unknown>;

  @ApiProperty({ type: [String] }) dashboard_kpis: string[];

  @ApiProperty({
    type: 'object',
    additionalProperties: true,
    description: "Telephone d'astreinte : `{}` pour qui n'a pas le droit de le changer (agent, veterinaire, support), en lecture comme en reponse au PUT",
    example: { phone: '+237690000111', name: 'Joseph' },
  })
  oncall_default: Record<string, unknown>;

  @ApiPropertyOptional({ format: 'date-time', description: 'Absent tant que la ferme n’a jamais enregistre de reglage' })
  updated_at?: string;

  @ApiProperty({
    type: [FarmSettingRejectionView],
    maxItems: FARM_REJECTIONS_MAX,
    description:
      "Entrees de `overrides` que la pile de packs EN VIGUEUR rejette (memes controles et meme ordre que le PUT : controles de route, puis resolution seulement s'il n'y en a aucun). Ces entrees sont inertes : elles ne changent aucun rappel ni aucune alerte. `[]` si `overrides` est vide (pas de resolution). Au plus 100. Apres un PUT qui envoie `overrides`, toujours `[]` (sinon le PUT est en 422).",
  })
  rejected: FarmSettingRejectionView[];
}

export class FarmSettingsRejectedDetailsView {
  @ApiProperty({ enum: ['RG-PAR-01'] }) rule: string;

  @ApiProperty({
    type: [FarmSettingRejectionView],
    minItems: 1,
    maxItems: FARM_REJECTIONS_MAX,
    description:
      "Les controles de route d'abord (`objet_inconnu`, `valeur_non_objet`, `expression` ; `trop_volumineux` seul, sans autre controle) ; s'il n'y en a aucun, les rejets du moteur. Rien n'est enregistre. Chaque entree est journalisee dans param_override_events (object_ref = cle envoyee, ou `overrides` pour `trop_volumineux` ; property = property ou chaine vide ; policy = reason ; by_pack = `ferme` ; attempted_value null). Au plus 100.",
  })
  rejected: FarmSettingRejectionView[];
}

export class FarmSettingsErrorDetailView {
  @ApiProperty({ enum: ['BUSINESS_RULE', 'VALIDATION_ERROR'] }) code: string;
  @ApiProperty() message: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: { type: 'string' }, description: 'VALIDATION_ERROR : champ du corps invalide (ex. overrides qui n’est pas un objet)' })
  fields?: Record<string, string>;
  @ApiPropertyOptional({ type: FarmSettingsRejectedDetailsView, description: 'BUSINESS_RULE : RG-PAR-01' })
  details?: FarmSettingsRejectedDetailsView;
}

/** 422 of PUT /farms/{id}/settings (05 §Conventions envelope). */
export class FarmSettingsErrorView {
  @ApiProperty({ type: FarmSettingsErrorDetailView }) error: FarmSettingsErrorDetailView;
}
