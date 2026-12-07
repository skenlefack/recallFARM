import { ApiError } from '../api/client';

/** 429 : secondes a attendre (60 par defaut) et motif (file de hachage pleine ou limite). */
export function rateLimit(e: unknown): { seconds: number; busy: boolean } | null {
  if (!(e instanceof ApiError) || e.code !== 'RATE_LIMITED') return null;
  const s = Number(e.details?.retry_after_s);
  return { seconds: s > 0 ? s : 60, busy: e.rule === 'AUTH-BUSY' };
}
