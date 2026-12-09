import { RetentionService } from './retention.service';

/** SIG-L28 (revue globale P1.4-v2) : la purge horaire des demandes d'inscription ne laisse aucun numero saisi dans le journal des messages. */
describe('RetentionService.purgeSignupRequests', () => {
  const make = () => {
    const sqls: string[] = [];
    const run = async (q: string): Promise<unknown> => {
      sqls.push(q.replace(/\s+/g, ' ').trim());
      return [[], q.startsWith('DELETE FROM signup_requests') ? 2 : 1];
    };
    const ds = { query: jest.fn(run), transaction: jest.fn(async (fn: (em: { query: typeof run }) => Promise<unknown>) => fn({ query: run })) };
    return { svc: new RetentionService(ds as never, null as never), sqls, ds };
  };

  it('anonymise les e-mails d inscription sans compte qui porteraient le numero d une demande echue, AVANT de supprimer la demande', async () => {
    const t = make();
    expect(await t.svc.purgeSignupRequests()).toBe(2);
    const anon = t.sqls.findIndex((q) => q.startsWith('UPDATE outbound_messages SET recipient_phone ='));
    const del = t.sqls.findIndex((q) => q.startsWith('DELETE FROM signup_requests'));
    expect(anon).toBeGreaterThanOrEqual(0);
    expect(anon).toBeLessThan(del);
    const q = t.sqls[anon];
    expect(q).toContain(`recipient_phone = '***'`);
    expect(q).toContain('SELECT phone FROM signup_requests WHERE expires_at < now()');
    expect(q).toContain('recipient_user_id IS NULL');
    expect(q).toContain(`template_code IN ('auth_email_verify', 'auth_account_exists')`);
    // Une seule transaction : aucune demande supprimee sans que son numero ait ete efface du journal.
    expect(t.ds.transaction).toHaveBeenCalledTimes(1);
    expect(t.ds.query).not.toHaveBeenCalled();
  });
});
