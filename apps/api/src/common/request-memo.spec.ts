import { RequestMemo } from './request-memo';

describe('RequestMemo (memo limited to one operation)', () => {
  it('does not cache outside run()', async () => {
    let calls = 0;
    const load = async () => ++calls;
    expect(await RequestMemo.get('k', load)).toBe(1);
    expect(await RequestMemo.get('k', load)).toBe(2);
    RequestMemo.clear(); // no store: no-op
  });

  it('loads once per key inside run(), also for concurrent callers', async () => {
    let calls = 0;
    const load = async () => {
      await new Promise((r) => setTimeout(r, 5));
      return ++calls;
    };
    const out = await RequestMemo.run(async () => {
      const [a, b] = await Promise.all([RequestMemo.get('k', load), RequestMemo.get('k', load)]);
      const c = await RequestMemo.get('k', load);
      const d = await RequestMemo.get('other', load);
      return [a, b, c, d];
    });
    expect(out).toEqual([1, 1, 1, 2]);
  });

  it('isolates two operations', async () => {
    let calls = 0;
    const load = async () => ++calls;
    const [a, b] = await Promise.all([RequestMemo.run(() => RequestMemo.get('k', load)), RequestMemo.run(() => RequestMemo.get('k', load))]);
    expect([a, b].sort()).toEqual([1, 2]);
  });

  it('clear() forgets what was memoised', async () => {
    let calls = 0;
    const load = async () => ++calls;
    const out = await RequestMemo.run(async () => {
      const a = await RequestMemo.get('k', load);
      RequestMemo.clear();
      return [a, await RequestMemo.get('k', load)];
    });
    expect(out).toEqual([1, 2]);
  });

  it('does not keep a failed load', async () => {
    let calls = 0;
    const load = async () => {
      if (++calls === 1) throw new Error('boom');
      return calls;
    };
    const out = await RequestMemo.run(async () => {
      await expect(RequestMemo.get('k', load)).rejects.toThrow('boom');
      await new Promise((r) => setTimeout(r, 0));
      return RequestMemo.get('k', load);
    });
    expect(out).toBe(2);
  });
});
