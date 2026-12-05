import { Logger } from '@nestjs/common';
import { KEYRING_FILE_ENV, KeyringIo, loadKeyringFromEnv, SecretBox, SecretBoxError } from '../../common/security/secret-box';

/** Injection token of the sealed box (S-01) loaded at start-up; `null` when no keyring is usable. */
export const PAYMENT_SECRET_BOX = Symbol('PAYMENT_SECRET_BOX');

/**
 * Loads the keyring named by PAYMENT_SECRETS_KEYRING_FILE ONCE, at start-up (a rotation restarts the API, runbook D-01).
 * Not configured: `null`, silently (development, tests). Configured but unusable: `null` and ONE warning carrying the error code
 * only (SecretBoxError messages never cite a value, a key or a path). Any other error is a bug and propagates.
 * Without a box, writing a secret answers 422 PAY-AGG-KEYRING and versions cannot be signed: nothing is ever stored in clear.
 */
export function loadSecretBox(env: NodeJS.ProcessEnv = process.env, io?: KeyringIo, log: Pick<Logger, 'warn'> = new Logger('PaymentSecrets')): SecretBox | null {
  if (!env[KEYRING_FILE_ENV]?.trim()) return null;
  try {
    return new SecretBox(loadKeyringFromEnv(env, io));
  } catch (e) {
    if (!(e instanceof SecretBoxError)) throw e;
    log.warn(`trousseau des secrets de paiement inutilisable (${e.code}) : ecriture des secrets et signature des versions refusees`);
    return null;
  }
}
