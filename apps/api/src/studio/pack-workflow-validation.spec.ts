/**
 * Studio validation of `workflow` objects (ENGINES.md §7.6, EF-PAR-08): unknown states, orphan transitions, missing
 * initial state, errors of the resolved workflow, guards, root `guard`, unknown keys, bypass of a guarded transition,
 * and the warnings (level, unreachable states, no way out). validatePack never throws (revue v8-workflows M1).
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { loadPacksFromDir, loadVectors } from '../params/engine/packs-loader';
import { resolvePacks } from '../params/engine/resolution';
import { PackDoc, ParamObject } from '../params/engine/types';
import { resolvableDoc, validatePack, workflowIssues } from './pack-validation';

const v = loadVectors('workflows');
const pension = v.workflows.pension as ParamObject;
const example = JSON.parse(readFileSync(resolve(__dirname, '../../../../packages/params/examples/global.workflows_exemple.json'), 'utf8')) as PackDoc;
/** Global pack of the vector: sejour_pension with transitions in ajout_seulement and transitions.guard locked. */
const additive = (v.resolution as Array<{ packs: PackDoc[] }>)[0].packs[0];

const pack = (level: PackDoc['level'], objects: unknown[], code = `${level}.wf_test`): PackDoc => ({ pack: code, version: '1.0.0', level, objects: objects as ParamObject[] });
const issues = (doc: PackDoc, upper: PackDoc[] = []) => workflowIssues(doc, resolvePacks([...upper, doc]), resolvePacks(upper));
const paths = (l: Array<{ path: string }>) => l.map((e) => e.path);
const caninPack = () => loadPacksFromDir().find((p) => p.pack === 'filiere.canin') as PackDoc;
/** Index of the earlier-form workflow in filiere.canin, looked up by its code (never hard-coded). */
const legacyIndex = (d: PackDoc) => d.objects.findIndex((o) => o?.kind === 'workflow' && o.code === 'boarding_admission');

describe('workflowIssues — errors', () => {
  it('a valid global workflow: no error, no warning', () => {
    expect(issues(pack('global', [pension]))).toEqual({ errors: [], warnings: [] });
  });

  it('the example pack (packages/params/examples) is valid, without warning', () => {
    expect(issues(example)).toEqual({ errors: [], warnings: [] });
    expect(validatePack(example, { code: example.pack, level: 'global' }, (d) => [d], [])).toEqual({ errors: [], warnings: [] });
  });

  it('the engine errors are reported under objects[i] with a French message (unknown states, orphan transitions, initial absent)', () => {
    const wf = { ...pension, initial: 'z', transitions: [{ code: 't', from: ['perdu'], to: 'nulle_part' }] };
    const r = issues(pack('global', [{ kind: 'kpi', code: 'k', expr: '1' }, wf]));
    expect(r.errors).toEqual([
      { path: 'objects[1].initial', message: 'état initial inconnu' },
      { path: 'objects[1].transitions[0].from[0]', message: 'état de départ inconnu (transition orpheline)' },
      { path: 'objects[1].transitions[0].to', message: "état d'arrivée inconnu (transition orpheline)" },
    ]);
    expect(r.warnings).toEqual([]);
  });

  it('the earlier form of filiere.canin (1.0.0 and 1.1.0, published, immutable) is refused in a new draft, with the level warning', () => {
    const canin = caninPack();
    const i = legacyIndex(canin);
    expect(i).toBeGreaterThanOrEqual(0);
    const r = workflowIssues(canin, null);
    expect(r.errors).toEqual([
      { path: `objects[${i}].initial`, message: 'état initial obligatoire' },
      { path: `objects[${i}].final`, message: "liste d'au moins un état final attendue" },
      { path: `objects[${i}].transitions`, message: 'liste de 0 à 200 transitions attendue' },
      { path: `objects[${i}].guard`, message: 'garde à la racine ignorée par le moteur : la porter par une transition (transitions[].guard)' },
    ]);
    expect(paths(r.warnings)).toEqual(['level']);
    expect(r.warnings[0].message).toContain('Q-PAR-WF-01');
  });

  it('a new draft of filiere.canin that leaves the earlier form untouched: errors become warnings (ADR-007), a modified one is refused', () => {
    const served = caninPack();
    const i = legacyIndex(served);
    const p = `objects[${i}]`;
    // The draft as the database returns it: same content, other key order (jsonb), next version.
    const draft = JSON.parse(JSON.stringify({ ...served, version: '1.2.0' })) as PackDoc;
    draft.objects[i] = Object.fromEntries(Object.entries(draft.objects[i]).reverse()) as ParamObject;
    const r = workflowIssues(draft, null, null, served);
    expect(r.errors).toEqual([]);
    expect(paths(r.warnings)).toEqual([`${p}.initial`, `${p}.final`, `${p}.transitions`, `${p}.guard`, 'level']);
    expect(r.warnings[0].message).toBe('forme antérieure tolérée (inchangée depuis filiere.canin@1.1.0), à convertir : état initial obligatoire');
    expect(validatePack(draft, { code: 'filiere.canin', level: 'filiere' }, (d) => [d], [{ pack: 'global.core', version: '1.0.0' }], served).errors).toEqual([]);
    // Modified (a state added, or the root guard kept while converting): refused, the root guard included (M4).
    const touched = { ...draft, objects: draft.objects.map((o, j) => (j === i ? { ...o, states: [...(o.states as string[]), 'annule'] } : o)) };
    expect(paths(workflowIssues(touched, null, null, served).errors)).toEqual([`${p}.initial`, `${p}.final`, `${p}.transitions`, `${p}.guard`]);
    const converted = { ...draft, objects: draft.objects.map((o, j) => (j === i ? { ...pension, code: 'boarding_admission', guard: o.guard } : o)) };
    expect(workflowIssues(converted, null, null, served).errors).toEqual([
      { path: `${p}.guard`, message: 'garde à la racine ignorée par le moteur : la porter par une transition (transitions[].guard)' },
    ]);
    // The served version of ANOTHER pack never excuses anything; a served pack without objects neither.
    expect(workflowIssues(draft, null, null, { ...served, pack: 'filiere.autre' }).errors).toHaveLength(4);
    expect(workflowIssues(draft, null, null, { ...served, objects: undefined as unknown as ParamObject[] }).errors).toHaveLength(4);
    // A valid workflow identical to the served one is checked as usual (resolved, graph warnings).
    const g = pack('global', [pension]);
    expect(workflowIssues(g, resolvePacks([g]), null, g)).toEqual({ errors: [], warnings: [] });
  });

  it('a whole-object error has the object path', () => {
    const r = workflowIssues(pack('global', [{ kind: 'workflow', code: 'w', states: 'x', initial: 'a', final: ['a'], transitions: [] }]), null);
    expect(paths(r.errors)).toEqual(['objects[0].states', 'objects[0].initial', 'objects[0].final[0]']);
  });

  it('guards: syntax error, unknown function and non-global callee (M3) are errors; a guard that is not a string is the engine error', () => {
    const wf = {
      ...pension,
      transitions: [
        { code: 'a', from: ['demande'], to: 'admis', guard: 'subject.(' },
        { code: 'b', from: ['demande'], to: 'refuse', guard: 'inconnue(1)' },
        { code: 'c', from: ['admis'], to: 'sorti', guard: 3 },
        'pas un objet',
        { code: 'd', from: ['demande'], to: 'differe', guard: 'subject.s.size() > 0' },
      ],
    };
    const r = issues(pack('global', [wf]));
    expect(r.errors.map((e) => [e.path, e.message.split(' ')[0]])).toEqual([
      ['objects[0].transitions[2].guard', 'garde'],
      ['objects[0].transitions[3]', 'transition'],
      ['objects[0].transitions[0].guard', 'expression'],
      ['objects[0].transitions[1].guard', 'fonction'],
      ['objects[0].transitions[4].guard', 'expression'],
    ]);
    expect(r.errors[4].message).toContain('(syntax)');
  });

  it('entity: a snake_case string when present (null, list, boolean refused: m7)', () => {
    for (const entity of ['Box Stay', null, ['abc'], true, 3]) {
      expect(issues(pack('global', [{ ...pension, entity }])).errors).toEqual([{ path: 'objects[0].entity', message: "type d'entité snake_case attendu" }]);
    }
  });

  it('a guard at the root is an error (ignored by the engine), an unknown root property a warning (M4)', () => {
    const r = issues(pack('global', [{ ...pension, guard: { admis: "subject.rabies_status == 'a_jour'" }, label: 'Pension', libelle: 'x' }]));
    expect(r.errors).toEqual([{ path: 'objects[0].guard', message: 'garde à la racine ignorée par le moteur : la porter par une transition (transitions[].guard)' }]);
    expect(r.warnings).toEqual([
      { path: 'objects[0].label', message: 'propriété inconnue, ignorée par le moteur : label' },
      { path: 'objects[0].libelle', message: 'propriété inconnue, ignorée par le moteur : libelle' },
    ]);
    // On an override too (an organisation adding a root guard believes it protects the state).
    const org = pack('org', [{ kind: 'workflow', code: 'sejour_pension', guard: 'true' }]);
    expect(paths(issues(org, [pack('global', [pension], 'global.wf')]).errors)).toEqual(['objects[0].guard']);
  });

  it('an org override is checked once resolved (its partial object alone is not a workflow)', () => {
    const g = pack('global', [pension], 'global.wf');
    const ok = pack('org', [{ kind: 'workflow', code: 'sejour_pension', transitions: [{ code: 'prolonger', from: ['admis'], to: 'admis', guard: 'true' }] }]);
    expect(issues(ok, [additive])).toEqual({ errors: [], warnings: [] });
    // Without a policy (`libre`) the same org list replaces the global one: every state but the initial one is cut off.
    expect(issues(ok, [g]).warnings).toHaveLength(5);
    const bad = pack('org', [{ kind: 'workflow', code: 'sejour_pension', transitions: [{ code: 'perdre', from: ['admis'], to: 'perdu', guard: 'inconnue()' }] }]);
    expect(issues(bad, [g]).errors).toEqual([
      { path: 'objects[0].transitions[0].guard', message: 'fonction inconnue : inconnue' },
      { path: 'workflow:sejour_pension.transitions[0].to', message: "après résolution : état d'arrivée inconnu (transition orpheline)" },
    ]);
  });

  it('without a resolution (stack in error) only the own object is checked; non-workflow objects and codes are ignored', () => {
    const doc = pack('global', [pension, { kind: 'workflow', code: 3 }, null, { kind: 'form', code: 'f', fields: [] }]);
    expect(workflowIssues(doc, null)).toEqual({ errors: [], warnings: [] });
    expect(workflowIssues({ ...doc, objects: undefined as unknown as ParamObject[] }, null)).toEqual({ errors: [], warnings: [] });
  });
});

describe('validatePack — errors and warnings, never an exception (M1)', () => {
  it('carries the workflow errors and warnings', () => {
    const doc = pack('global', [{ kind: 'workflow', code: 'w', states: ['a', 'b'], final: ['b'], transitions: [] }]);
    expect(validatePack(doc, { code: doc.pack, level: 'global' }, (d) => [d], [])).toEqual({
      errors: [{ path: 'objects[0].initial', message: 'état initial obligatoire' }],
      warnings: [],
    });
    const warned = pack('global', [{ ...pension, note: 'x' }]);
    expect(validatePack(warned, { code: warned.pack, level: 'global' }, (d) => [d], []).warnings).toEqual([{ path: 'objects[0].note', message: 'propriété inconnue, ignorée par le moteur : note' }]);
  });

  it('objects [null] (and other non-objects): one issue each, no exception, in every level', () => {
    for (const level of ['global', 'pays', 'org'] as const) {
      const doc = pack(level, [null, 'x', 3, pension]);
      const upper = pack('global', [{ kind: 'disease', code: 'd' }], 'global.base');
      const stackWith = (d: PackDoc) => (level === 'global' ? [d] : [upper, d]);
      const r = validatePack(doc, { code: doc.pack, level }, stackWith, []);
      expect(r.errors.filter((e) => e.message === 'objet attendu').map((e) => e.path)).toEqual(['objects[0]', 'objects[1]', 'objects[2]']);
    }
  });

  it('a stack that cannot be built is an issue, not an exception', () => {
    const doc = pack('global', [pension]);
    const r = validatePack(doc, { code: doc.pack, level: 'global' }, () => {
      throw new Error('pile');
    }, []);
    expect(r.errors).toEqual([{ path: '', message: 'résolution impossible : pile' }]);
  });

  it('resolvableDoc keeps the plain objects only', () => {
    expect(resolvableDoc(pack('global', [null, 1, [], pension])).objects).toEqual([pension]);
    expect(resolvableDoc({ ...pack('global', []), objects: 'x' as unknown as ParamObject[] }).objects).toEqual([]);
  });
});

describe('workflowIssues — warnings', () => {
  it('unreachable state, dead end and cycle without a way out (the dossier does not forbid them: warnings)', () => {
    const wf = {
      kind: 'workflow',
      code: 'w',
      states: ['a', 'b', 'c', 'd', 'isole', 'fin'],
      initial: 'a',
      final: ['fin'],
      transitions: [
        { code: 'ab', from: ['a'], to: 'b' },
        { code: 'bc', from: ['b'], to: 'c' },
        { code: 'cb', from: ['c'], to: 'b' },
        { code: 'ad', from: ['a'], to: 'd' },
        { code: 'af', from: ['a'], to: 'fin' },
      ],
    };
    expect(issues(pack('org', [wf]))).toEqual({
      errors: [],
      warnings: [
        { path: 'workflow:w', message: 'aucun chemin vers un état final depuis b (impasse ou cycle sans sortie)' },
        { path: 'workflow:w', message: 'aucun chemin vers un état final depuis c (impasse ou cycle sans sortie)' },
        { path: 'workflow:w', message: 'aucun chemin vers un état final depuis d (impasse ou cycle sans sortie)' },
        { path: 'workflow:w', message: "état isole inaccessible depuis l'état initial" },
      ],
    });
  });

  it('a workflow at the filiere or pays level is a warning (dossier 12 §3: global, org), not an error', () => {
    for (const level of ['filiere', 'pays'] as const) {
      const r = issues(pack(level, [pension]));
      expect(r.errors).toEqual([]);
      expect(paths(r.warnings)).toEqual(['level']);
    }
    expect(issues(pack('filiere', [{ kind: 'kpi', code: 'k', expr: '1' }])).warnings).toEqual([]);
  });

  it('a resolved workflow in error gives no graph warning', () => {
    const g = pack('global', [pension], 'global.wf');
    const bad = pack('org', [{ kind: 'workflow', code: 'sejour_pension', initial: 'perdu' }]);
    const r = issues(bad, [g]);
    expect(paths(r.errors)).toEqual(['workflow:sejour_pension.initial']);
    expect(r.warnings).toEqual([]);
  });

  it('an override adding a transition towards a state reached only through guarded transitions is a warning (M2)', () => {
    const add = (t: Record<string, unknown>) => pack('org', [{ kind: 'workflow', code: 'sejour_pension', transitions: [t] }]);
    const bypass = issues(add({ code: 'admettre_sans_controle', from: ['demande'], to: 'admis' }), [additive]);
    expect(bypass.errors).toEqual([]);
    expect(bypass.warnings).toEqual([
      {
        path: 'objects[0].transitions[0]',
        message:
          "transition admettre_sans_controle ajoutée vers admis, état que le niveau supérieur n'atteint que par une transition gardée (admettre) : la garde peut être contournée ; pour une règle qui ne doit pas l'être, le niveau supérieur déclare transitions en verrouillee (ENGINES.md §7.6)",
      },
    ]);
    // Another guard than the upper one: still a warning; the SAME guard: none.
    expect(issues(add({ code: 'x', from: ['demande'], to: 'admis', guard: 'true' }), [additive]).warnings).toHaveLength(1);
    expect(issues(add({ code: 'x', from: ['demande'], to: 'admis', guard: "subject.rabies_status == 'a_jour'" }), [additive]).warnings).toEqual([]);
    // Towards a state also reached without guard (refuse), or not reached above (none here): no warning.
    expect(issues(add({ code: 'x', from: ['admis'], to: 'refuse' }), [additive]).warnings).toEqual([]);
    expect(issues(add({ code: 'x', from: ['admis'], to: 'admis' }), [additive]).warnings).toEqual([]); // loop: nothing new
    expect(issues(add({ code: 'x', from: ['differe', 'admis'], to: 'admis' }), [additive]).warnings).toHaveLength(1);
    // Replacing an existing transition (same code) is not an addition; a transition without code is the engine's business.
    expect(issues(add({ code: 'refuser', actions: [] }), [additive]).warnings).toEqual([]);
    // Locked above (the example): the addition is rejected by the resolution (error), no bypass warning.
    const locked = pack('global', [example.objects[0]], 'global.wf');
    const r = issues(add({ code: 'admettre_sans_controle', from: ['demande'], to: 'admis' }), [locked]);
    expect(r.warnings).toEqual([]);
    expect(validatePack(add({ code: 'admettre_sans_controle', from: ['demande'], to: 'admis' }), { code: 'org.wf_test', level: 'org' }, (d) => [locked, d], []).errors).toEqual([
      { path: 'workflow:sejour_pension.transitions', message: 'surcharge refusée (verrouillee)' },
    ]);
  });
});
