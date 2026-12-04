import { loadPaymentBox, NoKeyringIntegrity } from './aggregator.defaults';
import { PAYMENT_BOX, PAYMENT_INTEGRITY } from './aggregator.types';

/**
 * The ONLY place that loads the keyring for the sealed box and binds it to the integrity port. Isolated on purpose: the security branch (S-04)
 * owns this binding in the merged module and replaces this array by its own, so that the keyring is loaded once.
 */
export const PAYMENT_BOX_PROVIDERS = [
  { provide: PAYMENT_BOX, useFactory: () => loadPaymentBox() },
  { provide: PAYMENT_INTEGRITY, inject: [PAYMENT_BOX], useFactory: (box: ReturnType<typeof loadPaymentBox>) => box ?? new NoKeyringIntegrity() },
];
