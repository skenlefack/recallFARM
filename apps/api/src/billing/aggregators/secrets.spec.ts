/**
 * S-04 (ADR-017 D2, EF-ABO-01, RG-PAR-04): rules of the secret routes, loading of the sealed box, and the service branches the
 * e2e cannot reach (sealed-box refusal, unknown errors). The routes themselves are proved by test/sec-payment-secrets.e2e-spec.ts.
 * Every value below is random or synthetic: never a real secret.
 */
import { randomBytes, randomUUID } from 'crypto';
import { mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { AppError } from '../../common/errors';
import { Keyring, KeyringIo, SecretBox, SecretBoxError } from '../../common/security/secret-box';
import { loadSecretBox } from './secrets.box';
import {
  envRefsOf, literalSecretPaths, minLengthOf, openVersionOf, parseSecretTemplate, readSecretTemplate, replaceEnvRefs, secretFormatIssue,
  secretHint, SecretRowMeta, secretStatuses, SecretTemplate, TemplateUnavailableError, VersionMeta, envImportAllowed,
} from './secrets.rules';
import * as rules from './secrets.rules';
import { secretsTracker, secretsWriteLimit } from './secrets.throttler';
import { PaymentSecretsService } from './secrets.service';

const KEY = () => randomBytes(32).toString('base64');
const keyringJson = (active = 'k1', kids = ['k1']) => JSON.stringify({ format: 'rf-keyring-v1', active, keys: kids.map((kid) => ({ kid, key: KEY() })) });

const TEMPLATE: SecretTemplate = {
  code: 'demo',
  fields: [
    { name: 'api_key', env: 'DEMO_API_KEY', min_length: 16, required: true },
    { name: 'header_key', env: 'DEMO_HEADER', required: false, required_in_modes: ['integration'] },
    { name: 'plain', required: false },
  ],
  params: ['country'],
  secret_paths: ['payment.initiate.headers.*'],
};

describe('parseSecretTemplate / readSecretTemplate', () => {
  const raw = (o: unknown) => JSON.stringify(o);
  it('keeps secret fields (env, min_length, required, required_in_modes), params and secret_paths', () => {
    const t = parseSecretTemplate(
      raw({
        template: { code: 'demo' },
        fields: [
          { name: 'api_key', kind: 'secret', env: 'DEMO_API_KEY', min_length: 16 },
          { name: 'opt', kind: 'secret', required: false, required_in_modes: ['integration', 3] },
          { name: 'country', kind: 'param' },
          { name: 'Bad Name', kind: 'secret' },
          { name: 'bad_env', kind: 'secret', env: 'lower-case', min_length: 1.5 },
          { name: 'other', kind: 'autre' },
          null,
          { kind: 'secret' },
        ],
        secret_paths: ['a.b', 4],
      }),
      'demo',
    );
    expect(t).toEqual({
      code: 'demo',
      fields: [
        { name: 'api_key', env: 'DEMO_API_KEY', min_length: 16, required: true },
        { name: 'opt', required: false, required_in_modes: ['integration'] },
        { name: 'bad_env', required: true },
      ],
      params: ['country'],
      secret_paths: ['a.b'],
    });
  });
  it('null for non-JSON, other code, non-object; tolerant of missing fields and secret_paths', () => {
    expect(parseSecretTemplate('{', 'demo')).toBeNull();
    expect(parseSecretTemplate(raw({ template: { code: 'x' } }), 'demo')).toBeNull();
    expect(parseSecretTemplate('null', 'demo')).toBeNull();
    expect(parseSecretTemplate('3', 'demo')).toBeNull();
    expect(parseSecretTemplate(raw({ template: { code: 'demo' } }), 'demo')).toEqual({ code: 'demo', fields: [], params: [], secret_paths: [] });
  });
  it('reads <dir>/<code>.json; null only without template; a named template that cannot be read throws (fail-closed) with a code', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf-sec-tpl-'));
    writeFileSync(join(dir, 'demo.json'), raw({ template: { code: 'demo' }, fields: [{ name: 'k', kind: 'secret' }] }));
    writeFileSync(join(dir, 'bad.json'), '{');
    expect(readSecretTemplate('demo', dir)?.fields).toEqual([{ name: 'k', required: true }]);
    expect(readSecretTemplate(null, dir)).toBeNull();
    const code = (f: () => unknown) => {
      try {
        f();
      } catch (e) {
        expect(e).toBeInstanceOf(TemplateUnavailableError);
        return (e as TemplateUnavailableError).code;
      }
      return 'aucune erreur';
    };
    expect(code(() => readSecretTemplate('demo', undefined))).toBe('DIR_MISSING');
    expect(code(() => readSecretTemplate('../demo', dir))).toBe('CODE_INVALID');
    expect(code(() => readSecretTemplate('absent', dir))).toBe('FILE_UNREADABLE');
    expect(code(() => readSecretTemplate('bad', dir))).toBe('TEMPLATE_INVALID');
    expect(new TemplateUnavailableError('DIR_MISSING').message).not.toContain(dir);
    const prev = process.env.PAYMENT_TEMPLATES_DIR;
    process.env.PAYMENT_TEMPLATES_DIR = dir;
    try {
      expect(readSecretTemplate('demo')?.code).toBe('demo');
    } finally {
      if (prev === undefined) delete process.env.PAYMENT_TEMPLATES_DIR;
      else process.env.PAYMENT_TEMPLATES_DIR = prev;
    }
  });
});

describe('defence in depth of import-env (PAY-SEC-11)', () => {
  it('variable covered by PAYMENT_ENV_ALLOWLIST (name or prefix*) and not of the application', () => {
    expect(envImportAllowed('NOKASH_I_SPACE_KEY', 'NOKASH_*')).toBe(true);
    expect(envImportAllowed('CAMPAY_KEY', ' NOKASH_* , CAMPAY_KEY ')).toBe(true);
    expect(envImportAllowed('CAMPAY_KEY', 'NOKASH_*')).toBe(false);
    expect(envImportAllowed('NOKASH_KEY', undefined)).toBe(false);
    expect(envImportAllowed('NOKASH_KEY', '')).toBe(false);
    expect(envImportAllowed('NOKASH_KEY', '*')).toBe(false); // a bare star is not a prefix
    expect(envImportAllowed('NOKASH_KEY', 'NO*')).toBe(false); // prefix of less than 3 characters: not admitted
    for (const n of ['JWT_ACCESS_SECRET', 'DATABASE_URL', 'MIGRATION_DATABASE_URL', 'PAYMENT_WEBHOOK_SECRET', 'PAYMENT_SECRETS_KEYRING_FILE', 'REDIS_URL', 'SMTP_PASSWORD']) {
      expect(envImportAllowed(n, `${n},JWT_*,DATABASE_*,PAYMENT_*,REDIS_*,SMTP_*`)).toBe(false);
    }
  });
});

describe('per-user limit of the secret writes', () => {
  it('counter per authenticated user, else per address; limit max(10, THROTTLE_LIMIT/30)', () => {
    expect(secretsTracker({ user: { id: 'u1' }, ip: '1.2.3.4' })).toBe('user:u1');
    expect(secretsTracker({ ip: '1.2.3.4' })).toBe('ip:1.2.3.4');
    expect(secretsTracker({})).toBe('ip:');
    expect(secretsWriteLimit(300)).toBe(10);
    expect(secretsWriteLimit(3000)).toBe(100);
    expect(secretsWriteLimit()).toBeGreaterThanOrEqual(10);
  });
});

describe('form of a value (PAY-AGG-SECRET-FORMAT)', () => {
  it('minimum length: template min_length, never below 12', () => {
    expect(minLengthOf(undefined)).toBe(12);
    expect(minLengthOf({ name: 'a' })).toBe(12);
    expect(minLengthOf({ name: 'a', min_length: 4 })).toBe(12);
    expect(minLengthOf({ name: 'a', min_length: 16 })).toBe(16);
  });
  it('refuses short, oversized, control characters, surrounding spaces; counts code points', () => {
    expect(secretFormatIssue('a'.repeat(11), 12)).toBe('trop_court');
    expect(secretFormatIssue('é'.repeat(12), 12)).toBeNull();
    expect(secretFormatIssue('😀'.repeat(11), 12)).toBe('trop_court');
    expect(secretFormatIssue('a'.repeat(4097), 12)).toBe('trop_long');
    expect(secretFormatIssue('é'.repeat(2049), 12)).toBe('trop_long');
    for (const c of [0, 9, 10, 13, 0x1f, 0x7f, 0x85, 0x2028, 0x2029]) expect(secretFormatIssue(`abcdefgh${String.fromCharCode(c)}ijklmn`, 12)).toBe('controle');
    expect(secretFormatIssue(' abcdefghijklmn', 12)).toBe('espaces');
    expect(secretFormatIssue('abcdefghijklmn ', 12)).toBe('espaces');
    expect(secretFormatIssue('abcdef ghijklmn', 12)).toBeNull();
  });
  it('hint: last 4 code points from 16 characters only (Q-PAY-08)', () => {
    expect(secretHint('a'.repeat(15))).toBeNull();
    expect(secretHint('abcdefghijkl1234')).toBe('1234');
    expect(secretHint('abcdefghijkl12😀4')).toBe('12😀4');
  });
});

describe('R6: ${env:} -> ${secret:} (import-env)', () => {
  it('rewrites every mapped variable at any depth, composed strings included; leaves others; says if it changed', () => {
    const d = { a: '${env:DEMO_API_KEY}', b: ['x', { c: 'Basic ${env:DEMO_API_KEY}:${env:OTHER}' }], n: 3, z: null, t: true };
    const r = replaceEnvRefs(d, { DEMO_API_KEY: 'api_key' });
    expect(r.changed).toBe(true);
    expect(r.descriptor).toEqual({ a: '${secret:api_key}', b: ['x', { c: 'Basic ${secret:api_key}:${env:OTHER}' }], n: 3, z: null, t: true });
    expect(d.a).toBe('${env:DEMO_API_KEY}'); // input untouched
    expect(replaceEnvRefs(d, { NOPE: 'x' }).changed).toBe(false);
    expect(replaceEnvRefs({ a: '${env:toString}' }, {}).changed).toBe(false); // prototype names never match
  });
  it('lists the variables a descriptor reads', () => {
    expect([...envRefsOf({ a: ['${env:A_1}', { b: 'x${env:B}y${env:A_1}' }], c: 1 })].sort()).toEqual(['A_1', 'B']);
  });
});

describe('R3 when a secret is defined: the value must not be written in clear in the draft', () => {
  const value = randomBytes(24).toString('hex');
  const base = { base_url: 'https://agg.example', inbound_auth: { type: 'none' }, payment: { initiate: { url: '/p', headers: { 'x-key': '${secret:api_key}' } } } };
  it('whole string, token, percent-encoded token, key: paths returned (never the value)', () => {
    expect(literalSecretPaths(base, TEMPLATE, 'api_key', value)).toEqual([]);
    expect(literalSecretPaths({ ...base, label: value }, TEMPLATE, 'api_key', value)).toEqual(['label']);
    expect(literalSecretPaths({ ...base, label: `Bearer ${value}` }, TEMPLATE, 'api_key', value)).toEqual(['label']);
    expect(literalSecretPaths({ ...base, base_url: `https://agg.example/?k=${encodeURIComponent(value)}` }, TEMPLATE, 'api_key', value)).toEqual(['base_url']);
    const keyed = literalSecretPaths({ ...base, extra: { [value]: 1 } }, null, 'api_key', value);
    expect(keyed.length).toBeGreaterThan(0);
    for (const p of keyed) expect(p).not.toContain(value);
  });
  it('a value under 16 characters is not compared (validator bound)', () => {
    expect(literalSecretPaths({ ...base, label: 'abcdefghijklmno' }, TEMPLATE, 'api_key', 'abcdefghijklmno')).toEqual([]);
  });
});

describe('secretStatuses (SecretStatusView, never a value)', () => {
  const at = new Date('2026-12-04T10:00:00Z');
  const row = (o: Partial<SecretRowMeta>): SecretRowMeta => ({ name: 'api_key', generation: 1, version_id: null, source: 'magasin', kid: 'k1', hint: null, set_by: 'u1', set_at: at, ...o });
  const ver = (o: Partial<VersionMeta>): VersionMeta => ({ id: 'v1', state: 'active', mode: 'production', descriptor: {}, secret_generations: {}, ...o });

  it('active generation, pending generation of the open draft, env before import, absent', () => {
    const active = ver({ id: 'v1', descriptor: { h: '${secret:api_key}' }, secret_generations: { api_key: 1 } });
    const open = ver({ id: 'v2', state: 'brouillon', mode: 'integration', descriptor: { h: '${secret:api_key}', e: '${env:DEMO_HEADER}', x: '${secret:extra}' } });
    const rows = [row({ generation: 1, version_id: 'v1', hint: 'abcd' }), row({ generation: 2, version_id: 'v2', set_by: 'u2' }), row({ generation: 3, version_id: 'v2', source: 'env', set_by: 'u3' })];
    const out = secretStatuses({ template: TEMPLATE, rows, active, open, envDefined: (n) => n === 'DEMO_HEADER' });
    expect(out.map((s) => s.name)).toEqual(['api_key', 'extra', 'header_key', 'plain']);
    expect(out[0]).toEqual({ name: 'api_key', defined: true, source: 'magasin', required: true, generation: 1, pending_generation: 3, kid: 'k1', set_at: at.toISOString(), set_by: 'u1', hint: 'abcd' });
    expect(out[1]).toMatchObject({ name: 'extra', defined: false, source: 'absent', required: true });
    expect(out[2]).toMatchObject({ name: 'header_key', defined: true, source: 'env', required: true, generation: null }); // required in integration
    expect(out[3]).toMatchObject({ name: 'plain', defined: false, source: 'absent', required: false });
  });
  it('only a draft: the pending row is shown (source of the row); env variable unset: not defined', () => {
    const open = ver({ id: 'v1', state: 'brouillon', mode: null, descriptor: { e: '${env:DEMO_API_KEY}', f: '${env:DEMO_HEADER}' } });
    const out = secretStatuses({ template: TEMPLATE, rows: [row({ version_id: 'v1', source: 'env' })], active: null, open, envDefined: () => false });
    expect(out[0]).toMatchObject({ name: 'api_key', defined: true, source: 'env', generation: null, pending_generation: 1 });
    expect(out[1]).toMatchObject({ name: 'header_key', defined: false, source: 'env', required: false });
  });
  it('active only, frozen generation missing from the rows: not defined; no template: names from the descriptors', () => {
    const active = ver({ descriptor: { h: '${secret:k}' }, secret_generations: { k: 5 } });
    const out = secretStatuses({ template: null, rows: [row({ name: 'k', generation: 4 })], active, open: null, envDefined: () => true });
    expect(out).toEqual([{ name: 'k', defined: false, source: 'absent', required: true, generation: null, pending_generation: null, kid: null, set_at: null, set_by: null, hint: null }]);
  });
  it('active only with its frozen row (no draft): no pending generation; references inside arrays are read', () => {
    const active = ver({ descriptor: { list: ['${secret:k}'] }, secret_generations: { k: 2 } });
    const out = secretStatuses({ template: null, rows: [row({ name: 'k', generation: 2 })], active, open: null, envDefined: () => false });
    expect(out[0]).toMatchObject({ name: 'k', defined: true, generation: 2, pending_generation: null });
  });
  it('nothing at all: the template fields, absent', () => {
    expect(secretStatuses({ template: TEMPLATE, rows: [], active: null, open: null, envDefined: () => true }).every((s) => s.source === 'absent')).toBe(true);
  });
  it('openVersionOf', () => {
    expect(openVersionOf([{ state: 'active' }, { state: 'soumise' }])).toEqual({ state: 'soumise' });
    expect(openVersionOf([{ state: 'retiree' }])).toBeNull();
  });
});

describe('loadSecretBox (start-up)', () => {
  const io = (text: string): KeyringIo => ({
    platform: 'linux', open: () => 3, fstat: () => ({ mode: 0o100400, size: Buffer.byteLength(text), isFile: () => true }), read: () => text, close: () => undefined,
  });
  const log = () => ({ warn: jest.fn() });
  it('not configured: null, silently', () => {
    const l = log();
    expect(loadSecretBox({}, undefined, l)).toBeNull();
    expect(loadSecretBox({ PAYMENT_SECRETS_KEYRING_FILE: '  ' }, undefined, l)).toBeNull();
    expect(l.warn).not.toHaveBeenCalled();
  });
  it('configured and valid: a box on the active key', () => {
    const box = loadSecretBox({ PAYMENT_SECRETS_KEYRING_FILE: '/k.json' }, io(keyringJson('k2', ['k1', 'k2'])), log());
    expect(box?.keyring.activeKid).toBe('k2');
  });
  it('configured but unusable: null and one warning with the code only (no path, no key)', () => {
    const l = log();
    expect(loadSecretBox({ PAYMENT_SECRETS_KEYRING_FILE: '/secret/path/k.json' }, io('{"format":"x"}'), l)).toBeNull();
    expect(l.warn).toHaveBeenCalledTimes(1);
    const msg = String(l.warn.mock.calls[0][0]);
    expect(msg).toContain('KEYRING_INVALID');
    expect(msg).not.toContain('/secret/path');
  });
  it('a non-keyring error is a bug: it propagates', () => {
    const bad: KeyringIo = { ...io(''), open: () => 3, fstat: () => { throw new SecretBoxError('KEYRING_MISSING', 'x'); } };
    expect(loadSecretBox({ PAYMENT_SECRETS_KEYRING_FILE: '/k' }, bad, log())).toBeNull();
    const boom: KeyringIo = { ...io(''), close: () => { throw new TypeError('boom'); } };
    expect(() => loadSecretBox({ PAYMENT_SECRETS_KEYRING_FILE: '/k' }, boom, log())).toThrow(TypeError);
  });
  it('default environment (process.env without PAYMENT_SECRETS_KEYRING_FILE): null', () => {
    const prev = process.env.PAYMENT_SECRETS_KEYRING_FILE;
    delete process.env.PAYMENT_SECRETS_KEYRING_FILE;
    try {
      expect(loadSecretBox()).toBeNull();
    } finally {
      if (prev !== undefined) process.env.PAYMENT_SECRETS_KEYRING_FILE = prev;
    }
  });
  it('default logger', () => {
    expect(loadSecretBox({ PAYMENT_SECRETS_KEYRING_FILE: '/k' }, io('nope'))).toBeNull();
  });
});

/* ------------------------------ service branches unreachable through the API ------------------------------ */

describe('PaymentSecretsService: refusals of the sealed box and unknown errors', () => {
  const admin = { id: randomUUID(), phone: '+237600000000', platform_roles: ['platform_admin'] };
  const aggId = randomUUID();
  const draft = { id: randomUUID(), version: 1, state: 'brouillon', mode: null, descriptor: { h: '${secret:k}' }, secret_generations: {}, editors: [] as string[] };
  const fakeDs = () => {
    const query = jest.fn(async (sql: string) => {
      if (sql.includes('FROM payment_aggregators')) return [{ id: aggId, code: 'demo', template_code: null }];
      if (sql.includes('FROM payment_aggregator_versions')) return [{ ...draft }];
      if (sql.includes('max(generation)')) return [{ next: 1 }];
      return [];
    });
    return { query, ds: { transaction: (fn: (m: unknown) => Promise<unknown>) => fn({ query }), query } };
  };
  const box = new SecretBox(Keyring.fromJson(keyringJson()));

  it('a box error with a rule becomes a 422 with that rule and no value', async () => {
    const { ds } = fakeDs();
    const refusing = { seal: () => { throw new SecretBoxError('VALUE_INVALID', 'valeur vide'); }, keyring: box.keyring } as unknown as SecretBox;
    const svc = new PaymentSecretsService(ds as never, refusing, {});
    const value = randomBytes(16).toString('hex');
    const err = (await svc.set(admin, 'demo', 'k', 1, value).catch((e: unknown) => e)) as AppError;
    expect(err).toBeInstanceOf(AppError);
    expect(JSON.stringify(err.getResponse())).toContain('PAY-AGG-SECRET-FORMAT');
    expect(JSON.stringify(err.getResponse())).not.toContain(value);
  });
  it('a box error without a rule, or any other error, propagates unchanged', async () => {
    for (const thrown of [new SecretBoxError('REF_INVALID', 'x'), new TypeError('boom')]) {
      const { ds } = fakeDs();
      const failing = { seal: () => { throw thrown; }, keyring: box.keyring } as unknown as SecretBox;
      const svc = new PaymentSecretsService(ds as never, failing, {});
      await expect(svc.set(admin, 'demo', 'k', 1, randomBytes(16).toString('hex'))).rejects.toBe(thrown);
    }
  });
  it('import-env on an aggregator without template: no variable is declared (422 PAY-AGG-ENV-MISSING), nothing read', async () => {
    const { ds } = fakeDs();
    const env = new Proxy({}, { get: () => { throw new Error('environment read'); } });
    const svc = new PaymentSecretsService(ds as never, box, env);
    const err = (await svc.importEnv(admin, 'demo', 1, ['k']).catch((e: unknown) => e)) as AppError;
    expect(JSON.stringify(err.getResponse())).toContain('PAY-AGG-ENV-MISSING');
  });
  it('named template unreadable: 422 PAY-AGG-TEMPLATE and ONE warning with the code only; any other error propagates', async () => {
    const query = jest.fn(async (sql: string) => (sql.includes('FROM payment_aggregators') ? [{ id: aggId, code: 'demo', template_code: 'demo' }] : []));
    const ds = { transaction: (fn: (m: unknown) => Promise<unknown>) => fn({ query }), query };
    const svc = new PaymentSecretsService(ds as never, box, {});
    const warn = jest.spyOn((svc as unknown as { log: { warn: (m: string) => void } }).log, 'warn').mockImplementation(() => undefined);
    const prev = process.env.PAYMENT_TEMPLATES_DIR;
    process.env.PAYMENT_TEMPLATES_DIR = mkdtempSync(join(tmpdir(), 'rf-sec-empty-'));
    try {
      const err = (await svc.list(admin, 'demo').catch((e: unknown) => e)) as AppError;
      expect(JSON.stringify(err.getResponse())).toContain('PAY-AGG-TEMPLATE');
      expect(warn).toHaveBeenCalledWith("modele d'agregateur illisible (FILE_UNREADABLE)");
      const spy = jest.spyOn(rules, 'readSecretTemplate').mockImplementation(() => { throw new RangeError('bug'); });
      await expect(svc.list(admin, 'demo')).rejects.toBeInstanceOf(RangeError);
      spy.mockRestore();
    } finally {
      if (prev === undefined) delete process.env.PAYMENT_TEMPLATES_DIR;
      else process.env.PAYMENT_TEMPLATES_DIR = prev;
    }
  });
  it('an editor already listed is not added twice', async () => {
    const { ds, query } = fakeDs();
    draft.editors = [admin.id];
    const svc = new PaymentSecretsService(ds as never, box, {});
    await svc.set(admin, 'demo', 'k', 1, randomBytes(16).toString('hex'));
    expect(query.mock.calls.some(([sql]) => String(sql).includes('array_append'))).toBe(false);
    draft.editors = [];
  });
});
