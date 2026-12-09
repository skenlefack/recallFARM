// P1.4 vague 3 (fragment inscription-essai 0.5.0) : source du preavis dans l'application (Q-MOBFIN-E01), messages de fin d'essai
// (BB-04), eligibilite alignee sur le code, canal de consentement web reserve au serveur, desinscription de la mesure d'usage a venir.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readJson, makeValidator } from '../payment-aggregators/lib/schema-validator.mjs';

const F = readJson('docs/contracts/inscription-essai.openapi.json');
const PACK = readJson('docs/contracts/schemas/pack-objet-essai.schema.json');
const POLICY = readJson('docs/contracts/schemas/pack-objet-politique-droits.schema.json');
const PURGE = readJson('docs/contracts/purge-decouverte.criteria.json');
const GLOBAL = readJson('packages/params/packs/global.core.json');
const V = makeValidator(F, { 'pack-objet-essai.schema.json': PACK, 'pack-objet-politique-droits.schema.json': POLICY });
const schema = (name) => ({ $ref: `#/components/schemas/${name}` });
const UUID = '6f1c2a4e-8b3d-4c5e-9f70-1a2b3c4d5e6f';

test('PurgeNoticeView : run_id et delete_not_before seulement, aucune donnee du compte', () => {
  assert.deepEqual(V.errors({ run_id: UUID, delete_not_before: '2027-01-15' }, schema('PurgeNoticeView')), []);
  assert.equal(V.valid({ run_id: UUID }, schema('PurgeNoticeView')), false, 'date obligatoire');
  assert.equal(V.valid({ run_id: UUID, delete_not_before: '15/01/2027' }, schema('PurgeNoticeView')), false, 'date metier YYYY-MM-DD');
  assert.equal(V.valid({ run_id: UUID, delete_not_before: '2027-01-15', reason: 'decouverte' }, schema('PurgeNoticeView')), false, 'aucun motif');
  assert.equal(V.valid({ run_id: 'x', delete_not_before: '2027-01-15' }, schema('PurgeNoticeView')), false);
  // Le run_id rendu est celui que l'accuse attend.
  assert.equal(F.components.schemas.PurgeNoticeView.properties.run_id.pattern, F.components.schemas.PurgeNoticeSeenDto.properties.run_id.pattern);
});

test('GET /v1/me rend purge_notice ; source definie sur les statuts reels des passes et items, critere d activite partage avec DI-02', () => {
  const ch = F['x-changes-to-existing'].filter((c) => c.path === 'GET /v1/me');
  assert.ok(ch.some((c) => c.schemas.includes('PurgeNoticeView') && /purge_notice/.test(c.change)));
  const s = F['x-purge-notice-source'];
  assert.match(s.non_null_when, /r\.status IN \('preavis', 'attente', 'execution'\)/);
  assert.match(s.non_null_when, /i\.status IN \('a_traiter', 'reporte'\)/);
  assert.match(s.non_null_when, /X-ACTIVE-DURING-NOTICE/);
  assert.match(s.non_null_when, /MEME fonction que celle de DI-02/);
  assert.match(s.query, /account_purge_items_user_idx/);
  assert.match(s.query, /aucun index nouveau/);
  assert.match(s.mobile, /kv/);
  // Le critere cite existe dans la specification de purge.
  assert.ok(JSON.stringify(PURGE.exclusions).includes('X-ACTIVE-DURING-NOTICE'), 'critere X-ACTIVE-DURING-NOTICE present dans purge-decouverte');
  assert.equal(PURGE.notice.days_before, 30);
});

test('x-account-notices : fin d essai par e-mail vers adresse verifiee, application = bandeau, aucun SMS, rien tant que TRIAL_ENFORCEMENT=off', () => {
  const n = F['x-account-notices'];
  assert.match(n.trial_notice.when, /notices_days_before_end/);
  assert.match(n.trial_notice.when, /fuseau du pays/);
  assert.match(n.trial_notice.channels, /adresse VERIFIEE/);
  assert.match(n.trial_notice.channels, /Aucun SMS/);
  assert.match(n.trial_notice.channels, /EntitlementsView\.trial/);
  assert.match(n.trial_notice.idempotence, /ADR-013/);
  assert.match(n.trial_notice.idempotence, /aucun index nouveau/);
  assert.match(n.read_only_notice.idempotence, /read_only_since/);
  assert.match(n.enforcement, /TRIAL_ENFORCEMENT=off : AUCUN avis/);
  assert.match(n.enforcement, /would_send/);
  // Les gabarits cites existent dans global.core, en fr et en, sur le canal email.
  for (const code of ['trial_notice', 'read_only_notice']) {
    for (const lang of ['fr', 'en']) {
      assert.ok(GLOBAL.objects.some((o) => o.kind === 'message_template' && o.code === code && o.channel === 'email' && o.lang === lang), `${code} email ${lang}`);
    }
  }
  // L'exemple de pack porte bien les offsets lus.
  assert.ok(Array.isArray(F['x-pack-object-example'].notices_days_before_end));
});

test('eligibilite de l essai : ligne trial_grants du compte et essai de la ligne subscriptions nommes (formulation = code)', () => {
  const e = F['x-trial-start'].eligibility;
  assert.match(e, /aucune ligne trial_grants de CE compte \(user_id\)/);
  assert.match(e, /essai_deja_utilise/);
  assert.match(e, /essai_demarre already/);
  assert.match(e, /PROUVE/);
});

test('consentements : channel web ecrit par le serveur seulement, refuse a POST /v1/me/consents (422)', () => {
  const c = F['x-changes-to-existing'].find((x) => x.path === 'POST /v1/me/consents');
  assert.match(c.change, /QUE par le serveur/);
  assert.match(c.change, /422 VALIDATION_ERROR/);
  assert.doesNotMatch(c.change, /channel accepte web/);
});

test('desinscription de la mesure d usage : analytics_opt_out est SOIT annonce (future_allowed, avant BB-07) SOIT permis (fields de PATCH /v1/me, apres BB-07), jamais les deux ni aucun', () => {
  const pol = F['x-read-only-policy'];
  const announced = pol.future_allowed.some((x) => /analytics_opt_out/.test(x) && /BB-07/.test(x));
  const me = pol.allowed_writes.find((w) => w.method === 'PATCH' && w.path === '/v1/me');
  const allowed = me.fields.includes('analytics_opt_out');
  assert.notEqual(announced, allowed, 'exactement un des deux etats');
  // Dans les deux etats, language et name restent permis et country ne l'est jamais.
  assert.ok(me.fields.includes('language') && me.fields.includes('name'));
  assert.ok(!me.fields.includes('country') && !me.fields.includes('default_currency'));
});

test('abonnement courant : country du payeur (ISO alpha-2), non obligatoire avant BB-08, pour lire les formules sans pays en dur', () => {
  const v = F.components.schemas.CurrentSubscriptionV2View;
  assert.equal(v.properties.country.pattern, '^[A-Z]{2}$');
  assert.ok(!v.required.includes('country'), 'non obligatoire tant que BB-08 n est pas livre');
  assert.match(v.properties.country.description, /GET \/v1\/plans\?country=/);
});
