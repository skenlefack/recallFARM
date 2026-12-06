/**
 * PasswordHasher (ADR-020 H, L05) : un seul calcul scrypt par verification dans TOUS les cas (compte, compte sans mot de passe,
 * inconnu, haché illisible), haché factice cree une fois, rehachage quand les parametres courants changent, file AUTH-L05.
 */
import { reloadConfig } from '../config';
import { AppError } from '../common/errors';
import { PasswordHasher } from './password-hasher.service';

const ENV = ['AUTH_SCRYPT_LN', 'AUTH_SCRYPT_P', 'AUTH_HASH_CONCURRENCY', 'AUTH_HASH_QUEUE'];
const saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));

function counting() {
  const hasher = new PasswordHasher();
  const calls: Array<{ N: number; p: number }> = [];
  const real = hasher.scrypt;
  hasher.scrypt = (pw, salt, len, o) => {
    calls.push({ N: o.N, p: o.p });
    return real(pw, salt, len, o);
  };
  return { hasher, calls };
}

beforeEach(() => {
  process.env.AUTH_SCRYPT_LN = '14';
  process.env.AUTH_SCRYPT_P = '1';
  reloadConfig();
});
afterEach(() => {
  for (const k of ENV) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
  reloadConfig();
});

describe('PasswordHasher', () => {
  it('parametres courants lus dans la configuration (ln, p ; r = 8)', () => {
    expect(new PasswordHasher().params()).toEqual({ ln: 14, r: 8, p: 1 });
    delete process.env.AUTH_SCRYPT_LN;
    delete process.env.AUTH_SCRYPT_P;
    reloadConfig();
    expect(new PasswordHasher().params()).toEqual({ ln: 15, r: 8, p: 3 }); // valeurs du contrat par defaut
  });

  it('verify : mot de passe juste ou faux = un calcul ; compte sans mot de passe, inconnu et haché illisible = un calcul sur le haché factice, jamais « ok »', async () => {
    const { hasher, calls } = counting();
    await hasher.warm();
    const stored = await hasher.hash('cheval bleu du nord');
    calls.length = 0;
    expect(await hasher.verify('cheval bleu du nord', stored)).toEqual({ ok: true, rehash: false });
    expect(await hasher.verify('cheval bleu du sud', stored)).toEqual({ ok: false, rehash: false });
    expect(await hasher.verify('cheval bleu du nord', null)).toEqual({ ok: false, rehash: false });
    expect(await hasher.verify('cheval bleu du nord', '$argon2id$x')).toEqual({ ok: false, rehash: false });
    expect(await hasher.verify('cheval bleu du nord', stored.replace('ln=14', 'ln=30'))).toEqual({ ok: false, rehash: false });
    expect(calls).toHaveLength(5); // exactement un calcul par verification
    expect(new Set(calls.map((c) => c.N))).toEqual(new Set([2 ** 14]));
  });

  it('le haché factice est cree une fois (warm), refait seulement si les parametres changent', async () => {
    const { hasher, calls } = counting();
    await hasher.warm();
    await hasher.verify('x', null);
    await hasher.verify('y', null);
    expect(calls).toHaveLength(3); // 1 creation + 2 verifications
    process.env.AUTH_SCRYPT_LN = '15';
    reloadConfig();
    await hasher.verify('z', null);
    expect(calls).toHaveLength(5); // nouvelle creation (ln 15) + verification
    expect(calls[3].N).toBe(2 ** 15);
  });

  it('rehash : vrai quand le haché a d anciens parametres, faux sinon', async () => {
    const { hasher } = counting();
    const stored = await hasher.hash('cheval bleu du nord');
    process.env.AUTH_SCRYPT_P = '2';
    reloadConfig();
    expect(await hasher.verify('cheval bleu du nord', stored)).toEqual({ ok: true, rehash: true });
    expect(await hasher.verify('cheval bleu du sud', stored)).toEqual({ ok: false, rehash: false });
    expect(parseInt(/p=(\d+)/.exec(await hasher.hash('cheval bleu du nord'))![1], 10)).toBe(2);
  });

  it('AUTH-L05 : file de 20 puis 429 AUTH-BUSY ; la file suit la configuration', async () => {
    process.env.AUTH_HASH_CONCURRENCY = '1';
    process.env.AUTH_HASH_QUEUE = '1';
    reloadConfig();
    const hasher = new PasswordHasher();
    let release!: () => void;
    hasher.scrypt = () => new Promise((resolve) => (release = () => resolve(Buffer.alloc(32))));
    const first = hasher.hash('un mot de passe 1');
    await new Promise((r) => setImmediate(r));
    const second = hasher.hash('un mot de passe 2');
    const busy = await hasher.hash('un mot de passe 3').catch((e: AppError) => e);
    expect(busy).toBeInstanceOf(AppError);
    expect((busy as AppError).getResponse()).toMatchObject({ error: { details: { rule: 'AUTH-BUSY', retry_after_s: 5 } } });
    release();
    await first;
    await new Promise((r) => setImmediate(r));
    release();
    await second;
  });
});
