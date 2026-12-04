import { Module } from '@nestjs/common';
import type { SecretBox } from '../../common/security/secret-box';
import { AggregatorController } from './aggregator.controller';
import { FileTemplateSource, NoKeyringIntegrity, StructuralDescriptorValidator } from './aggregator.defaults';
import { AggregatorService } from './aggregator.service';
import { DESCRIPTOR_VALIDATOR, PAYMENT_INTEGRITY, PAYMENT_TEMPLATES } from './aggregator.types';
import { loadSecretBox, PAYMENT_SECRET_BOX } from './secrets.box';
import { PaymentKeyringController, PaymentSecretsController } from './secrets.controller';
import { PAYMENT_SECRET_ENV, PaymentSecretsService } from './secrets.service';

/**
 * Lifecycle of the payment aggregators (ADR-017, tasks B-01 and B-03) and their secrets (S-04). The sealed box of S-01 is loaded
 * once at start-up (`PAYMENT_SECRET_BOX`, null without a usable keyring) and is also the integrity key of the versions; without it
 * `NoKeyringIntegrity` refuses (PAY-AGG-KEYRING). I-06 (validator) replaces the `DESCRIPTOR_VALIDATOR` binding below.
 */
@Module({
  controllers: [AggregatorController, PaymentSecretsController, PaymentKeyringController],
  providers: [
    AggregatorService,
    PaymentSecretsService,
    { provide: PAYMENT_SECRET_BOX, useFactory: () => loadSecretBox() },
    { provide: PAYMENT_SECRET_ENV, useValue: process.env },
    { provide: PAYMENT_INTEGRITY, useFactory: (box: SecretBox | null) => box ?? new NoKeyringIntegrity(), inject: [PAYMENT_SECRET_BOX] },
    { provide: DESCRIPTOR_VALIDATOR, useClass: StructuralDescriptorValidator },
    { provide: PAYMENT_TEMPLATES, useFactory: () => new FileTemplateSource() },
  ],
  exports: [AggregatorService, PAYMENT_SECRET_BOX],
})
export class PaymentAggregatorsModule {}
