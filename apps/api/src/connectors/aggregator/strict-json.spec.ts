/**
 * I-03 (ADR-017 D8 X2, N13) : analyseur unique des rappels signes, 100 % des branches.
 */
import { keepFields, nodeAt, nodeText, nodeValue, parseStrictJson, STRICT_JSON_MAX_DEPTH, StrictJsonError } from './strict-json';

const code = (f: () => unknown) => {
  try {
    f();
  } catch (e) {
    return (e as StrictJsonError).code;
  }
  return 'ok';
};

describe('parseStrictJson : grammaire stricte', () => {
  it('valeurs, litteraux, echappements', () => {
    const root = parseStrictJson(Buffer.from(' {"a":"x\\"\\\\\\/\\b\\f\\n\\r\\t\\u00e9","n":5000,"f":5000.0,"e":-1.5E+3,"t":true,"u":false,"z":null,"arr":[],"o":{},"l":[1,{"k":"v"}]} '));
    expect(nodeText(nodeAt(root, 'a'))).toBe('x"\\/\b\f\n\r\té');
    expect(nodeText(nodeAt(root, 'n'))).toBe('5000');
    expect(nodeText(nodeAt(root, 'f'))).toBe('5000.0');
    expect(nodeText(nodeAt(root, 'e'))).toBe('-1.5E+3');
    expect([nodeText(nodeAt(root, 't')), nodeText(nodeAt(root, 'u')), nodeText(nodeAt(root, 'z'))]).toEqual(['true', 'false', undefined]);
    expect(nodeText(nodeAt(root, 'arr'))).toBe('[]');
    expect(nodeText(nodeAt(root, 'o'))).toBe('{}');
    expect(nodeText(nodeAt(root, 'l.1.k'))).toBe('v');
    expect(nodeText(nodeAt(root, 'l'))).toBe('[1,{"k":"v"}]');
  });

  it('chemins absents, index invalides, scalaires traverses, chemin vide', () => {
    const root = parseStrictJson('{"a":[1,2],"s":"x"}');
    expect(nodeAt(root, 'a.2')).toBeUndefined();
    expect(nodeAt(root, 'a.01')).toBeUndefined();
    expect(nodeAt(root, 'a.x')).toBeUndefined();
    expect(nodeAt(root, 's.x')).toBeUndefined();
    expect(nodeAt(root, 'b.c')).toBeUndefined();
    expect(nodeAt(root, undefined)).toBeUndefined();
    expect(nodeText(undefined)).toBeUndefined();
  });

  it('cle en double refusee a toute profondeur, comparee apres decodage des echappements', () => {
    expect(code(() => parseStrictJson('{"status":"FAILED","status":"SUCCESS"}'))).toBe('duplicate_key');
    expect(code(() => parseStrictJson('{"status":"FAILED","st\\u0061tus":"SUCCESS"}'))).toBe('duplicate_key');
    expect(code(() => parseStrictJson('{"d":[{"x":1,"x":2}]}'))).toBe('duplicate_key');
    expect(code(() => parseStrictJson('{"a":{"x":1},"b":{"x":1}}'))).toBe('ok');
  });

  it('erreurs de syntaxe', () => {
    for (const bad of ['', '{', '{"a"}', '{"a":1,}', '{"a":1 "b":2}', '[1,]', '[1 2]', '{a:1}', '"x', '"\\x"', '"\\u12G4"', '"a\u0001"', '01', '1.', '-', 'tru', '{"a":1} x', 'NaN'])
      expect(code(() => parseStrictJson(bad))).toBe('syntax');
  });

  it('profondeur bornee', () => {
    expect(code(() => parseStrictJson('['.repeat(STRICT_JSON_MAX_DEPTH + 2) + ']'.repeat(STRICT_JSON_MAX_DEPTH + 2)))).toBe('depth');
    expect(code(() => parseStrictJson('['.repeat(STRICT_JSON_MAX_DEPTH) + ']'.repeat(STRICT_JSON_MAX_DEPTH)))).toBe('ok');
  });

  it('UTF-8 invalide refuse ; le message ne cite jamais le corps', () => {
    expect(code(() => parseStrictJson(Buffer.from([0x7b, 0x22, 0xff, 0x22, 0x3a, 0x31, 0x7d])))).toBe('encoding');
    const e = (() => {
      try {
        parseStrictJson('{"nom":"Helene","nom":"x"}');
      } catch (err) {
        return err as Error;
      }
    })();
    expect(e?.message).not.toContain('Helene');
  });
});

describe('nodeValue et keepFields (N13)', () => {
  const root = parseStrictJson('{"id":"T1","amount":200,"orderId":"o","status":"SUCCESS","user_name":"Helene","phone":"2376","d":{"x":[true,null],"y":2},"__proto__":{"p":1}}');

  it('valeur simple sans prototype', () => {
    const v = nodeValue(root) as Record<string, unknown>;
    expect(v.amount).toBe(200);
    expect(Object.getPrototypeOf(v)).toBeNull();
    expect(({} as Record<string, unknown>).p).toBeUndefined();
    expect(nodeValue(undefined)).toBeUndefined();
  });

  it('seuls les champs listes sont gardes, chemins imbriques compris ; liste absente : rien', () => {
    expect(keepFields(root, ['id', 'orderId', 'status', 'amount', 'absent'])).toEqual({ id: 'T1', orderId: 'o', status: 'SUCCESS', amount: 200 });
    expect(keepFields(root, ['d.x', 'd.y'])).toEqual({ d: { x: [true, null], y: 2 } });
    expect(keepFields(root, ['d', 'd.y'])).toEqual({ d: { x: [true, null], y: 2 } });
    expect(keepFields(root, ['id', 'id.z'])).toEqual({ id: 'T1' });
    expect(keepFields(root, undefined)).toEqual({});
    // A path through __proto__, constructor or prototype is refused (the validator refuses it too): nothing is kept, nothing polluted.
    const kept = keepFields(root, ['__proto__']);
    expect(Object.keys(kept)).toEqual([]);
    expect(Object.hasOwn(kept, '__proto__')).toBe(false);
    expect(JSON.stringify(keepFields(root, ['id', 'status']))).not.toMatch(/Helene|2376/);
  });

  it('chemins imbriques construits sous des objets existants', () => {
    expect(keepFields(parseStrictJson('{"a":1,"x":{"y":2,"z":3}}'), ['a', 'x.y', 'x.z'])).toEqual({ a: 1, x: { y: 2, z: 3 } });
  });
});
