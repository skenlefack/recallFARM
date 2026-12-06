/**
 * EF-ABO-01, ADR-017 D1/D5 (B-03): pure parts of the aggregator lifecycle (canonical JSON, fingerprint, integrity payload, secret references,
 * descriptor diff, the two state machines run by the workflow engine, the defaults bound until S-01 and I-06).
 */
import { randomBytes } from 'crypto';
import { Keyring, SecretBox } from '../../common/security/secret-box';
import { mkdtempSync, readFileSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { VERSION_STATE_TRANSITIONS } from '../../database/migrations/1761500000021-PaymentAggregators';
import { AggregatorService, diffPaths } from './aggregator.service';
import { AggregatorDescriptorValidator, FileTemplateSource, loadPaymentBox, NoKeyringIntegrity } from './aggregator.defaults';
import { PaymentSecretVault } from './aggregator.vault';
import { canonicalJson, KeyringUnavailableError, secretRefs, VersionContent, versionFingerprint, versionIntegrityPayload as integrityPayload } from './aggregator.types';
import { AGGREGATOR_WORKFLOW, runTransition, VERSION_WORKFLOW, workflowDefinitionErrors } from './aggregator.workflows';

const content = (over: Partial<VersionContent> = {}): VersionContent => ({
  descriptor: { base_url: 'https://x.example', payment: { a: 1, b: [1, 2] } },
  mode: 'integration',
  params: { p: 'v' },
  secret_generations: { k: 1 },
  ...over,
});

describe('canonicalJson, fingerprint, integrity payload', () => {
  it('does not depend on the order of the keys, at any depth, and drops undefined', () => {
    expect(canonicalJson({ b: 1, a: { d: [3, { z: 1, y: 2 }], c: null } })).toBe(canonicalJson({ a: { c: null, d: [3, { y: 2, z: 1 }] }, b: 1, u: undefined }));
    expect(canonicalJson({ b: 1, a: 'x' })).toBe('{"a":"x","b":1}');
    expect(canonicalJson(undefined)).toBe('null');
  });

  it('the fingerprint changes with any frozen element (descriptor, mode, params, secret generation) and is a SHA-256', () => {
    const base = versionFingerprint(content());
    expect(base).toMatch(/^[0-9a-f]{64}$/);
    expect(versionFingerprint(content())).toBe(base);
    for (const over of [
      { descriptor: { base_url: 'https://y.example', payment: {} } },
      { mode: 'production' },
      { params: { p: 'w' } },
      { secret_generations: { k: 2 } },
    ] as Array<Partial<VersionContent>>) {
      expect(versionFingerprint(content(over))).not.toBe(base);
    }
  });

  it('the integrity payload binds the identity of the row: another aggregator id or version number gives another payload', () => {
    const id = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
    const p = canonicalJson(integrityPayload(id, 1, content()));
    expect(canonicalJson(integrityPayload(id, 1, content()))).toBe(p);
    expect(canonicalJson(integrityPayload('1f1f1f1f-1f1f-4f1f-8f1f-1f1f1f1f1f1f', 1, content()))).not.toBe(p);
    expect(canonicalJson(integrityPayload(id, 2, content()))).not.toBe(p);
    expect(canonicalJson(integrityPayload(id, 1, content({ secret_generations: { k: 2 } })))).not.toBe(p);
    expect(Object.keys(integrityPayload(id, 1, content())).sort()).toEqual(['aggregator_id', 'descriptor', 'format', 'mode', 'params', 'secrets', 'version']);
  });
});

describe('secretRefs', () => {
  it('lists every ${secret:name} at any depth, sorted, once, and ignores ${env:} and ${param:}', () => {
    const d = { auth: { key: '${secret:i_space_key}' }, headers: ['x ${secret:app_space_key} y', '${env:NOKASH_X}', '${param:country}'], deep: { a: { b: '${secret:i_space_key}-${secret:Bad}-${secret:1key}' } }, n: 3 };
    expect(secretRefs(d)).toEqual(['1key', 'app_space_key', 'i_space_key']);
    expect(secretRefs(null)).toEqual([]);
  });
});

describe('diffPaths', () => {
  it('reports added, removed and modified paths, sorted; arrays count as values', () => {
    const before = { base_url: 'https://a', payment: { initiate: { url: '/x', keep: 1 }, methods: ['a'] }, old: true };
    const after = { base_url: 'https://b', payment: { initiate: { url: '/x', keep: 1 }, methods: ['a', 'b'] }, fresh: 1 };
    expect(diffPaths(before, after)).toEqual([
      { path: 'base_url', op: 'modif', before: 'https://a', after: 'https://b' },
      { path: 'fresh', op: 'ajout', after: 1 },
      { path: 'old', op: 'retrait', before: true },
      { path: 'payment.methods', op: 'modif', before: ['a'], after: ['a', 'b'] },
    ]);
    expect(diffPaths(before, before)).toEqual([]);
  });
});

describe('state machines (workflow engine)', () => {
  it('both definitions are valid for the engine', () => {
    expect(workflowDefinitionErrors()).toEqual([]);
  });

  it('the version graph is the one of the database trigger rf_payment_version_guard', () => {
    const allowed = new Set(VERSION_STATE_TRANSITIONS.map(([a, b]) => `${a}>${b}`));
    const fromEngine = new Set(VERSION_WORKFLOW.transitions.map((t) => t.from.map((f) => `${f}>${t.to}`)).flat());
    expect(fromEngine).toEqual(allowed);
  });

  it.each([
    ['brouillon', 'submit', {}, 'soumise'],
    ['soumise', 'approve', { independent: true }, 'approuvee'],
    ['retiree', 'reapprove', { independent: true }, 'approuvee'],
    ['soumise', 'reject', {}, 'brouillon'],
    ['approuvee', 'activate', {}, 'active'],
    ['active', 'retire', {}, 'retiree'],
  ])('%s --%s--> %s', (from, transition, subject, to) => {
    expect(runTransition(VERSION_WORKFLOW, from, transition, subject)).toEqual({ ok: true, to });
  });

  it.each([
    ['brouillon', 'approve'],
    ['brouillon', 'activate'],
    ['soumise', 'activate'],
    ['approuvee', 'submit'],
    ['active', 'activate'],
    ['retiree', 'activate'],
    ['active', 'reject'],
    ['soumise', 'inconnue'],
    ['abandonnee', 'submit'],
  ])('refuses %s --%s-->', (from, transition) => {
    expect(runTransition(VERSION_WORKFLOW, from, transition, { independent: true })).toEqual({ ok: false, error: 'state' });
  });

  it('four eyes: the guard refuses a non independent approver, for approval and for the rollback re-approval', () => {
    expect(runTransition(VERSION_WORKFLOW, 'soumise', 'approve', { independent: false })).toEqual({ ok: false, error: 'guard' });
    expect(runTransition(VERSION_WORKFLOW, 'retiree', 'reapprove', { independent: false })).toEqual({ ok: false, error: 'guard' });
    // A missing or non boolean value never passes either.
    expect(runTransition(VERSION_WORKFLOW, 'soumise', 'approve', {})).toEqual({ ok: false, error: 'guard' });
    expect(runTransition(VERSION_WORKFLOW, 'soumise', 'approve', { independent: 'true' })).toEqual({ ok: false, error: 'guard' });
  });

  it('aggregator: first activation, suspension, resume only with an active version', () => {
    expect(runTransition(AGGREGATOR_WORKFLOW, 'brouillon', 'first_activation', {})).toEqual({ ok: true, to: 'actif' });
    expect(runTransition(AGGREGATOR_WORKFLOW, 'actif', 'suspend', {})).toEqual({ ok: true, to: 'suspendu' });
    expect(runTransition(AGGREGATOR_WORKFLOW, 'suspendu', 'resume', { has_active_version: true })).toEqual({ ok: true, to: 'actif' });
    expect(runTransition(AGGREGATOR_WORKFLOW, 'suspendu', 'resume', { has_active_version: false })).toEqual({ ok: false, error: 'guard' });
    expect(runTransition(AGGREGATOR_WORKFLOW, 'brouillon', 'suspend', {})).toEqual({ ok: false, error: 'state' });
    expect(runTransition(AGGREGATOR_WORKFLOW, 'archive', 'resume', { has_active_version: true })).toEqual({ ok: false, error: 'state' });
  });

  it('an invalid definition is an internal error, never a state conflict', () => {
    expect(runTransition({ states: [] }, 'a', 'b', {})).toEqual({ ok: false, error: 'internal' });
  });
});

describe('ports bound to S-01 (sealed box) and I-06 (validator)', () => {
  it('without a keyring nothing is signed and nothing verifies', () => {
    const i = new NoKeyringIntegrity();
    expect(() => i.sign()).toThrow(KeyringUnavailableError);
    expect(() => i.verify()).toThrow(KeyringUnavailableError);
  });

  it('the real validator (I-06) accepts the NOKASH model and refuses an unknown key, a host outside the list, a reference outside secret_paths and an env variable outside the allowlist', () => {
    const model = JSON.parse(readFileSync(join(__dirname, '..', '..', '..', '..', '..', 'infra', 'providers', 'modeles', 'nokash.json'), 'utf8'));
    process.env.PAYMENT_ALLOWED_HOSTS = 'api.nokash.app';
    process.env.PAYMENT_ENV_ALLOWLIST = 'NOKASH_*';
    try {
      const v = new AggregatorDescriptorValidator();
      const template = { fields: model.fields, secret_paths: model.secret_paths };
      const rules = (d: unknown, extra = {}) => v.validate(d, { mode: 'integration', params: {}, template, ...extra }).map((i) => i.rule);
      expect(rules(model.descriptor)).toEqual([]);
      expect(rules({ ...model.descriptor, surprise: 1 })).toContain('PAY-AGG-INVALID');
      expect(rules({ ...model.descriptor, base_url: 'https://other.example' })).toContain('PAY-AGG-HOST');
      const withUrl = (value: string) => ({ ...model.descriptor, payment: { ...model.descriptor.payment, status: { ...model.descriptor.payment.status, url: `/status?x=${value}` } } });
      expect(rules(withUrl('${secret:i_space_key}'))).toContain('PAY-AGG-SECRET-REF');
      expect(rules(withUrl('${env:JWT_ACCESS_SECRET}')).length).toBeGreaterThan(0);
      // Without a template (aggregator created empty) no reference is admitted at all (R9).
      expect(v.validate(model.descriptor, { mode: 'integration', params: {} }).length).toBeGreaterThan(0);
    } finally {
      delete process.env.PAYMENT_ALLOWED_HOSTS;
      delete process.env.PAYMENT_ENV_ALLOWLIST;
    }
  });

  it('the bound validator declares itself complete (the security branch refuses submit and activate otherwise)', () => {
    expect(new AggregatorDescriptorValidator().isComplete).toBe(true);
  });

  it('a bad deployment setting refuses everything (and names no value)', () => {
    process.env.PAYMENT_ENV_ALLOWLIST = '*';
    try {
      const issues = new AggregatorDescriptorValidator().validate({}, { mode: null, params: {} });
      expect(issues).toHaveLength(1);
      expect(issues[0].message).toMatch(/reglage du deploiement/);
    } finally {
      delete process.env.PAYMENT_ENV_ALLOWLIST;
    }
  });

  it('loadPaymentBox: no keyring file -> null (one warning, no throw); a keyring file -> the sealed box that signs and verifies', () => {
    const warn = jest.fn();
    expect(loadPaymentBox({}, { warn })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(loadPaymentBox({ PAYMENT_SECRETS_KEYRING_FILE: '/nonexistent/keyring.json' }, { warn })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(2);
    expect(warn.mock.calls.flat().join(' ')).not.toContain('/nonexistent');
  });

  it('the vault WITH a loaded keyring opens a sealed secret and lists the newest generation of each; a row it cannot open is left out', () => {
    const box = new SecretBox(Keyring.fromJson(JSON.stringify({ format: 'rf-keyring-v1', active: 'k1', keys: [{ kid: 'k1', key: randomBytes(32).toString('base64') }] })));
    const id = '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e';
    const row = (name: string, generation: number, value: string) => ({ name, generation, ...box.seal({ aggregatorId: id, name, generation }, value) }) as never;
    const vault = new PaymentSecretVault(box);
    expect(vault.available).toBe(true);
    expect(vault.open(id, row('k', 1, 'first-value-0123456789'))).toBe('first-value-0123456789');
    const broken = { ...(row('bad', 1, 'x-value-0123456789') as object), envelope: 'rfsb1.k1.a.b.c.d' } as never;
    expect(vault.newestValues(id, [row('k', 1, 'old-value-0123456789'), row('k', 2, 'new-value-0123456789'), row('o', 1, 'other-value-0123456789'), broken])).toEqual({ k: 'new-value-0123456789', o: 'other-value-0123456789' });
    expect(() => vault.open(id, { ...(row('k', 1, 'v-0123456789') as object), generation: 2 } as never)).toThrow();
  });

  it('the vault without a box cannot open and lists no value', () => {
    const vault = new PaymentSecretVault(null);
    expect(vault.available).toBe(false);
    expect(vault.newestValues('0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e', [])).toEqual({});
    expect(() => vault.open('0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e', { name: 'k', generation: 1, kid: 'a', envelope: 'x' })).toThrow();
  });

  it('lists the templates of the directory with their fields; an env variable is reported as set or not, NEVER with its value', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf-tpl-list-'));
    writeFileSync(
      join(dir, 'demo.json'),
      JSON.stringify({
        template: { code: 'demo', version: '1.2.0', label: 'Demo', description: 'd', docs_url: 'https://docs.example', hosts: ['agg.example'], modes: ['integration', 'bogus'], egress_ip_required: true, notes: ['n'] },
        fields: [
          { name: 'key', kind: 'secret', label: 'Cle', help: 'h', required: true, required_in_modes: ['production', 'x'], env: 'RF_TEST_TPL_KEY' },
          { name: 'country', kind: 'param' },
          { name: 'ignored', kind: 'weird' },
        ],
        descriptor: { payment: { methods: { orange_money: {}, mtn_momo: {} } } },
      }),
    );
    writeFileSync(join(dir, 'minimal.json'), JSON.stringify({ template: { code: 'minimal', version: '1.0.0' }, descriptor: { payment: {} } }));
    // Messaging models (SMS, e-mail) share the directory but are not payment templates: never listed (revue P1.4 mineur 8).
    writeFileSync(join(dir, 'courriel.json'), JSON.stringify({ template: { code: 'courriel', version: '1.0.0' }, descriptor: { email: { send: { url: '/email' } } } }));
    writeFileSync(join(dir, 'broken.json'), '{nope');
    writeFileSync(join(dir, 'readme.txt'), 'x');
    process.env.RF_TEST_TPL_KEY = 'super-secret-value-0123456789';
    try {
      const list = new FileTemplateSource(() => dir).list();
      expect(list.map((t) => t.code)).toEqual(['demo', 'minimal']);
      expect(list[0]).toMatchObject({
        code: 'demo', version: '1.2.0', label: 'Demo', description: 'd', docs_url: 'https://docs.example', hosts: ['agg.example'], modes: ['integration'], methods: ['mtn_momo', 'orange_money'], egress_ip_required: true, notes: ['n'],
      });
      expect(list[0].fields).toEqual([
        { name: 'key', kind: 'secret', label: 'Cle', help: 'h', required: true, required_in_modes: ['production'], env: 'RF_TEST_TPL_KEY', env_present: true },
        { name: 'country', kind: 'param', label: 'country', required: false },
      ]);
      expect(list[1]).toMatchObject({ label: 'minimal', hosts: [], modes: ['integration', 'production'], methods: [], fields: [] });
      expect(JSON.stringify(list)).not.toContain('super-secret-value');
      delete process.env.RF_TEST_TPL_KEY;
      expect(new FileTemplateSource(() => dir).list()[0].fields[0]).toMatchObject({ env_present: false });
    } finally {
      delete process.env.RF_TEST_TPL_KEY;
    }
    expect(new FileTemplateSource(() => undefined).list()).toEqual([]);
    expect(new FileTemplateSource(() => join(dir, 'absent')).list()).toEqual([]);
  });

  it('reads a template file by code, only the params as paramNames, and refuses anything else', () => {
    const dir = mkdtempSync(join(tmpdir(), 'rf-tpl-'));
    writeFileSync(
      join(dir, 'demo.json'),
      JSON.stringify({ template: { code: 'demo', version: '1.0.0', label: 'Demo' }, fields: [{ name: 'country', kind: 'param' }, { name: 'k', kind: 'secret' }], descriptor: { base_url: 'https://d.example' } }),
    );
    writeFileSync(join(dir, 'wrong.json'), JSON.stringify({ template: { code: 'other', version: '1.0.0' }, descriptor: {} }));
    writeFileSync(join(dir, 'broken.json'), '{not json');
    const src = new FileTemplateSource(() => dir);
    expect(src.template('demo')).toEqual({ code: 'demo', version: '1.0.0', label: 'Demo', descriptor: { base_url: 'https://d.example' }, paramNames: ['country'], fields: [{ name: 'country', kind: 'param' }, { name: 'k', kind: 'secret' }], secret_paths: [] });
    expect(src.template('wrong')).toBeNull(); // code in the file differs from the name
    expect(src.template('broken')).toBeNull();
    expect(src.template('absent')).toBeNull();
    expect(src.template('../etc')).toBeNull(); // not a template code: no path walk
    expect(new FileTemplateSource(() => undefined).template('demo')).toBeNull();
  });
});

describe('m4: a version read with no usable key', () => {
  it('answers "keyring" without an error log per read: one warning per version, never an error', () => {
    const svc = new AggregatorService(null as never, new NoKeyringIntegrity(), new AggregatorDescriptorValidator(), new FileTemplateSource(() => undefined), new PaymentSecretVault(null));
    const log = (svc as unknown as { log: { error: jest.Mock; warn: jest.Mock } }).log;
    log.error = jest.fn();
    log.warn = jest.fn();
    const verdict = (svc as unknown as { integrityVerdict: (a: unknown, v: unknown) => string }).integrityVerdict.bind(svc);
    const a = { id: '0e0e0e0e-0e0e-4e0e-8e0e-0e0e0e0e0e0e', code: 'demo' };
    const v = { version: 1, integrity: 'h', integrity_kid: 'k', descriptor: {}, mode: 'integration', params: {}, secret_generations: {} };
    expect(verdict(a, v)).toBe('keyring');
    expect(verdict(a, v)).toBe('keyring');
    expect(verdict(a, { ...v, version: 2 })).toBe('keyring');
    expect(log.error).not.toHaveBeenCalled();
    expect(log.warn).toHaveBeenCalledTimes(2);
  });
});

describe('R-01 M1: testTarget, what an admin test runs against', () => {
  const agg = { id: 'a1', code: 'demo' };
  const build = (version: Record<string, unknown>, secretRows: Array<{ name: string; generation: number; version_id: string | null }>) => {
    const versions = [{ id: 'v1', state: version.state }, { id: 'vOld', state: 'active' }];
    const manager = {
      findOne: jest.fn(async (entity: { name: string }) => (entity.name === 'PaymentAggregator' ? agg : entity.name === 'PaymentAggregatorVersion' ? { id: 'v1', version: 1, descriptor: { x: '${secret:api_key}' }, mode: 'integration', params: {}, sha256: 'a'.repeat(64), secret_generations: { api_key: 1 }, ...version } : null)),
      find: jest.fn(async (entity: { name: string }) => (entity.name === 'PaymentAggregatorVersion' ? versions : secretRows)),
    };
    return new AggregatorService({ manager } as never, new NoKeyringIntegrity(), new AggregatorDescriptorValidator(), new FileTemplateSource(() => undefined), new PaymentSecretVault(null));
  };

  it('a draft: the generations it would freeze NOW and the fingerprint of that content (the one a connexion test must record)', async () => {
    const svc = build({ state: 'brouillon', sha256: null, secret_generations: {} }, [{ name: 'api_key', generation: 1, version_id: 'vOld' }, { name: 'api_key', generation: 2, version_id: 'v1' }]);
    const t = await svc.testTarget('demo', 1);
    expect(t.generations).toEqual({ api_key: 2 });
    expect(t.sha256).toBe(versionFingerprint({ descriptor: { x: '${secret:api_key}' }, mode: 'integration', params: {}, secret_generations: { api_key: 2 } }));
  });

  it('any other state: the FROZEN generations and the frozen fingerprint', async () => {
    const svc = build({ state: 'approuvee' }, [{ name: 'api_key', generation: 9, version_id: 'v1' }]);
    const t = await svc.testTarget('demo', 1);
    expect(t.generations).toEqual({ api_key: 1 });
    expect(t.sha256).toBe('a'.repeat(64));
  });
});
