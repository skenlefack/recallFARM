/**
 * Peppers of the trial fingerprints (`trial_grants`, ADR-018): read from the environment, never from the repository.
 *  - TRIAL_HASH_PEPPER         current pepper, base64 of 32 bytes at least (`openssl rand -base64 48`);
 *  - TRIAL_HASH_KEY_ID         identifier written to `trial_grants.hash_key_id` with the current pepper (default `k1`);
 *  - TRIAL_HASH_PEPPERS_PREVIOUS  optional, rotation: `id:base64,id2:base64`, still READ (a trial given under an old key stays refused), never written.
 * Without a usable current pepper the trial is not granted (`indisponible`, logged): creating an account is never blocked by it.
 */
export interface TrialPepper {
  id: string;
  pepper: Buffer;
}

const MIN_BYTES = 32;
const ID_RE = /^[A-Za-z0-9._-]{1,32}$/;

function decode(v: string): Buffer | null {
  const b = Buffer.from(v.trim(), 'base64');
  return b.length >= MIN_BYTES ? b : null;
}

/** Current pepper first, then the previous ones; null when the current one is absent, too short or its identifier is invalid. */
export function trialPeppers(env: NodeJS.ProcessEnv = process.env): TrialPepper[] | null {
  const current = env.TRIAL_HASH_PEPPER ? decode(env.TRIAL_HASH_PEPPER) : null;
  const id = (env.TRIAL_HASH_KEY_ID ?? '').trim() || 'k1';
  if (!current || !ID_RE.test(id)) return null;
  const out: TrialPepper[] = [{ id, pepper: current }];
  for (const part of (env.TRIAL_HASH_PEPPERS_PREVIOUS ?? '').split(',')) {
    const [pid, value] = part.trim().split(':');
    const b = value ? decode(value) : null;
    // A malformed previous key is skipped, never guessed; one with the current identifier is the current key.
    if (pid && ID_RE.test(pid) && b && !out.some((p) => p.id === pid)) out.push({ id: pid, pepper: b });
  }
  return out;
}
