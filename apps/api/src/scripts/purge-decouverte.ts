import { createDataSource } from '../database/data-source';
import { describeReport, dryRun, fromDataSource, parsePurgeArgs, PurgeConfigError } from '../database/purge';

/**
 * `npm run accounts:purge-decouverte -- [--go-live-at=2026-12-15T08:00:00Z] [--json]` (DI-02, D-11 points 9 et 10, ADR-018,
 * docs/contracts/purge-decouverte.criteria.json). Wave 3: DRY RUN ONLY, nothing is written. `--execute`, `--restore` and the notice phase are
 * refused with a message (wave 4: BE-06, BB-04 b, QA-05, OPS-05; the real run needs the written approval of the product owner and a backup of
 * less than 24 h). Autonomous script on a DataSource, no Nest module. Needs DATABASE_URL, TRIAL_GO_LIVE_AT (or --go-live-at), TRIAL_HASH_PEPPER
 * (X-TRIAL), and SIGNUP_CUTOVER_AT for the e-mail rule of the report. Exit codes: 0 done, 64 usage, 2 refused, 1 error.
 */
async function main(): Promise<number> {
  const cmd = parsePurgeArgs(process.argv.slice(2));
  if (cmd.kind === 'usage') {
    // eslint-disable-next-line no-console
    console.error(cmd.message);
    return 64;
  }
  if (cmd.kind === 'refused') {
    // eslint-disable-next-line no-console
    console.error(cmd.message);
    return 2;
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    // eslint-disable-next-line no-console
    console.error('DATABASE_URL requis');
    return 64;
  }
  const ds = createDataSource(url);
  await ds.initialize();
  try {
    const report = await dryRun(fromDataSource(ds), { goLiveAt: cmd.goLiveAt, cutoverAt: cmd.cutoverAt });
    // eslint-disable-next-line no-console
    console.log(cmd.json ? JSON.stringify(report, null, 2) : describeReport(report));
    return 0;
  } catch (e) {
    if (e instanceof PurgeConfigError) {
      // eslint-disable-next-line no-console
      console.error(e.message);
      return 64;
    }
    throw e;
  } finally {
    await ds.destroy();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    // eslint-disable-next-line no-console
    console.error(e);
    process.exit(1);
  });
