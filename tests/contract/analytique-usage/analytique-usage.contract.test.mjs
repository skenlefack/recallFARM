// EF-ANA-01 (P1.4 vague 3) : fragment docs/contracts/analytique-usage.openapi.json 0.1.0. Catalogue ferme des evenements et de leurs
// props, identique dans le contrat, l'API (EVENT_CATALOGUE) et le mobile (AnalyticsEvent) ; refus d'un compte desinscrit ; PATCH /v1/me.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { readJson, makeValidator, unknownKeywords, ROOT } from '../payment-aggregators/lib/schema-validator.mjs';

const F = readJson('docs/contracts/analytique-usage.openapi.json');
const API = readJson('apps/api/openapi.json');
const V = makeValidator(F);
const S = F.components.schemas;
const schema = (name) => ({ $ref: `#/components/schemas/${name}` });
const TS = '2026-12-09T08:00:00Z';
const ev = (name, props) => ({ name, ts: TS, ...(props ? { props } : {}) });

const contractCatalogue = () =>
  Object.fromEntries(
    S.AnalyticsEventDto.oneOf.map((r) => {
      const s = S[r.$ref.split('/').pop()];
      return [s.properties.name.const, Object.keys(s.properties.props.properties).sort()];
    }),
  );

test('structure : OpenAPI 3.1, version 0.1.0, operationId de la route existante, aucun mot-cle inconnu', () => {
  assert.match(F.openapi, /^3\.1\./);
  assert.equal(F.info.version, '0.1.0');
  assert.equal(F.paths['/v1/analytics/events'].post.operationId, API.paths['/v1/analytics/events'].post.operationId);
  assert.equal(F['x-changes-to-existing'][0].path, 'PATCH /v1/me');
  assert.ok(API.paths['/v1/me'].patch, 'PATCH /v1/me existe');
  assert.deepEqual(Object.entries(S).flatMap(([n, s]) => unknownKeywords(s).map((k) => `${n}${k}`)), []);
});

test('catalogue : noms du contrat = EVENT_CATALOGUE de l API = AnalyticsEvent du mobile', () => {
  const contract = Object.keys(contractCatalogue()).sort();
  const ts = readFileSync(resolve(ROOT, 'apps/api/src/analytics/analytics.service.ts'), 'utf8');
  const block = ts.match(/EVENT_CATALOGUE = \[([\s\S]*?)\] as const/)[1];
  const apiNames = [...block.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]).sort();
  assert.deepEqual(contract, apiNames);
  const dart = readFileSync(resolve(ROOT, 'apps/mobile/lib/core/analytics/analytics_catalogue.dart'), 'utf8');
  const mobileNames = [...dart.matchAll(/^\s+[a-zA-Z]+\('([a-z_]+)',/gm)].map((m) => m[1]).sort();
  assert.deepEqual(contract, mobileNames);
});

test('props : les cles par evenement du contrat = celles du mobile', () => {
  const dart = readFileSync(resolve(ROOT, 'apps/mobile/lib/core/analytics/analytics_catalogue.dart'), 'utf8');
  const body = dart.slice(dart.indexOf('enum AnalyticsEvent'));
  const contract = contractCatalogue();
  for (const [name, keys] of Object.entries(contract)) {
    const start = body.indexOf(`('${name}',`);
    assert.ok(start >= 0, name);
    // Un evenement se termine au suivant (ou au constructeur de l'enum).
    const rest = body.slice(start + name.length + 4);
    const end = rest.search(/\n\s+[a-zA-Z]+\('[a-z_]+',|\n\s+const AnalyticsEvent\(/);
    const seg = rest.slice(0, end);
    const dartKeys = seg.includes('_offline') ? ['offline'] : [...seg.matchAll(/'([a-z_]+)':/g)].map((m) => m[1]);
    assert.deepEqual([...new Set(dartKeys)].sort(), keys, name);
  }
});

test('validation fermee : bon evenement accepte, nom inconnu, cle inconnue, valeur hors regle, texte libre refuses', () => {
  const ok = { events: [ev('screen_view', { screen: 'E50' }), ev('sync_completed', { pushed: 3, pulled: 10, held: 0, duration_ms: 1200 }), ev('signup')] };
  assert.deepEqual(V.errors(ok, schema('AnalyticsDto')), []);
  assert.equal(V.valid({ events: [ev('page_view')] }, schema('AnalyticsDto')), false, 'nom hors catalogue');
  assert.equal(V.valid({ events: [ev('login', { method: 'password', phone: '+237690000001' })] }, schema('AnalyticsDto')), false, 'cle inconnue');
  assert.equal(V.valid({ events: [ev('reminder_snoozed', { days: 61 })] }, schema('AnalyticsDto')), false, 'compteur borne');
  assert.equal(V.valid({ events: [ev('screen_view', { screen: 'Accueil' })] }, schema('AnalyticsDto')), false, 'jamais de texte libre');
  assert.equal(V.valid({ events: [ev('signup', { source: 'x' })] }, schema('AnalyticsDto')), false, 'evenement sans props');
  assert.equal(V.valid({ events: [] }, schema('AnalyticsDto')), false, 'lot vide');
  assert.equal(V.valid({ events: Array.from({ length: 201 }, () => ev('app_backgrounded')) }, schema('AnalyticsDto')), false, '200 au plus');
  assert.equal(V.valid({ events: [ev('signup')], device_id_hash: 'abc' }, schema('AnalyticsDto')), false, 'device_id_hash hors schema (ignore en transition)');
});

test('desinscription : 403 FORBIDDEN ANALYTICS-OPT-OUT controle avant la validation ; PATCH /v1/me analytics_opt_out', () => {
  const op = F.paths['/v1/analytics/events'].post;
  assert.deepEqual(Object.keys(op.responses).sort(), ['202', '401', '403', '422', '429']);
  assert.match(op.description, /\(1\) compte desinscrit -> 403 ANALYTICS-OPT-OUT/);
  assert.match(op.description, /lot ENTIER/);
  assert.match(op.description, /multi-lignes/);
  const err = { error: { code: 'FORBIDDEN', message: 'Mesure d usage desactivee', details: { rule: 'ANALYTICS-OPT-OUT' } } };
  assert.deepEqual(V.errors(err, schema('AnalyticsOptOutErrorView')), []);
  assert.equal(V.valid({ error: { code: 'FORBIDDEN', message: 'x' } }, schema('AnalyticsOptOutErrorView')), false, 'regle obligatoire');
  assert.deepEqual(V.errors({ analytics_opt_out: true }, schema('PatchMeAnalyticsDto')), []);
  assert.equal(V.valid({ analytics_opt_out: 'oui' }, schema('PatchMeAnalyticsDto')), false);
  // BB-07 : la desinscription est une exception de la lecture seule (champ de PATCH /v1/me), plus une exception future.
  const IE = readJson('docs/contracts/inscription-essai.openapi.json');
  assert.ok(IE['x-read-only-policy'].allowed_writes.find((w) => w.method === 'PATCH' && w.path === '/v1/me').fields.includes('analytics_opt_out'));
  assert.ok(!(IE['x-read-only-policy'].future_allowed ?? []).some((x) => /analytics_opt_out/.test(x)));
  assert.ok(IE['x-read-only-policy'].allowed_writes.some((w) => w.method === 'POST' && w.path === '/v1/analytics/events'), 'envoi permis en lecture seule');
});
