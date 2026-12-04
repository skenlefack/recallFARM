import { randomBytes } from 'node:crypto';
import { descriptorIntegrityPayload, Keyring, SecretBox } from './secret-box';
import { outPathAllowed, parseRewrapArgs, REWRAP_SQL, RewrapIo, runSecretsRewrap, SqlClient } from './secrets-rewrap.runner';

const AGG = '7d3c8a2e-4b1f-4c3a-9e2d-1a2b3c4d5e6f';
const kOld = randomBytes(32).toString('base64');
const kNew = randomBytes(32).toString('base64');
const ringText = (active: string, keys: Record<string, string>) =>
  JSON.stringify({ format: 'rf-keyring-v1', active, keys: Object.entries(keys).map(([kid, key]) => ({ kid, key })) });
const ROT_TEXT = ringText('new', { old: kOld, new: kNew });
const before = new SecretBox(Keyring.fromJson(ringText('old', { old: kOld })));
const during = new SecretBox(Keyring.fromJson(ROT_TEXT));
const SQL_NAME = new Map<string, string>(Object.entries(REWRAP_SQL).map(([k, v]) => [v, k]));

const descriptor = { base_url: 'https://api.example.test' };
const payload = descriptorIntegrityPayload({ aggregatorId: AGG, version: 1, descriptor, mode: 'integration', params: {}, secretGenerations: { i_space_key: 1 } });
const sig = before.sign(payload);
const sealed = before.seal({ aggregatorId: AGG, name: 'i_space_key', generation: 1 }, 'VALEUR-SECRETE-DE-TEST-0123');

const secretRow = { id: 's1', aggregator_id: AGG, name: 'i_space_key', generation: 1, kid: sealed.kid, envelope: sealed.envelope };
const versionRow = {
  id: 'v1',
  aggregator_id: AGG,
  version: 1,
  descriptor,
  mode: 'integration',
  params: {},
  secret_generations: { i_space_key: 1 },
  integrity: sig.integrity,
  integrity_kid: sig.integrity_kid,
};

interface Fake {
  db: SqlClient;
  io: RewrapIo;
  log: string[];
  params: Map<string, unknown[][]>;
  lines: string[];
  files: Map<string, string>;
}

function fake(
  opts: { secrets?: unknown[]; versions?: unknown[]; usage?: unknown[]; throwOn?: string; writeThrows?: boolean; readThrows?: boolean; production?: boolean } = {},
): Fake {
  const log: string[] = [];
  const params = new Map<string, unknown[][]>();
  const lines: string[] = [];
  const files = new Map<string, string>();
  const db: SqlClient = {
    query: async <R>(sql: string, p?: unknown[]) => {
      const name = SQL_NAME.get(sql) ?? sql;
      log.push(name);
      if (p) params.set(name, [...(params.get(name) ?? []), p]);
      if (opts.throwOn === name) throw Object.assign(new Error('panne pg valeur=VALEUR-SECRETE'), { code: '57014' });
      const rows = name === 'secrets' ? opts.secrets : name === 'versions' ? opts.versions : name === 'usage' ? opts.usage : [];
      return { rows: (rows ?? []) as R[] };
    },
  };
  const io: RewrapIo = {
    production: opts.production ?? false,
    readKeyring: () => {
      if (opts.readThrows) throw new TypeError('lecture');
      return ROT_TEXT;
    },
    writeKeyring: (path, text) => {
      log.push(`file:${path}`);
      if (opts.writeThrows) throw Object.assign(new Error('EEXIST'), { code: 'EEXIST' });
      files.set(path, text);
    },
    isKeyringPath: (path) => path === '/run/secrets/keyring.json',
    out: (l) => lines.push(l),
    err: (l) => lines.push(`ERR ${l}`),
  };
  return { db, io, log, params, lines, files };
}

describe('parseRewrapArgs', () => {
  it.each([
    [[], { cmd: 'dry-run' }],
    [['--apply'], { cmd: 'apply' }],
    [['--usage'], { cmd: 'usage' }],
    [['--retire', 'old', '--out', '/tmp/k.json'], { cmd: 'retire', kid: 'old', out: '/tmp/k.json' }],
    [['--apply', '--usage'], null],
    [['--retire', 'old'], null],
    [['--retire', '', '--out', 'x'], null],
    [['--retire', 'old', '--to', 'x'], null],
    [['--bogus'], null],
  ])('%j -> %j', (argv, expected) => {
    expect(parseRewrapArgs(argv as string[])).toEqual(expected);
  });
});

describe('runSecretsRewrap : transaction, codes de sortie, audit (ADR-017 D1)', () => {
  it('requetes : les brouillons (integrity_kid NULL) sont exclus des versions et de l usage', () => {
    expect(REWRAP_SQL.versions).toContain('WHERE integrity_kid IS NOT NULL');
    expect(REWRAP_SQL.usage).toContain('FROM payment_aggregator_versions WHERE integrity_kid IS NOT NULL');
  });

  it('simulation : verrou, lecture, ROLLBACK ; rien ecrit, aucun audit ; code 0', async () => {
    const f = fake({ secrets: [secretRow], versions: [versionRow] });
    expect(await runSecretsRewrap({ cmd: 'dry-run' }, during, f.db, f.io)).toBe(0);
    expect(f.log).toEqual(['BEGIN', 'lock', 'secrets', 'versions', 'ROLLBACK']);
    expect(f.lines).toContain('secrets : 1 a re-envelopper, 0 deja sous la cle active, 0 en echec');
    expect(f.lines).toContain('simulation : rien ecrit (relancer avec --apply)');
  });

  it('--apply : mises a jour, generation, audit sans valeur, COMMIT ; code 0', async () => {
    const f = fake({ secrets: [secretRow], versions: [versionRow] });
    expect(await runSecretsRewrap({ cmd: 'apply' }, during, f.db, f.io)).toBe(0);
    expect(f.log).toEqual(['BEGIN', 'lock', 'secrets', 'versions', 'updateSecret', 'updateVersion', 'bumpGeneration', 'audit', 'COMMIT']);
    const [action, diff] = f.params.get('audit')![0];
    expect(action).toBe('rewrap');
    expect(diff).toEqual({ active_kid: 'new', secrets_rewrapped: 1, versions_resigned: 1, failed: 0 });
    const [, kid, envelope] = f.params.get('updateSecret')![0] as string[];
    expect(kid).toBe('new');
    expect(during.open({ aggregatorId: AGG, name: 'i_space_key', generation: 1 }, { kid, envelope })).toBe('VALEUR-SECRETE-DE-TEST-0123');
    expect(JSON.stringify([...f.params.get('audit')!, f.lines])).not.toContain('VALEUR-SECRETE');
  });

  it('--apply sans rien a faire : pas d increment de generation, audit quand meme', async () => {
    const f = fake({ secrets: [], versions: [] });
    expect(await runSecretsRewrap({ cmd: 'apply' }, during, f.db, f.io)).toBe(0);
    expect(f.log).toEqual(['BEGIN', 'lock', 'secrets', 'versions', 'audit', 'COMMIT']);
  });

  it('ligne alteree, ligne mal formee : signalees, jamais reecrites, COMMIT du reste ; code 2', async () => {
    const altered = { ...versionRow, id: 'v2', mode: 'production' };
    const malformed = { ...versionRow, id: 'v3', aggregator_id: 'pas-un-uuid' };
    const noGen = { ...versionRow, id: 'v4', secret_generations: null };
    const f = fake({ secrets: [secretRow], versions: [versionRow, altered, malformed, noGen] });
    expect(await runSecretsRewrap({ cmd: 'apply' }, during, f.db, f.io)).toBe(2);
    expect(f.params.get('updateVersion')!.map((p) => p[0])).toEqual(['v1']);
    expect(f.lines).toEqual(expect.arrayContaining(['  version v2 : INTEGRITY_FAILED', '  version v3 (REF_INVALID)', '  version v4 : INTEGRITY_FAILED']));
    expect(f.params.get('audit')![0][1]).toEqual(expect.objectContaining({ failed: 3 }));
    expect(f.log.at(-1)).toBe('COMMIT');
  });

  it('secret indechiffrable signale ; simulation en echec -> code 2 et ROLLBACK', async () => {
    const f = fake({ secrets: [{ ...secretRow, generation: 2 }], versions: [] });
    expect(await runSecretsRewrap({ cmd: 'dry-run' }, during, f.db, f.io)).toBe(2);
    expect(f.lines).toContain('  secret s1 : DECRYPT_FAILED');
    expect(f.log.at(-1)).toBe('ROLLBACK');
  });

  it('erreur pendant la transaction : ROLLBACK puis relance', async () => {
    const f = fake({ secrets: [secretRow], versions: [versionRow], throwOn: 'updateVersion' });
    await expect(runSecretsRewrap({ cmd: 'apply' }, during, f.db, f.io)).rejects.toThrow('panne pg');
    expect(f.log).toEqual(['BEGIN', 'lock', 'secrets', 'versions', 'updateSecret', 'updateVersion', 'ROLLBACK']);
  });

  it('erreur inattendue en lisant une version : relancee (pas de catch silencieux)', async () => {
    const bad = { ...versionRow, get secret_generations(): never { throw new RangeError('x'); } };
    const f = fake({ secrets: [], versions: [bad] });
    await expect(runSecretsRewrap({ cmd: 'apply' }, during, f.db, f.io)).rejects.toThrow(RangeError);
    expect(f.log.at(-1)).toBe('ROLLBACK');
  });

  it('--usage : lecture seule, sans transaction', async () => {
    const f = fake({ usage: [{ kid: 'old', secrets: 1, versions: 1 }] });
    expect(await runSecretsRewrap({ cmd: 'usage' }, during, f.db, f.io)).toBe(0);
    expect(f.log).toEqual(['usage']);
    expect(f.lines).toEqual(['new (active) charge=true secrets=0 versions=0 retirable=false', 'old charge=true secrets=1 versions=1 retirable=false']);
  });

  describe('--retire', () => {
    it('cle encore utilisee : usage recompte sous verrou, ROLLBACK, ni audit ni fichier ; code 3', async () => {
      const f = fake({ usage: [{ kid: 'old', secrets: 0, versions: 1 }] });
      expect(await runSecretsRewrap({ cmd: 'retire', kid: 'old', out: '/tmp/new.json' }, during, f.db, f.io)).toBe(3);
      expect(f.log).toEqual(['BEGIN', 'lock', 'usage', 'ROLLBACK']);
      expect(f.files.size).toBe(0);
      expect(f.lines.at(-1)).toContain('retrait refuse : cle old encore utilisee : 0 secret(s), 1 version(s)');
    });

    it('cle active : code 3 ; cle inconnue : code 70', async () => {
      const f1 = fake();
      expect(await runSecretsRewrap({ cmd: 'retire', kid: 'new', out: '/tmp/a.json' }, during, f1.db, f1.io)).toBe(3);
      const f2 = fake();
      expect(await runSecretsRewrap({ cmd: 'retire', kid: 'absente', out: '/tmp/b.json' }, during, f2.db, f2.io)).toBe(70);
      expect(f2.log.at(-1)).toBe('ROLLBACK');
    });

    it('cle libre : audit AVANT le fichier, puis COMMIT ; nouveau trousseau sans la cle ; code 0', async () => {
      const f = fake({ usage: [{ kid: 'new', secrets: 1, versions: 1 }] });
      expect(await runSecretsRewrap({ cmd: 'retire', kid: 'old', out: '/tmp/new.json' }, during, f.db, f.io)).toBe(0);
      expect(f.log).toEqual(['BEGIN', 'lock', 'usage', 'audit', 'file:/tmp/new.json', 'COMMIT']);
      expect(f.params.get('audit')![0]).toEqual(['retire', { kid: 'old', active_kid: 'new' }]);
      expect(Keyring.fromJson(f.files.get('/tmp/new.json')!).kids()).toEqual(['new']);
      expect(f.files.get('/tmp/new.json')).not.toContain(kOld);
    });

    it('ecriture du fichier impossible : ROLLBACK (audit annule) et relance', async () => {
      const f = fake({ usage: [], writeThrows: true });
      await expect(runSecretsRewrap({ cmd: 'retire', kid: 'old', out: '/tmp/x.json' }, during, f.db, f.io)).rejects.toThrow('EEXIST');
      expect(f.log).toEqual(['BEGIN', 'lock', 'usage', 'audit', 'file:/tmp/x.json', 'ROLLBACK']);
    });

    it('erreur de lecture du trousseau non SecretBoxError : ROLLBACK et relance', async () => {
      const f = fake({ readThrows: true });
      await expect(runSecretsRewrap({ cmd: 'retire', kid: 'old', out: '/tmp/y.json' }, during, f.db, f.io)).rejects.toThrow(TypeError);
      expect(f.log.at(-1)).toBe('ROLLBACK');
    });

    it('production : --out hors de /out refuse (code 64, aucune requete) ; sous /out admis', async () => {
      const f = fake({ production: true, usage: [] });
      for (const out of ['/tmp/k.json', '/out', '/out/', '/out/../etc/k.json', 'k.json', '/outx/k.json']) {
        expect(await runSecretsRewrap({ cmd: 'retire', kid: 'old', out }, during, f.db, f.io)).toBe(64);
      }
      expect(f.log).toEqual([]);
      expect(f.lines.at(-1)).toBe('ERR secrets-rewrap : --out doit designer un fichier sous /out en production');
      expect(await runSecretsRewrap({ cmd: 'retire', kid: 'old', out: '/out/keyring-2027.json' }, during, f.db, f.io)).toBe(0);
      expect(f.files.has('/out/keyring-2027.json')).toBe(true);
    });

    it('outPathAllowed : hors production tout chemin, en production sous /out seulement', () => {
      expect(outPathAllowed('/tmp/x', false)).toBe(true);
      expect(outPathAllowed('/out/a/b.json', true)).toBe(true);
      expect(outPathAllowed('/out/./x.json', true)).toBe(true);
      expect(outPathAllowed('/out/../x.json', true)).toBe(false);
    });

    it('--out designe le trousseau monte : code 64, aucune requete', async () => {
      const f = fake();
      expect(await runSecretsRewrap({ cmd: 'retire', kid: 'old', out: '/run/secrets/keyring.json' }, during, f.db, f.io)).toBe(64);
      expect(f.log).toEqual([]);
    });
  });
});
