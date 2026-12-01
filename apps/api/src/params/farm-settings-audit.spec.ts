import { PackDoc } from './engine/types';
import { auditFarmSettings, withSources } from './farm-settings-audit';

const doc = (pack: string, version: string, objects: unknown[] = []): PackDoc => ({ pack, version, level: 'global', objects } as unknown as PackDoc);

describe('audit des reglages de ferme (Q-PAR-WF-06)', () => {
  it('withSources: a source replaces its pack only with a strictly higher version, order kept', () => {
    const stack = [doc('a', '1.0.0'), doc('b', '1.2.0')];
    const out = withSources(stack, [doc('b', '1.3.0'), doc('a', '1.0.0'), doc('c', '9.0.0')]);
    expect(out.map((d) => `${d.pack}@${d.version}`)).toEqual(['a@1.0.0', 'b@1.3.0']);
    expect(withSources(stack, [doc('b', '1.1.0')])).toEqual(stack);
  });

  it('one row per rejection, object null for trop_volumineux, the stack asked once per farm', async () => {
    const thing = doc('g', '1.0.0', [{ kind: 't', code: 'c', x: 1 }]);
    let calls = 0;
    const stackFor = async () => {
      calls++;
      return [thing];
    };
    const farms = [
      { id: 'f1', overrides: { 't:c': { x: 2 } } },
      { id: 'f2', overrides: { 't:c': { y: 'é'.repeat(20_000) } } },
      { id: 'f3', overrides: { 't:c': {} } },
    ];
    expect(await auditFarmSettings(farms, stackFor)).toEqual([
      { farm_id: 'f1', object: 't:c', property: 'x', reason: 'verrouillee' },
      { farm_id: 'f2', object: null, property: null, reason: 'trop_volumineux' },
    ]);
    expect(calls).toBe(3);
  });
});
