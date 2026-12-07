/**
 * ADR-020 H (D-13) : hachage scrypt, format versionne, rehachage, comparaison en temps constant, file de calculs (AUTH-L05).
 * 100 % des branches de password-hash.ts. Les parametres du contrat (ln 15, r 8, p 3) tournent pour de vrai une fois ;
 * les autres cas prennent ln 14, p 1 (calcul court).
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { AppError } from '../common/errors';
import { assertParams, HashGate, hashPassword, HASH_FORMAT, MAXMEM_BYTES, needsRehash, normalisePassword, parseHash, randomSecret, scryptAsync, verifyPassword } from './password-hash';

const fragment = JSON.parse(readFileSync(resolve(__dirname, '../../../../docs/contracts/auth-mot-de-passe.openapi.json'), 'utf8')) as { 'x-password-hashing': Record<string, unknown> };
const FAST = { ln: 14, r: 8, p: 1 };

describe('format et parametres du contrat', () => {
  it('le format et les parametres du code sont ceux de x-password-hashing', async () => {
    const c = fragment['x-password-hashing'];
    const contractPattern = new RegExp(c.format_pattern as string);
    const sample = `$scrypt$v=1$ln=15,r=8,p=3$${'A'.repeat(22)}$${'B'.repeat(43)}`;
    for (const s of [sample, sample.replace('ln=15', 'ln=1'), sample.replace('v=1', 'v=2'), `${sample}x`, sample.replace('$scrypt', '$argon2id')]) expect(HASH_FORMAT.test(s)).toBe(contractPattern.test(s));
    expect(MAXMEM_BYTES).toBe(c.maxmem_bytes);
    const stored = await hashPassword('cheval bleu du nord', { ln: c.ln as number, r: c.r as number, p: c.p as number });
    expect(stored).toMatch(new RegExp(c.format_pattern as string));
    expect(stored).toMatch(/^\$scrypt\$v=1\$ln=15,r=8,p=3\$/);
    expect(await verifyPassword('cheval bleu du nord', stored)).toBe(true);
    expect(await verifyPassword('cheval bleu du sud', stored)).toBe(false);
  }, 20_000);
});

describe('hashPassword / verifyPassword', () => {
  it('sel par mot de passe, NFKC avant le calcul, relecture des parametres dans la chaine', async () => {
    const a = await hashPassword('déjà vu ici', FAST);
    const b = await hashPassword('déjà vu ici', FAST);
    expect(a).not.toBe(b);
    expect(parseHash(a)).toMatchObject({ ln: 14, r: 8, p: 1 });
    expect(await verifyPassword('déjà vu ici', a)).toBe(true); // forme decomposee : meme mot de passe apres NFKC
    expect(await verifyPassword('ＡＢＣＤＥＦＧＨ', await hashPassword('ABCDEFGH', FAST))).toBe(true);
    expect(normalisePassword('ﬁ')).toBe('fi');
  });

  it('format inconnu, chaine illisible ou parametres hors bornes : refuse sans exception ni calcul', async () => {
    const spy = jest.fn();
    expect(await verifyPassword('x', '$argon2id$v=19$m=65536,t=3,p=4$c2VsCg$aGFzaAo', spy)).toBe(false);
    expect(await verifyPassword('x', 'pas un hache', spy)).toBe(false);
    const stored = await hashPassword('motdepasse-ok', FAST);
    expect(await verifyPassword('x', stored.replace('ln=14', 'ln=31'), spy)).toBe(false);
    expect(await verifyPassword('x', stored.replace('ln=14', 'ln=2'), spy)).toBe(false);
    expect(await verifyPassword('x', stored.replace('r=8', 'r=99'), spy)).toBe(false);
    expect(await verifyPassword('x', stored.replace('p=1', 'p=0'), spy)).toBe(false);
    expect(spy).not.toHaveBeenCalled();
  });

  it('une longueur de cle differente n est jamais egale (garde avant timingSafeEqual)', async () => {
    const stored = await hashPassword('motdepasse-ok', FAST);
    const short = jest.fn().mockResolvedValue(Buffer.alloc(16));
    expect(await verifyPassword('motdepasse-ok', stored, short)).toBe(false);
  });

  it('le calcul recoit N, r, p et un maxmem explicite', async () => {
    const spy = jest.fn().mockResolvedValue(Buffer.alloc(32));
    await hashPassword('motdepasse-ok', FAST, spy);
    expect(spy).toHaveBeenCalledWith('motdepasse-ok', expect.any(Buffer), 32, { N: 2 ** 14, r: 8, p: 1, maxmem: MAXMEM_BYTES });
    expect((spy.mock.calls[0][1] as Buffer).length).toBe(16);
  });

  it('le scrypt de Node sans maxmem explicite echoue pour N = 2^15 : le defaut n est jamais utilise', async () => {
    await expect(scryptAsync('x', Buffer.alloc(16), 32, { N: 2 ** 15, r: 8, p: 1, maxmem: 32 * 2 ** 20 })).rejects.toThrow(/memory|maxmem|limit/i);
  });

  it('assertParams : bornes ln 14..17, r 1..16, p 1..16', async () => {
    expect(() => assertParams({ ln: 14, r: 1, p: 1 })).not.toThrow();
    expect(() => assertParams({ ln: 17, r: 16, p: 16 })).not.toThrow();
    for (const bad of [{ ln: 13, r: 8, p: 1 }, { ln: 18, r: 8, p: 1 }, { ln: 15, r: 0, p: 1 }, { ln: 15, r: 17, p: 1 }, { ln: 15, r: 8, p: 0 }, { ln: 15, r: 8, p: 17 }]) {
      expect(() => assertParams(bad)).toThrow(/hors bornes/);
    }
    await expect(hashPassword('motdepasse-ok', { ln: 20, r: 8, p: 1 })).rejects.toThrow(/hors bornes/);
  });
});

describe('needsRehash', () => {
  it('vrai quand les parametres courants different, quand la chaine est illisible ou la cle de longueur inattendue', async () => {
    const stored = await hashPassword('motdepasse-ok', FAST);
    expect(needsRehash(stored, FAST)).toBe(false);
    expect(needsRehash(stored, { ...FAST, ln: 15 })).toBe(true);
    expect(needsRehash(stored, { ...FAST, r: 4 })).toBe(true);
    expect(needsRehash(stored, { ...FAST, p: 3 })).toBe(true);
    expect(needsRehash('$argon2id$x', FAST)).toBe(true);
    const shortKey = `$scrypt$v=1$ln=14,r=8,p=1$${'A'.repeat(22)}$${'A'.repeat(43)}`;
    expect(parseHash(shortKey)?.key.length).toBe(32);
    expect(needsRehash(shortKey, FAST)).toBe(false);
  });

  it('randomSecret : 64 caracteres hexadecimaux aleatoires', () => {
    expect(randomSecret()).toMatch(/^[0-9a-f]{64}$/);
    expect(randomSecret()).not.toBe(randomSecret());
  });
});

describe('HashGate (AUTH-L05) : 2 calculs simultanes, file de 20, au dela 429 AUTH-BUSY', () => {
  const deferred = () => {
    let resolve!: () => void;
    const promise = new Promise<void>((r) => (resolve = r));
    return { promise, resolve };
  };

  it('au plus `concurrency` calculs a la fois ; la file est servie dans l ordre', async () => {
    const gate = new HashGate(2, 20);
    let active = 0;
    let peak = 0;
    const order: number[] = [];
    const gates = Array.from({ length: 5 }, deferred);
    const runs = gates.map((g, i) =>
      gate.run(async () => {
        active++;
        peak = Math.max(peak, active);
        order.push(i);
        await g.promise;
        active--;
        return i;
      }),
    );
    await new Promise((r) => setImmediate(r));
    expect(gate.load).toEqual({ running: 2, waiting: 3 });
    expect(order).toEqual([0, 1]);
    for (const g of gates) {
      g.resolve();
      await new Promise((r) => setImmediate(r));
    }
    expect(await Promise.all(runs)).toEqual([0, 1, 2, 3, 4]);
    expect(peak).toBe(2);
    expect(order).toEqual([0, 1, 2, 3, 4]);
    expect(gate.load).toEqual({ running: 0, waiting: 0 });
  });

  it('file pleine : 429 RATE_LIMITED AUTH-BUSY, retry_after_s 5, sans lancer le calcul ; un echec libere sa place', async () => {
    const gate = new HashGate(1, 1);
    const hold = deferred();
    const first = gate.run(() => hold.promise);
    const second = gate.run(async () => 'second');
    const fn = jest.fn();
    const busy = await gate.run(fn).catch((e: AppError) => e);
    expect(busy).toBeInstanceOf(AppError);
    expect((busy as AppError).getStatus()).toBe(429);
    expect((busy as AppError).getResponse()).toMatchObject({ error: { code: 'RATE_LIMITED', details: { rule: 'AUTH-BUSY', retry_after_s: 5 } } });
    expect(fn).not.toHaveBeenCalled();
    hold.resolve();
    await first;
    expect(await second).toBe('second');
    await expect(gate.run(() => Promise.reject(new Error('boom')))).rejects.toThrow('boom');
    expect(gate.load).toEqual({ running: 0, waiting: 0 });
    expect(await gate.run(async () => 'ok')).toBe('ok');
  });

  it('file de 0 : au-dela du calcul en cours, refus immediat', async () => {
    const gate = new HashGate(1, 0);
    const hold = deferred();
    const first = gate.run(() => hold.promise);
    await expect(gate.run(async () => 1)).rejects.toBeInstanceOf(AppError);
    hold.resolve();
    await first;
  });
});
