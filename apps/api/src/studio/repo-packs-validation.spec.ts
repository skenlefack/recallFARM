/**
 * Packs du depot (Q-PAR-WF-06 point 1) : chaque nouvelle version passe validatePack sans erreur, ne change que `override`
 * (et `version`) par rapport a la version servie gardee en fixture (ADR-007), et porte les verrous decides.
 */
import { readFileSync } from 'fs';
import { join, resolve } from 'path';
import { loadPacksFromDir } from '../params/engine/packs-loader';
import { PackDoc, ParamObject } from '../params/engine/types';
import { protocolIssues } from '../params/engine/reminders';
import { validatePack } from './pack-validation';

const fixtures = resolve(__dirname, '../../test/fixtures/packs-published');
const fixture = (f: string): PackDoc => JSON.parse(readFileSync(join(fixtures, f), 'utf8')) as PackDoc;
const repo = loadPacksFromDir();
const byCode = (code: string) => repo.find((p) => p.pack === code)!;
const previous: Record<string, string> = { 'pays.CM': 'pays.CM@1.2.0.json', 'global.core': 'global.core@1.0.0.json', 'filiere.volaille': 'filiere.volaille@1.1.0.json', 'filiere.canin': 'filiere.canin@1.1.0.json' };
const policy = (o: ParamObject | undefined, k: string) => (o?.override as Record<string, { policy: string }> | undefined)?.[k]?.policy;

describe('packs du depot, Q-PAR-WF-06 (1)', () => {
  it.each(Object.entries(previous))('%s : validatePack sans erreur, seul override change depuis la version servie', (code, file) => {
    const doc = byCode(code);
    const before = fixture(file);
    const published = repo.map((p) => ({ pack: p.pack, version: p.version }));
    const errors = (d: PackDoc) => validatePack(d, { code, level: d.level }, () => repo.map((p) => (p.pack === code ? d : p)), published, before).errors;
    // No new error. Known before this change: the ISO 4217 currency codes of global.core (XAF, XOF, EUR) fail the
    // studio's snake_case code rule (already the case for the served 1.0.0; reported, not changed here).
    const known = code === 'global.core' ? ['objects[26].code', 'objects[27].code', 'objects[28].code'] : [];
    expect(errors(doc).map((e) => e.path)).toEqual(known);
    expect(errors(doc)).toEqual(errors(before));
    const strip = (d: PackDoc) => JSON.stringify({ ...d, version: '', objects: d.objects.map(({ override: _o, ...rest }) => rest) });
    expect(strip(doc)).toBe(strip(before));
    expect(doc.version).toBe({ 'pays.CM': '1.3.0', 'global.core': '1.1.0', 'filiere.volaille': '1.2.0', 'filiere.canin': '1.2.0' }[code]);
  });

  it('verrous decides : chien_cm, chaque disease, chaque alert_rule, kpi:statut_rage', () => {
    const chien = byCode('pays.CM').objects.find((o) => o.code === 'chien_cm');
    for (const k of ['species', 'reference', 'mandatory', 'recurring', 'recurring.every_days', 'steps.disease', 'steps.offset_days', 'steps.certificate']) expect([k, policy(chien, k)]).toEqual([k, 'verrouillee']);
    expect([policy(chien, 'steps'), policy(chien, 'steps.route'), policy(chien, 'steps.note')]).toEqual(['ajout_seulement', 'libre', 'libre']);
    const diseases = byCode('global.core').objects.filter((o) => o.kind === 'disease');
    expect(diseases.length).toBeGreaterThan(0);
    for (const d of diseases) for (const k of ['species', 'notifiable', 'zoonosis', 'woah_code']) expect([d.code, k, policy(d, k)]).toEqual([d.code, k, 'verrouillee']);
    const rules = byCode('filiere.volaille').objects.filter((o) => o.kind === 'alert_rule');
    for (const r of rules) for (const k of ['when', 'source', 'severity', 'propose']) expect([r.code, k, policy(r, k)]).toEqual([r.code, k, 'verrouillee']);
    expect(policy(byCode('filiere.canin').objects.find((o) => o.code === 'statut_rage'), 'expr')).toBe('verrouillee');
  });
});

describe('temoin regle 8 (Q-PAR-WF-08) : aucun protocole des packs servis ni des versions publiees gardees sans element invalide', () => {
  it('protocolIssues = [] for every vaccination_protocol', () => {
    const docs = [...repo, ...Object.values(previous).map(fixture), fixture('pays.CM@1.0.0.json'), fixture('pays.CM@1.1.0.json')];
    const protocols = docs.flatMap((d) => d.objects.filter((o) => o.kind === 'vaccination_protocol'));
    expect(protocols.length).toBeGreaterThan(3);
    for (const p of protocols) expect([p.code, protocolIssues(p)]).toEqual([p.code, []]);
  });
});
