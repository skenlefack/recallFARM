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
 * - --retire <kid> --out <fichier> : ecrit un NOUVEAU trousseau sans <kid> (0400, creation exclusive). Refuse (code 3) si la
 *                   cle est active ou encore utilisee (secrets + versions > 0). Le fichier monte n'est jamais modifie :
 *                   l'exploitation remplace le montage puis redemarre (runbook D-01).
 *
 * Chaque --apply et chaque --retire ecrit une ligne dans audit_log (entity payment_keyring : kid et compteurs, sans valeur).
 * Entrees : PAYMENT_SECRETS_KEYRING_FILE (trousseau), DATABASE_URL (role proprietaire : la mise a jour de integrity et
 * integrity_kid doit etre permise par le declencheur des versions). Sortie : compteurs, identifiants de ligne et codes
 * d'erreur seulement. Codes : 0 ok, 2 lignes en echec, 3 retrait refuse, 64 usage, 70 trousseau ou base indisponible.
 *
 * Colonnes lues (B-01, voir docs/plan/requests.md) : SQL ci-dessous.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client } from 'pg';
import {
  descriptorIntegrityPayload,
  KEYRING_FILE_ENV,
  keyringView,
  keyringWithout,
  KeyringUsage,
  loadKeyringFromEnv,
  rewrapBatch,
  SecretBox,
  SecretBoxError,
  StoredSecret,
  StoredVersion,
} from '../src/common/security/secret-box';

const SQL = {
  lock: `SELECT pg_advisory_xact_lock(hashtext('rf:secrets-rewrap'))`,
  secrets: `SELECT id, aggregator_id, name, generation, kid, envelope FROM payment_aggregator_secrets ORDER BY id FOR UPDATE`,
  versions: `SELECT id, aggregator_id, version, descriptor, mode, params, secret_generations, integrity, integrity_kid
               FROM payment_aggregator_versions ORDER BY id FOR UPDATE`,
  usage: `SELECT kid, sum(s)::int AS secrets, sum(v)::int AS versions FROM (
            SELECT kid, 1 AS s, 0 AS v FROM payment_aggregator_secrets
            UNION ALL SELECT integrity_kid, 0, 1 FROM payment_aggregator_versions) u GROUP BY kid ORDER BY kid`,
  updateSecret: `UPDATE payment_aggregator_secrets SET kid = $2, envelope = $3 WHERE id = $1`,
  updateVersion: `UPDATE payment_aggregator_versions SET integrity = $2, integrity_kid = $3 WHERE id = $1`,
  bumpGeneration: `UPDATE payment_config_state SET generation = generation + 1`,
  // Journal en ajout seul (repudiation) : kid et compteurs, jamais une valeur ni une enveloppe.
  audit: `INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, diff) VALUES ('payment_keyring', NULL, $1, NULL, 'exploitation', $2)`,
};

interface SecretRow {
  id: string;
  aggregator_id: string;
  name: string;
  generation: number;
  kid: string;
  envelope: string;
}

interface VersionRow {
  id: string;
  aggregator_id: string;
  version: number;
  descriptor: unknown;
  mode: string;
  params: unknown;
  secret_generations: Record<string, number> | null;
  integrity: string;
  integrity_kid: string;
}

type Args = { cmd: 'dry-run' } | { cmd: 'apply' } | { cmd: 'usage' } | { cmd: 'retire'; kid: string; out: string };

const USAGE = 'usage : secrets-rewrap [--apply | --usage | --retire <kid> --out <fichier>]';

function parseArgs(argv: string[]): Args | null {
  if (argv.length === 0) return { cmd: 'dry-run' };
  if (argv.length === 1 && argv[0] === '--apply') return { cmd: 'apply' };
  if (argv.length === 1 && argv[0] === '--usage') return { cmd: 'usage' };
  if (argv.length === 4 && argv[0] === '--retire' && argv[2] === '--out' && argv[1] && argv[3]) return { cmd: 'retire', kid: argv[1], out: argv[3] };
  return null;
}

/* eslint-disable no-console */
function out(line: string): void {
  console.log(line);
}

function fail(code: number, line: string): never {
  console.error(line);
  process.exit(code);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  if (!args) fail(64, USAGE);

  let box: SecretBox;
  try {
    box = new SecretBox(loadKeyringFromEnv());
  } catch (e) {
    if (e instanceof SecretBoxError) fail(70, `secrets-rewrap : ${e.message}`);
    throw e;
  }
  const url = process.env.DATABASE_URL;
  if (!url) fail(70, 'secrets-rewrap : DATABASE_URL non defini');

  const db = new Client({ connectionString: url, application_name: 'secrets-rewrap' });
  await db.connect();
  try {
    if (args.cmd === 'usage' || args.cmd === 'retire') {
      const usage = (await db.query<KeyringUsage>(SQL.usage)).rows;
      const view = keyringView(box.keyring, usage);
      for (const k of view.keys) {
        out(`${k.kid}${k.kid === view.active_kid ? ' (active)' : ''} charge=${k.loaded} secrets=${k.secrets} versions=${k.versions} retirable=${k.removable}`);
      }
      if (args.cmd === 'usage') return;
      const keyringPath = resolve(process.env[KEYRING_FILE_ENV]!.trim());
      if (resolve(args.out) === keyringPath) fail(64, 'secrets-rewrap : --out doit designer un nouveau fichier');
      let text: string;
      try {
        text = keyringWithout(readFileSync(keyringPath, 'utf8'), args.kid, view);
      } catch (e) {
        if (e instanceof SecretBoxError) fail(e.code === 'KEY_IN_USE' ? 3 : 70, `secrets-rewrap : retrait refuse : ${e.message}`);
        throw e;
      }
      writeFileSync(args.out, text, { mode: 0o400, flag: 'wx' });
      await db.query(SQL.audit, ['retire', { kid: args.kid, active_kid: view.active_kid }]);
      out(`trousseau sans ${args.kid} ecrit (0400) ; remplacer le montage puis redemarrer`);
      return;
    }

    await db.query('BEGIN');
    try {
      await db.query(SQL.lock);
      const secrets: StoredSecret[] = (await db.query<SecretRow>(SQL.secrets)).rows.map((r) => ({
        id: r.id,
        ref: { aggregatorId: r.aggregator_id, name: r.name, generation: Number(r.generation) },
        sealed: { kid: r.kid, envelope: r.envelope },
      }));
      const versions: StoredVersion[] = [];
      const malformed: string[] = [];
      for (const r of (await db.query<VersionRow>(SQL.versions)).rows) {
        try {
          versions.push({
            id: r.id,
            payload: descriptorIntegrityPayload({
              aggregatorId: r.aggregator_id,
              version: Number(r.version),
              descriptor: r.descriptor,
              mode: r.mode,
              params: r.params,
              secretGenerations: r.secret_generations ?? {},
            }),
            integrity: r.integrity,
            integrity_kid: r.integrity_kid,
          });
        } catch (e) {
          if (!(e instanceof SecretBoxError)) throw e;
          malformed.push(`${r.id} (${e.code})`);
        }
      }
      const res = rewrapBatch(box, secrets, versions);
      const r = res.report;
      out(`cle active : ${box.keyring.activeKid}`);
      out(`secrets : ${r.secrets.rewrapped} a re-envelopper, ${r.secrets.unchanged} deja sous la cle active, ${r.secrets.failed.length} en echec`);
      out(`versions : ${r.versions.resigned} a re-signer, ${r.versions.unchanged} deja sous la cle active, ${r.versions.failed.length + malformed.length} en echec`);
      for (const f of r.secrets.failed) out(`  secret ${f.id} : ${f.code}`);
      for (const f of r.versions.failed) out(`  version ${f.id} : ${f.code}`);
      for (const m of malformed) out(`  version ${m}`);

      if (args.cmd === 'apply') {
        for (const u of res.secretUpdates) await db.query(SQL.updateSecret, [u.id, u.sealed.kid, u.sealed.envelope]);
        for (const u of res.versionUpdates) await db.query(SQL.updateVersion, [u.id, u.integrity, u.integrity_kid]);
        if (res.secretUpdates.length + res.versionUpdates.length > 0) await db.query(SQL.bumpGeneration);
        await db.query(SQL.audit, [
          'rewrap',
          {
            active_kid: box.keyring.activeKid,
            secrets_rewrapped: r.secrets.rewrapped,
            versions_resigned: r.versions.resigned,
            failed: r.secrets.failed.length + r.versions.failed.length + malformed.length,
          },
        ]);
        await db.query('COMMIT');
        out('ecrit (transaction validee)');
      } else {
        await db.query('ROLLBACK');
        out('simulation : rien ecrit (relancer avec --apply)');
      }
      if (r.secrets.failed.length + r.versions.failed.length + malformed.length > 0) process.exitCode = 2;
    } catch (e) {
      await db.query('ROLLBACK');
      throw e;
    }
  } finally {
    await db.end();
  }
}

main().catch((e: unknown) => {
  // Nom de l'erreur et code seulement : un message pg peut citer une valeur de ligne.
  const err = e as { name?: unknown; code?: unknown };
  fail(70, `secrets-rewrap : echec (${String(err?.name ?? 'Error')}${typeof err?.code === 'string' ? ` ${err.code}` : ''})`);
});
