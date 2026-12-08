import { EmailSpec } from './connector.types';
import { resolveEnv } from './template';

/**
 * Stream of an e-mail ({{stream}}) for its template code: `streams.by_template[code]` (own keys only), else `streams.default`; the
 * value's `${env:NAME}` references are resolved (TemplateError when unset: the e-mail is then not sent). Undefined without `streams`.
 * The code knows template codes only (generic message codes), never a provider nor a country.
 */
export function emailStream(spec: EmailSpec, templateCode: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  const streams = spec.streams;
  if (!streams) return undefined;
  const byTemplate = streams.by_template ?? {};
  const value = templateCode !== undefined && Object.hasOwn(byTemplate, templateCode) ? byTemplate[templateCode] : streams.default;
  return resolveEnv(value, env);
}
