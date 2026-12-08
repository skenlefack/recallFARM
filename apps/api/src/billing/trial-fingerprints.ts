import { Logger } from '@nestjs/common';

/**
 * Peppers of the trial fingerprints (`trial_grants`, ADR-018): read from the environment, never from the repository.
 *  - TRIAL_HASH_PEPPER            current pepper, STRICT base64 of 32 bytes at least (`openssl rand -base64 48`);
 *  - TRIAL_HASH_KEY_ID            identifier written to `trial_grants.hash_key_id` with the current pepper (default `k1`);
 *  - TRIAL_HASH_PEPPERS_PREVIOUS  optional, rotation: `id:base64,id2:base64`, still READ (a trial given under an old key stays refused), never written.
 * An example value (change-me, example...) is refused like a missing one. In production the API refuses to start without a valid current pepper
 * (config.ts); elsewhere a trial is not granted without one (`essai_indisponible`, logged): creating an account is never blocked by it.
 */
export interface TrialPepper {
  id: string;
  pepper: Buffer;
}

const MIN_BYTES = 32;
const ID_RE = /^[A-Za-z0-9._-]{1,32}$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** Values copied from an example file or a placeholder (same family as the secrets of config.ts). */
const EXAMPLE = /change[-_]?me|dev-only|example|exemple|placeholder|secret123|password|votre|your[-_]/i;
const logger = new Logger('TrialPeppers');
const warned = new Set<string>();
const warnOnce = (msg: string) => {
  if (warned.has(msg)) return;
  warned.add(msg);
  logger.warn(msg);
};

/** Why a base64 pepper is unusable, or null: strict alphabet and padding (no whitespace, no URL alphabet), a canonical encoding, enough bytes, not an example. */
function problemOf(v: string): string | null {
  if (v !== v.trim() || !BASE64.test(v) || v.length % 4 !== 0) return 'pas du base64 strict (alphabet standard, rembourrage =, sans espace)';
  const b = Buffer.from(v, 'base64');
  if (b.toString('base64') !== v) return 'base64 non canonique';
  if (b.length < MIN_BYTES) return `${b.length} octets, ${MIN_BYTES} au moins`;
  if (EXAMPLE.test(v) || EXAMPLE.test(b.toString('latin1'))) return 'valeur d exemple';
  return null;
}

/** Why TRIAL_HASH_PEPPER cannot be used (message for the start-up error), or null when it can. */
export function trialPepperProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const v = env.TRIAL_HASH_PEPPER;
  if (v === undefined || v === '') return 'TRIAL_HASH_PEPPER absent';
  const p = problemOf(v);
  if (p) return `TRIAL_HASH_PEPPER invalide : ${p}`;
  const id = (env.TRIAL_HASH_KEY_ID ?? '').trim() || 'k1';
  return ID_RE.test(id) ? null : 'TRIAL_HASH_KEY_ID invalide (1 a 32 caracteres : lettres, chiffres, . _ -)';
}

/** Previous keys of TRIAL_HASH_PEPPERS_PREVIOUS: the usable ones, and the unusable ones with the reason (identifier only, never the value). */
function previousKeys(env: NodeJS.ProcessEnv, currentId: string): { keys: TrialPepper[]; bad: Array<{ id: string; why: string }> } {
  const keys: TrialPepper[] = [];
  const bad: Array<{ id: string; why: string }> = [];
  for (const part of (env.TRIAL_HASH_PEPPERS_PREVIOUS ?? '').split(',')) {
    if (!part.trim()) continue;
    const [pid, value, ...rest] = part.trim().split(':');
    const validId = !!pid && ID_RE.test(pid);
    const taken = pid === currentId || keys.some((p) => p.id === pid);
    const why = !validId ? 'identifiant invalide' : !value || rest.length ? 'forme id:base64 attendue' : taken ? 'identifiant deja pris' : problemOf(value);
    if (why) bad.push({ id: validId ? pid : '?', why });
    else keys.push({ id: pid, pepper: Buffer.from(value, 'base64') });
  }
  return { keys, bad };
}

/**
 * Why the whole configuration of the peppers cannot be accepted at start-up (production): the current pepper, then every previous key (a malformed
 * previous key would silently forget the trials given under it, so it refuses like the current one). null when all is usable.
 */
export function trialPepperConfigProblem(env: NodeJS.ProcessEnv = process.env): string | null {
  const current = trialPepperProblem(env);
  if (current) return current;
  const { bad } = previousKeys(env, (env.TRIAL_HASH_KEY_ID ?? '').trim() || 'k1');
  return bad.length ? `TRIAL_HASH_PEPPERS_PREVIOUS invalide : ${bad.map((b) => `cle ${b.id} (${b.why})`).join(', ')}` : null;
}

/** Current pepper first, then the previous ones; null when the current one is unusable. A previous key that is skipped is reported (its identifier only). */
export function trialPeppers(env: NodeJS.ProcessEnv = process.env): TrialPepper[] | null {
  if (trialPepperProblem(env)) return null;
  const id = (env.TRIAL_HASH_KEY_ID ?? '').trim() || 'k1';
  const { keys, bad } = previousKeys(env, id);
  // A skipped old key means its trials are no longer recognised: said once, with the identifier only (never the value).
  for (const b of bad) warnOnce(`ancienne cle d'empreinte ignoree (${b.id}) : ${b.why}`);
  return [{ id, pepper: Buffer.from(env.TRIAL_HASH_PEPPER as string, 'base64') }, ...keys];
}
