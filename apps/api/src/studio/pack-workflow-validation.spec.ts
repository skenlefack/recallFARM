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
import { BYPASS_BUDGET_DEFAULT, BYPASS_MESSAGE_CAP, lastBypassUnits, resolvableDoc, setBypassBudget, validatePack, workflowIssues } from './pack-validation';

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
    const draft = JSON.parse(JSON.stringify({ ...served, version: '1.3.0' })) as PackDoc;
    draft.objects[i] = Object.fromEntries(Object.entries(draft.objects[i]).reverse()) as ParamObject;
    const r = workflowIssues(draft, null, null, served);
    expect(r.errors).toEqual([]);
    expect(paths(r.warnings)).toEqual([`${p}.initial`, `${p}.final`, `${p}.transitions`, `${p}.guard`, 'level']);
    expect(r.warnings[0].message).toBe('forme antérieure tolérée (inchangée depuis filiere.canin@1.2.0), à convertir : état initial obligatoire');
    expect(validatePack(draft, { code: 'filiere.canin', level: 'filiere' }, (d) => [d], [{ pack: 'global.core', version: '1.1.0' }], served).errors).toEqual([]);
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
    // An added loop reaches nothing new: no warning at all (N8).
    expect(issues(ok, [additive])).toEqual({ errors: [], warnings: [] });
    // Without a policy (`libre`) the same org list replaces the global one: every state but the initial one is cut off
    // (5 graph warnings); the loop itself opens nothing (no generic warning, N8).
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

  /** Precise bypass warnings (they start with "garde"); the generic one starts with "surcharge d'un workflow gardé". */
  const precise = (w: { message: string }) => w.message.startsWith('garde');
  const generic = (w: { message: string }) => w.message.startsWith("surcharge d'un workflow gardé");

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
    const bypass = (g: PackDoc, transitions: unknown[]) => issues(org(transitions), [g]).warnings.filter(precise);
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
      const warned = (t: Record<string, unknown>) => issues(add(t), [additive]).warnings.filter(precise);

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
        'gardes contournées : depuis demande, admis, sorti reste atteignable sans aucune des gardes des chemins du niveau supérieur',
      ]);
    });

    it('architect G(f, T): a guard found only off the paths from f to T (invoice on x -> y) does not exempt', () => {
      const R = "subject.rabies_status == 'a_jour'";
      const V = 'subject.vet_ok == true';
      const F = 'subject.invoice_paid == true';
      const g = pack('global', [{
        kind: 'workflow', code: 'w', states: ['f', 'a', 'b', 't', 'x', 'y', 'fin'], initial: 'f', final: ['fin'], override: ADD,
        transitions: [
          { code: 'fa', from: ['f'], to: 'a', guard: R }, { code: 'at', from: ['a'], to: 't' },
          { code: 'fb', from: ['f'], to: 'b', guard: V }, { code: 'bt', from: ['b'], to: 't' },
          { code: 'xy', from: ['x'], to: 'y', guard: F }, { code: 'tf', from: ['t', 'y'], to: 'fin' }, { code: 'fx', from: ['f'], to: 'fin' },
        ],
      }], 'global.wf');
      const tr = [{ code: 'raccourci', from: ['f'], to: 't', guard: F }];
      expect(bypass(g, tr).map((w) => w.message.split(' ; ')[0])).toEqual(['gardes contournées : depuis f, t reste atteignable sans aucune des gardes des chemins du niveau supérieur']);
      // Repeating a guard of a path from f to t (R) is exempt from the precise rule; the generic warning remains.
      const same = issues(org([{ code: 'raccourci', from: ['f'], to: 't', guard: R }]), [g]).warnings;
      expect(same.filter(precise)).toEqual([]);
      expect(same.filter(generic).map((w) => w.path)).toEqual(['objects[0].transitions[0]']);
    });

    it('N6: a guard weakened inside a conjunction (G and H on one path, V on the other; org adds G alone) gets the generic warning', () => {
      const G2 = "subject.rabies_status == 'a_jour'";
      const H2 = 'subject.invoice_paid == true';
      const V2 = 'subject.vet_ok == true';
      const g = pack('global', [{
        kind: 'workflow', code: 'w', states: ['demande', 'controle', 'admis', 'sorti', 'refuse'], initial: 'demande', final: ['sorti', 'refuse'],
        override: { transitions: { policy: 'ajout_seulement' } },
        transitions: [
          { code: 'a', from: ['demande'], to: 'controle', guard: G2 }, { code: 'b', from: ['controle'], to: 'admis', guard: H2 },
          { code: 'v', from: ['demande'], to: 'admis', guard: V2 }, { code: 's', from: ['admis'], to: 'sorti' }, { code: 'r', from: ['demande', 'controle'], to: 'refuse' },
        ],
      }], 'global.wf');
      const tr = [{ code: 'x', from: ['demande'], to: 'admis', guard: G2 }];
      const w = issues(org(tr), [g]).warnings;
      expect(w.filter(precise)).toEqual([]); // combinatorial: no precise rule sees it
      expect(w.filter(generic)).toEqual([
        { path: 'objects[0].transitions[0]', message: "surcharge d'un workflow gardé (demande → admis, transition x) : vérifiez qu'aucune garde n'est contournée ; seul transitions: verrouillee le garantit" },
      ]);
      const wf = resolvePacks([g, org(tr)]).objects['workflow:w'];
      expect(validateTransition(wf, 'demande', 'x', { subject: { rabies_status: 'a_jour', invoice_paid: false, vet_ok: false } }).ok).toBe(true);
    });

    it('generic warning: per new or weakened pair not already free above (N8), unless a precise message covers its source (N9)', () => {
      const g = upperOf(base);
      // Taken over unchanged, a loop, an exit already free above (demande -> refuse by refuser): nothing.
      expect(issues(org([{ code: 'refuser', actions: [] }]), [g]).warnings.filter(generic)).toEqual([]);
      expect(issues(org([{ code: 'boucle', from: ['admis'], to: 'admis' }]), [g]).warnings.filter(generic)).toEqual([]);
      expect(issues(org([{ code: 'refus_bis', from: ['demande'], to: 'refuse' }]), [g]).warnings.filter(generic)).toEqual([]);
      // No guard above, or transitions locked: nothing.
      const unguardedAbove = upperOf(base.map((t) => ({ ...t, guard: undefined })));
      expect(issues(org([{ code: 'x', from: ['demande'], to: 'admis' }]), [unguardedAbove]).warnings.filter(generic)).toEqual([]);
      const locked = upperOf(base, { transitions: { policy: 'verrouillee' } });
      expect(issues(org([{ code: 'x', from: ['demande'], to: 'admis' }]), [locked]).warnings.filter(generic)).toEqual([]);
      // N9: a precise message from `demande` covers the new pairs from demande only; the new pair differe -> sorti (guarded
      // by the text of admettre: no precise rule reports it) still gets its generic warning.
      const r = issues(org([{ code: 'x', from: ['demande'], to: 'admis' }, { code: 'sortie_differe', from: ['differe'], to: 'sorti', guard: G }]), [g]).warnings;
      expect(r.filter(precise).map((w) => w.message.split(' : ')[1].split(',')[0])).toEqual(['depuis demande']);
      expect(r.filter(generic).map((w) => [w.path, w.message.split(' : ')[0]])).toEqual([['objects[0].transitions[1]', "surcharge d'un workflow gardé (differe → sorti, transition sortie_differe)"]]);
    });

    it('N12: a precise message from demande naming autre does not cover the new pair demande -> admis (n7.ts)', () => {
      const G3 = 'subject.g == 1';
      const g = pack('global', [{
        kind: 'workflow', code: 'w', states: ['demande', 'controle', 'admis', 'sorti', 'refuse', 'autre'], initial: 'demande', final: ['sorti', 'refuse'],
        override: { transitions: { policy: 'ajout_seulement' } },
        transitions: [
          { code: 'a', from: ['demande'], to: 'controle', guard: G3 }, { code: 'b', from: ['controle'], to: 'admis', guard: 'subject.h == 1' },
          { code: 'v', from: ['demande'], to: 'admis', guard: 'subject.v == 1' }, { code: 's', from: ['admis'], to: 'sorti' },
          { code: 'r', from: ['demande', 'controle'], to: 'refuse' }, { code: 'q', from: ['demande'], to: 'autre', guard: 'subject.q == 1' }, { code: 'q2', from: ['autre'], to: 'refuse' },
        ],
      }], 'global.wf');
      const w = issues(org([{ code: 'y', from: ['demande'], to: 'admis', guard: G3 }, { code: 'z', from: ['demande'], to: 'autre' }]), [g]).warnings;
      expect(w.filter(precise).map((x) => x.message.split(' reste')[0])).toEqual(['garde « subject.q == 1 » contournée : depuis demande, autre']);
      expect(w.filter(generic).map((x) => [x.path, x.message.split(' : ')[0]])).toEqual([['objects[0].transitions[0]', "surcharge d'un workflow gardé (demande → admis, transition y)"]]);
    });

    it('the example pack: a loop, an exit already free, a change of actions get no warning (N8, relecteur fp.ts)', () => {
      const ds = example.objects[1];
      const camp = example.objects[2];
      const draft = (code: string, transitions: unknown[]) => pack('org', [{ kind: 'workflow', code, transitions }]);
      const none = (d: PackDoc) => expect(issues(d, [example]).warnings).toEqual([]);
      none(draft(String(ds.code), [{ code: 'voir', actions: [{ type: 'emit_event', event: 'x' }] }]));
      none(draft(String(ds.code), [{ code: 'relancer', from: ['envoyee'], to: 'envoyee' }]));
      none(draft(String(ds.code), [{ code: 'annuler_org', from: ['envoyee'], to: 'refusee' }]));
      none(draft(String(camp.code), [{ code: 'relance', from: ['preparation'], to: 'preparation' }]));
    });

    it('at most 20 bypass messages per workflow, then one summary (N10)', () => {
      const st = Array.from({ length: 100 }, (_, i) => `s${i}`);
      const chain = Array.from({ length: 99 }, (_, i) => ({ code: `c${i}`, from: [`s${i}`], to: `s${i + 1}`, guard: `subject.c == ${i}` }));
      const up = pack('global', [{ kind: 'workflow', code: 'w', states: st, initial: 's0', final: ['s99'], transitions: chain, override: { transitions: { policy: 'ajout_seulement' } } }], 'global.big');
      const w = issues(pack('org', [{ kind: 'workflow', code: 'w', transitions: [{ code: 'z', from: st.slice(0, 99), to: 's1' }] }]), [up]).warnings;
      const bypassing = w.filter((x) => precise(x) || generic(x) || x.message.startsWith('contournements'));
      expect(bypassing).toHaveLength(21);
      expect(bypassing[20].message).toMatch(/^contournements : et \d+ autres avertissements non détaillés pour ce workflow/);
    });

    describe('worst cases (100 states, 199 upper transitions + 1 added, distinct guards)', () => {
      const st = Array.from({ length: 100 }, (_, i) => `s${i}`);
      const nonFinal = st.slice(0, 99);
      const sparse: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 98; i++) sparse.push({ code: `c${i}`, from: [`s${i}`], to: `s${i + 1}`, guard: `subject.x == ${i}` });
      sparse.push({ code: 'c98', from: ['s98'], to: 's99', guard: 'subject.x == 98' });
      for (let i = 0; i < 98; i++) sparse.push({ code: `k${i}`, from: [`s${i}`], to: `s${i + 2}`, guard: `subject.y == ${i}` });
      sparse.push({ code: 'm1', from: ['s0'], to: 's50', guard: 'subject.z == 1' }, { code: 'm2', from: ['s10'], to: 's90', guard: 'subject.z == 2' });
      const unique: Array<Record<string, unknown>> = [];
      for (let i = 0; i < 99; i++) unique.push({ code: `u${i}`, from: nonFinal, to: `s${i + 1}`, guard: `subject.u == ${i}` });
      for (let i = 0; i < 100; i++) unique.push({ code: `v${i}`, from: [`s${i % 99}`], to: `s${(i * 37 + 3) % 99}`, guard: `subject.v == ${i}` });
      // Cases of the relecteur's probe (scratchpad probe/perf4.ts): chain of distinct guards + dense forward guards.
      const chain = Array.from({ length: 99 }, (_, i) => ({ code: `c${i}`, from: [`s${i}`], to: `s${i + 1}`, guard: `subject.c == ${i}` }));
      const fwd = (fromN: number, toBase: number) =>
        Array.from({ length: 100 }, (_, i) => ({ code: `g${i}`, from: nonFinal.slice(0, fromN), to: `s${toBase + (i % (99 - toBase))}`, guard: `subject.g == ${i}` }));
      const back = Array.from({ length: 100 }, (_, i) => ({ code: `b${i}`, from: nonFinal, to: `s${(i % 98) + 1}`, guard: `subject.b == ${i}` }));
      const ladder = Array.from({ length: 199 }, (_, i) => ({ code: `l${i}`, from: [`s${i % 99}`], to: `s${(i % 99) + 1}`, guard: `subject.l == ${i}` }));
      // n7.ts (relecteur, N11): 99 upper transitions + 100 added with dense `from` (about 9 800 new pairs).
      const n7 = Array.from({ length: 100 }, (_, i) => ({ code: `z${i}`, from: nonFinal, to: `s${(i % 99) + 1}` }));
      // [label, upper, added, expected mode]: 'precis' = analysed within the budget; 'repli' = budget or pair bound exceeded.
      const cases: Array<[string, unknown[], unknown[], 'precis' | 'repli']> = [
        ['chaine + sauts, ajout ponctuel', sparse, [{ code: 'z', from: ['s0'], to: 's99' }], 'precis'],
        ['from denses, ajout ponctuel', sparse.map((t) => ({ ...t, from: nonFinal })), [{ code: 'z', from: ['s0'], to: 's99' }], 'precis'],
        ['from denses, ajout dense', sparse.map((t) => ({ ...t, from: nonFinal })), [{ code: 'z', from: nonFinal, to: 's99' }], 'precis'],
        ['une garde par paire, ajout dense', unique, [{ code: 'z', from: nonFinal, to: 's50' }], 'precis'],
        ['une garde par paire, ajout ponctuel', unique, [{ code: 'z', from: ['s3'], to: 's60' }], 'precis'],
        ['perf4 : chaine + retours denses, ajout dense', [...chain, ...back], [{ code: 'z', from: nonFinal, to: 's1' }], 'precis'],
        ['perf4 : echelle, 2 gardes paralleles par pas', ladder, [{ code: 'z', from: nonFinal, to: 's1' }], 'precis'],
        ['perf4 : chaine + 100 gardes vers l avant (50), ajout dense', [...chain, ...fwd(50, 50)], [{ code: 'z', from: nonFinal, to: 's2' }], 'repli'],
        ['perf4 : chaine + 100 gardes vers l avant (30)', [...chain, ...fwd(30, 30)], [{ code: 'z', from: nonFinal, to: 's2' }], 'repli'],
        ['perf4 : chaine + 100 gardes vers l avant (70)', [...chain, ...fwd(70, 70)], [{ code: 'z', from: nonFinal, to: 's2' }], 'repli'],
        ['n7 : chaine 99 + 100 ajouts a from dense', chain, n7, 'repli'],
      ];
      const analyse = (trs: unknown[], add: unknown[], tag: string) => {
        const up = pack('global', [{ kind: 'workflow', code: 'w', entity: tag, states: st, initial: 's0', final: ['s99'], transitions: trs, override: { transitions: { policy: 'ajout_seulement' } } }], 'global.big');
        const draft = pack('org', [{ kind: 'workflow', code: 'w', transitions: add }]);
        return validatePack(draft, { code: draft.pack, level: 'org' }, (d) => [up, d], []);
      };
      /** Largest single spend (one walk step over a dense state, bitset words included): the overshoot past the budget. */
      const STEP = 1 + 100 * 7;
      const interrupted = (r: ReturnType<typeof validatePack>) => r.warnings.some((w) => w.message.startsWith('analyse interrompue'));

      it.each(cases)('%s: within the production budget (%s), at least one warning, memo for the other country stacks', (_l, trs, add, mode) => {
        const r = analyse(trs, add, 'ops');
        const units = lastBypassUnits();
        expect(units).toBeLessThanOrEqual(BYPASS_BUDGET_DEFAULT + STEP);
        expect(r.errors).toEqual([]);
        expect(interrupted(r)).toBe(mode === 'repli');
        if (mode === 'precis') expect(r.warnings.filter(precise).length).toBeGreaterThan(0);
        else expect(r.warnings.filter(generic).length).toBeGreaterThan(0);
        // Second country stack, same workflows: served by the memo (no new unit counted).
        analyse(trs, add, 'ops');
        expect(lastBypassUnits()).toBe(units);
      });

      it('a reduced budget falls back to the generic warning for every new pair not free above, without the N9 exception', () => {
        const previous = setBypassBudget(1_000);
        try {
          const r = analyse(sparse, [{ code: 'z', from: ['s0'], to: 's99' }], 'small');
          expect(lastBypassUnits()).toBeLessThanOrEqual(1_000 + STEP);
          expect(r.warnings[0].message).toMatch(/^analyse interrompue : workflow trop complexe \(budget de 1000 opérations dépassé\)/);
          expect(r.warnings.filter(precise)).toEqual([]);
          expect(r.warnings.filter(generic).map((w) => w.message.split(' : ')[0])).toEqual(["surcharge d'un workflow gardé (s0 → s99, transition z)"]);
        } finally {
          setBypassBudget(previous);
        }
        // Back to the production budget: precise again.
        expect(analyse(sparse, [{ code: 'z', from: ['s0'], to: 's99' }], 'back').warnings.filter(precise).length).toBeGreaterThan(0);
      });

      it('the n7 case (about 9 800 new pairs) falls back at once (pair bound), and names the pairs it cannot detail (N13)', () => {
        const r = analyse(chain, n7, 'n7');
        expect(lastBypassUnits()).toBe(0);
        const bypassing = r.warnings.filter((w) => w.message.startsWith('analyse interrompue') || generic(w) || w.message.startsWith('contournements'));
        expect(bypassing).toHaveLength(BYPASS_MESSAGE_CAP + 1);
        expect(bypassing[0].message.startsWith('analyse interrompue')).toBe(true);
        expect(bypassing.filter(generic)).toHaveLength(BYPASS_MESSAGE_CAP - 1);
        expect(bypassing[BYPASS_MESSAGE_CAP].message).toMatch(/^contournements : et \d+ autres avertissements non détaillés pour ce workflow ; paires non détaillées : vers s\d+ depuis \d+ états \(s\d+, /);
      });

      it('a precise message naming more than 10 targets covers only the 10 it displays: the others keep their generic', () => {
        const ts = Array.from({ length: 15 }, (_, i) => `t${i + 1}`);
        const G4 = 'subject.g == 1';
        const up = pack('global', [{
          kind: 'workflow', code: 'w', states: ['s0', 'h', ...ts, 'fin'], initial: 's0', final: ['fin'], override: { transitions: { policy: 'ajout_seulement' } },
          transitions: [{ code: 'g', from: ['s0'], to: 'h', guard: G4 }, ...ts.map((t) => ({ code: `h_${t}`, from: ['h'], to: t })), { code: 'fin', from: ts, to: 'fin' }],
        }], 'global.fan');
        const w = issues(pack('org', [{ kind: 'workflow', code: 'w', transitions: ts.map((t) => ({ code: `z_${t}`, from: ['s0'], to: t })) }]), [up]).warnings;
        const msgs = w.filter(precise);
        expect(msgs).toHaveLength(1);
        const listedPart = msgs[0].message.split(' reste')[0].replace(`garde « ${G4} » contournée : depuis s0, `, '');
        expect(listedPart).toMatch(/, … \(\+6\)$/); // 16 targets (t1..t15 and fin), 10 displayed
        const displayed = listedPart.replace(/, … \(\+6\)$/, '').split(', ');
        expect(displayed).toHaveLength(10);
        const generics = w.filter(generic).map((x) => x.message.split(',')[0]);
        // Every target is either displayed by the precise message or has its own generic warning (none was emitted before).
        for (const t of ts) expect(displayed.includes(t) || generics.includes(`surcharge d'un workflow gardé (s0 → ${t}`)).toBe(true);
        expect(generics.length).toBeGreaterThan(0);
        expect(generics.every((g) => !displayed.includes(g.replace("surcharge d'un workflow gardé (s0 → ", '')))).toBe(true);
      });

      it('more than 10 guards in « cible nouvelle » are listed as « a », « b », … (+N)', () => {
        const into = Array.from({ length: 12 }, (_, i) => ({ code: `in${i}`, from: [`x${i}`], to: 't', guard: `subject.k == ${i}` }));
        const states = ['s0', 'a', 't', 'fin', ...into.map((_, i) => `x${i}`)];
        const up = pack('global', [{
          kind: 'workflow', code: 'w', states, initial: 's0', final: ['fin'], override: { transitions: { policy: 'ajout_seulement' } },
          transitions: [{ code: 'sa', from: ['s0'], to: 'a' }, { code: 'af', from: ['a'], to: 'fin' }, { code: 'tf', from: ['t'], to: 'fin' }, ...into, ...into.map((_, i) => ({ code: `sx${i}`, from: ['s0'], to: `x${i}`, guard: `subject.e == ${i}` }))],
        }], 'global.into');
        const w = issues(pack('org', [{ kind: 'workflow', code: 'w', transitions: [{ code: 'z', from: ['a'], to: 't' }] }]), [up]).warnings;
        const m = w.find((x) => x.message.startsWith('garde contournée : depuis a, t')) as { message: string };
        expect(m.message).toContain('(« subject.k == 0 », « subject.k == 1 »');
        expect(m.message).toContain('« subject.k == 9 », … (+2)) ;');
      });

      /** Bypass part of a validation report (what ParamTestRun.report stores for it), serialised. */
      const bypassReport = (r: ReturnType<typeof validatePack>) =>
        JSON.stringify(r.warnings.filter((w) => precise(w) || generic(w) || w.message.startsWith('contournements') || w.message.startsWith('analyse interrompue')));

      it('N14: the bypass report stays under 32 KB at worst (sum.ts: long names, 101 dense additions; precise: 900-char guards)', () => {
        // sum.ts (relecteur): fallback, about 9 700 cut pairs grouped by target, state names of 23 characters.
        const longNames = Array.from({ length: 100 }, (_, i) => `etat_long_nom_numero_${i}`);
        const chainOf = (names: string[], guard: (i: number) => string) =>
          Array.from({ length: 99 }, (_, i) => ({ code: `c${i}`, from: [names[i]], to: names[i + 1], guard: guard(i) }));
        const upper = (names: string[], trs: unknown[]) =>
          pack('global', [{ kind: 'workflow', code: 'w', states: names, initial: names[0], final: [names[99]], transitions: trs, override: { transitions: { policy: 'ajout_seulement' } } }], 'global.big');
        const sum = issues(pack('org', [{ kind: 'workflow', code: 'w', transitions: Array.from({ length: 101 }, (_, i) => ({ code: `z${i}`, from: longNames.slice(0, 99), to: longNames[(i % 98) + 1] })) }]), [upper(longNames, chainOf(longNames, (i) => `subject.c == ${i}`))]);
        const summary = sum.warnings.find((w) => w.message.startsWith('contournements')) as { message: string };
        expect(summary.message).toMatch(/vers etat_long_nom_numero_\d+ depuis 98 états \(etat_long_nom_numero_0, .*, … \(\+88\)\)/);
        expect(summary.message).toMatch(/… et \d+ autres cibles/);
        expect(bypassReport(sum).length).toBeLessThan(32_000);
        // Precise-heavy: 99 mandatory guards of 900 characters, state names at the 50-character limit of the structure, one
        // shortcut from the first state to the last: precise messages with clipped guards and lists, then the summary.
        const huge = Array.from({ length: 100 }, (_, i) => `${'x'.repeat(46)}${String(i).padStart(4, '0')}`);
        const r = issues(pack('org', [{ kind: 'workflow', code: 'w', transitions: [{ code: 'z', from: [huge[0]], to: huge[99] }] }]), [upper(huge, chainOf(huge, (i) => `subject.c == ${i} && '${'y'.repeat(870)}' != ''`))]);
        expect(r.warnings.filter(precise).length).toBeGreaterThan(0);
        expect(Math.max(...r.warnings.filter(precise).map((w) => w.message.length))).toBeLessThan(2_000);
        expect(bypassReport(r).length).toBeLessThan(32_000);
      });

      // Opt-in bench (like test/perf): WORKFLOWS_BENCH=1 npx jest src/studio/pack-workflow-validation.spec.ts
      (process.env.WORKFLOWS_BENCH === '1' ? it : it.skip)('bench: CPU time of one analysis per worst case (printed)', () => {
        for (const [label, trs, add] of cases) {
          let best = Infinity;
          for (let run = 0; run < 3; run++) {
            const c0 = process.cpuUsage();
            analyse(trs, add, `bench_${run}`);
            const c1 = process.cpuUsage(c0);
            best = Math.min(best, (c1.user + c1.system) / 1000);
          }
          // eslint-disable-next-line no-console
          console.log(`workflows studio, pire cas « ${label} » : ${best.toFixed(0)} ms CPU (meilleur de 3), ${lastBypassUnits()} unites`);
        }
      });
    });

    it('the warning points at the org workflow object', () => {
      const g = upperOf(base);
      const r = issues(pack('org', [{ kind: 'kpi', code: 'k', expr: '1' }, { kind: 'workflow', code: 'w', transitions: [{ code: 'x', from: ['demande'], to: 'admis' }] }]), [g]);
      expect([...new Set(r.warnings.filter(precise).map((w) => w.path))]).toEqual(['objects[1]']);
    });
  });
});
