import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/auth';
import { Errors } from '../../common/errors';
import { KvService } from '../../common/kv.service';
import { SecretBoxError } from '../../common/security/secret-box';
import { PaymentAggregator, PaymentAggregatorSecret, PaymentAggregatorTest, PaymentAggregatorVersion } from '../../database/entities';
import {
  AdminActor, AdminTestKind, AdminTestPorts, AdminTestReport, AdminTestRequest, AdminTestRunner, ReportStep, TestCheckoutInput, TestIdTakenError,
} from '../../connectors/aggregator/admin-tests';
import type { AggStep } from '../../connectors/aggregator/aggregator-http';
import { PaymentRegistry } from './aggregator.registry';
import { AggregatorService } from './aggregator.service';
import { PaymentSecretVault } from './aggregator.vault';

/** The billing's checkout of a capped test payment (B-06): bound by `BillingService`, which this module cannot import (it imports this one). */
export type TestCheckoutPort = (input: TestCheckoutInput) => Promise<{ payment_id: string; status: string; step: AggStep }>;

/**
 * Admin tests of an aggregator version (contract `GET|POST /v1/admin/payment-aggregators/{code}/tests`, ADR-017 D2, D5; task I-07): the
 * executor of the integrations (`AdminTestRunner`: roles, rate limit, reports without any aggregator text) with its ports bound here.
 * Results are written to `payment_aggregator_tests` (append-only: the database gives the id and the time); `sha256` is the fingerprint of the
 * content that was tested (`versionFingerprint`), which `submit` requires on its own content.
 */
@Injectable()
export class AggregatorTestService {
  private checkout: TestCheckoutPort | null = null;
  private readonly runner: AdminTestRunner;

  constructor(
    private readonly ds: DataSource,
    private readonly aggregators: AggregatorService,
    private readonly vault: PaymentSecretVault,
    private readonly registry: PaymentRegistry,
    kv: KvService,
  ) {
    const ports: AdminTestPorts = {
      replay: (id, code, dto) => this.replay(id, code, dto),
      load: (code, version) => this.load(code, version),
      record: (row) => this.record(row),
      testCheckout: (input) => this.testCheckout(input),
    };
    this.runner = new AdminTestRunner(ports, kv);
  }

  /** The billing gives its test checkout at start-up (the port of B-06). */
  bindTestCheckout(port: TestCheckoutPort): void {
    this.checkout = port;
  }

  actorOf(user: AuthUser): AdminActor {
    return { id: user.id, platformAdmin: user.platform_roles.includes('platform_admin'), ops: user.platform_roles.includes('ops') };
  }

  run(user: AuthUser, code: string, dto: AdminTestRequest): Promise<AdminTestReport> {
    return this.runner.run(code, dto, this.actorOf(user));
  }

  /** Reports of the aggregator, newest first (contract AggregatorTestView[]): masked steps only. */
  async list(user: AuthUser, code: string): Promise<{ data: AdminTestReport[] }> {
    if (!user.platform_roles.includes('platform_admin') && !user.platform_roles.includes('ops')) throw Errors.forbidden();
    const a = await this.ds.getRepository(PaymentAggregator).findOne({ where: { code } });
    if (!a) throw Errors.notFound('Agregateur');
    const rows = await this.ds.getRepository(PaymentAggregatorTest).find({ where: { aggregator_id: a.id }, order: { ran_at: 'DESC' }, take: 50 });
    const versions = await this.ds.getRepository(PaymentAggregatorVersion).find({ where: { aggregator_id: a.id }, select: { id: true, version: true } });
    const numberOf = new Map(versions.map((v) => [v.id, v.version]));
    return {
      data: rows.map((t) => ({
        id: t.request_id, kind: t.kind, version: numberOf.get(t.version_id) ?? 0, sha256: t.sha256, passed: t.passed, ran_at: t.ran_at.toISOString(), ran_by: t.ran_by,
        payment_id: t.payment_id, steps: t.steps as unknown as ReportStep[],
      })),
    };
  }

  /* ------------------------------ ports ------------------------------ */

  private async load(code: string, n: number): ReturnType<AdminTestPorts['load']> {
    const t = await this.aggregators.testTarget(code, n);
    const rows = await this.ds.getRepository(PaymentAggregatorSecret).find({ where: { aggregator_id: t.aggregator.id } });
    const secrets: Record<string, string> = {};
    for (const [name, generation] of Object.entries(t.generations)) {
      const row = rows.find((r) => r.name === name && r.generation === generation);
      if (!row) throw Errors.business('PAY-AGG-SECRET-MISSING', `Secret ${name} introuvable`, { missing: [name] });
      try {
        secrets[name] = this.vault.open(t.aggregator.id, row);
      } catch (e) {
        if (e instanceof SecretBoxError) throw Errors.business('PAY-AGG-KEYRING', 'Secret illisible : trousseau de cles absent ou invalide', { name });
        throw e;
      }
    }
    return {
      aggregator_id: t.aggregator.id,
      version_id: t.version.id,
      state: t.version.state,
      sha256: t.sha256,
      client: this.registry.clientForTest(t.aggregator, t.version, secrets),
    };
  }

  /** Same id, same aggregator, version and kind: the stored report. Same id for anything else: 409 PAY-AGG-ID. Never ran: null. */
  private async replay(id: string, code: string, dto: AdminTestRequest): Promise<AdminTestReport | null> {
    const rows: Array<{ id: string; kind: AdminTestKind; version: number; code: string; sha256: string; passed: boolean; ran_at: Date; ran_by: string; payment_id: string | null; steps: ReportStep[] }> = await this.ds.query(
      `SELECT t.request_id AS id, t.kind, v.version, a.code, t.sha256, t.passed, t.ran_at, t.ran_by, t.payment_id, t.steps
         FROM payment_aggregator_tests t JOIN payment_aggregators a ON a.id = t.aggregator_id JOIN payment_aggregator_versions v ON v.id = t.version_id WHERE t.request_id = $1`,
      [id],
    );
    const t = rows[0];
    if (!t) return null;
    if (t.code !== code || t.version !== dto.version || t.kind !== dto.kind) throw Errors.conflict('Cet identifiant de test sert deja a un autre test', { rule: 'PAY-AGG-ID' });
    return { id: t.id, kind: t.kind, version: t.version, sha256: t.sha256, passed: t.passed, ran_at: t.ran_at.toISOString(), ran_by: t.ran_by, payment_id: t.payment_id, steps: t.steps };
  }

  private async record(row: { id: string; aggregator_id: string; version_id: string; kind: AdminTestKind; passed: boolean; sha256: string; payment_id: string | null; steps: ReportStep[]; ran_by: string }): Promise<{ ran_at: Date }> {
    // Append-only table (the database gives created_at): the test and its journal line `test` (diff {test_id, kind, version, passed}) go together.
    return this.ds.transaction(async (m) => {
      const r: Array<{ ran_at: Date }> = await m.query(
        `INSERT INTO payment_aggregator_tests (request_id, aggregator_id, version_id, kind, passed, sha256, payment_id, steps, ran_by, created_by)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9, $9) RETURNING ran_at`,
        [row.id, row.aggregator_id, row.version_id, row.kind, row.passed, row.sha256, row.payment_id, JSON.stringify(row.steps), row.ran_by],
      );
      await m.query(
        `INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, diff)
         SELECT 'payment_aggregator', a.id, 'test', $2::uuid, COALESCE((SELECT array_to_string(platform_roles, ',') FROM users WHERE id = $2::uuid), 'utilisateur'),
                jsonb_build_object('code', a.code, 'test_id', $1::text, 'kind', $3::text, 'version', v.version, 'passed', $4::boolean)
           FROM payment_aggregators a JOIN payment_aggregator_versions v ON v.id = $5 WHERE a.id = $6`,
        [row.id, row.ran_by, row.kind, row.passed, row.version_id, row.aggregator_id],
      );
      return { ran_at: r[0].ran_at };
    }).catch((e: unknown) => {
      // m-6: a simultaneous request with the same id recorded first (unique request_id): the runner answers with its report.
      const err = e as { code?: string; constraint?: string };
      if (err.code === '23505' && err.constraint === 'payment_aggregator_tests_request_id_key') throw new TestIdTakenError();
      throw e;
    });
  }

  private async testCheckout(input: TestCheckoutInput): ReturnType<TestCheckoutPort> {
    if (!this.checkout) throw Errors.business('PAY-AGG-TEST-KIND', 'Le paiement de test n’est pas disponible sur ce serveur');
    // A paid test moves real money: from a test run it only goes through a replaced fetch (a fake aggregator), never to a real host.
    if (process.env.NODE_ENV === 'test' && !this.registry.fetchIsFaked()) throw new Error('paiement_plafonne refuse : un test ne doit jamais joindre un hote reel');
    return this.checkout(input);
  }
}
