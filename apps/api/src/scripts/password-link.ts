import { Client } from 'pg';
import { isProductionEnv } from '../common/env';
import { describePasswordLink, issuePasswordLink, linkBaseOf, parsePasswordLinkArgs, PasswordLinkError, PasswordLinkInput } from '../users/password-link';

/**
 * `docker compose exec api node dist/scripts/password-link.js (--phone +2376XXXXXXXX | --email prenom@domaine.tld) [--ttl-min 30] [--execute --operator <nom>]`
 * (`npm run accounts:password-link -- ...` in development; docs/DEPLOIEMENT.md "Donner un lien de mot de passe a un administrateur").
 * Dry run without --execute. With --execute the link is printed ONCE on the standard output of the operator's terminal and written nowhere
 * else (use `exec`, never `run` with logging, and no redirection to a file). Exit codes: 0 done (or dry run), 64 usage (unknown, repeated
 * or missing option, --ttl-min out of range, DATABASE_URL or PUBLIC_APP_URL missing), 2 refused (invalid number or address, no account,
 * inactive account, not a platform account), 1 unexpected error. Runs with the application account (DATABASE_URL).
 */
async function main(): Promise<number> {
  let input: PasswordLinkInput;
  let base: string;
  try {
    input = parsePasswordLinkArgs(process.argv.slice(2));
    base = linkBaseOf(process.env.PUBLIC_APP_URL, isProductionEnv());
  } catch (e) {
    // eslint-disable-next-line no-console
    console.error(`${(e as Error).message}\nusage : accounts:password-link (--phone <+E.164> | --email <adresse>) [--ttl-min <5-60>] [--execute --operator <nom> [--attest-phone]]`);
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
    console.log(describePasswordLink(await issuePasswordLink(db, input, base)));
    return 0;
  } catch (e) {
    if (e instanceof PasswordLinkError) {
      // eslint-disable-next-line no-console
      console.error(`accounts:password-link refuse (${e.code}) : ${e.message}`);
      return e.code === 'usage' ? 64 : 2;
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
    // Message only: a pg error may quote the parameters of the query (the number, the address).
    // eslint-disable-next-line no-console
    console.error(`accounts:password-link : erreur inattendue (${e.name}${(e as { code?: string }).code ? ` ${(e as { code?: string }).code}` : ''})`);
    process.exit(1);
  });
