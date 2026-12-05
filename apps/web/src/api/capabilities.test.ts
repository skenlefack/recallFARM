/** W-A02-12 (Q-PAY-33) : le site web n'envoie PAS X-RF-Client-Capabilities avant Q-WEB-PAY-05 (checkout carte du site). */
import { afterEach, describe, expect, it } from 'vitest';
import { http, setTransport } from './client';
import { session } from './session';

const HEADER = /x-rf-client-capabilities/i;

afterEach(() => {
  setTransport(null);
  session.clear();
});

describe('X-RF-Client-Capabilities', () => {
  it('aucune requete du client ne porte l’en-tete, ni en lecture, ni en ecriture, ni connecte', async () => {
    const seen: Record<string, string>[] = [];
    setTransport(async (_m, _u, init) => {
      seen.push({ ...init.headers });
      return new Response('{}', { status: 200, headers: { 'Content-Type': 'application/json' } });
    });
    session.setTokens('at', 'rt', 'login');
    await http.get('/plans');
    await http.post('/subscriptions/checkout', { plan: 'pro' });
    await http.get('/admin/notifications', { limit: 1 });
    await http.post('/admin/payments/x/refund', { reason: 'Doublon' });
    expect(seen).toHaveLength(4);
    for (const h of seen) expect(Object.keys(h).filter((k) => HEADER.test(k))).toEqual([]);
  });

  it('aucun fichier source du site ne le definit (a envoyer avec « payer_fields,redirect » seulement apres Q-WEB-PAY-05)', () => {
    const files = import.meta.glob(['../**/*.ts', '../**/*.tsx', '!../**/*.test.ts', '!../**/*.test.tsx'], { query: '?raw', import: 'default', eager: true }) as Record<string, string>;
    expect(Object.keys(files).length).toBeGreaterThan(50);
    const hits = Object.entries(files).filter(([, src]) => HEADER.test(src)).map(([f]) => f);
    expect(hits).toEqual([]);
  });
});
