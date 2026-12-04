import { Injectable } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { AuthUser } from '../../common/auth';
import { Errors } from '../../common/errors';
import { KvService } from '../../common/kv.service';
import { SecretBoxError } from '../../common/security/secret-box';
import { PaymentAggregator, PaymentAggregatorSecret, PaymentAggregatorTest, PaymentAggregatorVersion } from '../../database/entities';
import {
  AdminActor, AdminTestKind, AdminTestPorts, AdminTestReport, AdminTestRequest, AdminTestRunner, ReportStep, TestCheckoutInput,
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
        id: t.id, kind: t.kind, version: numberOf.get(t.version_id) ?? 0, sha256: t.sha256, passed: t.passed, ran_at: t.ran_at.toISOString(), ran_by: t.ran_by,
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

  private async record(row: { aggregator_id: string; version_id: string; kind: AdminTestKind; passed: boolean; sha256: string; payment_id: string | null; steps: ReportStep[]; ran_by: string }): Promise<{ ran_at: Date }> {
    // Append-only table: neither id nor created_at is supplied, the database gives them.
    const r: Array<{ ran_at: Date }> = await this.ds.query(
      `INSERT INTO payment_aggregator_tests (aggregator_id, version_id, kind, passed, sha256, payment_id, steps, ran_by, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $8) RETURNING ran_at`,
      [row.aggregator_id, row.version_id, row.kind, row.passed, row.sha256, row.payment_id, JSON.stringify(row.steps), row.ran_by],
    );
    return { ran_at: r[0].ran_at };
  }

  private async testCheckout(input: TestCheckoutInput): ReturnType<TestCheckoutPort> {
    if (!this.checkout) throw Errors.business('PAY-AGG-TEST-KIND', 'Le paiement de test n’est pas disponible sur ce serveur');
    // A paid test moves real money: from a test run it only goes through a replaced fetch (a fake aggregator), never to a real host.
    if (process.env.NODE_ENV === 'test' && !this.registry.fetchIsFaked()) throw new Error('paiement_plafonne refuse : un test ne doit jamais joindre un hote reel');
    return this.checkout(input);
  }
}
