import { executeDeletion, RetentionService } from './retention.service';

/**
 * BE-06 : `executeDeletion` est une fonction reutilisable (l'appelant tient la transaction) et `RetentionService.executeDeletions` execute un lot,
 * une transaction par compte, fichiers retires apres chaque COMMIT ; un echec arrete le lot et remonte (comportement de la passe nocturne inchange).
 * Les effets de l'effacement sur une base reelle restent prouves par test/audit-retention.e2e-spec.ts (inchange).
 */
type Q = (sql: string, params?: unknown[]) => Promise<unknown>;
const em = (log: string[], userId: string | null): { query: Q } => ({
  query: async (sql: string) => {
    const q = sql.replace(/\s+/g, ' ').trim();
    log.push(q);
    if (q.startsWith('SELECT id, phone FROM users')) return userId ? [{ id: userId, phone: '+237690000001' }] : [];
    if (q.startsWith("SELECT id FROM account_requests WHERE user_id = $1 AND type = 'export'")) return [{ id: `export-of-${userId}` }];
    if (q.startsWith('SELECT count(*)::int AS n FROM information_schema.columns')) return [{ n: 0 }];
    return [];
  },
});

describe('executeDeletion (fonction, transaction de l appelant)', () => {
  it('compte present : anonymise, audit dans la transaction donnee, rend les fichiers d export a retirer', async () => {
    const log: string[] = [];
    const m = em(log, 'u1');
    const audit = { record: jest.fn(async () => undefined) };
    const paths = await executeDeletion(m as never, { id: 'r1', user_id: 'u1' }, audit);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/export-of-u1$/);
    expect(log.some((q) => q.startsWith("UPDATE users SET phone = 'supprime:' || id::text"))).toBe(true);
    expect(audit.record).toHaveBeenCalledWith(expect.objectContaining({ entity: 'users', entity_id: 'u1', action: 'delete', diff: { request_id: 'r1', farms: 0, step: 'anonymised' } }), m);
  });

  it('EF-CON-04 parcours : les fermes du compte passent par rf_erase_parcours_farm APRES la cloture du compte (etat terminal)', async () => {
    const log: string[] = [];
    const base = em(log, 'u1');
    const withFarms = { query: async (sql: string, p?: unknown[]) => (sql.startsWith('SELECT id FROM farms WHERE owner_id') ? [{ id: 'f1' }, { id: 'f2' }] : base.query(sql, p)) };
    await executeDeletion(withFarms as never, { id: 'r1', user_id: 'u1' }, { record: jest.fn(async () => undefined) });
    const erase = log.findIndex((q) => q.startsWith('SELECT rf_erase_parcours_farm(f)'));
    const closed = log.findIndex((q) => q.startsWith("UPDATE users SET phone = 'supprime:'"));
    expect(erase).toBeGreaterThan(closed);
    // DI-PARC-02: the frozen periods that remember these farms are withdrawn and their ids erased, after the erasure of the journeys
    expect(log.findIndex((q) => q.startsWith('UPDATE parcours_impact_freezes SET withdrawn = true, farm_ids'))).toBeGreaterThan(erase);
    expect(closed).toBeGreaterThan(-1);
    // a closed account without farm calls nothing
    const none: string[] = [];
    await executeDeletion(em(none, 'u1') as never, { id: 'r1', user_id: 'u1' }, { record: jest.fn(async () => undefined) });
    expect(none.some((q) => q.includes('rf_erase_parcours_farm') || q.includes('parcours_impact_freezes'))).toBe(false);
  });

  it('compte disparu : demande close, aucun fichier, aucun audit', async () => {
    const log: string[] = [];
    const audit = { record: jest.fn(async () => undefined) };
    expect(await executeDeletion(em(log, null) as never, { id: 'r2', user_id: 'gone' }, audit)).toEqual([]);
    expect(log).toEqual(['SELECT id, phone FROM users WHERE id = $1 FOR UPDATE', "UPDATE account_requests SET status = 'executee', completed_at = now() WHERE id = $1"]);
    expect(audit.record).not.toHaveBeenCalled();
  });
});

describe('RetentionService.executeDeletions (appel par lot)', () => {
  const make = (failOn?: string) => {
    const events: string[] = [];
    const ds = {
      transaction: jest.fn(async (fn: (m: { query: Q }) => Promise<unknown>) => {
        const log: string[] = [];
        // The n-th transaction deletes the n-th account of the batch.
        const userId = ['u1', 'u2', 'u3'][events.filter((e) => e.startsWith('commit ') || e.startsWith('rollback ')).length];
        if (userId === failOn) {
          events.push(`rollback ${userId}`);
          throw new Error('base indisponible');
        }
        const result = await fn(em(log, userId as string));
        events.push(`commit ${userId}`);
        return result;
      }),
    };
    const svc = new RetentionService(ds as never, { record: async () => undefined } as never);
    jest.spyOn(svc as unknown as { removePath: (p: string) => void }, 'removePath').mockImplementation((p: string) => void events.push(`remove ${p.split(/[\\/]/).pop()}`));
    return { svc, ds, events };
  };

  it('une transaction par compte, dans l ordre ; fichiers retires apres le COMMIT de leur compte', async () => {
    const t = make();
    const reqs = [{ id: 'r1', user_id: 'u1' }, { id: 'r2', user_id: 'u2' }, { id: 'r3', user_id: 'u3' }];
    expect(await t.svc.executeDeletions(reqs)).toBe(3);
    expect(t.ds.transaction).toHaveBeenCalledTimes(3);
    expect(t.events).toEqual(['commit u1', 'remove export-of-u1', 'commit u2', 'remove export-of-u2', 'commit u3', 'remove export-of-u3']);
  });

  it('lot vide : aucune transaction', async () => {
    const t = make();
    expect(await t.svc.executeDeletions([])).toBe(0);
    expect(t.ds.transaction).not.toHaveBeenCalled();
  });

  it('un echec arrete le lot et remonte ; le compte deja valide reste efface, aucun fichier du compte en echec retire', async () => {
    const t = make('u2');
    await expect(t.svc.executeDeletions([{ id: 'r1', user_id: 'u1' }, { id: 'r2', user_id: 'u2' }, { id: 'r3', user_id: 'u3' }])).rejects.toThrow('base indisponible');
    expect(t.events).toEqual(['commit u1', 'remove export-of-u1', 'rollback u2']);
  });

  it('purgeExpiredDeletions passe par le lot', async () => {
    const ds = { query: jest.fn(async () => [{ id: 'r9', user_id: 'u9' }]) };
    const svc = new RetentionService(ds as never, null as never);
    const batch = jest.spyOn(svc, 'executeDeletions').mockResolvedValue(1);
    expect(await svc.purgeExpiredDeletions()).toBe(1);
    expect(batch).toHaveBeenCalledWith([{ id: 'r9', user_id: 'u9' }]);
  });
});
