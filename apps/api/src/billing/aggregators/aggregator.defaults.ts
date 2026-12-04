import { Logger } from '@nestjs/common';
import { readFileSync } from 'fs';
import { join } from 'path';
import {
  DescriptorIssue, DescriptorValidatorPort, IntegrityPort, KeyringUnavailableError, PaymentTemplate, TemplateSourcePort,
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
 * Structural validation only (shape the schema `agregateur-descripteur.schema.json` requires at its root): `base_url` in https,
 * `inbound_auth` and `payment` objects. The complete validation (every extension X1-X13, rules R1 to R9) is task I-06 and replaces
 * this binding through `DESCRIPTOR_VALIDATOR` without touching the lifecycle.
 */
export class StructuralDescriptorValidator implements DescriptorValidatorPort {
  /** Not the complete validator: submission and activation stay locked (PAY-AGG-VALIDATOR-INCOMPLETE). */
  readonly isComplete = false;
  validate(descriptor: unknown): DescriptorIssue[] {
    const d = descriptor as Record<string, unknown>;
    const out: DescriptorIssue[] = [];
    if (typeof d.base_url !== 'string' || !/^https:\/\/[^/\s]+/.test(d.base_url)) {
      out.push({ path: 'base_url', rule: 'PAY-AGG-INVALID', message: 'base_url doit etre une URL https' });
    }
    for (const k of ['inbound_auth', 'payment']) {
      const v = d[k];
      if (v === null || typeof v !== 'object' || Array.isArray(v)) out.push({ path: k, rule: 'PAY-AGG-INVALID', message: `${k} est requis (objet)` });
    }
    return out;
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
        fields?: Array<{ name?: string; kind?: string }>;
        descriptor?: Record<string, unknown>;
      };
      if (j.template?.code !== code || typeof j.template.version !== 'string' || !j.descriptor || typeof j.descriptor !== 'object') return null;
      return {
        code,
        version: j.template.version,
        label: j.template.label ?? code,
        descriptor: j.descriptor,
        paramNames: (j.fields ?? []).filter((f) => f.kind === 'param' && typeof f.name === 'string').map((f) => f.name as string),
      };
    } catch (e) {
      this.log.warn(`modele ${code} invalide : ${(e as Error).message}`);
      return null;
    }
  }
}
