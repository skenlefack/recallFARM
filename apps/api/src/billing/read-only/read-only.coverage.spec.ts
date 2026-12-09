/**
 * BB-06 (c) (amendement d'ADR-018, Q-V3-04): the registry of the channels that must call ReadOnlyPolicy themselves is tied to the contract's
 * `x-read-only-policy.out_of_policy`. Every prefix out of policy is either a channel of the registry (a system entry that carries farmer entries,
 * checked at service level: inbound, connectors) or a prefix that carries none (declared with its reason); `/v1/ingest/` is of the second kind: a device
 * measure is not an entry and feeds the alerts, so it never blocks TRIAL_ENFORCEMENT=on.
 */
import { readFileSync } from 'fs';
import { join } from 'path';
import { OUT_OF_POLICY_PREFIXES } from './read-only.constants';
import { COVERAGE_ENTRY, OUT_OF_POLICY_WITHOUT_ENTRY, READ_ONLY_COVERAGE, uncoveredChannels } from './read-only.coverage';

const root = join(__dirname, '..', '..', '..');
const fragment: { 'x-read-only-policy': { out_of_policy: Array<{ prefix: string }> } } = JSON.parse(
  readFileSync(join(root, '..', '..', 'docs', 'contracts', 'inscription-essai.openapi.json'), 'utf8'),
);
const outOfPolicy = fragment['x-read-only-policy'].out_of_policy.map((p) => p.prefix);
const openapi: { paths: Record<string, unknown> } = JSON.parse(readFileSync(join(root, 'openapi.json'), 'utf8'));

describe('read-only coverage registry tied to x-read-only-policy.out_of_policy (BB-06 c)', () => {
  it('ingest is out of policy by contract and is NOT a channel of the registry (it never blocks TRIAL_ENFORCEMENT=on)', () => {
    expect(outOfPolicy).toContain('/v1/ingest/');
    expect(OUT_OF_POLICY_WITHOUT_ENTRY).toContain('/v1/ingest/');
    expect(Object.keys(READ_ONLY_COVERAGE)).not.toContain('ingest');
    expect(uncoveredChannels()).not.toContain('ingest');
  });

  it('the registry has exactly one entry per channel and each entry is a real route prefix of apps/api/openapi.json', () => {
    expect(Object.keys(COVERAGE_ENTRY).sort()).toEqual(Object.keys(READ_ONLY_COVERAGE).sort());
    for (const [channel, prefix] of Object.entries(COVERAGE_ENTRY)) {
      expect([channel, Object.keys(openapi.paths).some((p) => p.startsWith(prefix))]).toEqual([channel, true]);
    }
  });

  it('every prefix out of policy is EITHER the entry of a registry channel OR declared without farmer entry, never both, never neither', () => {
    const channelEntries = Object.values(COVERAGE_ENTRY);
    for (const prefix of outOfPolicy) {
      const kinds = [channelEntries.includes(prefix), OUT_OF_POLICY_WITHOUT_ENTRY.includes(prefix)].filter(Boolean).length;
      expect([prefix, kinds]).toEqual([prefix, 1]);
    }
    // nothing declared that the contract does not put out of policy; and the code's list is the contract's
    for (const prefix of OUT_OF_POLICY_WITHOUT_ENTRY) expect(outOfPolicy).toContain(prefix);
    expect([...OUT_OF_POLICY_PREFIXES]).toEqual(outOfPolicy);
  });

  it('a channel whose entry is NOT out of policy is behind the guard but decides per change or per body (sync_push, imports)', () => {
    const behindGuard = Object.entries(COVERAGE_ENTRY).filter(([, prefix]) => !outOfPolicy.includes(prefix)).map(([c]) => c).sort();
    expect(behindGuard).toEqual(['imports', 'sync_push']);
  });
});
