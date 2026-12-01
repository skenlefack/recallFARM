import { loadPacksFromDir } from './engine/packs-loader';
import { selectPacks } from './engine/resolution';
import { PackDoc } from './engine/types';
import { auditFarmSettings, readOnlyUrl, withSources } from './farm-settings-audit';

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

  it('withSources: a new source applying to the farm joins the stack (filiere by speculation, country), one that does not apply stays out, order of selectPacks', () => {
    const g = doc('g', '1.0.0');
    const fil = { pack: 'filiere.ovin', version: '1.0.0', level: 'filiere', speculations: [{ code: 'ovin' }], objects: [] } as unknown as PackDoc;
    const pays = { pack: 'pays.SN', version: '1.0.0', level: 'pays', country: 'SN', objects: [] } as unknown as PackDoc;
    const orgSrc = { pack: 'org.x', version: '1.0.0', level: 'org', objects: [] } as unknown as PackDoc;
    const farm = { id: 'f', country: 'SN', speculations: ['ovin'], organisation_id: null };
    expect(withSources([g], [fil, pays, orgSrc], farm).map((d) => d.pack)).toEqual(['g', 'filiere.ovin', 'pays.SN']);
    expect(withSources([g], [fil, pays], { ...farm, country: 'CM', speculations: ['chien'] }).map((d) => d.pack)).toEqual(['g']);
    expect(withSources([g], [], farm)).toEqual([g]);
  });

  it('readOnlyUrl: read-only session, the options already in the URL are kept', () => {
    expect(new URL(readOnlyUrl('postgres://u:p@h:5432/d')).searchParams.get('options')).toBe('-c default_transaction_read_only=on');
    expect(new URL(readOnlyUrl('postgres://u:p@h:5432/d?options=-c%20statement_timeout%3D0&sslmode=require')).searchParams.get('options')).toBe('-c statement_timeout=0 -c default_transaction_read_only=on');
    expect(new URL(readOnlyUrl('postgres://u:p@h:5432/d?sslmode=require')).searchParams.get('sslmode')).toBe('require');
  });

  it('same result as the route for an inert element already stored (m1): element_invalide rows', async () => {
    const stack = selectPacks(loadPacksFromDir(), { country: 'CM', speculations: ['chien'] });
    const farms = [{ id: 'f9', overrides: { 'vaccination_protocol:chien_cm': { steps: [{ code: 's9', route: 'orale' }] } } }];
    expect(await auditFarmSettings(farms, async () => stack)).toEqual([
      { farm_id: 'f9', object: 'vaccination_protocol:chien_cm', property: 'steps.s9.offset_days', reason: 'element_invalide' },
      { farm_id: 'f9', object: 'vaccination_protocol:chien_cm', property: 'steps.s9.disease', reason: 'element_invalide' },
    ]);
  });
});
