import { validateTransition, workflowErrors } from '../../params/engine/workflows';

/**
 * State machines of the aggregators (dossier 01 section 5, ADR-017 D5), declared as data and run by the workflow engine
 * (ENGINES.md section 7, same engine as the packs): no `if` on a state elsewhere in the module. The database trigger
 * `rf_payment_version_guard` enforces the same graph (defence in depth), generated from `VERSION_STATE_TRANSITIONS` (migration 021);
 * `aggregator.spec.ts` compares the engine to that constant.
 * Guards are expressions of the shared language over `subject`.
 *
 * `abandonnee` exists only because the engine requires a final state: no transition reaches it (a version is never
 * deleted through the API) and it keeps `retiree` re-approvable.
 */
export const VERSION_WORKFLOW = {
  code: 'payment_aggregator_version',
  states: ['brouillon', 'soumise', 'approuvee', 'active', 'retiree', 'abandonnee'],
  initial: 'brouillon',
  final: ['abandonnee'],
  transitions: [
    { code: 'submit', from: ['brouillon'], to: 'soumise' },
    // Four eyes (RG-PAR-04): the approver neither created nor edited the version, nor set one of its secrets.
    { code: 'approve', from: ['soumise'], to: 'approuvee', guard: 'subject.independent == true' },
    // A retired version comes back (rollback) only after a NEW approval.
    { code: 'reapprove', from: ['retiree'], to: 'approuvee', guard: 'subject.independent == true' },
    { code: 'reject', from: ['soumise'], to: 'brouillon' },
    { code: 'activate', from: ['approuvee'], to: 'active' },
    { code: 'retire', from: ['active'], to: 'retiree' },
  ],
};

export const AGGREGATOR_WORKFLOW = {
  code: 'payment_aggregator',
  states: ['brouillon', 'actif', 'suspendu', 'archive'],
  initial: 'brouillon',
  final: ['archive'],
  transitions: [
    { code: 'first_activation', from: ['brouillon'], to: 'actif' },
    { code: 'suspend', from: ['actif'], to: 'suspendu' },
    { code: 'resume', from: ['suspendu'], to: 'actif', guard: 'subject.has_active_version == true' },
  ],
};

export type WorkflowCheck = { ok: true; to: string } | { ok: false; error: 'state' | 'guard' | 'internal' };

/** Runs `transition` of `def` from `state`: `state` = unknown or not allowed from here, `guard` = a guard said no. */
export function runTransition(def: unknown, state: string, transition: string, subject: Record<string, unknown>): WorkflowCheck {
  const r = validateTransition(def, state, transition, { subject });
  if (r.ok) return { ok: true, to: r.to };
  if (r.error === 'guard_failed' || r.error === 'guard_error') return { ok: false, error: 'guard' };
  if (r.error === 'invalid_workflow') return { ok: false, error: 'internal' };
  return { ok: false, error: 'state' };
}

/** Structural errors of the two definitions (empty = both run). */
export function workflowDefinitionErrors(): string[] {
  return [VERSION_WORKFLOW, AGGREGATOR_WORKFLOW].flatMap((d) => workflowErrors(d).map((e) => `${d.code}:${e.path}:${e.code}`));
}
