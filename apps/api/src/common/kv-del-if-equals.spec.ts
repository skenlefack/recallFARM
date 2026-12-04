/** delIfEquals (compare-and-delete), memory path: only the holder of the value frees the key. */
import { KvService } from './kv.service';

describe('KvService.delIfEquals', () => {
  it('deletes only when the value matches, once', async () => {
    const kv = new KvService();
    await kv.setNx('k', 'mine', 10_000);
    expect(await kv.delIfEquals('k', 'other')).toBe(false);
    expect(await kv.get('k')).toBe('mine');
    expect(await kv.delIfEquals('k', 'mine')).toBe(true);
    expect(await kv.delIfEquals('k', 'mine')).toBe(false);
    expect(await kv.get('k')).toBeNull();
  });
});
