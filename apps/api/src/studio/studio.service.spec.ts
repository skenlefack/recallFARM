/**
 * StudioService on a malformed draft and on workflow warnings, with in-memory doubles of the database and of
 * ParamsService (no PostgreSQL): revue v8-workflows M1 (objects [null] gave a 500 on validate, test, submit and publish)
 * and m8 (served version of the same pack, merge of the warnings of every stack).
 */
import { DataSource } from 'typeorm';
import { AuditEntry, AuditService } from '../audit/audit.service';
import { AccessService } from '../common/access.service';
import { AuthUser } from '../common/auth';
import { Errors } from '../common/errors';
import { KeysService } from '../common/keys.service';
import { ParamPack, ParamPackVersion, ParamPublication, ParamReview, ParamTestRun } from '../database/entities';
import { RemindersService } from '../health/reminders.service';
import { MetricsService } from '../metrics/metrics.service';
import { loadVectors } from '../params/engine/packs-loader';
import { PackDoc, ParamObject } from '../params/engine/types';
import { ParamsService } from '../params/params.service';
import { contentHash } from './studio-guards';
import { StudioService } from './studio.service';

const v = loadVectors('workflows');
const pension = v.workflows.pension as ParamObject;
const author: AuthUser = { id: 'u-author', phone: '+237690000001', platform_roles: ['param_author', 'param_publisher'] };

/** Published pack as ParamsService.publishedPacks() returns it. */
const published = (doc: PackDoc) => ({ doc, rollout: null });

interface DoubleOpts {
  pack: Partial<ParamPack>;
  content: unknown;
  published?: PackDoc[];
  status?: string;
  /** Rows of expert_attestations returned to the attestation lookup (none by default). */
  attestations?: unknown[];
  /** Active membership of the caller in the Structure of the pack (none by default). */
  membership?: { role: string } | null;
  /** Rows of param_publications and param_reviews returned by find(). */
  publications?: unknown[];
  reviews?: unknown[];
  /** KeysService.signPack throws this message (a publication that reaches the signature). */
  signError?: string;
}

function service(opts: DoubleOpts) {
  const version = { id: 'v1', pack_id: 'p1', version: '0.2.0', status: opts.status ?? 'brouillon', author_id: author.id, content: opts.content, created_at: new Date(0) } as unknown as ParamPackVersion;
  const pack = { id: 'p1', review_required: false, scope_ref: null, ...opts.pack } as ParamPack;
  const saved: Array<{ entity: string; row: unknown }> = [];
  const audits: Array<{ entry: AuditEntry }> = [];
  const queries: string[] = [];
  const repo = (entity: { name: string }) => ({
    findOne: async () => (entity === ParamPackVersion ? version : entity === ParamPack ? pack : null),
    find: async () => (entity === ParamPublication ? (opts.publications ?? []) : entity === ParamReview ? (opts.reviews ?? []) : []),
    save: async (row: unknown) => {
      saved.push({ entity: entity.name, row });
      return row;
    },
    create: (row: unknown) => row,
  });
  const query = async (sql: string) => {
    queries.push(sql);
    return /FROM expert_attestations/.test(sql) ? (opts.attestations ?? []) : [];
  };
  const manager = { getRepository: (e: { name: string }) => repo(e), query };
  const ds = { getRepository: (e: { name: string }) => repo(e), query, transaction: async (fn: (m: unknown) => Promise<unknown>) => fn(manager) } as unknown as DataSource;
  const params = {
    onRecompute: () => undefined,
    publishedPacks: async () => (opts.published ?? []).map(published),
    countryPack: async () => null,
    filiereCheck: async () => ({ errors: [], warnings: [], forcible: [], forcedCounts: {} }),
  } as unknown as ParamsService;
  const access = {
    membership: async () => opts.membership ?? null,
    assertOrgAdmin: async () => {
      if (opts.membership?.role !== 'admin') throw Errors.forbidden("Réservé à l'administrateur de l'organisation");
    },
  } as unknown as AccessService;
  const audit = { record: async (entry: AuditEntry) => void audits.push({ entry }) } as unknown as AuditService;
  const keys = { signPack: () => { throw new Error(opts.signError ?? 'signPack non prevu'); } } as unknown as KeysService;
  const svc = new StudioService(ds, params, keys, access, {} as RemindersService, {} as MetricsService, audit);
  return { svc, saved, version, audits, queries };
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
    // The draft holds health content for an org pack (null, workflow: M-1): an attested referent approved it, so the
    // publication reaches the validation, which refuses it.
    const { svc } = service({
      pack: { code: 'org.coop', level: 'org' },
      content,
      status: 'teste',
      reviews: [{ reviewer_id: 'ref', decision: 'approuve', reviewed_at: new Date(1000) }],
      publications: [{ action: 'referent_review', actor_id: 'ref', at: new Date(1000), reason: JSON.stringify({ attestation_id: 'a', content_hash: contentHash(content) }) }],
    });
    await expect(svc.publish(author, 'v1', {})).rejects.toMatchObject(refusal);
  });

  it('publish without that approval: refused with RG-PAR-05 before the validation, never a 500', async () => {
    await expect(make().svc.publish(author, 'v1', {})).rejects.toMatchObject({ status: 422, response: { error: { details: { rule: 'RG-PAR-05' } } } });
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

const user = (id: string, roles: string[]): AuthUser => ({ id, phone: '+237690000009', platform_roles: roles });
const attestation = { id: 'att-1', quality: 'veterinaire', scope: 'plateforme', organisation_id: null, expires_on: '2028-12-01' };
const protocol = { kind: 'vaccination_protocol', code: 'proto_coop', steps: [{ code: 's1', disease: 'd', offset_days: 7 }] };
const sms = { kind: 'message_template', code: 'rappel', lang: 'fr', text: 'Bonjour' };
const rule = (r: string) => ({ status: 422, response: { error: { code: 'BUSINESS_RULE', details: { rule: r } } } });

describe('C-01 (SEC-PARC-07): the referent approval comes from an explicit role AND an active attestation', () => {
  const reviewOf = async (reviewer: AuthUser, attestations: unknown[]) => {
    const d = service({ pack: { code: 'pays.xx', level: 'pays', scope_ref: 'XX' }, content: orgDoc([]), status: 'en_revue', attestations });
    await d.svc.review(reviewer, 'v1', { decision: 'approuve' });
    return d;
  };
  const referentRows = (saved: Array<{ entity: string; row: unknown }>) =>
    saved.filter((s) => s.entity === ParamPublication.name && (s.row as { action: string }).action === 'referent_review').map((s) => s.row as { reason: string });

  it('platform_admin without referent_sanitaire is never logged as referent, even with an attestation', async () => {
    const { saved, queries } = await reviewOf(user('admin', ['platform_admin']), [attestation]);
    expect(referentRows(saved)).toEqual([]);
    expect(queries.some((q) => /expert_attestations/.test(q))).toBe(false);
  });

  it('referent_sanitaire without a platform attestation reviews no base pack (403, E-3); with param_reviewer an ordinary approval', async () => {
    await expect(reviewOf(user('ref', ['referent_sanitaire']), [])).rejects.toMatchObject({ status: 403 });
    await expect(reviewOf(user('ref', ['referent_sanitaire']), [{ ...attestation, scope: 'organisation', organisation_id: 'org-1' }])).rejects.toMatchObject({ status: 403 });
    const { saved, audits } = await reviewOf(user('ref', ['referent_sanitaire', 'param_reviewer']), []);
    expect(referentRows(saved)).toEqual([]);
    expect(saved.some((s) => s.entity === ParamReview.name)).toBe(true);
    expect(audits[0].entry.diff).toMatchObject({ studio_action: 'review', decision: 'approuve', attestation: null });
  });

  it('referent_sanitaire with an active attestation: logged with the attestation and the approved hash', async () => {
    const { saved, audits, queries } = await reviewOf(user('ref', ['referent_sanitaire']), [attestation]);
    const [row] = referentRows(saved);
    expect(JSON.parse(row.reason)).toMatchObject({ attestation_id: 'att-1', quality: 'veterinaire', scope: 'plateforme', content_hash: expect.stringMatching(/^[a-f0-9]{64}$/) });
    expect(audits[0].entry.diff).toMatchObject({ attestation: { id: 'att-1', quality: 'veterinaire', scope: 'plateforme' } });
    // Active, not expired, verified by someone else, in the scope of the pack.
    const sql = queries.find((q) => /expert_attestations/.test(q))!;
    expect(sql).toMatch(/status = 'active'/);
    expect(sql).toMatch(/verified_by <> user_id/);
    expect(sql).toMatch(/expires_on >= \$2::date/);
  });
});

describe('C-02 (SEC-PARC-12): an org pack that touches health content needs an attested referent', () => {
  const orgPack = { code: 'org.coop', level: 'org' as const, scope_ref: 'org-1', review_required: false };
  const admin = user('u-author', []);

  it('org draft adding a protocol, published directly by its admin (review not required) -> 422 RG-PAR-05', async () => {
    const { svc } = service({ pack: orgPack, content: orgDoc([protocol]), membership: { role: 'admin' } });
    await expect(svc.publish(admin, 'v1', {})).rejects.toMatchObject(rule('RG-PAR-05'));
  });

  it('a withdrawal period in any object counts as health content', async () => {
    const { svc } = service({ pack: orgPack, content: orgDoc([{ kind: 'task_template', code: 't', withdrawal_meat_days: 7 }]), membership: { role: 'admin' } });
    await expect(svc.publish(admin, 'v1', {})).rejects.toMatchObject(rule('RG-PAR-05'));
  });

  it('force_entities never lifts it', async () => {
    const { svc } = service({ pack: orgPack, content: orgDoc([protocol]), membership: { role: 'admin' } });
    await expect(svc.publish(admin, 'v1', { force_entities: { reason: 'forcer le passage' } })).rejects.toMatchObject(rule('RG-PAR-05'));
  });

  it('an org draft without health content keeps the existing path (published alone, up to the signature)', async () => {
    const { svc } = service({ pack: orgPack, content: orgDoc([{ kind: 'unit', code: 'sac_coop' }]), membership: { role: 'admin' }, signError: 'signature atteinte' });
    // Past RG-PAR-05 and the validation: the publication reaches the signature.
    await expect(svc.publish(admin, 'v1', {})).rejects.toThrow('signature atteinte');
  });

  it('M-1: a workflow, a message template, an alert rule or an i18n text of an org pack need the referent', async () => {
    for (const content of [orgDoc([{ kind: 'workflow', code: 'boarding_admission' }]), orgDoc([sms]), orgDoc([{ kind: 'alert_rule', code: 'disease_signal' }]), { ...orgDoc([]), i18n: { fr: { rage: 'Rage' } } }]) {
      const { svc } = service({ pack: orgPack, content, membership: { role: 'admin' } });
      await expect(svc.publish(admin, 'v1', {})).rejects.toMatchObject(rule('RG-PAR-05'));
    }
  });

  it('an approval logged before the fix (referent_review without attestation) does not count; an attested one does', async () => {
    const reviews = [{ reviewer_id: 'ref', decision: 'approuve', reviewed_at: new Date(1000) }];
    const base = { pack: orgPack, status: 'teste', membership: { role: 'admin' }, reviews };
    const legacy = service({ ...base, content: orgDoc([protocol]), publications: [{ action: 'referent_review', actor_id: 'ref', reason: null }] });
    await expect(legacy.svc.publish(admin, 'v1', {})).rejects.toMatchObject(rule('RG-PAR-05'));
    const unreadable = service({ ...base, content: orgDoc([protocol]), publications: [{ action: 'referent_review', actor_id: 'ref', reason: '{' }] });
    await expect(unreadable.svc.publish(admin, 'v1', {})).rejects.toMatchObject(rule('RG-PAR-05'));
    const content = orgDoc([null, protocol]);
    const line = (hash: string, at = new Date(1000)) => [{ action: 'referent_review', actor_id: 'ref', at, reason: JSON.stringify({ attestation_id: 'att-1', content_hash: hash }) }];
    // E-1: an approval of another content does not count.
    const otherHash = service({ ...base, content, publications: line(contentHash(orgDoc([protocol]))) });
    await expect(otherHash.svc.publish(admin, 'v1', {})).rejects.toMatchObject(rule('RG-PAR-05'));
    // E-1: withdrawn by a later refusal of the same reviewer.
    const refused = service({ ...base, content, publications: line(contentHash(content)), reviews: [...reviews, { reviewer_id: 'ref', decision: 'refuse', reviewed_at: new Date(2000) }] });
    await expect(refused.svc.publish(admin, 'v1', {})).rejects.toMatchObject(rule('RG-PAR-05'));
    // E-2: a referent line of an earlier round (before the version was created here) does not count.
    const earlier = service({ ...base, content, publications: line(contentHash(content), new Date(-1000)) });
    await expect(earlier.svc.publish(admin, 'v1', {})).rejects.toMatchObject(rule('RG-PAR-05'));
    const attested = service({ ...base, content, publications: line(contentHash(content)) });
    await expect(attested.svc.publish(admin, 'v1', {})).rejects.toMatchObject(rule('RG-PAR-01')); // past RG-PAR-05, stopped by the validation
  });
});

describe('C-03 (SEC-PARC-05) and 404 between Structures (Q-PARC-SEC-12)', () => {
  it('the author who lost the studio role neither edits nor submits his draft (403)', async () => {
    const { svc, saved } = service({ pack: { code: 'pays.xx', level: 'pays', scope_ref: 'XX' }, content: orgDoc([]) });
    const former = user('u-author', []);
    await expect(svc.patch(former, 'v1', { content: {} })).rejects.toMatchObject({ status: 403 });
    await expect(svc.submit(former, 'v1')).rejects.toMatchObject({ status: 403 });
    expect(saved).toEqual([]);
  });

  it('the author no longer member of the Structure gets a 404 whatever the status; a member who is not admin a 403', async () => {
    const outsider = service({ pack: { code: 'org.coop', level: 'org', scope_ref: 'org-1' }, content: orgDoc([]), status: 'publie' });
    const former = user('u-author', []);
    await expect(outsider.svc.patch(former, 'v1', { content: {} })).rejects.toMatchObject({ status: 404 });
    await expect(outsider.svc.submit(former, 'v1')).rejects.toMatchObject({ status: 404 });
    await expect(outsider.svc.review(former, 'v1', { decision: 'approuve' })).rejects.toMatchObject({ status: 404 });
    await expect(outsider.svc.publish(former, 'v1', {})).rejects.toMatchObject({ status: 404 });
    await expect(outsider.svc.get(former, 'v1')).rejects.toMatchObject({ status: 404 });
    await expect(outsider.svc.rollback(former, 'org.coop', { to_version: '0.1.0', reason: 'x' })).rejects.toMatchObject({ status: 404 });
    expect(outsider.saved).toEqual([]);
    const member = service({ pack: { code: 'org.coop', level: 'org', scope_ref: 'org-1' }, content: orgDoc([]), membership: { role: 'membre' } });
    await expect(member.svc.patch(former, 'v1', { content: {} })).rejects.toMatchObject({ status: 403 });
  });
});

describe('C-04 / C-05: edit journal with hashes and diff, scope_ref in the content', () => {
  it('an edit writes both hashes in param_publications and the RFC 6902 diff in audit_log; content carries scope_ref', async () => {
    const before = { ...orgDoc([sms]), scope_ref: 'org-1' };
    const { svc, saved, audits } = service({ pack: { code: 'org.coop', level: 'org', scope_ref: 'org-1' }, content: before, membership: { role: 'admin' } });
    const out = await svc.patch(user('u-author', []), 'v1', { content: orgDoc([{ ...sms, text: 'Salut' }]) as unknown as Record<string, unknown> });
    expect(out.content).toMatchObject({ pack: 'org.coop', version: '0.2.0', level: 'org', scope_ref: 'org-1' });
    const edit = saved.find((s) => s.entity === ParamPublication.name)!.row as { action: string; reason: string };
    expect(edit.action).toBe('edit');
    const hashes = JSON.parse(edit.reason);
    expect(hashes.hash_before).not.toBe(hashes.hash_after);
    expect(audits).toHaveLength(1);
    expect(audits[0].entry).toMatchObject({ entity: 'param_pack_version', entity_id: 'v1', action: 'update', actor_role: 'admin_structure' });
    expect(audits[0].entry.diff).toMatchObject({ studio_action: 'edit', pack: 'org.coop', scope_ref: 'org-1', ...hashes, patch: [{ op: 'replace', path: '/objects/0/text', value: 'Salut' }] });
  });
});

// Keep the imported entities referenced (repositories are looked up by class).
void ParamPublication;
void ParamReview;
