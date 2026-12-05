import { Module } from '@nestjs/common';
import { AGGREGATOR_SOURCE } from '../../connectors/aggregator/source';
import { RegistryAggregatorSource } from './aggregator.source';
import type { SecretBox } from '../../common/security/secret-box';
import { AdminNotificationsController } from './admin-notifications.controller';
import { AdminNotificationsService } from './admin-notifications.service';
import { AggregatorController, PaymentTemplatesController } from './aggregator.controller';
import { AggregatorDescriptorValidator, FileTemplateSource, NoKeyringIntegrity } from './aggregator.defaults';
import { AggregatorTestService } from './aggregator-tests.service';
import { AggregatorService } from './aggregator.service';
import { DESCRIPTOR_VALIDATOR, PAYMENT_INTEGRITY, PAYMENT_TEMPLATES } from './aggregator.types';
import { PaymentSecretVault } from './aggregator.vault';
import { PaymentRegistry } from './aggregator.registry';
import { PaymentBreaker } from './payment-breaker';
import { PaymentRoutingController } from './payment-routing.controller';
import { PaymentRoutingService } from './payment-routing.service';
import { loadSecretBox, PAYMENT_SECRET_BOX } from './secrets.box';
import { PaymentKeyringController, PaymentSecretsController } from './secrets.controller';
import { PAYMENT_SECRET_ENV, PaymentSecretsService } from './secrets.service';

/**
 * Lifecycle of the payment aggregators (ADR-017, tasks B-01 and B-03), their secrets (S-04), the registry and the routing (B-02, B-04).
 * The sealed box of S-01 is loaded ONCE at start-up (`PAYMENT_SECRET_BOX`, null without a usable keyring) and is also the integrity key of
 * the versions; without it `NoKeyringIntegrity` refuses (PAY-AGG-KEYRING). The validator is the complete one of I-06 (`isComplete`).
 */
@Module({
  controllers: [AdminNotificationsController, AggregatorController, PaymentTemplatesController, PaymentRoutingController, PaymentSecretsController, PaymentKeyringController],
  providers: [
    AdminNotificationsService,
    AggregatorService,
    AggregatorTestService,
    PaymentSecretsService,
    PaymentSecretVault,
    PaymentRegistry,
    PaymentBreaker,
    PaymentRoutingService,
    RegistryAggregatorSource,
    { provide: AGGREGATOR_SOURCE, useExisting: RegistryAggregatorSource },
    { provide: PAYMENT_SECRET_BOX, useFactory: () => loadSecretBox() },
    { provide: PAYMENT_SECRET_ENV, useValue: process.env },
    { provide: PAYMENT_INTEGRITY, useFactory: (box: SecretBox | null) => box ?? new NoKeyringIntegrity(), inject: [PAYMENT_SECRET_BOX] },
    { provide: DESCRIPTOR_VALIDATOR, useClass: AggregatorDescriptorValidator },
    { provide: PAYMENT_TEMPLATES, useFactory: () => new FileTemplateSource() },
  ],
  // Only what other modules use: the registry and the routing (billing), the source (callback route), the sealed box (billing seals the page URL).
  exports: [AdminNotificationsService, AggregatorTestService, PaymentRegistry, RegistryAggregatorSource, AGGREGATOR_SOURCE, PaymentRoutingService, PAYMENT_SECRET_BOX],
})
export class PaymentAggregatorsModule {}
