import { Module } from '@nestjs/common';
import { ParcoursFarmController } from './parcours-farm.controller';
import { ParcoursFarmService } from './parcours-farm.service';

/**
 * Farm side of the breeding paths (BE-PARC-01): catalogue, manifest, signed documents, enrollments, adjustments, tasks and
 * entries, reports, baseline, farm impact. Common (access, keys, audit) and params services are global modules.
 */
@Module({ providers: [ParcoursFarmService], controllers: [ParcoursFarmController], exports: [ParcoursFarmService] })
export class ParcoursFarmModule {}
