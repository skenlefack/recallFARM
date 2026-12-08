/** Peppers of the trial fingerprints (M-3, f-8): strict base64, no example value, an ignored old key is reported (identifier only). */
import { Logger } from '@nestjs/common';
import { trialPepperConfigProblem, trialPepperProblem, trialPeppers } from './trial-fingerprints';

const b = (n: number, fill = 7) => Buffer.alloc(n, fill).toString('base64');

describe('trialPepperConfigProblem (start-up in production, f-c)', () => {
  it('a malformed previous key refuses like the current one (identifier and reason, never the value); good keys and none are accepted', () => {
    const cur = { TRIAL_HASH_PEPPER: b(32), TRIAL_HASH_KEY_ID: 'k2' };
    expect(trialPepperConfigProblem(cur)).toBeNull();
    expect(trialPepperConfigProblem({ ...cur, TRIAL_HASH_PEPPERS_PREVIOUS: `k1:${b(32, 8)}` })).toBeNull();
    expect(trialPepperConfigProblem({ ...cur, TRIAL_HASH_PEPPERS_PREVIOUS: '' })).toBeNull();
    expect(trialPepperConfigProblem({ ...cur, TRIAL_HASH_PEPPERS_PREVIOUS: `k1:${b(8)}` })).toMatch(/TRIAL_HASH_PEPPERS_PREVIOUS invalide : cle k1 \(8 octets/);
    expect(trialPepperConfigProblem({ ...cur, TRIAL_HASH_PEPPERS_PREVIOUS: `k1:${b(32, 8)}, nokey` })).toMatch(/cle \? \(identifiant invalide\)|cle nokey/);
    expect(trialPepperConfigProblem({ ...cur, TRIAL_HASH_PEPPERS_PREVIOUS: `k2:${b(32, 8)}` })).toMatch(/cle k2 \(identifiant deja pris\)/);
    expect(trialPepperConfigProblem({ ...cur, TRIAL_HASH_PEPPERS_PREVIOUS: `k1:${b(32, 8)}:x` })).toMatch(/forme id:base64/);
    expect(trialPepperConfigProblem({ ...cur, TRIAL_HASH_PEPPERS_PREVIOUS: `k1:${b(32, 8)}` }.TRIAL_HASH_PEPPERS_PREVIOUS ? { TRIAL_HASH_PEPPER: b(16) } : {})).toMatch(/16 octets/);
    expect(trialPepperConfigProblem({})).toBe('TRIAL_HASH_PEPPER absent');
    // the current key stays usable for the rest of the code even when a previous one is bad (outside production: a warning only)
    expect(trialPeppers({ ...cur, TRIAL_HASH_PEPPERS_PREVIOUS: `k1:${b(8)}` })?.map((p) => p.id)).toEqual(['k2']);
  });
});

describe('trialPepperProblem / trialPeppers', () => {
  it('absent, empty, short, example, non strict base64 (URL alphabet, spaces, missing padding, trailing garbage), bad key id: unusable', () => {
    expect(trialPepperProblem({})).toBe('TRIAL_HASH_PEPPER absent');
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: '' })).toBe('TRIAL_HASH_PEPPER absent');
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: b(16) })).toMatch(/16 octets, 32 au moins/);
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: Buffer.from('change-me-change-me-change-me-change-me').toString('base64') })).toMatch(/exemple/);
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: 'CHANGE-ME-0123456789abcdef0123456789abcdef01234567' })).toBeTruthy();
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: Buffer.from('example-example-example-example-example').toString('base64') })).toMatch(/exemple/);
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: b(40).slice(0, -1) })).toMatch(/base64 strict/);
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: ` ${b(40)}` })).toMatch(/base64 strict/);
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: `${b(40)}\n` })).toMatch(/base64 strict/);
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: Buffer.from([251, 255, 254, ...Array(40).fill(250)]).toString('base64url') })).toMatch(/base64 strict/);
    // a non canonical tail (the unused bits of the last character are not zero)
    const canonical = Buffer.alloc(41, 7).toString('base64');
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: canonical.slice(0, -2) + 'B=' })).toMatch(/non canonique/);
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: b(40), TRIAL_HASH_KEY_ID: 'bad id' })).toMatch(/TRIAL_HASH_KEY_ID invalide/);
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: b(40) })).toBeNull();
    expect(trialPepperProblem({ TRIAL_HASH_PEPPER: b(40), TRIAL_HASH_KEY_ID: 'k2.a-b_c' })).toBeNull();
    expect(trialPeppers({ TRIAL_HASH_PEPPER: b(16) })).toBeNull();
  });

  it('rotation: previous keys are read, a skipped one is reported once with its identifier only, never its value', () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const env = { TRIAL_HASH_PEPPER: b(32), TRIAL_HASH_KEY_ID: 'k2', TRIAL_HASH_PEPPERS_PREVIOUS: `k1:${b(32, 8)}, k0:${b(8)}, k2:${b(40, 4)}, :${b(32)}, nokey, k5:${b(40, 6)}:extra, k6:change-me` };
    const ps = trialPeppers(env);
    expect(ps?.map((p) => p.id)).toEqual(['k2', 'k1']);
    const messages = warn.mock.calls.map((c) => String(c[0]));
    expect(messages).toEqual(expect.arrayContaining([expect.stringContaining('(k0)'), expect.stringContaining('(k2) : identifiant deja pris'), expect.stringContaining('(?) : identifiant invalide'), expect.stringContaining('(nokey) : forme id:base64'), expect.stringContaining('(k5) : forme id:base64'), expect.stringContaining('(k6)')]));
    expect(messages.join()).not.toContain(b(8));
    // said once per message
    const before = warn.mock.calls.length;
    trialPeppers(env);
    expect(warn.mock.calls.length).toBe(before);
    expect(trialPeppers({ TRIAL_HASH_PEPPER: b(32) })?.[0].id).toBe('k1');
    warn.mockRestore();
  });
});
