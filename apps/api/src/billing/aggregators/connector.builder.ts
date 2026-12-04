import { createEgressFetch, EgressError } from '../../common/security/egress-guard';
import { ConnectorHttp, FetchFn } from '../../connectors/connector-http';
import { ConnectorSpec } from '../../connectors/connector.types';
import { RefResolver, RestrictedResolver } from '../../connectors/ref-resolver';
import { PaymentTemplate } from './aggregator.types';

/**
 * Turns the descriptor of a stored version into a connector that can call the aggregator (ADR-017 D2, D3).
 *
 * References `${secret:}` / `${param:}` / `${env:}` are resolved ONCE here, path by path through the restricted resolver (R1, R9 at run
 * time: a reference outside `secret_paths` is refused whatever the validator said when the version was written). `{{variables}}` are left
 * for the call. Every request of the connector goes through the egress guard (https, listed host, verified addresses, no redirect).
 * The resolved values stay in memory (accepted debt of the ADR) and are returned so that errors and journals can mask them.
 */
export interface BuildInput {
  code: string;
  version: number;
  mode: string | null;
  descriptor: Record<string, unknown>;
  params: Record<string, string>;
  secrets: Record<string, string>;
  template: PaymentTemplate | null;
}

export interface BuiltConnector {
  client: ConnectorHttp;
  spec: ConnectorSpec;
  /** Every value a reference resolved to, for masking. */
  resolved: string[];
}

export interface ConnectorBuilderPort {
  build(input: BuildInput): BuiltConnector;
}
export const CONNECTOR_BUILDER = Symbol('CONNECTOR_BUILDER');

export class DescriptorResolveError extends Error {
  constructor(
    readonly path: string,
    message: string,
  ) {
    super(`${path || 'descripteur'} : ${message}`);
    this.name = 'DescriptorResolveError';
  }
}

const TOKEN = /\$\{([^}]*)\}?/g;
const REF = /^(secret|param|env):([A-Za-z0-9_]+)$/;
/** Keys whose value is a URL: an inserted reference is percent-encoded there. */
const URL_KEYS = new Set(['url', 'token_url', 'base_url']);

function resolveString(s: string, path: string, resolver: RefResolver, encode: boolean): string {
  return s.replace(TOKEN, (m: string, inner: string) => {
    const ref = REF.exec(inner);
    if (!m.endsWith('}') || !ref) throw new DescriptorResolveError(path, 'reference invalide');
    const value = resolver.resolve(ref[1] as 'secret' | 'param' | 'env', ref[2], path);
    // A resolved value that looks like a reference or a template variable would be read again by the call: refused, never rescanned.
    if (value.includes('${') || value.includes('{{')) throw new DescriptorResolveError(path, 'valeur resolue inutilisable (contient une reference)');
    return encode ? encodeURIComponent(value) : value;
  });
}

/** Resolves every reference of a descriptor; keys are copied, `{{variables}}` are kept. Exported for tests. */
export function resolveDescriptorRefs(node: unknown, resolver: RefResolver, path = ''): unknown {
  if (typeof node === 'string') {
    const key = path.split('.').pop() ?? '';
    return resolveString(node, path, resolver, URL_KEYS.has(key));
  }
  if (Array.isArray(node)) return node.map((x, i) => resolveDescriptorRefs(x, resolver, path ? `${path}.${i}` : String(i)));
  if (node !== null && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (!k || k.includes('.')) throw new DescriptorResolveError(path, 'cle vide ou contenant un point');
      out[k] = resolveDescriptorRefs(v, resolver, path ? `${path}.${k}` : k);
    }
    return out;
  }
  return node;
}

export class DefaultConnectorBuilder implements ConnectorBuilderPort {
  build(i: BuildInput): BuiltConnector {
    const resolved: string[] = [];
    const resolver = new RestrictedResolver({
      secretPaths: i.template?.secret_paths ?? [],
      // A version in force never reads the environment (R6, Q-PAY-19): no variable is admitted here.
      templateEnv: [],
      envAllowlist: [],
      envSource: {},
      secrets: (name) => i.secrets[name],
      params: i.params,
      onResolved: (v) => resolved.push(v),
    });
    const spec = resolveDescriptorRefs(i.descriptor, resolver) as ConnectorSpec;
    const egress = createEgressFetch({});
    // The connector only passes URLs as text; a `Request` object would carry its own redirect and body handling past the guard.
    const guarded: FetchFn = (input, init) => {
      if (typeof input !== 'string' && !(input instanceof URL)) return Promise.reject(new EgressError('EGRESS_CONFIG', 'entree Request non prise en charge'));
      return egress(input, init);
    };
    return { client: new ConnectorHttp(i.code, spec, guarded), spec, resolved };
  }
}
