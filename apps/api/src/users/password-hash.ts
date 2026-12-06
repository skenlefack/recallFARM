/**
 * D-13, ADR-020 « H » : hachage des mots de passe par `crypto.scrypt` de Node (aucune dependance).
 *
 * Format versionne stocke dans `users.password_hash` :
 *   `$scrypt$v=1$ln=15,r=8,p=3$<sel base64 sans remplissage>$<hache base64 sans remplissage>`
 * Les parametres sont lus DANS la chaine (jamais dans la configuration) : changer les parametres courants fait re-hacher a la
 * connexion reussie suivante (`needsRehash`), sans migration. Un autre algorithme s'ajoutera par son prefixe.
 * Le mot de passe est normalise en NFKC avant tout calcul. Comparaison en temps constant (`timingSafeEqual`).
 * Fonctions pures et classe de charge sans acces a la base : tout est teste seul (100 % des branches).
 */
import { randomBytes, scrypt as nodeScrypt, timingSafeEqual } from 'crypto';
import { promisify } from 'util';
import { AppError } from '../common/errors';

export interface ScryptParams {
  /** log2 de N (cout CPU et memoire : 128 * N * r octets). */
  ln: number;
  r: number;
  p: number;
}

export const SALT_BYTES = 16;
export const KEY_BYTES = 32;
/** `maxmem` explicite : le defaut de Node (32 Mio) echoue des N = 2^15 avec r = 8 (ADR-020). */
export const MAXMEM_BYTES = 64 * 1024 * 1024;
/** Bornes acceptees pour les parametres lus dans une chaine stockee ou donnes par la configuration. */
export const LN_BOUNDS: readonly [number, number] = [14, 17];
export const R_BOUNDS: readonly [number, number] = [1, 16];
export const P_BOUNDS: readonly [number, number] = [1, 16];

export const HASH_FORMAT = /^\$scrypt\$v=1\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/;

/** Signature de `crypto.scrypt` utilisee (remplacable dans les tests). */
export type ScryptFn = (password: string, salt: Buffer, keylen: number, options: { N: number; r: number; p: number; maxmem: number }) => Promise<Buffer>;

export const scryptAsync: ScryptFn = promisify(nodeScrypt) as ScryptFn;

export const normalisePassword = (password: string): string => password.normalize('NFKC');

const b64 = (buf: Buffer): string => buf.toString('base64').replace(/=+$/, '');
const inBounds = (n: number, [lo, hi]: readonly [number, number]): boolean => n >= lo && n <= hi;

export interface ParsedHash extends ScryptParams {
  salt: Buffer;
  key: Buffer;
}

/** Relit une chaine stockee ; null si le format n'est pas celui-ci ou si les parametres sortent des bornes (jamais de calcul demesure). */
export function parseHash(stored: string): ParsedHash | null {
  const m = HASH_FORMAT.exec(stored);
  if (!m) return null;
  const parsed = { ln: Number(m[1]), r: Number(m[2]), p: Number(m[3]), salt: Buffer.from(m[4], 'base64'), key: Buffer.from(m[5], 'base64') };
  return inBounds(parsed.ln, LN_BOUNDS) && inBounds(parsed.r, R_BOUNDS) && inBounds(parsed.p, P_BOUNDS) ? parsed : null;
}

export function assertParams(params: ScryptParams): void {
  if (!inBounds(params.ln, LN_BOUNDS) || !inBounds(params.r, R_BOUNDS) || !inBounds(params.p, P_BOUNDS)) {
    throw new Error(`parametres scrypt hors bornes (ln ${LN_BOUNDS.join('..')}, r ${R_BOUNDS.join('..')}, p ${P_BOUNDS.join('..')})`);
  }
}

const options = (p: ScryptParams) => ({ N: 2 ** p.ln, r: p.r, p: p.p, maxmem: MAXMEM_BYTES });

export async function hashPassword(password: string, params: ScryptParams, scrypt: ScryptFn = scryptAsync): Promise<string> {
  assertParams(params);
  const salt = randomBytes(SALT_BYTES);
  const key = await scrypt(normalisePassword(password), salt, KEY_BYTES, options(params));
  return `$scrypt$v=1$ln=${params.ln},r=${params.r},p=${params.p}$${b64(salt)}$${b64(key)}`;
}

/** true seulement si `stored` est une chaine valide ET que le mot de passe correspond. Un seul calcul scrypt dans tous les cas valides. */
export async function verifyPassword(password: string, stored: string, scrypt: ScryptFn = scryptAsync): Promise<boolean> {
  const parsed = parseHash(stored);
  if (!parsed) return false;
  const key = await scrypt(normalisePassword(password), parsed.salt, parsed.key.length, options(parsed));
  return key.length === parsed.key.length && timingSafeEqual(key, parsed.key);
}

/** Vrai quand la chaine n'est pas lisible ou que ses parametres different des parametres courants : re-hacher apres une connexion reussie. */
export function needsRehash(stored: string, current: ScryptParams): boolean {
  const parsed = parseHash(stored);
  return !parsed || parsed.ln !== current.ln || parsed.r !== current.r || parsed.p !== current.p || parsed.key.length !== KEY_BYTES;
}

/**
 * AUTH-L05 : au plus `concurrency` calculs a la fois par processus, `queue` en attente au plus ; au-dela 429 `AUTH-BUSY`
 * (`retry_after_s` 5). Le hachage est le seul vrai risque de charge (32 Mio et ~250 ms par calcul).
 */
export class HashGate {
  private running = 0;
  private readonly waiting: Array<() => void> = [];

  constructor(
    private readonly concurrency: number,
    private readonly queue: number,
  ) {}

  /** Calculs en cours et en file (metrique, tests). */
  get load(): { running: number; waiting: number } {
    return { running: this.running, waiting: this.waiting.length };
  }

  async run<T>(fn: () => Promise<T>): Promise<T> {
    if (this.running >= this.concurrency) {
      if (this.waiting.length >= this.queue) throw new AppError('RATE_LIMITED', 'Service occupé, réessayez dans quelques secondes.', { details: { rule: 'AUTH-BUSY', retry_after_s: 5 } });
      // La place est transmise telle quelle a l'attendeur : `running` ne change pas entre la fin d'un calcul et le reveil du suivant.
      await new Promise<void>((resolve) => this.waiting.push(resolve));
    } else this.running++;
    try {
      return await fn();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.running--;
    }
  }
}

/** Mot de passe faux, a ne jamais accepter, qui sert au calcul factice des identifiants inconnus (jamais un mot de passe tapable : 32 octets aleatoires). */
export const randomSecret = (): string => randomBytes(32).toString('hex');
