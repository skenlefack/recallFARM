import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { NestExpressApplication } from '@nestjs/platform-express';
import { readFileSync, writeFileSync } from 'fs';
import { dirname, resolve } from 'path';
import { fileRefsOf, mergeFragment, OpenApiDoc, pickOperations } from './openapi-fragments';

/**
 * Writes apps/api/openapi.json without a database (OPENAPI_EXPORT=true → TypeORM manual initialisation).
 * Output is deterministic: sorted keys, no timestamps, OpenAPI 3.1 nullable conversion.
 * The payment aggregators' views the decorators do not describe come from the contract fragment (A-02-bis, openapi-fragments.ts).
 */
const CONTRACTS = resolve(__dirname, '../../../../docs/contracts');
const PAYMENT_FRAGMENT = resolve(CONTRACTS, 'paiement-agregateurs.openapi.json');
/**
 * D-13 (ADR-020): fragment of the password sign-in. Phase 1 (console) implements these operations; register, email/verify, email/resend
 * (phase 2, BE-MDP-07: now in the list) and me/email (phase 3) join this list in the commit that delivers their routes (mergeFragment refuses an operation the code lacks).
 */
const AUTH_FRAGMENT = resolve(CONTRACTS, 'auth-mot-de-passe.openapi.json');
const AUTH_OPERATIONS: ReadonlySet<string> = new Set([
  'post /v1/auth/login',
  'post /v1/auth/password/forgot',
  'post /v1/auth/password/reset',
  'post /v1/me/password',
  'post /v1/auth/register',
  'post /v1/auth/email/verify',
  'post /v1/auth/email/resend',
]);

/**
 * BE-09 (Q-SEC01-01), BB-04 c, BB-05: EVERY operation of the trial fragment is merged at export, with the schemas its responses reach (the views the
 * decorators do not describe: CountryView, LegalTextsView, CurrentSubscriptionV2View with EntitlementsView, TrialUnavailableErrorView...).
 */
const TRIAL_FRAGMENT = resolve(CONTRACTS, 'inscription-essai.openapi.json');
const TRIAL_OPERATIONS: ReadonlySet<string> = new Set([
  'get /v1/countries',
  'get /v1/legal/texts',
  'get /v1/subscriptions/current',
  'post /v1/me/trial',
  'post /v1/me/purge-notice/seen',
]);
/** BB-05 (EF-ANA-01): the usage analytics fragment (0.1.0): POST /v1/analytics/events, its 403 ANALYTICS-OPT-OUT and 422 views. */
const ANALYTICS_FRAGMENT = resolve(CONTRACTS, 'analytique-usage.openapi.json');
const ANALYTICS_OPERATIONS: ReadonlySet<string> = new Set(['post /v1/analytics/events']);

function sortDeep(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(sortDeep);
  if (v && typeof v === 'object') {
    return Object.fromEntries(
      Object.keys(v as Record<string, unknown>)
        .sort()
        .map((k) => [k, sortDeep((v as Record<string, unknown>)[k])]),
    );
  }
  return v;
}

/** OpenAPI 3.0 `nullable: true` → 3.1 type arrays. */
function to31(v: unknown): unknown {
  if (Array.isArray(v)) return v.map(to31);
  if (v && typeof v === 'object') {
    const o = { ...(v as Record<string, unknown>) };
    if (o.nullable === true) {
      delete o.nullable;
      if (typeof o.type === 'string') o.type = [o.type, 'null'];
    }
    for (const k of Object.keys(o)) o[k] = to31(o[k]);
    return o;
  }
  return v;
}

async function main() {
  process.env.OPENAPI_EXPORT = 'true';
  process.env.SCHEDULER_ENABLED = 'false';
  const { reloadConfig } = await import('../config');
  reloadConfig();
  const { AppModule } = await import('../app.module');
  const { configureApp, buildOpenApi } = await import('../bootstrap');
  const app = await NestFactory.create<NestExpressApplication>(AppModule.register(), { logger: ['error'], abortOnError: false });
  configureApp(app);
  const generated = to31(buildOpenApi(app)) as OpenApiDoc;
  // The schema files a fragment refers to (the payment descriptor), read beside it and inlined as components.
  const merge = (current: OpenApiDoc, path: string, only?: ReadonlySet<string>): OpenApiDoc => {
    const whole = JSON.parse(readFileSync(path, 'utf8')) as OpenApiDoc;
    const fragment = only ? pickOperations(whole, only) : whole;
    const files = Object.fromEntries(fileRefsOf(fragment).map((f) => [f, JSON.parse(readFileSync(resolve(dirname(path), f), 'utf8')) as unknown]));
    return mergeFragment(current, fragment, files);
  };
  const doc = merge(merge(merge(merge(generated, PAYMENT_FRAGMENT), AUTH_FRAGMENT, AUTH_OPERATIONS), TRIAL_FRAGMENT, TRIAL_OPERATIONS), ANALYTICS_FRAGMENT, ANALYTICS_OPERATIONS) as Record<string, unknown>;
  doc.openapi = '3.1.0';
  const out = resolve(__dirname, '../../openapi.json');
  writeFileSync(out, `${JSON.stringify(sortDeep(to31(doc)), null, 2)}\n`);
  // eslint-disable-next-line no-console
  console.log(`OpenAPI written to ${out} (${Object.keys(doc.paths as object).length} paths)`);
  process.exit(0);
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
