import { Module } from '@nestjs/common';
import { AggregatorController } from './aggregator.controller';
import { FileTemplateSource, NoKeyringIntegrity, StructuralDescriptorValidator } from './aggregator.defaults';
import { AggregatorService } from './aggregator.service';
import { DESCRIPTOR_VALIDATOR, PAYMENT_INTEGRITY, PAYMENT_TEMPLATES } from './aggregator.types';

/**
 * Lifecycle of the payment aggregators (ADR-017, tasks B-01 and B-03). The three ports are bound here to their safe defaults;
 * S-01 (integrity key), I-06 (validator) replace `useClass`/`useFactory` below, nothing else changes.
 */
@Module({
  controllers: [AggregatorController],
  providers: [
    AggregatorService,
    { provide: PAYMENT_INTEGRITY, useClass: NoKeyringIntegrity },
    { provide: DESCRIPTOR_VALIDATOR, useClass: StructuralDescriptorValidator },
    { provide: PAYMENT_TEMPLATES, useFactory: () => new FileTemplateSource() },
  ],
  exports: [AggregatorService],
})
export class PaymentAggregatorsModule {}
