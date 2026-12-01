import { readdirSync, readFileSync } from 'fs';
import { join, relative } from 'path';

/**
 * The devices.config guard (device-config.ts) only sees ORM writes. This test forbids in src/ the two ways around it
 * (Q-PAR-WF-05 (e), revue m2): raw SQL writing devices.config, and `.callListeners(false)` in a file that writes devices.
 * Migrations (schema, DDL) and tests are out of scope; a data migration on config needs its own check.
 */
const SRC = join(__dirname, '..');

function sources(dir: string): string[] {
  const out: string[] = [];
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isDirectory()) {
      if (relative(SRC, p).replace(/\\/g, '/') !== 'database/migrations') out.push(...sources(p));
    } else if (e.name.endsWith('.ts') && !e.name.endsWith('.spec.ts')) out.push(p);
  }
  return out;
}

/** Code without block comments and whole-line comments (the guard's own documentation names the forbidden forms). */
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

/** Raw SQL writes of devices.config: UPDATE devices SET ... config ..., INSERT INTO devices (... config ...). */
function rawConfigWrites(text: string): string[] {
  const found: string[] = [];
  for (const m of text.matchAll(/UPDATE\s+(?:public\.)?"?devices"?\s+(?:AS\s+\w+\s+)?SET\b([\s\S]*?)(?:\bWHERE\b|\bRETURNING\b|`|'|$)/gi)) {
    if (/\bconfig\b/i.test(m[1])) found.push(m[0].trim());
  }
  for (const m of text.matchAll(/INSERT\s+INTO\s+(?:public\.)?"?devices"?\s*\(([^)]*)\)/gi)) {
    if (/\bconfig\b/i.test(m[1])) found.push(m[0].trim());
  }
  return found;
}

/** `.callListeners(false)` in a file that names the Device entity or the devices table. */
function listenerBypass(text: string): boolean {
  return /callListeners\(\s*false\s*\)/.test(text) && /\bDevice\b|\bdevices\b/.test(text);
}

describe('devices.config : pas de contournement de la garde dans src/ (Q-PAR-WF-05 (e))', () => {
  it('detects the forbidden forms (self-test)', () => {
    expect(rawConfigWrites("ds.query(`UPDATE devices SET config = $1 WHERE id = $2`)")).toHaveLength(1);
    expect(rawConfigWrites("ds.query('UPDATE devices SET last_value = 1, config = config || $1 WHERE id = $2')")).toHaveLength(1);
    expect(rawConfigWrites('INSERT INTO devices (id, farm_id, config) VALUES ($1, $2, $3)')).toHaveLength(1);
    expect(rawConfigWrites("UPDATE devices SET last_seen_at = now(), status = 'en_ligne' WHERE farm_id = $1")).toEqual([]);
    expect(rawConfigWrites('INSERT INTO devices (id, farm_id) VALUES ($1, $2)')).toEqual([]);
    expect(listenerBypass("qb.update(Device).set({ config }).callListeners(false).execute()")).toBe(true);
    expect(listenerBypass("qb.update(Farm).set({ name }).callListeners(false).execute()")).toBe(false);
    expect(listenerBypass(withoutComments('/** Device: never .callListeners(false) */\n  // devices .callListeners(false)\nconst x = 1;'))).toBe(false);
    expect(listenerBypass(withoutComments('// Device\nqb.update(Device).callListeners(false);'))).toBe(true);
  });

  it('src/ has no raw SQL writing devices.config and no callListeners(false) next to devices', () => {
    const files = sources(SRC);
    expect(files.length).toBeGreaterThan(50);
    const offenders: string[] = [];
    for (const f of files) {
      const text = withoutComments(readFileSync(f, 'utf8'));
      for (const w of rawConfigWrites(text)) offenders.push(`${relative(SRC, f)}: ${w}`);
      if (listenerBypass(text)) offenders.push(`${relative(SRC, f)}: callListeners(false)`);
    }
    expect(offenders).toEqual([]);
  });
});
