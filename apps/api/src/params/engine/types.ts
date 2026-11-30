import type { EntityDecl, EntityIgnored } from './entities';

export type ParamLevel = 'global' | 'filiere' | 'pays' | 'org';

export interface ParamObject {
  kind: string;
  code: string;
  override?: Record<string, OverridePolicy>;
  [prop: string]: unknown;
}

export interface OverridePolicy {
  policy: 'libre' | 'bornee' | 'ajout_seulement' | 'verrouillee';
  min?: number;
  max?: number;
  min_delta?: number;
  max_delta?: number;
  values?: unknown[];
}

export interface PackDoc {
  pack: string;
  version: string;
  level: ParamLevel;
  requires?: Record<string, string>;
  country?: string;
  currency?: string;
  languages?: string[];
  /** Country packs: `{ calling_code, national_numbers: [{ prefixes, length }], national_example? }`, checked by params/phone.ts (ENGINES.md §3). */
  phone?: unknown;
  /** Country packs: IANA time zone of the business dates (ENGINES.md §6). */
  timezone?: unknown;
  /** Filiere packs: speculation aliases, first = canonical (ENGINES.md §4.1). */
  speculations?: unknown;
  /** Filiere packs: `{ <batch|dog|animal>: { species, validity_rule? } }` (ENGINES.md §4.2). */
  entities?: unknown;
  objects: ParamObject[];
  i18n?: Record<string, Record<string, string>>;
  [k: string]: unknown;
}

export interface Rejection {
  kind: string;
  code: string;
  property: string;
  by_pack: string;
  reason: string;
}

export interface Resolved {
  objects: Record<string, ParamObject>;
  provenance: Record<string, Record<string, string>>;
  rejected: Rejection[];
  param_version: string;
  i18n: Record<string, Record<string, string>>;
  /** Entities provided by the filiere packs of the stack (ENGINES.md §4.2, Q-PAR-SPEC-01). */
  entities: Record<string, EntityDecl>;
  entities_ignored: EntityIgnored[];
  /** Filiere packs (`code@version`) whose `entities` is present but not an object. */
  entities_invalid: string[];
}

/** Farm-level overrides (`farm_settings`), keyed by "<kind>:<code>". */
export type FarmSettingsOverrides = Record<string, Record<string, unknown>>;
