import { forbiddenKeyPaths } from './forbidden-keys';
import { ForbiddenKeysPipe } from './forbidden-keys.pipe';

describe('forbiddenKeyPaths', () => {
  it('finds own keys at any depth, in objects and lists, with their path', () => {
    const v = JSON.parse('{"a":{"__proto__":{"x":1}},"b":[{"c":{"constructor":1}},{"prototype":2}],"ok":{"d":[1,2]}}');
    expect(forbiddenKeyPaths(v).sort()).toEqual(['a.__proto__', 'b.0.c.constructor', 'b.1.prototype']);
  });
  it('is empty for plain data, scalars and null', () => {
    expect(forbiddenKeyPaths({ a: { b: [1, 'x', null] } })).toEqual([]);
    expect(forbiddenKeyPaths(null)).toEqual([]);
    expect(forbiddenKeyPaths('constructor')).toEqual([]);
    expect(forbiddenKeyPaths(undefined)).toEqual([]);
  });
  it('does not overflow the call stack on a very deep body', () => {
    let v: unknown = JSON.parse('{"constructor":1}');
    for (let i = 0; i < 200000; i++) v = { n: v };
    expect(forbiddenKeyPaths(v)).toHaveLength(1);
  });
});

describe('ForbiddenKeysPipe', () => {
  const pipe = new ForbiddenKeysPipe();
  it('refuses a body or a query with a forbidden key (422 VALIDATION_ERROR, field = path)', () => {
    for (const type of ['body', 'query'] as const) {
      expect(() => pipe.transform(JSON.parse('{"a":{"constructor":{}}}'), { type })).toThrow(expect.objectContaining({ code: 'VALIDATION_ERROR', extra: { fields: { 'a.constructor': 'clé interdite' } } }));
    }
  });
  it('lets through clean values, and params and custom arguments untouched', () => {
    const body = { a: 1 };
    expect(pipe.transform(body, { type: 'body' })).toBe(body);
    expect(pipe.transform(JSON.parse('{"constructor":1}'), { type: 'param' })).toEqual(JSON.parse('{"constructor":1}'));
  });
});
