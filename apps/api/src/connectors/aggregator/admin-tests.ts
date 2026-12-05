/**
 * Admin tests of an aggregator version (ADR-017 D2, D5, contract POST /v1/admin/payment-aggregators/{code}/tests), I-07.
 *
 * - `connexion` (probe, no money) and `solde` (balance): platform_admin or ops, any version. R1/R9 are checked again at
 *   run time by the restricted resolver: a refused reference answers 422 with its rule, nothing is sent.
 * - `paiement_plafonne` (a real payment, purpose `test`, excluded from entitlements): platform_admin only, approved or
 *   active version only (422 PAY-AGG-TEST-UNAPPROVED), amount within the cap of the version's mode (422 PAY-LIMIT), through
 *   THE SAME PATH AS THE CHECKOUT (routing, signature, callback, status): the `testCheckout` port is bound by the billing
 *   (backend-economie-reseau, B-06) to its checkout with `purpose = test`. On that path a reference refused at run time
 *   (R1/R9) is NOT a 422: the initiation fails definitively without any call (`reference_refusee`) and the report says so.
 *   A mode without `limits.max_amount_minor` + `currency` has no cap: the test is refused (PAY-LIMIT). NOKASH declares a cap
 *   for `integration` only, so `paiement_plafonne` is impossible in `production`; the first real Pro payment is made by the
 *   team through the normal checkout (runbook, ADR-017 D5).
 * - 5 tests per minute and per administrator (429).
 * - Reports carry HTTP status, outcome class, rule index and our own error code only: NEVER a message or a body of the
 *   aggregator (a secret could come back in it, encoded or truncated). Steps are rebuilt key by key.
 */
import { AppError, Errors } from '../../common/errors';
import { RefPolicyError } from '../ref-resolver';
import { usesVar } from '../template';
import type { AggregatorHttp, AggStep } from './aggregator-http';
import type { Limits } from './descriptor.types';

export type AdminTestKind = 'connexion' | 'solde' | 'paiement_plafonne';
export const ADMIN_TEST_KINDS: readonly AdminTestKind[] = ['connexion', 'solde', 'paiement_plafonne'];
export const ADMIN_TESTS_PER_MINUTE = 5;

/** Contract AggregatorTestDto. */
export interface AdminTestRequest {
  id: string;
  kind: AdminTestKind;
  version: number;
  country?: string;
  method?: string;
  phone?: string;
  amount?: { amount_minor: number; currency: string };
}

export interface AdminActor {
  id: string;
  platformAdmin: boolean;
  ops: boolean;
}

/** Version loaded by the registry (B-02) for a test: its client, state, fingerprint and the cap of its mode. */
export interface LoadedTestVersion {
  aggregator_id: string;
  version_id: string;
  state: 'brouillon' | 'soumise' | 'approuvee' | 'active' | 'retiree';
  /** versionFingerprint(content) of billing/aggregators/aggregator.types.ts (what `submit` checks). */
  sha256: string;
  client: AggregatorHttp;
}

export interface TestCheckoutInput {
  /** The test id, reused as the payment id (idempotent: a retried test is the same payment). */
  id: string;
  code: string;
  version: number;
  method: string;
  phone: string;
  amount_minor: number;
  currency: string;
  country: string;
  actor_id: string;
}

/**
 * What the paid test checkout answers. `replayed`: the payment of this id ran long ago and its report was never written (a crash between the
 * outcome and the report); `step` is read back from the payment (outcome and error code it recorded), `ran_at` is the payment's creation. Such a
 * report is answered, NEVER recorded (m-6, review of f0b8c7f).
 */
export type TestCheckoutResult = { payment_id: string; status: string; step: AggStep; replayed?: false } | { payment_id: string; status: string; step: AggStep; replayed: true; ran_at: Date };

export interface AdminTestPorts {
  /**
   * Idempotency by test id (contract: same id = same report): the stored report when this id already ran FOR THIS aggregator, version and kind;
   * 409 PAY-AGG-ID when it ran for another; null when it never ran. Called after the roles, before the rate limit (a replay costs nothing).
   */
  replay?(id: string, code: string, dto: AdminTestRequest): Promise<AdminTestReport | null>;
  load(code: string, version: number): Promise<LoadedTestVersion | null>;
  /** INSERT into payment_aggregator_tests (append-only: no id, no created_at); returns the server time. */
  record(row: {
    /** The test id of the request: the row's own id, so that a retry finds it (idempotent). */
    id: string;
    aggregator_id: string;
    version_id: string;
    kind: AdminTestKind;
    passed: boolean;
    sha256: string;
    payment_id: string | null;
    steps: ReportStep[];
    ran_by: string;
  }): Promise<{ ran_at: Date }>;
  /** Checkout of a capped test payment by the very path of a real checkout (B-06). */
  testCheckout(input: TestCheckoutInput): Promise<TestCheckoutResult>;
}

export interface RateLimiter {
  hit(key: string, windowMs: number): Promise<{ count: number; ttlMs: number }>;
}

/** One step of a report (contract AggregatorTestView.steps[]): no free text. */
export interface ReportStep {
  name: string;
  ok: boolean;
  http_status?: number;
  outcome?: AggStep['outcome'];
  latency_ms?: number;
  rule_index: number | null;
  error: AggStep['error'];
}

export interface AdminTestReport {
  id: string;
  kind: AdminTestKind;
  version: number;
  sha256: string;
  passed: boolean;
  ran_at: string;
  ran_by: string;
  payment_id: string | null;
  steps: ReportStep[];
  /** BE-A02-17 (contract 0.6.5): only on a paid test report READ BACK from the payment (never recorded); absent on a recorded report. */
  replayed?: true;
}

/** Copies only the contract keys of a step: whatever an AggStep may carry later, no text leaves. */
export function reportStep(s: AggStep): ReportStep {
  return {
    name: s.name,
    ok: s.ok,
    ...(typeof s.http_status === 'number' ? { http_status: s.http_status } : {}),
    outcome: s.outcome,
    latency_ms: s.latency_ms,
    rule_index: s.rule_index,
    error: s.error,
  };
}

/** Cap of the version's mode (X10, X12): `max_amount_minor` in `currency`. */
export function modeCap(client: AggregatorHttp): Limits | null {
  const limits = client.mode ? client.descriptor.modes?.[client.mode]?.limits : undefined;
  return limits?.max_amount_minor !== undefined && limits.currency ? limits : null;
}

/**
 * `record` found the test id already written (two simultaneous requests with the same id, m-6): the caller answers with the stored report
 * (the replay), never with a 500.
 */
export class TestIdTakenError extends Error {
  constructor() {
    super('identifiant de test deja enregistre');
    this.name = 'TestIdTakenError';
  }
}

export class AdminTestRunner {
  constructor(
    private readonly ports: AdminTestPorts,
    private readonly limiter: RateLimiter,
  ) {}

  async run(code: string, dto: AdminTestRequest, actor: AdminActor): Promise<AdminTestReport> {
    if (!ADMIN_TEST_KINDS.includes(dto.kind)) throw Errors.business('PAY-AGG-TEST-KIND', 'Type de test inconnu');
    const allowed = dto.kind === 'paiement_plafonne' ? actor.platformAdmin : actor.platformAdmin || actor.ops;
    if (!allowed) throw Errors.forbidden();
    const replayed = await this.ports.replay?.(dto.id, code, dto);
    if (replayed) return replayed;
    const hit = await this.limiter.hit(`payment-aggregator-tests:${actor.id}`, 60_000);
    if (hit.count > ADMIN_TESTS_PER_MINUTE) throw Errors.rateLimited(Math.max(1, Math.ceil(hit.ttlMs / 1000)), 'PAY-AGG-TEST-RATE');
    const v = await this.ports.load(code, dto.version);
    if (!v) throw Errors.notFound('Version');
    let steps: ReportStep[];
    let paymentId: string | null = null;
    try {
      if (dto.kind === 'paiement_plafonne') {
        const r = await this.cappedPayment(code, dto, v, actor).catch(async (e: unknown) => {
          // The paid test of this id is in flight or finished elsewhere: its stored report when the winner has written it, else 409. A report
          // is never written from a replay (m-6, review of f0b8c7f).
          if (!(e instanceof AppError) || e.extra.details?.rule !== 'PAY-AGG-TEST-IN-PROGRESS') throw e;
          const stored = await this.ports.replay?.(dto.id, code, dto);
          if (stored) return { stored };
          throw e;
        });
        if ('stored' in r) return r.stored;
        if (r.replayed) {
          const step = reportStep(r.step);
          return { id: dto.id, kind: dto.kind, version: dto.version, sha256: v.sha256, passed: step.ok, ran_at: r.ran_at.toISOString(), ran_by: actor.id, payment_id: r.payment_id, steps: [step], replayed: true };
        }
        paymentId = r.payment_id;
        steps = [reportStep(r.step)];
      } else steps = await this.noMoney(dto, v);
    } catch (e) {
      // R1 / R9 refused at run time: 422 with the rule, the reference name only (never a value).
      if (e instanceof RefPolicyError) throw Errors.business(e.code, 'Reference refusee par le modele', { path: e.path });
      throw e;
    }
    const passed = steps.length > 0 && steps.every((s) => s.ok);
    let ran_at: Date;
    try {
      ({ ran_at } = await this.ports.record({ id: dto.id, aggregator_id: v.aggregator_id, version_id: v.version_id, kind: dto.kind, passed, sha256: v.sha256, payment_id: paymentId, steps, ran_by: actor.id }));
    } catch (e) {
      // m-6: the same id recorded meanwhile by a simultaneous request: its report is THE report (same id = same report), or 409 PAY-AGG-ID.
      const won = e instanceof TestIdTakenError ? await this.ports.replay?.(dto.id, code, dto) : null;
      if (won) return won;
      throw e;
    }
    return { id: dto.id, kind: dto.kind, version: dto.version, sha256: v.sha256, passed, ran_at: ran_at.toISOString(), ran_by: actor.id, payment_id: paymentId, steps };
  }

  private async noMoney(dto: AdminTestRequest, v: LoadedTestVersion): Promise<ReportStep[]> {
    const p = v.client.descriptor.payment;
    const req = dto.kind === 'connexion' ? p.probe : p.balance;
    if (!req) throw Errors.business('PAY-AGG-TEST-KIND', dto.kind === 'connexion' ? 'Aucune sonde decrite (payment.probe)' : 'Aucun solde decrit (payment.balance)', { reason: 'type_inconnu' });
    if (usesVar([req.url, req.headers, req.body], 'country') && !dto.country) throw Errors.validation({ country: 'pays requis par la requete de test' });
    const name = dto.kind === 'connexion' ? 'probe' : 'balance';
    const r = await v.client.call(name, req, { country: dto.country ?? '' }, () => `payment.${name}`);
    return [...(r.pre ? [reportStep(r.pre)] : []), reportStep(r.step)];
  }

  private async cappedPayment(code: string, dto: AdminTestRequest, v: LoadedTestVersion, actor: AdminActor) {
    if (v.state !== 'approuvee' && v.state !== 'active') throw Errors.business('PAY-AGG-TEST-UNAPPROVED', 'Paiement de test seulement sur une version approuvee ou active');
    const missing: Record<string, string> = {};
    if (!dto.method) missing.method = 'requis';
    if (!dto.amount) missing.amount = 'requis';
    if (!dto.country) missing.country = 'requis';
    if (Object.keys(missing).length) throw Errors.validation(missing);
    // A method that redirects or asks the payer for data (the card) cannot be tested this way at the pilot: it is verified by the first real
    // payment of the team (runbook). A phone is required only for a method without redirect.
    const variant = v.client.descriptor.payment.methods?.[dto.method!] as { redirect?: boolean; payer_fields?: unknown[] } | undefined;
    if (variant?.redirect === true || (variant?.payer_fields?.length ?? 0) > 0) {
      throw Errors.business('PAY-AGG-TEST-KIND', 'Ce moyen ouvre une page de paiement : il se verifie par un vrai paiement', { reason: 'redirection' });
    }
    if (!dto.phone) throw Errors.validation({ phone: 'requis' });
    const cap = modeCap(v.client);
    const amount = dto.amount!;
    if (!Number.isSafeInteger(amount.amount_minor)) throw Errors.validation({ amount: 'entier en unite mineure attendu' });
    if (!cap || amount.currency !== cap.currency || amount.amount_minor > cap.max_amount_minor! || amount.amount_minor < 1)
      throw Errors.business('PAY-LIMIT', 'Montant hors du plafond du mode de la version', cap ? { max_amount_minor: cap.max_amount_minor, currency: cap.currency } : {});
    return this.ports.testCheckout({
      id: dto.id,
      code,
      version: dto.version,
      method: dto.method!,
      phone: dto.phone!,
      amount_minor: amount.amount_minor,
      currency: amount.currency,
      country: dto.country!,
      actor_id: actor.id,
    });
  }
}

