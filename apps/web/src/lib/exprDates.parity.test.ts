import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

// RG-PAR-02 : exprDates.ts est une copie de apps/api/src/params/expr/dates.ts (le build web ne sort pas de apps/web).
// Seul l'en-tete (commentaire de copie) peut differer : le code doit etre identique.
const strip = (s: string) => s.replace(/\r\n/g, '\n').replace(/^\/\*\*[\s\S]*?\*\/\n/, '');

describe('exprDates.ts = copie de la source API', () => {
  it('a le meme code que apps/api/src/params/expr/dates.ts', () => {
    const api = readFileSync(resolve(process.cwd(), '../api/src/params/expr/dates.ts'), 'utf8');
    const web = readFileSync(resolve(process.cwd(), 'src/lib/exprDates.ts'), 'utf8');
    expect(strip(web)).toBe(strip(api));
  });
});
