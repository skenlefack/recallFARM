import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { protocolsToRecompute } from './recompute-scope';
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
  ])('a changed %s (read by the reminder engine): every protocol of both versions', (_k, o1, o2) => {
    expect(protocolsToRecompute(pack([proto('a'), proto('z'), o1]), pack([proto('a'), proto('b'), o2]))).toEqual(['a', 'b', 'z']);
  });

  it('first install of a pack (nothing served before): every protocol of the new version', () => {
    expect(protocolsToRecompute(null, pack([proto('b'), proto('a'), { kind: 'disease', code: 'd' }]))).toEqual(['a', 'b']);
  });

  it('a pack without objects array is read as empty', () => {
    expect(protocolsToRecompute({ pack: 'x', version: '1.0.0', level: 'pays' } as unknown as PackDoc, pack([]))).toEqual([]);
  });
});
