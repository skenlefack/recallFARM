import { Controller, Get, Req, Res } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiProduces, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { SkipThrottle } from '@nestjs/throttler';
import type { Request, Response } from 'express';
import { Public } from '../common/auth';
import { config } from '../config';
import { MetricsService } from './metrics.service';
import { assertMetricsAccess } from './metrics.access';

/** Prometheus scrape endpoint (ADR-010). Not published by the gateway; no JWT, no rate limit (the scraper is not a user). */
@ApiTags('exploitation')
@Controller('metrics')
export class MetricsController {
  constructor(private readonly metrics: MetricsService) {}

  @Public()
  @SkipThrottle()
  @ApiOperation({
    summary: 'Metriques Prometheus (format texte 0.0.4)',
    description:
      'Reserve a Prometheus, sur le reseau interne (le gateway ne publie pas cette route). Si METRICS_TOKEN est defini : en-tete Authorization: Bearer obligatoire. En production METRICS_TOKEN est obligatoire (refus de demarrer sans lui). Aucune donnee personnelle ni identifiant dans les etiquettes.',
  })
  @ApiProduces('text/plain; version=0.0.4')
  @ApiOkResponse({ description: 'Exposition Prometheus', content: { 'text/plain; version=0.0.4': { schema: { type: 'string' } } } })
  @ApiUnauthorizedResponse({ description: 'METRICS_TOKEN defini et jeton absent ou faux' })
  @Get()
  async scrape(@Req() req: Request, @Res() res: Response): Promise<void> {
    assertMetricsAccess(req, config());
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Type', this.metrics.contentType());
    // res.end, not res.send: Express would rewrite the parameters of the Content-Type (charset before version).
    res.end(await this.metrics.render());
  }
}

