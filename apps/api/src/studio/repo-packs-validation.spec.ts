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
import { READ_ONLY_INBOUND_DEFAULT } from '../notifications/inbound.service';

const fixtures = resolve(__dirname, '../../test/fixtures/packs-published');
const fixture = (f: string): PackDoc => JSON.parse(readFileSync(join(fixtures, f), 'utf8')) as PackDoc;
const repo = loadPacksFromDir();
const byCode = (code: string) => repo.find((p) => p.pack === code)!;
const previous: Record<string, string> = { 'pays.CM': 'pays.CM@1.2.0.json', 'global.core': 'global.core@1.0.0.json', 'filiere.volaille': 'filiere.volaille@1.1.0.json', 'filiere.canin': 'filiere.canin@1.1.0.json' };
// Q-PAR-WF-06 (1) produced pays.CM 1.3.0 and global.core 1.1.0, now published and kept as fixtures (ADR-007); the repo
// carries pays.CM 1.4.0 (M-01) and global.core 1.3.0 (P1.4 MP-05 ; 1.2.0 of MP-03 published 2026-12-08, fixture), below.
const WF06_PUBLISHED: Record<string, string> = { 'pays.CM': 'pays.CM@1.3.0.json', 'global.core': 'global.core@1.1.0.json' };
const wf06Doc = (code: string): PackDoc => (WF06_PUBLISHED[code] ? fixture(WF06_PUBLISHED[code]) : byCode(code));
const policy = (o: ParamObject | undefined, k: string) => (o?.override as Record<string, { policy: string }> | undefined)?.[k]?.policy;

describe('packs du depot, Q-PAR-WF-06 (1)', () => {
  it.each(Object.entries(previous))('%s : validatePack sans erreur, seul override change depuis la version servie', (code, file) => {
    const doc = wf06Doc(code);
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
    const chien = wf06Doc('pays.CM').objects.find((o) => o.code === 'chien_cm');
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

/**
 * M-01 (Q-PAY-15, ADR-017, ADR-007) : pays.CM 1.4.0 = 1.3.0 publiee + moyen de paiement `carte`, ajoute apres le dernier
 * `payment_method` ; rien d'autre ne change (champs de premier niveau, objets, ordre, `override`).
 */
describe('pays.CM 1.4.0 (M-01) : seul le moyen carte est ajoute depuis 1.3.0', () => {
  const doc = byCode('pays.CM');
  const before = fixture('pays.CM@1.3.0.json');

  it('validatePack sans erreur, ni nouvelle erreur depuis 1.3.0', () => {
    const published = repo.map((p) => ({ pack: p.pack, version: p.version }));
    const errors = (d: PackDoc) => validatePack(d, { code: 'pays.CM', level: d.level }, () => repo.map((p) => (p.pack === 'pays.CM' ? d : p)), published, before).errors;
    expect(errors(doc)).toEqual([]);
    expect(errors(before)).toEqual([]);
  });

  it('version 1.3.0 -> 1.4.0, objet carte ajoute apres mtn_momo, tout le reste identique a l octet pres en JSON', () => {
    expect([before.version, doc.version]).toEqual(['1.3.0', '1.4.0']);
    const lastMethod = before.objects.map((o) => o.kind).lastIndexOf('payment_method');
    expect(before.objects[lastMethod].code).toBe('mtn_momo');
    expect(doc.objects[lastMethod + 1]).toEqual({ kind: 'payment_method', code: 'carte', label: 'Carte bancaire' });
    const without = { ...doc, version: before.version, objects: doc.objects.filter((_o, i) => i !== lastMethod + 1) };
    expect(JSON.stringify(without)).toBe(JSON.stringify(before));
    expect(doc.objects.filter((o) => o.kind === 'payment_method').map((o) => o.code)).toEqual(['orange_money', 'mtn_momo', 'carte']);
  });
});

/**
 * P1.4 MP-03 (D-11, ADR-018, ADR-007) : global.core 1.2.0 = 1.1.0 publiee + `retired: true` sur plan:decouverte (gardee pour
 * l'historique), objets `trial` et `entitlement_policy` et gabarits ajoutes apres le dernier `plan`, libelle i18n
 * `trial.label` ; rien d'autre ne change. 1.2.0 est publiee (production, 2026-12-08) et gardee en fixture (ADR-007).
 */
describe('global.core 1.2.0 (MP-03) : essai, politique des droits, Decouverte retiree, gabarits', () => {
  const doc = fixture('global.core@1.2.0.json');
  const before = fixture('global.core@1.1.0.json');
  const added = (d: PackDoc) => d.objects.filter((o) => ['trial', 'entitlement_policy', 'message_template'].includes(o.kind));

  it('validatePack : aucune nouvelle erreur depuis 1.1.0 (codes ISO 4217 deja signales), objets reconnus', () => {
    const published = repo.map((p) => ({ pack: p.pack, version: p.version }));
    const errors = (d: PackDoc) => validatePack(d, { code: 'global.core', level: 'global' }, () => repo.map((p) => (p.pack === 'global.core' ? d : p)), published, before).errors;
    expect(errors(doc)).toEqual(errors(before));
    expect(errors(doc).map((e) => e.path)).toEqual(['objects[26].code', 'objects[27].code', 'objects[28].code']);
  });

  it('version 1.1.0 -> 1.2.0 ; seuls changent retired de decouverte, les objets ajoutes apres le dernier plan et trial.label', () => {
    expect([before.version, doc.version]).toEqual(['1.1.0', '1.2.0']);
    const lastPlan = before.objects.map((o) => o.kind).lastIndexOf('plan');
    expect(lastPlan).toBe(before.objects.length - 1);
    expect(doc.objects.slice(lastPlan + 1)).toEqual(added(doc));
    expect(added(doc).map((o) => `${o.kind}:${o.code}:${o.channel ?? ''}:${o.lang ?? ''}`)).toEqual([
      'trial:essai_standard::', 'entitlement_policy:politique_droits::',
      'message_template:signup_code_email:email:fr', 'message_template:signup_code_email:email:en',
      'message_template:signup_code_sms:sms:fr', 'message_template:signup_code_sms:sms:en',
      'message_template:signup_existing_sms:sms:fr', 'message_template:signup_existing_sms:sms:en',
      'message_template:trial_notice:app:fr', 'message_template:trial_notice:app:en',
      'message_template:trial_notice:email:fr', 'message_template:trial_notice:email:en',
      'message_template:read_only_notice:app:fr', 'message_template:read_only_notice:app:en',
      'message_template:read_only_notice:email:fr', 'message_template:read_only_notice:email:en',
    ]);
    const decouverte = doc.objects.findIndex((o) => o.kind === 'plan' && o.code === 'decouverte');
    expect(doc.objects[decouverte]).toEqual({ ...before.objects[decouverte], retired: true });
    const restored = {
      ...doc,
      version: before.version,
      objects: doc.objects.slice(0, lastPlan + 1).map((o, i) => (i === decouverte ? before.objects[i] : o)),
      i18n: { fr: { ...doc.i18n!.fr }, en: { ...doc.i18n!.en } },
    };
    expect([restored.i18n.fr['trial.label'], restored.i18n.en['trial.label']]).toEqual(['Essai gratuit {{duration_days}} jours', 'Free {{duration_days}}-day trial']);
    delete restored.i18n.fr['trial.label'];
    delete restored.i18n.en['trial.label'];
    expect(JSON.stringify(restored)).toBe(JSON.stringify(before));
  });

  it('SMS sans accent (GSM-7 sur, comme les gabarits du pays) ; e-mails avec objet ; aucune devise ni montant', () => {
    for (const t of added(doc).filter((o) => o.kind === 'message_template')) {
      if (t.channel === 'sms') expect([t.code, /^[\x20-\x7E]*$/.test(t.text as string)]).toEqual([t.code, true]);
      if (t.channel === 'email') expect([t.code, typeof t.subject]).toEqual([t.code, 'string']);
      expect(`${t.subject ?? ''} ${t.text}`).not.toMatch(/FCFA|XAF|\d+\s*(F|francs)/);
    }
  });
});

/**
 * P1.4 MP-05 (D-11 point 10, Q-D14-02, purge-decouverte.criteria.json 1.3.0, ADR-007) : global.core 1.3.0 = 1.2.0 publiee +
 * gabarits du preavis de purge `purge_notice_email` et `purge_notice_sms` (fr, en), ajoutes apres le dernier gabarit ;
 * rien d'autre ne change (aucun plan, aucun protocole : rien a recalculer).
 */
describe('global.core 1.3.0 (MP-05) : gabarits du preavis de purge', () => {
  const doc = fixture('global.core@1.3.0.json');
  const before = fixture('global.core@1.2.0.json');

  it('validatePack : aucune nouvelle erreur depuis 1.2.0 (codes ISO 4217 deja signales)', () => {
    const published = repo.map((p) => ({ pack: p.pack, version: p.version }));
    const errors = (d: PackDoc) => validatePack(d, { code: 'global.core', level: 'global' }, () => repo.map((p) => (p.pack === 'global.core' ? d : p)), published, before).errors;
    expect(errors(doc)).toEqual(errors(before));
    expect(errors(doc).map((e) => e.path)).toEqual(['objects[26].code', 'objects[27].code', 'objects[28].code']);
  });

  it('version 1.2.0 -> 1.3.0 ; seuls les quatre gabarits (fin de objects) et la cle i18n lecture_seule_canal s ajoutent, tout le reste identique en JSON', () => {
    expect([before.version, doc.version]).toEqual(['1.2.0', '1.3.0']);
    expect(before.objects[before.objects.length - 1].kind).toBe('message_template');
    const added = doc.objects.slice(before.objects.length);
    expect(added.map((o) => `${o.kind}:${o.code}:${o.channel}:${o.lang}`)).toEqual([
      'message_template:purge_notice_email:email:fr', 'message_template:purge_notice_email:email:en',
      'message_template:purge_notice_sms:sms:fr', 'message_template:purge_notice_sms:sms:en',
    ]);
    const restored = {
      ...doc,
      version: before.version,
      objects: doc.objects.slice(0, before.objects.length),
      i18n: { fr: { ...doc.i18n!.fr }, en: { ...doc.i18n!.en } },
    };
    delete restored.i18n.fr.lecture_seule_canal;
    delete restored.i18n.en.lecture_seule_canal;
    expect(JSON.stringify(restored)).toBe(JSON.stringify(before));
  });

  /**
   * Cle i18n lecture_seule_canal (BE-05, requests.md 2026-12-09) : texte court qui clot une ecriture refusee en lecture
   * seule sur un canal entrant (reponse SMS, fin de session USSD), lu par InboundService.readOnlyText (label, fr par
   * defaut). Le francais est celui du repli du code (READ_ONLY_INBOUND_DEFAULT) ; un segment GSM-7 (GSM 03.38 : `à` est
   * dans l'alphabet de base), 160 caracteres au plus avec le prefixe « RecallFarm: » de la reponse SMS.
   */
  it('lecture_seule_canal : fr = repli du code, en present, un segment GSM-7 avec le prefixe RecallFarm:', () => {
    const fr = doc.i18n!.fr.lecture_seule_canal;
    const en = doc.i18n!.en.lecture_seule_canal;
    expect([fr, en]).toEqual([READ_ONLY_INBOUND_DEFAULT, 'Read-only: pay to keep adding records.']);
    const gsm7 = /^[A-Za-z0-9 @£$¥èéùìòÇØøÅåÄÖÑÜ§äöñüà\n!"#%&'()*+,\-./:;<=>?_]*$/;
    for (const t of [fr, en]) {
      expect([t, gsm7.test(t), `RecallFarm: ${t}`.length <= 160]).toEqual([t, true, true]);
    }
    expect(gsm7.test('Lecture seule : payez pour continuer â saisir.')).toBe(false);
    expect(before.i18n!.fr.lecture_seule_canal).toBeUndefined();
  });

  it('SMS ASCII (GSM-7 sur) ; e-mails avec objet ; aucune devise ni montant ; variables date et lien seulement', () => {
    for (const t of doc.objects.slice(before.objects.length)) {
      if (t.channel === 'sms') expect([t.lang, /^[\x20-\x7E]*$/.test(t.text as string), t.subject]).toEqual([t.lang, true, undefined]);
      if (t.channel === 'email') expect([t.lang, typeof t.subject]).toEqual([t.lang, 'string']);
      const all = `${t.subject ?? ''} ${t.text}`;
      expect(all).not.toMatch(/FCFA|XAF|\d+\s*(F|francs)/);
      expect([...new Set(all.match(/\{\{[^}]*\}\}/g))].sort()).toEqual(['{{date}}', '{{link}}']);
    }
  });
});

/**
 * P1.4 MP-06 (SEC-05 C24, auth-mot-de-passe 0.4.0 x-sms.auth_password_changed, ADR-007) : global.core 1.4.0 = 1.3.0 (fixture,
 * publiee dans les bases construites depuis int/P1.4-v3) + gabarit SMS `auth_password_changed` (fr, en) en fin de objects ;
 * rien d'autre ne change.
 */
describe('global.core 1.4.0 (MP-06) : SMS auth_password_changed', () => {
  const doc = byCode('global.core');
  const before = fixture('global.core@1.3.0.json');

  it('validatePack : aucune nouvelle erreur depuis 1.3.0 (codes ISO 4217 deja signales)', () => {
    const published = repo.map((p) => ({ pack: p.pack, version: p.version }));
    const errors = (d: PackDoc) => validatePack(d, { code: 'global.core', level: 'global' }, () => repo.map((p) => (p.pack === 'global.core' ? d : p)), published, before).errors;
    expect(errors(doc)).toEqual(errors(before));
    expect(errors(doc).map((e) => e.path)).toEqual(['objects[26].code', 'objects[27].code', 'objects[28].code']);
  });

  it('version 1.3.0 -> 1.4.0 ; deux gabarits SMS ajoutes en fin de objects, nom d ecran de purge_notice_email (D-15), tout le reste identique en JSON', () => {
    expect([before.version, doc.version]).toEqual(['1.3.0', '1.4.0']);
    const added = doc.objects.slice(before.objects.length);
    expect(added.map((o) => `${o.kind}:${o.code}:${o.channel}:${o.lang}`)).toEqual([
      'message_template:auth_password_changed:sms:fr', 'message_template:auth_password_changed:sms:en',
    ]);
    // D-15 Q-V3-MP05-01 (MP-07) : l'e-mail de preavis nomme l'ecran mobile par son vrai nom ; seul ce libelle change depuis 1.3.0.
    const renamed = (o: ParamObject) =>
      o.kind === 'message_template' && o.code === 'purge_notice_email'
        ? { ...o, text: (o.text as string).replace('(Formules)', '(Mes formules)').replace('(Plans)', '(My plans)') }
        : o;
    const changed = doc.objects.slice(0, before.objects.length).filter((o, i) => JSON.stringify(o) !== JSON.stringify(before.objects[i]));
    expect(changed.map((o) => `${o.code}:${o.lang}`)).toEqual(['purge_notice_email:fr', 'purge_notice_email:en']);
    const restored = { ...doc, version: before.version, objects: doc.objects.slice(0, before.objects.length).map(renamed) };
    expect(JSON.stringify(restored)).toBe(JSON.stringify(before));
  });

  it('SMS ASCII sans objet, un segment, aucune variable ni lien ni adresse', () => {
    for (const t of doc.objects.slice(before.objects.length)) {
      const text = t.text as string;
      expect([t.lang, /^[\x20-\x7E]*$/.test(text), text.length <= 160, t.subject]).toEqual([t.lang, true, true, undefined]);
      expect(text).not.toMatch(/\{\{|https?:|@/);
    }
  });
});

describe('temoin regle 8 (Q-PAR-WF-08) : aucun protocole des packs servis ni des versions publiees gardees sans element invalide', () => {
  it('protocolIssues = [] for every vaccination_protocol', () => {
    const docs = [...repo, ...Object.values(previous).map(fixture), fixture('pays.CM@1.0.0.json'), fixture('pays.CM@1.1.0.json'), fixture('pays.CM@1.3.0.json')];
    const protocols = docs.flatMap((d) => d.objects.filter((o) => o.kind === 'vaccination_protocol'));
    expect(protocols.length).toBeGreaterThan(3);
    for (const p of protocols) expect([p.code, protocolIssues(p)]).toEqual([p.code, []]);
  });
});
