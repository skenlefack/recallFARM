import { DataSource, EntityManager } from 'typeorm';
import { Semaphore } from './semaphore';
import { dbOf, TxContext } from './tx-context';

const manager = (tag: string) => ({ tag }) as unknown as EntityManager;
const fakeDs = (): DataSource =>
  ({
    manager: manager('default'),
    transaction: async (fn: (m: EntityManager) => Promise<unknown>) => fn(manager('tx')),
  }) as unknown as DataSource;
const tag = (m: EntityManager) => (m as unknown as { tag: string }).tag;

describe('TxContext (Q-SYNC-01)', () => {
  it('hors transaction : dbOf rend le manager par defaut, defer rend false', async () => {
    const ds = fakeDs();
    expect(tag(dbOf(ds))).toBe('default');
    expect(TxContext.defer(async () => undefined)).toBe(false);
  });

  it('dans une transaction : dbOf rend le manager de la transaction ; la portee s arrete a la fin', async () => {
    const ds = fakeDs();
    const { result } = await TxContext.transaction(ds, async () => tag(dbOf(ds)));
    expect(result).toBe('tx');
    expect(tag(dbOf(ds))).toBe('default');
  });

  it('deux transactions concurrentes ne se melangent pas, et outside() quitte la transaction', async () => {
    const seen: Record<string, string[]> = { a: [], b: [] };
    const mk = (tx: string): DataSource =>
      ({ manager: manager('default'), transaction: async (fn: (m: EntityManager) => Promise<unknown>) => fn(manager(tx)) }) as unknown as DataSource;
    const run = (name: 'a' | 'b', delay: number) =>
      TxContext.transaction(mk(`tx-${name}`), async () => {
        seen[name].push(tag(dbOf(mk('x'))));
        await new Promise((r) => setTimeout(r, delay));
        seen[name].push(tag(dbOf(mk('x'))));
        seen[name].push(await TxContext.outside(async () => tag(dbOf(mk('x')))));
      });
    await Promise.all([run('a', 20), run('b', 5)]);
    expect(seen.a).toEqual(['tx-a', 'tx-a', 'default']);
    expect(seen.b).toEqual(['tx-b', 'tx-b', 'default']);
  });

  it('les effets differes partent apres le COMMIT, dans l ordre ; jamais si la transaction echoue ; une erreur d effet n arrete pas les suivants', async () => {
    const log: string[] = [];
    const ds = fakeDs();
    const ok = await TxContext.transaction(ds, async () => {
      expect(TxContext.defer(async () => void log.push('1'))).toBe(true);
      TxContext.defer(async () => {
        throw new Error('fournisseur en panne');
      });
      TxContext.defer(async () => void log.push('3'));
      log.push('dans la transaction');
    });
    expect(log).toEqual(['dans la transaction']);
    await ok.after();
    expect(log).toEqual(['dans la transaction', '1', '3']);

    const failing: string[] = [];
    await expect(
      TxContext.transaction(ds, async () => {
        TxContext.defer(async () => void failing.push('envoye'));
        throw new Error('annule');
      }),
    ).rejects.toThrow('annule');
    expect(failing).toEqual([]);
  });

  it('le garde de test refuse une seconde connexion pendant une transaction', async () => {
    const real = new DataSource({ type: 'postgres', url: 'postgres://x:x@localhost:1/x' });
    await expect(TxContext.transaction(fakeDs(), async () => real.createQueryRunner())).rejects.toThrow(/TX-GUARD/);
    expect(() => real.createQueryRunner()).not.toThrow();
  });
});

describe('Semaphore', () => {
  it('limite les detenteurs, sert dans l ordre, et abandonne apres le delai', async () => {
    const s = new Semaphore(1);
    expect(await s.acquire(10)).toBe(true);
    const order: string[] = [];
    const w1 = s.acquire(1000).then((ok) => order.push(`w1:${ok}`));
    expect(await s.acquire(20)).toBe(false); // nobody released in time
    s.release();
    await w1;
    expect(order).toEqual(['w1:true']);
    s.release();
    expect(await s.acquire(10)).toBe(true);
  });

  it('au moins un emplacement', async () => {
    expect(await new Semaphore(0).acquire(5)).toBe(true);
  });
});
