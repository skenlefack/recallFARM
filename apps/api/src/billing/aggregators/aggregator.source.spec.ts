/**
 * ADR-017 D1, D5: the view of the registry that the callback route and the payment provider use. Exact version or nothing, never the current
 * one by default; a code the database holds is known whatever its state.
 */
import { PaymentRegistry } from './aggregator.registry';
import { RegistryAggregatorSource } from './aggregator.source';

function setup() {
  const clients = { v1: { code: 'nokash', version: 1 }, v2: { code: 'nokash', version: 2 } };
  const registry = {
    current: jest.fn().mockResolvedValue(undefined),
    knows: jest.fn((c: string) => c === 'nokash'),
    peek: jest.fn((c: string, v: number | null) => (c !== 'nokash' ? null : v === 1 ? { agg: clients.v1 } : v === 2 ? { agg: clients.v2 } : v === 3 ? { agg: null } : null)),
    verifiersSync: jest.fn((c: string) => (c === 'nokash' ? [{ agg: clients.v2 }, { agg: null }, { agg: clients.v1 }] : [])),
    codes: jest.fn(() => ['nokash']),
    activeVersionSync: jest.fn((c: string) => (c === 'nokash' ? 2 : null)),
  };
  return { registry, source: new RegistryAggregatorSource(registry as unknown as PaymentRegistry), clients };
}

describe('RegistryAggregatorSource', () => {
  it('refresh rereads the registry (cache of 2 s); knows and codes are those of the registry', async () => {
    const t = setup();
    await t.source.refresh();
    expect(t.registry.current).toHaveBeenCalledTimes(1);
    expect(t.source.knows('nokash')).toBe(true);
    expect(t.source.knows('filecon')).toBe(false);
    expect(t.source.codes()).toEqual(['nokash']);
  });

  it('client: the EXACT version, null for an unknown version, an unloaded one, a file connector (no client), and WITHOUT a version', () => {
    const t = setup();
    expect(t.source.client('nokash', 1)).toBe(t.clients.v1);
    expect(t.source.client('nokash', 2)).toBe(t.clients.v2);
    expect(t.source.client('nokash', 9)).toBeNull();
    expect(t.source.client('nokash', 3)).toBeNull();
    expect(t.source.client('ghost', 1)).toBeNull();
    expect(t.source.client('nokash')).toBeNull();
    expect(t.source.client('nokash', null)).toBeNull();
    expect(t.registry.peek).not.toHaveBeenCalledWith('nokash', null); // the current version is never even looked at
  });

  it('inboundCandidates: the active version then the retired ones, those without a client left out', () => {
    const t = setup();
    expect(t.source.inboundCandidates('nokash')).toEqual([t.clients.v2, t.clients.v1]);
    expect(t.source.inboundCandidates('ghost')).toEqual([]);
  });

  it('activeVersion (m-9): the version of the current client, null when none', () => {
    const t = setup();
    expect(t.source.activeVersion('nokash')).toBe(2);
    expect(t.source.activeVersion('ghost')).toBeNull();
  });
});
