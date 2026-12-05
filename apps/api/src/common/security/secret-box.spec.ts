import { randomBytes } from 'node:crypto';
import { inspect } from 'node:util';
import {
  canonicalIntegrityJson,
  descriptorIntegrityPayload,
  INTEGRITY_PURPOSES,
  Keyring,
  KeyringIo,
  keyringView,
  keyringWithout,
  KEYRING_FILE_ENV,
  loadKeyringFromEnv,
  rewrapBatch,
  SecretBox,
  SecretBoxError,
  SecretRef,
  SealedSecret,
} from './secret-box';

const AGG = '7d3c8a2e-4b1f-4c3a-9e2d-1a2b3c4d5e6f';
const AGG2 = '0f1e2d3c-4b5a-4968-8776-a5b4c3d2e1f0';
const k = () => randomBytes(32).toString('base64');
const ref = (over: Partial<SecretRef> = {}): SecretRef => ({ aggregatorId: AGG, name: 'i_space_key', generation: 1, ...over });

function ring(active: string, kids: Record<string, string>): Keyring {
  return Keyring.fromJson(JSON.stringify({ format: 'rf-keyring-v1', active, keys: Object.entries(kids).map(([kid, key]) => ({ kid, key })) }));
}

function code(fn: () => unknown): string {
  try {
    fn();
  } catch (e) {
    if (e instanceof SecretBoxError) return e.code;
    throw e;
  }
  throw new Error('aucune erreur levee');
}

const SECRET = 'Aa1Bb2Cc3Dd4Ee5Ff6Gg7Hh8Ii9Jj0Kk';

describe('Keyring : format rf-keyring-v1 (ADR-017 D2)', () => {
  const k1 = k();
  const k2 = k();

  it('lit un trousseau valide, expose les kid mais jamais les cles', () => {
    const r = ring('kek-2026-12', { 'kek-2026-12': k1, 'kek-2025-12': k2 });
    expect(r.activeKid).toBe('kek-2026-12');
    expect(r.kids()).toEqual(['kek-2025-12', 'kek-2026-12']);
    expect(r.has('kek-2025-12')).toBe(true);
    expect(r.has('autre')).toBe(false);
    const shown = `${JSON.stringify(r)} ${inspect(r, { depth: 10, showHidden: true })} ${String(r)}`;
    expect(shown).not.toContain(k1);
    expect(shown).not.toContain(Buffer.from(k1, 'base64').toString('hex'));
    expect(shown).toContain('kek-2026-12');
    // Aucune methode ni propriete ne rend le materiel des cles.
    expect((r as unknown as Record<string, unknown>).material).toBeUndefined();
    const props = [...Object.getOwnPropertyNames(r), ...Object.getOwnPropertyNames(Object.getPrototypeOf(r))];
    expect(props.sort()).toEqual(['activeKid', 'constructor', 'has', 'kids', 'toJSON', 'toString']);
  });

  it.each([
    ['JSON invalide', '{'],
    ['pas un objet', '[]'],
    ['format inconnu', JSON.stringify({ format: 'v0', active: 'a', keys: [{ kid: 'a', key: k() }] })],
    ['aucune cle', JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: [] })],
    ['keys non tableau', JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: {} })],
    ['entree non objet', JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: ['x'] })],
    ['kid invalide (point)', JSON.stringify({ format: 'rf-keyring-v1', active: 'a.b', keys: [{ kid: 'a.b', key: k() }] })],
    ['kid non chaine', JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: [{ kid: 1, key: k() }] })],
    ['cle de 16 octets', JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: [{ kid: 'a', key: randomBytes(16).toString('base64') }] })],
    ['cle non base64', JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: [{ kid: 'a', key: '!'.repeat(43) + '=' }] })],
    ['cle non chaine', JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: [{ kid: 'a', key: 42 }] })],
    ['cle nulle', JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: [{ kid: 'a', key: Buffer.alloc(32).toString('base64') }] })],
    ['kid en double', JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: [{ kid: 'a', key: k() }, { kid: 'a', key: k() }] })],
    ['meme cle sous deux kid', (() => { const x = k(); return JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: [{ kid: 'a', key: x }, { kid: 'b', key: x }] }); })()],
    ['active absente du trousseau', JSON.stringify({ format: 'rf-keyring-v1', active: 'z', keys: [{ kid: 'a', key: k() }] })],
    ['active non chaine', JSON.stringify({ format: 'rf-keyring-v1', active: null, keys: [{ kid: 'a', key: k() }] })],
  ])('refuse un trousseau invalide : %s (sans citer la cle)', (_label, text) => {
    let err: unknown;
    try {
      Keyring.fromJson(text);
    } catch (e) {
      err = e;
    }
    expect(err).toBeInstanceOf(SecretBoxError);
    expect((err as SecretBoxError).code).toBe('KEYRING_INVALID');
    expect((err as SecretBoxError).rule).toBe('PAY-AGG-KEYRING');
    const m = /"key":"([^"]+)"/.exec(text);
    if (m) expect((err as Error).message).not.toContain(m[1]);
  });

  describe('fichier monte (PAYMENT_SECRETS_KEYRING_FILE)', () => {
    const text = JSON.stringify({ format: 'rf-keyring-v1', active: 'a', keys: [{ kid: 'a', key: k1 }] });
    const closed: number[] = [];
    const io = (
      over: Partial<{ mode: number; isFile: boolean; size: number; text: string; statThrows: boolean; fstatThrows: boolean; readThrows: boolean }>,
    ): KeyringIo => ({
      platform: 'linux' as NodeJS.Platform,
      open: () => {
        if (over.statThrows) throw Object.assign(new Error('ENOENT: /run/secrets/keyring'), { code: 'ENOENT' });
        return 42;
      },
      fstat: (fd: number) => {
        expect(fd).toBe(42);
        if (over.fstatThrows) throw Object.assign(new Error('EIO'), { code: 'EIO' });
        return { mode: 0o100000 | (over.mode ?? 0o400), isFile: () => over.isFile ?? true, size: over.size ?? 100 };
      },
      read: (fd: number) => {
        expect(fd).toBe(42);
        if (over.readThrows) throw Object.assign(new Error('EACCES'), { code: 'EACCES' });
        return over.text ?? text;
      },
      close: (fd: number) => {
        closed.push(fd);
      },
    });

    it('controle et lecture sur le MEME descripteur, toujours ferme (pas d ecart stat/lecture)', () => {
      closed.length = 0;
      expect(Keyring.fromFile('/k', io({})).activeKid).toBe('a');
      expect(code(() => Keyring.fromFile('/k', io({ mode: 0o644 })))).toBe('KEYRING_INVALID');
      expect(code(() => Keyring.fromFile('/k', io({ fstatThrows: true })))).toBe('KEYRING_MISSING');
      expect(closed).toEqual([42, 42, 42]);
    });

    it('fichier qui grossit entre fstat et la lecture -> KEYRING_INVALID', () => {
      expect(code(() => Keyring.fromFile('/k', io({ size: 100, text: 'x'.repeat(70_000) })))).toBe('KEYRING_INVALID');
    });

    it('erreur d E/S sans code -> KEYRING_MISSING generique', () => {
      const noCode = { ...io({}), open: () => { throw new Error('boom /secret/path'); } };
      let err: SecretBoxError | undefined;
      try {
        Keyring.fromFile('/k', noCode);
      } catch (e) {
        err = e as SecretBoxError;
      }
      expect(err?.code).toBe('KEYRING_MISSING');
      expect(err?.message).toBe('trousseau introuvable (erreur)');
    });

    it('lit process.env par defaut', () => {
      const saved = process.env[KEYRING_FILE_ENV];
      delete process.env[KEYRING_FILE_ENV];
      try {
        expect(code(() => loadKeyringFromEnv())).toBe('KEYRING_MISSING');
      } finally {
        if (saved !== undefined) process.env[KEYRING_FILE_ENV] = saved;
      }
    });

    it('variable absente ou vide -> KEYRING_MISSING (agregateur indisponible)', () => {
      expect(code(() => loadKeyringFromEnv({}))).toBe('KEYRING_MISSING');
      expect(code(() => loadKeyringFromEnv({ [KEYRING_FILE_ENV]: '  ' }))).toBe('KEYRING_MISSING');
    });

    it('fichier absent ou illisible -> KEYRING_MISSING, sans le chemin dans le message', () => {
      for (const over of [{ statThrows: true }, { readThrows: true }]) {
        let err: SecretBoxError | undefined;
        try {
          Keyring.fromFile('/run/secrets/keyring', io(over));
        } catch (e) {
          err = e as SecretBoxError;
        }
        expect(err?.code).toBe('KEYRING_MISSING');
        expect(err?.message).not.toContain('/run/secrets');
      }
    });

    it.each([0o400, 0o440, 0o600, 0o640])('accepte le mode %o', (mode) => {
      expect(Keyring.fromFile('/k', io({ mode })).activeKid).toBe('a');
    });

    it.each([0o444, 0o404, 0o644, 0o660, 0o600 | 0o010, 0o602])('refuse le mode %o (groupe en ecriture, autres)', (mode) => {
      expect(code(() => Keyring.fromFile('/k', io({ mode })))).toBe('KEYRING_INVALID');
    });

    it('ne controle pas le mode sous Windows (pas de bits POSIX)', () => {
      expect(Keyring.fromFile('/k', { ...io({ mode: 0o666 }), platform: 'win32' }).activeKid).toBe('a');
    });

    it('refuse un repertoire et un fichier trop gros', () => {
      expect(code(() => Keyring.fromFile('/k', io({ isFile: false })))).toBe('KEYRING_INVALID');
      expect(code(() => Keyring.fromFile('/k', io({ size: 70_000 })))).toBe('KEYRING_INVALID');
    });

    it('lit le fichier designe par la variable', () => {
      expect(loadKeyringFromEnv({ [KEYRING_FILE_ENV]: '/k' }, io({})).activeKid).toBe('a');
    });

    it('lit un vrai fichier du disque (io par defaut)', () => {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const fs = require('node:fs') as typeof import('node:fs');
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const os = require('node:os') as typeof import('node:os');
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const path = require('node:path') as typeof import('node:path');
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rf-keyring-'));
      const file = path.join(dir, 'keyring.json');
      fs.writeFileSync(file, text, { mode: 0o400 });
      try {
        expect(Keyring.fromFile(file).activeKid).toBe('a');
        expect(code(() => Keyring.fromFile(path.join(dir, 'absent.json')))).toBe('KEYRING_MISSING');
      } finally {
        fs.chmodSync(file, 0o600);
        fs.rmSync(dir, { recursive: true, force: true });
      }
    });
  });
});

describe('SecretBox : enveloppe AES-256-GCM (ADR-017 D2)', () => {
  const kA = k();
  const kB = k();
  const boxA = new SecretBox(ring('kA', { kA }));

  it('chiffre puis dechiffre ; une DEK et un IV neufs a chaque valeur', () => {
    const s1 = boxA.seal(ref(), SECRET);
    const s2 = boxA.seal(ref(), SECRET);
    expect(s1.kid).toBe('kA');
    expect(s1.envelope.startsWith('rfsb1.kA.')).toBe(true);
    expect(s1.envelope).not.toBe(s2.envelope);
    expect(s1.envelope.split('.')[3]).not.toBe(s2.envelope.split('.')[3]);
    expect(boxA.open(ref(), s1)).toBe(SECRET);
    expect(boxA.open(ref(), s2)).toBe(SECRET);
    expect(s1.envelope).not.toContain(SECRET);
    expect(s1.envelope.toLowerCase()).not.toContain(Buffer.from(SECRET).toString('hex'));
  });

  it('accepte UTF-8 et 4096 octets, refuse vide, trop long, non chaine', () => {
    const utf = 'clé-é€-𝄞-0123456789';
    expect(boxA.open(ref(), boxA.seal(ref(), utf))).toBe(utf);
    expect(boxA.open(ref(), boxA.seal(ref(), 'x'.repeat(4096)))).toBe('x'.repeat(4096));
    expect(code(() => boxA.seal(ref(), ''))).toBe('VALUE_INVALID');
    expect(code(() => boxA.seal(ref(), 'x'.repeat(4097)))).toBe('VALUE_INVALID');
    expect(code(() => boxA.seal(ref(), 42 as unknown as string))).toBe('VALUE_INVALID');
    expect(code(() => boxA.sealBytes(ref(), Buffer.alloc(0)))).toBe('VALUE_INVALID');
    expect(code(() => boxA.sealBytes(ref(), Buffer.alloc(4097, 1)))).toBe('VALUE_INVALID');
    expect(boxA.open(ref(), boxA.sealBytes(ref(), Buffer.alloc(4096, 0x61)))).toBe('a'.repeat(4096));
  });

  it.each([
    ['aggregatorId non uuid', { aggregatorId: 'nokash' }],
    ['nom avec barre', { name: 'a|b' }],
    ['nom majuscule', { name: 'I_SPACE' }],
    ['nom trop long', { name: 'a'.repeat(41) }],
    ['generation 0', { generation: 0 }],
    ['generation decimale', { generation: 1.5 }],
    ['generation trop grande', { generation: 2 ** 31 }],
  ])('refuse une reference de ligne invalide : %s', (_l, over) => {
    expect(code(() => boxA.seal(ref(over as Partial<SecretRef>), SECRET))).toBe('REF_INVALID');
    expect(code(() => boxA.open(ref(over as Partial<SecretRef>), boxA.seal(ref(), SECRET)))).toBe('REF_INVALID');
  });

  describe('alteration detectee (DECRYPT_FAILED), sans fuite dans le message', () => {
    const sealed = boxA.seal(ref(), SECRET);
    const parts = sealed.envelope.split('.');
    const flip = (b64: string) => {
      const b = Buffer.from(b64, 'base64url');
      b[b.length - 1] ^= 0x01;
      return b.toString('base64url');
    };
    const withPart = (i: number, v: string): SealedSecret => ({ kid: sealed.kid, envelope: parts.map((p, j) => (j === i ? v : p)).join('.') });

    it.each([
      ['IV de la DEK', 2],
      ['DEK enveloppee', 3],
      ['IV de la valeur', 4],
      ['chiffre de la valeur', 5],
    ])('%s modifie', (_l, i) => {
      let err: SecretBoxError | undefined;
      try {
        boxA.open(ref(), withPart(i, flip(parts[i])));
      } catch (e) {
        err = e as SecretBoxError;
      }
      expect(err?.code).toBe('DECRYPT_FAILED');
      expect(err?.rule).toBe('PAY-AGG-SECRET-MISSING');
      expect(err?.message).not.toContain(SECRET);
    });

    it('AAD : autre agregateur, autre nom, autre generation (echange de lignes)', () => {
      expect(code(() => boxA.open(ref({ aggregatorId: AGG2 }), sealed))).toBe('DECRYPT_FAILED');
      expect(code(() => boxA.open(ref({ name: 'app_space_key' }), sealed))).toBe('DECRYPT_FAILED');
      expect(code(() => boxA.open(ref({ generation: 2 }), sealed))).toBe('DECRYPT_FAILED');
    });

    it('echange de la seule DEK entre deux lignes', () => {
      const other = boxA.seal(ref({ name: 'app_space_key' }), 'autre-valeur-secrete-1234');
      const o = other.envelope.split('.');
      const mixed: SealedSecret = { kid: 'kA', envelope: [parts[0], parts[1], o[2], o[3], parts[4], parts[5]].join('.') };
      expect(code(() => boxA.open(ref(), mixed))).toBe('DECRYPT_FAILED');
      expect(code(() => boxA.open(ref({ name: 'app_space_key' }), mixed))).toBe('DECRYPT_FAILED');
    });

    it('kid falsifie : colonne differente de l enveloppe -> ENVELOPE_INVALID', () => {
      expect(code(() => boxA.open(ref(), { kid: 'kB', envelope: sealed.envelope }))).toBe('ENVELOPE_INVALID');
    });

    it('kid falsifie dans l enveloppe ET la colonne vers une autre cle chargee -> DECRYPT_FAILED', () => {
      const boxAB = new SecretBox(ring('kA', { kA, kB }));
      const forged: SealedSecret = { kid: 'kB', envelope: ['rfsb1', 'kB', ...parts.slice(2)].join('.') };
      expect(code(() => boxAB.open(ref(), forged))).toBe('DECRYPT_FAILED');
    });

    it('kid inconnu du trousseau -> KID_UNKNOWN (cle retiree ou absente)', () => {
      const boxB = new SecretBox(ring('kB', { kB }));
      let err: SecretBoxError | undefined;
      try {
        boxB.open(ref(), sealed);
      } catch (e) {
        err = e as SecretBoxError;
      }
      expect(err?.code).toBe('KID_UNKNOWN');
      expect(err?.rule).toBe('PAY-AGG-KEYRING');
    });

    it.each([
      ['vide', ''],
      ['mauvais prefixe', sealed.envelope.replace('rfsb1', 'rfsb2')],
      ['partie manquante', parts.slice(0, 5).join('.')],
      ['partie en trop', `${sealed.envelope}.AA`],
      ['base64url invalide', withPart(5, '***').envelope],
      ['IV de DEK trop court', withPart(2, 'AAAA').envelope],
      ['DEK enveloppee trop courte', withPart(3, 'AAAA').envelope],
      ['IV de valeur trop court', withPart(4, 'AAAA').envelope],
      ['chiffre sans tag', withPart(5, 'AAAA').envelope],
      ['kid invalide', ['rfsb1', 'k!', ...parts.slice(2)].join('.')],
    ])('enveloppe mal formee : %s -> ENVELOPE_INVALID', (_l, envelope) => {
      expect(code(() => boxA.open(ref(), { kid: envelope.split('.')[1] ?? 'kA', envelope }))).toBe('ENVELOPE_INVALID');
    });

    it('enveloppe non chaine -> ENVELOPE_INVALID', () => {
      expect(code(() => boxA.open(ref(), { kid: 'kA', envelope: null as unknown as string }))).toBe('ENVELOPE_INVALID');
    });

    it('valeur dechiffree non UTF-8 valide -> DECRYPT_FAILED', () => {
      // Enveloppe authentique contenant des octets non UTF-8.
      const bad = boxA.sealBytes(ref(), Buffer.from([0xff, 0xfe, 0xfd]));
      expect(code(() => boxA.open(ref(), bad))).toBe('DECRYPT_FAILED');
    });
  });
});

describe('Integrite des versions : HMAC-SHA256(HKDF(KEK integrity_kid)) (ADR-017 D1)', () => {
  const kA = k();
  const kB = k();
  const boxA = new SecretBox(ring('kA', { kA }));
  const boxAB = new SecretBox(ring('kB', { kA, kB }));
  const payload = descriptorIntegrityPayload({
    aggregatorId: AGG,
    version: 3,
    descriptor: { base_url: 'https://api.nokash.app', payment: { initiate: { method: 'POST', path: '/lapas-on-trans/trans/api-payin-request/407' } } },
    mode: 'integration',
    params: { country: 'CM' },
    secretGenerations: { i_space_key: 2, app_space_key: 1 },
  });

  it('signe avec la cle active et verifie', () => {
    const s = boxA.sign(payload);
    expect(s.integrity_kid).toBe('kA');
    expect(s.integrity).toMatch(/^[0-9a-f]{64}$/);
    expect(boxA.verify(payload, s.integrity, s.integrity_kid)).toBe(true);
    expect(boxA.verify(payload, s.integrity.toUpperCase(), s.integrity_kid)).toBe(false);
  });

  it('independant de l ordre des cles (JSON canonique)', () => {
    const s = boxA.sign({ b: 1, a: [1, { d: 2, c: 'x' }] });
    expect(boxA.verify({ a: [1, { c: 'x', d: 2 }], b: 1 }, s.integrity, 'kA')).toBe(true);
    expect(canonicalIntegrityJson({ b: 1, a: [true, null, 'é'], z: undefined })).toBe('{"a":[true,null,"é"],"b":1}');
  });

  it.each([
    ['descripteur modifie', { ...payload, descriptor: { base_url: 'https://evil.example' } }],
    ['mode modifie', { ...payload, mode: 'production' }],
    ['parametre modifie', { ...payload, params: { country: 'SN' } }],
    ['generation de secret modifiee', { ...payload, secrets: { i_space_key: 1, app_space_key: 1 } }],
    ['autre agregateur (echange de lignes)', { ...payload, aggregator_id: AGG2 }],
    ['autre version (echange de versions)', { ...payload, version: 2 }],
  ])('alteration : %s -> false', (_l, altered) => {
    const s = boxA.sign(payload);
    expect(boxA.verify(altered, s.integrity, s.integrity_kid)).toBe(false);
  });

  it('usage hors liste fermee refuse (pas de derivation de la cle d enveloppe) ; HMAC mal forme -> false', () => {
    const s = boxA.sign(payload);
    expect(INTEGRITY_PURPOSES).toEqual(['payment-descriptor-v1']);
    expect(code(() => boxA.verify(payload, s.integrity, 'kA', 'autre-usage-v1'))).toBe('PAYLOAD_INVALID');
    expect(code(() => boxA.sign(payload, 'rf-secret-box/dek-wrap/v1'))).toBe('PAYLOAD_INVALID');
    expect(code(() => boxA.sign(payload, 'constructor'))).toBe('PAYLOAD_INVALID');
    expect(boxA.verify(payload, 'zz', 'kA')).toBe(false);
    expect(boxA.verify(payload, 42 as unknown as string, 'kA')).toBe(false);
  });

  it('integrity_kid falsifie vers une autre cle chargee -> false ; inconnu -> KID_UNKNOWN', () => {
    const s = boxAB.sign(payload);
    expect(s.integrity_kid).toBe('kB');
    expect(boxAB.verify(payload, s.integrity, 'kA')).toBe(false);
    expect(code(() => boxA.verify(payload, s.integrity, 'kB'))).toBe('KID_UNKNOWN');
  });

  it.each([
    ['nombre non fini', { a: Infinity }],
    ['NaN', { a: NaN }],
    ['undefined dans un tableau', { a: [undefined] }],
    ['bigint', { a: BigInt(1) }],
    ['fonction', { a: () => 1 }],
    ['symbole', { a: Symbol('x') }],
    ['Date', { a: new Date(0) }],
    ['Buffer', { a: Buffer.from('x') }],
    ['racine undefined', undefined],
    ['objet sans prototype simple', { a: new (class X { y = 1 })() }],
  ])('JSON canonique strict : refuse %s', (_l, v) => {
    expect(code(() => boxA.sign(v))).toBe('PAYLOAD_INVALID');
  });

  it('accepte un objet sans prototype', () => {
    const o = Object.create(null) as Record<string, unknown>;
    o.a = 1;
    expect(canonicalIntegrityJson(o)).toBe('{"a":1}');
  });

  it('booleens et kid mal forme non cite', () => {
    expect(canonicalIntegrityJson([true, false])).toBe('[true,false]');
    let err: SecretBoxError | undefined;
    try {
      boxA.verify(payload, 'a'.repeat(64), 'k!/../');
    } catch (e) {
      err = e as SecretBoxError;
    }
    expect(err?.code).toBe('KID_UNKNOWN');
    expect(err?.message).not.toContain('k!/../');
  });

  it('purpose invalide refuse', () => {
    expect(code(() => boxA.sign(payload, ''))).toBe('PAYLOAD_INVALID');
  });

  it('descriptorIntegrityPayload : forme stable et validation', () => {
    expect(Object.keys(payload).sort()).toEqual(['aggregator_id', 'descriptor', 'format', 'mode', 'params', 'secrets', 'version']);
    expect(code(() => descriptorIntegrityPayload({ aggregatorId: 'x', version: 1, descriptor: {}, mode: 'm', params: {}, secretGenerations: {} }))).toBe('REF_INVALID');
    expect(code(() => descriptorIntegrityPayload({ aggregatorId: AGG, version: 0, descriptor: {}, mode: 'm', params: {}, secretGenerations: {} }))).toBe('REF_INVALID');
    expect(
      code(() => descriptorIntegrityPayload({ aggregatorId: AGG, version: 1, descriptor: {}, mode: 'm', params: {}, secretGenerations: { 'A-B': 1 } })),
    ).toBe('REF_INVALID');
    expect(
      code(() => descriptorIntegrityPayload({ aggregatorId: AGG, version: 1, descriptor: {}, mode: 'm', params: {}, secretGenerations: { a: 0 } })),
    ).toBe('REF_INVALID');
  });
});

describe('Rotation puis retrait de cle (ADR-017 D1, secrets:rewrap)', () => {
  const kOld = k();
  const kNew = k();
  const before = new SecretBox(ring('old', { old: kOld }));
  const during = new SecretBox(ring('new', { old: kOld, new: kNew }));
  const after = new SecretBox(ring('new', { new: kNew }));

  const vPayload = descriptorIntegrityPayload({ aggregatorId: AGG, version: 1, descriptor: { a: 1 }, mode: 'integration', params: {}, secretGenerations: { i_space_key: 1 } });
  const s1 = { id: 's1', ref: ref(), sealed: before.seal(ref(), SECRET) };
  const s2 = { id: 's2', ref: ref({ name: 'app_space_key' }), sealed: before.seal(ref({ name: 'app_space_key' }), 'deuxieme-secret-0123456789') };
  const sig = before.sign(vPayload);
  const v1 = { id: 'v1', payload: vPayload, integrity: sig.integrity, integrity_kid: sig.integrity_kid };

  it('la vue du trousseau interdit de retirer une cle encore utilisee', () => {
    const view = keyringView(during.keyring, [
      { kid: 'old', secrets: 2, versions: 1 },
      { kid: 'gone', secrets: 1, versions: 0 },
    ]);
    expect(view.active_kid).toBe('new');
    expect(view.keys).toEqual([
      { kid: 'gone', loaded: false, secrets: 1, versions: 0, removable: false },
      { kid: 'new', loaded: true, secrets: 0, versions: 0, removable: false },
      { kid: 'old', loaded: true, secrets: 2, versions: 1, removable: false },
    ]);
    let err: SecretBoxError | undefined;
    try {
      keyringWithout(JSON.stringify({ format: 'rf-keyring-v1', active: 'new', keys: [{ kid: 'old', key: kOld }, { kid: 'new', key: kNew }] }), 'old', view);
    } catch (e) {
      err = e as SecretBoxError;
    }
    expect(err?.code).toBe('KEY_IN_USE');
    expect(err?.message).toContain('2 secret(s)');
    expect(err?.message).toContain('1 version(s)');
  });

  it('rewrap : DEK re-enveloppees et HMAC recalcules sous la cle active, valeurs intactes', () => {
    const res = rewrapBatch(during, [s1, s2], [v1]);
    expect(res.report).toEqual({
      secrets: { rewrapped: 2, unchanged: 0, failed: [] },
      versions: { resigned: 1, unchanged: 0, failed: [] },
    });
    for (const u of res.secretUpdates) expect(u.sealed.kid).toBe('new');
    const n1 = res.secretUpdates.find((u) => u.id === 's1')!.sealed;
    // Meme chiffre de la valeur : seule la DEK a ete re-enveloppee.
    expect(n1.envelope.split('.')[5]).toBe(s1.sealed.envelope.split('.')[5]);
    expect(after.open(ref(), n1)).toBe(SECRET);
    expect(res.versionUpdates[0]).toEqual({ id: 'v1', integrity: expect.stringMatching(/^[0-9a-f]{64}$/), integrity_kid: 'new' });
    expect(after.verify(vPayload, res.versionUpdates[0].integrity, 'new')).toBe(true);

    // Une seconde passe ne change rien.
    const again = rewrapBatch(during, [{ ...s1, sealed: n1 }], [{ ...v1, integrity: res.versionUpdates[0].integrity, integrity_kid: 'new' }]);
    expect(again.secretUpdates).toEqual([]);
    expect(again.versionUpdates).toEqual([]);
    expect(again.report.secrets.unchanged).toBe(1);
    expect(again.report.versions.unchanged).toBe(1);

    // Ancienne cle devenue inutilisee : retrait permis, le nouveau trousseau ne la contient plus.
    const view = keyringView(during.keyring, [{ kid: 'new', secrets: 2, versions: 1 }]);
    expect(view.keys.find((x) => x.kid === 'old')!.removable).toBe(true);
    const text = keyringWithout(JSON.stringify({ format: 'rf-keyring-v1', active: 'new', keys: [{ kid: 'old', key: kOld }, { kid: 'new', key: kNew }] }), 'old', view);
    const reduced = Keyring.fromJson(text);
    expect(reduced.kids()).toEqual(['new']);
    expect(text).not.toContain(kOld);
    // Apres retrait : l'ancien chiffre ne s'ouvre plus, le nouveau oui.
    expect(code(() => after.open(ref(), s1.sealed))).toBe('KID_UNKNOWN');
    expect(new SecretBox(reduced).open(ref(), n1)).toBe(SECRET);
  });

  it('rewrap ne blanchit jamais une ligne alteree : secret ou HMAC faux -> echec, rien reecrit', () => {
    const tampered = { ...s1, ref: ref({ generation: 9 }) };
    const badV = { ...v1, payload: { ...vPayload, mode: 'production' } };
    const unknownKid = { id: 's3', ref: ref(), sealed: new SecretBox(ring('x', { x: k() })).seal(ref(), SECRET) };
    const unknownV = { ...v1, id: 'v2', integrity_kid: 'x' };
    const res = rewrapBatch(during, [tampered, unknownKid], [badV, unknownV]);
    expect(res.secretUpdates).toEqual([]);
    expect(res.versionUpdates).toEqual([]);
    expect(res.report.secrets.failed).toEqual([
      { id: 's1', code: 'DECRYPT_FAILED' },
      { id: 's3', code: 'KID_UNKNOWN' },
    ]);
    expect(res.report.versions.failed).toEqual([
      { id: 'v1', code: 'INTEGRITY_FAILED' },
      { id: 'v2', code: 'KID_UNKNOWN' },
    ]);
    expect(JSON.stringify(res)).not.toContain(SECRET);
  });

  it('rewrap remonte une erreur inattendue (pas de catch silencieux)', () => {
    const boom = { ...v1, payload: { a: () => 1 } };
    const res = rewrapBatch(during, [], [boom]);
    expect(res.report.versions.failed).toEqual([{ id: 'v1', code: 'PAYLOAD_INVALID' }]);
    const notBoxError = { id: 'z', sealed: s1.sealed, get ref(): SecretRef { throw new TypeError('x'); } };
    expect(() => rewrapBatch(during, [notBoxError as unknown as typeof s1], [])).toThrow(TypeError);
    const notBoxErrorV = { ...v1, get payload(): unknown { throw new RangeError('y'); } };
    expect(() => rewrapBatch(during, [], [notBoxErrorV])).toThrow(RangeError);
  });

  it('keyringWithout : refuse la cle active, une cle absente, un texte invalide', () => {
    const text = JSON.stringify({ format: 'rf-keyring-v1', active: 'new', keys: [{ kid: 'old', key: kOld }, { kid: 'new', key: kNew }] });
    const free = keyringView(during.keyring, []);
    expect(code(() => keyringWithout(text, 'new', free))).toBe('KEY_IN_USE');
    expect(code(() => keyringWithout(text, 'absent', free))).toBe('KID_UNKNOWN');
    expect(code(() => keyringWithout('{', 'old', free))).toBe('KEYRING_INVALID');
  });

  it('keyringWithout : kid mal forme non cite ; kid absent de la vue -> usage inconnu', () => {
    const text = JSON.stringify({ format: 'rf-keyring-v1', active: 'new', keys: [{ kid: 'old', key: kOld }, { kid: 'new', key: kNew }] });
    let err: SecretBoxError | undefined;
    try {
      keyringWithout(text, 'k!<script>', keyringView(during.keyring, []));
    } catch (e) {
      err = e as SecretBoxError;
    }
    expect(err?.code).toBe('KID_UNKNOWN');
    expect(err?.message).toContain('[invalide]');
    try {
      keyringWithout(text, 'old', { active_kid: 'new', keys: [] });
    } catch (e) {
      err = e as SecretBoxError;
    }
    expect(err?.code).toBe('KEY_IN_USE');
    expect(err?.message).toContain('? secret(s)');
  });

  it('keyringView sans trousseau charge : active nulle, rien de retirable', () => {
    const view = keyringView(null, [{ kid: 'old', secrets: 0, versions: 0 }]);
    expect(view).toEqual({ active_kid: null, keys: [{ kid: 'old', loaded: false, secrets: 0, versions: 0, removable: false }] });
  });

  it('keyringView additionne les lignes d un meme kid', () => {
    const view = keyringView(during.keyring, [
      { kid: 'old', secrets: 1, versions: 0 },
      { kid: 'old', secrets: 0, versions: 2 },
    ]);
    expect(view.keys.find((x) => x.kid === 'old')).toEqual({ kid: 'old', loaded: true, secrets: 1, versions: 2, removable: false });
  });
});
