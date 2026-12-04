import { runTransition, WorkflowCheck } from './aggregators/aggregator.workflows';

/**
 * State machine of a payment (dossier 01 section 5), declared as data and run by the workflow engine (ENGINES.md section 7), like the
 * aggregator versions: no `if` on a payment status decides a transition elsewhere in the module for what is declared here.
 *
 * `manual_refund` is the pilot's refund (decision PO 2026-12-04): the money went back through the console of the aggregator and is recorded
 * here, a confirmed payment becomes `rembourse` without any call. The other transitions are the ones the module already performs
 * (initiation, callback, status query, operator decision, automatic refund); `payment.spec.ts` checks the graph against the engine.
 */
export const PAYMENT_WORKFLOW = {
  code: 'payment',
  states: ['initie', 'en_attente', 'a_verifier', 'confirme', 'echoue', 'remboursement_en_cours', 'rembourse'],
  initial: 'initie',
  // `echoue` is not final: a late confirmation still turns it into `confirme` (money taken always wins).
  final: ['rembourse'],
  transitions: [
    { code: 'accept', from: ['initie'], to: 'en_attente' },
    { code: 'refuse', from: ['initie', 'en_attente', 'a_verifier'], to: 'echoue' },
    { code: 'confirm', from: ['initie', 'en_attente', 'a_verifier', 'echoue'], to: 'confirme' },
    { code: 'flag', from: ['initie', 'en_attente'], to: 'a_verifier' },
    { code: 'refund_start', from: ['confirme', 'remboursement_en_cours'], to: 'remboursement_en_cours' },
    { code: 'refund_done', from: ['remboursement_en_cours'], to: 'rembourse' },
    { code: 'refund_refused', from: ['remboursement_en_cours'], to: 'confirme' },
    { code: 'manual_refund', from: ['confirme'], to: 'rembourse' },
  ],
};

/** Engine verdict for one payment transition. */
export function paymentTransition(from: string, transition: string): WorkflowCheck {
  return runTransition(PAYMENT_WORKFLOW, from, transition, {});
}
