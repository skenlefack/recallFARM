/**
 * Test helpers shared by the aggregator specs and e2e (never imported by the application, outside src/).
 * Values are FICTITIOUS: no NOKASH key is ever read (connectors.env is never opened by tests).
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import type { EgressFetch } from '../../../src/common/security/egress-guard';
import type { AggregatorDescriptor, AggregatorMode } from '../../../src/connectors/aggregator/descriptor.types';
import { createAggregatorClient } from '../../../src/connectors/aggregator/source';

export const MODEL_PATH = join(__dirname, '..', '..', '..', '..', '..', 'infra', 'providers', 'modeles', 'nokash.json');
export const FIXTURES = __dirname;

export interface NokashModel {
  fields: Array<{ name: string; kind: 'secret' | 'param'; env?: string; min_length?: number }>;
  secret_paths: string[];
  descriptor: AggregatorDescriptor;
}

export function loadModel(): NokashModel {
  return JSON.parse(readFileSync(MODEL_PATH, 'utf8')) as NokashModel;
}

export function fixture(id: string): { request: { method: string; url: string }; response: { http_status: number; body: unknown } } {
  return JSON.parse(readFileSync(join(FIXTURES, `${id}.json`), 'utf8'));
}

/** Fictitious secrets, long enough for the template's min_length, with characters changed by URL encoding. */
export const FAKE_ENV = {
  NOKASH_I_SPACE_KEY: 'isk-FICTIVE+key/with=odd&chars_000111222333',
  NOKASH_APP_SPACE_KEY: 'ask-FICTIVE-0123456789abcdefABCDEF',
  NOKASH_INTEGRATION_HEADER: 'nki-FICTIVE-0123456789abcdef0123',
};

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

export type Reply = { status?: number; body?: unknown; text?: string } | Error;

/** Fake egress: records calls, answers in order (599 when exhausted). */
export function fakeEgress(replies: Reply[]): { fetch: EgressFetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetch: EgressFetch = async (input, init = {}) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers ?? undefined).forEach((v, k) => (headers[k] = v));
    calls.push({ url: String(input), method: init.method ?? 'GET', headers, ...(typeof init.body === 'string' ? { body: init.body } : {}) });
    const r = replies.shift() ?? { status: 599, body: {} };
    if (r instanceof Error) throw r;
    return new Response(r.text ?? JSON.stringify(r.body ?? {}), { status: r.status ?? 200 });
  };
  return { fetch, calls };
}

export function nokashClient(opts: {
  replies?: Reply[];
  mode?: AggregatorMode | null;
  env?: Record<string, string | undefined>;
  descriptor?: AggregatorDescriptor;
  version?: number;
  now?: () => number;
  secrets?: (n: string) => string | undefined;
} = {}) {
  const m = loadModel();
  const egress = fakeEgress(opts.replies ?? []);
  const client = createAggregatorClient({
    code: 'nokash',
    version: opts.version ?? 1,
    mode: opts.mode === undefined ? 'integration' : opts.mode,
    descriptor: opts.descriptor ?? m.descriptor,
    template: m,
    secrets: opts.secrets ?? (() => undefined),
    envSource: opts.env ?? FAKE_ENV,
    fetch: egress.fetch,
    now: opts.now,
  });
  return { client, calls: egress.calls, model: m };
}
