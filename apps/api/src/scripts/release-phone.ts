import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { Client } from 'pg';
import { AppModule } from '../app.module';
import { reloadConfig } from '../config';
import { MessagingService } from '../notifications/messaging.service';
import {
  describeReleasePhone,
  NoticeOutcome,
  notifyPhoneReleased,
  parseReleasePhoneArgs,
  parseReleasePhoneInput,
  RELEASE_PHONE_USAGE,
  releasePhone,
  ReleasePhoneError,
  ReleasePhoneInput,
  ReleasePhoneResult,
} from '../users/release-phone';

/**
 * `docker compose exec api node dist/scripts/release-phone.js --phone +2376XXXXXXXX [--execute --operator <nom> --ticket <reference>]`
 * (`npm run accounts:release-phone -- ...` in development; BE-16, D-15 Q-SEC05-01, auth-mot-de-passe x-operations['accounts:release-phone'],
 * runbook docs/DEPLOIEMENT.md). Dry run without --execute. Output only on the operator's terminal (number and address masked). With --execute,
 * after the COMMIT, the e-mail `auth_phone_released` goes through MessagingService (an application context without scheduler is started for it).
 * Exit codes: 0 done (or dry run), 64 usage (unknown, repeated or missing option, DATABASE_URL missing), 2 refused (invalid number, unknown
 * account, hors_site, proven number), 1 unexpected error. Runs with the application account (DATABASE_URL).
 */
async function main(): Promise<number> {
  let input: ReleasePhoneInput;
  try {
    input = parseReleasePhoneArgs(process.argv.slice(2));
    parseReleasePhoneInput(input);
  } catch (e) {
    if (e instanceof ReleasePhoneError) {
      // eslint-disable-next-line no-console
      console.error(`accounts:release-phone refuse (${e.code}) : ${e.message}\n${RELEASE_PHONE_USAGE}`);
      return e.code === 'usage' ? 64 : 2;
    }
    throw e;
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    // eslint-disable-next-line no-console
    console.error('DATABASE_URL requis');
    return 64;
  }
  const db = new Client({ connectionString: url });
  await db.connect();
  let result: ReleasePhoneResult;
  try {
    result = await releasePhone(db, input);
  } catch (e) {
    if (e instanceof ReleasePhoneError) {
      // eslint-disable-next-line no-console
      console.error(`accounts:release-phone refuse (${e.code}) : ${e.message}`);
      return e.code === 'usage' ? 64 : 2;
    }
    throw e;
  } finally {
    await db.end();
  }
  if (result.outcome.status === 'dry_run' || !result.notice) {
    // eslint-disable-next-line no-console
    console.log(describeReleasePhone(result.outcome, result.outcome.status === 'released' ? 'sans_adresse' : undefined));
    return 0;
  }
  // The release is committed: the e-mail is sent after it (never in the transaction), the outcome is printed whatever happens to it.
  process.env.SCHEDULER_ENABLED = 'false';
  reloadConfig();
  let notice: NoticeOutcome = 'echoue';
  try {
    const app = await NestFactory.createApplicationContext(AppModule.register(), { logger: ['error', 'warn'] });
    try {
      notice = await notifyPhoneReleased(app.get(MessagingService), result.notice);
    } finally {
      await app.close();
    }
  } catch (e) {
    // The number IS released (committed): say so, and why the e-mail did not leave (never the address).
    // eslint-disable-next-line no-console
    console.error(`accounts:release-phone : e-mail non envoye, demarrage de la messagerie en echec (${(e as Error).name})`);
  }
  // eslint-disable-next-line no-console
  console.log(describeReleasePhone(result.outcome, notice));
  return 0;
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: Error) => {
    // Message only: a pg error may quote the parameters of the query (the number).
    // eslint-disable-next-line no-console
    console.error(`accounts:release-phone : erreur inattendue (${e.name}${(e as { code?: string }).code ? ` ${(e as { code?: string }).code}` : ''})`);
    process.exit(1);
  });
