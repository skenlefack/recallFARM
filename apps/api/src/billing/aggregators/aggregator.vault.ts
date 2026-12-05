import { Inject, Injectable, Optional } from '@nestjs/common';
import { SecretBox, SecretBoxError } from '../../common/security/secret-box';
import { PaymentAggregatorSecret } from '../../database/entities';
import { PAYMENT_SECRET_BOX } from './secrets.box';

/**
 * Reads the stored secrets (ADR-017 D2). The only place of the module that decrypts: callers get values in memory, for the length of a
 * validation (R3) or of a registry rebuild, never in a view, a journal or an error. Decryption errors carry the secret NAME, never a value.
 */
@Injectable()
export class PaymentSecretVault {
  constructor(@Optional() @Inject(PAYMENT_SECRET_BOX) private readonly box: SecretBox | null = null) {}

  get available(): boolean {
    return this.box !== null;
  }

  /** Throws `SecretBoxError` (KEYRING_MISSING without keyring, KID_UNKNOWN, DECRYPT_FAILED...) for a row that cannot be opened. */
  open(aggregatorId: string, row: Pick<PaymentAggregatorSecret, 'name' | 'generation' | 'kid' | 'envelope'>): string {
    if (!this.box) throw new SecretBoxError('KEYRING_MISSING', 'trousseau absent');
    return this.box.open({ aggregatorId, name: row.name, generation: row.generation }, { kid: row.kid, envelope: row.envelope });
  }

  /**
   * Values of the newest generation of each stored secret that can be opened. A row that cannot be opened is left out: this is for
   * the draft validation (R3), where "no value to compare" is the safe reading; the registry uses `open` and fails on the first error.
   */
  newestValues(aggregatorId: string, rows: readonly PaymentAggregatorSecret[]): Record<string, string> {
    const out: Record<string, string> = {};
    if (!this.box) return out;
    const newest = new Map<string, PaymentAggregatorSecret>();
    for (const r of rows) if (!newest.has(r.name) || newest.get(r.name)!.generation < r.generation) newest.set(r.name, r);
    for (const [name, r] of newest) {
      try {
        out[name] = this.open(aggregatorId, r);
      } catch (e) {
        if (!(e instanceof SecretBoxError)) throw e;
      }
    }
    return out;
  }
}
