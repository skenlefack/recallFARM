import { AppError, ErrorBody } from '../common/errors';

/**
 * Codes of the parcours contract used by the Structure views (docs/contracts/parcours.openapi.json `x-error-codes`): the contract
 * puts the code itself in `error.code` and the rule in `details.rule`. Same shape as studio/parcours/parcours-errors.ts (MP-PARC-04,
 * not merged yet): to be unified when both branches meet (Q-PARC-BB01-05).
 */
export const ORG_PARC_ERROR_STATUS = { 'PARC-ROLE': 403, 'PARC-QUOTA-PLAFOND': 422 } as const;
export type OrgParcErrorCode = keyof typeof ORG_PARC_ERROR_STATUS;

export class OrgParcError extends AppError {
  private readonly body: ErrorBody;

  constructor(
    public readonly parcCode: OrgParcErrorCode,
    message: string,
    details: Record<string, unknown> = {},
  ) {
    super('BUSINESS_RULE', message, { details });
    // The contract code replaces the generic one (same rendered shape, ErrorBody types the code as the generic list).
    this.body = { error: { code: parcCode, message, details } } as unknown as ErrorBody;
  }

  override getStatus(): number {
    return ORG_PARC_ERROR_STATUS[this.parcCode];
  }

  override getResponse(): ErrorBody {
    return this.body;
  }
}

/** One answer for "does not exist" and "another Structure" (SEC-PARC-02, Q-PARC-SEC-12): nothing to enumerate. */
export const ORG_NOT_FOUND = 'Organisation';
