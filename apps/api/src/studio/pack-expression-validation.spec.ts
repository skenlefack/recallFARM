/**
 * Studio : longueur maximale du source d'une expression (Q-PAR-WF-03, EXPRESSIONS.md « Budget ») signalee a la saisie,
 * pour chaque emplacement d'expression d'un pack (kpi, regle d'alerte, formulaire, garde de workflow).
 */
import { PackDoc } from '../params/engine/types';
import { EXPRESSION_PROPERTIES, validatePack } from './pack-validation';

const doc = (objects: unknown[]): PackDoc => ({ pack: 'global.test', version: '1.0.0', level: 'global', objects } as unknown as PackDoc);
const errorsOf = (d: PackDoc) => validatePack(d, { code: d.pack, level: 'global' }, (x) => [x], []).errors;

describe('checkExpr — source length (Q-PAR-WF-03)', () => {
  const atLimit = `size([${Array(494).fill('1').join(',')}]) >= 0`;
  const over = `${atLimit} `;

  it('accepts 1 000 code units and refuses 1 001 with a budget message, in every expression slot', () => {
    expect(atLimit.length).toBe(1000);
    const objects = (e: string) => [
      { kind: 'kpi', code: 'k', expr: e },
      { kind: 'alert_rule', code: 'a', when: e },
      { kind: 'form', code: 'f', applies_to: 'batch', fields: [{ code: 'c', type: 'computed', expr: e }] },
    ];
    expect(errorsOf(doc(objects(atLimit)))).toEqual([]);
    const message = 'expression trop longue (budget) : 1001 caractères, 1000 au plus';
    expect(errorsOf(doc(objects(over)))).toEqual([
      { path: 'objects[0].expr', message },
      { path: 'objects[1].when', message },
      { path: 'objects[2].fields[0].expr', message },
    ]);
  });

  it('counts UTF-16 code units: an emoji counts for 2', () => {
    const emoji = `'${'\u{1F600}'.repeat(496)}x' != ''`; // 505 code points, 1 001 code units
    expect(errorsOf(doc([{ kind: 'kpi', code: 'k', expr: emoji }]))).toEqual([
      { path: 'objects[0].expr', message: 'expression trop longue (budget) : 1001 caractères, 1000 au plus' },
    ]);
  });

  it('a workflow guard over the limit is refused too', () => {
    const wf = { kind: 'workflow', code: 'w', states: ['a', 'b'], initial: 'a', final: ['b'], transitions: [{ code: 't', from: ['a'], to: 'b', guard: over }] };
    expect(errorsOf(doc([wf]))).toContainEqual({ path: 'objects[0].transitions[0].guard', message: 'expression trop longue (budget) : 1001 caractères, 1000 au plus' });
  });
});

describe('checkExpr — warn (Q-PAR-WF-05 e)', () => {
  it('checks `warn` like `when` and `expr`: length, syntax and functions', () => {
    const over = `size([${Array(494).fill('1').join(',')}]) >= 0 `;
    const rule = (warn: unknown) => doc([{ kind: 'alert_rule', code: 'a', when: 'true', warn }]);
    expect(errorsOf(rule('reading.value > 31'))).toEqual([]);
    expect(errorsOf(rule(over))).toEqual([{ path: 'objects[0].warn', message: 'expression trop longue (budget) : 1001 caractères, 1000 au plus' }]);
    expect(errorsOf(rule('inconnue(1)'))).toEqual([{ path: 'objects[0].warn', message: 'fonction inconnue : inconnue' }]);
    expect(errorsOf(rule('1 +'))).toEqual([expect.objectContaining({ path: 'objects[0].warn' })]);
    expect(errorsOf(rule(3))).toEqual([{ path: 'objects[0].warn', message: 'expression attendue (chaîne)' }]);
  });
});

describe('EXPRESSION_PROPERTIES (contrat des reglages de ferme, ADR-015)', () => {
  it('is exactly the list of the contract, and each of them is checked by the studio', () => {
    expect(EXPRESSION_PROPERTIES).toEqual(['when', 'warn', 'expr', 'guard', 'visible_if', 'required_if']);
  });
});
