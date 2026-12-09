/** Verificateur minimal de forme JSON Schema (required, additionalProperties false, const, enum, pattern, minLength/maxLength, minimum/maximum, $ref, oneOf/anyOf, allOf, if/then/else, not, items). */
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
  if (typeof value === 'string') {
    if (typeof s.minLength === 'number' && [...value].length < s.minLength) errs.push(`${path}: plus court que minLength ${s.minLength}`);
    if (typeof s.maxLength === 'number' && [...value].length > s.maxLength) errs.push(`${path}: plus long que maxLength ${s.maxLength}`);
  }
  if (typeof value === 'number') {
    if (typeof s.minimum === 'number' && value < s.minimum) errs.push(`${path}: inferieur a minimum ${s.minimum}`);
    if (typeof s.maximum === 'number' && value > s.maximum) errs.push(`${path}: superieur a maximum ${s.maximum}`);
  }
  if (Array.isArray(s.allOf)) {
    for (const sub of s.allOf as Json[]) {
      const cond = sub.if as Json | undefined;
      if (cond) {
        // if / then / else : la branche choisie par la condition doit tenir
        const matches = checkShape(root, cond, value, path).length === 0;
        const branch = (matches ? sub.then : sub.else) as Json | undefined;
        if (branch) errs.push(...checkShape(root, branch, value, path));
      } else errs.push(...checkShape(root, sub, value, path));
    }
  }
  if (s.not && typeof s.not === 'object' && checkShape(root, s.not as Json, value, path).length === 0) errs.push(`${path}: correspond a un schema interdit (not)`);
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
