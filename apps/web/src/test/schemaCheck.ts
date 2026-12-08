/** Verificateur minimal de forme JSON Schema (required, additionalProperties false, const, enum, pattern, $ref, oneOf/anyOf, items). */
export type Json = { [k: string]: unknown };

export function checkShape(root: Json, schema: Json, value: unknown, path = '$'): string[] {
  const s = schema.$ref ? resolve(root, String(schema.$ref)) : schema;
  const errs: string[] = [];
  const alts = (s.oneOf ?? s.anyOf) as Json[] | undefined;
  if (alts) {
    const results = alts.map((a) => checkShape(root, a, value, path));
    return results.some((r) => r.length === 0) ? [] : [`${path}: aucune alternative ne convient (${results.map((r) => r[0]).join(' | ')})`];
  }
  if ('const' in s && JSON.stringify(s.const) !== JSON.stringify(value)) errs.push(`${path}: const ${JSON.stringify(s.const)}, recu ${JSON.stringify(value)}`);
  if (Array.isArray(s.enum) && !s.enum.includes(value)) errs.push(`${path}: hors enum ${JSON.stringify(s.enum)}`);
  const types = ([] as unknown[]).concat(s.type ?? []);
  if (types.length) {
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value === 'number' && Number.isInteger(value) ? 'integer' : typeof value;
    const ok = types.some((t) => t === actual || (t === 'number' && typeof value === 'number') || (t === 'integer' && actual === 'integer'));
    if (!ok) return [`${path}: type ${actual}, attendu ${types.join('|')}`];
  }
  if (typeof value === 'string' && typeof s.pattern === 'string' && !new RegExp(s.pattern).test(value)) errs.push(`${path}: ne respecte pas ${s.pattern}`);
  if (Array.isArray(value) && s.items) value.forEach((v, i) => errs.push(...checkShape(root, s.items as Json, v, `${path}[${i}]`)));
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    const obj = value as Json;
    const props = (s.properties ?? {}) as Record<string, Json>;
    for (const r of (s.required ?? []) as string[]) if (!(r in obj)) errs.push(`${path}: champ requis absent « ${r} »`);
    for (const [k, v] of Object.entries(obj)) {
      if (props[k]) errs.push(...checkShape(root, props[k], v, `${path}.${k}`));
      else if (s.additionalProperties === false) errs.push(`${path}: champ inconnu « ${k} »`);
      else if (s.additionalProperties && typeof s.additionalProperties === 'object') errs.push(...checkShape(root, s.additionalProperties as Json, v, `${path}.${k}`));
    }
  }
  return errs;
}

function resolve(root: Json, ref: string): Json {
  let cur: unknown = root;
  for (const part of ref.replace(/^#\//, '').split('/')) cur = (cur as Json)[part];
  return cur as Json;
}
