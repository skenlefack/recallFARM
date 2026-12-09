// D-14 / ADR-021 : rappels par e-mail d'abord, SMS en secours. Contrat d'abord : regle 6 revisee (ENGINES.md §2), vecteurs
// `delivery_plan` rejoues sur l'oracle de l'architecte, schemas des objets de pack `reminder_plan` et `message_template`,
// specification de l'ordonnanceur (docs/contracts/rappels-email.spec.json).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readJson, makeValidator, unknownKeywords, ROOT } from '../payment-aggregators/lib/schema-validator.mjs';
import { notificationPlan } from './lib/delivery-oracle.mjs';

const VEC = readJson('packages/params/vectors/reminders.json');
const SPEC = readJson('docs/contracts/rappels-email.spec.json');
const PLAN_S = readJson('docs/contracts/schemas/pack-objet-plan-rappels.schema.json');
const TPL_S = readJson('docs/contracts/schemas/pack-objet-gabarit-message.schema.json');
const CM = readJson('packages/params/packs/pays.CM.json');
const VP = makeValidator(PLAN_S);
const VT = makeValidator(TPL_S);
const DP = VEC.delivery_plan;
const planOf = (c) => (c.plan === 'base_plan' ? DP.base_plan : c.plan);
const cmPlan = CM.objects.find((o) => o.kind === 'reminder_plan');

test('vecteurs delivery_plan : chaque cas est exact selon la regle 6 revisee (oracle)', () => {
  assert.ok(DP.cases.length >= 10);
  for (const c of DP.cases) assert.deepEqual(notificationPlan(planOf(c), c.reminder_due_date, c.entitlements, c.contact), c.expected, c.name);
});

test('compatibilite : notification_plan existant reste exact avec le plan actuel ET avec le plan pays.CM 1.5.0 propose (contact absent)', () => {
  const np = VEC.notification_plan;
  for (const plan of [cmPlan, SPEC.pack_example.reminder_plan]) {
    assert.deepEqual(notificationPlan(plan, np.reminder_due_date, np.entitlements), np.expected);
    assert.deepEqual(notificationPlan(plan, np.reminder_due_date, []), np.expected_without_sms);
  }
  assert.deepEqual(DP.base_plan, Object.fromEntries(Object.entries(SPEC.pack_example.reminder_plan).filter(([k]) => ['kind', 'code', 'offsets_days', 'channels', 'channel_priority'].includes(k))));
});

test('contre-epreuves : les vecteurs detectent un e-mail sans preuve d adresse et un ordre code en dur', () => {
  const c = DP.cases.find((x) => /non verifiee/.test(x.name));
  assert.notDeepEqual(notificationPlan(planOf(c), c.reminder_due_date, c.entitlements, c.contact, { emailNeedsProof: false }), c.expected);
  const o = DP.cases.find((x) => /ordre vient du pack/.test(x.name));
  const forced = { ...o.plan, channel_priority: ['email', 'sms'] };
  assert.notDeepEqual(notificationPlan(forced, o.reminder_due_date, o.entitlements, o.contact), o.expected);
  for (const name of ['adresse verifiee et rappels_sms', 'sans aucune fonction', 'whatsapp exige', "'*' n'accorde pas"]) assert.ok(DP.cases.some((x) => x.name.includes(name)), name);
});

test('ENGINES.md : regle 6 revisee ecrite (D-14), ecart TS/Dart tranche ; CHANGELOG des vecteurs', () => {
  const md = readFileSync(resolve(ROOT, 'packages/params/ENGINES.md'), 'utf8');
  for (const k of ['révisée D-14', 'contact.email_verified === true', 'channel_priority', '`fallback` **seulement s\'il n\'est pas vide**', 'rappels_whatsapp', 'triés par ordre croissant']) assert.ok(md.includes(k), k);
  const cl = readFileSync(resolve(ROOT, 'packages/params/vectors/CHANGELOG.md'), 'utf8');
  assert.match(cl, /delivery_plan/);
  assert.match(cl, /D-14/);
});

test('schema reminder_plan : plan actuel et plan 1.5.0 valides ; canal inconnu, priorite trop courte, decalage non entier refuses', () => {
  for (const s of [PLAN_S, TPL_S]) assert.deepEqual(unknownKeywords(s), []);
  assert.deepEqual(VP.errors(cmPlan), []);
  const ex = SPEC.pack_example.reminder_plan;
  assert.deepEqual(VP.errors(ex), []);
  for (const bad of [
    { ...ex, channels: { 0: ['app', 'pigeon'] } },
    { ...ex, channel_priority: ['email'] },
    { ...ex, channel_priority: ['email', 'app'] },
    { ...ex, offsets_days: [0, 1.5] },
    { ...ex, kind: 'trial' },
  ]) assert.equal(VP.valid(bad), false, JSON.stringify(bad).slice(0, 120));
});

test('schema message_template : rappel_email fr et en (sujet obligatoire), SMS sans sujet, aucun numero ni adresse dans le texte', () => {
  const tpls = SPEC.pack_example.templates;
  assert.deepEqual(tpls.map((t) => `${t.code}/${t.channel}/${t.lang}`).sort(), ['rappel_email/email/en', 'rappel_email/email/fr']);
  for (const t of tpls) assert.deepEqual(VT.errors(t), [], t.lang);
  for (const t of CM.objects.filter((o) => o.kind === 'message_template')) assert.deepEqual(VT.errors(t), [], `${t.code}/${t.lang} du pack actuel`);
  const fr = tpls[0];
  const { subject, ...sansSujet } = fr;
  assert.equal(VT.valid(sansSujet), false, 'e-mail sans sujet');
  assert.equal(VT.valid({ ...fr, text: 'Bonjour {{full_name}}' }), false, 'nom dans le texte');
  assert.equal(VT.valid({ ...fr, text: 'Appelez {{phone}}' }), false, 'numero dans le texte');
  assert.equal(VT.valid({ ...fr, channel: 'sms' }), false, 'SMS avec sujet');
  const vars = (t) => [...t.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]).sort();
  const sms = CM.objects.find((o) => o.code === 'rappel_sms' && o.lang === 'fr');
  for (const t of tpls) assert.deepEqual([...new Set(vars(t.text))], [...new Set(vars(sms.text))], 'memes variables que rappel_sms');
});

test('ordonnanceur : adresse utilisable, repli seulement apres echec ou rebond le meme jour, idempotence, journal, alertes, autres avis', () => {
  const s = SPEC.scheduler;
  assert.match(SPEC.contact.usable_email, /email_verified_at non nul/);
  assert.match(SPEC.contact.usable_email, /contact\.recent_bounce/);
  assert.match(SPEC.contact.no_feature, /aucune fonction/);
  assert.match(s.fallback, /echoue ou rebondi/);
  assert.match(s.fallback, /inconnu : aucun repli/);
  assert.match(s.fallback, /MEME jour local/);
  assert.match(s.fallback, /heures calmes/);
  assert.match(s.idempotence, /\(reminder_id, plan_offset, channel\)/);
  assert.match(s.journal, /outbound_messages/);
  assert.match(s.template, /rappel_email/);
  assert.match(s.budget, /ne consomment pas SIG-L12/);
  assert.match(SPEC.alerts.rule, /channel_priority/);
  assert.match(SPEC.alerts.rule, /Q-D14-01/);
  assert.match(SPEC.other_notifications.purge_notice, /Q-D14-02 \(TRANCHEE par le PO/);
  assert.match(SPEC.other_notifications.purge_notice, /n'est PAS un rappel : traitement T-01 \(gestion du compte\), pas de filtre consent_filter/);
  assert.match(SPEC.other_notifications.purge_notice, /ENVOYES ENSEMBLE, sans repli/);
  assert.match(SPEC.other_notifications.purge_notice, /\(compte, passe, canal\)/);
  assert.match(SPEC.pack_example.pack, /pays\.CM 1\.5\.0/);
  assert.match(SPEC.compatibility.resolution_vector, /pays\.CM@1\.5\.0/);
  assert.match(SPEC.volumetry, /Q-D14-03/);
});

test('alerte critique (Q-D14-01, PO 2026-12-08) : push + tous les canaux externes permis EN MEME TEMPS, sans repli, idempotence par (alerte, canal)', () => {
  const a = SPEC.alerts;
  assert.match(a.rule, /TRANCHEE/);
  assert.match(a.rule, /EN MEME TEMPS, sans chaine de repli/);
  assert.match(a.rule, /contact\.usable_email/);
  assert.match(a.rule, /SMS si permis par les droits et le pays comme aujourd'hui/);
  assert.match(a.rule, /ne s'appliquent qu'aux rappels/);
  assert.match(a.no_fallback, /ne declenche rien de plus/);
  assert.match(a.idempotence, /\(alert_event_id, channel\)/);
  assert.doesNotMatch(a.rule, /repli immediat|dans les 60 minutes/, 'ancienne hypothese retiree');
  const adr = readFileSync(resolve(ROOT, 'docs/adr/ADR-021-rappels-email-prioritaire.md'), 'utf8');
  assert.match(adr, /Q-D14-01, TRANCHEE/);
  const lot = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4-email.md'), 'utf8');
  const be = lot.split('\n').find((l) => l.startsWith('| IOT-EM-01 | iot-edge |'));
  assert.match(be, /e-mail ET SMS a la meme passe/);
});

test('revue D-14 B-1 (PO 2026-12-08) : consentement aux rappels exige pour l e-mail, registre T-03 et transfert Postmark ecrits', () => {
  assert.match(SPEC.contact.consent, /conditionne l'e-mail ET le SMS/);
  assert.match(SPEC.contact.consent, /D-14 point 4/);
  assert.match(SPEC.contact.consent, /Postmark/);
  assert.match(SPEC.contact.transfer, /feu vert ecrit du PO/);
  const d14 = readFileSync(resolve(ROOT, 'docs/plan/decisions/D-14-rappels-email-prioritaire.md'), 'utf8');
  assert.match(d14, /le consentement aux rappels couvre l'e-mail/);
  assert.match(d14, /Transfert vers Postmark/);
  const d11 = readFileSync(resolve(ROOT, 'docs/plan/decisions/D-11-inscription-essai-5-jours.md'), 'utf8');
  assert.match(d11, /Leve le 2026-12-08 par D-14/);
  assert.match(d11, /AUCUN e-mail\s+reel ne part avant le feu vert ecrit du PO/, 'texte d origine de D-11 point 14 garde');
  const lot = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4-email.md'), 'utf8');
  for (const id of ['SEC-EM-01 | securite-conformite', 'BE-EM-03 | backend-elevage', 'IN-EM-02 | integrations', 'IOT-EM-01 | iot-edge']) assert.ok(lot.includes(`| ${id} |`), id);
  assert.match(lot, /Aucun rappel par e-mail, et aucun changement des SMS de rappel \(filtre du consentement\), en production avant/);
  const req = readFileSync(resolve(ROOT, 'docs/plan/requests.md'), 'utf8');
  assert.match(req, /re-informer/);
  assert.match(req, /notifications\.scheduler\.ts/);
});

test('revue D-14 M-3, m2, m3, m5 : plafond d e-mails, flux Postmark separe, volumetrie, heures calmes, mobile', () => {
  const ex = SPEC.pack_example.reminder_plan;
  assert.equal(ex.max_email_per_day, 5);
  assert.deepEqual(VP.errors(ex), []);
  assert.equal(VP.valid({ ...ex, max_email_per_day: -1 }), false);
  assert.match(SPEC.scheduler.email_cap, /max_email_per_day/);
  assert.match(SPEC.scheduler.email_cap, /canal suivant/);
  assert.match(SPEC.scheduler.stream, /« rappels »/);
  assert.match(SPEC.scheduler.stream, /« outbound »/);
  assert.match(SPEC.volumetry, /4 M\/an/);
  assert.match(SPEC.volumetry, /330 000/);
  assert.match(SPEC.scheduler.quiet_hours_risk, /Risque accepte/);
  assert.match(SPEC.scheduler.metrics, /repli_perdu/);
  assert.match(SPEC.compatibility.mobile, /ni les rebonds ni les replis/);
  const lot = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4-email.md'), 'utf8');
  assert.match(lot.split('\n').find((l) => l.startsWith('| IN-EM-01 |')), /POSTMARK_REMINDER_STREAM/);
  const md = readFileSync(resolve(ROOT, 'packages/params/ENGINES.md'), 'utf8');
  assert.ok(md.includes('Dart imposait `app` en tête'), 'm4 : ecart app cite');
});

test('contre-revue D-14 (A-1, m-a, m-b) : consentement = filtre de l ordonnanceur sur tous les canaux externes, Q-D14-04 avant toute coupure, alerte critique alignee, departage stable du plafond', () => {
  const s = SPEC.scheduler;
  assert.match(s.consent_filter, /retire TOUS les canaux externes/);
  assert.match(s.consent_filter, /il ne reste que app/);
  assert.match(s.consent_filter, /pas une entree de notificationPlan/);
  assert.match(s.consent_filter, /Aucun vecteur change/);
  assert.match(s.consent_filter, /Q-D14-04/);
  assert.doesNotMatch(SPEC.contact.usable_email, /consentement aux rappels accorde/, 'le consentement n est plus melange a l adresse');
  assert.match(SPEC.engine.inputs.contact, /N'EST PAS une entree du moteur/);
  for (const c of DP.cases) assert.deepEqual(Object.keys(c.contact ?? {}).filter((k) => k !== 'email_verified'), [], `${c.name} : aucune autre entree de contact`);
  assert.match(SPEC.production_guard, /Q-D14-04/);
  assert.match(SPEC.production_guard, /SMS de rappel/);
  assert.match(SPEC.alerts.legal_basis, /interet legitime/);
  assert.match(SPEC.alerts.legal_basis, /meme regle pour les deux canaux/);
  assert.match(SPEC.alerts.legal_basis, /jamais un seul/);
  assert.match(s.email_cap, /priorite \(haute avant normale\), puis date due croissante, puis reminder_id croissant/);
  const lot = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4-email.md'), 'utf8');
  const row = (id) => lot.split('\n').find((l) => l.startsWith(`| ${id} |`));
  assert.match(lot, /\| E5 \|/);
  assert.match(row('DI-EM-02'), /LECTURE SEULE/);
  assert.match(row('IN-EM-02'), /\*\*plafond\*\*/);
  assert.match(row('IN-EM-02'), /Q-D14-04/);
  assert.match(row('SEC-EM-01'), /base legale de l'alerte critique/);
  const q = readFileSync(resolve(ROOT, 'docs/plan/questions.md'), 'utf8');
  assert.match(q, /\| Q-D14-04 \|/);
});

test('avant IN-EM-02 : journal e-mail sans numero (migration 030 reversible), date due invalide -> plan vide, refus 406 = rebondi', () => {
  assert.match(SPEC.scheduler.journal, /recipient_phone = NULL/);
  assert.match(SPEC.scheduler.journal, /l'adresse n'est PAS journalisee/);
  const m = SPEC.migration_030;
  assert.match(m.name, /^1761500000030-/);
  assert.match(m.up, /DROP NOT NULL/);
  assert.match(m.up, /channel = 'email' OR recipient_phone IS NOT NULL/);
  assert.match(m.down, /refuse si .* existe deja/);
  assert.match(m.down, /Aucune perte/);
  for (const k of ['up, down, up', 'deux cycles', '23514', 'copie preexistante']) assert.ok(m.test.includes(k), k);
  assert.match(SPEC.engine.invalid_due_date, /plan vide \[\]/);
  assert.match(SPEC.engine.invalid_due_date, /jamais d'exception/);
  const md = readFileSync(resolve(ROOT, 'packages/params/ENGINES.md'), 'utf8');
  assert.ok(md.includes('donne un plan vide `[]`, jamais une exception'));
  assert.match(SPEC.scheduler.status_source, /406/);
  assert.match(SPEC.scheduler.status_source, /rebondi, pas echoue/);
  assert.match(SPEC.contact.recent_bounce.rule, /GREATEST\(now\(\) - 30 jours, users\.email_verified_at\)/);
  const lot = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4-email.md'), 'utf8');
  for (const id of ['DI-EM-03 | donnees-interop', 'MP-EM-01bis | moteurs-parametrage']) assert.ok(lot.includes(`| ${id} |`), id);
  assert.match(lot.split('\n').find((l) => l.startsWith('| IN-EM-02 |')), /DI-EM-03/);
});

test('journal e-mail (M1, m1, m2) : IN-EM-01bis ecrit NULL apres 030, retour dans l ordre code puis down, down remplit *** sans jointure', () => {
  const m = SPEC.migration_030;
  assert.match(m.down, /recipient_phone = '\*\*\*'/);
  assert.match(m.down, /aucune jointure sur users\.phone/);
  assert.doesNotMatch(m.down, /users\.phone \(jointure/);
  assert.match(m.rollback_order, /A = code avec 030 SANS IN-EM-01bis/);
  assert.match(m.rollback_order, /B = code avec IN-EM-01bis/);
  assert.match(m.rollback_order, /arreter l'API/);
  assert.match(m.rollback_order, /service migrate avec l'image A : node dist\/scripts\/revert\.js/);
  assert.match(m.rollback_order, /DEPLOIEMENT\.md §6\.8/);
  assert.ok(m.rollback_order.includes(`--entrypoint sh migrate -c 'DATABASE_URL="$MIGRATION_DATABASE_URL" node dist/scripts/revert.js'`), 'commande verifiee');
  assert.match(m.rollback_order, /jamais une image anterieure a 030/);
  assert.match(m.up, /channel = 'email' ET recipient_phone = '\*\*\*'/);
  assert.match(m.indexes, /range aussi les NULL/);
  assert.doesNotMatch(m.indexes, /n'y entrent pas/);
  assert.match(SPEC.listing_note, /peut etre null/);
  assert.match(SPEC.listing_note, /'\*\*\*'/);
  const lot = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4-email.md'), 'utf8');
  const row = (id) => lot.split('\n').find((l) => l.startsWith(`| ${id} |`));
  assert.match(row('IN-EM-01bis'), /mise en production apres 030 en production/);
  assert.match(row('DI-EM-03'), /PUIS down de 030/);
  assert.match(row('IN-EM-02'), /IN-EM-01bis/);
});

test('revue IN-EM-01 : accuses alignes sur postmark.json 1.1.0, pas de repli apres delivre, descripteur deploye avant IN-EM-02, ligne de retrait dans chaque rappel', () => {
  const st = SPEC.scheduler.status_source;
  for (const t of ['BadEmailAddress', 'SpamComplaint', 'ManuallyDeactivated']) assert.match(st, new RegExp(`${t}[^;]*-> rebondi`), t);
  assert.match(st, /Transient, DnsError, AutoResponder[^.]*JAMAIS echoue/);
  assert.match(st, /Risque accepte \(Q-D14-IN-01, TRANCHEE\)/);
  const model = readJson('infra/providers/modeles/postmark.json');
  const txt = JSON.stringify(model);
  for (const t of ['BadEmailAddress', 'SpamComplaint', 'ManuallyDeactivated']) assert.match(txt, new RegExp(`"${t}":"rebondi"`), `modele : ${t}`);
  assert.doesNotMatch(txt, /"(Transient|DnsError|AutoResponder)":"echoue"/, 'modele : temporaires jamais echoue');
  assert.match(SPEC.scheduler.fallback, /delivered_at IS NULL/);
  assert.match(SPEC.production_guard, /descripteur Postmark 1\.1\.0 deploye/);
  assert.match(SPEC.scheduler.unsubscribe, /jamais un lien porteur de jeton/);
  const fr = SPEC.pack_example.templates.find((t) => t.lang === 'fr');
  const en = SPEC.pack_example.templates.find((t) => t.lang === 'en');
  assert.match(fr.text, /Pour ne plus recevoir ces rappels : Mes donnees, dans l'application RecallFarm\./);
  assert.match(en.text, /To stop these reminders: My data, in the RecallFarm app\./);
  for (const t of [fr, en]) assert.deepEqual(VT.errors(t), []);
  const lot = readFileSync(resolve(ROOT, 'docs/plan/lots/P1.4-email.md'), 'utf8');
  const row = lot.split('\n').find((l) => l.startsWith('| IN-EM-02 |'));
  assert.match(row, /plainte pour spam\) -> aucun SMS/);
  assert.match(row, /Postmark 1\.1\.0/);
});

test('revue DI-EM-01 m4 : rebond recent defini (queued_at du message rebondi, 30 jours bornes par la preuve d adresse, tous les e-mails du compte), aucune colonne nouvelle', () => {
  const b = SPEC.contact.recent_bounce;
  assert.match(b.rule, /channel = 'email', status = 'rebondi'/);
  assert.match(b.rule, /queued_at > GREATEST\(now\(\) - 30 jours, users\.email_verified_at\)/);
  assert.match(b.reference_date, /PAS une date de rebond/);
  assert.match(b.reference_date, /aucune colonne bounced_at/);
  assert.match(b.reference_date, /406/);
  assert.match(b.reference_date, /migration 029/);
  assert.doesNotMatch(JSON.stringify(SPEC.migration_030), /bounced_at/);
  assert.match(b.which_emails, /e-mails d'authentification/);
  assert.match(b.which_emails, /outbound_emails \(027\) n'est ecrite par aucun code/);
});

