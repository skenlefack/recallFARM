/**
 * Criteria of `accounts:purge-decouverte` as the CODE applies them (DI-02, D-11 points 9 and 10, ADR-018). The specification is
 * `docs/contracts/purge-decouverte.criteria.json` (1.3.0); `criteria.spec.ts` compares this object to that file (versions, identifiers, reasons and
 * order of the exclusions, report keys, notice, batch, backup, audit). A difference fails the unit tests: change the file (architect) and this
 * object together, never one alone.
 */
export const PURGE_CRITERIA = Object.freeze({
  version: '1.3.0',
  command: 'accounts:purge-decouverte',
  defaultMode: 'dry-run',
  executeRequires: ['--execute', '--po-approval=<reference de l\'accord ecrit du PO>', '--backup-label=<etiquette pgBackRest verifiee>'],
  inclusions: ['I-CREATED', 'I-ALIVE', 'I-FREE'],
  /** Order = order of the specification: the reason of an exclusion is the FIRST one that applies. */
  exclusions: [
    { id: 'X-PAY-ANY', reason: 'paiement_au_nom' },
    { id: 'X-PAY-ORG', reason: 'payeur_organisation' },
    { id: 'X-SUB-PRICE', reason: 'abonnement_paye' },
    { id: 'X-SUB-PLAN', reason: 'formule_non_retiree' },
    { id: 'X-AUDIT-BILLING', reason: 'trace_facturation' },
    { id: 'X-TRIAL', reason: 'essai_accorde' },
    { id: 'X-MEMBERSHIP', reason: 'adhesion' },
    { id: 'X-PLATFORM', reason: 'compte_plateforme' },
    { id: 'X-FARM-ORG', reason: 'ferme_organisation' },
    { id: 'X-FARM-SHARED', reason: 'ferme_partagee' },
    { id: 'X-DELETION-PENDING', reason: 'suppression_demandee' },
    { id: 'X-CREATED-AFTER-GO-LIVE', reason: 'cree_apres_mise_en_ligne' },
    { id: 'X-ACTIVE-DURING-NOTICE', reason: 'actif_pendant_preavis' },
    { id: 'X-RESTORED', reason: 'restaure' },
  ],
  /** Definitive failure of a payment (X-PAY-ANY): `echoue` for more than this many days AND absent from every reconciliation. */
  definitiveFailureDays: 90,
  dryRunReport: ['total_candidats', 'par_motif_exclusion', 'perimetre_final', 'synchronises_30_jours', 'connectes_30_jours', 'avec_fermes', 'avec_rappels_ouverts'],
  noticeDaysBefore: 30,
  noticeChannels: ['sms', 'email', 'app'],
  maxAccountsPerDay: 3000,
  batchSize: 200,
  itemStatuses: ['a_traiter', 'efface', 'exclu', 'reporte'],
  backupMaxAgeHours: 24,
  auditPersonalData: false,
  auditFields: ['run_id', 'user_id', 'item_status', 'reason', 'at', 'backup_label', 'po_approval_ref', 'criteria_version', 'operator_ref'],
  writesTrialFingerprints: false,
} as const);

export type ExclusionId = (typeof PURGE_CRITERIA.exclusions)[number]['id'];
export type ExclusionReason = (typeof PURGE_CRITERIA.exclusions)[number]['reason'];

/** Column name of the flag of an exclusion in the evaluation query (`X-PAY-ANY` -> `x_pay_any`). */
export const flagColumn = (id: ExclusionId): string => id.toLowerCase().replace(/-/g, '_');
