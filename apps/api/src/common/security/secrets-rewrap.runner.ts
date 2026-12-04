import { posix } from 'node:path';
import {
  descriptorIntegrityPayload,
  keyringView,
  keyringWithout,
  KeyringUsage,
  rewrapBatch,
  SecretBox,
  SecretBoxError,
  StoredSecret,
  StoredVersion,
} from './secret-box';

/**
 * Logique de `scripts/secrets-rewrap.ts` (ADR-017 D1, S-01), testable sans base : le script ne fait que charger le trousseau,
 * ouvrir la connexion et appeler `runSecretsRewrap`.
 *
 * Codes de sortie : 0 ok, 2 lignes en echec, 3 retrait refuse, 64 usage, 70 trousseau invalide.
 * Toute ecriture (--apply, --retire) se fait dans UNE transaction sous le verrou consultatif `rf:secrets-rewrap`, l'usage
 * des cles etant recompte dans cette transaction. Le journal (audit_log) est ecrit AVANT le fichier du nouveau trousseau.
 * Les brouillons (integrity_kid NULL, non signes) sont ignores : ils ne bloquent ni la rotation ni le retrait.
 */

export const REWRAP_SQL = {
  lock: `SELECT pg_advisory_xact_lock(hashtext('rf:secrets-rewrap'))`,
  secrets: `SELECT id, aggregator_id, name, generation, kid, envelope FROM payment_aggregator_secrets ORDER BY id FOR UPDATE`,
  versions: `SELECT id, aggregator_id, version, descriptor, mode, params, secret_generations, integrity, integrity_kid
               FROM payment_aggregator_versions WHERE integrity_kid IS NOT NULL ORDER BY id FOR UPDATE`,
  usage: `SELECT kid, sum(s)::int AS secrets, sum(v)::int AS versions FROM (
            SELECT kid, 1 AS s, 0 AS v FROM payment_aggregator_secrets
            UNION ALL SELECT integrity_kid, 0, 1 FROM payment_aggregator_versions WHERE integrity_kid IS NOT NULL) u
          GROUP BY kid ORDER BY kid`,
  updateSecret: `UPDATE payment_aggregator_secrets SET kid = $2, envelope = $3 WHERE id = $1`,
  updateVersion: `UPDATE payment_aggregator_versions SET integrity = $2, integrity_kid = $3 WHERE id = $1`,
  bumpGeneration: `UPDATE payment_config_state SET generation = generation + 1`,
  // Journal en ajout seul (repudiation) : kid et compteurs, jamais une valeur ni une enveloppe.
  audit: `INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, diff) VALUES ('payment_keyring', NULL, $1, NULL, 'exploitation', $2)`,
} as const;

/** Repertoire de sortie du nouveau trousseau en production (volume monte par le mode secrets-rewrap de l'entrypoint). */
export const REWRAP_OUT_DIR = '/out';

/** En production, `--out` doit designer un fichier SOUS /out (chemin resolu, sans echappement par ..). */
export function outPathAllowed(out: string, production: boolean): boolean {
  if (!production) return true;
  const r = posix.resolve('/', out);
  return r.startsWith(`${REWRAP_OUT_DIR}/`) && r.length > REWRAP_OUT_DIR.length + 1;
}

export const REWRAP_USAGE = 'usage : secrets-rewrap [--apply | --usage | --retire <kid> --out <fichier>]';

export type RewrapArgs = { cmd: 'dry-run' } | { cmd: 'apply' } | { cmd: 'usage' } | { cmd: 'retire'; kid: string; out: string };

export function parseRewrapArgs(argv: readonly string[]): RewrapArgs | null {
  if (argv.length === 0) return { cmd: 'dry-run' };
  if (argv.length === 1 && argv[0] === '--apply') return { cmd: 'apply' };
  if (argv.length === 1 && argv[0] === '--usage') return { cmd: 'usage' };
  if (argv.length === 4 && argv[0] === '--retire' && argv[2] === '--out' && argv[1] && argv[3]) return { cmd: 'retire', kid: argv[1], out: argv[3] };
  return null;
}

/** Sous-ensemble de pg.Client utilise. */
export interface SqlClient {
  query<R = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<{ rows: R[] }>;
}

export interface RewrapIo {
  /** Production (isProductionEnv) : `--out` limite a /out. */
  production: boolean;
  /** Texte du trousseau monte (contient des cles : jamais journalise). */
  readKeyring(): string;
  /** Ecrit le nouveau trousseau en 0400, creation exclusive (echec si le fichier existe). */
  writeKeyring(path: string, text: string): void;
  /** Vrai si `path` designe le trousseau monte. */
  isKeyringPath(path: string): boolean;
  out(line: string): void;
  err(line: string): void;
}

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

/** BEGIN ... COMMIT si `commit`, sinon ROLLBACK ; ROLLBACK puis relance sur erreur. */
async function inTransaction(db: SqlClient, fn: () => Promise<{ commit: boolean; code: number }>): Promise<number> {
  await db.query('BEGIN');
  let r: { commit: boolean; code: number };
  try {
    await db.query(REWRAP_SQL.lock);
    r = await fn();
  } catch (e) {
    await db.query('ROLLBACK');
    throw e;
  }
  await db.query(r.commit ? 'COMMIT' : 'ROLLBACK');
  return r.code;
}

async function printUsage(box: SecretBox, db: SqlClient, io: RewrapIo) {
  const view = keyringView(box.keyring, (await db.query<KeyringUsage>(REWRAP_SQL.usage)).rows);
  for (const k of view.keys) {
    io.out(`${k.kid}${k.kid === view.active_kid ? ' (active)' : ''} charge=${k.loaded} secrets=${k.secrets} versions=${k.versions} retirable=${k.removable}`);
  }
  return view;
}

export async function runSecretsRewrap(args: RewrapArgs, box: SecretBox, db: SqlClient, io: RewrapIo): Promise<number> {
  if (args.cmd === 'usage') {
    await printUsage(box, db, io);
    return 0;
  }
  if (args.cmd === 'retire') {
    if (io.isKeyringPath(args.out)) {
      io.err('secrets-rewrap : --out doit designer un nouveau fichier');
      return 64;
    }
    if (!outPathAllowed(args.out, io.production)) {
      io.err(`secrets-rewrap : --out doit designer un fichier sous ${REWRAP_OUT_DIR} en production`);
      return 64;
    }
    return inTransaction(db, async () => {
      const view = await printUsage(box, db, io);
      let text: string;
      try {
        text = keyringWithout(io.readKeyring(), args.kid, view);
      } catch (e) {
        if (!(e instanceof SecretBoxError)) throw e;
        io.err(`secrets-rewrap : retrait refuse : ${e.message}`);
        return { commit: false, code: e.code === 'KEY_IN_USE' ? 3 : 70 };
      }
      await db.query(REWRAP_SQL.audit, ['retire', { kid: args.kid, active_kid: view.active_kid }]);
      io.writeKeyring(args.out, text);
      io.out(`trousseau sans ${args.kid} ecrit (0400) ; remplacer le montage puis redemarrer`);
      return { commit: true, code: 0 };
    });
  }

  const apply = args.cmd === 'apply';
  return inTransaction(db, async () => {
    const secrets: StoredSecret[] = (await db.query<SecretRow>(REWRAP_SQL.secrets)).rows.map((r) => ({
      id: r.id,
      ref: { aggregatorId: r.aggregator_id, name: r.name, generation: Number(r.generation) },
      sealed: { kid: r.kid, envelope: r.envelope },
    }));
    const versions: StoredVersion[] = [];
    const malformed: string[] = [];
    for (const r of (await db.query<VersionRow>(REWRAP_SQL.versions)).rows) {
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
    const rep = res.report;
    const failed = rep.secrets.failed.length + rep.versions.failed.length + malformed.length;
    io.out(`cle active : ${box.keyring.activeKid}`);
    io.out(`secrets : ${rep.secrets.rewrapped} a re-envelopper, ${rep.secrets.unchanged} deja sous la cle active, ${rep.secrets.failed.length} en echec`);
    io.out(`versions : ${rep.versions.resigned} a re-signer, ${rep.versions.unchanged} deja sous la cle active, ${rep.versions.failed.length + malformed.length} en echec`);
    for (const f of rep.secrets.failed) io.out(`  secret ${f.id} : ${f.code}`);
    for (const f of rep.versions.failed) io.out(`  version ${f.id} : ${f.code}`);
    for (const m of malformed) io.out(`  version ${m}`);
    const code = failed > 0 ? 2 : 0;
    if (!apply) {
      io.out('simulation : rien ecrit (relancer avec --apply)');
      return { commit: false, code };
    }
    for (const u of res.secretUpdates) await db.query(REWRAP_SQL.updateSecret, [u.id, u.sealed.kid, u.sealed.envelope]);
    for (const u of res.versionUpdates) await db.query(REWRAP_SQL.updateVersion, [u.id, u.integrity, u.integrity_kid]);
    if (res.secretUpdates.length + res.versionUpdates.length > 0) await db.query(REWRAP_SQL.bumpGeneration);
    await db.query(REWRAP_SQL.audit, [
      'rewrap',
      { active_kid: box.keyring.activeKid, secrets_rewrapped: rep.secrets.rewrapped, versions_resigned: rep.versions.resigned, failed },
    ]);
    io.out('ecrit (transaction validee)');
    return { commit: true, code };
  });
}
