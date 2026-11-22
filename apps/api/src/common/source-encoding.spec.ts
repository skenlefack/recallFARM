import { readdirSync, readFileSync, statSync } from 'fs';
import { join } from 'path';

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((n) => {
    const p = join(dir, n);
    return statSync(p).isDirectory() ? files(p) : p.endsWith('.ts') ? [p] : [];
  });
}

describe('encodage des sources', () => {
  it('M4 : tous les fichiers de apps/api/src sont de l UTF-8 valide, sans caractere de remplacement', () => {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    const bad: string[] = [];
    for (const f of files(join(__dirname, '..'))) {
      try {
        if (decoder.decode(readFileSync(f)).includes(String.fromCharCode(0xfffd))) bad.push(f);
      } catch (e) {
        bad.push(`${f}: ${(e as Error).message}`);
      }
    }
    expect(bad).toEqual([]);
  });
});
