import { Global, Module } from '@nestjs/common';
import { MetricsController } from './metrics.controller';
import { MetricsService } from './metrics.service';

/** Prometheus metrics (ADR-010): registry and GET /v1/metrics. The HTTP duration middleware is mounted first by configureApp (bootstrap.ts), before the body parsers. Global: other modules only count. */
@Global()
@Module({ providers: [MetricsService], controllers: [MetricsController], exports: [MetricsService] })
export class MetricsModule {}
