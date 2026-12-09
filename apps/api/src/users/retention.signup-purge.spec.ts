import { deleteExpiredSignupRequests, RetentionService } from './retention.service';

/**
 * SIG-L28 (revue globale P1.4-v2) : la purge horaire des demandes d'inscription ne laisse aucun numero saisi dans le journal des messages.
 * BE-12 (c) : le rejeu d'une demande echue (signup.service.ts replay) passe par la MEME fonction (deleteExpiredSignupRequests), bornee a son id.
 */
const recorder = () => {
  const calls: Array<{ sql: string; params: unknown[] | undefined }> = [];
  const run = async (q: string, params?: unknown[]): Promise<unknown> => {
    calls.push({ sql: q.replace(/\s+/g, ' ').trim(), params });
    return [[], q.trim().startsWith('DELETE FROM signup_requests') ? 2 : 1];
  };
  return { calls, run };
};

describe('RetentionService.purgeSignupRequests', () => {
  const make = () => {
    const r = recorder();
    const ds = { query: jest.fn(r.run), transaction: jest.fn(async (fn: (em: { query: typeof r.run }) => Promise<unknown>) => fn({ query: r.run })) };
    return { svc: new RetentionService(ds as never, null as never), calls: r.calls, ds };
  };

  it('anonymise les e-mails d inscription sans compte qui porteraient le numero d une demande echue, AVANT de supprimer la demande', async () => {
    const t = make();
    expect(await t.svc.purgeSignupRequests()).toBe(2);
    const sqls = t.calls.map((c) => c.sql);
    const anon = sqls.findIndex((q) => q.startsWith('UPDATE outbound_messages SET recipient_phone ='));
    const tokens = sqls.findIndex((q) => q.startsWith('DELETE FROM auth_link_tokens'));
    const del = sqls.findIndex((q) => q.startsWith('DELETE FROM signup_requests'));
    expect(anon).toBeGreaterThanOrEqual(0);
    expect(anon).toBeLessThan(tokens);
    expect(tokens).toBeLessThan(del);
    const q = sqls[anon];
    expect(q).toContain(`recipient_phone = '***'`);
    expect(q).toContain('SELECT phone FROM signup_requests WHERE expires_at <= now()');
    expect(q).toContain('recipient_user_id IS NULL');
    expect(q).toContain(`template_code IN ('auth_email_verify', 'auth_account_exists')`);
    // Toutes les demandes echues : aucun id.
    expect(t.calls.every((c) => Array.isArray(c.params) && c.params[0] === null)).toBe(true);
    // Une seule transaction : aucune demande supprimee sans que son numero ait ete efface du journal.
    expect(t.ds.transaction).toHaveBeenCalledTimes(1);
    expect(t.ds.query).not.toHaveBeenCalled();
  });
});

describe('deleteExpiredSignupRequests (rejeu d une demande echue, BE-12 c)', () => {
  it('bornee a l id du rejeu : memes trois requetes, chacune avec l id, et la demande seulement si elle est echue', async () => {
    const r = recorder();
    const id = '5f0a3c1e-2b7d-4e8a-9c41-7d2e6b0f1a23';
    expect(await deleteExpiredSignupRequests({ query: r.run }, id)).toEqual({ count: 2, anonymized: 1 });
    expect(r.calls).toHaveLength(3);
    for (const c of r.calls) {
      expect(c.params).toEqual([id]);
      expect(c.sql).toContain('expires_at <= now() AND ($1::uuid IS NULL OR id = $1::uuid)');
    }
  });
});
