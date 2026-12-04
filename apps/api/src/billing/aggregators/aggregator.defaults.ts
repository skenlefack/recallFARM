import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import { parseAllowedHosts } from '../../common/security/egress-guard';
import { loadKeyringFromEnv, SecretBox, SecretBoxError } from '../../common/security/secret-box';
import { validateAggregatorDescriptor } from '../../connectors/aggregator-validation';
import { parseEnvAllowlist } from '../../connectors/ref-resolver';
import {
  DescriptorIssue, DescriptorValidatorPort, IntegrityPort, KeyringUnavailableError, PaymentTemplate, TemplateSourcePort, ValidationContext,
} from './aggregator.types';

/**
 * Integrity port used while the sealed box of S-01 is not bound: there is no key, so nothing is signed and nothing verifies (verify throws: the verdict is "keyring", not "altered").
 * Submission then answers PAY-AGG-KEYRING instead of recording an unsigned version. NOT a stand-in: it refuses.
 */
export class NoKeyringIntegrity implements IntegrityPort {
  sign(): { integrity: string; integrity_kid: string } {
    throw new KeyringUnavailableError();
  }
  verify(): boolean {
    throw new KeyringUnavailableError();
  }
}

/**
 * Real validator (task I-06): the shape of the JSON Schema and rules R1 to R9, from `connectors/aggregator-validation.ts`.
 * The environment (PAYMENT_ENV_ALLOWLIST, PAYMENT_ALLOWED_HOSTS) is read at each call: a deployment setting, not a constant.
 */
export class AggregatorDescriptorValidator implements DescriptorValidatorPort {
  validate(descriptor: unknown, ctx: ValidationContext): DescriptorIssue[] {
    let envAllowlist: string[];
    let allowedHosts: string[];
    try {
      envAllowlist = parseEnvAllowlist(process.env.PAYMENT_ENV_ALLOWLIST);
      allowedHosts = parseAllowedHosts(process.env.PAYMENT_ALLOWED_HOSTS);
    } catch (e) {
      // A bad deployment setting must not let anything through: the answer is a refusal that names the setting, never a value.
      return [{ path: '', rule: 'PAY-AGG-INVALID', message: `reglage du deploiement invalide (${e instanceof Error ? e.name : 'erreur'}) : PAYMENT_ENV_ALLOWLIST ou PAYMENT_ALLOWED_HOSTS` }];
    }
    const issues = validateAggregatorDescriptor(descriptor, {
      template: ctx.template ?? { fields: [], secret_paths: [] },
      envAllowlist,
      allowedHosts,
      secretValues: ctx.secretValues,
      importedSecrets: ctx.importedSecrets,
      forbidEnv: ctx.forbidEnv,
    });
    return issues.map((i) => ({ path: i.path, rule: i.rule, message: i.message }));
  }
}

/**
 * Binds the sealed box of S-01 when the keyring is configured; otherwise (no keyring file, unreadable keyring) the port that refuses:
 * submission and activation answer PAY-AGG-KEYRING and database aggregators are unavailable (ADR-017 D1). One box, two ports.
 */
export function loadPaymentBox(env: NodeJS.ProcessEnv = process.env, log: Pick<Logger, 'warn'> = new Logger('PaymentSecrets')): SecretBox | null {
  try {
    return new SecretBox(loadKeyringFromEnv(env));
  } catch (e) {
    if (e instanceof SecretBoxError && e.code === 'KEYRING_MISSING') log.warn('trousseau de cles absent : agregateurs de la base indisponibles');
    else log.warn(`trousseau de cles inutilisable (${e instanceof SecretBoxError ? e.code : 'erreur'}) : agregateurs de la base indisponibles`);
    return null;
  }
}

const TEMPLATE_CODE = /^[a-z0-9_]{2,30}$/;

/** Reads `<PAYMENT_TEMPLATES_DIR>/<code>.json` (schema agregateur-modele.schema.json). No directory configured: no template. */
export class FileTemplateSource implements TemplateSourcePort {
  private readonly log = new Logger('PaymentTemplates');

  constructor(private readonly dir: () => string | undefined = () => process.env.PAYMENT_TEMPLATES_DIR) {}

  template(code: string): PaymentTemplate | null {
    const dir = this.dir();
    if (!dir || !TEMPLATE_CODE.test(code)) return null;
    let raw: string;
    try {
      raw = readFileSync(join(dir, `${code}.json`), 'utf8');
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'ENOENT') this.log.warn(`modele ${code} illisible : ${(e as Error).message}`);
      return null;
    }
    try {
      const j = JSON.parse(raw) as {
        template?: { code?: string; version?: string; label?: string };
        fields?: Array<{ name?: string; kind?: string; env?: string; min_length?: number }>;
        secret_paths?: unknown;
        descriptor?: Record<string, unknown>;
      };
      if (j.template?.code !== code || typeof j.template.version !== 'string' || !j.descriptor || typeof j.descriptor !== 'object') return null;
      return {
        code,
        version: j.template.version,
        label: j.template.label ?? code,
        descriptor: j.descriptor,
        paramNames: (j.fields ?? []).filter((f) => f.kind === 'param' && typeof f.name === 'string').map((f) => f.name as string),
        fields: (j.fields ?? [])
          .filter((f) => typeof f.name === 'string' && (f.kind === 'secret' || f.kind === 'param'))
          .map((f) => ({
            name: f.name as string,
            kind: f.kind as 'secret' | 'param',
            ...(typeof f.env === 'string' ? { env: f.env } : {}),
            ...(typeof f.min_length === 'number' ? { min_length: f.min_length } : {}),
          })),
        secret_paths: Array.isArray(j.secret_paths) ? j.secret_paths.filter((x): x is string => typeof x === 'string') : [],
      };
    } catch (e) {
      this.log.warn(`modele ${code} invalide : ${(e as Error).message}`);
      return null;
    }
  }
}
