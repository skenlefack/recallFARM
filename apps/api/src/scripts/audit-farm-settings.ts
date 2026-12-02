import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { DataSource } from 'typeorm';
import { AppModule } from '../app.module';
import { config, reloadConfig } from '../config';
import { loadPacksFromDir } from '../params/engine/packs-loader';
import { auditFarmSettings, readOnlyUrl, StoredFarmSettings } from '../params/farm-settings-audit';
import { ParamsService } from '../params/params.service';

/**
 * `npm run params:audit-farm-settings` (`node dist/scripts/audit-farm-settings.js` in the image) : releve, AVANT le
 * deploiement, des reglages de ferme enregistres que la nouvelle pile rejette (DEPLOIEMENT.md §5, Q-PAR-WF-06, ADR-015).
 * Lecture seule : la session PostgreSQL est ouverte en `default_transaction_read_only`. Sortie TSV
 * `farm_id, object, property, reason` puis un bilan ; code de sortie 0 (aucune ligne attendue : 0, sinon 2).
 * `--sans-sources` : pile servie seule, sans les sources du depot qui seraient importees au demarrage.
 */
async function main() {
  // Keeps the options already in the URL (statement_timeout, search_path...): the read-only setting is added to them.
  process.env.DATABASE_URL = readOnlyUrl(process.env.DATABASE_URL || config().databaseUrl);
  process.env.SCHEDULER_ENABLED = 'false';
  reloadConfig();
  const app = await NestFactory.createApplicationContext(AppModule.register(), { logger: ['error', 'warn'] });
  try {
    const ds = app.get(DataSource);
    const params = app.get(ParamsService);
    const farms: StoredFarmSettings[] = await ds.query(
      `SELECT f.id, f.country, f.speculations, f.organisation_id, s.overrides
         FROM farm_settings s JOIN farms f ON f.id = s.farm_id
        WHERE f.deleted_at IS NULL AND s.overrides IS NOT NULL AND s.overrides <> '{}'::jsonb
        ORDER BY f.id`,
    );
    const sources = process.argv.includes('--sans-sources') ? [] : loadPacksFromDir(config().packsDir);
    const rows = await auditFarmSettings(farms, async (farm) => (await params.stackFor(farm)).map((p) => p.doc), sources);
    const out = ['farm_id\tobject\tproperty\treason', ...rows.map((r) => [r.farm_id, r.object ?? '', r.property ?? '', r.reason].join('\t'))];
    // eslint-disable-next-line no-console
    console.log(out.join('\n'));
    // eslint-disable-next-line no-console
    console.log(`audit-farm-settings : ${farms.length} ferme(s) avec reglages, ${rows.length} ligne(s) rejetee(s)${sources.length ? ` (pile servie + sources du depot : ${sources.map((d) => `${d.pack}@${d.version}`).join(', ')} ; une source seulement proposee au studio n'est pas distinguee, voir les journaux du demarrage)` : ' (pile servie)'}`);
    process.exitCode = rows.length ? 2 : 0;
  } finally {
    await app.close();
  }
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
