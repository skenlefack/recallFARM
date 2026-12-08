import { emailDuplicatesMessage, EMAIL_DUPLICATES_SQL, findEmailDuplicates } from './email-duplicates';

describe('email-duplicates (DI-01, E6)', () => {
  it('the control only looks at live accounts with an address and groups by lower(email)', () => {
    expect(EMAIL_DUPLICATES_SQL).toMatch(/lower\(email\)/);
    expect(EMAIL_DUPLICATES_SQL).toMatch(/deleted_at IS NULL/);
    expect(EMAIL_DUPLICATES_SQL).toMatch(/HAVING count\(\*\) > 1/);
  });

  it('findEmailDuplicates returns counts and identifiers, never the address', async () => {
    const q = { query: jest.fn().mockResolvedValue([{ email_key: 'a@x.cm', n: 2, user_ids: ['u1', 'u2'] }]) };
    const groups = await findEmailDuplicates(q as never);
    expect(groups).toEqual([{ n: 2, user_ids: ['u1', 'u2'] }]);
    expect(JSON.stringify(groups)).not.toContain('a@x.cm');
  });

  it('the message lists identifiers, says nothing was changed, and shows 20 groups at most', () => {
    const few = emailDuplicatesMessage([{ n: 2, user_ids: ['u1', 'u2'] }]);
    expect(few).toContain('[u1, u2]');
    expect(few).toMatch(/Aucune donnee n'a ete modifiee/);
    expect(few).not.toMatch(/\.\.\./);
    const many = emailDuplicatesMessage(Array.from({ length: 25 }, (_, i) => ({ n: 2, user_ids: [`a${i}`, `b${i}`] })));
    expect(many).toContain('25 groupe(s)');
    expect(many).toContain('[a19, b19]');
    expect(many).not.toContain('[a20, b20]');
    expect(many).toMatch(/\.\.\./);
  });
});
