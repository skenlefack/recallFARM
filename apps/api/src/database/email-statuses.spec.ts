import { readFileSync } from 'fs';
import { join } from 'path';
import { EMAIL_STATUSES } from './migrations/1761500000024-SignupTrialTables';

const read = (rel: string) => readFileSync(join(__dirname, '..', rel), 'utf8');
const words = (union: string) => [...union.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]);

/** Reads the statuses the code can write to `outbound_emails.status` from their declarations (a type cannot be listed at run time). */
function producedStatuses(): { source: string; values: string[] }[] {
  const providers = read('notifications/providers.ts');
  const messaging = read('notifications/messaging.service.ts');
  const sendResult = /export interface SendResult \{[^}]*?status:\s*([^;]+);/s.exec(providers);
  const delivery = /export type DeliveryStatus\s*=\s*([^;]+);/.exec(messaging);
  const deferred = /export const DEFERRED_STATUS\s*=\s*'([a-z_]+)'/.exec(messaging);
  if (!sendResult || !delivery || !deferred) throw new Error('declaration des statuts introuvable : adapter ce test, ne pas le supprimer');
  return [
    { source: 'SendResult.status (providers.ts)', values: words(sendResult[1]) },
    { source: 'DeliveryStatus (messaging.service.ts)', values: words(delivery[1]) },
    { source: 'DEFERRED_STATUS (messaging.service.ts)', values: [deferred[1]] },
  ];
}

describe('outbound_emails.status CHECK against the statuses the code produces (ADR-018, DI-01)', () => {
  it('every status produced by the code is allowed by EMAIL_STATUSES (Postmark has no idempotency key: an unknown outcome must be storable)', () => {
    const missing = producedStatuses().flatMap((p) => p.values.filter((v) => !EMAIL_STATUSES.includes(v)).map((v) => `${v} (${p.source})`));
    expect(missing).toEqual([]);
  });

  it('the declarations are really read (a broken regex must not make the test vacuous)', () => {
    const all = producedStatuses().flatMap((p) => p.values);
    expect(all).toEqual(expect.arrayContaining(['envoye', 'echoue', 'inconnu', 'delivre', 'reporte']));
  });
});
