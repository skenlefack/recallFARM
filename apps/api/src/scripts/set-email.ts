import { Client } from 'pg';
import { describeOutcome, parseSetEmailArgs, setAccountEmail, SetEmailError, SetEmailInput } from '../users/set-email';

/**
 * `npm run accounts:set-email -- --phone +2376XXXXXXXX --email prenom@domaine.tld [--execute --operator <nom>]`
 * (`node dist/scripts/set-email.js ...` in the image, docs/DEPLOIEMENT.md "Donner une adresse e-mail a un compte").
 * Dry run without --execute: the address is shown in clear to check its spelling. With --execute: masks only. Exit codes: 0 done (or dry run,
 * or nothing to do), 64 usage, 2 refused (invalid number or address, no account, address taken), 1 unexpected error.
 * Runs with the application account (DATABASE_URL): users.email and audit_log only.
 */
async function main(): Promise<number> {
  let input: SetEmailInput;
  try {
    input = parseSetEmailArgs(process.argv.slice(2));
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`${(e as Error).message}\nusage : accounts:set-email --phone <+E.164> --email <adresse> [--execute --operator <nom>]`);
    return 64;
  }
  const url = process.env.DATABASE_URL;
  if (!url) {
    // eslint-disable-next-line no-console
    console.error('DATABASE_URL requis');
    return 64;
  }
  const db = new Client({ connectionString: url });
  await db.connect();
  try {
    // eslint-disable-next-line no-console
    console.log(describeOutcome(await setAccountEmail(db, input)));
    return 0;
  } catch (e) {
    if (e instanceof SetEmailError) {
      // eslint-disable-next-line no-console
      console.error(`accounts:set-email refuse (${e.code}) : ${e.message}`);
      return 2;
    }
    throw e;
  } finally {
    await db.end();
  }
}

main()
  .then((code) => {
    process.exitCode = code;
  })
  .catch((e: Error) => {
    // Message only: a pg error may quote the parameters of the query (the address).
    // eslint-disable-next-line no-console
    console.error(`accounts:set-email : erreur inattendue (${e.name}${(e as { code?: string }).code ? ` ${(e as { code?: string }).code}` : ''})`);
    process.exit(1);
  });
