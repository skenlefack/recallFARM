/** decr (memory path) : rend une unite d'un compteur pris par hit, jamais sous 0, sans toucher a la fenetre ; sans cle, rien. */
import { KvService } from './kv.service';

describe('KvService.decr', () => {
  it('rend une unite, plancher 0, cle absente sans effet', async () => {
    const kv = new KvService();
    await kv.hit('c', 60_000);
    await kv.hit('c', 60_000);
    await kv.decr('c');
    expect((await kv.hit('c', 60_000)).count).toBe(2);
    await kv.decr('c');
    await kv.decr('c');
    await kv.decr('c');
    expect(await kv.get('c')).toBe('0');
    await kv.decr('absente');
    expect(await kv.get('absente')).toBeNull();
  });
});
