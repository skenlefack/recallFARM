import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

/**
 * Review rule (D-13, EF-AUT-01): only the route that consumes an `email_verified` or `password_reset` token WRITES `users.email_verified_at`.
 * No other code of `src` may write the column outside the database module (entities, migrations). Reading it (a future `GET /me` that
 * returns `email_verified`) is allowed and never listed. When the consuming routes arrive (BE-MDP-04bis, BE-MDP-07), their files are
 * listed here, each with the token purpose it consumes.
 * The future sign-up service (BB-01) writes `signup_requests.email_verified_at`, which carries the same name: it must be listed in ALLOWED_WRITERS too
 * (with its reason), the scan cannot tell the two tables apart.
 */
/** GARDE : toute entree demande une revue securite (la preuve d'adresse decide de l'essai et du lien d'oubli) ; ne jamais l'allonger pour faire passer le test. */
const ALLOWED_WRITERS: readonly string[] = [
  // BE-MDP-07 : POST /auth/email/verify (purpose email_verify) ecrit users.email_verified_at a la creation du compte ET signup_requests.email_verified_at.
  'users/signup.service.ts',
  // BE-MDP-04bis (ADR-022 amende par SEC-05, auth-mot-de-passe 0.4.0) : POST /auth/password/reset (purpose password_reset, lien delivery = email
  // seulement, jamais operator) pose users.email_verified_at quand l'adresse du jeton est celle du compte et que la preuve manquait.
  'users/auth-password.service.ts',
  // C25 (ADR-022, revue globale de la vague 3) : accounts:set-email (users/set-email.ts) REMET email_verified_at a NULL quand l'adresse change
  // (la preuve appartenait a l'ancienne adresse) ; il ne pose jamais de preuve.
  'users/set-email.ts',
];

/** A write: a SET clause naming the column, an assignment (`x.email_verified_at = ...`, not `==`), or an object property given a date. */
export const WRITE_RE = new RegExp(
  [
    String.raw`\bSET\b[^;\x60]*?\bemail_verified_at\b`, // SQL SET clause
    String.raw`\bemail_verified_at\s*=(?![=>])`, // assignment (not == nor =>)
    String.raw`\bemailVerifiedAt\s*=(?![=>])`,
    String.raw`\bemail_verified_at\s*:[^;,}\n]*[,}]`, // object property: update(id, { email_verified_at: x }), set({ email_verified_at: () => ... }); a type member ends with a semicolon
    String.raw`\{[^{}'"]*[{,]\s*email_verified_at\s*[,}]`, // shorthand property: { ...u, email_verified_at } (a SQL select list is not inside braces)
    String.raw`\bINSERT\s+INTO\s+users\s*\([^)]*\bemail_verified_at\b`, // C26: the column named in the column list of an INSERT INTO users (...), multi-line too
  ].join('|'),
  's',
);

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
    for (const w of ['UPDATE users SET email_verified_at = now() WHERE id = $1', 'u.email_verified_at = new Date();', 'SET full_name = $2, email_verified_at = $3', 'repo.update(id, { email_verified_at: new Date() })', 'qb.set({ email_verified_at: () => "now()" })', 'repo.update(id, { email_verified_at: verifiedAt })', 'repo.update(id, { email_verified_at: null })', 'repo.save({ ...u, email_verified_at })']) expect(w).toMatch(WRITE_RE);
    for (const r of ['WHERE email_verified_at IS NOT NULL', 'email_verified: u.email_verified_at != null', 'if (u.email_verified_at === null) return', 'email_verified_at: Date | null;', 'SELECT email_verified_at FROM users', 'SELECT id, email_verified_at, phone FROM users', 'email_verified_at?: Date;', 'readonly email_verified_at: string | null;']) expect(r).not.toMatch(WRITE_RE);
  });

  it('C26 : a column named in the column list of an INSERT INTO users (...) is a write, multi-line included ; a SELECT is not', () => {
    const insert = `INSERT INTO users (id, phone, email,
        email_verified_at, locale)
     VALUES ($1, $2, $3, now(), $4), ($5, $6, $7, now(), $8)`;
    expect(insert).toMatch(WRITE_RE);
    expect('INSERT INTO users(id, email_verified_at) VALUES ($1, now())').toMatch(WRITE_RE);
    for (const r of [`SELECT id,
  email_verified_at
 FROM users WHERE id = $1`, 'INSERT INTO users (id, phone, email) SELECT id, phone, email FROM t WHERE email_verified_at IS NULL', 'INSERT INTO consents (user_id, email_verified_at_copy) VALUES ($1, $2)']) {
      expect(r).not.toMatch(WRITE_RE);
    }
  });

  it('no file of src outside src/database writes the column, except the listed token-consuming routes', () => {
    const writers = scanned.filter((p) => !rel(src, p).startsWith('database/')).filter((p) => WRITE_RE.test(readFileSync(p, 'utf8'))).map((p) => rel(src, p));
    expect(writers.filter((w) => !ALLOWED_WRITERS.includes(w))).toEqual([]);
  });
});
