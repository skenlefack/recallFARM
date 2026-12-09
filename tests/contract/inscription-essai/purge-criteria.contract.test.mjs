// D-11 points 9 et 10, ADR-018 : specification lisible par machine de la purge des comptes Decouverte
// (docs/contracts/purge-decouverte.criteria.json). Garde les exigences de la contre-revue : P-1 (jamais un compte qui a paye
// un jour), P-2 (relecture compte par compte sous verrou), P-3 (inscription pendant le preavis), P-4 (plan de retour teste),
// n-5 (fermes d'organisation, adhesions retirees, comptes synchronises recemment, sauvegarde perimee a la reprise).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson, makeValidator } from '../payment-aggregators/lib/schema-validator.mjs';

const P = readJson('docs/contracts/purge-decouverte.criteria.json');
const ex = (id) => P.exclusions.find((e) => e.id === id);

test('structure : version, commande, dry-run par defaut, execution sous triple condition', () => {
  assert.match(P.version, /^\d+\.\d+\.\d+$/);
  assert.equal(P.version, '1.4.0');
  assert.deepEqual(P['x-changelog'].map((c) => c.version), ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0']);
  assert.equal(P.command, 'accounts:purge-decouverte');
  assert.equal(P.defaults.mode, 'dry-run');
  for (const f of ['--execute', '--po-approval', '--backup-label']) assert.ok(P.execute_requires.some((x) => x.startsWith(f)), f);
});

test('exclusions : identifiants et motifs uniques, regle, source et cas QA-05 pour chacune', () => {
  const ids = P.exclusions.map((e) => e.id);
  const reasons = P.exclusions.map((e) => e.reason);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(reasons).size, reasons.length);
  for (const e of P.exclusions) {
    assert.match(e.reason, /^[a-z_]+$/, e.id);
    assert.ok(e.rule && e.source && Array.isArray(e.qa_cases) && e.qa_cases.length, e.id);
    for (const c of e.qa_cases) assert.match(c, /^QA-05-/, `${e.id} ${c}`);
  }
});

test('P-1 : tout paiement a son nom exclut, quel que soit le statut, sauf echec definitif sans debit (defini)', () => {
  const pay = ex('X-PAY-ANY');
  assert.ok(pay);
  assert.match(pay.rule, /payer_id/);
  assert.match(pay.rule, /phone/);
  for (const s of ['initie', 'en_attente', 'a_verifier', 'confirme', 'remboursement_en_cours', 'rembourse']) assert.ok(pay.excluding_statuses.includes(s), s);
  assert.match(pay.definitive_failure, /echoue/);
  assert.match(pay.definitive_failure, /rapprochement/);
  for (const id of ['X-PAY-ORG', 'X-SUB-PRICE', 'X-SUB-PLAN', 'X-AUDIT-BILLING']) assert.ok(ex(id), id);
  const cases = P.exclusions.flatMap((e) => e.qa_cases);
  for (const c of ['QA-05-REMBOURSE-REECRIT-DECOUVERTE', 'QA-05-PAIEMENT-EN-COURS', 'QA-05-PAYEUR-ORGANISATION']) assert.ok(cases.includes(c), c);
});

test('n-5 : fermes d organisation, adhesions retirees, partages, roles, suppression en cours', () => {
  assert.match(ex('X-FARM-ORG').rule, /organisation_id/);
  assert.match(ex('X-MEMBERSHIP').rule, /retire/);
  for (const id of ['X-FARM-SHARED', 'X-PLATFORM', 'X-TRIAL', 'X-DELETION-PENDING', 'X-CREATED-AFTER-GO-LIVE']) assert.ok(ex(id), id);
  assert.ok(P.dry_run_report.includes('synchronises_30_jours'));
  assert.ok(P.dry_run_report.includes('par_motif_exclusion'));
});

test('P-3 et D-13 : un compte qui demarre son essai, paie ou exporte pendant le preavis sort du perimetre ; jamais l inscription du site (Q-ESSAI-21)', () => {
  const e = ex('X-ACTIVE-DURING-NOTICE');
  assert.ok(e);
  assert.match(e.rule, /notice_sent_at/);
  assert.match(e.rule, /essai demarre/);
  assert.match(e.rule, /SIGNUP-PHONE-TAKEN/, 'D-13 I-4 : le numero deja inscrit ne peut pas passer par register');
  assert.match(e.rule, /connexion ne suffit pas/);
  assert.doesNotMatch(e.rule, /signup_requests|compte_existant/, 'notions abandonnees par D-13');
  assert.match(e.source, /Q-ESSAI-21/);
  assert.deepEqual(P.notice.content, ['export', 'essai_en_un_geste']);
  assert.match(P.notice.content_note, /Q-SEC01-01/);
  assert.ok(e.qa_cases.includes('QA-05-ESSAI-PENDANT-PREAVIS'));
});

test('preavis (D-11 point 10, Q-D14-02) : 30 jours, SMS ET e-mail ET application simultanes, regle d adresse du PO, suppression 30 jours apres', () => {
  assert.equal(P.notice.days_before, 30);
  assert.deepEqual([...P.notice.channels].sort(), ['app', 'email', 'sms']);
  assert.match(P.notice.eligible_after, /notice_sent_at \+ 30/);
  const r = P.notice.channels_rule;
  assert.match(r, /TRANCHEE par le PO le 2026-12-08/);
  assert.match(r, /ENSEMBLE, sans chaine de repli/);
  assert.match(r, /T-01/);
  assert.match(r, /aucun filtre du consentement aux rappels/);
  assert.match(r, /regle d'adresse TRANCHEE par le PO/);
  assert.match(r, /adresse VERIFIEE/);
  assert.match(r, /cree avant SIGNUP_CUTOVER_AT/);
  assert.match(r, /tant qu'aucune autre personne ne l'a prouvee/);
  assert.match(r, /SMS seulement vers un numero PROUVE/);
  assert.match(r, /notice\.delivery/);
  const d = P.notice.delivery;
  assert.match(d.rule, /envoye ou delivre \(ou devenu envoye ou delivre ensuite\) ; jamais inconnu/);
  assert.match(d.qa_case, /QA-05-PREAVIS-EMAIL-INCONNU/);
  assert.match(d.app_ack, /inscription-essai\.openapi\.json/);
  assert.match(d.rule, /accuse d'affichage du mobile/);
  assert.match(d.rule, /JAMAIS efface/);
  assert.match(d.rule, /preavis_non_remis \(pas un motif d'exclusion/);
  assert.ok(!P.exclusions.some((e) => e.reason === 'preavis_non_remis'), 'aucun motif nouveau : CHECK de 027 inchange');
  assert.match(d.recompute, /RELU sous verrou/);
  assert.match(d.per_channel, /notice_sms_at, notice_email_at, notice_app_at \(migration 1761500000031, tache DI-04\)/);
  assert.match(d.per_channel, /SANS horodatage/);
  assert.match(d.app_ack, /POST \/v1\/me\/purge-notice\/seen/);
  assert.match(d.qa_case, /QA-05-PREAVIS-NON-REMIS/);
  for (const t of P.notice.templates_example.filter((x) => x.channel === 'sms')) {
    const out = t.text.replace('{{date}}', '07/01/2027').replace('{{link}}', 'https://recallfarm.com/c'.padEnd(40, 'x'));
    assert.ok(out.length <= 160, `${t.lang} : ${out.length} caracteres`);
    assert.match(out, /^[A-Za-z0-9 @£$¥\n!"#%&'()*+,\-.\/:;<=>?_]*$/, `${t.lang} : GSM-7`);
  }
  assert.match(P.notice.sms_length, /160 caracteres/);
  assert.match(P.notice.idempotence, /\(compte, passe, canal\)/);
  assert.match(P.notice.email_budget, /PURGE_NOTICE_EMAIL_DAILY_CAP/);
  assert.match(P.notice.email_budget, /« rappels »/);
  assert.match(P.notice.templates, /global\.core 1\.3\.0/);
  const tpls = P.notice.templates_example;
  assert.deepEqual(tpls.map((t) => `${t.code}/${t.channel}/${t.lang}`).sort(), ['purge_notice_email/email/en', 'purge_notice_email/email/fr', 'purge_notice_sms/sms/en', 'purge_notice_sms/sms/fr']);
  const VT = makeValidator(readJson('docs/contracts/schemas/pack-objet-gabarit-message.schema.json'));
  for (const t of tpls) {
    assert.deepEqual(VT.errors(t), [], `${t.code}/${t.lang}`);
    assert.match(t.text, /\{\{date\}\}/);
    assert.match(t.text, /\{\{link\}\}/);
    assert.match(t.text, /essai|trial/i, 'proposition d essai');
  }
  assert.equal(P.notice.link_carries_token, false);
});

test('P-2 : relecture de TOUS les criteres compte par compte, sous verrou, dans la transaction d effacement', () => {
  const t = P.per_account_transaction;
  assert.equal(t.recheck_all_criteria, true);
  assert.ok(t.locks.some((l) => /FOR UPDATE/.test(l)));
  assert.ok(t.locks.some((l) => /checkout:/.test(l)));
  assert.equal(t.out_of_scope_status, 'exclu');
  assert.deepEqual([...t.item_statuses].sort(), ['a_traiter', 'efface', 'exclu', 'reporte']);
  assert.match(t.lock_busy, /reporte/);
});

test('sauvegarde et reprise (n-5) : sauvegarde de moins de 24 h, reprise au-dela = nouvelle sauvegarde exigee', () => {
  assert.equal(P.backup.max_age_hours, 24);
  assert.match(P.backup.on_resume, /nouvelle sauvegarde/);
  assert.equal(P.backup.retention_days, 35);
});

test('P-4 : plan de retour precis et repete (reimport par compte, conflit de numero, versions de synchro, exports hors sauvegarde)', () => {
  const r = P.rollback;
  const txt = JSON.stringify(r);
  assert.ok(r.steps.length >= 5);
  for (const k of ['instance a part', 'conflit', 'sync_version', 'export']) assert.ok(txt.includes(k), k);
  assert.ok(r.rehearsal.some((x) => x.startsWith('QA-05-ROLLBACK')));
});

test('Q-ESSAI-23 (voie a) : un compte restaure est exclu avec un motif, jamais remis a_traiter, et jamais repris', () => {
  const step = P.rollback.steps.find((s) => /motif restaure/.test(s));
  assert.ok(step);
  assert.match(step, /passe exclu avec le motif restaure/);
  assert.match(step, /jamais a_traiter/);
  assert.equal(ex('X-RESTORED').reason, 'restaure');
  // exclu <=> motif : les statuts sans motif ne portent aucun motif d exclusion
  assert.ok(P.per_account_transaction.item_statuses.includes('exclu'));
  assert.equal(P.per_account_transaction.out_of_scope_status, 'exclu');
});

test('audit : aucune donnee personnelle dans le journal de purge', () => {
  assert.equal(P.audit.personal_data, false);
  for (const f of P.audit.fields) assert.ok(!/phone|email|name|nom|telephone/i.test(f), f);
});

test('SEC-01-R2 : operator_ref dans l audit, lien de preavis sans jeton, vagues et budget SMS separe, rejeu des effacements', () => {
  assert.ok(P.audit.fields.includes('operator_ref'), 'C17');
  assert.equal(P.notice.link_carries_token, false, 'C08');
  assert.match(P.notice.link, /code/);
  assert.equal(P.notice.waves.max_accounts_per_day, 3000, 'C11');
  assert.match(P.notice.waves.sms_budget, /PURGE_NOTICE_SMS_DAILY_CAP/);
  assert.match(P.notice.app_message, /chaque ouverture/);
  assert.ok(P.rollback.after_production_restore && /rejouer/.test(P.rollback.after_production_restore), 'C09');
  assert.match(P.rollback.after_production_restore, /EF-CON-04/);
  assert.equal(P.writes_trial_fingerprints, false, 'Q-ESSAI-20');
  assert.ok(P.notice.content.includes('essai_en_un_geste'), 'Q-SEC01-01 (confirme)');
  assert.match(P.notice.app_message, /Q-SEC01-01/);
  assert.match(P.notice.link, /mot de passe/);
});
