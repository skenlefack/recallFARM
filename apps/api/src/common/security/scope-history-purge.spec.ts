import { purgeScopeHistory } from './scope-history-purge';

describe('purgeScopeHistory (revue v8 MAJ-1)', () => {
  it('appelle la fonction de purge du proprietaire et renvoie le nombre de lignes (TypeORM ou pg)', async () => {
    const seen: string[] = [];
    const typeorm = { query: async (sql: string) => (seen.push(sql), [{ n: '3' }]) };
    const pg = { query: async () => ({ rows: [{ n: 2 }] }) };
    expect(await purgeScopeHistory(typeorm)).toBe(3);
    expect(seen).toEqual(['SELECT rf_purge_membership_scope_history() AS n']);
    expect(await purgeScopeHistory(pg)).toBe(2);
    expect(await purgeScopeHistory({ query: async () => [] })).toBe(0);
  });
});
