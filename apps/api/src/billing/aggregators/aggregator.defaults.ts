import { Logger } from '@nestjs/common';
import { readdirSync, readFileSync } from 'fs';
import { join } from 'path';
import { parseAllowedHosts } from '../../common/security/egress-guard';
import { loadKeyringFromEnv, SecretBox, SecretBoxError } from '../../common/security/secret-box';
import { validateAggregatorDescriptor } from '../../connectors/aggregator-validation';
import { parseEnvAllowlist } from '../../connectors/ref-resolver';
import {
  DescriptorIssue, DescriptorValidatorPort, IntegrityPort, KeyringUnavailableError, PaymentTemplate, PaymentTemplateView, TemplateSourcePort, ValidationContext,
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
  readonly isComplete = true;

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

  /**
   * Every PAYMENT template of the directory that parses and carries its own code; a broken file is skipped with a warning, never
   * fatal. Messaging models of the same directory (SMS, e-mail: descriptor without `payment`) are not payment templates: not listed.
   */
  list(): PaymentTemplateView[] {
    const dir = this.dir();
    if (!dir) return [];
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch (e) {
      this.log.warn(`repertoire des modeles illisible : ${(e as NodeJS.ErrnoException).code ?? 'erreur'}`);
      return [];
    }
    const out: PaymentTemplateView[] = [];
    for (const file of names.filter((n) => n.endsWith('.json')).sort()) {
      const code = file.slice(0, -5);
      if (!this.template(code)) continue;
      const j = JSON.parse(readFileSync(join(dir, file), 'utf8')) as {
        template: { code: string; version: string; label?: string; description?: string; docs_url?: string; hosts?: string[]; modes?: string[]; egress_ip_required?: boolean; notes?: string[] };
        fields?: Array<{ name: string; kind: 'secret' | 'param'; label?: string; help?: string; required?: boolean; required_in_modes?: string[]; env?: string }>;
        descriptor: { payment?: { methods?: Record<string, unknown> } };
      };
      if (!j.descriptor?.payment) continue;
      const modes = (j.template.modes ?? ['integration', 'production']).filter((m): m is 'integration' | 'production' => m === 'integration' || m === 'production');
      out.push({
        code,
        version: j.template.version,
        label: j.template.label ?? code,
        ...(j.template.description ? { description: j.template.description } : {}),
        ...(j.template.docs_url ? { docs_url: j.template.docs_url } : {}),
        hosts: j.template.hosts ?? [],
        modes,
        methods: Object.keys(j.descriptor.payment?.methods ?? {}).sort(),
        ...(j.template.egress_ip_required !== undefined ? { egress_ip_required: j.template.egress_ip_required } : {}),
        ...(j.template.notes ? { notes: j.template.notes } : {}),
        fields: (j.fields ?? [])
          .filter((f) => typeof f.name === 'string' && (f.kind === 'secret' || f.kind === 'param'))
          .map((f) => ({
            name: f.name,
            kind: f.kind,
            label: f.label ?? f.name,
            ...(f.help ? { help: f.help } : {}),
            required: f.required ?? false,
            ...(f.required_in_modes ? { required_in_modes: f.required_in_modes.filter((m): m is 'integration' | 'production' => m === 'integration' || m === 'production') } : {}),
            // Only the NAME of the variable and whether it is set on this server: never its value.
            ...(f.env ? { env: f.env, env_present: (process.env[f.env] ?? '') !== '' } : {}),
          })),
      });
    }
    return out;
  }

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
