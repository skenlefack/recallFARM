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

/** Table name `devices` (optionally ONLY, schema-qualified, quoted), not a longer name such as devices_archive. */
const TABLE = String.raw`(?:ONLY\s+)?(?:"?public"?\.)?"?devices"?(?![\w"])`;
/** SET list up to the end of the statement (WHERE, FROM, RETURNING, `;`, end of a template literal); apostrophes are SQL literals. */
const SET_LIST = String.raw`SET\b([^\x60;]*?)(?:\bWHERE\b|\bFROM\b|\bRETURNING\b|\x60|;|$)`;

/**
 * Raw SQL writes of devices.config: `UPDATE [ONLY] devices [[AS] alias] SET ... config ...`, `INSERT INTO devices (... config ...)`,
 * `INSERT INTO devices` without a column list (VALUES or SELECT: every column, config included), and
 * `INSERT INTO devices ... ON CONFLICT ... DO UPDATE SET ... config ...`.
 */
function rawConfigWrites(text: string): string[] {
  const found: string[] = [];
  const update = new RegExp(String.raw`UPDATE\s+${TABLE}(?:\s+(?:AS\s+)?(?!SET\b)\w+)?\s+${SET_LIST}`, 'gi');
  for (const m of text.matchAll(update)) {
    if (/\bconfig\b/i.test(m[1])) found.push(m[0].trim());
  }
  for (const m of text.matchAll(new RegExp(String.raw`INSERT\s+INTO\s+${TABLE}\s*(\(([^)]*)\))?`, 'gi'))) {
    if (m[1] === undefined || /\bconfig\b/i.test(m[2])) found.push(m[0].trim());
  }
  const upsert = new RegExp(String.raw`INSERT\s+INTO\s+${TABLE}[^\x60;]*?ON\s+CONFLICT[^\x60;]*?DO\s+UPDATE\s+${SET_LIST}`, 'gi');
  for (const m of text.matchAll(upsert)) {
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
    // Forms found by the counter-review (n1).
    expect(rawConfigWrites("UPDATE devices SET status = 'x', config = $2 WHERE id = $1")).toHaveLength(1);
    expect(rawConfigWrites('UPDATE devices d SET config = $2 WHERE d.id = $1')).toHaveLength(1);
    expect(rawConfigWrites('UPDATE devices AS d SET config = $2 WHERE d.id = $1')).toHaveLength(1);
    expect(rawConfigWrites('UPDATE ONLY devices SET config = $2 WHERE id = $1')).toHaveLength(1);
    expect(rawConfigWrites('UPDATE ONLY public."devices" d SET config = $2')).toHaveLength(1);
    expect(rawConfigWrites('INSERT INTO devices (id) VALUES ($1) ON CONFLICT (id) DO UPDATE SET config = EXCLUDED.config')).toHaveLength(1);
    expect(rawConfigWrites('INSERT INTO devices SELECT * FROM old_devices')).toHaveLength(1);
    expect(rawConfigWrites('INSERT INTO devices VALUES ($1, $2)')).toHaveLength(1);
    expect(rawConfigWrites("UPDATE devices d SET status = 'x' FROM farms f WHERE f.config_id = 1")).toEqual([]);
    expect(rawConfigWrites('INSERT INTO devices (id) VALUES ($1) ON CONFLICT (id) DO UPDATE SET name = EXCLUDED.name')).toEqual([]);
    expect(rawConfigWrites('INSERT INTO devices (id) VALUES ($1) ON CONFLICT DO NOTHING; UPDATE farms SET config = 1')).toEqual([]);
    expect(rawConfigWrites('INSERT INTO devices_archive (id, config) VALUES ($1, $2)')).toEqual([]);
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
