import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

/**
 * Review rule (D-13, EF-AUT-01): only the route that consumes an `email_verified` or `password_reset` token WRITES `users.email_verified_at`.
 * No other code of `src` may write the column outside the database module (entities, migrations). Reading it (a future `GET /me` that
 * returns `email_verified`) is allowed and never listed. When the consuming routes arrive (BE-MDP-04bis, BE-MDP-07), their files are
 * listed here, each with the token purpose it consumes.
 */
const ALLOWED_WRITERS: readonly string[] = [];

/** A write: a SET clause naming the column, an assignment (`x.email_verified_at = ...`, not `==`), or an object property given a date. */
export const WRITE_RE =
  /\bSET\b[^;`]*?\bemail_verified_at\b|\bemail_verified_at\s*=(?![=>])|\bemailVerifiedAt\s*=(?![=>])|\bemail_verified_at\s*:\s*(?:new Date|Date\.now|now\(|sql`)/s;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
  });
}
const rel = (src: string, p: string) => relative(src, p).split(sep).join('/');

describe('writers of users.email_verified_at (review rule)', () => {
  const src = join(__dirname, '..');
  const scanned = walk(src);

  it('the scan really covers the source tree and the column exists where it should (the test cannot pass on nothing)', () => {
    expect(scanned.length).toBeGreaterThan(100);
    expect(readFileSync(join(src, 'database/entities/accounts.ts'), 'utf8')).toMatch(/email_verified_at/);
  });

  it('the write pattern catches writes and leaves reads alone', () => {
    for (const w of ['UPDATE users SET email_verified_at = now() WHERE id = $1', 'u.email_verified_at = new Date();', 'SET full_name = $2, email_verified_at = $3', 'repo.update(id, { email_verified_at: new Date() })']) expect(w).toMatch(WRITE_RE);
    for (const r of ['WHERE email_verified_at IS NOT NULL', 'email_verified: u.email_verified_at != null', 'if (u.email_verified_at === null) return', 'email_verified_at: Date | null;', 'SELECT email_verified_at FROM users']) expect(r).not.toMatch(WRITE_RE);
  });

  it('no file of src outside src/database writes the column, except the listed token-consuming routes', () => {
    const writers = scanned.filter((p) => !rel(src, p).startsWith('database/')).filter((p) => WRITE_RE.test(readFileSync(p, 'utf8'))).map((p) => rel(src, p));
    expect(writers.filter((w) => !ALLOWED_WRITERS.includes(w))).toEqual([]);
  });
});
