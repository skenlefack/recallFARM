// Oracle du format de hachage d'ADR-020 « H » : `$scrypt$v=1$ln=<log2 N>,r=<r>,p=<p>$<sel b64>$<hache b64>` (base64 sans remplissage).
// Sert a prouver que les parametres du contrat tournent sous Node 22 (maxmem) et que le format se relit ; BE-MDP-02 l'implemente
// dans apps/api. Uniquement node:crypto (aucune dependance, ADR-020).
import { randomBytes, scrypt as scryptCb, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const scrypt = promisify(scryptCb);
const b64 = (buf) => buf.toString('base64').replace(/=+$/, '');

export const FORMAT = /^\$scrypt\$v=1\$ln=(\d{1,2}),r=(\d{1,2}),p=(\d{1,2})\$([A-Za-z0-9+/]{22})\$([A-Za-z0-9+/]{43})$/;

/** @param {{ ln: number, r: number, p: number, salt_bytes: number, key_bytes: number, maxmem_bytes: number }} h */
export async function hash(password, h) {
  const salt = randomBytes(h.salt_bytes);
  const key = await scrypt(password.normalize('NFKC'), salt, h.key_bytes, { N: 2 ** h.ln, r: h.r, p: h.p, maxmem: h.maxmem_bytes });
  return `$scrypt$v=1$ln=${h.ln},r=${h.r},p=${h.p}$${b64(salt)}$${b64(key)}`;
}

/** Relit les parametres dans la chaine (pas dans la configuration) : c'est ce qui permet de les changer sans migration. */
export function parse(stored) {
  const m = FORMAT.exec(stored);
  if (!m) return null;
  return { ln: Number(m[1]), r: Number(m[2]), p: Number(m[3]), salt: Buffer.from(m[4], 'base64'), key: Buffer.from(m[5], 'base64') };
}

export async function verify(password, stored, maxmem) {
  const p = parse(stored);
  if (!p) return false;
  const key = await scrypt(password.normalize('NFKC'), p.salt, p.key.length, { N: 2 ** p.ln, r: p.r, p: p.p, maxmem });
  return key.length === p.key.length && timingSafeEqual(key, p.key);
}

/** Vrai quand les parametres stockes different des parametres courants : re-hacher a la prochaine connexion reussie. */
export function needsRehash(stored, h) {
  const p = parse(stored);
  return !p || p.ln !== h.ln || p.r !== h.r || p.p !== h.p || p.key.length !== h.key_bytes;
}
