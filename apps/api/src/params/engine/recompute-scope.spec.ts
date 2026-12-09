import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { protocolsToRecompute, protocolsToRecomputeFrom } from './recompute-scope';
import { PackDoc } from './types';

const proto = (code: string, offset = 7) => ({ kind: 'vaccination_protocol', code, steps: [{ code: 's', disease: 'd', offset_days: offset }] });
const pack = (objects: unknown[], extra: Record<string, unknown> = {}): PackDoc =>
  ({ pack: 'pays.X', version: '1.0.0', level: 'pays', objects, ...extra }) as unknown as PackDoc;

describe('protocolsToRecompute (revue v8 M-2)', () => {
  it('pays.CM 1.0.0 (published) -> 1.1.0 (source, phone block only): nothing to recompute', () => {
    const root = resolve(__dirname, '../../../');
    const v100 = JSON.parse(readFileSync(join(root, 'test/fixtures/packs-published/pays.CM@1.0.0.json'), 'utf8'));
    const v110 = JSON.parse(readFileSync(join(root, '../../packages/params/packs/pays.CM.json'), 'utf8'));
    expect(protocolsToRecompute(v100, v110)).toEqual([]);
  });

  it('only the protocols whose content changed (added and removed included), key order ignored', () => {
    const before = pack([proto('a'), proto('b'), { kind: 'message_template', code: 'm', text: 'x' }]);
    const after = pack([{ steps: proto('a').steps, code: 'a', kind: 'vaccination_protocol' }, proto('b', 8), proto('c'), { kind: 'message_template', code: 'm', text: 'y' }]);
    expect(protocolsToRecompute(before, after)).toEqual(['b', 'c']);
    expect(protocolsToRecompute(after, before)).toEqual(['b', 'c']);
  });

  it.each([
    ['disease', { kind: 'disease', code: 'd', label: 'D' }, { kind: 'disease', code: 'd', label: 'D2' }],
    ['reminder_plan', { kind: 'reminder_plan', code: 'p', offsets_days: [-1] }, { kind: 'reminder_plan', code: 'p', offsets_days: [-7, -1] }],
    ['plan', { kind: 'plan', code: 'pro', features: [] }, { kind: 'plan', code: 'pro', features: ['sms'] }],
  ])('a changed %s (read by the reminder engine): the served protocols that depend on it', (_k, o1, o2) => {
    expect(protocolsToRecompute(pack([proto('a'), proto('z'), o1]), pack([proto('a'), proto('b'), o2]))).toEqual(['a', 'b', 'z']);
  });

  it('first install of a pack (nothing served before): every protocol of the new version', () => {
    expect(protocolsToRecompute(null, pack([proto('b'), proto('a'), { kind: 'disease', code: 'd' }]))).toEqual(['a', 'b']);
  });

  it('a pack without objects array is read as empty', () => {
    expect(protocolsToRecompute({ pack: 'x', version: '1.0.0', level: 'pays' } as unknown as PackDoc, pack([]))).toEqual([]);
  });

  it('N-1: a disease changed in global.core targets the served protocols of OTHER packs that schedule it', () => {
    const root = resolve(__dirname, '../../../../../packages/params/packs');
    const read = (f: string): PackDoc => JSON.parse(readFileSync(join(root, f), 'utf8'));
    const global = read('global.core.json');
    const served = ['global.core.json', 'filiere.volaille.json', 'filiere.canin.json', 'pays.CM.json'].map(read);
    const next = { ...global, version: '1.0.1', objects: global.objects.map((o) => (o.kind === 'disease' && o.code === 'variole_aviaire' ? { ...o, notifiable: true } : o)) } as PackDoc;
    expect(protocolsToRecompute(global, next, served)).toEqual(['volaille_ponte_cm']);
    const rage = { ...global, version: '1.0.1', objects: global.objects.map((o) => (o.kind === 'disease' && o.code === 'rage' ? { ...o, notifiable: false } : o)) } as PackDoc;
    expect(protocolsToRecompute(global, rage, served)).toEqual(['chien_cm']);
    const plan = { ...global, version: '1.0.1', objects: global.objects.map((o, i) => (o.kind === 'plan' && i === global.objects.findIndex((x) => x.kind === 'plan') ? { ...o, rank: 99 } : o)) } as PackDoc;
    expect(protocolsToRecompute(global, plan, served)).toEqual(['chien_cm', 'volaille_chair_cm', 'volaille_ponte_cm']);
  });

  it('a protocol without steps array nor recurrence never depends on a disease', () => {
    const bare = { kind: 'vaccination_protocol', code: 'bare' };
    const withRec = { kind: 'vaccination_protocol', code: 'rec', recurring: { disease: 'd' } };
    expect(protocolsToRecompute(pack([{ kind: 'disease', code: 'd' }]), pack([{ kind: 'disease', code: 'd', x: 1 }]), [pack([bare, withRec])])).toEqual(['rec']);
  });

  it('m-4: union over every served version of the pack, progressive rollouts included', () => {
    const base = pack([proto('a', 7), proto('b', 7)]);
    const pilot = pack([proto('a', 9), proto('b', 7)], { version: '1.2.0' });
    const next = pack([proto('a', 7), proto('b', 7)], { version: '1.1.1', phone: { calling_code: '1' } });
    // Against the base alone nothing changes; the farms of the abandoned pilot had protocol a at offset 9.
    expect(protocolsToRecompute(base, next)).toEqual([]);
    expect(protocolsToRecomputeFrom([base, pilot], next, [next])).toEqual(['a']);
    expect(protocolsToRecomputeFrom([], next, [next])).toEqual(['a', 'b']);
  });
});

describe('protocolsToRecompute: a policy-only change (Q-PAR-WF-06, ADR-007)', () => {
  const root = resolve(__dirname, '../../../../../packages/params/packs');
  const read = (f: string): PackDoc => JSON.parse(readFileSync(join(root, f), 'utf8'));
  const fixture = (f: string): PackDoc => JSON.parse(readFileSync(resolve(__dirname, '../../../test/fixtures/packs-published', f), 'utf8'));

  it('disease:rage with an override added: no protocol without a farm setting on it, chien_cm when a farm targets it', () => {
    const global = fixture('global.core@1.0.0.json');
    const served = [global, read('filiere.volaille.json'), read('filiere.canin.json'), read('pays.CM.json')];
    const next = { ...global, version: '1.1.0', objects: global.objects.map((o) => (o.kind === 'disease' && o.code === 'rage' ? { ...o, override: { notifiable: { policy: 'verrouillee' } } } : o)) } as PackDoc;
    expect(protocolsToRecompute(global, next, served)).toEqual([]);
    expect(protocolsToRecompute(global, next, served, new Set(['disease:rage']))).toEqual(['chien_cm']);
    expect(protocolsToRecomputeFrom([global], next, served, new Set(['disease:newcastle']))).toEqual([]);
    // A content change next to the policies still counts, with or without farm settings.
    const both = { ...next, objects: next.objects.map((o) => (o.code === 'rage' ? { ...o, notifiable: false } : o)) } as PackDoc;
    expect(protocolsToRecompute(global, both, served)).toEqual(['chien_cm']);
  });

  it('the four served versions of Q-PAR-WF-06 (1) change policies only: nothing to recompute without farm settings', () => {
    const pairs: Array<[string, string]> = [
      ['pays.CM@1.2.0.json', 'pays.CM.json'],
      ['filiere.volaille@1.1.0.json', 'filiere.volaille.json'],
      ['filiere.canin@1.1.0.json', 'filiere.canin.json'],
    ];
    // global.core 1.1.0 (Q-PAR-WF-06) is now published and kept as a fixture; the repository carries 1.2.0 (P1.4, below).
    const served = [fixture('global.core@1.1.0.json'), ...['filiere.volaille.json', 'filiere.canin.json', 'pays.CM.json'].map(read)];
    for (const [before, after] of pairs) expect(protocolsToRecompute(fixture(before), read(after), served)).toEqual([]);
    expect(protocolsToRecompute(fixture('global.core@1.0.0.json'), fixture('global.core@1.1.0.json'), served)).toEqual([]);
    expect(protocolsToRecompute(fixture('pays.CM@1.2.0.json'), read('pays.CM.json'), served, new Set(['vaccination_protocol:chien_cm']))).toEqual(['chien_cm']);
  });
});

describe('protocolsToRecompute: global.core 1.2.0 (P1.4 MP-03, ADR-018)', () => {
  const root = resolve(__dirname, '../../../../../packages/params/packs');
  const read = (f: string): PackDoc => JSON.parse(readFileSync(join(root, f), 'utf8'));
  const fixture = (f: string): PackDoc => JSON.parse(readFileSync(resolve(__dirname, '../../../test/fixtures/packs-published', f), 'utf8'));
  const served = ['global.core.json', 'filiere.volaille.json', 'filiere.canin.json', 'pays.CM.json'].map(read);
  const allProtocols = [...new Set(served.flatMap((d) => d.objects.filter((o) => o.kind === 'vaccination_protocol').map((o) => o.code)))].sort();

  // 1.2.0 is published (production, 2026-12-08) and kept as a fixture (ADR-007); 1.3.0 (MP-05) is kept as a fixture too; the repository carries 1.4.0 (MP-06, below).
  it('trial, entitlement_policy and message templates alone recompute nothing', () => {
    const before = fixture('global.core@1.1.0.json');
    const next = fixture('global.core@1.2.0.json');
    const plansAsBefore = { ...next, objects: next.objects.map((o) => (o.kind === 'plan' ? before.objects.find((b) => b.kind === 'plan' && b.code === o.code)! : o)) } as PackDoc;
    expect(protocolsToRecompute(before, plansAsBefore, served)).toEqual([]);
  });

  it('the retired mark of plan:decouverte is a plan change: every served protocol is recomputed once at publication (questions.md Q-ESSAI-MP-02)', () => {
    expect(allProtocols.length).toBeGreaterThan(0);
    expect(protocolsToRecompute(fixture('global.core@1.1.0.json'), fixture('global.core@1.2.0.json'), served)).toEqual(allProtocols);
  });

  it('global.core 1.3.0 (MP-05): the purge notice templates alone recompute nothing', () => {
    const before = fixture('global.core@1.2.0.json');
    const next = fixture('global.core@1.3.0.json');
    expect([before.version, next.version]).toEqual(['1.2.0', '1.3.0']);
    expect(protocolsToRecompute(before, next, served)).toEqual([]);
  });

  it('global.core 1.4.0 (MP-06): the auth_password_changed SMS template alone recomputes nothing', () => {
    const before = fixture('global.core@1.3.0.json');
    const next = read('global.core.json');
    expect([before.version, next.version]).toEqual(['1.3.0', '1.4.0']);
    expect(protocolsToRecompute(before, next, served)).toEqual([]);
  });
});
