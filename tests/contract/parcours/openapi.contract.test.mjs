// D-17 / ADR-023 : contrat docs/contracts/parcours.openapi.json 0.2.0. Structure, securite (SEC-PARC-01, 02, 35), codes
// d'erreur, machine de statuts (D-17 P-4, SEC-PARC-09 a 14), matrice role x portee, DTO stricts, argent entier, synchro
// (ordre de dependance, index), coherence avec le schema du parcours, le moteur (statuts de tache) et la politique de suivi.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { readJson, makeValidator, unknownKeywords, ROOT } from '../payment-aggregators/lib/schema-validator.mjs';

const F = readJson('docs/contracts/parcours.openapi.json');
const PS = readJson('packages/params/schemas/parcours.schema.json');
const POL = readJson('docs/contracts/schemas/pack-objet-suivi-taches.schema.json');
const EX = readJson('packages/params/examples/parcours.poulet_chair_45j.json');
const V = makeValidator(F, { 'parcours.schema.json': PS });
const S = (n) => ({ $ref: `#/components/schemas/${n}` });
const METHODS = ['get', 'post', 'put', 'patch', 'delete'];
const OPS = Object.entries(F.paths).flatMap(([path, item]) => Object.entries(item).filter(([m]) => METHODS.includes(m)).map(([method, op]) => ({ path, method, op })));
const label = (o) => `${o.method.toUpperCase()} ${o.path}`;
const D17 = ['brouillon', 'en_revision', 'valide', 'publie', 'archive'];

test('structure : OpenAPI 3.1, version 0.2.0, 40 operations, operationId uniques', () => {
  assert.match(F.openapi, /^3\.1\./);
  assert.equal(F.info.version, '0.2.0');
  const ids = OPS.map((o) => o.op.operationId);
  assert.ok(ids.every(Boolean));
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(OPS.length, 40);
});

test('structure : tout $ref se resout (fichier du schema parcours compris), mots-cles connus', () => {
  const refs = new Set();
  JSON.stringify(F, (k, v) => { if (k === '$ref') refs.add(v); return v; });
  for (const r of refs) {
    if (r.startsWith('#/')) { let n = F; for (const part of r.slice(2).split('/')) n = n?.[part]; assert.notEqual(n, undefined, r); }
    else assert.ok(existsSync(resolve(ROOT, 'docs/contracts', r)), r);
  }
  for (const [n, s] of Object.entries(F.components.schemas)) assert.deepEqual(unknownKeywords(s), [], n);
});

test('SEC-PARC-35 : chaque operation exige un jeton et declare 401, 403, 404, 422, 429 (Retry-After)', () => {
  for (const o of OPS) {
    assert.deepEqual(o.op.security, [{ bearer: [] }], label(o));
    for (const c of ['401', '403', '404', '422', '429']) assert.ok(o.op.responses[c], `${label(o)} ${c}`);
    assert.ok(o.op.responses['429'].headers?.['Retry-After'], `${label(o)} Retry-After`);
    assert.ok(Array.isArray(o.op['x-roles']) && o.op['x-roles'].length > 0, `${label(o)} x-roles`);
    assert.match(o.op.responses['404'].description, /autre Structure/, `${label(o)} 404 uniforme (Q-PARC-SEC-12)`);
  }
});

test('codes d erreur PARC-* : chaque code repondu est au registre avec son statut, et chaque code du registre est repondu', () => {
  const used = new Map();
  for (const o of OPS) for (const [status, r] of Object.entries(o.op.responses)) for (const c of r['x-error-codes'] ?? []) if (c.startsWith('PARC-')) used.set(c, [...(used.get(c) ?? []), Number(status)]);
  for (const [c, statuses] of used) {
    assert.ok(F['x-error-codes'][c], `${c} au registre`);
    for (const s of statuses) assert.equal(s, F['x-error-codes'][c], `${c} : statut ${s}`);
  }
  for (const c of Object.keys(F['x-error-codes'])) assert.ok(used.has(c), `${c} repondu par au moins une operation`);
});

test('machine de statuts : statuts de D-17 seulement, archive ne sort que par retour arriere, valider et publier verifient attestation et empreinte', () => {
  const T = F['x-transitions'];
  for (const t of T) { assert.ok(D17.includes(t.from), t.from); assert.ok(D17.includes(t.to), t.to); }
  for (const s of D17.slice(1)) assert.ok(T.some((t) => t.to === s), `${s} atteignable`);
  assert.deepEqual(T.filter((t) => t.from === 'archive').map((t) => t.action), ['retour_arriere']);
  assert.deepEqual(T.filter((t) => t.to === 'publie' && t.from !== 'publie').map((t) => t.from).sort(), ['archive', 'valide']);
  const valider = T.find((t) => t.action === 'valider');
  assert.ok(valider.checks.some((c) => /attestation/.test(c)) && valider.checks.some((c) => /content_hash/.test(c)) && valider.checks.some((c) => /editeurs/.test(c)));
  assert.ok(T.find((t) => t.action === 'publier').checks.some((c) => /review_required/.test(c)), 'aucune dispense (SEC-PARC-12)');
  const enumStatus = F.components.schemas.ParcoursVersionView.properties.status.enum;
  assert.deepEqual(enumStatus, D17);
  assert.equal(F.components.schemas.TransitionDto.properties.status, undefined, 'le client n envoie jamais un statut (SEC-PARC-09)');
  assert.deepEqual(new Set(F.components.schemas.TransitionDto.properties.action.enum), new Set(T.map((t) => t.action)));
});

test('matrice role x portee (SEC-PARC-01) : complete, refus par defaut, aucun expert herite de platform_admin', () => {
  const M = F['x-role-matrix'];
  const allowed = new Set(M.values);
  for (const [scope, actions] of Object.entries(M.matrix)) {
    for (const [action, row] of Object.entries(actions)) {
      assert.deepEqual(Object.keys(row), M.actors, `${scope}.${action} : toutes les cellules`);
      for (const v of Object.values(row)) assert.ok(allowed.has(v), `${scope}.${action} : ${v}`);
      assert.ok([403, 404].includes(row.eleveur), `${scope}.${action} : eleveur hors du studio`);
      if (action === 'valider') {
        assert.ok(Object.values(row).every((v) => v !== 'autorise'), `${scope} valider : jamais sans controle des editeurs`);
        assert.ok([403, 404].includes(row.platform_admin), `${scope} valider : platform_admin n est pas expert (C-01)`);
      }
      if (action === 'publier') assert.ok(Object.values(row).every((v) => v !== 'autorise' || scope === 'org_propre'), `${scope} publier`);
    }
  }
  for (const [action, row] of Object.entries(M.matrix.org_autre)) {
    for (const [actor, v] of Object.entries(row)) if (actor !== 'expert_plateforme') assert.equal(v, 404, `org_autre.${action}.${actor} : 404 (SEC-PARC-02)`);
  }
  for (const a of ['creer', 'editer', 'soumettre', 'publier']) assert.equal(M.matrix.global[a].admin_structure, 403, `Structure n ecrit pas un global (${a})`);
  assert.equal(M.matrix.attestation.attribuer.platform_admin, 'autorise_si_non_editeur');
});

test('DTO stricts, identifiants UUID crees par le client, argent en entier mineur', () => {
  const C = F.components.schemas;
  for (const [n, s] of Object.entries(C)) if (n.endsWith('Dto')) assert.equal(s.additionalProperties, false, `${n} strict`);
  for (const n of ['CreateParcoursDto', 'NewVersionDto', 'EnrollmentDto', 'AdjustmentDto', 'BaselineDto', 'ExpertAttestationDto']) assert.equal(C[n].properties.id.format, 'uuid', n);
  JSON.stringify(C, (k, v) => { if (v && typeof v === 'object' && v.properties) for (const [p, ps] of Object.entries(v.properties)) if (/_minor$/.test(p)) assert.equal(ps.type, 'integer', p); return v; });
  assert.equal(C.Money.properties.amount_minor.type, 'integer');
  assert.equal(C.ExpertAttestationDto.properties.credential_ref.writeOnly, true, 'justificatif jamais relu');
  assert.equal(C.ExpertAttestationView.properties.credential_ref, undefined);
  assert.equal(C.Attestation.properties.credential_ref, undefined, 'le numero n est pas distribue (D-17 P-12)');
});

test('coherence avec le moteur et la politique : statuts de tache, motifs, types d ajustement', () => {
  const C = F.components.schemas;
  assert.deepEqual(C.TaskOccurrence.properties.status.enum, ['a_venir', 'en_cours', 'reportee', 'realisee_dans_les_delais', 'realisee_hors_delais', 'non_realisee', 'annulee', 'sans_objet']);
  assert.deepEqual(C.TaskEntryDto.properties.reason.enum, POL.properties.reasons.items.enum);
  assert.deepEqual(C.AdjustmentDto.properties.type.enum, ['param', 'start_date', 'task_window', 'task_add', 'task_remove', 'reminder_off', 'reminder_on', 'milestone', 'revert']);
  assert.deepEqual(Object.keys(C.ExecutionReport.properties.by_status.properties), C.TaskOccurrence.properties.status.enum);
  assert.equal(C.OrgImpactView.properties.k_min.const, 5);
  assert.equal(C.OrgImpactCell.properties.contributors.oneOf[0].minimum, 5, 'aucune cellule publiee sous 5 proprietaires');
});

test('synchro : ordre de dependance, champs derives ignores, index sur farm_id + sync_version', () => {
  const X = F['x-sync'];
  const at = (e) => X.order.indexOf(e);
  assert.ok(at('farms') < at('parcours_enrollments'));
  for (const s of ['batches', 'dogs', 'animals']) assert.ok(at(s) < at('parcours_enrollments'), s);
  assert.ok(at('parcours_enrollments') < at('parcours_adjustments') && at('parcours_adjustments') < at('parcours_task_logs'));
  assert.ok(at('farms') < at('farm_baselines'));
  for (const [e, d] of Object.entries(X.entities)) {
    assert.ok(X.order.includes(e), e);
    assert.ok(d.indexes.some((i) => /farm_id, sync_version/.test(i)), `${e} : index de pull`);
  }
  assert.equal(X.entities.parcours_adjustments.append_only, true);
  assert.ok(X.entities.parcours_task_logs.indexes.includes('UNIQUE (enrollment_id, log_date)'));
  for (const t of ['parcours_versions', 'expert_attestations', 'parcours_impact_snapshots']) assert.ok(X.server_only.includes(t), t);
});

test('charges utiles : valides et invalides contre les schemas du fragment', () => {
  const uuid = '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab';
  const h = 'a'.repeat(64);
  assert.deepEqual(V.errors({ id: uuid, level: 'global', mode: 'nouveau', code: 'poulet_chair_45j', title: 'Poulet de chair', content: EX }, S('CreateParcoursDto')), []);
  assert.ok(V.errors({ id: uuid, level: 'global', mode: 'nouveau', code: 'x', title: 'Poulet', content: { ...EX, level: 'filiere' } }, S('CreateParcoursDto')).length > 0, 'contenu invalide refuse');
  assert.deepEqual(V.errors({ action: 'valider', content_hash: h, acknowledged_markers: 'tous' }, S('TransitionDto')), []);
  assert.ok(V.errors({ action: 'valider', content_hash: h, status: 'publie' }, S('TransitionDto')).length > 0, 'statut envoye par le client refuse');
  assert.ok(V.errors({ action: 'publier' }, S('TransitionDto')).length > 0, 'empreinte obligatoire');
  assert.deepEqual(V.errors({ id: uuid, subject_type: 'batch', subject_id: uuid, version_id: uuid, start_date: '2026-03-01', start_day: -3, client_rev: 0 }, S('EnrollmentDto')), []);
  assert.ok(V.errors({ id: uuid, subject_type: 'pond', subject_id: uuid, version_id: uuid, start_date: '2026-03-01', client_rev: 0 }, S('EnrollmentDto')).length > 0, 'aucun type d entite nouveau');
  assert.deepEqual(V.errors({ id: uuid, type: 'param', at: '2026-03-01T08:00:00Z', code: 'age_vente_j', value: 40 }, S('AdjustmentDto')), []);
  assert.ok(V.errors({ id: uuid, type: 'formule', at: '2026-03-01T08:00:00Z' }, S('AdjustmentDto')).length > 0);
  assert.ok(V.errors({ id: uuid, type: 'task_add', at: '2026-03-01T08:00:00Z', task: { code: 'arroser', label: 'x' } }, S('AdjustmentDto')).length > 0, 'tache personnelle hors prefixe f_');
  assert.deepEqual(V.errors({ id: uuid, key: 'pesee_hebdo#2', state: 'fait', at: '2026-03-10T23:30:00Z', done_date: '2026-03-11', value: 412.5, link: { kind: 'weighing', id: uuid }, window_snapshot: { start: '2026-03-10', end: '2026-03-12', due: '2026-03-11' } }, S('TaskEntryDto')), []);
  assert.ok(V.errors({ id: uuid, key: 'pesee_hebdo#2', state: 'fait', at: '2026-03-10T23:30:00+01:00', done_date: '2026-03-11' }, S('TaskEntryDto')).length > 0, 'horodatage UTC seulement');
  assert.ok(V.errors({ id: uuid, key: 'x#0', state: 'annule', at: '2026-03-10T08:00:00Z', reason: 'flemme' }, S('TaskEntryDto')).length > 0, 'motif hors liste fermee');
  assert.deepEqual(V.errors({ id: uuid, speculation: 'volaille', attributes: { mortalite_pct: 8, marge_par_sujet: { amount_minor: 250, currency: 'XAF' } }, period_months: 12, client_rev: 0 }, S('BaselineDto')), []);
  assert.ok(V.errors({ id: uuid, speculation: 'volaille', attributes: { notes: 'texte libre' }, period_months: 12, client_rev: 0 }, S('BaselineDto')).length > 0, 'aucun texte libre (SEC-PARC-30)');
  assert.ok(V.errors({ amount_minor: 2.5, currency: 'XAF' }, S('Money')).length > 0, 'montant flottant');
  const cell = (c) => ({ organisation_id: uuid, k_min: 5, generated_at: '2026-12-10T00:00:00Z', cells: [{ period: '2026-Q4', speculation: 'volaille', parcours: 'poulet_chair_45j', observance_class: 'moyenne', ...c }] });
  assert.deepEqual(V.errors(cell({ masked: true, contributors: null, indicators: null, on_time_bp: null, parcours_label: null }), S('OrgImpactView')), []);
  assert.ok(V.errors(cell({ masked: false, contributors: 4, indicators: [], on_time_bp: null }), S('OrgImpactView')).length > 0, 'cellule de 4 fermes refusee');
  // Point 14 (revue v2) : une cellule masquee ne porte aucune valeur ; une cellule publiee porte au moins 5 fermes.
  assert.ok(V.errors(cell({ masked: true, contributors: null, indicators: [], on_time_bp: 8000 }), S('OrgImpactView')).length > 0, 'masquee avec valeurs refusee');
  assert.ok(V.errors(cell({ masked: false, contributors: null, indicators: [], on_time_bp: 8000 }), S('OrgImpactView')).length > 0, 'publiee sans nombre de fermes refusee');
  assert.deepEqual(V.errors(cell({ masked: false, contributors: 5, indicators: [{ kpi: 'marge', kind: 'montant', direction: 'min', before: { amount_minor: 200, currency: 'XAF' }, now: { amount_minor: 260, currency: 'XAF' }, evolution: 'amelioration' }], on_time_bp: 8000 }), S('OrgImpactView')), []);
  // Point 15 : un montant n'est jamais un nombre nu.
  assert.ok(V.errors({ kpi: 'marge', kind: 'montant', direction: 'min', before: 200, now: 260, evolution: 'amelioration' }, S('ImpactIndicator')).length > 0, 'montant en nombre nu refuse');
  const agg = (a) => ({ organisation_id: uuid, k_min: 5, aggregate: [{ param: 'prix_aliment_kg', ...a }], by_farm: [], next_cursor: null });
  assert.deepEqual(V.errors(agg({ share_contributors: 6, masked: false, contributors: 6, median: { amount_minor: 350, currency: 'XAF' }, share_adjusted_bp: 5000 }), S('OrgAdjustmentsView')), []);
  assert.ok(V.errors(agg({ share_contributors: null, masked: true, contributors: null, median: { amount_minor: 350, currency: 'XAF' }, share_adjusted_bp: null }), S('OrgAdjustmentsView')).length > 0, 'mediane masquee refusee');
  assert.ok(V.errors(agg({ share_contributors: 3, masked: false, contributors: 3, median: null, share_adjusted_bp: 500 }), S('OrgAdjustmentsView')).length > 0, 'agregat de 3 fermes refuse');
});

test('D-17 P-13 : difficulte, marge indicative aux prix moyens du pays, libelles ferme, validateur sans accord, photo, situation de depart volaille', () => {
  const C = F.components.schemas;
  assert.deepEqual(C.CatalogueEntry.properties.difficulte.oneOf[0].enum, ['facile', 'moyen', 'exigeant']);
  assert.deepEqual(PS.properties.difficulte.enum, ['facile', 'moyen', 'exigeant']);
  assert.equal(PS.properties.difficulty, undefined);
  assert.deepEqual(C.CatalogueEntry.properties.budget_preview.oneOf[0].properties.price_basis.enum, ['prix_moyens_pays', 'prix_par_defaut', 'prix_ferme']);
  assert.match(C.CatalogueEntry.properties.budget_preview.oneOf[0].properties.price_basis.description, /prix moyens du pays/);
  const att = { validator_display: null, quality: 'veterinaire', validated_at: '2026-12-10T00:00:00Z', content_hash: 'a'.repeat(64) };
  assert.deepEqual(V.errors(att, S('Attestation')), [], 'validateur sans accord : nom nul accepte');
  assert.equal(C.TaskOccurrence.properties.rattrapable.type, 'boolean');
  const D = F['x-display'];
  assert.equal(D.ferme.non_realisee_rattrapable, 'En retard');
  assert.equal(D.ferme.non_realisee, 'Pas faite');
  assert.equal(F['x-media'].proof_photo.max_bytes, 300 * 1024);
  assert.equal(F['x-media'].proof_photo.retention_days, 730);
  // Contre-relecture v2 point 3 : aucune espece dans le contrat ; la situation de depart est un formulaire de pack.
  assert.equal(F['x-baseline'].volaille, undefined);
  assert.match(F['x-baseline'].rule, /farm_baseline du pack filiere/);
  // Point 7 : les defauts d une devise ne sont pas des prix moyens d un pays.
  assert.match(C.CatalogueEntry.properties.budget_preview.oneOf[0].properties.price_basis.description, /prix moyens par defaut/);
  // Point 2 : log_date du mobile = decalage du pays recu avec le manifeste.
  assert.match(F['x-task-log'].log_date, /manifeste/);
  const PP = readJson('docs/contracts/schemas/pack-objet-prix-parcours.schema.json');
  assert.deepEqual(unknownKeywords(PP), []);
  const VPP = makeValidator(PP);
  assert.deepEqual(VPP.errors({ kind: 'parcours_prices', code: 'poulet_chair_45j', prices: { prix_poussin: 500, prix_aliment_kg: 330 }, sources: ['releve marche Douala 2026-11'] }), []);
  assert.ok(VPP.errors({ kind: 'parcours_prices', code: 'poulet_chair_45j', prices: { prix_poussin: 500.5 }, sources: ['x x x'] }).length > 0, 'montant flottant refuse');
});

test('R-WEB02-01 : attestation lisible (noms) sans justificatif', () => {
  const v = F.components.schemas.ExpertAttestationView.properties;
  for (const k of ['user_name', 'verified_by_name', 'organisation_name']) assert.ok(v[k], k);
  assert.equal(v.credential_ref, undefined);
  assert.equal(F.components.schemas.ExpertAttestationView.additionalProperties, false);
});

test('R-WEB02-02 : effets d un retrait d attestation, en previsualisation et dans la reponse', () => {
  const prev = F.paths['/v1/admin/expert-attestations/{attestationId}/revoke-preview'].get;
  assert.deepEqual(prev['x-roles'], ['platform_admin']);
  assert.equal(prev.responses['200'].content['application/json'].schema.$ref, '#/components/schemas/RevokeEffects');
  const rev = F.paths['/v1/admin/expert-attestations/{attestationId}/revoke'].post.responses['200'].content['application/json'].schema;
  assert.deepEqual(rev.required, ['attestation', 'effects']);
  assert.deepEqual(V.errors({ fraud: false, versions_suspended: 0, enrollments_affected: 0, farms_affected: 0, versions: [] }, S('RevokeEffects')), []);
});

test('R-WEB02-03 : recherche de compte reservee a platform_admin, reponse minimale', () => {
  const o = F.paths['/v1/admin/accounts/search'].post;
  assert.equal(F.paths['/v1/admin/accounts/search'].get, undefined, 'jamais le terme dans l URL');
  assert.equal((o.parameters ?? []).length, 0, 'aucun parametre de requete');
  assert.deepEqual(o.requestBody.content['application/json'].schema.required, ['q']);
  assert.deepEqual(o['x-roles'], ['platform_admin']);
  assert.equal(o.responses['200'].content['application/json'].schema.properties.data.maxItems, 10);
  const hit = F.components.schemas.AccountHit;
  assert.equal(hit.additionalProperties, false);
  for (const k of ['email', 'phone', 'farms', 'roles', 'address']) assert.equal(hit.properties[k], undefined, k);
  assert.deepEqual(V.errors({ id: '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab', display_name: 'Awa N.', phone_masked: '+237 6•• •• •• 01', country: 'CM' }, S('AccountHit')), []);
  assert.ok(V.errors({ id: '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab', display_name: 'Awa N.', phone_masked: '+237 6 90 00 00 01', country: 'CM' }, S('AccountHit')).length > 0, 'numero complet refuse');
  assert.ok(V.errors({ id: '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab', display_name: 'Awa N.', phone_masked: '+237 6•• •• •• 01', country: 'CM', email: 'a@b.c' }, S('AccountHit')).length > 0, 'e-mail refuse');
});

test('R-WEB02-04 : libelles resolus dans les reponses, aucun libelle sur une cellule masquee', () => {
  assert.match(F['x-labels'].masked, /AUCUN libelle/);
  const cell = (c) => ({ organisation_id: '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab', k_min: 5, generated_at: '2026-12-10T00:00:00Z', cells: [{ period: '2026-Q4', speculation: 'volaille', parcours: 'poulet_chair_45j', observance_class: 'forte', ...c }] });
  assert.deepEqual(V.errors(cell({ masked: true, contributors: null, indicators: null, on_time_bp: null, parcours_label: null }), S('OrgImpactView')), []);
  assert.ok(V.errors(cell({ masked: true, contributors: null, indicators: null, on_time_bp: null, parcours_label: 'Poulet de chair' }), S('OrgImpactView')).length > 0, 'libelle sur cellule masquee refuse');
  const noClass = cell({ masked: true, contributors: null, indicators: null, on_time_bp: null, parcours_label: null }); delete noClass.cells[0].observance_class;
  assert.ok(V.errors(noClass, S('OrgImpactView')).length > 0, 'classe d observance toujours presente, meme masquee (DI-PARC-02)');
  assert.deepEqual(V.errors(cell({ masked: false, contributors: 5, indicators: [{ kpi: 'mortalite', label: 'Mortalite', kind: 'nombre', direction: 'max', before: 8, now: 5, evolution: 'amelioration' }], on_time_bp: 7000, parcours_label: 'Poulet de chair en 45 jours' }), S('OrgImpactView')), []);
  const agg = (a) => ({ organisation_id: '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab', k_min: 5, aggregate: [{ param: 'prix_aliment_kg', ...a }], by_farm: [], next_cursor: null });
  assert.ok(V.errors(agg({ share_contributors: null, masked: true, contributors: null, median: null, share_adjusted_bp: null, param_label: 'Prix de l aliment' }), S('OrgAdjustmentsView')).length > 0, 'libelle de parametre masque refuse');
});

test('surcharge org : document stocke = surcharge seule, resolution calculee a la lecture', () => {
  const r = F.components.schemas.OverlayResolution;
  assert.match(r.description, /ne contient QUE la surcharge/);
  assert.deepEqual(r.required, ['base_version_id', 'base_stamp', 'base_incompatible', 'content', 'stamp', 'rejected']);
  assert.ok(F.components.schemas.ParcoursVersionView.properties.resolution);
});

test('C10 : messages et quotas de la Structure exposes et plafonnes (P-12), adaptation d un parcours (surcharge ou copie)', () => {
  const p = F.paths['/v1/organisations/{orgId}/parcours-messaging'];
  assert.deepEqual(p.get['x-roles'], ['admin']);
  assert.deepEqual(p.put['x-roles'], ['admin']);
  const dto = F.components.schemas.OrgMessagingDto.properties.limits.properties;
  assert.equal(dto.external_per_farm_day.maximum, 2);
  assert.equal(dto.max_relances_per_task.maximum, 3);
  const ok = { reminders: { before_open_days: 1, at_close: true, after_close_days: 1, escalation: null }, limits: { external_per_farm_day: 2, max_relances_per_task: 3, quiet_hours: { from: '20:00', to: '07:00' } }, monthly_budget: { amount_minor: 50000, currency: 'XAF' } };
  assert.deepEqual(V.errors(ok, S('OrgMessagingDto')), []);
  assert.ok(V.errors({ ...ok, limits: { ...ok.limits, external_per_farm_day: 5 } }, S('OrgMessagingDto')).length > 0, 'au-dela de P-12 refuse');
  assert.deepEqual(F.components.schemas.CreateParcoursDto.properties.mode.enum, ['nouveau', 'surcharge', 'copie', 'duplication']);
});

test('F6 : contributeurs de chaque valeur agregee, valeur masquee sous 5 meme si la cellule atteint 5 fermes', () => {
  const org = '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab';
  const agg = (a) => ({ organisation_id: org, k_min: 5, aggregate: [{ param: 'prix_aliment_kg', share_contributors: 31, masked: false, param_label: 'Prix de l aliment', share_adjusted_bp: 500, ...a }], by_farm: [], next_cursor: null });
  assert.ok(V.errors(agg({ contributors: 1, median: { amount_minor: 350, currency: 'XAF' } }), S('OrgAdjustmentsView')).length > 0, 'mediane d une seule ferme refusee');
  assert.deepEqual(V.errors(agg({ contributors: 1, median: null }), S('OrgAdjustmentsView')), []);
  assert.deepEqual(V.errors(agg({ contributors: 6, median: { amount_minor: 350, currency: 'XAF' } }), S('OrgAdjustmentsView')), []);
  assert.ok(V.errors(agg({ median: null }), S('OrgAdjustmentsView')).length > 0, 'contributors obligatoire');
  const cell = (c) => ({ organisation_id: org, k_min: 5, generated_at: '2026-12-10T00:00:00Z', cells: [{ period: '2026-Q4', speculation: 'volaille', parcours: 'p', parcours_label: 'P', observance_class: 'faible', masked: false, contributors: 10, on_time_bp: 7000, ...c }] });
  const ind = (i) => ({ kpi: 'marge', kind: 'montant', direction: 'min', evolution: 'amelioration', ...i });
  assert.ok(V.errors(cell({ indicators: [ind({ contributors: null, before: { amount_minor: 200, currency: 'XAF' }, now: { amount_minor: 260, currency: 'XAF' } })] }), S('OrgImpactView')).length > 0, 'marge connue de 2 fermes refusee');
  assert.deepEqual(V.errors(cell({ indicators: [ind({ contributors: null, before: null, now: null, label: null, evolution: 'inconnu' })] }), S('OrgImpactView')), []);
  assert.ok(V.errors(cell({ indicators: [], on_time_contributors: 3 }), S('OrgImpactView')).length > 0, 'taux de 3 fermes refuse');
  assert.deepEqual(V.errors(cell({ indicators: [], on_time_contributors: null, on_time_bp: null }), S('OrgImpactView')), []);
  assert.match(F['x-labels'].contributors, /F6/);
});

test('ME-PARC-02 : pas des parametres ajustables (step entier, unite mineure pour un montant, defaut 1)', () => {
  const st = PS.$defs.param.properties.step;
  assert.equal(st.type, 'integer');
  assert.equal(st.minimum, 1);
  assert.equal(st.default, 1);
  assert.match(F['x-display'].param_step, /unite mineure/);
  const ex = readJson('packages/params/examples/parcours.poulet_chair_45j.json');
  assert.equal(ex.params.find((p) => p.code === 'prix_aliment_kg').step, 25);
  assert.equal(ex.params.find((p) => p.code === 'poids_vente_cible_kg').step, 100, 'decimal : 0,1 kg = 100 milliemes');
});

test('BE-PARC-01 : manifeste avec decalage et fuseau, raisons serveur, bascule, kpi_finals, signature', () => {
  const m = F.paths['/v1/farms/{farmId}/parcours-manifest'].get.responses['200'].content['application/json'].schema;
  assert.deepEqual(m.required, ['entries', 'utc_offset_minutes', 'timezone']);
  assert.deepEqual(Object.keys(F['x-realisation-reasons'].server), ['cle_inconnue', 'tache_close']);
  const ev = F.components.schemas.EnrollmentView.properties;
  for (const k of ['switched_from_version_id', 'switched_from_org_version_id', 'kpi_finals']) assert.ok(ev[k], k);
  assert.match(F['x-impact'].farm_now, /kpi_finals/);
  assert.match(F['x-signature'].canonical, /JSON canonique/);
});

test('marques a_valider : format { list, code } (document : null, null), compte et liste ; roles d expert definis', () => {
  const C = F.components.schemas;
  assert.equal(C.ParcoursVersionView.properties.markers.type, 'integer');
  assert.equal(C.ParcoursVersionView.properties.marked.items.$ref, '#/components/schemas/MarkerRef');
  assert.deepEqual(V.errors({ list: null, code: null }, S('MarkerRef')), []);
  assert.deepEqual(V.errors({ list: 'milestones', code: 'm1' }, S('MarkerRef')), []);
  assert.ok(V.errors({ list: null, code: 't1' }, S('MarkerRef')).length > 0, 'marque du document sans code');
  assert.ok(V.errors({ list: 'tasks', code: null }, S('MarkerRef')).length > 0, 'element sans code');
  assert.ok(V.errors('tasks[t1]', S('MarkerRef')).length > 0, 'plus de texte libre');
  assert.deepEqual(V.errors({ action: 'valider', content_hash: 'a'.repeat(64), acknowledged_markers: [{ list: 'tasks', code: 't1' }, { list: null, code: null }] }, S('TransitionDto')), []);
  const M = F['x-role-matrix'];
  assert.deepEqual(Object.keys(M.actor_definitions), M.actors);
  assert.match(M.actor_definitions.expert_plateforme, /attestation/);
  assert.match(M.referent_sanitaire, /n est pas un acteur/);
});

test('Q-MP04-03 : publication org par son auteur admise (expert non editeur), global jamais par un editeur ; transitions et matrice alignees', () => {
  const pub = F['x-transitions'].find((t) => t.action === 'publier');
  assert.ok(pub.checks.some((c) => /global : publieur .* hors des editeurs/.test(c) && /org : l administrateur de la Structure peut publier une version qu il a ecrite/.test(c)));
  assert.ok(F['x-transitions'].find((t) => t.action === 'valider').checks.some((c) => /validateur hors des editeurs/.test(c)), 'la separation reste tenue par l expert');
  const M = F['x-role-matrix'].matrix;
  assert.equal(M.global.publier.param_publisher, 'autorise_si_non_editeur');
  assert.equal(M.org_propre.publier.admin_structure, 'autorise');
  assert.match(F['x-role-matrix'].publication_org, /Q-MP04-03/);
});

test('Q-WEB-PARC-10 : author_name et actor_name nullables, nom seul, minimisation F6', () => {
  const C = F.components.schemas;
  for (const [s, k] of [['ParcoursVersionView', 'author_name'], ['TransitionRecord', 'actor_name']]) {
    assert.ok(C[s].properties[k], `${s}.${k}`);
    assert.ok(!C[s].required.includes(k), `${s}.${k} facultatif`);
    assert.ok(C[s].properties[k].oneOf.some((x) => x.type === 'null'), `${s}.${k} nullable`);
    assert.equal(C[s].properties[k].oneOf.find((x) => x.type === 'string').maxLength, 120);
    for (const bad of ['phone', 'email', 'author_phone', 'actor_email', 'contact']) assert.ok(!C[s].properties[bad], `${s} sans ${bad}`);
  }
  const R = F['x-person-names'];
  assert.deepEqual(R.applies_to, ['ParcoursVersionView.author_name', 'TransitionRecord.actor_name']);
  assert.match(R.rule, /display_consent/);
  assert.match(R.rule, /admin_structure/);
  assert.match(R.content, /jamais telephone, e-mail/);
});

test('revue DI-PARC-02 : aucune somme absolue dans les vues de Structure ; taux au pas de 500 bp ; mediane robuste ; k sur proprietaires ; refus de mesure exclu', () => {
  const C = F.components.schemas;
  const FORBIDDEN = ['total', 'by_status', 'critical_missed', 'grave', 'adjusted', 'farms', 'reminders_off_total'];
  const walk = (node, path, seen = new Set()) => {
    if (!node || typeof node !== 'object' || seen.has(node)) return;
    seen.add(node);
    if (node.$ref) {
      assert.notEqual(node.$ref, '#/components/schemas/ExecutionReport', `${path} : ExecutionReport interdit dans une vue de Structure`);
      return walk(C[node.$ref.split('/').pop()], node.$ref, seen);
    }
    for (const k of Object.keys(node.properties || {})) assert.ok(!FORBIDDEN.includes(k), `${path}.${k} : somme absolue interdite`);
    for (const v of Object.values(node)) if (v && typeof v === 'object') walk(v, path, seen);
  };
  walk(C.OrgImpactView, 'OrgImpactView');
  walk(C.OrgAdjustmentsView.properties.aggregate, 'OrgAdjustmentsView.aggregate');
  walk(C.OrgExecutionView, 'OrgExecutionView');
  const org = '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab';
  const cell = (c) => ({ organisation_id: org, k_min: 5, generated_at: '2026-12-10T00:00:00Z', cells: [{ period: '2026-Q4', speculation: 'volaille', parcours: 'p', parcours_label: 'P', observance_class: 'forte', masked: false, contributors: 10, indicators: [], ...c }] });
  assert.deepEqual(V.errors(cell({ on_time_bp: 8500, on_time_contributors: 10 }), S('OrgImpactView')), []);
  assert.ok(V.errors(cell({ on_time_bp: 8123, on_time_contributors: 10 }), S('OrgImpactView')).length > 0, 'taux non arrondi a 500 bp refuse');
  assert.ok(V.errors(cell({ on_time_bp: 8500, total: 40 }), S('OrgImpactView')).length > 0, 'somme absolue refusee');
  const agg = (a) => ({ organisation_id: org, k_min: 5, aggregate: [{ param: 'prix_aliment_kg', masked: false, share_contributors: 12, contributors: 6, median: 350, ...a }], by_farm: [], next_cursor: null });
  assert.ok(V.errors(agg({ share_adjusted_bp: 5100 }), S('OrgAdjustmentsView')).length > 0, 'part non arrondie refusee');
  assert.deepEqual(V.errors(agg({ share_adjusted_bp: 5000 }), S('OrgAdjustmentsView')), []);
  assert.ok(V.errors(agg({ share_adjusted_bp: 5000, share_contributors: 4 }), S('OrgAdjustmentsView')).length > 0, 'base du taux sous 5 proprietaires refusee');
  assert.deepEqual(C.OrgImpactCell.properties.observance_class.enum, ['faible', 'moyenne', 'forte']);
  assert.ok(C.OrgImpactCell.required.includes('observance_class'), '3 classes toujours presentes');
  const X = F['x-impact'];
  assert.match(X.org_k, /PROPRIETAIRES distincts/);
  assert.match(X.org_k, /me-analytics-opt-out/);
  assert.match(X.org_no_sums, /ExecutionReport/);
  assert.match(X.org_classes, /toujours rendues/);
  assert.match(F['x-labels'].contributors, /PROPRIETAIRES distincts/);
  // Mediane robuste (x-impact.org_median) : moyenne des 3 valeurs centrales, exemples du contrat.
  const robust = (vals, money) => {
    const v = [...vals].sort((x, y) => x - y);
    const i0 = Math.floor((v.length - 3) / 2);
    const m = (v[i0] + v[i0 + 1] + v[i0 + 2]) / 3;
    return money ? Math.sign(m) * Math.round(Math.abs(m)) : Math.round(m * 10) / 10;
  };
  assert.equal(robust([1, 2, 3, 4, 100]), 3);
  assert.equal(robust([1, 2, 3, 4, 5, 6]), 3);
  assert.equal(robust([100, 200, 250, 300, 10000], true), 250);
  assert.match(X.org_median, /\[1,2,3,4,100\] -> 3 ; \[1,2,3,4,5,6\] -> 3 ; montants \[100,200,250,300,10000\] mineurs -> 250/);
  const rate = (num, den) => Math.floor((10000 * num / den + 250) / 500) * 500;
  assert.equal(rate(7, 9), 8000);
  assert.equal(rate(3, 8), 4000);
  assert.match(X.org_rate, /multiple de 500/);
  assert.match(F.paths['/v1/organisations/{orgId}/parcours-impact'].get['x-rules'].join(' '), /me-analytics-opt-out/);
});

test('Q-PARC-DI02-06 : execution de Structure alignee sur DI-PARC-02, lignes englobantes non servies, seuils 50 / 80 %', () => {
  const C = F.components.schemas;
  const org = '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab';
  assert.deepEqual(C.ExecutionStats.required, ['on_time_bp', 'on_time_contributors', 'late_mean_tenths', 'late_contributors', 'share_contributors', 'critical_missed_bp', 'grave_bp', 'adjusted_bp', 'by_status_bp']);
  const stats = { on_time_bp: 7500, on_time_contributors: 8, late_mean_tenths: 23, late_contributors: 6, share_contributors: 20, critical_missed_bp: 1000, grave_bp: 500, adjusted_bp: 2000, by_status_bp: { realisee_dans_les_delais: 7500, realisee_hors_delais: 1500, non_realisee: 1000 } };
  const view = (r) => ({ organisation_id: org, k_min: 5, generated_at: '2026-12-10T00:00:00Z', rows: [{ period: '2026-Q4', speculation: 'volaille', parcours: null, masked: false, contributors: 8, stats, ...r }] });
  assert.deepEqual(V.errors(view({}), S('OrgExecutionView')), []);
  assert.deepEqual(V.errors(view({ parcours: 'poulet_chair_45j', parcours_label: 'Poulet' }), S('OrgExecutionView')), [], 'ligne de parcours servie');
  assert.deepEqual(V.errors(view({ masked: true, contributors: null, stats: null }), S('OrgExecutionView')), []);
  assert.ok(V.errors(view({ masked: true, contributors: null }), S('OrgExecutionView')).length > 0, 'masquee avec statistiques refusee');
  assert.ok(V.errors(view({ contributors: 4 }), S('OrgExecutionView')).length > 0, '4 proprietaires refuse');
  assert.ok(V.errors(view({ stats: { ...stats, adjusted_bp: 2100 } }), S('OrgExecutionView')).length > 0, 'taux hors pas de 500 refuse');
  assert.ok(V.errors(view({ stats: { ...stats, by_status_bp: { realisee_dans_les_delais: 7400 } } }), S('OrgExecutionView')).length > 0, 'part de statut hors pas refusee');
  assert.ok(V.errors(view({ stats: { ...stats, total: 40 } }), S('OrgExecutionView')).length > 0, 'somme absolue refusee');
  assert.ok(V.errors(view({ stats: { ...stats, share_contributors: null } }), S('OrgExecutionView')).length > 0, 'parts sans base refusees');
  assert.deepEqual(V.errors(view({ stats: { ...stats, share_contributors: null, critical_missed_bp: null, adjusted_bp: null, by_status_bp: {} } }), S('OrgExecutionView')), []);
  assert.ok(V.errors(view({ stats: { ...stats, late_contributors: null } }), S('OrgExecutionView')).length > 0, 'mediane sans contributeurs refusee');
  assert.ok(V.errors(view({ stats: { ...stats, on_time_contributors: 4 } }), S('OrgExecutionView')).length > 0, 'taux de 4 proprietaires refuse');
  assert.ok(F.paths['/v1/organisations/{orgId}/parcours-execution'].get, 'route d execution de Structure');
  // Lignes englobantes : jamais servies dans l apport.
  const cell = { period: '2026-Q4', speculation: 'volaille', parcours: null, observance_class: 'forte', masked: true, contributors: null, indicators: null, on_time_bp: null, parcours_label: null };
  assert.ok(V.errors({ organisation_id: org, k_min: 5, generated_at: '2026-12-10T00:00:00Z', cells: [cell] }, S('OrgImpactView')).length > 0, 'cellule sans parcours refusee');
  assert.ok(V.errors({ organisation_id: org, k_min: 5, generated_at: '2026-12-10T00:00:00Z', cells: [{ ...cell, parcours: 'p', observance_class: null }] }, S('OrgImpactView')).length > 0, 'ligne englobante (classe nulle) refusee');
  assert.match(F['x-impact'].org_rollups, /JAMAIS servies/);
  const T = F['x-impact'].org_observance_thresholds;
  assert.match(T, /faible < 5000 bp ; moyenne de 5000 a 7999 ; forte >= 8000/);
  assert.match(T, /arbitrage delegue/);
});

test('2e contre-revue DI-PARC-02 : admin seul, periodes closes figees, comptes de classe au multiple de 5, parts sensibles a 20, suppression iterative', () => {
  for (const r of ['/v1/organisations/{orgId}/parcours-impact', '/v1/organisations/{orgId}/parcours-execution']) assert.deepEqual(F.paths[r].get['x-roles'], ['admin'], `${r} : admin de Structure seulement`);
  const C = F.components.schemas;
  const org = '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab';
  const cell = (c) => ({ organisation_id: org, k_min: 5, generated_at: '2026-12-10T00:00:00Z', cells: [{ period: '2026-Q4', speculation: 'volaille', parcours: 'p', parcours_label: 'P', observance_class: 'forte', masked: false, contributors: 5, indicators: [], on_time_bp: 8500, on_time_contributors: 5, ...c }] });
  assert.deepEqual(V.errors(cell({}), S('OrgImpactView')), []);
  assert.deepEqual(V.errors(cell({ contributors: 10, on_time_contributors: 10 }), S('OrgImpactView')), []);
  assert.ok(V.errors(cell({ contributors: 7 }), S('OrgImpactView')).length > 0, 'compte exact de classe refuse (7 -> 5)');
  assert.ok(V.errors(cell({ on_time_contributors: 12 }), S('OrgImpactView')).length > 0, 'compte exact du taux refuse (12 -> 10)');
  const stats = { on_time_bp: 7500, on_time_contributors: 8, late_mean_tenths: 23, late_contributors: 6, share_contributors: 19, critical_missed_bp: null, grave_bp: null, adjusted_bp: 2000, by_status_bp: {} };
  const view = (st) => ({ organisation_id: org, k_min: 5, generated_at: '2026-12-10T00:00:00Z', rows: [{ period: '2026-Q4', speculation: 'volaille', parcours: null, masked: false, contributors: 19, stats: { ...stats, ...st } }] });
  assert.deepEqual(V.errors(view({}), S('OrgExecutionView')), []);
  assert.ok(V.errors(view({ critical_missed_bp: 1000 }), S('OrgExecutionView')).length > 0, 'critiques manquees sous 20 proprietaires refusees');
  assert.deepEqual(V.errors(view({ share_contributors: 20, critical_missed_bp: 1000 }), S('OrgExecutionView')), []);
  assert.ok(V.errors(view({ grave_contributors: 19, grave_bp: 500 }), S('OrgExecutionView')).length > 0, 'retards graves sous 20 refuses');
  assert.deepEqual(V.errors(view({ grave_contributors: 20, grave_bp: 500 }), S('OrgExecutionView')), []);
  assert.equal(C.ExecutionStats.properties.grave_contributors.oneOf[0].minimum, 20);
  const X = F['x-impact'];
  assert.match(X.org_frozen_periods, /jamais ajoutee au passe/);
  assert.match(X.org_frozen_periods, /TOUTE la periode close/);
  assert.match(X.org_counts, /multiple de 5 inferieur/);
  assert.match(X.org_sensitive_min, /20 proprietaires/);
  assert.match(X.org_classes, /ITERATIVE/);
  assert.match(X.org_classes, /UNION des proprietaires distincts/);
});

test('Q-PARC-DI02-SEC2 : contributors de chaque indicateur arrondi au multiple de 5 inferieur, jamais sous 5', () => {
  const C = F.components.schemas;
  const ind = (i) => ({ kpi: 'mortalite', kind: 'nombre', direction: 'max', before: 8, now: 5, evolution: 'amelioration', ...i });
  assert.deepEqual(V.errors(ind({ contributors: 5 }), S('ImpactIndicator')), []);
  assert.deepEqual(V.errors(ind({ contributors: 10 }), S('ImpactIndicator')), []);
  assert.ok(V.errors(ind({ contributors: 7 }), S('ImpactIndicator')).length > 0, 'compte exact refuse (7 -> 5)');
  assert.ok(V.errors(ind({ contributors: 3, before: null, now: null, evolution: 'inconnu' }), S('ImpactIndicator')).length > 0, 'sous 5 : null, pas le compte');
  assert.deepEqual(V.errors(ind({ contributors: null, before: null, now: null, evolution: 'inconnu' }), S('ImpactIndicator')), []);
  assert.ok(V.errors(ind({ contributors: null }), S('ImpactIndicator')).length > 0, 'valeurs sans contributeurs refusees');
  assert.deepEqual(V.errors(ind({}), S('ImpactIndicator')), [], 'vue de ferme : contributors absent');
  assert.equal(C.ImpactIndicator.properties.contributors.oneOf[0].multipleOf, 5);
  assert.match(F['x-impact'].org_counts, /chaque indicateur/);
});

test('base_stamp : format <level>:<code>@<version> ecrit dans le schema et x-signature ; stamp resolu selon ENGINES 9.3', () => {
  const C = F.components.schemas;
  const bs = C.OverlayResolution.properties.base_stamp;
  const one = bs.oneOf.find((x) => x.type === 'string');
  const re = new RegExp(one.pattern);
  assert.ok(re.test('global:volaille_chair_45j@1.2.0'));
  assert.ok(re.test('org:volaille_chair_45j@0.10.3'));
  for (const bad of ['volaille_chair_45j@1.2.0', 'global:volaille_chair_45j', 'global:Volaille@1.2.0', 'global:v@01.2.0', 'global: v@1.2.0', 'global:v@1.2.0+org:w@1.0.0', 'pays:v@1.0.0']) assert.ok(!re.test(bad), bad);
  assert.ok(bs.oneOf.some((x) => x.type === 'null'), 'null permis');
  for (const st of [C.OverlayResolution.properties.stamp, C.SignedParcoursEnvelope.properties.stamp]) {
    const r = new RegExp(st.pattern);
    assert.ok(r.test('global:v@1.0.0'));
    assert.ok(r.test('global:v@1.0.0+org:w@2.1.0'));
    assert.ok(!r.test('global:v@1.0.0+'), 'empreinte tronquee refusee');
  }
  assert.match(F['x-signature'].base_stamp, /<level>:<code>@<version>/);
  assert.match(F['x-signature'].base_stamp, /octet pour octet/);
});

test('R-BB01-05 : by_farm pagine par next_cursor (corps) et parametre cursor, 500 fermes au plus', () => {
  const C = F.components.schemas;
  const op = F.paths['/v1/organisations/{orgId}/parcours-adjustments'].get;
  assert.ok(C.OrgAdjustmentsView.required.includes('next_cursor'));
  assert.equal(C.OrgAdjustmentsView.properties.by_farm.maxItems, 500);
  assert.ok(op.parameters.some((x) => x.name === 'cursor' && x.in === 'query'), 'parametre cursor');
  const org = '3f1c1e2a-1b2c-4d3e-8f90-1234567890ab';
  const v = (x) => ({ organisation_id: org, k_min: 5, aggregate: [], by_farm: [], ...x });
  assert.deepEqual(V.errors(v({ next_cursor: null }), S('OrgAdjustmentsView')), []);
  assert.deepEqual(V.errors(v({ next_cursor: '9b2e1c3a-0000-4000-8000-000000000001' }), S('OrgAdjustmentsView')), []);
  assert.ok(V.errors(v({}), S('OrgAdjustmentsView')).length > 0, 'next_cursor obligatoire (null en fin)');
  assert.match(C.OrgAdjustmentsView.properties.next_cursor.description, /X-Next-Cursor \(abandonne\)/);
});
