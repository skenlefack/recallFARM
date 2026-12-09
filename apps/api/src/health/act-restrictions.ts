/**
 * Contract inscription-essai 0.5.4 `sync_act_restrictions.forbidden`: « cost_minor non nul (et different de 0) ». One rule for both channels of rappel_fait
 * in read-only mode: POST /reminders/{id}/confirm (HealthEventsService) and the sync push (SyncWriteGate). A cost is a cost OTHER THAN 0: an empty value,
 * 0, `{amount_minor: 0}` or `{amount_minor: null}` is no cost; any other value (a non-zero amount, a value that is not a number nor an object) is one. Pure.
 */
export function isNonZeroCost(cost: unknown): boolean {
  if (cost === null || cost === undefined) return false;
  if (typeof cost === 'object') {
    const amount = (cost as { amount_minor?: unknown }).amount_minor;
    return amount !== null && amount !== undefined && Number(amount) !== 0;
  }
  return Number(cost) !== 0;
}
