import { Module } from '@nestjs/common';
import { AggregatorController, PaymentTemplatesController } from './aggregator.controller';
import { PaymentRoutingController } from './payment-routing.controller';
import { AggregatorDescriptorValidator, FileTemplateSource, loadPaymentBox, NoKeyringIntegrity } from './aggregator.defaults';
import { AggregatorService } from './aggregator.service';
import { DESCRIPTOR_VALIDATOR, PAYMENT_BOX, PAYMENT_INTEGRITY, PAYMENT_TEMPLATES } from './aggregator.types';
import { PaymentSecretVault } from './aggregator.vault';
import { PaymentRegistry } from './aggregator.registry';
import { CONNECTOR_BUILDER, DefaultConnectorBuilder } from './connector.builder';
import { PaymentBreaker } from './payment-breaker';
import { PaymentRoutingService } from './payment-routing.service';

/**
 * Lifecycle of the payment aggregators (ADR-017, tasks B-01 and B-03). The integrity port IS the sealed box of S-01 when the keyring is
 * configured (`PAYMENT_SECRETS_KEYRING_FILE`), otherwise the port that refuses; the validator is the complete one of I-06.
 */
@Module({
  controllers: [AggregatorController, PaymentTemplatesController, PaymentRoutingController],
  providers: [
    AggregatorService,
    PaymentSecretVault,
    PaymentRegistry,
    PaymentBreaker,
    PaymentRoutingService,
    { provide: CONNECTOR_BUILDER, useClass: DefaultConnectorBuilder },
    { provide: PAYMENT_BOX, useFactory: () => loadPaymentBox() },
    { provide: PAYMENT_INTEGRITY, inject: [PAYMENT_BOX], useFactory: (box: ReturnType<typeof loadPaymentBox>) => box ?? new NoKeyringIntegrity() },
    { provide: DESCRIPTOR_VALIDATOR, useClass: AggregatorDescriptorValidator },
    { provide: PAYMENT_TEMPLATES, useFactory: () => new FileTemplateSource() },
  ],
  exports: [AggregatorService, PaymentSecretVault, PaymentRegistry, PaymentBreaker, PaymentRoutingService, PAYMENT_BOX, PAYMENT_INTEGRITY, PAYMENT_TEMPLATES],
})
export class PaymentAggregatorsModule {}
