import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { reloadConfig } from '../config';
import { RemindersService } from '../health/reminders.service';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `npm run reminders:recompute-farm -- <farmId>` (`node dist/scripts/recompute-farm.js <farmId>` in the image): recomputes the open
 * reminders of every subject (batches, dogs, animals) of ONE farm, through RemindersService (DEPLOIEMENT.md §5, farms listed by the
 * settings audit). Writes reminders only, never `farm_settings`. One subject at a time, a failing subject does not stop the others;
 * output: counts and subject ids, no personal data; exit code 0 if all recomputed, 2 if some failed or the farm does not exist (or is deleted).
 */
async function main() {
  const farmId = process.argv[2];
  if (!farmId || !UUID.test(farmId)) {
    // eslint-disable-next-line no-console
    console.error('usage : reminders:recompute-farm <farmId (uuid)>');
    process.exit(64);
  }
  process.env.SCHEDULER_ENABLED = 'false';
  reloadConfig();
  const app = await NestFactory.createApplicationContext(AppModule.register(), { logger: ['error', 'warn'] });
  try {
    const ds = app.get(DataSource);
    const reminders = app.get(RemindersService);
    const farm: Array<{ id: string }> = await ds.query(`SELECT id FROM farms WHERE id = $1 AND deleted_at IS NULL`, [farmId]);
    if (!farm.length) {
      // eslint-disable-next-line no-console
      console.error(`recompute-farm ${farmId} : ferme inexistante ou supprimee, rien recalcule`);
      process.exitCode = 2;
      return;
    }
    const subjects: Array<{ subject_type: string; id: string }> = await ds.query(
      `SELECT 'batch' AS subject_type, id FROM batches WHERE farm_id = $1 AND deleted_at IS NULL
       UNION ALL SELECT 'dog', id FROM dogs WHERE farm_id = $1 AND deleted_at IS NULL
       UNION ALL SELECT 'animal', id FROM animals WHERE farm_id = $1 AND deleted_at IS NULL ORDER BY 1, 2`,
      [farmId],
    );
    let ok = 0;
    const failed: string[] = [];
    for (const s of subjects) {
      try {
        await reminders.recompute(s.subject_type, s.id);
        ok++;
      } catch (e) {
        failed.push(`${s.subject_type}/${s.id} (${(e as Error).name})`);
      }
    }
    // eslint-disable-next-line no-console
    console.log(`recompute-farm ${farmId} : ${subjects.length} sujet(s), ${ok} recalcule(s), ${failed.length} en echec${failed.length ? ` : ${failed.join(', ')}` : ''}`);
    process.exitCode = failed.length ? 2 : 0;
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
