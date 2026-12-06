import { act } from '@testing-library/react';
import { vi } from 'vitest';

export const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Erreur de l'API au format du contrat : { error: { code, message, details: { rule, ... } } }. */
export const apiError = (status: number, code: string, rule: string, extra: Record<string, unknown> = {}) =>
  json(status, { error: { code, message: 'brut du serveur', details: { rule, ...extra } } });

/** Avance l'horloge seconde par seconde : le compte a rebours se rearme apres chaque rendu. */
export async function advance(ms: number): Promise<void> {
  for (let left = ms; left > 0; left -= 1000) {
    await act(async () => {
      await vi.advanceTimersByTimeAsync(Math.min(1000, left));
    });
  }
}
