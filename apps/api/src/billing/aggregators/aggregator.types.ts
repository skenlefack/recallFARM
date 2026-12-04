import { createHash } from 'crypto';
import { descriptorIntegrityPayload } from '../../common/security/secret-box';

/**
 * Ports of the aggregator lifecycle (ADR-017 D1, D2, D5). The service codes against these interfaces; the real binding of
 * `PAYMENT_INTEGRITY` is the sealed box of task S-01 (`common/security/secret-box.ts`), the real validator is task I-06
 * (`connector.validation.ts`). Until then `aggregators.module.ts` binds a refusing integrity port (the keyring is "absent":
 * PAY-AGG-KEYRING) and a structural validator: nothing is ever signed or accepted with a stand-in key.
 */

/**
 * Same signature as `SecretBox.sign / verify` of S-01 (`common/security/secret-box.ts`): a `SecretBox` is bound as is. HMAC-SHA256 of the
 * canonical JSON of `payload`, key derived (HKDF, "payment-descriptor-v1") from the master key `integrity_kid` (ADR-017 D1).
 */
export interface IntegrityPort {
  /** Signs with the ACTIVE master key. Throws when no key is loaded (an error whose `rule` is PAY-AGG-KEYRING, or `KeyringUnavailableError`). */
  sign(payload: unknown): { integrity: string; integrity_kid: string };
  /** True only when `integrity` is the HMAC of `payload` under `integrityKid`. Throws or returns false when the key is not loaded. */
  verify(payload: unknown, integrity: string, integrityKid: string): boolean;
}
export const PAYMENT_INTEGRITY = Symbol('PAYMENT_INTEGRITY');

export class KeyringUnavailableError extends Error {
  constructor(message = 'cle maitresse absente') {
    super(message);
    this.name = 'KeyringUnavailableError';
  }
}

export interface DescriptorIssue {
  /** Path in the descriptor, e.g. `payment.initiate.url`. */
  path: string;
  /** PAY-AGG-INVALID, PAY-AGG-HOST, PAY-AGG-LITERAL-SECRET, PAY-AGG-ENV-FORBIDDEN, PAY-AGG-SECRET-REF. */
  rule: string;
  message: string;
}

/** What the validator needs about the aggregator (R3 values, R6 import state, R9 paths): none of it is a descriptor field. */
export interface ValidationContext {
  mode: string | null;
  params: Record<string, string>;
  /** Fields and `secret_paths` of the template of the aggregator; absent (aggregator without template): no reference is admitted (R9). */
  template?: { fields: PaymentTemplate['fields']; secret_paths: string[] };
  /** Names of the secrets already stored (R6: their `${env:}` is refused). */
  importedSecrets?: string[];
  /** Known secret values by name (R3: no literal equal to a secret). Never logged, never returned. */
  secretValues?: Record<string, string>;
  /** Version about to be activated: no `${env:}` at all (R6, Q-PAY-19). */
  forbidEnv?: boolean;
}

/** Complete validation of a descriptor (schema + R1 to R9). Returns every issue, never throws. */
export interface DescriptorValidatorPort {
  /**
   * True only for the COMPLETE validator (schema + R1 to R9, I-06). Fail-closed lock (revue S-04, M1): while the bound validator is not
   * complete, `submit` and `activate` answer 422 PAY-AGG-VALIDATOR-INCOMPLETE, so no descriptor written in the admin is ever activated
   * after a structural check only. Absent = false.
   */
  readonly isComplete?: boolean;
  validate(descriptor: unknown, ctx: ValidationContext): DescriptorIssue[];
}
export const DESCRIPTOR_VALIDATOR = Symbol('DESCRIPTOR_VALIDATOR');

/** What a template file brings (schema agregateur-modele.schema.json), reduced to what the lifecycle reads. */
export interface PaymentTemplate {
  code: string;
  version: string;
  label: string;
  descriptor: Record<string, unknown>;
  /** Names of the fields of kind `param` (the only ones `params` may carry at creation). */
  paramNames: string[];
  fields: Array<{ name: string; kind: 'secret' | 'param'; env?: string; min_length?: number }>;
  secret_paths: string[];
}
/** What GET /admin/payment-templates says about a template (contract PaymentTemplateView). Never a value, only whether an env variable is set. */
export interface PaymentTemplateView {
  code: string;
  version: string;
  label: string;
  description?: string;
  docs_url?: string;
  hosts: string[];
  modes: Array<'integration' | 'production'>;
  methods: string[];
  egress_ip_required?: boolean;
  notes?: string[];
  fields: Array<{
    name: string;
    kind: 'secret' | 'param';
    label: string;
    help?: string;
    required: boolean;
    required_in_modes?: Array<'integration' | 'production'>;
    env?: string;
    env_present?: boolean;
  }>;
}

export interface TemplateSourcePort {
  template(code: string): PaymentTemplate | null;
  /** Every valid template of the directory, by code. */
  list(): PaymentTemplateView[];
}
export const PAYMENT_TEMPLATES = Symbol('PAYMENT_TEMPLATES');

/** Canonical JSON: keys sorted at every depth, no whitespace. Two equal documents give the same string whatever their key order. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  if (v !== null && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o)
      .filter((k) => o[k] !== undefined)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
      .join(',')}}`;
  }
  return JSON.stringify(v) ?? 'null';
}

/** What a version freezes at submission. */
export interface VersionContent {
  descriptor: Record<string, unknown>;
  mode: string | null;
  params: Record<string, string>;
  secret_generations: Record<string, number>;
}

/**
 * "Empreinte" of a version: SHA-256 of its canonical content. It is what the admin test `connexion` records
 * (`payment_aggregator_tests.sha256`) and what `submit` requires to have passed. Task I-07 must call this very function
 * when it records a test report.
 */
export function versionFingerprint(c: VersionContent): string {
  return createHash('sha256')
    .update(canonicalJson({ descriptor: c.descriptor, mode: c.mode, params: c.params, secret_generations: c.secret_generations }))
    .digest('hex');
}

/**
 * Signed content of a version: the single form of S-01 (`descriptorIntegrityPayload`, aggregator id and version number included, so a
 * version line moved to another row does not verify). A version that was never submitted has no mode and no signature: its mode is
 * read as the empty string, which no signed payload carries (verify then answers "altered").
 */
export function versionIntegrityPayload(aggregatorId: string, version: number, c: VersionContent): Record<string, unknown> {
  return descriptorIntegrityPayload({
    aggregatorId, version, descriptor: c.descriptor, mode: c.mode ?? '', params: c.params, secretGenerations: c.secret_generations,
  });
}

const SECRET_REF = /\$\{secret:([a-z0-9_]{1,40})\}/g;

/** Names of the secrets a descriptor refers to (`${secret:name}`), sorted, without duplicates. Reads strings at every depth. */
export function secretRefs(descriptor: unknown): string[] {
  const found = new Set<string>();
  const walk = (v: unknown): void => {
    if (typeof v === 'string') {
      for (const m of v.matchAll(SECRET_REF)) found.add(m[1]);
    } else if (Array.isArray(v)) v.forEach(walk);
    else if (v !== null && typeof v === 'object') Object.values(v as Record<string, unknown>).forEach(walk);
  };
  walk(descriptor);
  return [...found].sort();
}
