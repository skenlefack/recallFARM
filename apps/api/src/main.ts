import 'reflect-metadata';
import { Logger } from '@nestjs/common';
import { createApp, prepareRuntime, startBackgroundJobs } from './bootstrap';
import { config } from './config';

async function main() {
  const cfg = config(); // checks TZ (mandatory in production, IANA) before anything else (ENGINES.md §6)
  const app = await createApp();
  await prepareRuntime(app);
  await app.listen(cfg.port, '0.0.0.0');
  // Not awaited: /health answers while reminders scheduled by a pack upgrade are recomputed (revue v8 M-2).
  void startBackgroundJobs(app);
  Logger.log(`RecallFarm API on http://0.0.0.0:${cfg.port}/v1 (docs /v1/docs hors production, env ${cfg.nodeEnv}, kv ${cfg.redisUrl ? 'redis' : 'memory'})`, 'Bootstrap');
}

main().catch((e) => {
  // eslint-disable-next-line no-console
  console.error(e);
  process.exit(1);
});
