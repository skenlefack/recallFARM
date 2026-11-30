/**
 * Studio validation of `workflow` objects (ENGINES.md §7.6, EF-PAR-08): unknown states, orphan transitions, missing
 * initial state, errors of the resolved workflow, guards, and the warnings (level, unreachable states, no way out).
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { loadPacksFromDir, loadVectors } from '../params/engine/packs-loader';
import { resolvePacks } from '../params/engine/resolution';
import { PackDoc, ParamObject } from '../params/engine/types';
import { validatePack, workflowIssues } from './pack-validation';

const v = loadVectors('workflows');
const pension = v.workflows.pension as ParamObject;
const example = JSON.parse(readFileSync(resolve(__dirname, '../../../../packages/params/examples/global.workflows_exemple.json'), 'utf8')) as PackDoc;

const pack = (level: PackDoc['level'], objects: unknown[], code = `${level}.wf_test`): PackDoc => ({ pack: code, version: '1.0.0', level, objects: objects as ParamObject[] });
const issues = (doc: PackDoc, upper: PackDoc[] = []) => {
  const inherited = new Set(Object.keys(resolvePacks(upper).objects));
  return workflowIssues(doc, resolvePacks([...upper, doc]), inherited);
};
const paths = (l: Array<{ path: string }>) => l.map((e) => e.path);

describe('workflowIssues — errors', () => {
  it('a valid global workflow: no error, no warning', () => {
    expect(issues(pack('global', [pension]))).toEqual({ errors: [], warnings: [] });
  });

  it('the example pack (packages/params/examples) is valid, without warning', () => {
    expect(issues(example)).toEqual({ errors: [], warnings: [] });
    expect(validatePack(example, { code: example.pack, level: 'global' }, (d) => [d], [])).toEqual([]);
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
    const canin = loadPacksFromDir().find((p) => p.pack === 'filiere.canin') as PackDoc;
    const r = workflowIssues(canin, null);
    expect(r.errors).toEqual([
      { path: 'objects[6].initial', message: 'état initial obligatoire' },
      { path: 'objects[6].final', message: "liste d'au moins un état final attendue" },
      { path: 'objects[6].transitions', message: 'liste de 0 à 200 transitions attendue' },
    ]);
    expect(paths(r.warnings)).toEqual(['level']);
    expect(r.warnings[0].message).toContain('Q-PAR-WF-01');
  });

  it('a new draft of filiere.canin that leaves the earlier form untouched: errors become warnings (ADR-007), a modified one is refused', () => {
    const served = loadPacksFromDir().find((p) => p.pack === 'filiere.canin') as PackDoc;
    // The draft as the database returns it: same content, other key order (jsonb), next version.
    const draft = JSON.parse(JSON.stringify({ ...served, version: '1.2.0' })) as PackDoc;
    const legacy = draft.objects[6];
    draft.objects[6] = Object.fromEntries(Object.entries(legacy).reverse()) as ParamObject;
    const r = workflowIssues(draft, null, new Set(), served);
    expect(r.errors).toEqual([]);
    expect(paths(r.warnings)).toEqual(['objects[6].initial', 'objects[6].final', 'objects[6].transitions', 'level']);
    expect(r.warnings[0].message).toBe('forme antérieure tolérée (inchangée depuis filiere.canin@1.1.0), à convertir : état initial obligatoire');
    expect(validatePack(draft, { code: 'filiere.canin', level: 'filiere' }, (d) => [d], [{ pack: 'global.core', version: '1.0.0' }], new Set(), served)).toEqual([]);
    const touched = { ...draft, objects: draft.objects.map((o, i) => (i === 6 ? { ...o, states: [...(o.states as string[]), 'annule'] } : o)) };
    expect(paths(workflowIssues(touched, null, new Set(), served).errors)).toEqual(['objects[6].initial', 'objects[6].final', 'objects[6].transitions']);
    // The served version of ANOTHER pack never excuses anything; a served pack without objects neither.
    expect(workflowIssues(draft, null, new Set(), { ...served, pack: 'filiere.autre' }).errors).toHaveLength(3);
    expect(workflowIssues(draft, null, new Set(), { ...served, objects: undefined as unknown as ParamObject[] }).errors).toHaveLength(3);
    // A valid workflow identical to the served one is checked as usual (resolved, graph warnings).
    const g = pack('global', [pension]);
    expect(workflowIssues(g, resolvePacks([g]), new Set(), g)).toEqual({ errors: [], warnings: [] });
  });

  it('a whole-object error has the object path', () => {
    // A workflow object is always an object in a pack; a non-object cannot carry kind "workflow": only the root path case.
    const r = workflowIssues(pack('global', [{ kind: 'workflow', code: 'w', states: 'x', initial: 'a', final: ['a'], transitions: [] }]), null);
    expect(paths(r.errors)).toEqual(['objects[0].states', 'objects[0].initial', 'objects[0].final[0]']);
  });

  it('guards: syntax error and unknown function are errors; a guard that is not a string is the engine error', () => {
    const wf = {
      ...pension,
      transitions: [
        { code: 'a', from: ['demande'], to: 'admis', guard: 'subject.(' },
        { code: 'b', from: ['demande'], to: 'refuse', guard: 'inconnue(1)' },
        { code: 'c', from: ['admis'], to: 'sorti', guard: 3 },
        'pas un objet',
      ],
    };
    const r = issues(pack('global', [wf]));
    expect(r.errors.map((e) => [e.path, e.message.split(' ')[0]])).toEqual([
      ['objects[0].transitions[2].guard', 'garde'],
      ['objects[0].transitions[3]', 'transition'],
      ['objects[0].transitions[0].guard', 'expression'],
      ['objects[0].transitions[1].guard', 'fonction'],
    ]);
  });

  it('entity: snake_case when present', () => {
    expect(issues(pack('global', [{ ...pension, entity: 'Box Stay' }])).errors).toEqual([{ path: 'objects[0].entity', message: "type d'entité snake_case attendu" }]);
  });

  it('an org override is checked once resolved (its partial object alone is not a workflow)', () => {
    // The example's workflow puts `transitions` in ajout_seulement: the org transition is appended.
    const policed = pack('global', [example.objects[0]], 'global.wf');
    const g = pack('global', [pension], 'global.wf');
    const ok = pack('org', [{ kind: 'workflow', code: 'sejour_pension', transitions: [{ code: 'prolonger', from: ['admis'], to: 'admis', guard: 'true' }] }]);
    expect(issues(ok, [policed])).toEqual({ errors: [], warnings: [] });
    // Without a policy (`libre`) the same org list replaces the global one: every state but the initial one is cut off.
    expect(issues(ok, [g]).warnings).toHaveLength(5);
    const bad = pack('org', [{ kind: 'workflow', code: 'sejour_pension', transitions: [{ code: 'perdre', from: ['admis'], to: 'perdu', guard: 'inconnue()' }] }]);
    // Without a policy the org list replaces the global one (`libre`): the resolved workflow has a single orphan transition.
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

  it('validatePack carries the workflow errors (studio validate, submit and publish)', () => {
    const doc = pack('global', [{ kind: 'workflow', code: 'w', states: ['a', 'b'], final: ['b'], transitions: [] }]);
    expect(validatePack(doc, { code: doc.pack, level: 'global' }, (d) => [d], [])).toEqual([{ path: 'objects[0].initial', message: 'état initial obligatoire' }]);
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
});
