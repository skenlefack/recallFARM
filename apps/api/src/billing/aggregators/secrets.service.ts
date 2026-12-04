import { Inject, Injectable, Logger } from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { AuthUser, hasPlatformRole } from '../../common/auth';
import { Errors } from '../../common/errors';
import { keyringView, KeyringUsage, KeyringView, SecretBox, SecretBoxError } from '../../common/security/secret-box';
import { REWRAP_SQL } from '../../common/security/secrets-rewrap.runner';
import { PAYMENT_SECRET_BOX } from './secrets.box';
import {
  envImportAllowed, envRefsOf, FORMAT_MESSAGES, literalSecretPaths, minLengthOf, openVersionOf, readSecretTemplate, replaceEnvRefs, SECRET_NAME,
  SecretField, secretFormatIssue, secretHint, SecretRowMeta, SecretStatusView, secretStatuses, SecretTemplate, TemplateUnavailableError, VersionMeta,
} from './secrets.rules';

/** Same entity as the lifecycle's journal (aggregator.service.ts AGGREGATOR_AUDIT_ENTITY): one journal per aggregator. */
const AUDIT_ENTITY = 'payment_aggregator';
/** Where the routes read a declared environment variable (import-env). Only names declared by the template are ever read. */
export const PAYMENT_SECRET_ENV = Symbol('PAYMENT_SECRET_ENV');

interface AggregatorRow {
  id: string;
  code: string;
  template_code: string | null;
}
interface VersionRow extends VersionMeta {
  version: number;
  editors: string[];
}

/**
 * Secret routes of the aggregators (ADR-017 D1, D2; task S-04; EF-ABO-01, RG-PAR-04).
 *
 * - WRITE ONLY: a value enters, is checked (form, R3), sealed by the box of S-01 (DEK per value, AES-256-GCM, AAD
 *   `aggregator_id|nom|generation`) and stored as a NEW generation attached to a draft. It is never read back by a route, never
 *   logged, never put in `audit_log` (diff `{nom, generation, kid}`), never put in an error message.
 * - FOUR EYES: whoever defines a secret of a draft joins its `editors`, so neither the service (`authors`) nor the trigger of the
 *   versions lets that person approve it.
 * - IMPORT (R6, Q-PAY-19): `import-env` reads ONLY the variables declared by the template (`fields[].env`), seals them, then
 *   rewrites the draft from `${env:X}` to `${secret:nom}`; the journal names the secrets, never their values.
 * Every write runs in one transaction under the aggregator row lock (`FOR UPDATE`, same lock as the lifecycle).
 */
@Injectable()
export class PaymentSecretsService {
  private readonly log = new Logger('PaymentSecrets');

  constructor(
    private readonly ds: DataSource,
    @Inject(PAYMENT_SECRET_BOX) private readonly box: SecretBox | null,
    @Inject(PAYMENT_SECRET_ENV) private readonly env: Readonly<Record<string, string | undefined>>,
  ) {}

  /* ------------------------------ reads ------------------------------ */

  async list(user: AuthUser, code: string): Promise<{ data: SecretStatusView[] }> {
    if (!hasPlatformRole(user, 'ops')) throw Errors.forbidden();
    return this.ds.transaction(async (m) => {
      const a = await this.aggregator(m, code, false);
      return { data: await this.statuses(m, a) };
    });
  }

  async keyring(user: AuthUser): Promise<KeyringView> {
    if (!hasPlatformRole(user)) throw Errors.forbidden();
    const usage: KeyringUsage[] = await this.ds.query(REWRAP_SQL.usage);
    return keyringView(this.box?.keyring ?? null, usage);
  }

  /* ------------------------------ writes ------------------------------ */

  /** New generation of `name`, attached to draft `version`. Answers nothing (204). */
  async set(user: AuthUser, code: string, name: string, version: number, value: string): Promise<void> {
    if (!hasPlatformRole(user)) throw Errors.forbidden();
    if (!SECRET_NAME.test(name)) throw Errors.validation({ name: 'nom de secret invalide' });
    await this.ds.transaction(async (m) => {
      const a = await this.aggregator(m, code, true);
      const template = this.template(a);
      const v = await this.draft(m, a, version);
      const field = this.field(template, v, name);
      // The draft still reads this secret from the environment: a stored generation would not be frozen by the submission and the
      // state would mislead (revue S-04, M2). Import it (R6) or replace the reference first.
      if (field?.env && envRefsOf(v.descriptor).has(field.env)) {
        throw Errors.business('PAY-AGG-ENV-FORBIDDEN', 'Le brouillon lit encore ce secret dans l’environnement : importer ou remplacer la reference ${env:} d’abord', {
          name, variables: [field.env],
        });
      }
      this.checkValue(template, v, name, field, value);
      const box = this.requireBox();
      await this.store(m, box, a, v, name, value, 'magasin', user);
      await this.joinEditors(m, v, user);
    });
  }

  /**
   * One-time import of the variables declared by the template into the encrypted store, attached to draft `version`; the draft
   * then refers to `${secret:nom}` only (R6). Idempotent: a name already imported into this draft is not imported again.
   */
  async importEnv(user: AuthUser, code: string, version: number, names: readonly string[]): Promise<{ data: SecretStatusView[] }> {
    if (!hasPlatformRole(user)) throw Errors.forbidden();
    const wanted = [...new Set(names)].sort();
    return this.ds.transaction(async (m) => {
      const a = await this.aggregator(m, code, true);
      const template = this.template(a);
      const v = await this.draft(m, a, version);
      const fields = new Map((template?.fields ?? []).map((f) => [f.name, f]));
      const undeclared = wanted.filter((n) => !fields.get(n)?.env);
      if (undeclared.length) {
        throw Errors.business('PAY-AGG-ENV-MISSING', `Aucune variable declaree par le modele pour : ${undeclared.join(', ')}`, { missing: undeclared, reason: 'non_declaree' });
      }
      // Defence in depth (PAY-SEC-11): even declared by the template, a variable outside PAYMENT_ENV_ALLOWLIST or of the application is never read.
      const forbidden = wanted.filter((n) => !envImportAllowed(fields.get(n)!.env!, this.env.PAYMENT_ENV_ALLOWLIST));
      if (forbidden.length) {
        throw Errors.business('PAY-AGG-ENV-FORBIDDEN', `Variable non autorisee a l’import : ${forbidden.join(', ')}`, {
          names: forbidden, variables: forbidden.map((n) => fields.get(n)!.env!),
        });
      }
      // One-time import (R6): a name already imported into THIS draft is skipped (idempotent replay); a name that already has any
      // other generation in the store (set by PUT, or imported for another version) is refused: the store is the source from then on.
      const rows: Array<{ name: string; source: string; version_id: string | null }> = await m.query(
        `SELECT name, source, version_id FROM payment_aggregator_secrets WHERE aggregator_id = $1 AND name = ANY($2::text[])`,
        [a.id, wanted],
      );
      const already = new Set(rows.filter((r) => r.version_id === v.id && r.source === 'env').map((r) => r.name));
      const stored = wanted.filter((n) => !already.has(n) && rows.some((r) => r.name === n));
      if (stored.length) {
        throw Errors.conflict(`Deja au magasin chiffre (remplacer par une nouvelle valeur) : ${stored.join(', ')}`, { rule: 'PAY-AGG-STATE', reason: 'deja_au_magasin', names: stored });
      }
      const todo = wanted.filter((n) => !already.has(n));
      const values = new Map<string, string>();
      const missing: string[] = [];
      for (const n of todo) {
        const raw = this.env[fields.get(n)!.env!];
        if (typeof raw === 'string' && raw !== '') values.set(n, raw);
        else missing.push(n);
      }
      if (missing.length) {
        throw Errors.business('PAY-AGG-ENV-MISSING', `Variable d'environnement absente pour : ${missing.join(', ')}`, {
          missing, variables: missing.map((n) => fields.get(n)!.env!), reason: 'absente',
        });
      }
      for (const [n, value] of values) this.checkValue(template, v, n, fields.get(n), value);
      if (values.size) {
        const box = this.requireBox();
        for (const [n, value] of values) await this.store(m, box, a, v, n, value, 'env', user);
      }
      // R6: the draft reads the store from now on, for every name of the call (imported now or before).
      const envToName = Object.fromEntries(wanted.map((n) => [fields.get(n)!.env!, n]));
      const rewritten = replaceEnvRefs(v.descriptor, envToName);
      if (rewritten.changed) {
        await m.query(
          `UPDATE payment_aggregator_versions SET descriptor = $2, sha256 = NULL, integrity = NULL, integrity_kid = NULL, secret_generations = '{}'::jsonb, updated_by = $3, updated_at = now() WHERE id = $1`,
          [v.id, JSON.stringify(rewritten.descriptor), user.id],
        );
        await this.audit(m, a, user, 'brouillon_modifie', { version: v.version, references: wanted });
      }
      // Four eyes: whoever imported a value or rewrote the draft answers for it; a replay that changed nothing makes nobody an editor.
      if (values.size || rewritten.changed) await this.joinEditors(m, v, user);
      return { data: await this.statuses(m, a) };
    });
  }

  /* ------------------------------ internals ------------------------------ */

  /** Template of the aggregator; a named template that cannot be read refuses (fail-closed), with a warning carrying the code only. */
  private template(a: AggregatorRow): SecretTemplate | null {
    try {
      return readSecretTemplate(a.template_code);
    } catch (e) {
      if (!(e instanceof TemplateUnavailableError)) throw e;
      this.log.warn(`modele d'agregateur illisible (${e.code})`);
      throw Errors.business('PAY-AGG-TEMPLATE', 'Modele de l’agregateur illisible : secrets indisponibles', { reason: e.code });
    }
  }

  private requireBox(): SecretBox {
    if (!this.box) throw Errors.business('PAY-AGG-KEYRING', 'Cle maitresse absente : impossible d’enregistrer un secret');
    return this.box;
  }

  private async aggregator(m: EntityManager, code: string, lock: boolean): Promise<AggregatorRow> {
    const rows: AggregatorRow[] = await m.query(
      `SELECT id, code, template_code FROM payment_aggregators WHERE code = $1 AND deleted_at IS NULL${lock ? ' FOR UPDATE' : ''}`,
      [code],
    );
    if (!rows[0]) throw Errors.notFound('Agregateur');
    return rows[0];
  }

  private async draft(m: EntityManager, a: AggregatorRow, version: number): Promise<VersionRow> {
    const rows: VersionRow[] = await m.query(
      `SELECT id, version, state, mode, descriptor, secret_generations, editors FROM payment_aggregator_versions WHERE aggregator_id = $1 AND version = $2 AND deleted_at IS NULL`,
      [a.id, version],
    );
    const v = rows[0];
    if (!v) throw Errors.notFound('Version');
    if (v.state !== 'brouillon') throw Errors.conflict('Un secret se rattache a un brouillon', { rule: 'PAY-AGG-STATE', state: v.state, version: v.version });
    return v;
  }

  /** The secret field `name`: declared by the template, or (no template) referred to by the draft. */
  private field(template: SecretTemplate | null, v: VersionRow, name: string): SecretField | undefined {
    const field = template?.fields.find((f) => f.name === name);
    const known = template ? !!field : JSON.stringify(v.descriptor).includes(`\${secret:${name}}`);
    if (!known) throw Errors.business('PAY-AGG-SECRET-FORMAT', 'Secret inconnu de ce modele', { field: 'name', name });
    return field;
  }

  /** Form (length, control characters, spaces) and R3. The value is never echoed: only a reason code and paths. */
  private checkValue(template: SecretTemplate | null, v: VersionRow, name: string, field: SecretField | undefined, value: string): void {
    const min = minLengthOf(field);
    const issue = secretFormatIssue(value, min);
    if (issue) throw Errors.business('PAY-AGG-SECRET-FORMAT', FORMAT_MESSAGES[issue], { name, reason: issue, min_length: min });
    const paths = literalSecretPaths(v.descriptor, template, name, value);
    if (paths.length) {
      throw Errors.business('PAY-AGG-LITERAL-SECRET', 'Cette valeur figure en clair dans le brouillon : la remplacer par une reference ${secret:}', { name, paths });
    }
  }

  private async store(m: EntityManager, box: SecretBox, a: AggregatorRow, v: VersionRow, name: string, value: string, source: 'magasin' | 'env', user: AuthUser): Promise<void> {
    const [{ next }] = await m.query(`SELECT COALESCE(max(generation), 0) + 1 AS next FROM payment_aggregator_secrets WHERE aggregator_id = $1 AND name = $2`, [a.id, name]);
    const generation = Number(next);
    let sealed: { kid: string; envelope: string };
    try {
      sealed = box.seal({ aggregatorId: a.id, name, generation }, value);
    } catch (e) {
      // The box refuses a value it cannot seal (empty, too long): a format answer. Its messages never cite the value.
      if (e instanceof SecretBoxError && e.rule) throw Errors.business(e.rule, 'Valeur refusee par le coffre', { name, reason: e.code });
      throw e;
    }
    await m.query(
      `INSERT INTO payment_aggregator_secrets (id, aggregator_id, name, generation, version_id, source, envelope, kid, hint, set_by)
       VALUES (gen_random_uuid(), $1, $2, $3, $4, $5, $6, $7, $8, $9)`,
      [a.id, name, generation, v.id, source, sealed.envelope, sealed.kid, secretHint(value), user.id],
    );
    await this.audit(m, a, user, source === 'env' ? 'secret_importe' : 'secret_defini', { nom: name, generation, kid: sealed.kid });
  }

  /** Four eyes (RG-PAR-04): defining a secret of a draft makes you one of its editors (the trigger of the versions reads `editors`). */
  private async joinEditors(m: EntityManager, v: VersionRow, user: AuthUser): Promise<void> {
    if (v.editors.includes(user.id)) return;
    await m.query(`UPDATE payment_aggregator_versions SET editors = array_append(editors, $2::uuid), updated_by = $2, updated_at = now() WHERE id = $1`, [v.id, user.id]);
    v.editors = [...v.editors, user.id];
  }

  private async statuses(m: EntityManager, a: AggregatorRow): Promise<SecretStatusView[]> {
    const template = this.template(a);
    const versions: VersionRow[] = await m.query(
      `SELECT v.id, v.version, v.state, v.mode, v.descriptor, v.secret_generations, v.editors
         FROM payment_aggregator_versions v JOIN payment_aggregators g ON g.id = v.aggregator_id
        WHERE v.aggregator_id = $1 AND v.deleted_at IS NULL AND (v.state IN ('brouillon', 'soumise', 'approuvee') OR v.version = g.active_version)`,
      [a.id],
    );
    // Metadata only: `envelope` is never selected here.
    const rows: SecretRowMeta[] = await m.query(
      `SELECT name, generation, version_id, source, kid, hint, set_by, set_at FROM payment_aggregator_secrets WHERE aggregator_id = $1 AND deleted_at IS NULL`,
      [a.id],
    );
    const active = versions.find((x) => x.state === 'active') ?? null;
    return secretStatuses({ template, rows, active, open: openVersionOf(versions), envDefined: (n) => typeof this.env[n] === 'string' && this.env[n] !== '' });
  }

  private async audit(m: EntityManager, a: AggregatorRow, user: AuthUser, action: 'secret_defini' | 'secret_importe' | 'brouillon_modifie', diff: Record<string, unknown>): Promise<void> {
    await m.query(`INSERT INTO audit_log (entity, entity_id, action, actor_id, actor_role, diff) VALUES ($1, $2, $3, $4, $5, $6)`, [
      AUDIT_ENTITY, a.id, action, user.id, user.platform_roles.join(','), JSON.stringify(diff),
    ]);
  }
}
