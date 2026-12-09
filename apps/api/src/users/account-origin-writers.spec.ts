import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

/**
 * Review rule (ADR-022, auth-mot-de-passe 0.4.0 x-account-origin.writers, C26): `users.account_origin` is written ONCE, by POST /v1/auth/email/verify
 * (`users/signup.service.ts`, `'site'` in the INSERT of the account). Every other creation path keeps the default `hors_site`; the column is immutable
 * (trigger of migration 032). No other code of `src` outside the database module (entity, migrations) may write it. Same write pattern as
 * `database/email-proof-writers.spec.ts` (SET clause, assignment, object property, shorthand, column list of an INSERT INTO users).
 */
/** GARDE : toute entree demande une revue securite (l'origine decide des SMS d'un compte) ; ne jamais l'allonger pour faire passer le test. */
const ALLOWED_WRITERS: readonly string[] = ['users/signup.service.ts'];

export const ORIGIN_WRITE_RE = new RegExp(
  [
    String.raw`\bSET\b[^;\x60]*?\baccount_origin\b`,
    // Assignment statement (ends with `;` outside a template literal): unlike email_verified_at, the column is READ with `=` in SQL
    // (`account_origin = 'site' AND ...`, inside backticks), which is not a write.
    String.raw`\baccount_origin\s*=(?![=>])[^;\n\x60]*;`,
    String.raw`\baccountOrigin\s*=(?![=>])[^;\n\x60]*;`,
    String.raw`\baccount_origin\s*:[^;,}\n]*[,}]`,
    String.raw`\{[^{}'"]*[{,]\s*account_origin\s*[,}]`,
    String.raw`\bINSERT\s+INTO\s+users\s*\([^)]*\baccount_origin\b`,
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

describe('writers of users.account_origin (review rule, ADR-022)', () => {
  const src = join(__dirname, '..');
  const scanned = walk(src);

  it('the scan covers the source tree and the column exists in the entity (cannot pass on nothing)', () => {
    expect(scanned.length).toBeGreaterThan(100);
    expect(readFileSync(join(src, 'database/entities/accounts.ts'), 'utf8')).toMatch(/account_origin/);
  });

  it('the write pattern catches writes and leaves reads alone', () => {
    const writes = [
      "UPDATE users SET account_origin = 'site' WHERE id = $1",
      "u.account_origin = 'site';",
      "repo.update(id, { account_origin: 'site' })",
      'repo.save({ ...u, account_origin })',
      "INSERT INTO users (id, phone,\n   email, account_origin)\n VALUES ($1, $2, $3, 'site'), ($4, $5, $6, 'site')",
    ];
    for (const w of writes) expect(w).toMatch(ORIGIN_WRITE_RE);
    const reads = [
      "WHERE account_origin = 'site' AND phone_verified_at IS NULL",
      "(u.account_origin = 'site' AND u.phone_verified_at IS NULL)",
      "return !!u && u.account_origin === 'site' && !u.phone_verified_at;",
      'account_origin?: string | null;',
      'SELECT id,\n  account_origin\n FROM users WHERE id = $1',
      'SELECT id, phone, account_origin, phone_verified_at FROM users',
    ];
    for (const r of reads) expect(r).not.toMatch(ORIGIN_WRITE_RE);
  });

  it('no file of src outside src/database writes the column, except email/verify (signup.service.ts)', () => {
    const writers = scanned.filter((p) => !rel(src, p).startsWith('database/')).filter((p) => ORIGIN_WRITE_RE.test(readFileSync(p, 'utf8'))).map((p) => rel(src, p));
    expect(writers.filter((w) => !ALLOWED_WRITERS.includes(w))).toEqual([]);
    expect(writers).toEqual(['users/signup.service.ts']);
  });
});
