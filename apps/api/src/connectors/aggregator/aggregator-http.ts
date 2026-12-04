/**
 * Executes the requests of ONE version of an aggregator descriptor stored in the database (ADR-017 D2, D3, D8).
 *
 * - Every value is rendered by the restricted resolver at its descriptor path (R1, R9 at run time, I-01).
 * - X10: headers of the version's mode are added to every request, only in that mode. X9: an optional header whose value
 *   is empty or whose reference has no value is omitted (an R1/R9 refusal is never softened).
 * - X1: outbound signature on the rendered body. X5: prior call (`pre`), its value never logged nor stored.
 * - X3: every answer is classified (outcome.ts); our failures are mapped to the contract's error codes.
 * - D3 / I-09: EVERY request (initiate and overrides, status, probe, balance, pre.request, token_url) goes through the
 *   injected `fetch`, which is `createEgressFetch` of common/security/egress-guard.ts (S-02) in the application: https,
 *   PAYMENT_ALLOWED_HOSTS, all resolved addresses global unicast, no redirect, 1 MB, 25 s.
 * - One masker for the application: `createRedactor` (S-02), fed with every value the resolver returned.
 * Nothing here logs an outgoing URL or an aggregator message.
 */
import { createRedactor, EgressError, EgressFetch } from '../../common/security/egress-guard';
import type { AuthSpec } from '../connector.types';
import { MissingRefError, RefPolicyError, RefResolver, RefKind } from '../ref-resolver';
import { getPath, getString, renderRestricted, renderRestrictedText, renderRestrictedUrl, TemplateError, Vars } from '../template';
import type { AggRequestSpec, AggregatorDescriptor, AggregatorMode, MethodVariant, OutcomeClass, PreSpec } from './descriptor.types';
import { Classified, classifyOutcome } from './outcome';
import { signatureHeader, signChain } from './sign';

/** Our side of a failure (contract AggregatorTestView.steps[].error), never free text. */
export type StepError = 'delai' | 'reseau' | 'garde_sortie' | 'reference_absente' | 'cle_maitresse_absente';

export interface AggStep {
  name: string;
  ok: boolean;
  http_status?: number;
  outcome: OutcomeClass;
  latency_ms: number;
  rule_index: number | null;
  error: StepError | null;
  /**
   * Finer cause for the billing's error_code, never in a report (reportStep copies contract keys only): `jeton_oauth2` =
   * the OAuth2 token could not be obtained, so the payment request itself was never sent (revue m2).
   */
  cause?: 'jeton_oauth2';
}

/** The OAuth2 token request failed: nothing of the payment left, `indisponible` whatever the network error (revue m2). */
export class TokenError extends Error {
  constructor(readonly inner: unknown) {
    super('jeton oauth2 indisponible');
    this.name = 'TokenError';
  }
}

export interface AggCall {
  step: AggStep;
  /** Parsed answer (JSON, else text). Never put in a report or a log. */
  body: unknown;
  classified: Classified;
  /** Step of the prior call (X5), when there is one. */
  pre?: AggStep;
}

export interface AggregatorClientOptions {
  code: string;
  version: number;
  mode: AggregatorMode | null;
  descriptor: AggregatorDescriptor;
  /** Restricted resolver of the version (RestrictedResolver: secrets, params, admitted env). */
  refs: RefResolver;
  /** createEgressFetch(policy) in the application; a fake server in tests. */
  fetch: EgressFetch;
  now?: () => number;
}

/** Where each key of a request comes from (method overrides keep their own path for R9). */
export type Origin = (key: string) => string;

const DEFAULT_TIMEOUT_MS = 15_000;
const MAX_TIMEOUT_MS = 25_000;

/**
 * Errors raised before any byte of the request was written (Q-PAY-24, tranchee par l'architecte) : guard refusal, DNS,
 * TLS handshake. Nothing can have happened at the aggregator: `indisponible`. From the first byte written: `inconnu`.
 */
const PRE_SEND_GUARD = new Set(['EGRESS_SCHEME', 'EGRESS_HOST', 'EGRESS_ADDRESS', 'EGRESS_CONFIG', 'EGRESS_TLS']);

/** Maps a failure to the contract's error code and its class (X3: timeout and network = inconnu). */
export function stepErrorOf(e: unknown): { error: StepError; outcome: OutcomeClass; cause?: 'jeton_oauth2' } {
  if (e instanceof RefPolicyError) throw e; // R1/R9: a refusal of the configuration, answered 422 by the caller.
  if (e instanceof TokenError) return { error: stepErrorOf(e.inner).error, outcome: 'indisponible', cause: 'jeton_oauth2' };
  if (e instanceof TemplateError) return { error: 'reference_absente', outcome: 'indisponible' };
  const name = (e as { name?: unknown } | null)?.name;
  if (name === 'KeyringUnavailableError') return { error: 'cle_maitresse_absente', outcome: 'indisponible' };
  if (e instanceof EgressError) {
    if (e.code === 'EGRESS_TIMEOUT' || e.code === 'EGRESS_ABORTED') return { error: 'delai', outcome: 'inconnu' };
    if (PRE_SEND_GUARD.has(e.code)) return { error: 'garde_sortie', outcome: 'indisponible' };
    if (e.code === 'EGRESS_DNS') return { error: 'reseau', outcome: 'indisponible' };
    if (e.code === 'EGRESS_NETWORK') return { error: 'reseau', outcome: 'inconnu' };
    return { error: 'garde_sortie', outcome: 'inconnu' };
  }
  if (name === 'TimeoutError' || name === 'AbortError') return { error: 'delai', outcome: 'inconnu' };
  return { error: 'reseau', outcome: 'inconnu' };
}

interface Built {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export class AggregatorHttp {
  readonly code: string;
  readonly version: number;
  readonly mode: AggregatorMode | null;
  readonly descriptor: AggregatorDescriptor;
  private readonly fetchFn: EgressFetch;
  private readonly now: () => number;
  private readonly resolved = new Set<string>();
  private redactor: { size: number; fn: (t: string) => string } | null = null;
  private readonly refs: RefResolver;
  private readonly preCache = new Map<string, { value: string; expiresAt: number }>();
  private readonly tokens = new Map<string, { token: string; expiresAt: number }>();

  constructor(o: AggregatorClientOptions) {
    this.code = o.code;
    this.version = o.version;
    this.mode = o.mode;
    this.descriptor = o.descriptor;
    this.fetchFn = o.fetch;
    this.now = o.now ?? Date.now;
    const inner = o.refs;
    // Every resolved value is remembered for the masker (S-02).
    this.refs = {
      resolve: (kind: RefKind, name: string, path: string) => {
        const v = inner.resolve(kind, name, path);
        this.resolved.add(v);
        return v;
      },
    };
  }

  /** Hides every resolved value (and its encoded forms) in a text meant for an error or a log. */
  redact(text: string): string {
    if (!this.redactor || this.redactor.size !== this.resolved.size) this.redactor = { size: this.resolved.size, fn: createRedactor([...this.resolved]) };
    return this.redactor.fn(text);
  }

  /** Renders a text (e.g. the inbound secret) at a descriptor path through the restricted resolver. */
  resolveText(template: string, path: string): string {
    return renderRestrictedText(template, {}, this.refs, path);
  }

  /** Request of `payment.initiate` for a method, merged with `payment.methods.<code>.initiate` (shallow; result merged too). */
  initiateRequest(method: string): { req: AggRequestSpec; origin: Origin; variant: MethodVariant | undefined } {
    const p = this.descriptor.payment;
    const variant = Object.hasOwn(p.methods, method) ? p.methods[method] : undefined;
    const over = variant?.initiate ?? {};
    const req: AggRequestSpec = { ...p.initiate, ...over, result: { ...p.initiate.result, ...(over.result ?? {}) } };
    const origin: Origin = (key) => (Object.hasOwn(over, key) ? `payment.methods.${method}.initiate` : 'payment.initiate');
    return { req, origin, variant };
  }

  /** Sends one described request and classifies the answer. Never throws on HTTP or network failures (R1/R9 aside). */
  async call(name: string, req: AggRequestSpec, vars: Vars, origin: Origin, depth = 0): Promise<AggCall> {
    const t0 = this.now();
    const elapsed = () => Math.max(0, Math.round(this.now() - t0));
    const v: Vars = { ...vars };
    let pre: AggStep | undefined;
    const failed = (error: StepError, outcome: OutcomeClass, cause?: 'jeton_oauth2'): AggCall => ({
      step: { name, ok: false, outcome, latency_ms: elapsed(), rule_index: null, error, ...(cause ? { cause } : {}) },
      body: null,
      classified: { class: outcome, rule_index: null, by: 'error' },
      ...(pre ? { pre } : {}),
    });
    try {
      if (req.pre) {
        if (depth > 0) throw new TemplateError(`${origin('pre')}.pre : appel prealable imbrique interdit`);
        const p = await this.runPre(req.pre, v, `${origin('pre')}.pre`);
        pre = p.step;
        // X5: a failed prior call = indisponible (nothing has moved).
        if (p.value === undefined) return failed(p.step.error ?? 'reference_absente', 'indisponible');
        v[req.pre.as] = p.value;
      }
      const built = await this.build(req, v, origin);
      const timeout = Math.min(req.timeout_ms ?? DEFAULT_TIMEOUT_MS, MAX_TIMEOUT_MS);
      const res = await this.fetchFn(built.url, { method: built.method, headers: built.headers, body: built.body, redirect: 'manual', signal: AbortSignal.timeout(timeout) });
      const text = await res.text();
      let body: unknown = text;
      try {
        body = text ? JSON.parse(text) : null;
      } catch {
        body = text; // Not JSON: paths simply resolve to undefined.
      }
      const httpOk = req.success?.http ? req.success.http.includes(res.status) : res.status >= 200 && res.status < 300;
      let successOk = httpOk;
      if (successOk && req.success?.path) {
        const got = getPath(body, req.success.path);
        successOk = (req.success.equals ?? [true]).some((e) => String(e) === String(got));
      }
      const classified = classifyOutcome(req.outcome, { http_status: res.status, body, success_ok: successOk });
      return {
        step: { name, ok: classified.class === 'accepte', http_status: res.status, outcome: classified.class, latency_ms: elapsed(), rule_index: classified.rule_index, error: null },
        body,
        classified,
        ...(pre ? { pre } : {}),
      };
    } catch (e) {
      const m = stepErrorOf(e);
      return failed(m.error, m.outcome, m.cause);
    }
  }

  private async runPre(pre: PreSpec, vars: Vars, path: string): Promise<{ value?: string; step: AggStep }> {
    const ttl = (pre.ttl_s ?? 0) * 1000;
    const cached = ttl > 0 ? this.preCache.get(path) : undefined;
    if (cached && cached.expiresAt > this.now()) return { value: cached.value, step: { name: 'pre', ok: true, outcome: 'accepte', latency_ms: 0, rule_index: null, error: null } };
    const r = await this.call('pre', pre.request, vars, () => `${path}.request`, 1);
    if (r.classified.class !== 'accepte') return { step: r.step };
    const value = getString(r.body, pre.value);
    if (!value) return { step: { ...r.step, ok: false, outcome: 'indisponible', error: 'reference_absente' } };
    // A one-time code is a secret for the masker: never in an error, a log or a report.
    this.resolved.add(value);
    if (ttl > 0) this.preCache.set(path, { value, expiresAt: this.now() + ttl });
    return { value, step: r.step };
  }

  private url(template: string, vars: Vars, path: string): URL {
    const rendered = renderRestrictedUrl(template, vars, this.refs, path);
    if (/^https:\/\//i.test(template)) return new URL(rendered);
    if (!template.startsWith('/') || template.startsWith('//')) throw new TemplateError(`${path} : chemin relatif attendu (commencant par un seul /)`);
    const base = renderRestrictedUrl(this.descriptor.base_url, {}, this.refs, 'base_url').replace(/\/+$/, '');
    return new URL(`${base}${rendered}`);
  }

  private async build(req: AggRequestSpec, vars: Vars, origin: Origin): Promise<Built> {
    if (!req.url) throw new TemplateError(`${origin('url')}.url : requis`);
    const url = this.url(req.url, vars, `${origin('url')}.url`);
    const method = req.method ?? 'POST';
    const format = req.format ?? (method === 'GET' ? 'none' : 'json');
    const headers: Record<string, string> = { accept: 'application/json' };
    const optional = new Set((this.descriptor.optional_headers ?? []).map((h) => h.toLowerCase()));
    const put = (name: string, template: string, path: string) => {
      const lower = name.toLowerCase();
      let value: string;
      try {
        value = renderRestrictedText(template, vars, this.refs, path);
      } catch (e) {
        // X9: soft resolution for an optional header only, and only for an absent value (never R1/R9).
        if (optional.has(lower) && e instanceof MissingRefError) return;
        throw e;
      }
      if (value === '' && optional.has(lower)) return;
      headers[lower] = value;
    };
    const modeHeaders = this.mode ? (this.descriptor.modes?.[this.mode]?.headers ?? {}) : {};
    for (const [k, t] of Object.entries(modeHeaders)) put(k, t, `modes.${this.mode}.headers.${k}`);
    for (const [k, t] of Object.entries(req.headers ?? {})) put(k, t, `${origin('headers')}.headers.${k}`);
    const auth = req.auth ?? this.descriptor.auth;
    await this.applyAuth(auth, req.auth ? `${origin('auth')}.auth` : 'auth', headers, url);
    let body: string | undefined;
    let rendered: unknown;
    if (format !== 'none' && req.body !== undefined) {
      rendered = renderRestricted(req.body, vars, this.refs, `${origin('body')}.body`);
      if (format === 'json') {
        headers['content-type'] ??= 'application/json';
        body = JSON.stringify(rendered);
      } else {
        headers['content-type'] ??= 'application/x-www-form-urlencoded';
        const form = new URLSearchParams();
        for (const [k, val] of Object.entries((rendered ?? {}) as Record<string, unknown>)) {
          if (val !== null && val !== undefined) form.set(k, typeof val === 'object' ? JSON.stringify(val) : String(val));
        }
        body = form.toString();
      }
    }
    if (req.sign) {
      const signPath = `${origin('sign')}.sign`;
      const chain = signChain(req.sign, rendered, (t, i) => renderRestrictedText(t, vars, this.refs, `${signPath}.fields.${i}.value`));
      const secret = renderRestrictedText(req.sign.secret, {}, this.refs, `${signPath}.secret`);
      const [h, value] = signatureHeader(req.sign, chain, secret, this.now());
      headers[h] = value;
    }
    return { url: url.toString(), method, headers, ...(body !== undefined ? { body } : {}) };
  }

  private async applyAuth(a: AuthSpec | undefined, path: string, headers: Record<string, string>, url: URL): Promise<void> {
    if (!a || a.type === 'none') return;
    const text = (t: string, key: string) => renderRestrictedText(t, {}, this.refs, `${path}.${key}`);
    switch (a.type) {
      case 'bearer':
        headers.authorization = `Bearer ${text(a.token, 'token')}`;
        return;
      case 'basic':
        headers.authorization = `Basic ${Buffer.from(`${text(a.username, 'username')}:${text(a.password, 'password')}`).toString('base64')}`;
        return;
      case 'header':
        headers[a.name.toLowerCase()] = text(a.value, 'value');
        return;
      case 'query':
        url.searchParams.set(a.name, text(a.value, 'value'));
        return;
      case 'oauth2_client_credentials':
        headers.authorization = `Bearer ${await this.oauthToken(a, path)}`;
        return;
    }
  }

  /** OAuth2 token through the SAME guarded fetch (token_url is an egress like any other, D3). */
  private async oauthToken(a: Extract<AuthSpec, { type: 'oauth2_client_credentials' }>, path: string): Promise<string> {
    const cached = this.tokens.get(path);
    if (cached && cached.expiresAt > this.now()) return cached.token;
    const tokenUrl = renderRestrictedUrl(a.token_url, {}, this.refs, `${path}.token_url`);
    const id = renderRestrictedText(a.client_id, {}, this.refs, `${path}.client_id`);
    const secret = renderRestrictedText(a.client_secret, {}, this.refs, `${path}.client_secret`);
    const form = new URLSearchParams({ grant_type: 'client_credentials' });
    if (a.scope) form.set('scope', a.scope);
    for (const [k, val] of Object.entries(a.extra ?? {})) form.set(k, val);
    const headers: Record<string, string> = { 'content-type': 'application/x-www-form-urlencoded', accept: 'application/json' };
    if ((a.client_auth ?? 'basic') === 'basic') headers.authorization = `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`;
    else {
      form.set('client_id', id);
      form.set('client_secret', secret);
    }
    let parsed: unknown = null;
    try {
      const res = await this.fetchFn(tokenUrl, { method: 'POST', headers, body: form.toString(), redirect: 'manual', signal: AbortSignal.timeout(DEFAULT_TIMEOUT_MS) });
      if (!res.ok) throw new EgressError('EGRESS_NETWORK', `jeton oauth2 refuse (HTTP ${res.status})`);
      parsed = JSON.parse(await res.text());
    } catch (e) {
      throw new TokenError(e);
    }
    const token = getString(parsed, a.token_path ?? 'access_token');
    if (!token) throw new TokenError(new EgressError('EGRESS_NETWORK', 'jeton oauth2 absent'));
    this.resolved.add(token);
    const ttl = Number(getPath(parsed, a.expires_path ?? 'expires_in'));
    const lifetimeMs = (Number.isFinite(ttl) && ttl > 0 ? ttl : 300) * 1000;
    this.tokens.set(path, { token, expiresAt: this.now() + Math.max(lifetimeMs - 60_000, 10_000) });
    return token;
  }
}
