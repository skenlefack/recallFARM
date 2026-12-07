import { readdirSync, readFileSync, statSync } from 'fs';
import { join, relative, sep } from 'path';

/**
 * Review rule (D-13, EF-AUT-01): only the route that consumes an `email_verify` or `password_reset` token writes `users.email_verified_at`.
 * No other code of `src` may name the column outside the database module (entities, migrations). When the consuming routes arrive
 * (BE-MDP-04bis, BE-MDP-07), their files are listed here, each with the token purpose it consumes.
 */
const ALLOWED_WRITERS: readonly string[] = [];

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? walk(p) : p.endsWith('.ts') && !p.endsWith('.spec.ts') ? [p] : [];
  });
}

describe('writers of users.email_verified_at (review rule)', () => {
  it('no file of src outside src/database names the column, except the listed token-consuming routes', () => {
    const src = join(__dirname, '..');
    const writers = walk(src)
      .filter((p) => !relative(src, p).split(sep).join('/').startsWith('database/'))
      .filter((p) => /email_verified_at|emailVerifiedAt/.test(readFileSync(p, 'utf8')))
      .map((p) => relative(src, p).split(sep).join('/'));
    expect(writers.filter((w) => !ALLOWED_WRITERS.includes(w))).toEqual([]);
  });
});
