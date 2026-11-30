/**
 * Studio validation of `workflow` objects (ENGINES.md §7.6, EF-PAR-08): unknown states, orphan transitions, missing
 * initial state, errors of the resolved workflow, guards, root `guard`, unknown keys, bypass of a guarded transition,
 * and the warnings (level, unreachable states, no way out). validatePack never throws (revue v8-workflows M1).
 */
import { readFileSync } from 'fs';
import { resolve } from 'path';
import { loadPacksFromDir, loadVectors } from '../params/engine/packs-loader';
import { resolvePacks } from '../params/engine/resolution';
import { validateTransition } from '../params/engine/workflows';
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

  describe('an override that makes an upper guard avoidable is a warning ("mandatory guard" rule: M2, N1, relecteur)', () => {
    const G = "subject.rabies_status == 'a_jour'";
    const H = 'subject.invoice_paid == true';
    const states = ['demande', 'admis', 'differe', 'refuse', 'sorti', 'attente'];
    const ADD = { transitions: { policy: 'ajout_seulement' }, 'transitions.guard': { policy: 'verrouillee' } };
    const upperOf = (transitions: unknown[], override: Record<string, unknown> = ADD) =>
      pack('global', [{ kind: 'workflow', code: 'w', states, initial: 'demande', final: ['refuse', 'sorti'], transitions, override }], 'global.wf');
    // Same workflow as the counter-review probe (scratchpad/probe/bypass_probe.ts): pension + attente.
    const base = [
      { code: 'admettre', from: ['demande', 'differe'], to: 'admis', guard: G },
      { code: 'differer', from: ['demande'], to: 'differe', guard: "subject.rabies_status != 'a_jour'" },
      { code: 'refuser', from: ['demande', 'differe'], to: 'refuse' },
      { code: 'sortir', from: ['admis'], to: 'sorti' },
      { code: 'attendre', from: ['demande'], to: 'attente' },
      { code: 'quitter', from: ['attente'], to: 'refuse' },
    ];
    const org = (transitions: unknown[]) => pack('org', [{ kind: 'workflow', code: 'w', transitions }]);
    const bypass = (g: PackDoc, transitions: unknown[]) => issues(org(transitions), [g]).warnings.filter((w) => w.message.includes('contourn'));
    /** The exploit itself: every step of [path] passes with an expired rabies validity (and a paid invoice). */
    const passes = (g: PackDoc, transitions: unknown[], path: Array<[string, string]>) => {
      const wf = resolvePacks([g, org(transitions)]).objects['workflow:w'];
      return path.every(([s, t]) => validateTransition(wf, s, t, { subject: { rabies_status: 'expire', invoice_paid: true } }).ok);
    };

    it.each([
      ['A new transition without guard', [], [{ code: 'x', from: ['demande'], to: 'admis' }], [['demande', 'x']]],
      ['B guard "true"', [], [{ code: 'x', from: ['demande'], to: 'admis', guard: 'true' }], [['demande', 'x']]],
      ['D other guard text', [], [{ code: 'x', from: ['demande'], to: 'admis', guard: `${G} || true` }], [['demande', 'x']]],
      ['E upper code reused, to changed', [], [{ code: 'refuser', to: 'admis' }], [['demande', 'refuser']]],
      ['F upper code reused, from and to changed', [], [{ code: 'quitter', from: ['demande'], to: 'admis' }], [['demande', 'quitter']]],
      ['G through an intermediate state', [], [{ code: 'x', from: ['attente'], to: 'admis' }], [['demande', 'attendre'], ['attente', 'x']]],
      ['H unguarded entry from ANOTHER state above', [{ code: 'reprendre', from: ['differe'], to: 'admis' }], [{ code: 'x', from: ['demande'], to: 'admis' }], [['demande', 'x']]],
      ['I from with the target and another state', [], [{ code: 'x', from: ['admis', 'demande'], to: 'admis' }], [['demande', 'x']]],
      ['J guard null', [], [{ code: 'x', from: ['demande'], to: 'admis', guard: null }], [['demande', 'x']]],
    ] as Array<[string, unknown[], unknown[], Array<[string, string]>]>)('%s: warned, and the exploit is real', (_n, extra, transitions, path) => {
      const g = upperOf([...base, ...extra]);
      expect(bypass(g, transitions).length).toBeGreaterThan(0);
      expect(passes(g, transitions, path)).toBe(true);
    });

    it('L: without policy (libre) the org list replaces the upper one; it is checked all the same', () => {
      const tr = [{ code: 'x', from: ['demande'], to: 'admis' }, { code: 'y', from: ['admis'], to: 'sorti' }, { code: 'z', from: ['demande'], to: 'refuse' }];
      expect(bypass(upperOf(base, {}), tr).length).toBeGreaterThan(0);
    });

    it('K: transitions verrouillee above: the addition is refused by the resolution, no warning, the guard holds', () => {
      const locked = upperOf(base, { transitions: { policy: 'verrouillee' } });
      const tr = [{ code: 'x', from: ['demande'], to: 'admis' }];
      expect(bypass(locked, tr)).toEqual([]);
      expect(validatePack(org(tr), { code: 'org.wf_test', level: 'org' }, (d) => [locked, d], []).errors).toEqual([
        { path: 'workflow:w.transitions', message: 'surcharge refusée (verrouillee)' },
      ]);
      expect(passes(locked, tr, [['demande', 'x']])).toBe(false);
    });

    it('C and the rest: no warning for the same guard text, a reused code left unchanged, a loop, a target never guarded', () => {
      const g = upperOf(base);
      expect(bypass(g, [{ code: 'x', from: ['demande'], to: 'admis', guard: G }])).toEqual([]);
      expect(bypass(g, [{ code: 'refuser', actions: [] }])).toEqual([]);
      expect(bypass(g, [{ code: 'x', from: ['admis'], to: 'admis' }])).toEqual([]);
      expect(bypass(g, [{ code: 'x', from: ['admis'], to: 'refuse' }])).toEqual([]);
    });

    describe('the architect\'s pension cases (admettre guarded, sortir unguarded, transitions in ajout_seulement)', () => {
      const add = (t: Record<string, unknown>) => pack('org', [{ kind: 'workflow', code: 'sejour_pension', transitions: [t] }]);
      const warned = (t: Record<string, unknown>) => issues(add(t), [additive]).warnings.filter((w) => w.message.includes('contourn'));

      it('demande -> sorti without guard: the guard of admettre is named, with the departure and the target', () => {
        const t = { code: 'sortie_directe', from: ['demande'], to: 'sorti' };
        expect(warned(t)).toEqual([
          {
            path: 'objects[0]',
            message: `garde « ${G} » contournée : depuis demande, sorti reste atteignable sans elle, alors que le niveau supérieur l'exige ; pour une règle qui ne doit pas être contournée, le niveau supérieur déclare transitions en verrouillee (ENGINES.md §7.6)`,
          },
        ]);
        const wf = resolvePacks([additive, add(t)]).objects['workflow:sejour_pension'];
        expect(validateTransition(wf, 'demande', 'sortie_directe', { subject: { rabies_status: 'expire' } }).ok).toBe(true);
      });

      it('demande -> refuse, loops, and a shortcut repeating the guard of admettre: no warning', () => {
        expect(warned({ code: 'refus_direct', from: ['demande'], to: 'refuse' })).toEqual([]);
        expect(warned({ code: 'boucle', from: ['sorti'], to: 'sorti' })).toEqual([]);
        expect(warned({ code: 'boucle', from: ['admis'], to: 'admis' })).toEqual([]);
        expect(warned({ code: 'sortie_controlee', from: ['demande'], to: 'sorti', guard: G })).toEqual([]);
      });
    });

    it('relecteur 1: combined transitions (org differe -> attente, upper attente -> admis unguarded) are caught', () => {
      const g = upperOf([
        { code: 'admettre', from: ['differe'], to: 'admis', guard: G },
        { code: 'differer', from: ['demande'], to: 'differe' },
        { code: 'inscrire', from: ['demande'], to: 'attente' },
        { code: 'confirmer', from: ['attente'], to: 'admis' },
        { code: 'sortir', from: ['admis'], to: 'sorti' },
        { code: 'refuser', from: ['demande', 'differe', 'attente'], to: 'refuse' },
      ]);
      const tr = [{ code: 'x', from: ['differe'], to: 'attente' }];
      expect(bypass(g, tr).map((w) => w.message.split(' ; ')[0])).toEqual([`garde « ${G} » contournée : depuis differe, admis, sorti reste atteignable sans elle, alors que le niveau supérieur l'exige`]);
      expect(passes(g, tr, [['differe', 'x'], ['attente', 'confirmer']])).toBe(true);
    });

    it('relecteur 2: repeating ANOTHER guard of the path (the invoice) does not exempt from the rabies guard', () => {
      const g = upperOf([
        { code: 'admettre', from: ['demande'], to: 'admis', guard: G },
        { code: 'sortir', from: ['admis'], to: 'sorti', guard: H },
        { code: 'refuser', from: ['demande'], to: 'refuse' },
      ]);
      const tr = [{ code: 'x', from: ['demande'], to: 'sorti', guard: H }];
      expect(bypass(g, tr).map((w) => w.message.split(' ; ')[0])).toEqual([`garde « ${G} » contournée : depuis demande, sorti reste atteignable sans elle, alors que le niveau supérieur l'exige`]);
      expect(passes(g, tr, [['demande', 'x']])).toBe(true);
      // Repeating the rabies guard skips the invoice: warned on the invoice guard.
      expect(bypass(g, [{ code: 'x', from: ['demande'], to: 'sorti', guard: G }]).map((w) => w.message.split(' contournée')[0])).toEqual([`garde « ${H} »`]);
    });

    it('a target the upper level does not reach from f but reaches through a guard from elsewhere: the guards are named', () => {
      const g = upperOf(base);
      const msgs = bypass(g, [{ code: 'x', from: ['attente'], to: 'admis' }]).map((w) => w.message.split(' ; ')[0]);
      expect(msgs).toContain(`garde contournée : depuis attente, admis devient atteignable sans les gardes qui seules y mènent au niveau supérieur (« ${G} »)`);
    });

    it('a set of guards, none mandatory alone, every path crossing one: "gardes contournées"', () => {
      const g = upperOf([...base, { code: 'reprendre', from: ['differe'], to: 'admis' }]);
      expect(bypass(g, [{ code: 'x', from: ['demande'], to: 'admis' }]).map((w) => w.message.split(' ; ')[0])).toEqual([
        'gardes contournées : depuis demande, admis, sorti reste atteignable sans aucune garde, alors que chaque chemin du niveau supérieur en franchit une',
      ]);
    });

    it('the warning points at the org workflow object', () => {
      const g = upperOf(base);
      const r = issues(pack('org', [{ kind: 'kpi', code: 'k', expr: '1' }, { kind: 'workflow', code: 'w', transitions: [{ code: 'x', from: ['demande'], to: 'admis' }] }]), [g]);
      expect([...new Set(r.warnings.filter((w) => w.message.includes('contourn')).map((w) => w.path))]).toEqual(['objects[1]']);
    });
  });
});
