/**
 * secrets-rewrap : rotation de la cle maitresse des secrets d'agregateurs (ADR-017 D1, S-01).
 *
 *   node -r ts-node/register/transpile-only scripts/secrets-rewrap.ts [--apply | --usage | --retire <kid> --out <fichier>]
 *
 * - sans option   : simulation. Compte ce qui serait re-enveloppe et re-signe, n'ecrit rien.
 * - --apply       : dans UNE transaction (verrou consultatif, lignes FOR UPDATE), re-enveloppe chaque DEK sous la cle active
 *                   et recalcule chaque HMAC d'integrite avec elle. Une ligne alteree ou sous une cle absente n'est jamais
 *                   re-signee : elle est signalee et le code de sortie vaut 2. Incremente payment_config_state.generation.
 * - --usage       : vue du trousseau (kid, charge, secrets, versions, retirable). Jamais de valeur.
 * - --retire <kid> --out <fichier> : dans une transaction sous le meme verrou, recompte l'usage, journalise, puis ecrit un
 *                   NOUVEAU trousseau sans <kid> (0400, creation exclusive). Refuse (code 3) si la cle est active ou encore
 *                   utilisee. Le fichier monte n'est jamais modifie : l'exploitation remplace le montage puis redemarre.
 *
 * Les brouillons (integrity_kid NULL) sont ignores. Chaque --apply et --retire ecrit une ligne dans audit_log
 * (entity payment_keyring : kid et compteurs, sans valeur).
 * Entrees : PAYMENT_SECRETS_KEYRING_FILE (trousseau), DATABASE_URL (role proprietaire : la mise a jour de integrity et
 * integrity_kid doit etre permise par le declencheur des versions). Codes : 0 ok, 2 lignes en echec, 3 retrait refuse,
 * 64 usage, 70 trousseau ou base indisponible.
 *
 * Logique et SQL : src/common/security/secrets-rewrap.runner.ts (teste).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import { KEYRING_FILE_ENV, loadKeyringFromEnv, SecretBox, SecretBoxError } from '../src/common/security/secret-box';
import { parseRewrapArgs, REWRAP_USAGE, runSecretsRewrap } from '../src/common/security/secrets-rewrap.runner';

/* eslint-disable no-console */
function fail(code: number, line: string): never {
  console.error(line);
  process.exit(code);
}

async function main(): Promise<void> {
  const args = parseRewrapArgs(process.argv.slice(2));
  if (!args) fail(64, REWRAP_USAGE);

  let box: SecretBox;
  try {
    box = new SecretBox(loadKeyringFromEnv());
  } catch (e) {
    if (e instanceof SecretBoxError) fail(70, `secrets-rewrap : ${e.message}`);
    throw e;
  }
  const url = process.env.DATABASE_URL;
  if (!url) fail(70, 'secrets-rewrap : DATABASE_URL non defini');
  const keyringPath = resolve(process.env[KEYRING_FILE_ENV]!.trim());

  const db = new Client({ connectionString: url, application_name: 'secrets-rewrap' });
  await db.connect();
  try {
    process.exitCode = await runSecretsRewrap(args, box, db, {
      readKeyring: () => readFileSync(keyringPath, 'utf8'),
      writeKeyring: (path, text) => writeFileSync(path, text, { mode: 0o400, flag: 'wx' }),
      isKeyringPath: (path) => resolve(path) === keyringPath,
      out: (line) => console.log(line),
      err: (line) => console.error(line),
    });
  } finally {
    await db.end();
  }
}

main().catch((e: unknown) => {
  // Nom de l'erreur et code seulement : un message pg peut citer une valeur de ligne.
  const err = e as { name?: unknown; code?: unknown };
  fail(70, `secrets-rewrap : echec (${String(err?.name ?? 'Error')}${typeof err?.code === 'string' ? ` ${err.code}` : ''})`);
});
