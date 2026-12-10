/**
 * Import au demarrage des parcours du depot (MP-PARC-07, D-17 P-5, P-9, SEC-PARC-23, 24) : toujours en brouillon, provenance
 * posee par le serveur, jamais publie, idempotent, fichier invalide rejete et signale (jamais ignore en silence).
 */
import { mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { loadPacksFromDir } from '../../params/engine/packs-loader';
import { DraftToCreate, ImportDecision, ImportContext, loadRepoParcours, ParcoursImportPort, planParcoursImport, runParcoursImport, stampProvenance } from './parcours-import';
import { validateParcours } from './parcours-validation';

type Obj = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- JSON documents

const packs = loadPacksFromDir();
const ctx: ImportContext = {
  today: '2026-12-10',
  stacks: (doc) =>
    packs
      .filter((p) => p.level === 'pays')
      .map((p) => ({
        name: p.pack,
        packs: [...packs.filter((x) => x.level === 'global'), ...packs.filter((x) => x.level === 'filiere' && (x.speculations as string[]).includes(doc.speculation as string)), p],
      })),
};
const repo = loadRepoParcours();
const created = (plan: ImportDecision[]) => plan.filter((d): d is Extract<ImportDecision, { action: 'creer_brouillon' }> => d.action === 'creer_brouillon').map((d) => d.draft);
const docOf = (code: string): Obj => JSON.parse(JSON.stringify(repo.find((f) => (f.doc as Obj).code === code)!.doc));

describe('planParcoursImport : parcours du depot', () => {
  const plan = planParcoursImport(repo, [], ctx);

  it('base vide : chaque fichier devient un brouillon global, jamais publie', () => {
    const drafts = created(plan);
    expect(drafts.map((d) => d.file)).toEqual(repo.map((f) => f.file));
    for (const d of drafts) {
      expect([d.status, d.level, d.content.a_valider]).toEqual(['brouillon', 'global', true]);
      expect(d.content).not.toHaveProperty('status');
    }
  });

  it('provenance posee par le serveur sur chaque element (origine source, fichier, date)', () => {
    for (const d of created(plan)) {
      for (const name of ['phases', 'tasks', 'health_steps', 'params']) {
        for (const el of (d.content[name] as Obj[]) ?? []) expect(el.provenance).toEqual({ origin: 'source', tool: `depot:packages/params/parcours/${d.file}`, date: '2026-12-10' });
      }
      // Le contenu tamponne reste valide (le schema prevoit la provenance) et garde ses marques.
      const r = validateParcours({ doc: d.content, purpose: 'brouillon', stacks: ctx.stacks(d.content) });
      expect(r.errors).toEqual([]);
      expect(r.markers.length).toBeGreaterThan(1);
      expect(r.warnings.map((w) => w.code)).not.toContain('donnee_personnelle');
    }
  });

  it('le fichier source n est pas modifie par le tampon', () => {
    const doc = docOf(created(plan)[0].code);
    const before = JSON.stringify(doc);
    stampProvenance(doc, 'x.json', '2026-12-10');
    expect(JSON.stringify(doc)).toBe(before);
  });

  it('idempotent : version presente ignoree ; version plus haute en base : ignoree ; plus basse : nouveau brouillon', () => {
    const code = created(plan)[0].code;
    const at = (versions: string[]) => planParcoursImport(repo, [{ code, versions }], ctx).find((d) => (d.action === 'creer_brouillon' ? d.draft.code : (d as { code: string }).code) === code)!;
    expect(at(['0.1.0'])).toEqual(expect.objectContaining({ action: 'ignorer', reason: 'version_presente' }));
    expect(at(['0.2.0'])).toEqual(expect.objectContaining({ action: 'ignorer', reason: 'version_anterieure' }));
    expect(at(['0.0.9']).action).toBe('creer_brouillon');
  });
});

describe('planParcoursImport : fichiers refuses', () => {
  const one = (doc: unknown) => planParcoursImport([{ file: 'f.json', doc }], [], ctx)[0];
  const base = () => docOf('volaille_chair_45j');

  it.each([
    ['json_invalide', null],
    ['json_invalide', [1]],
    ['import_global_seulement', { ...base(), level: 'org' }],
    ['import_global_seulement', { ...base(), base: { code: 'volaille_chair_45j', version_range: '^0.1.0' } }],
    ['version_invalide', { ...base(), version: '1.0' }],
  ])('%s', (code, doc) => {
    expect(one(doc)).toEqual(expect.objectContaining({ action: 'rejeter', errors: [expect.objectContaining({ code })] }));
  });

  it('provenance declaree par le fichier -> rejet (SEC-PARC-23)', () => {
    const d = base();
    d.tasks[0].provenance = { origin: 'humain' };
    expect(one(d)).toEqual(expect.objectContaining({ action: 'rejeter', errors: [expect.objectContaining({ code: 'provenance_declaree' })] }));
  });

  it('fichier qui echoue la validation studio -> rejet avec les erreurs', () => {
    const d = base();
    d.health_steps[0].disease = 'maladie_absente_q';
    const r = one(d);
    expect(r.action).toBe('rejeter');
    expect((r as { errors: Array<{ code: string }> }).errors.map((e) => e.code)).toContain('maladie_inconnue');
  });

  it('parcours enfant d un fichier rejete : le parent est rejete aussi (jamais de reference vers un rejet)', () => {
    const parent = repo.find((f) => Array.isArray((f.doc as Obj).child_parcours))!;
    const childCode = (parent.doc as Obj).child_parcours[0].parcours as string;
    const child = docOf(childCode);
    child.duration_days = 0; // invalide
    const plan = planParcoursImport([{ file: 'enfant.json', doc: child }, { file: 'parent.json', doc: parent.doc }], [], ctx);
    expect(plan.map((d) => d.action)).toEqual(['rejeter', 'rejeter']);
    expect((plan[1] as { errors: Array<{ code: string }> }).errors.map((e) => e.code)).toEqual(['parcours_enfant_inconnu']);
    // Enfant deja present en base : le parent passe.
    expect(planParcoursImport([{ file: 'parent.json', doc: parent.doc }], [{ code: childCode, versions: ['0.1.0'] }], ctx)[0].action).toBe('creer_brouillon');
  });

  it('aucune pile de resolution -> rejet', () => {
    const r = planParcoursImport([{ file: 'f.json', doc: base() }], [], { ...ctx, stacks: () => [] })[0];
    expect((r as { errors: Array<{ code: string }> }).errors.map((e) => e.code)).toEqual(['pile_absente']);
  });

  it('marque a_valider posee par le serveur sur chaque element, meme si le fichier l a omise', () => {
    const d = base();
    delete d.tasks[0].a_valider;
    delete d.a_valider;
    const draft = (planParcoursImport([{ file: 'f.json', doc: d }], [], ctx)[0] as { draft: { content: Obj } }).draft;
    expect(draft.content.a_valider).toBe(true);
    expect(draft.content.tasks.every((t: Obj) => t.a_valider === true)).toBe(true);
  });

  it('deux fichiers pour le meme code -> le second est rejete', () => {
    const plan = planParcoursImport([{ file: 'a.json', doc: base() }, { file: 'b.json', doc: base() }], [], ctx);
    expect(plan.map((d) => d.action)).toEqual(['creer_brouillon', 'rejeter']);
  });
});

describe('runParcoursImport et loadRepoParcours', () => {
  it('applique le plan par le port ; un fichier illisible est signale', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'parcours-'));
    try {
      writeFileSync(join(dir, 'a.json'), JSON.stringify(docOf('volaille_chair_45j')));
      writeFileSync(join(dir, 'b.json'), '{ pas du json');
      writeFileSync(join(dir, 'notes.txt'), 'ignore');
      const files = loadRepoParcours(dir);
      expect(files.map((f) => [f.file, f.doc === null])).toEqual([['a.json', false], ['b.json', true]]);
      const drafts: DraftToCreate[] = [];
      const reports: ImportDecision[] = [];
      const port: ParcoursImportPort = {
        existing: async () => [{ code: 'autre', versions: ['1.0.0'] }],
        createDraft: async (d) => {
          drafts.push(d);
        },
        report: async (d) => {
          reports.push(d);
        },
      };
      const first = await runParcoursImport(port, files, ctx);
      expect(first).toEqual({ created: ['volaille_chair_45j@0.1.0'], skipped: [], rejected: ['b.json'] });
      expect(drafts.map((d) => d.status)).toEqual(['brouillon']);
      // Deuxieme demarrage : la version est presente, rien n est recree.
      port.existing = async () => [{ code: 'volaille_chair_45j', versions: ['0.1.0'] }];
      expect(await runParcoursImport(port, files, ctx)).toEqual({ created: [], skipped: ['volaille_chair_45j@0.1.0'], rejected: ['b.json'] });
      expect(reports.map((r) => r.action)).toEqual(['rejeter', 'ignorer', 'rejeter']);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
