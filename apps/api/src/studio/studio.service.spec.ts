/**
 * StudioService on a malformed draft and on workflow warnings, with in-memory doubles of the database and of
 * ParamsService (no PostgreSQL): revue v8-workflows M1 (objects [null] gave a 500 on validate, test, submit and publish)
 * and m8 (served version of the same pack, merge of the warnings of every stack).
 */
import { DataSource } from 'typeorm';
import { AccessService } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { KeysService } from '../common/keys.service';
import { ParamPack, ParamPackVersion, ParamPublication, ParamReview, ParamTestRun } from '../database/entities';
import { RemindersService } from '../health/reminders.service';
import { MetricsService } from '../metrics/metrics.service';
import { loadVectors } from '../params/engine/packs-loader';
import { PackDoc, ParamObject } from '../params/engine/types';
import { ParamsService } from '../params/params.service';
import { StudioService } from './studio.service';

const v = loadVectors('workflows');
const pension = v.workflows.pension as ParamObject;
const author: AuthUser = { id: 'u-author', phone: '+237690000001', platform_roles: ['param_author', 'param_publisher'] };

/** Published pack as ParamsService.publishedPacks() returns it. */
const published = (doc: PackDoc) => ({ doc, rollout: null });

function service(opts: { pack: Partial<ParamPack>; content: unknown; published?: PackDoc[]; status?: string }) {
  const version = { id: 'v1', pack_id: 'p1', status: opts.status ?? 'brouillon', author_id: author.id, content: opts.content, created_at: new Date(0) } as unknown as ParamPackVersion;
  const pack = { id: 'p1', review_required: false, scope_ref: null, ...opts.pack } as ParamPack;
  const saved: Array<{ entity: string; row: unknown }> = [];
  const repo = (entity: { name: string }) => ({
    findOne: async () => (entity === ParamPackVersion ? version : entity === ParamPack ? pack : null),
    find: async () => [],
    save: async (row: unknown) => {
      saved.push({ entity: entity.name, row });
      return row;
    },
  });
  const ds = { getRepository: (e: { name: string }) => repo(e), query: async () => [] } as unknown as DataSource;
  const params = {
    onRecompute: () => undefined,
    publishedPacks: async () => (opts.published ?? []).map(published),
    countryPack: async () => null,
    filiereCheck: async () => ({ errors: [], warnings: [], forcible: [], forcedCounts: {} }),
  } as unknown as ParamsService;
  const svc = new StudioService(ds, params, {} as KeysService, {} as AccessService, {} as RemindersService, {} as MetricsService);
  return { svc, saved, version };
}

/** Business refusal RG-PAR-01 (422) carrying the validation issues. */
const refusal = {
  status: 422,
  response: { error: { code: 'BUSINESS_RULE', details: { rule: 'RG-PAR-01', errors: [{ path: 'objects[0]', message: 'objet attendu' }] } } },
};

const orgDoc = (objects: unknown[]): PackDoc => ({ pack: 'org.coop', version: '0.2.0', level: 'org', objects: objects as ParamObject[] });

describe('StudioService on a draft whose objects contain null (M1)', () => {
  const content = orgDoc([null, pension]);
  const make = () => service({ pack: { code: 'org.coop', level: 'org' }, content });

  it('validate: issues, no exception', async () => {
    const r = await make().svc.validate(author, 'v1');
    expect(r.valid).toBe(false);
    expect(r.errors).toEqual([{ path: 'objects[0]', message: 'objet attendu' }]);
  });

  it('test: the schema run fails, the vectors and simulations run on the readable objects', async () => {
    const r = await make().svc.test(author, 'v1');
    expect(r.results.map((x) => [x.name, x.ok])).toEqual([
      ['schema', false],
      ['cross_engine', true],
      ['resolution', false], // the vectors need the published packs of the repository, absent from this double
      ['golden', false],
      ['simulation', true],
    ]);
  });

  it('submit: refused with RG-PAR-01 and the issues, never a 500', async () => {
    await expect(make().svc.submit(author, 'v1')).rejects.toMatchObject(refusal);
  });

  it('publish: refused with RG-PAR-01 and the issues, never a 500', async () => {
    await expect(make().svc.publish(author, 'v1', {})).rejects.toMatchObject(refusal);
  });
});

describe('StudioService.validate: workflow warnings (m8)', () => {
  it('warnings of the stack are returned once; a workflow identical to the served version of the same pack is tolerated', async () => {
    const legacy = { kind: 'workflow', code: 'w_ancien', states: ['a', 'b'], guard: { b: 'true' } };
    const served = orgDoc([legacy, { ...pension, note: 'x' }]);
    const draft = { ...served, version: '0.3.0' };
    const { svc, saved } = service({ pack: { code: 'org.coop', level: 'org' }, content: draft, published: [served] });
    const r = await svc.validate(author, 'v1');
    expect(r.errors).toEqual([]);
    expect(r.warnings?.map((w) => w.path)).toEqual(['objects[0].initial', 'objects[0].final', 'objects[0].transitions', 'objects[0].guard', 'objects[1].note']);
    expect(r.warnings?.[0].message).toContain('forme antérieure tolérée (inchangée depuis org.coop@0.2.0)');
    // The schema test run records the same errors and warnings.
    expect(saved.filter((s) => s.entity === ParamTestRun.name).map((s) => (s.row as { kind: string }).kind)).toEqual(['schema']);
  });

  it('without the served version (other pack, or none) the same workflow is an error', async () => {
    const legacy = { kind: 'workflow', code: 'w_ancien', states: ['a', 'b'] };
    const { svc } = service({ pack: { code: 'org.coop', level: 'org' }, content: orgDoc([legacy]), published: [{ ...orgDoc([legacy]), pack: 'org.autre' }] });
    const r = await svc.validate(author, 'v1');
    expect(r.errors.map((e) => e.path)).toEqual(['objects[0].initial', 'objects[0].final', 'objects[0].transitions']);
  });

  it('a global draft checked against several country stacks reports each warning once', async () => {
    const country = (c: string): PackDoc => ({ pack: `pays.${c}`, version: '1.0.0', level: 'pays', country: c, objects: [] });
    const doc: PackDoc = { pack: 'global.wf', version: '1.0.0', level: 'global', objects: [{ ...pension, note: 'x' }] };
    const { svc } = service({ pack: { code: 'global.wf', level: 'global' }, content: doc, published: [country('AA'), country('BB')] });
    const r = await svc.validate(author, 'v1');
    expect(r.errors).toEqual([]);
    expect(r.warnings).toEqual([{ path: 'objects[0].note', message: 'propriété inconnue, ignorée par le moteur : note' }]);
  });
});

// Keep the imported entities referenced (repositories are looked up by class).
void ParamPublication;
void ParamReview;
