/**
 * Pure rules of the studio security fixes (MP-PARC-05): explicit roles (C-01), health content of a pack (C-02),
 * RFC 6902 diff of an edit, replayable and bounded (C-04, SEC-PARC-16).
 */
import { AuthUser } from '../common/auth';
import { PackDoc, ParamObject } from '../params/engine/types';
import { applyJsonPatch, boundedPatch, contentHash, holdsRoleExplicitly, isHealthObject, jsonPatch, touchesHealthContent } from './studio-guards';

const user = (roles: string[]): AuthUser => ({ id: 'u', phone: '+237690000000', platform_roles: roles });
const doc = (objects: unknown[]): PackDoc => ({ pack: 'org.a', version: '1.0.0', level: 'org', objects: objects as ParamObject[] });

describe('holdsRoleExplicitly (C-01)', () => {
  it('platform_admin never holds an expert role it was not given', () => {
    expect(holdsRoleExplicitly(user(['platform_admin']), 'referent_sanitaire')).toBe(false);
    expect(holdsRoleExplicitly(user(['platform_admin', 'referent_sanitaire']), 'referent_sanitaire')).toBe(true);
    expect(holdsRoleExplicitly(user(['referent_sanitaire']), 'referent_sanitaire')).toBe(true);
    expect(holdsRoleExplicitly(undefined, 'referent_sanitaire')).toBe(false);
  });
});

describe('isHealthObject (C-02)', () => {
  it.each([
    [{ kind: 'vaccination_protocol', code: 'p' }, true],
    [{ kind: 'disease', code: 'd' }, true],
    [{ kind: 'stock_item', code: 's', category: 'medicament' }, true],
    [{ kind: 'stock_item', code: 's', category: 'vaccin' }, true],
    [{ kind: 'stock_item', code: 's', category: 'aliment' }, false],
    [{ kind: 'task_template', code: 't', steps: [{ withdrawal_meat_days: 3 }] }, true],
    [{ kind: 'task_template', code: 't', antimicrobial: 'x' }, true],
    [{ kind: 'task_template', code: 't', meta: { health_steps: [] } }, true],
    [{ kind: 'message_template', code: 'm', text: 'dose' }, false],
    [null, false],
    [[1], false],
    ['x', false],
  ])('%j -> %s', (o, expected) => expect(isHealthObject(o)).toBe(expected));
});

describe('touchesHealthContent (C-02)', () => {
  const proto = { kind: 'vaccination_protocol', code: 'p', steps: [{ code: 's1', offset_days: 7 }] };
  const sms = { kind: 'message_template', code: 'm', lang: 'fr', text: 'Bonjour' };
  it('adding, changing or removing a health object touches health content', () => {
    expect(touchesHealthContent(null, doc([proto]))).toBe(true);
    expect(touchesHealthContent(doc([proto]), doc([{ ...proto, steps: [{ code: 's1', offset_days: 8 }] }]))).toBe(true);
    expect(touchesHealthContent(doc([proto, sms]), doc([sms]))).toBe(true);
  });
  it('a pack whose health objects are unchanged does not', () => {
    expect(touchesHealthContent(doc([proto, sms]), doc([proto, { ...sms, text: 'Salut' }]))).toBe(false);
    expect(touchesHealthContent(null, doc([sms]))).toBe(false);
    expect(touchesHealthContent(doc([proto]), doc([proto]))).toBe(false);
  });
  it('a malformed draft (objects not an array, null entries) never throws', () => {
    expect(touchesHealthContent(doc([proto]), { ...doc([]), objects: 'x' as unknown as ParamObject[] })).toBe(true);
    expect(touchesHealthContent(null, doc([null]))).toBe(false);
  });
});

describe('jsonPatch / applyJsonPatch (C-04, RFC 6902)', () => {
  const cases: Array<[string, unknown, unknown]> = [
    ['equal', { a: 1 }, { a: 1 }],
    ['key added, removed, replaced', { a: 1, b: 2 }, { a: 3, c: 4 }],
    ['nested', { o: { x: [1, 2, 3] } }, { o: { x: [1, 5] } }],
    ['array grows', [1], [1, 2, 3]],
    ['keys with / and ~', { 'a/b': 1, 'c~d': 2 }, { 'a/b': 2, 'c~d': 3 }],
    ['type change', { a: [1] }, { a: { b: 1 } }],
    ['root replaced', 1, 'x'],
    ['objects of a pack', doc([{ kind: 'k', code: 'a' }]), doc([{ kind: 'k', code: 'a', v: 1 }, { kind: 'k', code: 'b' }])],
  ];
  it.each(cases)('%s: the patch replays [before] into [after]', (_n, before, after) => {
    expect(applyJsonPatch(before, jsonPatch(before, after))).toEqual(after);
  });
  it('escapes pointers and leaves the input untouched', () => {
    const before = { 'a/b': 1 };
    expect(jsonPatch(before, { 'a/b': 2 })).toEqual([{ op: 'replace', path: '/a~1b', value: 2 }]);
    applyJsonPatch(before, [{ op: 'replace', path: '/a~1b', value: 3 }]);
    expect(before).toEqual({ 'a/b': 1 });
  });
  it('refuses a patch that removes the root or walks a missing path', () => {
    expect(() => applyJsonPatch({}, [{ op: 'remove', path: '' }])).toThrow('racine');
    expect(() => applyJsonPatch({}, [{ op: 'add', path: '/a/b', value: 1 }])).toThrow('chemin introuvable');
  });
  it('replace inside an array', () => {
    expect(applyJsonPatch([1, 2], [{ op: 'replace', path: '/1', value: 9 }])).toEqual([1, 9]);
  });
});

describe('boundedPatch (SEC-PARC-16: 64 Kio)', () => {
  it('keeps the patch under the bound, its size only beyond', () => {
    expect(boundedPatch({ a: 1 }, { a: 2 })).toEqual({ patch: [{ op: 'replace', path: '/a', value: 2 }] });
    const big = 'x'.repeat(70 * 1024);
    const r = boundedPatch({ a: 1 }, { a: big });
    expect(r).toMatchObject({ patch_omitted: true });
    expect((r as { patch_bytes: number }).patch_bytes).toBeGreaterThan(64 * 1024);
  });
});

describe('contentHash', () => {
  it('is the SHA-256 of the canonical JSON (key order does not matter)', () => {
    expect(contentHash({ b: 1, a: 2 })).toBe(contentHash({ a: 2, b: 1 }));
    expect(contentHash(undefined)).toMatch(/^[a-f0-9]{64}$/);
  });
});
